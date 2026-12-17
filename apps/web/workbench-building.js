// Project the workbench raster and trajectories into Studio's 3D display coordinates.
import * as THREE from "three";

export function drawBuildingLabels(ctx, scene, sourceGrid, x, y, cellSize) {
  if (!scene.building) return;
  const {floors, stair} = scene.building;
  const sections = [["1F", floors[0]], ["楼梯", stair], ["2F", floors[1]]];
  const gridHeight = scene.grid.ny * cellSize;
  // 对比页“同步楼层”会把场景裁剪到单层：此时楼梯带不属于任何楼层（为空），
  // 另一层的行号也落在可见行带之外——都跳过，只画可见范围内的标签。
  const row0 = scene.grid.origin?.[1] ?? 0;
  const height = scene.grid.ny * scene.grid.dy;
  ctx.save();
  ctx.fillStyle = "#c8dbea";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const [label, section] of sections) {
    if (!section) continue;
    const mid = (sourceGrid.origin?.[1] ?? 0) + (section.row + section.rows / 2) * sourceGrid.dy;
    if (mid < row0 || mid >= row0 + height) continue;
    const fraction = (mid - row0) / height;
    ctx.fillText(label, x - 7, y + (1 - fraction) * gridHeight);
  }
  ctx.restore();
}

export function buildingProjection(scene) {
  if (!scene.building) return null;
  const {floors, stair} = scene.building;
  const {dy} = scene.grid;
  const stairStart = stair.row * dy;
  const stairEnd = (stair.row + stair.rows) * dy;
  const upperHeight = floors[1].height_m;

  function point(x, y, lift = 0) {
    if (y >= stairStart && y <= stairEnd) {
      const fraction = (y - stairStart) / (stairEnd - stairStart);
      return [x, upperHeight * fraction + lift, -THREE.MathUtils.lerp(stair.lower_y_m, stair.upper_y_m, fraction)];
    }
    const floor = y >= floors[1].row * dy ? floors[1] : floors[0];
    return [x, floor.height_m + lift, -(y - floor.row * dy)];
  }

  function structure(root, build) {
    floors.forEach((floor, index) => {
      const group = new THREE.Group();
      group.position.y = floor.height_m;
      const exits = scene.exits.map(exit => ({...exit,
        cells: exit.cells.filter(([, y]) => y >= floor.row && y < floor.row + floor.rows)
          .map(([x, y]) => [x, y - floor.row]),
      })).filter(exit => exit.cells.length);
      const local = {...scene, exits, grid: {...scene.grid, ny: floor.rows},
        walkable: scene.walkable.slice(floor.row, floor.row + floor.rows),
        obstacle: scene.obstacle.slice(floor.row, floor.row + floor.rows)};
      const cells = new Set(exits.flatMap(exit => exit.cells.map(([x, y]) => `${x},${y}`)));
      build(local, group, cells);
      if (index === 1) {
        const plane = group.children[0];
        plane.material.transparent = true;
        plane.material.opacity = 0.33;
        plane.material.depthWrite = false;
        const {nx, ny, dx, dy, origin} = local.grid;
        const glass = new THREE.MeshPhysicalMaterial({
          color: 0x2f8d76, transparent: true, opacity: 0.2,
          roughness: 0.25, metalness: 0.1, side: THREE.DoubleSide,
        });
        const railMat = new THREE.MeshStandardMaterial({color: 0x8a6a3a, roughness: 0.5, metalness: 0.3});
        const width = nx * dx;
        const depth = ny * dy;
        for (const [sx, sz, x, z] of [
          [width, 0.04, origin[0] + width / 2, -origin[1]],
          [width, 0.04, origin[0] + width / 2, -(origin[1] + depth)],
          [0.04, depth, origin[0], -(origin[1] + depth / 2)],
          [0.04, depth, origin[0] + width, -(origin[1] + depth / 2)],
        ]) {
          const panel = new THREE.Mesh(new THREE.BoxGeometry(sx, 1, sz), glass);
          panel.position.set(x, 0.5, z);
          group.add(panel);
          const hand = new THREE.Mesh(new THREE.BoxGeometry(sx + (sz < 0.1 ? 0.06 : 0), 0.05, sz + (sx < 0.1 ? 0.06 : 0)), railMat);
          hand.position.set(x, 1.02, z);
          group.add(hand);
        }
      }
      root.add(group);
    });
    const from = point(stair.x_m, stairStart);
    const to = point(stair.x_m, stairEnd);
    const steps = Math.ceil(upperHeight / 0.19);
    const width = stair.right_m - stair.left_m;
    const thickness = 0.16;
    const stepDepth = Math.abs(to[2] - from[2]) / steps;
    const geometry = new THREE.BoxGeometry(width, thickness, stepDepth + 0.025);
    const material = new THREE.MeshStandardMaterial({color: 0xba8050, roughness: 0.81});
    const staircase = new THREE.Group();
    for (let step = 0; step < steps; step++) {
      const ratio = (step + 0.5) / steps;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set((stair.left_m + stair.right_m) / 2, to[1] * ratio - thickness / 2,
        THREE.MathUtils.lerp(from[2], to[2], ratio));
      staircase.add(mesh);
    }
    root.add(staircase);
  }

  function projectHeat(heat) {
    const positions = heat.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      positions.setXYZ(i, ...point(positions.getX(i), -positions.getZ(i), positions.getY(i)));
    }
    positions.needsUpdate = true;
  }

  return {depth: Math.max(...floors.map(floor => floor.rows)) * dy, point, structure, projectHeat};
}
