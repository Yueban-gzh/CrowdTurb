// CrowdTurb B 模块 · 纯场景预览
//
// 只渲染 scene v0.3 场景文件（墙体/出口/障碍/设施/通道/人群区域），不消费任何
// 仿真轨迹、热力或指标数据；几何合法性判定归 A，本页不做校验结论。
//
// 坐标约定（contracts/README.md）：
//   场景坐标 x 右、y 上，米，原点在场馆左下角；
//   Three.js 映射为 (x, height, -y)；2D 俯视 canvas 用 (H - y) 翻转绘制。
//
// 数据入口：
//   1. 文件选择 / 拖放任意 scene JSON（file:// 下同样可用）
//   2. “加载内置样例”按相对路径 fetch（需要通过 HTTP 访问本页）

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

const WALL_HEIGHT = 1.8;
const OBSTACLE_HEIGHT = 1.2;
const WALL_THIN = 0.15;
const EXIT_MARK_DEPTH = 1.0; // 出口标记向场馆内部延伸的深度（米）

const COLORS = {
  ground: 0x10161f,
  gridLine: 0x223042,
  wall: 0xaac4de,
  wallEdge: 0x7f95ab,
  innerWall: 0x6b7a8c,
  obstacle: 0x454f5c,
  facilityMovable: 0xb98a2e,
  facilityFixed: 0x5a6572,
  passageFloor: 0x2f8f7d,
  barrier: 0x7a4a4a,
  exit: 0x35b96f,
  crowd: 0x2f6fd8,
};

let sceneData = null;      // 归一化后的场景对象
let threeRoot = null;      // 当前 3D 场景组（重建时整体替换）
let renderer3d = null;
let scene3d = null;
let camera3d = null;
let controls3d = null;

const byId = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// 识别复核（B-2）：消费 meta.floorplan.object_map，把 needs_review 的对象高亮。
// 只做展示与定位，不重新识别、不改 A 的几何结论。
// ---------------------------------------------------------------------------

const REVIEW_COLOR = 0xd98a2e; // 琥珀：待确认

// 场景对象稳定 ID → 识别草稿条目
function reviewMap(sd) {
  const map = new Map();
  for (const entry of sd.floorplan?.object_map || []) {
    for (const id of entry.scene_ref?.ids || []) {
      if (!map.has(id)) map.set(id, entry);
    }
  }
  return map;
}

function entryFlags(entry) {
  return {
    review: !!(entry && (entry.needs_review === true || entry.status === 'modified')),
    missing: !!(entry && (entry.missing === true || entry.status === 'missing')),
    unconverted: !!(entry && entry.unconverted === true),
  };
}

function isPendingReview(entry) {
  const flags = entryFlags(entry);
  return flags.review || flags.missing || flags.unconverted;
}

// 信息面板里的复核标签（HTML 片段）
function reviewTagsFor(entry) {
  const flags = entryFlags(entry);
  const tags = [];
  if (flags.review) tags.push('<span class="tag review">待确认</span>');
  if (flags.missing) tags.push('<span class="tag review">映射已删除</span>');
  if (flags.unconverted) tags.push('<span class="tag review">未转换</span>');
  return tags;
}

// 原图叠加状态：开关 + 已加载的底图（data_url 直接解码，坐标仍按原图像素标定）
let floorplanOverlay = false;
let floorplanImage = null;
let floorplanImageKey = '';

function ensureFloorplanImage() {
  const url = sceneData?.floorplan?.data_url;
  if (!url) return;
  if (floorplanImageKey === url) return;
  floorplanImageKey = url;
  floorplanImage = new Image();
  floorplanImage.onload = () => {
    if (floorplanOverlay && !byId('canvas-top').hidden) drawTopView();
  };
  floorplanImage.src = url;
}

// ---------------------------------------------------------------------------
// 场景读取与归一化
// ---------------------------------------------------------------------------

function normalizeScene(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('不是有效的 JSON 对象');
  const geo = raw.geometry;
  if (!geo || !Array.isArray(geo.size) || geo.size.length !== 2) {
    throw new Error('缺少 geometry.size [长L, 宽H]，无法渲染');
  }
  const [L, H] = geo.size.map(Number);
  if (!(L > 0 && H > 0)) throw new Error('geometry.size 必须为正数');

  // 墙体：A 的平面图导入 PR 把墙改成带稳定 ID 的对象 {id, name, a, b}；
  // 旧场景仍是四数数组 [x1,y1,x2,y2]，两种都接受（FLOORPLAN_IMPORT.md 口径）。
  const walls = (geo.walls || []).map((w) => Array.isArray(w)
    ? {id: null, name: null, a: [Number(w[0]), Number(w[1])], b: [Number(w[2]), Number(w[3])]}
    : {
      id: typeof w.id === 'string' ? w.id : null,
      name: typeof w.name === 'string' ? w.name : null,
      a: [Number(w.a[0]), Number(w.a[1])],
      b: [Number(w.b[0]), Number(w.b[1])],
    });

  const floorplan = raw.meta?.floorplan;
  return {
    version: String(raw.version ?? '?'),
    meta: raw.meta || {},
    L, H,
    resolution: Number(geo.resolution) || null,
    walls,
    obstacles: (geo.obstacles || []).map((o) => ({...o})),
    facilities: geo.facilities || [],
    passages: geo.passages || [],
    exits: raw.exits || [],
    crowdZones: raw.crowd?.zones || [],
    variableParameters: raw.variable_parameters || [],
    layoutPolicy: geo.layout_policy || {},
    params: raw.params || {},
    // 图片识别底图与对象映射（仅展示；几何判定归 A）
    floorplan: floorplan && floorplan.format === 'crowdturb.floorplan-image.v1' ? floorplan : null,
  };
}

