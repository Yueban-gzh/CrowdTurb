// Studio 3D view's articulated crowd renderer (instanced torso, head, limbs).
import * as THREE from "three";
export function createTrajectoryFigures(playback, capacity = 0) {
  const frames = playback.frames;
  const maxAgents = frames.reduce((m, f) => Math.max(m, f.agents.length), capacity || 0);

  // 人形由躯干、头、双臂和双腿组成。四肢用实例矩阵做步态摆动，
  // 朝向跟随速度；不是把同一个胶囊整体平移，因此不会出现“滑行人偶”。
  // Width is kept within the solver's ~0.30 m person clearance so dense queues
  // do not render limbs and torsos passing through neighbours.
  const torsoGeo = new THREE.CapsuleGeometry(0.105, 0.44, 4, 10);
  const headGeo = new THREE.SphereGeometry(0.1, 10, 8);
  const legGeo = new THREE.CapsuleGeometry(0.045, 0.47, 3, 8);
  const armGeo = new THREE.CapsuleGeometry(0.028, 0.32, 3, 8);
  const torsoMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.62,
    metalness: 0.02,
    emissive: 0x1a1510,
    emissiveIntensity: 0.1,
  });
  const headMaterial = new THREE.MeshStandardMaterial({
    color: 0xd6b48f,
    roughness: 0.72,
  });
  const legMaterial = new THREE.MeshStandardMaterial({
    color: 0x2d3038,
    roughness: 0.86,
  });
  const armMaterial = new THREE.MeshStandardMaterial({
    color: 0xc79a72,
    roughness: 0.78,
  });
  const makeMesh = (geo, material, colorable = false) => {
    const mesh = new THREE.InstancedMesh(geo, material, Math.max(maxAgents, 1));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.count = 0;
    mesh.frustumCulled = false;
    if (colorable) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(Math.max(maxAgents, 1) * 3).fill(1),
        3,
      );
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    return mesh;
  };
  const torsoMesh = makeMesh(torsoGeo, torsoMaterial, true);
  const headMesh = makeMesh(headGeo, headMaterial);
  const leftLegMesh = makeMesh(legGeo, legMaterial);
  const rightLegMesh = makeMesh(legGeo, legMaterial);
  const leftArmMesh = makeMesh(armGeo, armMaterial);
  const rightArmMesh = makeMesh(armGeo, armMaterial);

  // 每帧预建 id → agent 索引（只建一次）
  const idIndexPerFrame = frames.map((f) => {
    const m = new Map();
    for (let i = 0; i < f.agents.length; i++) m.set(f.agents[i].id, i);
    return m;
  });

  const clothing = [
    0x2b3a4a, 0x6b3f2a, 0x3f4a35, 0x4a4550, 0x1d6b58, 0x8a6a3a,
  ].map((color) => new THREE.Color(color));
  return {
    bodyMesh: torsoMesh,
    torsoMesh,
    headMesh,
    leftLegMesh,
    rightLegMesh,
    leftArmMesh,
    rightArmMesh,
    maxAgents,
    count: 0,
    frames,
    idIndexPerFrame,
    headY: 1.5,
    clothing,
    root: new THREE.Matrix4(),
    local: new THREE.Matrix4(),
    pose: new THREE.Matrix4(),
    rot: new THREE.Matrix4(),
    drop: new THREE.Matrix4(),
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(),
    yaw: new THREE.Euler(),
  };
}

function figureIdSeed(agent) {
  return typeof agent.id === "number"
    ? agent.id
    : String(agent.id)
        .split("")
        .reduce((sum, char) => sum + char.charCodeAt(0), 0);
}

// 把局部位姿写进实例矩阵：T(offset) · R_x(角度) · T(0,-长度/2,0)
function setFigurePart(holder, mesh, n, x, y, z, angle, length) {
  holder.local.makeTranslation(x, y, z);
  holder.rot.makeRotationX(angle);
  holder.drop.makeTranslation(0, -length / 2, 0);
  holder.local.multiply(holder.rot).multiply(holder.drop);
  holder.pose.multiplyMatrices(holder.root, holder.local);
  mesh.setMatrixAt(n, holder.pose);
}

