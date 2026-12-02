import * as THREE from "/lib/three.module.js";

/*
 * The city is a diorama on a dark table: forty percent ink, forty percent
 * paper, sixteen percent signal. Four districts sit around a survey plaza;
 * the south boulevard is the street-level entrance used by the intro shot.
 */
const PALETTE = {
  void: 0x080c09,
  ink: 0x151e17,
  ink2: 0x1e2a20,
  ink3: 0x2b382c,
  paper: 0xefe5d0,
  paper2: 0xd9cbb3,
  paper3: 0xbfae93,
  amber: 0xe0a23a,
  amberHot: 0xf6c05e,
  copper: 0xb4562e,
  teal: 0x1d6b58,
  tealLight: 0x2f8d76,
  red: 0xb4562e,
  asphalt: 0x0e1410,
};

const HOME = {
  azimuth: Math.PI / 4,
  elevation: 0.56,
  distance: 44,
  target: new THREE.Vector3(-4, 2.4, 0),
};

const DISTRICTS = [
  { id: "layout", name: "布局", cn: "编辑平面与楼梯", x: -5.6, z: -4.6 },
  { id: "live", name: "舞台", cn: "回放与实时", x: 5.7, z: -4.8 },
  { id: "compare", name: "比较", cn: "对照候选与基准", x: 5.7, z: 4.8 },
  { id: "archive", name: "记录", cn: "查找历史运行", x: -5.6, z: 4.8 },
];

function easeInOut(value) {
  return value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;
}

function smoothstep(value) {
  return value * value * (3 - 2 * value);
}

function makeGlowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const context = canvas.getContext("2d");
  const gradient = context.createRadialGradient(48, 48, 0, 48, 48, 48);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.18, "rgba(255,255,255,.85)");
  gradient.addColorStop(0.45, "rgba(255,255,255,.22)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createCity(canvas, { onSelect, markerLayer } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.void);
  scene.fog = new THREE.Fog(PALETTE.void, 40, 80);

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 160);
  const state = {
    azimuth: HOME.azimuth,
    elevation: HOME.elevation,
    distance: HOME.distance,
    target: HOME.target.clone(),
  };

  const materials = new Map();
  function mat(color, roughness = 0.8, metalness = 0.02) {
    const key = `${color}/${roughness}/${metalness}`;
    if (!materials.has(key)) {
      materials.set(key, new THREE.MeshStandardMaterial({ color, roughness, metalness }));
    }
    return materials.get(key);
  }

  const litMaterials = new Map();
  function lit(color) {
    if (!litMaterials.has(color)) {
      litMaterials.set(color, new THREE.MeshBasicMaterial({ color }));
    }
    return litMaterials.get(color);
  }

  const boxGeometry = new Map();
  function geometryFor(width, height, depth) {
    const key = `${width}/${height}/${depth}`;
    if (!boxGeometry.has(key)) boxGeometry.set(key, new THREE.BoxGeometry(width, height, depth));
    return boxGeometry.get(key);
  }

  function addBox(parent, width, height, depth, color, x, y, z, options = {}) {
    const mesh = new THREE.Mesh(geometryFor(width, height, depth), options.basic ? lit(color) : mat(color, options.roughness));
    mesh.position.set(x, y, z);
    mesh.castShadow = options.shadow !== false;
    mesh.receiveShadow = options.receive !== false;
    parent.add(mesh);
    if (options.edges) {
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(mesh.geometry),
        new THREE.LineBasicMaterial({
          color: options.edgeColor ?? color,
          transparent: true,
          opacity: options.edgeOpacity ?? 0.5,
        }),
      );
      edge.position.copy(mesh.position);
      parent.add(edge);
    }
    return mesh;
  }

  function addGlow(parent, color, x, y, z, scale = 1.1) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture,
      color,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }));
    sprite.position.set(x, y, z);
    sprite.scale.set(scale, scale, 1);
    parent.add(sprite);
    return sprite;
  }

  const hemisphere = new THREE.HemisphereLight(0xffe6c0, 0x0b1a12, 0.62);
  scene.add(hemisphere);
  const ambient = new THREE.AmbientLight(0xfff1db, 1.18);
  scene.add(ambient);
  const sun = new THREE.DirectionalLight(0xffc775, 2.7);
  sun.position.set(16, 27, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.camera.left = -22;
  sun.shadow.camera.right = 22;
  sun.shadow.camera.top = 22;
  sun.shadow.camera.bottom = -22;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 72;
  sun.shadow.bias = -0.0006;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x55c5a9, 1.15);
  fill.position.set(-18, 11, -14);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xb4562e, 0.55);
  rim.position.set(-4, 6, 18);
  scene.add(rim);

  const glowTexture = makeGlowTexture();

  /* ---------------------------------------------------------------- ground */

  const ground = new THREE.Group();
  scene.add(ground);

  const base = addBox(ground, 31, 1.15, 31, 0x0d130e, 0, -0.58, 0, { shadow: true, receive: true });
  base.receiveShadow = true;
  const baseEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(base.geometry),
    new THREE.LineBasicMaterial({ color: PALETTE.amber, transparent: true, opacity: 0.34 }),
  );
  baseEdge.position.copy(base.position);
  ground.add(baseEdge);
  const rimMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.amber, transparent: true, opacity: 0.5 });
  for (const [x, z, width, depth] of [[0, 15.2, 30.7, 0.045], [0, -15.2, 30.7, 0.045], [15.2, 0, 0.045, 30.7], [-15.2, 0, 0.045, 30.7]]) {
    const rim = new THREE.Mesh(geometryFor(width, 0.02, depth), rimMaterial);
    rim.position.set(x, 0.0, z);
    ground.add(rim);
  }

  addBox(ground, 30.6, 0.06, 30.6, 0x2b352b, 0, -0.86, 0, { shadow: false, receive: false });
  addBox(ground, 30.6, 0.06, 30.6, PALETTE.copper, 0, -0.02, 0, { shadow: false, receive: false });

  addBox(ground, 14.9, 0.14, 29.6, PALETTE.ink2, -7.45, 0.03, 0, { shadow: false });
  addBox(ground, 14.9, 0.14, 29.6, PALETTE.paper2, 7.45, 0.03, 0, { shadow: false });

  // South approach: a bridge into the diorama, used by the first-person shot.
  const approach = new THREE.Group();
  ground.add(approach);
  addBox(approach, 7.2, 0.42, 10.8, PALETTE.ink, 0, -0.2, 20.3, { shadow: true, receive: true });
  addBox(approach, 2.7, 0.035, 10.8, PALETTE.asphalt, 0, 0.03, 20.3, { shadow: false });
  addBox(approach, 0.055, 0.012, 10.4, PALETTE.amberHot, 0, 0.06, 20.3, { basic: true, shadow: false });
  for (const side of [-1, 1]) {
    addBox(approach, 0.9, 0.09, 10.8, side < 0 ? PALETTE.ink3 : PALETTE.paper2, side * 1.8, 0.0, 20.3, { shadow: false });
    addBox(approach, 0.7, 0.012, 10.8, PALETTE.paper, side * 1.8, 0.06, 20.3, { basic: true, shadow: false });
    addBox(approach, 0.045, 0.05, 10.8, PALETTE.amber, side * 3.55, 0.06, 20.3, { basic: true, shadow: false });
  }
  for (const z of [16.4, 19.1, 21.8, 24.5]) {
    for (const side of [-1, 1]) {
      addBox(approach, 0.05, 1.55, 0.05, PALETTE.ink, side * 2.55, 0.78, z, { shadow: false });
      addBox(approach, 0.16, 0.07, 0.16, PALETTE.amber, side * 2.55, 1.6, z, { basic: true, shadow: false });
      addGlow(approach, PALETTE.amberHot, side * 2.55, 1.58, z, 1.15);
    }
  }
  for (let stripe = -0.9; stripe <= 0.95; stripe += 0.3) {
    addBox(approach, 0.12, 0.012, 0.5, PALETTE.paper, stripe, 0.075, 15.15, { basic: true, shadow: false });
  }

  // The canal is the seam between ink and paper, crossed by three survey bridges.
  addBox(ground, 0.58, 0.05, 29.6, PALETTE.teal, 0, 0.1, 0, { shadow: false, receive: false });
  addBox(ground, 0.7, 0.02, 29.6, PALETTE.amberHot, 0.36, 0.075, 0, { shadow: false, receive: false, basic: true });
  addBox(ground, 0.7, 0.02, 29.6, PALETTE.amberHot, -0.36, 0.075, 0, { shadow: false, receive: false, basic: true });
  for (const bridgeZ of [-9, 0, 9]) {
    addBox(ground, 2.5, 0.16, 1.25, PALETTE.paper3, 0, 0.12, bridgeZ, { shadow: false });
    addBox(ground, 2.5, 0.03, 0.08, PALETTE.amber, 0, 0.21, bridgeZ - 0.42, { basic: true, shadow: false });
    addBox(ground, 2.5, 0.03, 0.08, PALETTE.amber, 0, 0.21, bridgeZ + 0.42, { basic: true, shadow: false });
  }

  const roads = new THREE.Group();
  ground.add(roads);
  // South boulevard: the first-person entrance.
  addBox(roads, 2.7, 0.035, 11.2, PALETTE.asphalt, 0, 0.11, 8.35, { shadow: false, receive: true });
  addBox(roads, 0.055, 0.012, 8.8, PALETTE.amberHot, 0, 0.138, 8.4, { basic: true, shadow: false, receive: false });
  for (let z = 4.6; z < 13.2; z += 1.25) {
    addBox(roads, 0.05, 0.012, 0.55, PALETTE.amberHot, 0, 0.14, z, { basic: true, shadow: false, receive: false });
  }
  for (const side of [-1, 1]) {
    addBox(roads, 0.85, 0.09, 11.2, side < 0 ? 0x37412f : 0xc8b89b, 0, 0.08, 8.35);
    addBox(roads, 0.85, 0.01, 11.2, PALETTE.paper, side * 1.66, 0.135, 8.35, { basic: true, shadow: false, receive: false });
  }
  // East-west and north avenues.
  for (const x of [-8.2, 8.2]) {
    addBox(roads, 7.4, 0.035, 2.3, PALETTE.asphalt, x, 0.11, 0, { shadow: false });
    for (let offset = -3.2; offset < 3.4; offset += 1.15) {
      addBox(roads, 0.5, 0.012, 0.05, PALETTE.amberHot, x + offset, 0.14, 0, { basic: true, shadow: false });
    }
  }
  addBox(roads, 2.3, 0.035, 7.4, PALETTE.asphalt, 0, 0.11, -8.2, { shadow: false });
  for (let offset = -3.2; offset < 3.4; offset += 1.15) {
    addBox(roads, 0.05, 0.012, 0.5, PALETTE.amberHot, 0, 0.14, -8.2 + offset, { basic: true, shadow: false });
  }
  for (const [x, z] of [[-1.6, 12.95], [1.6, 12.95], [-1.6, 4.15], [1.6, 4.15]]) {
    for (let stripe = -0.55; stripe <= 0.55; stripe += 0.28) {
      addBox(roads, 0.12, 0.012, 0.42, PALETTE.paper, x + stripe, 0.145, z, { basic: true, shadow: false });
    }
  }

  // The plaza is the survey datum; every district radiates from it.
  const plaza = new THREE.Group();
  ground.add(plaza);
  const plazaDisc = new THREE.Mesh(new THREE.CylinderGeometry(3.9, 3.9, 0.16, 48), mat(PALETTE.ink, 0.86));
  plazaDisc.position.y = 0.11;
  plazaDisc.receiveShadow = true;
  plaza.add(plazaDisc);
  const plazaInner = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.55, 0.17, 40), mat(PALETTE.ink2, 0.82));
  plazaInner.position.y = 0.12;
  plaza.add(plazaInner);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.48, 0.035, 8, 72), new THREE.MeshBasicMaterial({ color: PALETTE.amber }));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.2;
  plaza.add(ring);
  const innerRing = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.018, 6, 52), new THREE.MeshBasicMaterial({ color: PALETTE.paper2 }));
  innerRing.rotation.x = Math.PI / 2;
  innerRing.position.y = 0.21;
  plaza.add(innerRing);
  for (let spoke = 0; spoke < 8; spoke += 1) {
    const angle = (spoke / 8) * Math.PI * 2;
    const length = 1.75;
    const line = addBox(plaza, 0.035, 0.012, length, PALETTE.paper2, Math.sin(angle) * 2.55, 0.205, Math.cos(angle) * 2.55, { basic: true, shadow: false });
    line.rotation.y = angle;
  }
  // A survey needle marks the city datum.
  addBox(plaza, 0.5, 0.35, 0.5, PALETTE.ink, 0, 0.32, 0, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.8 });
  addBox(plaza, 0.22, 3.4, 0.22, PALETTE.ink, 0, 2.1, 0, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.75 });
  addBox(plaza, 0.035, 2.9, 0.28, PALETTE.amber, 0, 2.15, 0, { basic: true, shadow: false });
  addGlow(plaza, PALETTE.amberHot, 0, 3.9, 0, 1.5);
  const pulseRing = new THREE.Mesh(
    new THREE.TorusGeometry(3.5, 0.025, 6, 72),
    new THREE.MeshBasicMaterial({ color: PALETTE.amber, transparent: true, opacity: 0.0, depthWrite: false }),
  );
  pulseRing.rotation.x = Math.PI / 2;
  pulseRing.position.y = 0.24;
  plaza.add(pulseRing);

  /* ------------------------------------------------------------- districts */

  const districtGroups = [];
  const clickables = [];

  function plinth(group, width, depth, tone) {
    const slab = addBox(group, width, 0.42, depth, tone, 0, 0.21, 0, { roughness: 0.86 });
    slab.receiveShadow = true;
    return slab;
  }

  function lightStrip(parent, width, height, depth, color, x, y, z) {
    return addBox(parent, width, height, depth, color, x, y, z, { basic: true, shadow: false, receive: false });
  }

  function layoutDistrict() {
    const group = new THREE.Group();
    group.position.set(DISTRICTS[0].x, 0, DISTRICTS[0].z);
    plinth(group, 6.7, 6.4, 0x263025);

    // Low drafting studio with a bone facade and a lit roof grid.
    addBox(group, 4.5, 2.35, 2.7, PALETTE.paper, -0.65, 1.6, -0.85, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.3 });
    addBox(group, 4.5, 0.09, 2.7, PALETTE.paper3, -0.65, 2.82, -0.85, { shadow: false });
    for (let line = -1.6; line <= 1.7; line += 0.72) {
      addBox(group, 0.028, 0.012, 2.2, PALETTE.amber, -0.65 + line, 2.875, -0.85, { basic: true, shadow: false, receive: false });
    }
    for (let line = -0.85; line <= 0.9; line += 0.58) {
      addBox(group, 3.9, 0.012, 0.028, PALETTE.amber, -0.65, 2.878, -0.85 + line, { basic: true, shadow: false, receive: false });
    }
    // Sawtooth studio lights.
    for (let tooth = -1.55; tooth <= 1.7; tooth += 1.05) {
      addBox(group, 0.52, 0.42, 0.05, PALETTE.ink, -0.65 + tooth, 2.55, 0.52, { shadow: false });
      lightStrip(group, 0.36, 0.06, 0.02, PALETTE.amberHot, -0.65 + tooth, 2.6, 0.555);
    }
    for (const y of [0.95, 1.55, 2.15]) {
      lightStrip(group, 2.5, 0.075, 0.025, PALETTE.amber, -0.8, y, 0.51);
    }
    addBox(group, 1.1, 1.05, 0.06, PALETTE.ink, -2.1, 0.94, 0.515, { shadow: false });
    lightStrip(group, 0.58, 0.045, 0.02, PALETTE.amberHot, -2.1, 1.24, 0.55);
    addBox(group, 0.72, 0.08, 0.5, PALETTE.ink, -2.1, 1.44, 0.82, { shadow: false });

    addBox(group, 2.25, 1.85, 3.2, PALETTE.paper2, 1.7, 1.34, 1.05, { edges: true, edgeColor: PALETTE.teal, edgeOpacity: 0.36 });
    addBox(group, 2.25, 0.08, 3.2, PALETTE.paper3, 1.7, 2.3, 1.05, { shadow: false });
    for (const y of [0.8, 1.32, 1.84]) {
      lightStrip(group, 0.025, 0.06, 2.1, PALETTE.amber, 0.565, y, 1.05);
    }
    // Courtyard model and pool.
    addBox(group, 1.65, 0.12, 1.25, PALETTE.ink, 1.62, 0.48, 1.05, { shadow: false });
    addBox(group, 1.55, 0.05, 1.15, PALETTE.teal, 1.62, 0.55, 1.05, { shadow: false });
    addBox(group, 1.15, 0.04, 0.08, PALETTE.amber, 1.62, 0.575, 0.5, { basic: true, shadow: false });
    addBox(group, 2.1, 0.06, 1.6, PALETTE.paper3, 1.6, 0.47, 2.15, { shadow: false });
    for (const [mx, mz, mh] of [[1.2, 1.95, 0.42], [1.7, 2.1, 0.68], [2.1, 1.9, 0.3], [1.62, 2.4, 0.5]]) {
      addBox(group, 0.26, mh, 0.26, mh > 0.6 ? PALETTE.amber : PALETTE.paper, mx, 0.5 + mh / 2, mz, { shadow: false, edges: true, edgeColor: PALETTE.ink, edgeOpacity: 0.4 });
    }
    // Survey crane.
    addBox(group, 0.09, 5.3, 0.09, PALETTE.copper, -2.65, 2.68, 1.55, { shadow: true });
    addBox(group, 3.4, 0.09, 0.09, PALETTE.copper, -1.1, 5.3, 1.55, { shadow: true });
    addBox(group, 0.9, 0.3, 0.5, PALETTE.ink, -2.6, 5.15, 1.55, { shadow: true });
    addBox(group, 0.025, 1.5, 0.025, PALETTE.amber, -0.1, 4.5, 1.55, { basic: true, shadow: false });
    addGlow(group, PALETTE.amberHot, -0.1, 3.75, 1.55, 0.7);
    for (let step = 0; step < 4; step += 1) {
      addBox(group, 1.6 - step * 0.28, 0.12, 0.34, PALETTE.paper3, -0.65, 0.46 + step * 0.12, 1.02 + step * 0.26, { shadow: false });
    }
    group.userData.anchor = new THREE.Vector3(0, 3.35, 0);
    return group;
  }

  function liveDistrict() {
    const group = new THREE.Group();
    group.position.set(DISTRICTS[1].x, 0, DISTRICTS[1].z);
    plinth(group, 6.9, 6.6, PALETTE.paper3);

    const podium = addBox(group, 4.9, 2.9, 4.3, PALETTE.ink, 0, 1.86, 0, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.45 });
    addBox(group, 4.9, 0.1, 4.3, PALETTE.ink3, 0, 3.36, 0, { shadow: false });
    for (const y of [1.2, 2.15]) {
      for (let x = -1.55; x <= 1.6; x += 0.78) {
        lightStrip(group, 0.34, 0.08, 0.025, y > 1.5 ? PALETTE.amberHot : PALETTE.amber, x, y, 2.165);
      }
      for (let z = -1.2; z <= 1.3; z += 0.84) {
        lightStrip(group, 0.025, 0.08, 0.34, PALETTE.amber, 2.465, y, z);
      }
    }
    // Arcade.
    for (const x of [-1.75, -0.6, 0.6, 1.75]) {
      addBox(group, 0.16, 2.0, 0.16, PALETTE.paper2, x, 1.35, 2.55, { shadow: true });
      addGlow(group, PALETTE.amberHot, x, 0.35, 2.55, 0.55);
    }
    addBox(group, 5.5, 0.18, 1.3, PALETTE.ink, 0, 2.45, 2.5, { shadow: true });
    lightStrip(group, 4.6, 0.035, 0.05, PALETTE.amberHot, 0, 2.35, 2.52);

    const shaft = addBox(group, 3.25, 4.6, 3.1, PALETTE.ink, 0.15, 5.75, -0.2, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.48 });
    for (const y of [4.35, 5.35, 6.35, 7.35]) {
      lightStrip(group, 2.0, 0.1, 0.025, y > 6.5 ? PALETTE.amberHot : PALETTE.amber, 0.15, y, 1.36);
    }
    for (const z of [-1.05, -0.15, 0.75]) {
      lightStrip(group, 0.025, 0.85, 0.11, PALETTE.amberHot, 1.785, 6.0, z);
    }
    addBox(group, 2.05, 3.0, 1.95, PALETTE.ink2, 0.15, 9.55, -0.2, { edges: true, edgeColor: PALETTE.paper2, edgeOpacity: 0.4 });
    for (const y of [8.55, 9.35, 10.15]) {
      lightStrip(group, 1.5, 0.06, 0.025, PALETTE.amberHot, 0.15, y, 0.79);
    }
    addBox(group, 2.3, 0.16, 2.2, PALETTE.amber, 0.15, 11.13, -0.2, { shadow: true });
    addBox(group, 0.14, 3.1, 0.14, PALETTE.ink, 0.15, 12.75, -0.2, { shadow: true });
    addGlow(group, PALETTE.red, 0.15, 14.35, -0.2, 1.0);
    const beacon = addBox(group, 0.17, 0.17, 0.17, PALETTE.red, 0.15, 14.3, -0.2, { basic: true, shadow: false });
    beacon.material = beacon.material.clone();

    // Broadcast rings.
    const signalRings = [];
    for (let index = 0; index < 2; index += 1) {
      const signal = new THREE.Mesh(
        new THREE.TorusGeometry(1.65 + index * 0.55, 0.018, 6, 64),
        new THREE.MeshBasicMaterial({ color: PALETTE.amberHot, transparent: true, opacity: 0.5, depthWrite: false }),
      );
      signal.rotation.x = Math.PI / 2;
      signal.position.set(0.15, 10.05 + index * 0.28, -0.2);
      group.add(signal);
      signalRings.push(signal);
    }
    // Rooftop dishes.
    for (const [x, z, tilt] of [[-1.0, 0.45, -0.4], [1.3, -0.7, 0.6]]) {
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.12, 0.16, 16), mat(PALETTE.paper2, 0.5, 0.15));
      dish.position.set(0.15 + x, 11.5, -0.2 + z);
      dish.rotation.z = tilt;
      group.add(dish);
    }
    group.userData.signalRings = signalRings;
    group.userData.beacon = beacon;
    group.userData.anchor = new THREE.Vector3(0.15, 12.05, -0.2);
    return group;
  }

  function compareDistrict() {
    const group = new THREE.Group();
    group.position.set(DISTRICTS[2].x, 0, DISTRICTS[2].z);
    plinth(group, 6.8, 6.4, PALETTE.paper3);

    const left = addBox(group, 1.5, 5.5, 3.1, PALETTE.ink, -1.25, 3.15, -0.3, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.4 });
    const right = addBox(group, 1.4, 4.8, 3.1, PALETTE.paper, 1.25, 2.8, -0.3, { edges: true, edgeColor: PALETTE.teal, edgeOpacity: 0.45 });
    for (const y of [1.5, 2.35, 3.2, 4.05, 4.9]) {
      lightStrip(group, 0.06, 0.09, 2.1, PALETTE.amberHot, -0.49, y, -0.3);
    }
    for (const y of [1.4, 2.25, 3.1, 3.95]) {
      lightStrip(group, 0.06, 0.07, 2.1, PALETTE.teal, 0.54, y, -0.3);
    }
    // Bridge between the pair.
    addBox(group, 2.9, 0.32, 1.25, PALETTE.copper, 0, 3.35, -0.3, { shadow: true, edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.5 });
    lightStrip(group, 2.6, 0.035, 0.9, PALETTE.amberHot, 0, 3.17, -0.3);
    for (const x of [-0.8, 0.8]) {
      addBox(group, 0.06, 0.7, 0.06, PALETTE.ink, x, 3.7, -0.85, { shadow: false });
    }
    // Roof caps and masts.
    addBox(group, 1.7, 0.12, 3.3, PALETTE.amber, -1.25, 5.96, -0.3, { shadow: true });
    addBox(group, 1.6, 0.12, 3.3, PALETTE.teal, 1.25, 5.26, -0.3, { shadow: true });
    addBox(group, 0.06, 1.5, 0.06, PALETTE.ink, -1.25, 6.75, -0.3, { shadow: false });
    addGlow(group, PALETTE.amberHot, -1.25, 7.55, -0.3, 0.7);
    // Reflecting pool on the approach.
    addBox(group, 4.6, 0.12, 1.05, PALETTE.ink, 0, 0.48, 2.1, { shadow: false });
    addBox(group, 4.4, 0.05, 0.86, PALETTE.teal, 0, 0.55, 2.1, { shadow: false });
    for (let ripple = -1.8; ripple <= 1.9; ripple += 0.62) {
      addBox(group, 0.03, 0.015, 0.62, PALETTE.paper, ripple, 0.585, 2.1, { basic: true, shadow: false });
    }
    addBox(group, 0.9, 0.08, 0.34, PALETTE.amber, 0, 0.45, 2.92, { shadow: false });
    group.userData.anchor = new THREE.Vector3(0, 6.35, -0.3);
    return group;
  }

  function archiveDistrict() {
    const group = new THREE.Group();
    group.position.set(DISTRICTS[3].x, 0, DISTRICTS[3].z);
    plinth(group, 6.6, 6.3, 0x263025);

    const lower = addBox(group, 4.7, 1.95, 4.7, PALETTE.copper, 0, 1.42, 0, { edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.4 });
    const middle = addBox(group, 3.65, 1.75, 3.65, PALETTE.ink, 0, 3.27, 0, { edges: true, edgeColor: PALETTE.paper2, edgeOpacity: 0.35 });
    const top = addBox(group, 2.6, 1.6, 2.6, PALETTE.paper, 0, 4.95, 0, { edges: true, edgeColor: PALETTE.teal, edgeOpacity: 0.45 });
    for (const [box, width, height, z] of [[lower, 3.7, 0.09, 2.36], [middle, 2.8, 0.08, 1.83], [top, 1.9, 0.07, 1.31]]) {
      for (let row = 0; row < 3; row += 1) {
        lightStrip(group, width, 0.035, 0.02, PALETTE.amberHot, 0, box.position.y - height + row * 0.28, z);
      }
      for (let column = -0.34; column <= 0.35; column += 0.17) {
        lightStrip(group, 0.025, 0.72, 0.02, PALETTE.amber, column * width, box.position.y - height / 2 + 0.12, z);
      }
    }
    addBox(group, 1.5, 0.5, 0.9, PALETTE.ink, 0, 5.98, 0.9, { shadow: true });
    addBox(group, 1.15, 0.08, 0.62, PALETTE.amberHot, 0, 6.24, 0.9, { basic: true, shadow: false });
    addGlow(group, PALETTE.amberHot, 0, 6.35, 0.9, 1.0);
    addBox(group, 0.05, 2.1, 0.05, PALETTE.ink, 1.75, 3.5, 1.75, { shadow: false });
    addGlow(group, PALETTE.red, 1.75, 4.58, 1.75, 0.55);
    // Entry steps.
    for (let step = 0; step < 3; step += 1) {
      addBox(group, 2.5 - step * 0.22, 0.14, 0.38, PALETTE.paper3, 0, 0.46 + step * 0.14, 2.4 + step * 0.24, { shadow: false });
    }
    lightStrip(group, 0.9, 1.1, 0.03, PALETTE.ink, 0, 1.24, 2.37);
    lightStrip(group, 0.05, 0.8, 0.02, PALETTE.amberHot, 0, 1.24, 2.39);
    group.userData.anchor = new THREE.Vector3(2.4, 7.4, -1.2);
    return group;
  }

  const builders = {
    layout: layoutDistrict,
    live: liveDistrict,
    compare: compareDistrict,
    archive: archiveDistrict,
  };

  for (const data of DISTRICTS) {
    const group = builders[data.id]();
    group.traverse((item) => {
      if (item.isMesh) {
        item.userData.district = data.id;
        clickables.push(item);
      }
    });
    const selection = addBox(
      group,
      6.9,
      0.03,
      6.6,
      PALETTE.amber,
      0,
      0.44,
      0,
      { basic: true, shadow: false, receive: false },
    );
    selection.material = new THREE.MeshBasicMaterial({
      color: PALETTE.amber,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    group.userData.selection = selection;
    group.userData.baseY = 0;
    districtGroups.push({ data, group, selection, pop: 0 });
    scene.add(group);
  }

  /* --------------------------------------------------------------- street */

  const street = new THREE.Group();
  ground.add(street);

  function shop(x, z, width, depth, height, bodyColor, awningColor, signColor, side) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    addBox(group, width, height, depth, bodyColor, 0, height / 2 + 0.12, 0, { edges: true, edgeColor: side < 0 ? PALETTE.amber : PALETTE.ink, edgeOpacity: 0.28 });
    addBox(group, width + 0.08, 0.1, depth + 0.08, side < 0 ? PALETTE.paper3 : PALETTE.ink2, 0, height + 0.16, 0, { shadow: false });
    const faceX = -side * (width / 2 + 0.011);
    lightStrip(group, 0.025, 0.5, depth * 0.52, signColor, faceX, 0.72, 0);
    lightStrip(group, 0.025, 0.06, depth * 0.7, PALETTE.amberHot, faceX, height - 0.38, 0);
    addBox(group, 0.5, 0.08, depth * 0.76, awningColor, -side * (width / 2 + 0.26), 1.55, 0, { shadow: true });
    addBox(group, 0.06, 0.36, 0.06, PALETTE.ink, -side * (width / 2 + 0.46), 1.36, -depth * 0.3, { shadow: false });
    addBox(group, 0.06, 0.36, 0.06, PALETTE.ink, -side * (width / 2 + 0.46), 1.36, depth * 0.3, { shadow: false });
    addGlow(group, PALETTE.amberHot, -side * (width / 2 + 0.2), 1.0, 0, 0.62);
    if (height > 3.5) {
      addBox(group, 0.55, 0.5, 0.55, PALETTE.ink, width * 0.1, height + 0.46, -depth * 0.18, { shadow: true });
    }
    street.add(group);
  }

  for (let index = 0; index < 4; index += 1) {
    const z = 6.4 + index * 2.15;
    shop(-3.45, z, 1.75, 1.85, [2.7, 3.35, 2.35, 2.95][index], index % 2 ? PALETTE.paper2 : PALETTE.paper, index % 2 ? PALETTE.teal : PALETTE.copper, index % 2 ? PALETTE.tealLight : PALETTE.amberHot, -1);
    shop(3.45, z, 1.75, 1.85, [2.45, 3.1, 3.4, 2.55][index], index % 2 ? PALETTE.ink : PALETTE.ink2, index % 2 ? PALETTE.copper : PALETTE.teal, index % 2 ? PALETTE.amberHot : PALETTE.tealLight, 1);
  }

  // South gate frames the boulevard in the city view.
  for (const side of [-1, 1]) {
    addBox(street, 0.1, 3.1, 0.1, PALETTE.ink, side * 1.78, 1.65, 14.7, { shadow: true });
    addBox(street, 0.2, 0.08, 0.2, PALETTE.amber, side * 1.78, 3.24, 14.7, { basic: true, shadow: false });
  }
  addBox(street, 3.75, 0.07, 0.09, PALETTE.copper, 0, 3.24, 14.7, { shadow: true });
  lightStrip(street, 3.35, 0.02, 0.04, PALETTE.amberHot, 0, 3.19, 14.7);

  // The street figure stays put while the camera detaches during the intro.
  const avatar = new THREE.Group();
  avatar.position.set(0.12, 0, 19.0);
  const coat = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.21, 0.78, 10), mat(PALETTE.ink, 0.9));
  coat.position.y = 0.98;
  coat.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10), mat(PALETTE.paper3, 0.86));
  head.position.y = 1.55;
  head.castShadow = true;
  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.032, 6, 14), mat(PALETTE.amber, 0.8));
  scarf.position.y = 1.4;
  scarf.rotation.x = Math.PI / 2;
  addBox(avatar, 0.24, 0.32, 0.12, PALETTE.amber, 0, 1.0, 0.17, { shadow: true });
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.58, 0.12), mat(PALETTE.ink2, 0.9));
    leg.position.set(side * 0.08, 0.3, 0);
    leg.castShadow = true;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.5, 0.09), mat(PALETTE.ink2, 0.9));
    arm.position.set(side * 0.23, 1.0, 0);
    arm.castShadow = true;
    avatar.add(leg, arm);
  }
  avatar.add(coat, head, scarf);
  street.add(avatar);

  const trees = new THREE.Group();
  ground.add(trees);
  function tree(x, z, scale = 1) {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.055 * scale, 0.08 * scale, 0.72 * scale, 6), mat(0x6b4a2f, 0.94));
    trunk.position.set(x, 0.38 * scale, z);
    trunk.castShadow = true;
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.44 * scale, 1), mat(PALETTE.teal, 0.86));
    crown.position.set(x, 1.02 * scale, z);
    crown.scale.set(0.92, 1.25, 0.92);
    crown.castShadow = true;
    trees.add(trunk, crown);
  }
  for (const [x, z, scale] of [
    [-2.05, 5.5, 0.9], [2.05, 6.5, 0.85], [-2.05, 9.4, 1.0], [2.05, 10.6, 0.92],
    [-2.05, 12.2, 0.78], [2.05, 12.9, 0.8], [-10.8, -6.2, 1.2], [10.9, 6.4, 1.1],
    [-10.4, 7.4, 0.95], [10.6, -7.6, 1.0], [-4.2, -10.7, 1.15], [4.4, 10.9, 0.9],
    [9.0, 9.6, 1.05], [12.6, 9.9, 0.95], [9.4, 12.8, 0.9], [13.0, 12.6, 1.1],
  ]) tree(x, z, scale);

  // A small garden and pavilion fill the south-east corner of the model.
  const garden = new THREE.Group();
  garden.position.set(11.1, 0, 11.2);
  ground.add(garden);
  addBox(garden, 5.0, 0.2, 4.0, PALETTE.ink2, 0, 0.16, 0, { receive: true });
  addBox(garden, 3.6, 0.05, 1.7, PALETTE.teal, 0, 0.28, 0, { shadow: false });
  addBox(garden, 3.8, 0.06, 0.09, PALETTE.amber, 0, 0.3, -0.94, { basic: true, shadow: false });
  addBox(garden, 3.8, 0.06, 0.09, PALETTE.amber, 0, 0.3, 0.94, { basic: true, shadow: false });
  for (const [x, z] of [[-1.35, -1.15], [1.35, -1.15], [-1.35, 1.15], [1.35, 1.15]]) {
    addBox(garden, 0.08, 2.1, 0.08, PALETTE.ink, x, 1.2, z, { shadow: true });
  }
  addBox(garden, 3.5, 0.14, 3.1, PALETTE.paper2, 0, 2.3, 0, { shadow: true, edges: true, edgeColor: PALETTE.amber, edgeOpacity: 0.35 });
  lightStrip(garden, 2.9, 0.03, 0.05, PALETTE.amberHot, 0, 2.22, -0.8);
  addGlow(garden, PALETTE.amberHot, 0, 1.8, 0, 1.3);

  const lamps = new THREE.Group();
  ground.add(lamps);
  function lamp(x, z) {
    addBox(lamps, 0.05, 1.55, 0.05, PALETTE.ink, x, 0.9, z, { shadow: false });
    addBox(lamps, 0.16, 0.07, 0.16, PALETTE.amber, x, 1.72, z, { basic: true, shadow: false });
    addGlow(lamps, PALETTE.amberHot, x, 1.7, z, 1.15);
  }
  for (const z of [5.8, 8.15, 10.5, 12.85]) {
    lamp(-1.95, z);
    lamp(1.95, z);
  }
  for (const [x, z] of [[-4.1, 0], [4.1, 0], [0, -4.1], [0, 4.1]]) lamp(x, z);

  /* ---------------------------------------------------------------- skyline */

  const skyline = new THREE.Group();
  ground.add(skyline);
  const SKYLINE = [
    [-11.8, -1.8, 2.6, 2.2, 4.8, PALETTE.paper2, "west"],
    [-11.4, 2.6, 2.4, 2.6, 3.2, PALETTE.ink3, "west"],
    [-11.9, 5.4, 2.2, 2.0, 5.6, PALETTE.ink2, "west"],
    [-9.6, 10.8, 3.4, 2.0, 2.7, PALETTE.paper3, "west"],
    [-4.6, -11.6, 3.0, 2.2, 3.6, PALETTE.paper2, "north"],
    [0.2, -11.9, 2.5, 2.0, 5.2, PALETTE.ink3, "north"],
    [4.8, -11.7, 2.8, 2.3, 4.3, PALETTE.ink2, "north"],
    [9.8, -10.8, 3.2, 2.1, 3.1, PALETTE.paper3, "east"],
    [11.9, -6.4, 2.3, 2.6, 4.6, PALETTE.ink3, "east"],
    [12.0, 1.6, 2.1, 2.4, 3.4, PALETTE.ink2, "east"],
    [11.7, 7.8, 2.5, 2.2, 2.5, PALETTE.paper2, "east"],
    [8.6, 11.9, 3.0, 2.0, 2.1, PALETTE.ink3, "east"],
  ];
  for (const [x, z, width, depth, height, color, side] of SKYLINE) {
    const block = addBox(skyline, width, height, depth, color, x, height / 2 + 0.1, z, { edges: true, edgeColor: side === "west" ? PALETTE.amber : PALETTE.ink, edgeOpacity: 0.24 });
    for (let level = 0.8; level < height - 0.4; level += 0.82) {
      for (let row = -1; row <= 1; row += 1) {
        lightStrip(skyline, 0.022, 0.07, 0.3, (level + row) % 1.6 < 0.8 ? PALETTE.amberHot : PALETTE.paper2, x + (side === "east" ? -width / 2 - 0.012 : width / 2 + 0.012), level, z + row * 0.5);
      }
    }
    if (height > 4.5) {
      addBox(skyline, 0.06, 1.1, 0.06, PALETTE.ink, x, height + 0.65, z, { shadow: false });
      addGlow(skyline, PALETTE.red, x, height + 1.25, z, 0.55);
    }
  }

  // A distant, fogged skyline gives the street shot a horizon beyond the model.
  const farCity = new THREE.Group();
  ground.add(farCity);
  addBox(farCity, 80, 0.9, 18, 0x0a0f0b, 0, -1.25, -34, { shadow: false, receive: false });
  const farWindows = new THREE.MeshBasicMaterial({ color: 0x6d5832 });
  const FAR_BLOCKS = [
    [-28, -32, 5.5, 5.0, 5.5], [-21, -36, 4.5, 4.0, 7.5], [-14, -31, 6.5, 5.0, 4.5],
    [-7, -35, 5.5, 5.0, 6.5], [0, -33, 8.0, 5.5, 5.0], [8, -36, 5.0, 4.5, 8.0],
    [15, -31, 6.0, 5.0, 4.5], [22, -35, 4.5, 5.0, 6.0], [29, -33, 5.5, 4.0, 4.0],
  ];
  for (const [x, z, width, depth, height] of FAR_BLOCKS) {
    addBox(farCity, width, height, depth, 0x121a14, x, height / 2 - 0.8, z, { shadow: false, receive: false });
    addBox(farCity, width + 0.1, 0.1, depth + 0.1, 0x1b261c, x, height - 0.75, z, { shadow: false, receive: false });
    const face = z + depth / 2 + 0.011;
    for (let level = 1.5; level < height - 1.2; level += 1.15) {
      for (let column = -1; column <= 1; column += 1) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.02), farWindows);
        strip.position.set(x + column * (width * 0.25), level, face);
        farCity.add(strip);
      }
    }
    if (height > 9) {
      addBox(farCity, 0.05, 1.5, 0.05, 0x121a14, x, height + 0.35, z, { shadow: false, receive: false });
      addGlow(farCity, PALETTE.red, x, height + 1.1, z, 0.5);
    }
  }
  const horizonGlow = addGlow(farCity, 0x8f5c26, 0, 5, -46, 44);
  horizonGlow.material.opacity = 0.16;

  /* ----------------------------------------------------------- life layers */

  const CROWD_COUNT = 96;
  const crowdGeometry = new THREE.BufferGeometry();
  const crowdPositions = new Float32Array(CROWD_COUNT * 3);
  const crowdColors = new Float32Array(CROWD_COUNT * 3);
  const crowdState = [];
  const citizenColors = [PALETTE.amber, PALETTE.paper, PALETTE.tealLight];
  for (let index = 0; index < CROWD_COUNT; index += 1) {
    const color = new THREE.Color(citizenColors[index % citizenColors.length]);
    crowdColors[index * 3] = color.r;
    crowdColors[index * 3 + 1] = color.g;
    crowdColors[index * 3 + 2] = color.b;
    if (index < 56) {
      crowdState.push({
        kind: "street",
        side: index % 2 === 0 ? -1 : 1,
        z: 4.4 + Math.random() * 9.2,
        speed: 0.5 + Math.random() * 0.85,
        sway: Math.random() * 6.28,
      });
    } else {
      crowdState.push({
        kind: "plaza",
        angle: Math.random() * Math.PI * 2,
        radius: 2.1 + Math.random() * 1.55,
        speed: (0.1 + Math.random() * 0.24) * (index % 2 === 0 ? 1 : -1),
      });
    }
  }
  for (const stateItem of crowdState) {
    if (stateItem.kind === "street") {
      stateItem.x = stateItem.side * (1.55 + Math.random() * 0.35);
    } else {
      stateItem.x = Math.cos(stateItem.angle) * stateItem.radius;
      stateItem.z = Math.sin(stateItem.angle) * stateItem.radius;
    }
  }
  crowdGeometry.setAttribute("position", new THREE.BufferAttribute(crowdPositions, 3));
  crowdGeometry.setAttribute("color", new THREE.BufferAttribute(crowdColors, 3));
  const crowd = new THREE.Points(crowdGeometry, new THREE.PointsMaterial({
    size: 0.115,
    vertexColors: true,
    transparent: true,
    opacity: 0.96,
    sizeAttenuation: true,
  }));
  ground.add(crowd);

  const cars = [];
  const carColors = [PALETTE.paper, PALETTE.amber, PALETTE.ink3, PALETTE.copper];
  for (let index = 0; index < 12; index += 1) {
    const direction = index % 2 === 0 ? 1 : -1;
    const group = new THREE.Group();
    addBox(group, 0.3, 0.17, 0.62, carColors[index % carColors.length], 0, 0.24, 0, { shadow: true, roughness: 0.4 });
    addBox(group, 0.24, 0.14, 0.3, PALETTE.ink, 0, 0.38, -0.06, { shadow: true, roughness: 0.35 });
    addGlow(group, PALETTE.amberHot, 0, 0.25, direction * 0.4, 0.45);
    addGlow(group, PALETTE.red, 0, 0.25, -direction * 0.4, 0.3);
    group.position.set(direction * 0.62, 0.1, 4.2 + index * 0.74);
    group.rotation.y = direction > 0 ? 0 : Math.PI;
    ground.add(group);
    cars.push({ group, direction, speed: 1.6 + (index % 4) * 0.38, z: 4.2 + index * 0.74 });
  }

  /* ---------------------------------------------------------------- markers */

  if (markerLayer) {
    for (const [index, entry] of districtGroups.entries()) {
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "city-marker";
      marker.dataset.district = entry.data.id;
      marker.title = `${entry.data.cn} · ${entry.data.name}`;
      marker.setAttribute("aria-label", `${entry.data.cn} · ${entry.data.name}`);
      marker.innerHTML = `
        <span class="city-marker-chip">
          <b>${String(index + 1).padStart(2, "0")}</b>
          <span class="city-marker-label">
            <strong>${entry.data.name}</strong>
            <small id="city-${entry.data.id}-state">${entry.data.id === "layout" ? "可编辑" : entry.data.id === "archive" ? "暂无记录" : entry.data.id === "compare" ? "无候选" : "待评估"}</small>
          </span>
        </span>
        <i class="city-marker-stem" aria-hidden="true"></i>
        <i class="city-marker-dot" aria-hidden="true"></i>
      `;
      marker.addEventListener("pointerenter", () => setHover(entry.data.id));
      marker.addEventListener("pointerleave", () => setHover(null));
      marker.addEventListener("click", (event) => {
        event.stopPropagation();
        onSelect?.(entry.data.id);
      });
      markerLayer.append(marker);
      entry.marker = marker;
    }
  }

  /* --------------------------------------------------------------- camera */

  let viewScale = 1;
  function framingTarget(config) {
    const target = config.target.clone();
    if (camera.aspect < 0.8) {
      target.x = 0;
      target.y = Math.max(target.y, 2.2);
    }
    return target;
  }
  function positionFor(config) {
    const distance = config.distance * viewScale;
    const target = framingTarget(config);
    const horizontal = distance * Math.cos(config.elevation);
    return new THREE.Vector3(
      target.x + horizontal * Math.sin(config.azimuth),
      target.y + distance * Math.sin(config.elevation),
      target.z + horizontal * Math.cos(config.azimuth),
    );
  }

  function updateCamera() {
    camera.position.copy(positionFor(state));
    camera.lookAt(framingTarget(state));
  }

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    viewScale = 1 + Math.max(0, 0.95 - camera.aspect) * 1.5;
    camera.updateProjectionMatrix();
    updateCamera();
  }

  function projectMarkers() {
    if (!markerLayer) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    for (const entry of districtGroups) {
      if (!entry.marker) continue;
      const anchor = entry.group.localToWorld(entry.group.userData.anchor.clone());
      anchor.project(camera);
      if (anchor.z > 1 || anchor.z < -1) {
        entry.marker.style.visibility = "hidden";
        continue;
      }
      entry.marker.style.visibility = "visible";
      entry.marker.style.left = `${(anchor.x * 0.5 + 0.5) * width}px`;
      entry.marker.style.top = `${(-anchor.y * 0.5 + 0.5) * height}px`;
    }
  }

  let hovered = null;
  function setHover(id) {
    const next = id ? districtGroups.find((entry) => entry.data.id === id) : null;
    if (hovered === next) return;
    if (hovered?.marker) hovered.marker.classList.remove("is-hot");
    hovered = next;
    if (hovered?.marker) hovered.marker.classList.add("is-hot");
    canvas.style.cursor = hovered ? "pointer" : "grab";
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(clickables, false);
    return hits.length ? hits[0].object.userData.district : null;
  }

  let dragging = false;
  let dragDistance = 0;
  let lastPointer = { x: 0, y: 0 };
  let transition = false;

  canvas.addEventListener("pointerdown", (event) => {
    if (transition) return;
    dragging = true;
    dragDistance = 0;
    lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture?.(event.pointerId);
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (event) => {
    if (transition) return;
    if (dragging) {
      const dx = event.clientX - lastPointer.x;
      const dy = event.clientY - lastPointer.y;
      dragDistance += Math.abs(dx) + Math.abs(dy);
      state.azimuth -= dx * 0.0055;
      state.elevation = THREE.MathUtils.clamp(state.elevation + dy * 0.0038, 0.24, 1.04);
      lastPointer = { x: event.clientX, y: event.clientY };
      updateCamera();
      return;
    }
    const id = pick(event);
    setHover(id);
  });
  canvas.addEventListener("pointerup", (event) => {
    if (transition) return;
    dragging = false;
    canvas.releasePointerCapture?.(event.pointerId);
    if (dragDistance < 6) {
      const id = pick(event);
      if (id) onSelect?.(id);
    }
    canvas.style.cursor = hovered ? "pointer" : "grab";
  });
  canvas.addEventListener("pointerleave", () => {
    dragging = false;
    setHover(null);
  });
  canvas.addEventListener("wheel", (event) => {
    if (transition) return;
    event.preventDefault();
    state.distance = THREE.MathUtils.clamp(state.distance + event.deltaY * 0.014, 28, 64);
    updateCamera();
  }, { passive: false });

  function reset() {
    state.azimuth = HOME.azimuth;
    state.elevation = HOME.elevation;
    state.distance = HOME.distance;
    state.target.copy(HOME.target);
    camera.fov = 30;
    camera.updateProjectionMatrix();
    updateCamera();
  }

  const phases = ["street", "rise", "city"];
  function startEnterTransition(onPhase) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      reset();
      return Promise.resolve();
    }
    transition = true;
    reset();

    const start = new THREE.Vector3(0.12, 1.78, 19.0);
    const finalPosition = positionFor(HOME);
    const finalTarget = framingTarget(HOME);
    const arcLift = THREE.MathUtils.clamp(start.distanceTo(finalPosition) * 0.07, 1.4, 4.0);
    const horizontalPath = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(start.x, 0, start.z),
      new THREE.Vector3(start.x, 0, start.z + 5.5),
      new THREE.Vector3(finalPosition.x, 0, finalPosition.z),
    );
    const startTarget = new THREE.Vector3(0.1, 1.55, 0.5);
    const total = 5600;
    const hold = 0.06;
    const begin = performance.now();
    const position = new THREE.Vector3();
    const look = new THREE.Vector3();
    let phase = "";
    camera.fov = 58;
    camera.updateProjectionMatrix();

    return new Promise((resolve) => {
      function frame(now) {
        const elapsed = now - begin;
        const raw = Math.min(1, elapsed / total);
        const travel = Math.min(1, Math.max(0, (raw - hold) / (1 - hold)));
        const eased = smoothstep(travel);
        const ground = horizontalPath.getPoint(eased);
        position.set(
          ground.x,
          THREE.MathUtils.lerp(start.y, finalPosition.y, eased) + Math.sin(Math.PI * eased) * arcLift,
          ground.z,
        );
        look.copy(startTarget).lerp(finalTarget, eased);

        // A small handheld drift that dies away as the camera climbs.
        const drift = (1 - travel) ** 2;
        position.x += Math.sin(elapsed * 0.0012) * 0.04 * drift;
        position.y += Math.sin(elapsed * 0.0021) * 0.015 * drift;

        camera.position.copy(position);
        camera.lookAt(look);
        const fovTravel = smoothstep(Math.min(1, Math.max(0, (travel - 0.16) / 0.84)));
        camera.fov = THREE.MathUtils.lerp(58, 30, fovTravel);
        camera.updateProjectionMatrix();
        const nextPhase = travel < 0.2 ? phases[0] : travel < 0.84 ? phases[1] : phases[2];
        if (nextPhase !== phase) {
          phase = nextPhase;
          onPhase?.(phase);
        }
        if (raw >= 1) {
          reset();
          transition = false;
          resolve();
          return;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  }

  /* ---------------------------------------------------------------- render */

  const clock = new THREE.Clock();
  let active = true;
  let pulse = 0;

  function animate() {
    requestAnimationFrame(animate);
    if (!active) return;
    const delta = Math.min(0.04, clock.getDelta());
    pulse += delta;

    for (const entry of districtGroups) {
      const targetPop = entry.marker?.classList.contains("is-hot") ? 1 : 0;
      entry.pop += (targetPop - entry.pop) * Math.min(1, delta * 10);
      entry.group.position.y = entry.pop * 0.22;
      entry.selection.material.opacity = entry.pop * 0.2;
    }

    const positions = crowdGeometry.attributes.position.array;
    for (let index = 0; index < CROWD_COUNT; index += 1) {
      const citizen = crowdState[index];
      if (citizen.kind === "street") {
        citizen.z -= citizen.speed * delta;
        if (citizen.z < 3.9) citizen.z = 13.85;
        positions[index * 3] = citizen.x + Math.sin(citizen.z * 2.1 + citizen.sway) * 0.09;
        positions[index * 3 + 2] = citizen.z;
      } else {
        citizen.angle += citizen.speed * delta;
        positions[index * 3] = Math.cos(citizen.angle) * citizen.radius;
        positions[index * 3 + 2] = Math.sin(citizen.angle) * citizen.radius;
      }
      positions[index * 3 + 1] = 0.17;
    }
    crowdGeometry.attributes.position.needsUpdate = true;

    for (const car of cars) {
      car.z -= car.direction * car.speed * delta;
      if (car.z < 3.9) car.z = 13.9;
      if (car.z > 13.9) car.z = 3.9;
      car.group.position.z = car.z;
    }

    const live = districtGroups.find((entry) => entry.data.id === "live");
    if (live) {
      for (const [index, ring] of live.group.userData.signalRings.entries()) {
        const wave = (pulse * 0.4 + index * 0.45) % 1;
        ring.scale.setScalar(0.82 + wave * 0.55);
        ring.material.opacity = (1 - wave) * 0.42;
      }
      live.group.userData.beacon.material.color.setHex(
        Math.sin(pulse * 2.4) > 0.2 ? PALETTE.red : 0x4a1712,
      );
    }

    const wave = (pulse % 7.6) / 7.6;
    pulseRing.scale.setScalar(1 + wave * 1.7);
    pulseRing.material.opacity = (1 - wave) * 0.24;

    projectMarkers();
    renderer.render(scene, camera);
  }

  if ("ResizeObserver" in window) {
    new ResizeObserver(() => {
      resize();
      projectMarkers();
    }).observe(canvas);
  } else {
    window.addEventListener("resize", resize);
  }

  resize();
  reset();
  animate();

  return {
    focusDistrict(id) {
      const entry = districtGroups.find((item) => item.data.id === id);
      if (!entry) return Promise.resolve();
      const { x, z } = entry.data;
      const from = {
        target: state.target.clone(),
        distance: state.distance,
        elevation: state.elevation,
        azimuth: state.azimuth,
      };
      const to = {
        target: new THREE.Vector3(x, entry.data.id === "live" ? 6.8 : 3.2, z),
        distance: 17,
        elevation: 0.5,
        azimuth: state.azimuth,
      };
      const start = performance.now();
      const duration = 780;
      return new Promise((resolve) => {
        function frame(now) {
          const raw = Math.min(1, (now - start) / duration);
          const eased = easeInOut(raw);
          state.target.lerpVectors(from.target, to.target, eased);
          state.distance = THREE.MathUtils.lerp(from.distance, to.distance, eased);
          state.elevation = THREE.MathUtils.lerp(from.elevation, to.elevation, eased);
          state.azimuth = THREE.MathUtils.lerp(from.azimuth, to.azimuth, eased);
          updateCamera();
          if (raw < 1) {
            requestAnimationFrame(frame);
          } else {
            resolve();
          }
        }
        requestAnimationFrame(frame);
      });
    },
    reset,
    startEnterTransition,
    setActive(value) {
      active = value;
      if (value) {
        clock.getDelta();
        resize();
      }
    },
    setHover,
  };
}