function loadJsonText(text, label) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    toast(`JSON 解析失败（${label}）：${err.message}`, true);
    return;
  }
  try {
    sceneData = normalizeScene(raw);
  } catch (err) {
    toast(`场景无法渲染（${label}）：${err.message}`, true);
    return;
  }
  byId('empty-state').hidden = true;
  updateVersionChip(sceneData.version);
  const floorBtn = byId('btn-floorplan');
  floorBtn.hidden = !sceneData.floorplan;
  floorBtn.classList.remove('active');
  floorplanOverlay = false;
  renderAll();
  toast(`已加载场景：${sceneData.meta.name || label}（${sceneData.L} × ${sceneData.H} m）${sceneData.floorplan ? ' · 带识别底图' : ''}`);
}

// ---------------------------------------------------------------------------
// 顶部工具栏 / 拖放 / 提示
// ---------------------------------------------------------------------------

function updateVersionChip(version) {
  const chip = byId('version-chip');
  chip.hidden = false;
  chip.textContent = `scene v${version}`;
  chip.classList.toggle('warn', version !== '0.3');
  chip.title = version === '0.3'
    ? 'scene v0.3（通道宽度扩展）'
    : '非 v0.3 版本，按通用字段尽力渲染';
}

let toastTimer;
function toast(message, isError = false) {
  const el = byId('toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 3200);
}

function bindToolbar() {
  const fileInput = byId('file-input');
  byId('btn-open').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (file) readSceneFile(file);
    fileInput.value = '';
  });

  byId('btn-sample').addEventListener('click', async () => {
    try {
      const response = await fetch('./scene-config/scenes/floorplan_review_demo.json');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      loadJsonText(await response.text(), '内置样例');
    } catch (err) {
      toast(`无法 fetch 内置样例（${err.message}）。直接打开文件请用“打开场景 JSON…”，file:// 下浏览器禁止 fetch。`, true);
    }
  });

  const setView = (view) => {
    byId('btn-view-3d').classList.toggle('active', view === '3d');
    byId('btn-view-top').classList.toggle('active', view === 'top');
    byId('canvas-3d').hidden = view !== '3d';
    byId('canvas-top').hidden = view !== 'top';
    if (view === 'top' && sceneData) drawTopView();
    if (view === '3d' && sceneData) render3D();
  };
  byId('btn-view-3d').addEventListener('click', () => setView('3d'));
  byId('btn-view-top').addEventListener('click', () => setView('top'));

  // 原图叠加：只在俯视图生效；开启时自动切到俯视
  byId('btn-floorplan').addEventListener('click', () => {
    floorplanOverlay = !floorplanOverlay;
    byId('btn-floorplan').classList.toggle('active', floorplanOverlay);
    if (floorplanOverlay) {
      ensureFloorplanImage();
      if (!byId('canvas-3d').hidden) setView('top');
    }
    if (sceneData) drawTopView();
  });

  // 拖放提示：enter/leave 计数保证跨子元素移动时不闪烁，离开窗口或松手后可靠隐藏
  let dragDepth = 0;
  const dropHint = byId('drop-hint');
  window.addEventListener('dragenter', (event) => {
    event.preventDefault();
    dragDepth += 1;
    dropHint.hidden = false;
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropHint.hidden = true;
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    dropHint.hidden = true;
    const file = event.dataTransfer?.files?.[0];
    if (file) readSceneFile(file);
  });
}

function readSceneFile(file) {
  const reader = new FileReader();
  reader.onload = () => loadJsonText(String(reader.result), file.name);
  reader.onerror = () => toast(`读取文件失败：${file.name}`, true);
  reader.readAsText(file);
}

// ---------------------------------------------------------------------------
// 3D 渲染
// Three.js 映射：(x, height, -y)
// ---------------------------------------------------------------------------