// 在 playback.frames 上采样 t 时刻的全部个体位置，写入实例矩阵（躯干、头、四肢同步）
export function updateTrajectoryFigures(holder, timeS, projection) {
  const { frames, idIndexPerFrame } = holder;
  const world = (person) => projection.point(person.x, person.y);
  let n = 0;
  if (frames.length > 0) {
    let k = 0;
    while (k < frames.length - 2 && timeS > frames[k + 1].timeS) k++;
    const lo = frames[k];
    const hi = frames[Math.min(k + 1, frames.length - 1)];
    const span = hi.timeS - lo.timeS;
    const a =
      span > 0 ? Math.min(1, Math.max(0, (timeS - lo.timeS) / span)) : 0;
    const hiIndex = idIndexPerFrame[Math.min(k + 1, frames.length - 1)];
    const hiAgents = hi.agents;

    for (let i = 0; i < lo.agents.length; i++) {
      if (n >= holder.maxAgents) break;
      const agent = lo.agents[i];
      const j = hiIndex.get(agent.id);
      const start = world(agent);
      const end = j === undefined ? start : world(hiAgents[j]);
      const x = start[0] + (end[0] - start[0]) * a;
      const y = start[1] + (end[1] - start[1]) * a;
      const z = start[2] + (end[2] - start[2]) * a;
      const vx =
        (agent.vx || 0) + ((hiAgents[j]?.vx || 0) - (agent.vx || 0)) * a;
      const vy =
        (agent.vy || 0) + ((hiAgents[j]?.vy || 0) - (agent.vy || 0)) * a;
      const speed = Math.hypot(vx, vy);
      const seed = figureIdSeed(agent);
      const scale = 0.93 + (((seed >>> 8) % 100) / 100) * 0.08;
      const phase = timeS * (2.5 + speed * 1.8) + (seed % 628) / 100;
      const swing = Math.sin(phase) * Math.min(0.58, 0.16 + speed * 0.26);
      const bob = Math.abs(Math.sin(phase)) * 0.016;
      const ahead = world({ x: agent.x + vx * 0.2, y: agent.y + vy * 0.2 });
      const dx = ahead[0] - start[0];
      const dz = ahead[2] - start[2];
      const yaw = speed > 0.05 ? Math.atan2(dx, dz) : 0;
      holder.position.set(x, y + bob, z);
      holder.quaternion.setFromEuler(holder.yaw.set(0, yaw, 0));
      holder.scale.set(scale, scale, scale);
      holder.root.compose(holder.position, holder.quaternion, holder.scale);

      // 躯干略前倾；左右腿和手臂反相摆动。
      setFigurePart(
        holder,
        holder.torsoMesh,
        n,
        0,
        1.05,
        0,
        -Math.min(0.12, speed * 0.06),
        0,
      );
      setFigurePart(holder, holder.headMesh, n, 0, 1.5, 0, 0, 0);
      setFigurePart(
        holder,
        holder.leftLegMesh,
        n,
        -0.06,
        0.68,
        0,
        swing,
        0.56,
      );
      setFigurePart(
        holder,
        holder.rightLegMesh,
        n,
        0.06,
        0.68,
        0,
        -swing,
        0.56,
      );
      setFigurePart(
        holder,
        holder.leftArmMesh,
        n,
        -0.12,
        1.28,
        0,
        -swing * 0.9,
        0.38,
      );
      setFigurePart(
        holder,
        holder.rightArmMesh,
        n,
        0.12,
        1.28,
        0,
        swing * 0.9,
        0.38,
      );

      holder.torsoMesh.setColorAt(
        n,
        holder.clothing[(seed >>> 0) % holder.clothing.length],
      );
      n++;
    }
  }
  holder.torsoMesh.count = n;
  holder.headMesh.count = n;
  holder.leftLegMesh.count = n;
  holder.rightLegMesh.count = n;
  holder.leftArmMesh.count = n;
  holder.rightArmMesh.count = n;
  for (const mesh of [
    holder.torsoMesh,
    holder.headMesh,
    holder.leftLegMesh,
    holder.rightLegMesh,
    holder.leftArmMesh,
    holder.rightArmMesh,
  ]) {
    mesh.instanceMatrix.needsUpdate = true;
  }
  if (holder.torsoMesh.instanceColor)
    holder.torsoMesh.instanceColor.needsUpdate = true;
  holder.count = n;
}