function ensureRenderer() {
  if (renderer3d) return;
  const host = byId('canvas-3d');
  renderer3d = new THREE.WebGLRenderer({ antialias: true });
  renderer3d.setPixelRatio(window.devicePixelRatio);
  renderer3d.setSize(host.clientWidth, host.clientHeight);
  host.appendChild(renderer3d.domElement);

  scene3d = new THREE.Scene();
  scene3d.background = new THREE.Color(0x0b0f14);

  camera3d = new THREE.PerspectiveCamera(50, host.clientWidth / host.clientHeight, 0.1, 2000);
  controls3d = new OrbitControls(camera3d, renderer3d.domElement);
  controls3d.enableDamping = true;

  scene3d.add(new THREE.HemisphereLight(0xcfe3ff, 0x1a222c, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(30, 60, 20);
  scene3d.add(sun);

  window.addEventListener('resize', () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    renderer3d.setSize(w, h);
    camera3d.aspect = w / h;
    camera3d.updateProjectionMatrix();
  });
}

function fitCamera(L, H) {
  const maxDim = Math.max(L, H);
  camera3d.position.set(L * 0.65, maxDim * 0.9, H * 0.85);
  controls3d.target.set(L / 2, 0, -H / 2);
  controls3d.update();
}

// 文本标签精灵（canvas 贴图），像素→米的换算系数固定，字号随内容自适应
function makeLabel(text, { color = '#dfe7f1', bg = 'rgba(10,14,20,0.78)' } = {}) {
  const fontSize = 26;
  const padding = 10;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = `${fontSize}px "Microsoft YaHei", sans-serif`;
  const textWidth = ctx.measureText(text).width;
  canvas.width = Math.ceil(textWidth + padding * 2);
  canvas.height = fontSize + padding * 2;
  const draw = canvas.getContext('2d');
  draw.font = `${fontSize}px "Microsoft YaHei", sans-serif`;
  draw.fillStyle = bg;
  draw.beginPath();
  draw.roundRect(0, 0, canvas.width, canvas.height, 8);
  draw.fill();
  draw.fillStyle = color;
  draw.textBaseline = 'middle';
  draw.fillText(text, padding, canvas.height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  const scale = 0.011; // 像素 → 米
  sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
  sprite.renderOrder = 10;
  return sprite;
}

// 边界墙减去出口开口后的连续段：intervals 为 [起点, 终点] 数组（米）
function subtractGaps(total, gaps) {
  const sorted = gaps.slice().sort((a, b) => a[0] - b[0]);
  const segments = [];
  let cursor = 0;
  for (const [g0, g1] of sorted) {
    if (g0 > cursor) segments.push([cursor, Math.min(g0, total)]);
    cursor = Math.max(cursor, g1);
  }
  if (cursor < total) segments.push([cursor, total]);
  return segments.filter(([a, b]) => b - a > 1e-6);
}

function addBox(root, { cx, cz, sx, sz, h, y = 0, color, opacity = 1, rotationY = 0, edgeColor = null }) {
  const material = new THREE.MeshStandardMaterial({
    color, roughness: 0.85, metalness: 0.05,
    transparent: opacity < 1, opacity, depthWrite: opacity >= 1,
  });
  const box = new THREE.Mesh(new THREE.BoxGeometry(sx, h, sz), material);
  box.position.set(cx, y + h / 2, cz);
  box.rotation.y = rotationY;
  root.add(box);
  if (edgeColor) {
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry),
      new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.7 }));
    edges.position.copy(box.position);
    edges.rotation.copy(box.rotation);
    root.add(edges);
  }
  return box;
}

// 出口地面标记（绿框）+ 标签
function addExitMarker(root, exit, L, H) {
  const { side, offset, width } = exit;
  let cx, cz, sx, sz;
  const d = EXIT_MARK_DEPTH;
  if (side === 'S') { cx = offset + width / 2; cz = -d / 2; sx = width; sz = d; }
  else if (side === 'N') { cx = offset + width / 2; cz = -(H - d / 2); sx = width; sz = d; }
  else if (side === 'W') { cx = d / 2; cz = -(offset + width / 2); sx = d; sz = width; }
  else { cx = L - d / 2; cz = -(offset + width / 2); sx = d; sz = width; }

  const mark = new THREE.Mesh(
    new THREE.BoxGeometry(sx, 0.06, sz),
    new THREE.MeshBasicMaterial({ color: COLORS.exit, transparent: true, opacity: 0.45 }),
  );
  mark.position.set(cx, 0.05, cz);
  root.add(mark);
  const frame = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(sx, 0.06, sz)),
    new THREE.LineBasicMaterial({ color: COLORS.exit }),
  );
  frame.position.copy(mark.position);
  root.add(frame);

  const label = makeLabel(`${exit.id} ${exit.name} ${width}m`, { color: '#9fe8bd' });
  label.position.set(cx, 1.4, cz);
  root.add(label);
}

// 通道：净宽地面高亮 + 两侧隔挡实体（隔挡随净宽对称分布，PASSAGES.md 口径）
function addPassage(root, passage) {
  const { center, direction, length: len, width, envelope_width: env } = passage;
  const [cx, cy] = center;
  const along = direction === 'x';
  const barrierDepth = Math.max(0, (env - width) / 2);

  // 净宽地面
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(along ? len : width, 0.05, along ? width : len),
    new THREE.MeshBasicMaterial({ color: COLORS.passageFloor, transparent: true, opacity: 0.3 }),
  );
  floor.position.set(cx, 0.04, -cy);
  root.add(floor);

  // 两侧隔挡（envelope 内、净宽外的实体）
  const barrierSx = along ? len : barrierDepth;
  const barrierSz = along ? barrierDepth : len;
  if (barrierDepth > 1e-6) {
    for (const sign of [1, -1]) {
      const off = width / 2 + barrierDepth / 2;
      addBox(root, {
        cx: cx + (along ? 0 : sign * off),
        cz: -(cy + (along ? sign * off : 0)),
        sx: barrierSx, sz: barrierSz, h: 1.2,
        color: COLORS.barrier, edgeColor: 0x9c6464,
      });
    }
  }

  const label = makeLabel(`${passage.id} 净宽 ${width}m`);
  label.position.set(cx, 1.6, -cy);
  root.add(label);
}

// 初始人群区域：贴地半透明多边形 + 人数标签
function addCrowdZone(root, zone) {
  const shape = new THREE.Shape(zone.polygon.map(([x, y]) => new THREE.Vector2(x, y)));
  const geometry = new THREE.ShapeGeometry(shape);
  geometry.rotateX(-Math.PI / 2); // Shape XY 平面 → (x, 0, -y)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: COLORS.crowd, transparent: true, opacity: 0.28, side: THREE.DoubleSide,
  }));
  mesh.position.y = 0.03;
  root.add(mesh);

  const [cx, cy] = zone.polygon[0];
  const label = makeLabel(`${zone.id} ${zone.count}人`);
  label.position.set(cx, 0.9, -cy);
  root.add(label);
}

// 待确认对象的琥珀半透明罩 + 边框 + 标签（3D）
function addReviewHighlight(root, { cx, cz, sx, sz, y = 0, rotY = 0, label }) {
  const geometry = new THREE.BoxGeometry(Math.max(sx + 0.3, 0.5), 1.7, Math.max(sz + 0.3, 0.5));
  const box = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: REVIEW_COLOR, transparent: true, opacity: 0.16, depthWrite: false,
  }));
  box.position.set(cx, y + 0.85, cz);
  box.rotation.y = rotY;
  root.add(box);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color: REVIEW_COLOR }));
  edges.position.copy(box.position);
  edges.rotation.copy(box.rotation);
  root.add(edges);
  if (label) {
    const tag = makeLabel(label, { color: '#f2cd88' });
    tag.position.set(cx, y + 2.1, cz);
    root.add(tag);
  }
}

function build3D(sd) {
  ensureRenderer();
  if (threeRoot) {
    scene3d.remove(threeRoot);
    threeRoot.traverse((obj) => {
      obj.geometry?.dispose();
      if (obj.material?.map) obj.material.map.dispose();
      obj.material?.dispose();
    });
  }
  const root = new THREE.Group();
  threeRoot = root;
  const { L, H } = sd;

  // 地面 + 比例参照网格（每 5m 一条）
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(L + 10, H + 10),
    new THREE.MeshStandardMaterial({ color: COLORS.ground, roughness: 0.96 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(L / 2, -0.02, -H / 2);
  root.add(ground);

  const gridPts = [];
  for (let x = 0; x <= L + 1e-9; x += 5) gridPts.push(x, 0.005, 0, x, 0.005, -H);
  for (let y = 0; y <= H + 1e-9; y += 5) gridPts.push(0, 0.005, -y, L, 0.005, -y);
  const gridGeom = new THREE.BufferGeometry();
  gridGeom.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3));
  root.add(new THREE.LineSegments(gridGeom, new THREE.LineBasicMaterial({
    color: COLORS.gridLine, transparent: true, opacity: 0.5,
  })));

  // 坐标方向校验辅助：原点处 x（红）/ y（绿）短箭头，验证 (x, h, -y) 映射
  const axisGeom = new THREE.BufferGeometry();
  axisGeom.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0.02, 0, 2, 0.02, 0,       // +x
    0, 0.02, 0, 0, 0.02, -2,      // +y（世界 y 上 → three -z）
  ], 3));
  root.add(new THREE.LineSegments(axisGeom, new THREE.LineBasicMaterial({ color: 0xe05a5a })));
  const originLabel = makeLabel('原点 (0,0) · 红=+x 绿=+y', { color: '#9fb3c8' });
  originLabel.position.set(0.4, 0.5, -0.4);
  root.add(originLabel);

  // 边界墙（出口留空）
  const exitGaps = { N: [], S: [], E: [], W: [] };
  for (const exit of sd.exits) exitGaps[exit.side].push([exit.offset, exit.offset + exit.width]);
  const wallMat = {
    color: COLORS.wall, opacity: 0.22, edgeColor: COLORS.wallEdge,
  };
  for (const [a, b] of subtractGaps(L, exitGaps.S)) {
    addBox(root, { cx: (a + b) / 2, cz: WALL_THIN / 2, sx: b - a, sz: WALL_THIN, h: WALL_HEIGHT, ...wallMat });
  }
  for (const [a, b] of subtractGaps(L, exitGaps.N)) {
    addBox(root, { cx: (a + b) / 2, cz: -H - WALL_THIN / 2, sx: b - a, sz: WALL_THIN, h: WALL_HEIGHT, ...wallMat });
  }
  for (const [a, b] of subtractGaps(H, exitGaps.W)) {
    addBox(root, { cx: -WALL_THIN / 2, cz: -(a + b) / 2, sx: WALL_THIN, sz: b - a, h: WALL_HEIGHT, ...wallMat });
  }
  for (const [a, b] of subtractGaps(H, exitGaps.E)) {
    addBox(root, { cx: L + WALL_THIN / 2, cz: -(a + b) / 2, sx: WALL_THIN, sz: b - a, h: WALL_HEIGHT, ...wallMat });
  }

  // 内部隔墙：旧格式四数数组或 A 导入后的稳定 ID 对象 {id, name, a, b}
  const review3d = reviewMap(sd);
  for (const wall of sd.walls) {
    const [x1, y1] = wall.a;
    const [x2, y2] = wall.b;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const angle = Math.atan2(dy, dx);
    addBox(root, {
      cx: (x1 + x2) / 2, cz: -(y1 + y2) / 2,
      sx: len, sz: WALL_THIN, h: WALL_HEIGHT,
      color: COLORS.innerWall, rotationY: angle, edgeColor: 0x8fa0b3,
    });
    if (wall.id && isPendingReview(review3d.get(wall.id))) {
      addReviewHighlight(root, {
        cx: (x1 + x2) / 2, cz: -(y1 + y2) / 2,
        sx: len, sz: WALL_THIN, rotY: angle,
        label: `待确认 ${wall.id}`,
      });
    }
  }

  // 固定障碍（轴对齐矩形，x/y 为左下角）
  for (const ob of sd.obstacles) {
    addBox(root, {
      cx: ob.x + ob.w / 2, cz: -(ob.y + ob.h / 2),
      sx: ob.w, sz: ob.h, h: OBSTACLE_HEIGHT,
      color: COLORS.obstacle, edgeColor: 0x5c6875,
    });
    const label = makeLabel(ob.name || '障碍');
    label.position.set(ob.x + ob.w / 2, 1.5, -(ob.y + ob.h / 2));
    root.add(label);
    if (ob.id && isPendingReview(review3d.get(ob.id))) {
      addReviewHighlight(root, {
        cx: ob.x + ob.w / 2, cz: -(ob.y + ob.h / 2),
        sx: ob.w, sz: ob.h, label: `待确认 ${ob.id}`,
      });
    }
  }

  // 设施（旋转矩形，rotation_deg 逆时针；可移动高亮）
  for (const f of sd.facilities) {
    addBox(root, {
      cx: f.center[0], cz: -f.center[1],
      sx: f.length, sz: f.width, h: OBSTACLE_HEIGHT,
      color: f.movable ? COLORS.facilityMovable : COLORS.facilityFixed,
      rotationY: (f.rotation_deg || 0) * Math.PI / 180,
      edgeColor: f.movable ? 0xe0b05a : 0x76818e,
    });
    const label = makeLabel(`${f.id} ${f.name}`, { color: f.movable ? '#f2cd88' : '#c3cdd8' });
    label.position.set(f.center[0], 1.5, -f.center[1]);
    root.add(label);
    if (f.id && isPendingReview(review3d.get(f.id))) {
      addReviewHighlight(root, {
        cx: f.center[0], cz: -f.center[1],
        sx: f.length, sz: f.width, rotY: (f.rotation_deg || 0) * Math.PI / 180,
        label: `待确认 ${f.id}`,
      });
    }
  }

  for (const p of sd.passages) addPassage(root, p);
  for (const exit of sd.exits) addExitMarker(root, exit, L, H);
  for (const zone of sd.crowdZones) addCrowdZone(root, zone);

  scene3d.add(root);
  fitCamera(L, H);
}

let animationStarted = false; // WebGLRenderer 不是 Object3D，没有 userData，循环标记用模块变量

function render3D() {
  if (byId('canvas-3d').hidden) return; // 俯视状态下跳过；切回 3D 时由 setView 触发
  build3D(sceneData);
  if (!animationStarted) {
    animationStarted = true;
    const animate = () => {
      requestAnimationFrame(animate);
      controls3d.update();
      renderer3d.render(scene3d, camera3d);
    };
    animate();
  }
}

// ---------------------------------------------------------------------------
// 2D 俯视图（canvas，y 上翻转绘制）
// ---------------------------------------------------------------------------

// 识别底图叠加：把 meta.floorplan 的原图按标定逆变换画到 2D 俯视图下。
// FLOORPLAN_IMPORT.md 的 正向公式（图 px → 场景 m）矩阵自逆，逆变换为
// u = ou + ppm·(c·x + s·y)，v = ov + ppm·(s·x − c·y)；此处复合画布映射直接构造仿射。
function drawFloorplanUnderlay(ctx, sd, scale, ox, oy) {
  const cal = sd.floorplan?.calibration || {};
  const ppm = Number(cal.pixels_per_meter);
  const [ou, ov] = Array.isArray(cal.origin_px) ? cal.origin_px : [NaN, NaN];
  const theta = (cal.rotation_deg || 0) * Math.PI / 180;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  if (!(ppm > 0) || !Number.isFinite(ou) || !Number.isFinite(ov)) return;
  if (!floorplanImage || !floorplanImage.complete || !floorplanImage.naturalWidth) return;
  const k = scale / ppm;
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, sd.L * scale, sd.H * scale);
  ctx.clip();
  ctx.globalAlpha = 0.85;
  // 原图 (u,v) → 场景 (x,y) → 画布 (ox + x·scale, oy + (H − y)·scale)
  ctx.transform(
    k * c, -k * s, k * s, k * c,
    ox - k * (c * ou + s * ov),
    oy + sd.H * scale + k * (s * ou - c * ov),
  );
  // 内嵌预览可能被 A 缩放（storage_*），坐标仍按原图像素：显式拉伸回 width_px × height_px
  const iw = Number(sd.floorplan.width_px) || floorplanImage.naturalWidth;
  const ih = Number(sd.floorplan.height_px) || floorplanImage.naturalHeight;
  ctx.drawImage(floorplanImage, 0, 0, iw, ih);
  ctx.restore();
}

function drawTopView() {
  const canvas = byId('canvas-top');
  const host = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = host.clientWidth * dpr;
  canvas.height = host.clientHeight * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = host.clientWidth;
  const Hpx = host.clientHeight;
  ctx.fillStyle = '#0d1219';
  ctx.fillRect(0, 0, W, Hpx);
  if (!sceneData) return;

  const sd = sceneData;
  const margin = 60;
  const scale = Math.min((W - margin * 2) / sd.L, (Hpx - margin * 2) / sd.H);
  const ox = (W - sd.L * scale) / 2;
  const oy = (Hpx - sd.H * scale) / 2;
  // 世界 (x, y) → 画布 (ox + x*scale, oy + (H - y)*scale)
  const px = (x) => ox + x * scale;
  const py = (y) => oy + (sd.H - y) * scale;

  ctx.font = '11px "Microsoft YaHei", sans-serif';

  // 地面范围 + 5m 参照网格
  ctx.strokeStyle = 'rgba(46,60,80,0.9)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= sd.L + 1e-9; x += 5) {
    ctx.beginPath(); ctx.moveTo(px(x), py(0)); ctx.lineTo(px(x), py(sd.H)); ctx.stroke();
  }
  for (let y = 0; y <= sd.H + 1e-9; y += 5) {
    ctx.beginPath(); ctx.moveTo(px(0), py(y)); ctx.lineTo(px(sd.L), py(y)); ctx.stroke();
  }

  // 识别底图叠加（开关开启时，画在几何图层下面）
  if (floorplanOverlay) drawFloorplanUnderlay(ctx, sd, scale, ox, oy);

  // 人群区域
  for (const zone of sd.crowdZones) {
    ctx.beginPath();
    zone.polygon.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(px(x), py(y));
      else ctx.lineTo(px(x), py(y));
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(79,156,240,0.28)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(79,156,240,0.7)';
    ctx.stroke();
    ctx.fillStyle = '#a9c8f2';
    ctx.fillText(`${zone.id} ${zone.count}人`, px(zone.polygon[0][0]) + 4, py(zone.polygon[0][1]) - 4);
  }

  // 通道：净宽高亮 + 隔挡
  for (const p of sd.passages) {
    const [cx, cy] = p.center;
    const along = p.direction === 'x';
    const barrierDepth = Math.max(0, (p.envelope_width - p.width) / 2);
    if (barrierDepth > 1e-6) {
      ctx.fillStyle = 'rgba(122,74,74,0.85)';
      for (const sign of [1, -1]) {
        const off = p.width / 2 + barrierDepth / 2;
        // 通道轴 x：隔挡为 length × depth，上下各一条；轴 y：depth × length，左右各一条
        const rx = along ? cx - p.length / 2 : cx + sign * off - barrierDepth / 2;
        const ry = along ? cy + sign * off - barrierDepth / 2 : cy - p.length / 2;
        const rw = along ? p.length : barrierDepth;
        const rh = along ? barrierDepth : p.length;
        ctx.fillRect(px(rx), py(ry + rh), rw * scale, rh * scale);
      }
    }
    ctx.fillStyle = 'rgba(47,143,125,0.35)';
    const cw = along ? p.width : p.length;
    const ch = along ? p.length : p.width;
    ctx.fillRect(px(cx - cw / 2), py(cy + ch / 2), cw * scale, ch * scale);
    ctx.fillStyle = '#7fd8c4';
    ctx.fillText(`${p.id} 净宽${p.width}m`, px(cx) + 4, py(cy) - 4);
  }

  // 固定障碍
  for (const ob of sd.obstacles) {
    ctx.fillStyle = '#454f5c';
    ctx.fillRect(px(ob.x), py(ob.y + ob.h), ob.w * scale, ob.h * scale);
    ctx.strokeStyle = '#5c6875';
    ctx.strokeRect(px(ob.x), py(ob.y + ob.h), ob.w * scale, ob.h * scale);
    ctx.fillStyle = '#aeb9c5';
    ctx.fillText(ob.name || '障碍', px(ob.x) + 3, py(ob.y + ob.h) + 12);
  }

  // 设施（旋转矩形；canvas y 翻转，世界逆时针 → 画布 -θ）
  for (const f of sd.facilities) {
    ctx.save();
    ctx.translate(px(f.center[0]), py(f.center[1]));
    ctx.rotate(-(f.rotation_deg || 0) * Math.PI / 180);
    ctx.fillStyle = f.movable ? 'rgba(185,138,46,0.9)' : 'rgba(90,101,114,0.9)';
    ctx.fillRect(-f.length / 2 * scale, -f.width / 2 * scale, f.length * scale, f.width * scale);
    ctx.strokeStyle = f.movable ? '#e0b05a' : '#76818e';
    ctx.strokeRect(-f.length / 2 * scale, -f.width / 2 * scale, f.length * scale, f.width * scale);
    ctx.restore();
    ctx.fillStyle = f.movable ? '#f2cd88' : '#c3cdd8';
    ctx.fillText(`${f.id}`, px(f.center[0]) + 4, py(f.center[1]) + 4);
  }

  // 内部隔墙（稳定 ID 对象或旧四数数组）
  ctx.strokeStyle = '#8fa0b3';
  ctx.lineWidth = 2;
  for (const wall of sd.walls) {
    ctx.beginPath();
    ctx.moveTo(px(wall.a[0]), py(wall.a[1]));
    ctx.lineTo(px(wall.b[0]), py(wall.b[1]));
    ctx.stroke();
  }
  ctx.lineWidth = 1;

  // 待确认对象高亮：琥珀虚线框（与 3D 的琥珀罩同一含义）
  const review = reviewMap(sd);
  ctx.strokeStyle = '#d98a2e';
  ctx.setLineDash([5, 3]);
  ctx.lineWidth = 2;
  for (const wall of sd.walls) {
    if (!(wall.id && isPendingReview(review.get(wall.id)))) continue;
    ctx.strokeRect(
      Math.min(px(wall.a[0]), px(wall.b[0])) - 3,
      Math.min(py(wall.a[1]), py(wall.b[1])) - 3,
      Math.abs(px(wall.b[0]) - px(wall.a[0])) + 6,
      Math.abs(py(wall.b[1]) - py(wall.a[1])) + 6,
    );
  }
  for (const ob of sd.obstacles) {
    if (!(ob.id && isPendingReview(review.get(ob.id)))) continue;
    ctx.strokeRect(px(ob.x) - 3, py(ob.y + ob.h) - 3, ob.w * scale + 6, ob.h * scale + 6);
  }
  for (const f of sd.facilities) {
    if (!(f.id && isPendingReview(review.get(f.id)))) continue;
    const r = Math.max(f.length, f.width) * scale / 2 + 6;
    ctx.strokeRect(px(f.center[0]) - r, py(f.center[1]) - r, r * 2, r * 2);
  }
  ctx.setLineDash([]);
  ctx.lineWidth = 1;

  // 边界墙（出口留空）与出口
  const gaps = { N: [], S: [], E: [], W: [] };
  for (const exit of sd.exits) gaps[exit.side].push([exit.offset, exit.offset + exit.width]);
  const drawWallRuns = (runs, toA, toB, horizontal) => {
    ctx.strokeStyle = '#aac4de';
    ctx.lineWidth = 3;
    for (const [a, b] of runs) {
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(px(a), toB()); ctx.lineTo(px(b), toB()); }
      else { ctx.moveTo(toA(), py(a)); ctx.lineTo(toA(), py(b)); }
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  };
  drawWallRuns(subtractGaps(sd.L, gaps.S), null, () => py(0), true);
  drawWallRuns(subtractGaps(sd.L, gaps.N), null, () => py(sd.H), true);
  drawWallRuns(subtractGaps(sd.H, gaps.W), () => px(0), null, false);
  drawWallRuns(subtractGaps(sd.H, gaps.E), () => px(sd.L), null, false);

  for (const exit of sd.exits) {
    ctx.strokeStyle = '#35b96f';
    ctx.lineWidth = 5;
    ctx.beginPath();
    if (exit.side === 'S') { ctx.moveTo(px(exit.offset), py(0)); ctx.lineTo(px(exit.offset + exit.width), py(0)); }
    else if (exit.side === 'N') { ctx.moveTo(px(exit.offset), py(sd.H)); ctx.lineTo(px(exit.offset + exit.width), py(sd.H)); }
    else if (exit.side === 'W') { ctx.moveTo(px(0), py(exit.offset)); ctx.lineTo(px(0), py(exit.offset + exit.width)); }
    else { ctx.moveTo(px(sd.L), py(exit.offset)); ctx.lineTo(px(sd.L), py(exit.offset + exit.width)); }
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = '#9fe8bd';
    const lx = exit.side === 'W' ? px(0) + 5 : exit.side === 'E' ? px(sd.L) - 70 : px(exit.offset) + 4;
    const ly = exit.side === 'S' ? py(0) + 14 : exit.side === 'N' ? py(sd.H) - 6 : py(exit.offset) - 4;
    ctx.fillText(`${exit.id} ${exit.width}m`, lx, ly);
  }

  // 比例尺
  const barM = 5;
  ctx.strokeStyle = '#d7e0ea';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(ox, Hpx - 18);
  ctx.lineTo(ox + barM * scale, Hpx - 18);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.fillStyle = '#d7e0ea';
  ctx.fillText(`${barM} m`, ox + barM * scale + 6, Hpx - 14);
}

// ---------------------------------------------------------------------------
// 信息面板
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '—').replace(/[&<>"']/g, character =>
    ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[character]);
}

function metaRow(key, value) {
  return `<div class="meta-row"><span class="k">${key}</span><span>${escapeHtml(value)}</span></div>`;
}

function objCard(title, id, detail, tags = []) {
  const tagHtml = tags.map((t) => t.raw || `<span class="tag ${t.kind || ''}">${t.text}</span>`).join('');
  return `<div class="obj-card">
    <div class="obj-title"><span class="obj-name">${escapeHtml(title)}</span><span>${tagHtml}<span class="obj-id">${escapeHtml(id)}</span></span></div>
    <div class="obj-detail">${escapeHtml(detail)}</div>
  </div>`;
}

function renderInfo(sd) {
  const sideName = { N: '北墙', S: '南墙', E: '东墙', W: '西墙' };
  const review = reviewMap(sd);
  const html = [];

  html.push(`<div class="info-section"><h3>场景信息</h3>
    ${metaRow('名称', sd.meta.name)}
    ${metaRow('版本 / 修订', `v${sd.version} · rev ${sd.meta.revision ?? 1}`)}
    ${metaRow('作者', sd.meta.author)}
    ${metaRow('场地尺寸', `${sd.L} × ${sd.H} m`)}
    ${metaRow('栅格分辨率', sd.resolution ? `${sd.resolution} m/格` : null)}
    ${metaRow('布局约束', Object.entries(sd.layoutPolicy).map(([k, v]) => `${k}=${v}`).join('，') || null)}
    ${metaRow('识别底图', sd.floorplan?.file_name)}
    ${metaRow('识别对象映射', sd.floorplan ? `${(sd.floorplan.object_map || []).length} 条` : null)}
  </div>`);

  const wallList = sd.walls.slice(0, 20);
  html.push(`<div class="info-section"><h3>墙体（${sd.walls.length}）</h3>${
    wallList.map((w) => objCard(w.name || '墙段', w.id || '—',
      `(${w.a[0]}, ${w.a[1]}) → (${w.b[0]}, ${w.b[1]}) · ${Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]).toFixed(2)} m`,
      reviewTagsFor(review.get(w.id)).length ? [{raw: reviewTagsFor(review.get(w.id)).join('')}] : [])).join('')
      || '<p class="panel-hint">无</p>'
  }${sd.walls.length > wallList.length ? `<p class="panel-hint">仅显示前 ${wallList.length} 段。</p>` : ''}</div>`);

  const pending = (sd.floorplan?.object_map || []).filter((entry) => isPendingReview(entry));
  const typeLabel = {wall: '墙', boundary: '边界', opening: '开口', obstacle: '障碍', facility: '设施', zone: '人群区'};
  html.push(`<div class="info-section"><h3>识别待确认（${pending.length}）</h3>${
    pending.map((entry) => {
      const flags = entryFlags(entry);
      const notes = [
        flags.review ? '需人工确认' : null,
        flags.missing ? '场景对象已删除' : null,
        flags.unconverted ? '未转换进场景' : null,
      ].filter(Boolean).join(' · ');
      return objCard(typeLabel[entry.scene_type] || entry.scene_type || '对象', entry.draft_id || '—',
        `置信度 ${entry.confidence ?? '—'} · 引用 ${(entry.scene_ref?.ids || []).join(', ') || '—'} · ${notes}`,
        []);
    }).join('') || '<p class="panel-hint">没有需要人工确认的识别对象。</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>出口（${sd.exits.length}）</h3>${
    sd.exits.map((e) => objCard(e.name, e.id, `${sideName[e.side]} · 偏移 ${e.offset} m · 宽 ${e.width} m`)).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>固定障碍（${sd.obstacles.length}）</h3>${
    sd.obstacles.map((o) => objCard(o.name || '障碍', '—', `左下角 (${o.x}, ${o.y}) · ${o.w} × ${o.h} m`)).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>设施（${sd.facilities.length}）</h3>${
    sd.facilities.map((f) => objCard(f.name, f.id,
      `中心 (${f.center[0]}, ${f.center[1]}) · ${f.length} × ${f.width} m · 旋转 ${f.rotation_deg || 0}°`,
      [
        f.movable ? { text: '可移动', kind: 'movable' } : { text: '固定', kind: 'fixed' },
        ...(f.resizable ? [{ text: '可改尺寸', kind: 'movable' }] : []),
      ])).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>通道（${sd.passages.length}）</h3>${
    sd.passages.map((p) => objCard(p.name, p.id,
      `${p.direction} 轴 · 长 ${p.length} m · 净宽 ${p.width} m（限 ${p.width_limits.join('–')}）· 包络 ${p.envelope_width} m`,
      p.adjustable ? [{ text: '可调整', kind: 'adjustable' }] : [{ text: '固定', kind: 'fixed' }])).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>人群区域（${sd.crowdZones.length}）</h3>${
    sd.crowdZones.map((z) => objCard(z.name, z.id,
      `${z.count} 人${z.profile ? ` · ${z.profile === 'seated' ? '坐席' : '站立'}` : ''} · ${z.polygon.length} 个顶点`)).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  html.push(`<div class="info-section"><h3>可变参数（${sd.variableParameters.length}）</h3>${
    sd.variableParameters.map((v) => objCard(v.name, v.target_id,
      `${v.type} · ${v.current_value}${v.unit}（范围 ${v.allowed_range.join('–')}）`)).join('') || '<p class="panel-hint">无</p>'
  }</div>`);

  byId('info-panel').innerHTML = html.join('');
}

function renderAll() {
  render3D();
  drawTopView();
  renderInfo(sceneData);
}
bindToolbar();

async function openSavedFloor() {
  const floor = new URLSearchParams(location.search).get("floor");
  if (floor !== "0" && floor !== "1") return;
  try {
    const response = await fetch("/api/workbench/scene/confirmed");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const {building} = await response.json();
    const scene = building?.floors?.[Number(floor)];
    if (!scene) throw new Error("请先在工作台确认并保存双层场景。");
    loadJsonText(JSON.stringify(scene), floor === "0" ? "已保存的一楼" : "已保存的二楼");
  } catch (error) {
    toast(`无法打开已保存楼层：${error.message}`, true);
  }
}

openSavedFloor();
