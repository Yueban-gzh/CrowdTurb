// CrowdTurb — B 模块双层回放视图（REQ-03）
//
// 由 E 工作台通过 /viewer/ 提供，读取运行产物或实时会话；独立单层演示已移除。
//
// 分层：
//   adapters.js  数据适配层：把多种来源统一成内部表示（新格式只改那里）
//   main.js      渲染与交互：只消费内部表示，不关心原始格式
//
// 坐标映射约定（与 contracts/README.md 一致，不得改变传输中的轴含义）：
//   · 计算平面为 x/y，长度米；网格原点是左下角单元的左下角
//   · 数组采用 [iy][ix]，行从 y 小到大，列从 x 小到大；速度元素是 [vx, vy]
//   · Three.js 渲染映射：world = (x, height, -y)
// - 自检依据：有速度的单元应指向最近的出口单元（通用判定，不假设出口方位）。

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import {
  adaptSceneBundle, adaptTrajectory,
  adaptAnalysis, adaptDerivedField, adaptTrajectoryScene, trajectoryToField, emptyAnalysis,
  sourceLabel, statusLabel, cellCenter,
} from './adapters.js';
import { loadWorkbenchView, readWorkbenchPose, requestLiveWorkbench } from './workbench-api.js';
import { buildingProjection, drawBuildingLabels } from './workbench-building.js';
import { connectLiveViewer } from './workbench-live.js';
import { timingComparison } from './trajectory-timing.js';

const EPS = 1e-9;

// ---------------------------------------------------------------------------
// 功能③ 大结果稳定播放：显示性能计时（先测量，再决定分片加载方案）
// 只测量 B 显示层成本：首屏加载（取数 / 适配 / 首帧）、拖动时间轴响应、
// 连续播放每帧成本。口径与任何统计指标无关，不作为实验证据使用。
// ---------------------------------------------------------------------------

const PERF = {
  t0: performance.now(),   // 模块加载起点（近似页面打开时刻）
  fetchMs: null,           // 运行产物取数耗时
  adaptMs: null,           // 适配层归一化耗时
  firstFrameMs: null,      // 首帧绘制完成耗时
  drag: [],                // 拖动时间轴 → 画面更新的延迟样本
  frames: [],              // 每帧绘制耗时样本（最近 180 帧）
};
const PERF_SAMPLE_CAP = 180;
const PERF_AVG_WINDOW = 60;

function perfRecordFrame(ms) {
  PERF.frames.push(ms);
  if (PERF.frames.length > PERF_SAMPLE_CAP) PERF.frames.shift();
}

function perfAverage(samples, lastN = PERF_AVG_WINDOW) {
  if (samples.length === 0) return null;
  const tail = samples.slice(-lastN);
  return tail.reduce((a, b) => a + b, 0) / tail.length;
}

function perfMax(samples) {
  return samples.length ? Math.max(...samples) : null;
}

// 性能面板：每秒刷新一次（由播放循环节流调用）
function renderPerfPanel() {
  const body = document.getElementById('perf-body');
  if (!body) return;
  const frameAvg = perfAverage(PERF.frames);
  const dragAvg = perfAverage(PERF.drag, 20);
  const fmt = (v) => (v == null ? '—' : v >= 100 ? v.toFixed(0) : v.toFixed(1));
  const rows = [
    ['首屏取数', PERF.fetchMs == null ? '—' : `${fmt(PERF.fetchMs)} ms`],
    ['适配层', PERF.adaptMs == null ? '—' : `${fmt(PERF.adaptMs)} ms`],
    ['首帧完成', PERF.firstFrameMs == null ? '—' : `${fmt(PERF.firstFrameMs)} ms`],
    ['拖动响应', dragAvg == null ? '拖动时间轴后显示' : `均值 ${fmt(dragAvg)} ms · 峰值 ${fmt(perfMax(PERF.drag))} ms`],
    ['平均绘制耗时', frameAvg == null ? '—' : `${fmt(frameAvg)} ms/帧`],
    ['帧规模', `${(PERF.frameCount ?? 0) || '—'} 帧`],
  ];
  body.replaceChildren(...rows.map(([label, value]) => {
    const div = document.createElement('div');
    const dt = document.createElement('span');
    dt.textContent = label;
    const strong = document.createElement('strong');
    strong.textContent = value;
    div.append(dt, strong);
    return div;
  }));
}

// 稳健色标上限：取“有人的格子”密度的 85 分位数。
// 人群密度分布高度偏态，用最大值会撑满色标；85 分位让常见高密度区落在红段，
// 少数极端格仍显示为更亮的警示色。只看非零单元，避免大片空地稀释。
function robustDensityMax(frames, quantile = 0.85) {
  const values = [];
  for (const frame of frames) {
    for (const row of frame.density) {
      for (const d of row) if (d > EPS) values.push(d);
    }
  }
  if (values.length === 0) return 1;
  values.sort((a, b) => a - b);
  const idx = Math.min(values.length - 1, Math.floor(values.length * quantile));
  return Math.max(values[idx], 0.1);
}

// 返回 { fatal: string[], warnings: string[], info: string[] }
// scene / playback 均为 adapters.js 归一化后的内部表示
function validate(scene, playback, analysis) {
  const fatal = [];
  const warnings = [];
  const info = [];

  const { nx, ny, dx, dy, origin } = scene.grid;

  const dimsOk =
    Array.isArray(scene.walkable) && scene.walkable.length === ny &&
    scene.walkable.every((row) => Array.isArray(row) && row.length === nx);
  if (!dimsOk) {
    fatal.push(`walkable 维度应为 ${ny} 行 × ${nx} 列`);
  }
  if (dimsOk && !scene.walkable.some((row) => row.some(Boolean))) {
    fatal.push('网格没有任何可通行单元，粒子无投放位置');
  }

  if (playback.frames.length === 0) {
    fatal.push('播放数据 frames 为空');
  }
  if (playback.sceneId !== scene.sceneId || playback.sceneRevision !== scene.revision) {
    warnings.push(
      `播放数据与场景引用不一致：${playback.sceneId}@r${playback.sceneRevision} vs ${scene.sceneId}@r${scene.revision}`,
    );
  }

  // 按播放数据类型校验
  const first = playback.frames[0];
  if (first) {
    if (playback.kind === 'field') {
      for (const frame of playback.frames) {
        if (!dimsOk) break;
        if (frame.density.length !== ny || frame.density.some((r) => r.length !== nx)) {
          fatal.push(`t=${frame.timeS} 的 density 维度与网格不符`);
          break;
        }
        const velOk = frame.velocity.length === ny && frame.velocity.every((row) =>
          row.length === nx && row.every((v) => Array.isArray(v) && v.length === 2)
        );
        if (!velOk) {
          fatal.push(`t=${frame.timeS} 的 velocity 应为 ${ny}×${nx} 个 [vx, vy]`);
          break;
        }
      }
    } else if (playback.kind === 'trajectory') {
      if (!Array.isArray(first.agents)) {
        fatal.push('轨迹帧缺少 agents 数组');
      }
    }
  }

  // 契约：walkable=false 的单元密度与速度为零（仅格子数据可查）
  if (dimsOk && playback.kind === 'field' && playback.frames.length <= 200) {
    for (const frame of playback.frames) {
      let bad = 0;
      for (let iy = 0; iy < ny && bad < 3; iy++) {
        for (let ix = 0; ix < nx && bad < 3; ix++) {
          if (!scene.walkable[iy][ix]) {
            if (frame.density[iy][ix] > EPS || Math.abs(frame.velocity[iy][ix][0]) > EPS || Math.abs(frame.velocity[iy][ix][1]) > EPS) {
              warnings.push(`t=${frame.timeS} 单元 (ix=${ix}, iy=${iy}) 不可通行但密度/速度非零`);
              bad++;
            }
          }
        }
      }
    }
  }

  // 出口单元必须在边界上且可通行
  if (dimsOk) {
    for (const exit of scene.exits) {
      for (const [ix, iy] of exit.cells) {
        if (ix < 0 || ix >= nx || iy < 0 || iy >= ny || !scene.walkable[iy][ix]) {
          warnings.push(`出口 ${exit.exitId} 引用单元 (${ix}, ${iy}) 越界或不可通行`);
        }
      }
    }
  }

  const times = playback.frames.map((f) => f.timeS);
  info.push(`网格 ${nx}×${ny}，单元 ${dx}m×${dy}m，origin=(${origin[0]}, ${origin[1]})`);
  info.push(`${playback.frames.length} 帧，时间范围 ${Math.min(...times)}–${Math.max(...times)} s`);
  info.push(`播放数据：${playback.kind === 'trajectory' ? '逐人轨迹' : '格子场'}，来源 ${sourceLabel(playback.source)}`);
  if (analysis?.available) {
    info.push(`分析结果：${analysis.metrics.length} 项指标、${analysis.series.length} 条序列、${analysis.hotspots.length} 个热点`);
  }
  return { fatal, warnings, info };
}

// ---------------------------------------------------------------------------
// 渲染降采样：大网格时按 stride 聚合，保证每帧工作量与屏幕分辨率匹配
// （只影响显示；悬停读数、指标、契约校验仍用原始数据）
// ---------------------------------------------------------------------------

function chooseStride(grid) {
  const cells = grid.nx * grid.ny;
  if (cells <= 4000) return 1;      // 小网格全精度
  if (cells <= 20000) return 2;     // 例如 120×80 → 60×40
  return Math.max(2, Math.ceil(Math.sqrt(cells / 20000)));
}

// 3D 热力面的聚合尺度：轨迹数据只有几百个人，在细网格上绝大多数格是空的，
// 直接按格上色会得到大片空白 + 散布的孤立色块。热力面改用更粗的块平均，
// 形成连续的人群密度分布（2D 俯视图仍按细网格逐格显示，保留细节）。
function chooseHeatAggregation(grid) {
  const cells = grid.nx * grid.ny;
  if (cells <= 2000) return 1;
  if (cells <= 8000) return 2;
  return 3;   // 120×80 → 40×27，兼顾平滑与细节（再粗会糊成一片）
}

// 把 density/velocity 按 stride 做块平均，返回等价的粗网格
function downsample(grid, density, velocity, stride) {
  if (stride === 1) return { grid, density, velocity };
  const { nx, ny, dx, dy, origin } = grid;
  const rnx = Math.ceil(nx / stride);
  const rny = Math.ceil(ny / stride);
  const outD = Array.from({ length: rny }, () => new Array(rnx).fill(0));
  const outV = Array.from({ length: rny }, () => new Array(rnx).fill(null).map(() => [0, 0]));
  const counts = Array.from({ length: rny }, () => new Array(rnx).fill(0));
  for (let iy = 0; iy < ny; iy++) {
    const ry = Math.floor(iy / stride);
    for (let ix = 0; ix < nx; ix++) {
      const rx = Math.floor(ix / stride);
      const d = density[iy][ix];
      const v = velocity[iy][ix];
      outD[ry][rx] += d;
      outV[ry][rx][0] += v[0];
      outV[ry][rx][1] += v[1];
      counts[ry][rx] += 1;
    }
  }
  for (let ry = 0; ry < rny; ry++) {
    for (let rx = 0; rx < rnx; rx++) {
      const c = counts[ry][rx] || 1;
      outD[ry][rx] /= c;
      outV[ry][rx][0] /= c;
      outV[ry][rx][1] /= c;
    }
  }
  return {
    grid: { nx: rnx, ny: rny, dx: dx * stride, dy: dy * stride, origin },
    density: outD,
    velocity: outV,
  };
}

// ---------------------------------------------------------------------------
// 场数据插值（帧间线性插值，仅用于播放演示）
// ---------------------------------------------------------------------------

function lerpMatrix(a, b, t) {
  return a.map((row, iy) => row.map((v, ix) => v + (b[iy][ix] - v) * t));
}

function lerpVelocity(a, b, t) {
  return a.map((row, iy) => row.map((v, ix) => [
    v[0] + (b[iy][ix][0] - v[0]) * t,
    v[1] + (b[iy][ix][1] - v[1]) * t,
  ]));
}

// 使用不晚于游标的最近保存帧，包括末帧。
function sampleNearest(frames, timeS) {
  return frames.findLast((frame) => frame.timeS <= timeS) ?? frames[0];
}

// ---------------------------------------------------------------------------
// 密度 → 颜色（数据编码，3D / 2D / 图例共用同一色标）
// ---------------------------------------------------------------------------

const HEAT_LOW = [232, 220, 199];   // 纸面（零密度，与实体模型同材质）
const HEAT_MID = [217, 154, 50];    // 琥珀（中密度）
const HEAT_HIGH = [164, 74, 45];    // 铜红（高密度）
const HEAT_ALARM = [168, 58, 45];   // 更亮的警示色：仅超过阈值的部分向它过渡
const DENSITY_WARNING_THRESHOLD = 3.0; // 人/m²：警示阈值（暂取常用参考值，待 BOOT-06 与 D 确认）
const EXIT_COLOR = [47, 141, 118];  // #39D6A0 出口色

function densityColor(d, dMax) {
  // 用平方根映射而不是线性：人群密度分布高度偏态（多数格子低、少数极高），
  // 线性映射会让常见区间全部堆在最暗的蓝色段。平方根拉伸低值区，
  // 让 0–dMax 内的差异在视觉上可分辨；高值区仍然明显偏红。
  const t = dMax > EPS ? Math.sqrt(Math.min(1, Math.max(0, d / dMax))) : 0;
  let r, g, b;
  if (t < 0.5) {
    const u = t / 0.5;
    r = HEAT_LOW[0] + (HEAT_MID[0] - HEAT_LOW[0]) * u;
    g = HEAT_LOW[1] + (HEAT_MID[1] - HEAT_LOW[1]) * u;
    b = HEAT_LOW[2] + (HEAT_MID[2] - HEAT_LOW[2]) * u;
  } else {
    const u = (t - 0.5) / 0.5;
    r = HEAT_MID[0] + (HEAT_HIGH[0] - HEAT_MID[0]) * u;
    g = HEAT_MID[1] + (HEAT_HIGH[1] - HEAT_MID[1]) * u;
    b = HEAT_MID[2] + (HEAT_HIGH[2] - HEAT_MID[2]) * u;
  }
  // 警示过渡：超过阈值的部分才向鲜明警示色混合（数据最大值未超阈值时不触发）
  if (dMax > DENSITY_WARNING_THRESHOLD && d > DENSITY_WARNING_THRESHOLD) {
    const w = Math.min(1, (d - DENSITY_WARNING_THRESHOLD) / (dMax - DENSITY_WARNING_THRESHOLD));
    r += (HEAT_ALARM[0] - r) * w;
    g += (HEAT_ALARM[1] - g) * w;
    b += (HEAT_ALARM[2] - b) * w;
  }
  return [r / 255, g / 255, b / 255];
}

// ---------------------------------------------------------------------------
// 3D 场景（表现层 v2：半透明玻璃壳 + 平滑热力面 + 密度着色粒子）
// ---------------------------------------------------------------------------

function makeExitLabel(text, scale = 2.2) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(29, 107, 88, 0.94)';
  ctx.beginPath();
  ctx.roundRect(6, 10, 244, 44, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(243, 236, 221, 0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(6, 10, 244, 44, 4);
  ctx.stroke();
  ctx.fillStyle = '#f3ecdd';
  ctx.font = '600 30px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, toneMapped: false }));
  sprite.scale.set(scale, scale * 0.25, 1);
  return sprite;
}


// 粒子圆形贴图：纯白实心 + 深色描边环。
// 描边确保粒子落在任何热力底色（蓝黄红）上都能分辨。
function makeMallFloorTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#d8c9b2';
  ctx.fillRect(0, 0, 512, 512);
  const tile = 128;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const shade = 206 + ((x * 7 + y * 11) % 5) * 4;
      ctx.fillStyle = `rgb(${shade + 10}, ${shade + 2}, ${shade - 14})`;
      ctx.fillRect(x * tile + 2, y * tile + 2, tile - 4, tile - 4);
      ctx.strokeStyle = 'rgba(121, 104, 78, .18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x * tile + 2.5, y * tile + 2.5, tile - 5, tile - 5);
    }
  }
  ctx.fillStyle = 'rgba(255, 255, 255, .12)';
  for (let i = 0; i < 90; i++) {
    const x = (i * 83) % 512;
    const y = (i * 47) % 512;
    ctx.fillRect(x, y, 1, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

const STORE_NAMES = ["城市书店", "咖啡", "运动", "生活", "花艺", "展厅", "儿童", "餐室"];
let mallStorefrontBase;
const mallSignCache = new Map();

function makeMallStorefrontTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#17140f';
  ctx.fillRect(0, 0, 512, 256);
  for (let pane = 0; pane < 4; pane++) {
    const x = 10 + pane * 126;
    const gradient = ctx.createLinearGradient(0, 24, 0, 218);
    gradient.addColorStop(0, '#f4dfb4');
    gradient.addColorStop(0.55, '#d8b675');
    gradient.addColorStop(1, '#8d6b3f');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, 24, 112, 194);
    ctx.fillStyle = 'rgba(48, 39, 27, .72)';
    ctx.fillRect(x + 12, 150, 88, 8);
    ctx.fillRect(x + 22, 132, 10, 26);
    ctx.fillRect(x + 50, 124, 28, 34);
    ctx.fillRect(x + 86, 140, 8, 18);
    ctx.fillStyle = 'rgba(255, 245, 220, .35)';
    ctx.fillRect(x + 14, 36, 2, 176);
    ctx.fillStyle = '#17140f';
    ctx.fillRect(x + 120, 0, 6, 256);
  }
  ctx.fillStyle = '#0e0b08';
  ctx.fillRect(0, 0, 512, 20);
  ctx.fillRect(0, 236, 512, 20);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

function makeMallSignTexture(name) {
  if (mallSignCache.has(name)) return mallSignCache.get(name);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f3ecdd';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = '#a18d6f';
  ctx.lineWidth = 3;
  ctx.strokeRect(3, 3, 250, 58);
  ctx.fillStyle = '#191c15';
  ctx.font = '600 24px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, 128, 33);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  mallSignCache.set(name, texture);
  return texture;
}

function addMallFacade(root, x, z, width, rotation, index) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  group.rotation.y = rotation;
  const texture = mallStorefrontBase.clone();
  texture.needsUpdate = true;
  texture.repeat.set(Math.max(1, width / 3), 1);
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(width, 2.1),
    new THREE.MeshStandardMaterial({
      map: texture,
      emissiveMap: texture,
      emissive: 0xffffff,
      emissiveIntensity: 0.12,
      roughness: 0.35,
      metalness: 0.05,
    }),
  );
  glass.position.set(0, 1.1, 0.025);
  group.add(glass);
  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(width, 0.1, 0.3),
    new THREE.MeshStandardMaterial({color: 0x2a241a, roughness: 0.65}),
  );
  canopy.position.set(0, 2.25, 0.16);
  group.add(canopy);
  const strip = new THREE.Mesh(
    new THREE.BoxGeometry(width * 0.9, 0.035, 0.06),
    new THREE.MeshBasicMaterial({color: 0xe0a23a, toneMapped: false}),
  );
  strip.position.set(0, 2.18, 0.31);
  group.add(strip);
  if (width >= 2.4) {
    const name = STORE_NAMES[index % STORE_NAMES.length];
    const signWidth = Math.min(2.8, width * 0.62);
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(signWidth, signWidth / 4),
      new THREE.MeshBasicMaterial({map: makeMallSignTexture(name), transparent: true, toneMapped: false}),
    );
    sign.position.set(0, 2.56, 0.2);
    group.add(sign);
  }
  root.add(group);
}

function buildMallFrontage(scene, root, exitCells) {
  if (!mallStorefrontBase) mallStorefrontBase = makeMallStorefrontTexture();
  const {nx, ny, dx, dy, origin} = scene.grid;
  const vertical = new Map();
  const horizontal = new Map();
  const isWalkable = (x, y) => x >= 0 && y >= 0 && x < nx && y < ny && scene.walkable[y][x];
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (scene.walkable[iy][ix]) continue;
      if (isWalkable(ix + 1, iy) && !exitCells.has(`${ix + 1},${iy}`)) add(vertical, `p:${ix}`, iy);
      if (isWalkable(ix - 1, iy) && !exitCells.has(`${ix - 1},${iy}`)) add(vertical, `m:${ix}`, iy);
      if (isWalkable(ix, iy + 1) && !exitCells.has(`${ix},${iy + 1}`)) add(horizontal, `p:${iy}`, ix);
      if (isWalkable(ix, iy - 1) && !exitCells.has(`${ix},${iy - 1}`)) add(horizontal, `m:${iy}`, ix);
    }
  }
  const runs = (values) => {
    values.sort((a, b) => a - b);
    const out = [];
    let start = values[0];
    let prev = values[0];
    for (let i = 1; i < values.length; i++) {
      if (values[i] === prev + 1) prev = values[i];
      else { out.push([start, prev]); start = prev = values[i]; }
    }
    if (start !== undefined) out.push([start, prev]);
    return out;
  };
  let index = 0;
  const addRun = (center, width, rotation) => {
    if (width < 1.2) return;
    const modules = Math.max(1, Math.round(width / 5));
    const moduleWidth = width / modules;
    for (let m = 0; m < modules; m++) {
      const offset = -width / 2 + (m + 0.5) * moduleWidth;
      const [x, z] = center(offset);
      addMallFacade(root, x, z, moduleWidth - 0.08, rotation, index++);
    }
  };
  for (const [key, values] of vertical) {
    const [side, ixText] = key.split(':');
    const ix = Number(ixText);
    const x = origin[0] + (side === 'p' ? ix + 1 : ix) * dx;
    const rotation = side === 'p' ? Math.PI / 2 : -Math.PI / 2;
    for (const [start, end] of runs(values)) {
      const width = (end - start + 1) * dy;
      const z0 = -(origin[1] + (start + (end - start + 1) / 2) * dy);
      addRun((offset) => [x, z0 + offset], width, rotation);
    }
  }
  for (const [key, values] of horizontal) {
    const [side, iyText] = key.split(':');
    const iy = Number(iyText);
    const z = -(origin[1] + (side === 'p' ? iy + 1 : iy) * dy);
    const rotation = side === 'p' ? Math.PI : 0;
    for (const [start, end] of runs(values)) {
      const width = (end - start + 1) * dx;
      const x0 = origin[0] + (start + (end - start + 1) / 2) * dx;
      addRun((offset) => [x0 + offset, z], width, rotation);
    }
  }
}

function makeCircleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.60, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.68, 'rgba(20, 26, 36, 1)');   // 深色描边环
  grad.addColorStop(0.80, 'rgba(20, 26, 36, 0.85)');
  grad.addColorStop(1, 'rgba(20, 26, 36, 0)');      // 柔和外扩
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(32, 32, 31, 0, Math.PI * 2);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

// 平滑热力面：整个网格共用 (nx+1)×(ny+1) 个角点顶点，
// 角点颜色取相邻可通行单元密度的均值，双线性过渡替代逐单元平涂。
// 仅表现层变化：输入 density 与单位与契约完全一致。
function buildHeatSurface(scene) {
  const { nx, ny, dx, dy, origin } = scene.grid;
  const positions = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      positions.push(origin[0] + i * dx, 0.02, -(origin[1] + j * dy));
    }
  }
  const indices = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!scene.walkable[iy][ix]) continue;
      const v = (i, j) => j * (nx + 1) + i;
      const a = v(ix, iy);
      const b = v(ix + 1, iy);
      const c = v(ix + 1, iy + 1);
      const d = v(ix, iy + 1);
      indices.push(a, b, c, a, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array((positions.length / 3) * 4), 4));
  geometry.setIndex(indices);
  return geometry;
}

function updateHeatSurface(mesh, scene, density, dMax) {
  const { nx, ny } = scene.grid;
  const colorAttr = mesh.geometry.getAttribute('color');
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      let sum = 0;
      let n = 0;
      for (const [ci, cj] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]]) {
        if (ci < 0 || cj < 0 || ci >= nx || cj >= ny) continue;
        if (!scene.walkable[cj][ci]) continue;
        sum += density[cj][ci];
        n++;
      }
      const densityValue = n > 0 ? sum / n : 0;
      const c = densityColor(densityValue, dMax);
      const t = dMax > 0 ? Math.min(1, densityValue / dMax) : 0;
      const alpha = t <= 0.001 ? 0 : Math.min(0.82, 0.12 + t * 0.75);
      colorAttr.setXYZW(j * (nx + 1) + i, c[0], c[1], c[2], alpha);
    }
  }
  colorAttr.needsUpdate = true;
}

function buildStaticStructure(scene, root, exitCells) {
  const { nx, ny, dx, dy, origin } = scene.grid;
  const maxDim = Math.max(nx * dx, ny * dy);
  const wallH = 1.8;

  // 地面（接收阴影）：商场石材地面，4 个铺装单元循环一次。
  const floorTexture = makeMallFloorTexture();
  floorTexture.repeat.set((nx * dx + 14) / 4, (ny * dy + 14) / 4);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(nx * dx + 14, ny * dy + 14),
    new THREE.MeshStandardMaterial({ map: floorTexture, color: 0xffffff, roughness: 0.9, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(origin[0] + (nx * dx) / 2, -0.01, -(origin[1] + (ny * dy) / 2));
  ground.receiveShadow = true;
  root.add(ground);

  // 5 m 主网格：保留建筑制图的尺度感，用大格代替逐格线，避免透视摩尔纹。
  const stepI = Math.max(1, Math.round(5 / dx));
  const stepJ = Math.max(1, Math.round(5 / dy));
  const linePts = [];
  for (let i = 0; i <= nx; i += stepI) {
    const x = origin[0] + i * dx;
    linePts.push(x, 0.012, -origin[1], x, 0.012, -(origin[1] + ny * dy));
  }
  for (let j = 0; j <= ny; j += stepJ) {
    const y = origin[1] + j * dy;
    linePts.push(origin[0], 0.012, -y, origin[0] + nx * dx, 0.012, -y);
  }
  const lineGeom = new THREE.BufferGeometry();
  lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
  root.add(new THREE.LineSegments(lineGeom, new THREE.LineBasicMaterial({
    color: 0x7b6a4f, transparent: true, opacity: 0.2,
  })));

  // 墙体：半透明玻璃壳 + 描边，任意角度都能看到馆内（出口侧留空）
  const wallMat = new THREE.MeshPhysicalMaterial({
    color: 0xe8dcc7,
    transparent: true,
    opacity: 0.22,
    roughness: 0.35,
    metalness: 0,
    depthWrite: false,
  });
  const wallEdgeMat = new THREE.LineBasicMaterial({ color: 0x9b8a6b, transparent: true, opacity: 0.5 });
  const thin = 0.14;
  // 边界墙按连续段合并：同一侧连续的格子合成一个长条，
  // 避免密集网格（120×80）产生数千个独立 Mesh 拖慢渲染。
  const wallSegments = [];

  function mergeRuns(indices, side) {
    let start = null;
    let prev = null;
    const flush = () => {
      if (start !== null) wallSegments.push({ side, from: start, to: prev });
    };
    for (const k of indices) {
      if (start === null) { start = k; prev = k; }
      else if (k === prev + 1) { prev = k; }
      else { flush(); start = k; prev = k; }
    }
    flush();
  }

  const westRun = [];
  const eastRun = [];
  const southRun = [];
  const northRun = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!scene.walkable[iy][ix] || exitCells.has(`${ix},${iy}`)) continue;
      if (ix === 0) westRun.push(iy);
      if (ix === nx - 1) eastRun.push(iy);
      if (iy === 0) southRun.push(ix);
      if (iy === ny - 1) northRun.push(ix);
    }
  }
  mergeRuns(westRun, 'W');
  mergeRuns(eastRun, 'E');
  mergeRuns(southRun, 'S');
  mergeRuns(northRun, 'N');

  for (const seg of wallSegments) {
    const y0 = origin[1] + seg.from * dy;
    const y1 = origin[1] + (seg.to + 1) * dy;
    const x0 = origin[0] + seg.from * dx;
    const x1 = origin[0] + (seg.to + 1) * dx;
    let cx, cz, sx, sz;
    if (seg.side === 'W') { cx = origin[0] - thin / 2; cz = -(y0 + y1) / 2; sx = thin; sz = y1 - y0; }
    else if (seg.side === 'E') { cx = origin[0] + nx * dx + thin / 2; cz = -(y0 + y1) / 2; sx = thin; sz = y1 - y0; }
    else if (seg.side === 'S') { cx = (x0 + x1) / 2; cz = -origin[1] + thin / 2; sx = x1 - x0; sz = thin; }
    else { cx = (x0 + x1) / 2; cz = -(origin[1] + ny * dy) - thin / 2; sx = x1 - x0; sz = thin; }
    const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, wallH, sz), wallMat);
    wall.position.set(cx, wallH / 2, cz);
    root.add(wall);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(wall.geometry), wallEdgeMat);
    edges.position.copy(wall.position);
    root.add(edges);
  }

  // 障碍：不可通行单元。按行合并连续段，避免密集网格产生大量 Mesh。
  const obstacleMat = new THREE.MeshStandardMaterial({ color: 0xd8cbb4, roughness: 0.88, metalness: 0.02 });
  const obstacleEdgeMat = new THREE.LineBasicMaterial({ color: 0x8a7a5c, transparent: true, opacity: 0.55 });
  for (let iy = 0; iy < ny; iy++) {
    let runStart = null;
    for (let ix = 0; ix <= nx; ix++) {
      const solid = ix < nx && !scene.walkable[iy][ix];
      if (solid && runStart === null) runStart = ix;
      if (!solid && runStart !== null) {
        const w = (ix - runStart) * dx;
        const cx = origin[0] + runStart * dx + w / 2;
        const cy = origin[1] + (iy + 0.5) * dy;
        const block = new THREE.Mesh(new THREE.BoxGeometry(w * 0.95, wallH, dy * 0.92), obstacleMat);
        block.position.set(cx, wallH / 2, -cy);
        block.castShadow = true;
        root.add(block);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(block.geometry), obstacleEdgeMat);
        edges.position.copy(block.position);
        root.add(edges);
        runStart = null;
      }
    }
  }

  buildMallFrontage(scene, root, exitCells);

  // 出口：地面高亮垫 + 边界门洞光片 + 标签
  const exitPadMat = new THREE.MeshBasicMaterial({ color: 0x2f8d76, toneMapped: false });
  const doorMat = new THREE.MeshBasicMaterial({
    color: 0x2f8d76,
    transparent: true,
    opacity: 0.3,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const doorH = 1.25;
  for (const exit of scene.exits) {
    let sx = 0;
    let sy = 0;
    // 每格的地面高亮垫用一个大平面覆盖该出口所有格子（按包围盒），
    // 避免密集网格下每个出口产生十几个小 Mesh。
    let minIx = Infinity, maxIx = -Infinity, minIy = Infinity, maxIy = -Infinity;
    for (const [ix, iy] of exit.cells) {
      const cx = origin[0] + (ix + 0.5) * dx;
      const cy = origin[1] + (iy + 0.5) * dy;
      sx += cx;
      sy += cy;
      minIx = Math.min(minIx, ix); maxIx = Math.max(maxIx, ix);
      minIy = Math.min(minIy, iy); maxIy = Math.max(maxIy, iy);
    }
    if (exit.cells.length > 0) {
      const w = (maxIx - minIx + 1) * dx;
      const h = (maxIy - minIy + 1) * dy;
      const cx = origin[0] + minIx * dx + w / 2;
      const cy = origin[1] + minIy * dy + h / 2;
      const pad = new THREE.Mesh(new THREE.BoxGeometry(w * 0.98, 0.04, h * 0.98), exitPadMat);
      pad.position.set(cx, 0.03, -cy);
      root.add(pad);
    }

    // 贴网格边界的侧面挂半透明"门洞"光片，远看也能识别出口位置
    for (const [ix, iy] of exit.cells) {
      const x0 = origin[0] + ix * dx;
      const x1 = x0 + dx;
      const y0 = origin[1] + iy * dy;
      const y1 = y0 + dy;
      const doors = [];
      if (ix === 0) doors.push([x0 - 0.02, -(y0 + dy / 2), dy, Math.PI / 2]);
      if (ix === nx - 1) doors.push([x1 + 0.02, -(y0 + dy / 2), dy, Math.PI / 2]);
      if (iy === 0) doors.push([x0 + dx / 2, -y0 + 0.02, dx, 0]);
      if (iy === ny - 1) doors.push([x0 + dx / 2, -y1 - 0.02, dx, 0]);
      for (const [px, pz, w, rotY] of doors) {
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, doorH), doorMat);
        panel.position.set(px, doorH / 2, pz);
        panel.rotation.y = rotY;
        root.add(panel);
      }
    }
    // 标签尺寸随场馆缩放：约 9% 场馆长边，保证小展厅和大体育馆都易读
    const label = makeExitLabel(`出口 ${exit.exitId}`, Math.max(2.6, maxDim * 0.09));
    label.position.set(sx / exit.cells.length, 2.35, -(sy / exit.cells.length));
    root.add(label);
  }

}

// ---------------------------------------------------------------------------
// 示意粒子：跟随连续速度场（象牙白 + 深色描边，与热力图全色域保持明度对比；
// 密度信息由地面色标承担。数量与路径仅示意，不代表真实人数）
// ---------------------------------------------------------------------------

const PARTICLE_COUNT = 400;
// 固定横向微扰的最大比例（相对局部流速）：Mock 场是单元平均值，纯平流会让
// 同一流路上的所有示踪粒子汇聚成一条理想直线（如 Mock (0,1) 绕行单元的出口带），
// 加上亚单元尺度的个体差异后粒子带才接近人群形态。只影响示意粒子，不改动场数据。
const PARTICLE_JITTER_REL = 0.15;

function listWalkableCells(scene) {
  const { nx, ny } = scene.grid;
  const cells = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (scene.walkable[iy][ix]) cells.push([ix, iy]);
    }
  }
  return cells;
}

function createParticles(scene) {
  const walkableCells = listWalkableCells(scene); // validate 已保证至少一个可通行单元
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const state = []; // {x, y}（米）+ 固定微扰 (jx, jy)，随局部流速缩放后叠加

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    state.push(spawnInCell(scene, walkableCells[Math.floor(Math.random() * walkableCells.length)]));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    map: makeCircleTexture(),
    color: 0xeef2f7, // 象牙白：热力图全色域中最亮为黄（明度约 0.6），白色始终形成明度差
    size: 0.14,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.95,
    alphaTest: 0.05,
    depthWrite: false,
    toneMapped: false,
  });
  const points = new THREE.Points(geometry, material);
  return { points, state, positions, spawnWeighted: createWeightedSpawner(walkableCells) };
}

// ---------------------------------------------------------------------------
// 轨迹驱动的个体点（C 输出的真实个体位置，不是示意粒子）
// ---------------------------------------------------------------------------

// 轨迹回放：按时间在相邻两帧之间线性插值每个 agent 的位置。
// 性能要点（曾导致页面卡死）：
//   · id → 帧内索引的映射在初始化时预建，不在每帧 new Map
//   · 实例矩阵复用，不产生临时对象
function createTrajectoryFigures(playback) {
  const frames = playback.frames;
  const maxAgents = frames.reduce((m, f) => Math.max(m, f.agents.length), 0);

  // 人形由躯干、头、双臂和双腿组成。四肢用实例矩阵做步态摆动，
  // 朝向跟随速度；不是把同一个胶囊整体平移，因此不会出现“滑行人偶”。
  const torsoGeo = new THREE.CapsuleGeometry(0.16, 0.42, 4, 10);
  const headGeo = new THREE.SphereGeometry(0.115, 10, 8);
  const legGeo = new THREE.CapsuleGeometry(0.055, 0.46, 3, 8);
  const armGeo = new THREE.CapsuleGeometry(0.045, 0.34, 3, 8);
  const torsoMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.62, metalness: 0.02,
    emissive: 0x1a1510, emissiveIntensity: 0.1,
  });
  const headMaterial = new THREE.MeshStandardMaterial({color: 0xd6b48f, roughness: 0.72});
  const legMaterial = new THREE.MeshStandardMaterial({color: 0x2d3038, roughness: 0.86});
  const armMaterial = new THREE.MeshStandardMaterial({color: 0xc79a72, roughness: 0.78});
  const makeMesh = (geo, material, colorable = false) => {
    const mesh = new THREE.InstancedMesh(geo, material, Math.max(maxAgents, 1));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.count = 0;
    mesh.frustumCulled = false;
    if (colorable) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(Math.max(maxAgents, 1) * 3).fill(1), 3);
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

  const clothing = [0x2b3a4a, 0x6b3f2a, 0x3f4a35, 0x4a4550, 0x1d6b58, 0x8a6a3a].map((color) => new THREE.Color(color));
  return {
    bodyMesh: torsoMesh, torsoMesh, headMesh, leftLegMesh, rightLegMesh, leftArmMesh, rightArmMesh,
    maxAgents, count: 0, frames, idIndexPerFrame, headY: 1.5, clothing,
    root: new THREE.Matrix4(), local: new THREE.Matrix4(), pose: new THREE.Matrix4(),
    rot: new THREE.Matrix4(), drop: new THREE.Matrix4(),
    position: new THREE.Vector3(), quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(), yaw: new THREE.Euler(),
  };
}

function figureIdSeed(agent) {
  return typeof agent.id === "number"
    ? agent.id
    : String(agent.id).split("").reduce((sum, char) => sum + char.charCodeAt(0), 0);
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
function updateTrajectoryFigures(holder, timeS) {
  const { frames, idIndexPerFrame } = holder;
  const world = (person) => [person.x, 0, -person.y];
  let n = 0;
  if (frames.length > 0) {
    let k = 0;
    while (k < frames.length - 2 && timeS > frames[k + 1].timeS) k++;
    const lo = frames[k];
    const hi = frames[Math.min(k + 1, frames.length - 1)];
    const span = hi.timeS - lo.timeS;
    const a = span > 0 ? Math.min(1, Math.max(0, (timeS - lo.timeS) / span)) : 0;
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
      const vx = (agent.vx || 0) + (((hiAgents[j]?.vx) || 0) - (agent.vx || 0)) * a;
      const vy = (agent.vy || 0) + (((hiAgents[j]?.vy) || 0) - (agent.vy || 0)) * a;
      const speed = Math.hypot(vx, vy);
      const seed = figureIdSeed(agent);
      const scale = 0.92 + ((seed >>> 8) % 100) / 100 * 0.15;
      const phase = timeS * (2.5 + speed * 1.8) + (seed % 628) / 100;
      const swing = Math.sin(phase) * Math.min(0.58, 0.16 + speed * 0.26);
      const bob = Math.abs(Math.sin(phase)) * 0.016;
      const ahead = world({x: agent.x + vx * 0.2, y: agent.y + vy * 0.2});
      const dx = ahead[0] - start[0];
      const dz = ahead[2] - start[2];
      const yaw = speed > 0.05 ? Math.atan2(dx, dz) : 0;
      holder.position.set(x, y + bob, z);
      holder.quaternion.setFromEuler(holder.yaw.set(0, yaw, 0));
      holder.scale.set(scale, scale, scale);
      holder.root.compose(holder.position, holder.quaternion, holder.scale);

      // 躯干略前倾；左右腿和手臂反相摆动。
      setFigurePart(holder, holder.torsoMesh, n, 0, 1.02, 0, -Math.min(0.12, speed * 0.06), 0);
      setFigurePart(holder, holder.headMesh, n, 0, 1.5, 0, 0, 0);
      setFigurePart(holder, holder.leftLegMesh, n, -0.085, 0.68, 0, swing, 0.57);
      setFigurePart(holder, holder.rightLegMesh, n, 0.085, 0.68, 0, -swing, 0.57);
      setFigurePart(holder, holder.leftArmMesh, n, -0.205, 1.28, 0, -swing * 0.9, 0.43);
      setFigurePart(holder, holder.rightArmMesh, n, 0.205, 1.28, 0, swing * 0.9, 0.43);

      holder.torsoMesh.setColorAt(n, holder.clothing[(seed >>> 0) % holder.clothing.length]);
      n++;
    }
  }
  holder.torsoMesh.count = n;
  holder.headMesh.count = n;
  holder.leftLegMesh.count = n;
  holder.rightLegMesh.count = n;
  holder.leftArmMesh.count = n;
  holder.rightArmMesh.count = n;
  for (const mesh of [holder.torsoMesh, holder.headMesh, holder.leftLegMesh, holder.rightLegMesh,
    holder.leftArmMesh, holder.rightArmMesh]) {
    mesh.instanceMatrix.needsUpdate = true;
  }
  if (holder.torsoMesh.instanceColor) holder.torsoMesh.instanceColor.needsUpdate = true;
  holder.count = n;
}

// 在单元内随机取点生成粒子状态；附带固定横向微扰（生成时随机、此后不变）。
// 重投放也走本函数，保证任何时刻的粒子状态都携带微扰字段——
// 若丢失，下一帧 NaN 坐标会让动画循环崩溃（真实教训）。
function spawnInCell(scene, [ix, iy]) {
  const { dx, dy, origin } = scene.grid;
  const ang = Math.random() * Math.PI * 2;
  const mag = PARTICLE_JITTER_REL * Math.random();
  return {
    x: origin[0] + (ix + 0.15 + Math.random() * 0.7) * dx,
    y: origin[1] + (iy + 0.15 + Math.random() * 0.7) * dy,
    jx: Math.cos(ang) * mag,
    jy: Math.sin(ang) * mag,
  };
}

function cellOf(scene, x, y) {
  const { nx, ny, dx, dy, origin } = scene.grid;
  const ix = Math.floor((x - origin[0]) / dx);
  const iy = Math.floor((y - origin[1]) / dy);
  // Number.isFinite 拦截 NaN：NaN 与任何比较都是 false，不能只靠边界判断
  if (!Number.isFinite(ix) || !Number.isFinite(iy) || ix < 0 || ix >= nx || iy < 0 || iy >= ny) return null;
  return [ix, iy];
}

// 按当前密度加权重投放。权重累积表只在密度数组变化时惰性重建一次
// （插值后的 density 每帧都是新数组，因此每帧至多重建一次），
// 单次重投放用二分查找定位单元，避免大网格上每次重投放都全网格扫描。
function createWeightedSpawner(cells) {
  let cacheDensity = null;
  let cacheDMax = -1;
  const cumulative = new Float64Array(cells.length);

  return function spawnWeighted(density, dMax) {
    if (density !== cacheDensity || dMax !== cacheDMax) {
      let total = 0;
      for (let i = 0; i < cells.length; i++) {
        const [ix, iy] = cells[i];
        total += Math.max(density[iy][ix], dMax * 0.05);
        cumulative[i] = total;
      }
      cacheDensity = density;
      cacheDMax = dMax;
    }
    const r = Math.random() * cumulative[cells.length - 1];
    let lo = 0;
    let hi = cells.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (r <= cumulative[mid]) hi = mid;
      else lo = mid + 1;
    }
    return cells[lo];
  };
}

function updateParticles(particles, scene, density, velocity, dMax, dt) {
  const { points, state, positions } = particles;
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    let p = state[i];
    const cell = cellOf(scene, p.x, p.y);
    if (!cell || !scene.walkable[cell[1]][cell[0]]) {
      // 走出边界 / 进入障碍：按当前密度加权重新投放
      state[i] = p = spawnInCell(scene, particles.spawnWeighted(density, dMax));
    } else {
      const [ix, iy] = cell;
      const [vx, vy] = velocity[iy][ix];
      // 微扰按局部流速缩放：场数据方向与单位不变，仅示意粒子带有个体横向差异
      const speed = Math.hypot(vx, vy);
      p.x += (vx + p.jx * speed) * dt;
      p.y += (vy + p.jy * speed) * dt;
    }
    positions[i * 3] = p.x;
    positions[i * 3 + 1] = 0.55;
    positions[i * 3 + 2] = -p.y;
  }
  points.geometry.getAttribute('position').needsUpdate = true;
}

// ---------------------------------------------------------------------------
// 2D 俯视图（数据坐标：x → 右，y → 上；canvas y 轴向下，需翻转）
// ---------------------------------------------------------------------------

// 功能①：2D 俯视图当前选中对象（出口 / 楼梯带 / 热点）。
// 用模块级变量而不是函数参数传递：draw2d 的参数签名是 E 联调适配的补丁锚点，
// 不能在尾部追加参数，否则工作台注入参考路线时会因锚点失配而启动失败。
let selectedObject = null;

// Source rows belong to the full simulation grid. Keep them in that coordinate
// system until rendering, including when the displayed grid is cropped or coarser.
function projectGrid(source, display) {
  const x = (ix) => (source.origin[0] + ix * source.dx - display.origin[0]) / display.dx;
  const y = (iy) => (source.origin[1] + iy * source.dy - display.origin[1]) / display.dy;
  const exitKey = (ix, iy) => `${Math.floor(x(ix + 0.5))},${Math.floor(y(iy + 0.5))}`;
  const stairBox = (stair) => stair && ({
    left: (stair.left_m - display.origin[0]) / display.dx,
    right: (stair.right_m - display.origin[0]) / display.dx,
    bottom: y(stair.row), top: y(stair.row + stair.rows),
  });
  const hotspotBox = (h) => ({
    left: x(h.ix), right: x(h.ix + 1), bottom: y(h.iy), top: y(h.iy + 1),
  });
  return { exitKey, stairBox, hotspotBox };
}

function activeHotspot(h, timeS) {
  return h.startS <= timeS && timeS <= h.endS;
}

function draw2d(canvas, scene, density, velocity, dMax, hover, exitCells, analysis, timeS, agents, sceneSrcGrid) {
  const ctx = canvas.getContext('2d');
  const { nx, ny, dx, dy, origin } = scene.grid;
  const W = canvas.width;
  const H = canvas.height;
  const cs = Math.min((W - 70) / nx, (H - 70) / ny); // 留出坐标轴空间
  const ox = (W - cs * nx) / 2 + 25;
  const oy = (H - cs * ny) / 2 + 25; // canvas 顶部留轴标签
  const paperView = document.documentElement.classList.contains('ct-paired-view');

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = paperView ? '#f3ecdd' : '#0b100c';
  ctx.fillRect(0, 0, W, H);

  // 出口单元在“当前显示网格”上的位置。
  // exitCells 用原始网格坐标，而 2D 可能是降采样后的网格，必须换算，
  // 否则只有坐标碰巧重合的格子会变绿（真实 bug：人从没标绿的出口离开）。
  const srcGrid = sceneSrcGrid || scene.grid;
  const projection = projectGrid(srcGrid, scene.grid);
  const exitCellsShown = new Set();
  for (const key of exitCells) {
    const [ex, ey] = key.split(',').map(Number);
    exitCellsShown.add(projection.exitKey(ex, ey));
  }

  // 单元（canvas 行号 = ny-1-iy，保证 y 向上）
  // 数组行号与场景栅格一致：density[iy][ix]、walkable[iy][ix] 的 iy 都是 y 向上计数
  // （origin + iy*dy）。画布翻转与数组行号只能有一次，所以这里只翻一次。
  // 画布行翻转在行号保持“与数组一致”时只应在下文的单元循环里发生一次（见 2D 俯视图）。
  // 这里给每个格子一个 y 向上计数的行号，供 density[row][ix] / walkable[row][ix] 使用。
  for (let row = 0; row < ny; row++) {
    for (let ix = 0; ix < nx; ix++) {
      const px = ox + ix * cs;
      const py = oy + (ny - 1 - row) * cs;
      if (exitCellsShown.has(`${ix},${row}`)) {
        if (!paperView) {
          ctx.save();
          ctx.shadowColor = `rgba(${EXIT_COLOR[0]}, ${EXIT_COLOR[1]}, ${EXIT_COLOR[2]}, 0.8)`;
          ctx.shadowBlur = 8;
        }
        ctx.fillStyle = `rgb(${EXIT_COLOR[0]}, ${EXIT_COLOR[1]}, ${EXIT_COLOR[2]})`;
        ctx.fillRect(px, py, cs, cs);
        if (!paperView) ctx.restore();
      } else if (scene.walkable[row][ix]) {
        if (paperView) {
          const t = dMax > 0 ? Math.sqrt(Math.min(1, Math.max(0, density[row][ix] / dMax))) : 0;
          const low = [247, 240, 226];
          const high = [189, 91, 48];
          const mid = [217, 154, 50];
          let r, g, b;
          if (t < 0.5) {
            const u = t / 0.5;
            r = low[0] + (mid[0] - low[0]) * u;
            g = low[1] + (mid[1] - low[1]) * u;
            b = low[2] + (mid[2] - low[2]) * u;
          } else {
            const u = (t - 0.5) / 0.5;
            r = mid[0] + (high[0] - mid[0]) * u;
            g = mid[1] + (high[1] - mid[1]) * u;
            b = mid[2] + (high[2] - mid[2]) * u;
          }
          ctx.fillStyle = `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
        } else {
          const [r, g, b] = densityColor(density[row][ix], dMax);
          ctx.fillStyle = `rgb(${r * 255 | 0}, ${g * 255 | 0}, ${b * 255 | 0})`;
        }
        ctx.fillRect(px, py, cs, cs);
      } else {
        ctx.fillStyle = paperView ? '#cdbfa7' : '#2a3328';
        ctx.fillRect(px, py, cs, cs);
      }
      ctx.strokeStyle = paperView ? 'rgba(90, 74, 48, 0.14)' : 'rgba(6, 10, 7, 0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, cs - 1, cs - 1);
    }
  }

  if (paperView) {
    ctx.strokeStyle = '#a18d6f';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox, oy, nx * cs, ny * cs);
  }

  // 速度箭头
  ctx.strokeStyle = paperView ? 'rgba(90, 74, 48, 0.65)' : 'rgba(239, 230, 212, 0.92)';
  ctx.fillStyle = paperView ? 'rgba(90, 74, 48, 0.65)' : 'rgba(239, 230, 212, 0.92)';
  ctx.lineWidth = 1.4;
  for (let row = 0; row < ny; row++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!scene.walkable[row][ix]) continue;
      const [vx, vy] = velocity[row][ix];
      const mag = Math.hypot(vx, vy);
      if (mag < 0.02) continue;
      const cx = ox + (ix + 0.5) * cs;
      const cy = oy + (ny - 0.5 - row) * cs;
      const len = Math.min(cs * 0.42, mag * 60);
      const ux = (vx / mag) * len;
      const uy = -(vy / mag) * len; // canvas y 翻转
      const ex = cx + ux;
      const ey = cy + uy;
      ctx.beginPath();
      ctx.moveTo(cx - ux, cy - uy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      // 箭头头部
      const ang = Math.atan2(uy, ux);
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 5 * Math.cos(ang - 0.4), ey - 5 * Math.sin(ang - 0.4));
      ctx.lineTo(ex - 5 * Math.cos(ang + 0.4), ey - 5 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
    }
  }

  const stair = scene.building?.stair;
  const band = projection.stairBox(stair);
  if (paperView && stair) {
    const sx0 = ox + band.left * cs;
    const sx1 = ox + band.right * cs;
    const sy0 = oy + (ny - band.top) * cs;
    const sy1 = oy + (ny - band.bottom) * cs;
    ctx.save();
    ctx.fillStyle = 'rgba(217, 154, 50, 0.14)';
    ctx.fillRect(sx0, sy0, sx1 - sx0, sy1 - sy0);
    ctx.strokeStyle = '#b4562e';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(sx0 + 0.5, sy0 + 0.5, sx1 - sx0 - 1, sy1 - sy0 - 1);
    ctx.setLineDash([]);
    ctx.fillStyle = '#7b3a22';
    ctx.font = '600 10px "Cascadia Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`STAIR ${stair.width_m}m`, (sx0 + sx1) / 2, sy0 - 5);
    ctx.restore();
  }

  // 坐标轴指示（方向自检的直观参照）
  ctx.strokeStyle = '#d99a32';
  ctx.fillStyle = '#d99a32';
  ctx.font = '13px sans-serif';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(ox, oy + ny * cs + 14);
  ctx.lineTo(ox + 40, oy + ny * cs + 14);
  ctx.stroke();
  ctx.fillText('x', ox + 46, oy + ny * cs + 18);
  ctx.beginPath();
  ctx.moveTo(ox - 14, oy + ny * cs);
  ctx.lineTo(ox - 14, oy + ny * cs - 40);
  ctx.stroke();
  ctx.fillText('y', ox - 22, oy + ny * cs - 46);
  ctx.font = '11px sans-serif';
  ctx.fillStyle = paperView ? '#716b5c' : '#978c78';
  ctx.fillText('绿色为出口，速度箭头应指向出口', ox, oy - 8);

  // 分析热点叠加：仅显示当前时刻处于持续区间内的热点。
  // 重要：热点的 ix/iy 是 D 按原始网格给出的，而 2D 视图可能显示降采样后的网格，
  // 必须按同一比例换算，否则会画到画布外面（曾出现红框跑到场馆外）。
  if (analysis?.available && analysis.hotspots.length > 0 && Number.isFinite(timeS)) {
    for (const h of analysis.hotspots) {
      if (!activeHotspot(h, timeS)) continue;
      const box = projection.hotspotBox(h);
      const px = ox + box.left * cs;
      const py = oy + (ny - box.top) * cs;
      const w = (box.right - box.left) * cs;
      const height = (box.top - box.bottom) * cs;
      // 热点只描边 + 极淡填充：避免密集时把个体点和热力色完全盖住
      ctx.fillStyle = paperView ? 'rgba(180, 86, 46, 0.08)' : 'rgba(255, 72, 61, 0.10)';
      ctx.fillRect(px, py, w, height);
      ctx.strokeStyle = paperView ? 'rgba(180, 86, 46, 0.55)' : 'rgba(255, 72, 61, 0.85)';
      ctx.lineWidth = Math.max(1, cs * 0.14);
      ctx.strokeRect(px, py, w, height);
    }
  }

  // 个体位置（轨迹模式）：与 3D 中的点一致，白点 + 深色描边
  if (agents && agents.length > 0) {
    const { dx, dy, origin } = scene.grid;
    const r = Math.max(2, cs * 0.28);
    for (const a of agents) {
      // 人员位置落在单元中心口径：单元 (ix, iy) 的中心是 origin + ((ix+0.5)*dx, (iy+0.5)*dy)，
      // 画布上与单元循环保持同一次翻转（行 = ny-1-iy）。
      const px = ox + ((a.x - origin[0]) / dx) * cs;
      const py = oy + ny * cs - ((a.y - origin[1]) / dy) * cs;
      if (px < ox - cs || px > ox + nx * cs + cs || py < oy - cs || py > oy + ny * cs + cs) continue;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = paperView ? '#b4562e' : '#ffffff';
      ctx.fill();
      ctx.strokeStyle = paperView ? 'rgba(251, 247, 237, 0.95)' : 'rgba(20, 26, 36, 0.9)';
      ctx.lineWidth = Math.max(1, r * 0.35);
      ctx.stroke();
    }
  }

  // 功能①：选中对象高亮（琥珀色，区别于热点红框与出口绿格）
  const selected = selectedObject;
  if (selected) {
    const SEL = '217, 154, 50'; // 琥珀（--amber）
    if (selected.kind === 'exit') {
      for (const [ex, ey] of selected.cells) {
        const [tx, ty] = projection.exitKey(ex, ey).split(',').map(Number);
        ctx.fillStyle = `rgba(${SEL}, 0.45)`;
        ctx.fillRect(ox + tx * cs, oy + (ny - 1 - ty) * cs, cs, cs);
      }
    } else if (selected.kind === 'stair' && band) {
      const sx0 = ox + band.left * cs;
      const sx1 = ox + band.right * cs;
      const sy0 = oy + (ny - band.top) * cs;
      const sy1 = oy + (ny - band.bottom) * cs;
      ctx.save();
      ctx.fillStyle = `rgba(${SEL}, 0.30)`;
      ctx.fillRect(sx0, sy0, sx1 - sx0, sy1 - sy0);
      ctx.strokeStyle = `rgba(${SEL}, 0.95)`;
      ctx.lineWidth = 2.4;
      ctx.strokeRect(sx0 + 1, sy0 + 1, sx1 - sx0 - 2, sy1 - sy0 - 2);
      ctx.restore();
    } else if (selected.kind === 'hotspot' && activeHotspot(selected.hotspot, timeS)) {
      const box = projection.hotspotBox(selected.hotspot);
      const px = ox + box.left * cs;
      const py = oy + (ny - box.top) * cs;
      const w = (box.right - box.left) * cs;
      const height = (box.top - box.bottom) * cs;
      ctx.fillStyle = `rgba(${SEL}, 0.22)`;
      ctx.fillRect(px, py, w, height);
      ctx.strokeStyle = `rgba(${SEL}, 0.95)`;
      ctx.lineWidth = 2.4;
      ctx.strokeRect(px, py, w, height);
    }
  }

  // 悬停高亮
  if (hover) {
    ctx.fillStyle = paperView ? 'rgba(180, 86, 46, 0.08)' : 'rgba(255, 255, 255, 0.1)';
    ctx.fillRect(ox + hover.ix * cs, oy + (ny - 1 - hover.iy) * cs, cs, cs);
    ctx.strokeStyle = paperView ? '#b4562e' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(ox + hover.ix * cs, oy + (ny - 1 - hover.iy) * cs, cs, cs);
  }
}

function cellFromMouse(canvas, scene, evt) {
  const { nx, ny } = scene.grid;
  const rect = canvas.getBoundingClientRect();
  const W = canvas.width;
  const H = canvas.height;
  const cs = Math.min((W - 70) / nx, (H - 70) / ny);
  const ox = (W - cs * nx) / 2 + 25;
  const oy = (H - cs * ny) / 2 + 25;
  const mx = (evt.clientX - rect.left) * (W / rect.width);
  const my = (evt.clientY - rect.top) * (H / rect.height);
  const ix = Math.floor((mx - ox) / cs);
  const iy = ny - 1 - Math.floor((my - oy) / cs);
  if (ix < 0 || ix >= nx || iy < 0 || iy >= ny) return null;
  return { ix, iy, x: (mx - ox) / cs, y: ny - (my - oy) / cs };
}

// ---------------------------------------------------------------------------
// 自检（W1 必做：A/B 用已知方向验证坐标映射）
// 通用判定：有速度的单元应指向最近出口；不假设出口在哪个方向，
// 便于 W2 直接复用于 C 输出的真实场数据与任意场馆。
// ---------------------------------------------------------------------------

const SELF_CHECK_SPEED_MIN = 0.02; // m/s：低于此值视为静止单元，不参与判定
const SELF_CHECK_PASS_RATIO = 0.8; // 指向出口的单元占比达标线

function directionSelfCheck(scene, playback) {
  const { nx, ny, dx, dy, origin } = scene.grid;
  const exitCenters = [];
  for (const exit of scene.exits) {
    for (const [ix, iy] of exit.cells) {
      exitCenters.push([origin[0] + (ix + 0.5) * dx, origin[1] + (iy + 0.5) * dy]);
    }
  }
  const exitCellKeys = new Set(scene.exits.flatMap((e) => e.cells.map(([ix, iy]) => `${ix},${iy}`)));

  // 把“位置 + 速度”的采样点收集成统一形式，再统一判定
  const samples = [];
  if (playback.kind === 'trajectory') {
    for (const frame of playback.frames) {
      for (const a of frame.agents) samples.push([a.x, a.y, a.vx, a.vy]);
    }
  } else {
    for (const frame of playback.frames) {
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          if (!scene.walkable[iy][ix] || exitCellKeys.has(`${ix},${iy}`)) continue;
          const [vx, vy] = frame.velocity[iy][ix];
          samples.push([origin[0] + (ix + 0.5) * dx, origin[1] + (iy + 0.5) * dy, vx, vy]);
        }
      }
    }
  }

  let aligned = 0;
  let considered = 0;
  for (const [cx, cy, vx, vy] of samples) {
    const speed = Math.hypot(vx, vy);
    if (speed < SELF_CHECK_SPEED_MIN) continue;
    let bestDot = -Infinity;
    for (const [ex, ey] of exitCenters) {
      const tx = ex - cx;
      const ty = ey - cy;
      const len = Math.hypot(tx, ty);
      if (len < EPS) continue;
      bestDot = Math.max(bestDot, (vx * tx + vy * ty) / (speed * len));
    }
    if (bestDot === -Infinity) continue; // 无可用出口方向（如场景没有出口）
    considered++;
    if (bestDot > 0) aligned++; // 速度有指向最近出口的分量
  }

  if (considered === 0) {
    return {
      pass: false,
      message: '方向自检失败：没有可参与判定的速度采样（速度全为零或场景没有出口）',
    };
  }
  const ratio = aligned / considered;
  const pass = ratio >= SELF_CHECK_PASS_RATIO;
  const unit = playback.kind === 'trajectory' ? '速度采样' : '有效单元';
  const detail = `${aligned}/${considered} 个${unit}指向最近出口（${(ratio * 100).toFixed(0)}%）`;
  return {
    pass,
    message: pass
      ? `方向自检：${detail} — 轴映射正确`
      : `方向自检失败：仅 ${detail}，请检查轴映射或出口数据`,
  };
}

// ---------------------------------------------------------------------------
// 分析指标面板（D 的输出：metrics / series / hotspots）
// 原则：B 只显示，不重算；来源与状态逐项标注（NFR-04）
// ---------------------------------------------------------------------------

// 分析面板 UI 状态：时间序列折线图在这里登记，
// 播放时按当前 t 重绘“当前值标记”（D 的 previous_sample 口径）
const analysisUi = { sparklines: [] };

// ---------------------------------------------------------------------------
// 功能① 按对象查结果（B 展示口径）
// 点击 2D 俯视图上的出口 / 楼梯带 / 热点，弹出对应统计卡片。
// 口径声明：B 端数字直接由 C 轨迹 exit_events / 逐帧位置统计，仅用于回放核对；
// 正式统计口径由 D 的 analysis 输出为准，两处数字不应互相替代。
// ---------------------------------------------------------------------------

const OBJECT_SEG_SECONDS = 10; // 出口统计的分段宽度（秒）

// 出口分段通过人数：把该出口的 exit_events 按固定秒数分桶
function exitSegmentStats(playback, exitId, segS = OBJECT_SEG_SECONDS) {
  if (playback.kind !== 'trajectory' || !Array.isArray(playback.exitEvents)) return null;
  const times = playback.frames.map((f) => f.timeS);
  const tMax = Math.max(...times);
  const events = playback.exitEvents.filter((e) => e.exitId === exitId);
  const segments = [];
  // 桶对齐到 segS 的整数倍，最后一桶收尾到数据上界
  for (let t0 = 0; t0 < tMax + EPS; t0 += segS) {
    const t1 = Math.min(t0 + segS, tMax);
    let count = 0;
    for (const e of events) {
      if (e.timeS >= t0 && (e.timeS < t1 || t1 >= tMax)) count++;
    }
    segments.push({ t0, t1, count });
    if (t1 >= tMax) break;
  }
  return { total: events.length, segments };
}

// 跨层人数：由 C 轨迹逐帧位置统计。每人记录出现过的楼层集合与首末楼层，
// 出现过 ≥2 个楼层即视为跨层；方向按首末楼层比较（一致则为往返）。
function crossFloorStats(scene, playback) {
  const floors = scene.building?.floors || [];
  if (playback.kind !== 'trajectory' || floors.length < 2) return null;
  const { dx, dy, origin } = scene.grid;
  const floorOf = (y) => {
    const iy = Math.floor((y - origin[1]) / dy);
    for (let fi = 0; fi < floors.length; fi++) {
      const f = floors[fi];
      if (iy >= f.row && iy < f.row + f.rows) return fi;
    }
    return -1;
  };
  const seen = new Map(); // id -> { first, last, floors:Set }
  for (const frame of playback.frames) {
    for (const a of frame.agents || []) {
      const fi = floorOf(a.y);
      if (fi < 0) continue;
      const rec = seen.get(a.id);
      if (!rec) seen.set(a.id, { first: fi, last: fi, floors: new Set([fi]) });
      else { rec.last = fi; rec.floors.add(fi); }
    }
  }
  let up = 0, down = 0, round = 0, total = 0;
  for (const rec of seen.values()) {
    if (rec.floors.size < 2) continue;
    total += 1;
    if (rec.last > rec.first) up += 1;
    else if (rec.last < rec.first) down += 1;
    else round += 1;
  }
  return { total, up, down, round };
}

// 出口的整个显示格都可点击。楼梯和单格热点按显示范围精确命中。
function pickObjectAt(scene, display, analysis, cell, timeS) {
  const projection = projectGrid(scene.grid, display);
  const key = `${cell.ix},${cell.iy}`;
  for (const exit of scene.exits) {
    if (exit.cells.some(([ix, iy]) => projection.exitKey(ix, iy) === key)) {
      return { kind: 'exit', exitId: exit.exitId, cells: exit.cells };
    }
  }
  const hit = box => box && cell.x >= box.left && cell.x < box.right
    && cell.y > box.bottom && cell.y <= box.top;
  if (hit(projection.stairBox(scene.building?.stair))) return { kind: 'stair' };
  if (analysis?.available) {
    for (const h of analysis.hotspots) {
      if (activeHotspot(h, timeS) && hit(projection.hotspotBox(h))) {
        return { kind: 'hotspot', hotspot: h };
      }
    }
  }
  return null;
}


function renderAnalysisPanel(scene, analysis) {
  const body = document.getElementById('analysis-body');
  const srcBadge = document.getElementById('analysis-source');
  if (!body) return;

  if (!srcBadge) return;
  analysisUi.sparklines = [];
  if (!analysis.available) {
    srcBadge.textContent = '无分析结果';
    srcBadge.className = 'status-badge warn';
    body.innerHTML = '<p class="hint">当前数据集未提供分析结果。指标由 D 输出，B 只负责展示。</p>';
    return;
  }

  const st = statusLabel(analysis.status);
  srcBadge.textContent = sourceLabel(analysis.source);
  srcBadge.className = `status-badge ${st.kind}`;
  body.innerHTML = '';

  // --- 总体指标 ---
  if (analysis.metrics.length > 0) {
    const grid = document.createElement('div');
    grid.className = 'metric-grid';
    for (const m of analysis.metrics) {
      const card = document.createElement('div');
      card.className = 'metric-card';
      const s = statusLabel(m.status);
      card.innerHTML = `
        <div class="metric-value">${formatNum(m.value)}<span class="metric-unit">${escapeHtml(unitLabel(m.unit))}</span></div>
        <div class="metric-label">${escapeHtml(metricLabel(m.id))}</div>
        <div class="metric-meta"><span class="dot-inline ${s.kind}"></span>${s.text} · ${sourceLabel(m.source)}</div>`;
      if (m.definition) card.title = m.definition;
      grid.appendChild(card);
    }
    const values = Object.fromEntries(analysis.metrics.map((metric) => [metric.id, metric.value]));
    const sample = (Number(values.exited_people) || 0) + (Number(values.remaining_at_end) || 0);
    const note = document.createElement('p');
    note.className = 'analysis-note';
    if (values.remaining_at_end === 0 && values.congestion_area_time === 0 && values.exited_people > 0) {
      note.textContent = `全部 ${formatNum(sample)} 人已在 60 s 内离场；结束时无在场人数与拥堵。样本仅 ${formatNum(sample)} 人，细微几何差异可能不会反映在指标上。`;
    } else {
      note.textContent = `样本 ${formatNum(sample)} 人 · 60 s；指标由 STDDN 轨迹聚合，显示阈值以上行为。`;
    }
    body.append(note, grid);
  }

  // --- 时间序列：一张可切换的主图，共享坐标与播放头 ---
  if (analysis.series.length > 0) {
    const switchRow = document.createElement('div');
    switchRow.className = 'series-tabs';
    const wrap = document.createElement('div');
    wrap.className = 'series-wrap';
    const rows = [];
    analysis.series.forEach((s, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'series-tab';
      button.textContent = metricLabel(s.id);
      button.setAttribute('aria-pressed', String(index === 0));
      const row = document.createElement('div');
      row.className = 'series-row';
      row.hidden = index !== 0;
      const title = document.createElement('div');
      title.className = 'series-title';
      title.textContent = `${metricLabel(s.id)}（${unitLabel(s.unit)}）`;
      row.appendChild(title);
      row.appendChild(makeSparkline(s, analysis.threshold?.value));
      rows.push(row);
      button.addEventListener('click', () => {
        rows.forEach((item, i) => { item.hidden = i !== index; });
        switchRow.querySelectorAll('.series-tab').forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)));
      });
      switchRow.appendChild(button);
      wrap.appendChild(row);
    });
    body.append(switchRow, wrap);
  }

  // --- 热点 ---
  if (analysis.hotspots.length > 0) {
    const hs = document.createElement('div');
    hs.className = 'hotspot-summary';
    hs.textContent = `热点 ${analysis.hotspots.length} 处 · 播放到对应时段时在 2D 俯视图上高亮`;
    body.appendChild(hs);
  }

  if (analysis.threshold) {
    const th = document.createElement('p');
    th.className = 'hint';
    const thresholdUnit = analysis.threshold.unit === 'person/m2' ? '人/m²' : analysis.threshold.unit;
    th.textContent = `阈值 ${analysis.threshold.value} ${thresholdUnit}（${analysis.threshold.basis || '来源未注明'}）`;
    body.appendChild(th);
  }
}

function metricLabel(id) {
  const map = {
    remaining_at_end: '结束时在场人数',
    congestion_area_time: '累计拥堵面积时间',
    exited_people: '已离开人数',
    remaining_people: '在场人数',
    congested_area: '拥堵面积',
  };
  if (map[id]) return map[id];
  if (id.startsWith('exit_cumulative:')) return `${id.split(':')[1]} 累计疏散`;
  return id;
}

function unitLabel(unit) {
  return { person: '人', 'm2*s': 'm²·s', 'm2': 'm²' }[unit] || unit;
}

function formatNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2).replace(/\.?0+$/, '');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 迷你折线图：纯 Canvas，不引第三方图表库。
// 只画一次基础内容；时间标记由 updateAnalysisTimeMarker 在播放时叠加。
function makeSparkline(series, threshold) {
  const W = 300;
  const H = 200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.className = 'sparkline';
  const ctx = canvas.getContext('2d');

  const holder = {
    canvas,
    ts: series.timeS.slice(),
    vs: series.values.slice(),
    unit: series.unit,
    threshold: Number.isFinite(threshold) ? threshold : null,
    markerX: null,
  };
  analysisUi.sparklines.push(holder);
  drawSparkline(holder, null);
  return canvas;
}

function drawSparkline(holder, markerTimeS) {
  const { canvas, ts, vs, threshold } = holder;
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d');
  const pad = { left: 42, right: 20, top: 20, bottom: 30 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#fbf7ed';
  ctx.fillRect(0, 0, W, H);
  if (ts.length < 2) return;
  const dataStart = ts[0];
  const t0 = 0;
  const t1 = ts[ts.length - 1];
  const rawMax = Math.max(...vs, threshold || 0, 1e-9);
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const vMax = Math.ceil(rawMax / magnitude) * magnitude;
  const xOf = (t) => pad.left + ((t - t0) / Math.max(t1 - t0, 1e-9)) * plotW;
  const yOf = (v) => pad.top + plotH - (v / vMax) * plotH;

  ctx.strokeStyle = 'rgba(90, 74, 48, 0.13)';
  ctx.lineWidth = 1;
  for (const ratio of [0, 0.5, 1]) {
    const y = pad.top + plotH * ratio;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(W - pad.right, y);
    ctx.stroke();
  }
  for (const t of [t0, (t0 + t1) / 2, t1]) {
    const x = xOf(t);
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + plotH);
    ctx.stroke();
  }
  if (dataStart > t0) {
    ctx.strokeStyle = 'rgba(217, 154, 50, 0.55)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xOf(dataStart), pad.top);
    ctx.lineTo(xOf(dataStart), pad.top + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = '#978c78';
  ctx.font = '11px "Cascadia Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(formatNum(vMax), pad.left - 7, pad.top + 3);
  ctx.fillText(formatNum(vMax / 2), pad.left - 7, pad.top + plotH / 2 + 3);
  ctx.fillText('0', pad.left - 7, pad.top + plotH + 3);
  ctx.textAlign = 'center';
  ctx.fillText(`${t0.toFixed(0)}s`, pad.left, H - 9);
  ctx.fillText(`${((t0 + t1) / 2).toFixed(0)}s`, pad.left + plotW / 2, H - 9);
  ctx.fillText(`${t1.toFixed(0)}s`, W - pad.right, H - 9);

  // 阈值参考线：与密度图例共用同一阈值。
  if (threshold !== null && threshold > 0 && threshold <= vMax) {
    const y = yOf(threshold);
    ctx.strokeStyle = 'rgba(217, 154, 50, 0.8)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(W - pad.right, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#8a5a1f';
    ctx.font = '10px "Cascadia Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`阈值 ${formatNum(threshold)}`, W - pad.right, y + 11);
  }

  const curve = new Path2D();
  for (let i = 0; i < ts.length; i++) {
    const x = xOf(ts[i]);
    const y = yOf(vs[i]);
    if (i === 0) curve.moveTo(x, y);
    else curve.lineTo(x, y);
  }
  ctx.strokeStyle = '#b4562e';
  ctx.lineWidth = 1.8;
  ctx.stroke(curve);
  const area = new Path2D(curve);
  area.lineTo(xOf(ts[ts.length - 1]), pad.top + plotH);
  area.lineTo(xOf(ts[0]), pad.top + plotH);
  area.closePath();
  ctx.fillStyle = 'rgba(180, 86, 46, 0.08)';
  ctx.fill(area);

  // 当前播放时刻标记（D 口径 previous_sample：取最后一个 ≤ t 的采样值）
  if (markerTimeS !== null && markerTimeS !== undefined) {
    const t = Math.min(Math.max(markerTimeS, t0), t1);
    let idx = 0;
    for (let i = 0; i < ts.length; i++) if (ts[i] <= t) idx = i;
    const x = xOf(t);
    const y = yOf(vs[idx]);
    ctx.strokeStyle = 'rgba(180, 86, 46, 0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + plotH);
    ctx.stroke();
    ctx.fillStyle = '#b4562e';
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7b3a22';
    ctx.font = '10px "Cascadia Mono", monospace';
    const alignRight = x > W - pad.right - 76;
    ctx.textAlign = alignRight ? 'right' : 'left';
    ctx.fillText(`t ${t.toFixed(1)}s`, x + (alignRight ? -4 : 4), pad.top + 12);
  }
}

// 播放/拖动时间轴时更新所有序列的当前值标记（analysis 可用时）
function updateAnalysisTimeMarker(timeS) {
  for (const holder of analysisUi.sparklines) drawSparkline(holder, timeS);
}

// ---------------------------------------------------------------------------
// 状态面板
// ---------------------------------------------------------------------------

const statusEl = document.getElementById('status');
const statusToggle = document.getElementById('status-toggle');
if (statusToggle) {
  statusToggle.addEventListener('click', () => {
    const hidden = statusEl.classList.toggle('hidden');
    statusToggle.textContent = hidden ? '详情' : '收起';
    statusToggle.setAttribute('aria-expanded', String(!hidden));
  });
}

function addStatusItem(kind, text) {
  const li = document.createElement('li');
  const dot = document.createElement('span');
  dot.className = `dot ${kind}`;
  dot.textContent = kind === 'ok' ? '✓' : kind === 'fail' ? '✗' : '·';
  const span = document.createElement('span');
  span.textContent = text;
  li.appendChild(dot);
  li.appendChild(span);
  statusEl.appendChild(li);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

main().catch((err) => {
  statusEl.classList.remove('hidden'); // 失败详情自动展开
  statusEl.innerHTML = '';
  const li = document.createElement('li');
  li.className = 'pending';
  li.textContent = `加载失败：${err.message}`;
  statusEl.appendChild(li);
  const hint = document.createElement('li');
  hint.className = 'pending';
  hint.textContent = '提示：请从 E 工作台打开；回放器需要工作台运行产物或实时会话。';
  statusEl.appendChild(hint);
  console.error(err);
});

async function main() {
  const params = new URLSearchParams(location.search);
  const cmpParam = params.get('cmp');
  if (cmpParam && !params.get('live')) {
    // 功能②：cmp=overview 先看方案差异总览，点击方案再进双画面对比
    if (cmpParam === 'overview') {
      await runCompareOverview(params);
    } else {
      await runCompare(params, cmpParam);
    }
    return;
  }
  const liveId = params.get('live');
  const live = liveId ? await requestLiveWorkbench(liveId) : null;
  const fieldRequested = params.get('field') === '1';
  let fieldFallback = false;
  const perfLoadStart = performance.now(); // 功能③：首屏取数计时
  const view = live
    ? {
      scene: live.layout,
      trajectory: {
        source: live.source, scene_id: live.layout.scene_id,
        scene_revision: live.layout.scene_revision, frames: [live.frame],
      },
      analysis: null, field: null, route: null,
    }
    : await loadWorkbenchView(params.get('run'), params.get('view') || 'baseline', {includeField: fieldRequested})
      .catch(async (error) => {
        if (!fieldRequested) throw error;
        fieldFallback = true;
        return loadWorkbenchView(params.get('run'), params.get('view') || 'baseline', {includeField: false});
      });
  PERF.fetchMs = live ? 0 : performance.now() - perfLoadStart;
  const {scene: rawScene, trajectory: rawPlayback, analysis: rawAnalysis, field, route} = view;
  if (live) {
    document.documentElement.classList.add('live-view');
    const livePanel = document.getElementById('live-panel');
    if (livePanel) livePanel.hidden = false;
  }
  document.querySelector('.mock-banner').textContent =
    live ? 'STDDN · 实时仿真'
      : view.field ? 'STDDN · 热力来自 D 聚合场（复核）' : 'STDDN · 热力来自 D 的轨迹聚合';

  // 热力复核入口：按需加载 D 的聚合场，与显示热力对照（B 侧复核，不改指标）。
  const fieldButton = document.getElementById('btn-field-check');
  if (fieldButton) {
    const canCheck = !live && Boolean(view.manifest?.artifacts?.field);
    fieldButton.hidden = !canCheck;
    if (canCheck) {
      fieldButton.textContent = view.field ? '还原轨迹热力' : '加载聚合场复核';
      fieldButton.addEventListener('click', () => {
        const next = new URLSearchParams(location.search);
        next.set('field', view.field ? '0' : '1');
        location.search = next.toString();
      });
    }
  }

  // --- 适配层：原始数据 → 内部表示 ---
  const perfAdaptStart = performance.now(); // 功能③：适配层计时
  const scene = rawScene.building
    ? {...adaptSceneBundle(rawScene), building: rawScene.building}
    : adaptSceneBundle(rawScene);
  const stair = rawScene.stair || rawScene.building?.stair;
  if (stair) scene.stair = stair;
  const playback = adaptTrajectory(rawPlayback);
  const analysis = rawAnalysis ? adaptAnalysis(rawAnalysis) : emptyAnalysis();
  const sceneName = document.getElementById('stage-scene');
  if (sceneName) sceneName.textContent = rawScene.meta?.name || rawScene.name || '双层展厅';
  const stageDuration = document.getElementById('stage-duration');
  if (stageDuration) {
    stageDuration.textContent = live
      ? '实时帧流'
      : `${Number(playback.frames.at(-1)?.timeS || 0).toFixed(2)} s`;
  }
  if (live) {
    const streamNote = document.getElementById('live-stream-note');
    if (streamNote) streamNote.hidden = false;
  }

  // 热力图数据：实时帧按格子聚合；运行产物直接使用 D 的聚合场。
  const fieldForHeat = live || !field ? trajectoryToField(playback, scene) : adaptDerivedField(field);
  PERF.adaptMs = performance.now() - perfAdaptStart; // 功能③：适配层计时（含轨迹→场聚合）
  PERF.frameCount = playback.frames.length;

  const { fatal, warnings, info } = validate(scene, playback, analysis);
  statusEl.innerHTML = '';
  for (const w of warnings) addStatusItem('fail', `警告：${w}`);
  for (const i of info) addStatusItem('info', i);
  if (fatal.length > 0) {
    for (const f of fatal) addStatusItem('fail', f);
    throw new Error('契约校验未通过，请查看状态面板');
  }
  addStatusItem('ok', live ? 'STDDN 实时会话加载完成' : 'STDDN 运行产物加载完成');
  if (fieldFallback) addStatusItem('fail', 'D 聚合场加载失败，已回退为轨迹聚合热力，可查看状态详情。');

  const check = directionSelfCheck(scene, playback);
  addStatusItem(check.pass ? 'ok' : 'fail', check.message);

  // 折叠面板的摘要徽章：不展开也能看到自检结论
  const summary = document.getElementById('status-summary');
  if (summary) {
    if (fatal.length > 0) { summary.textContent = '✗ 未通过'; summary.className = 'status-badge fail'; }
    else if (warnings.length > 0) { summary.textContent = '⚠ 有警告'; summary.className = 'status-badge warn'; }
    else { summary.textContent = '✓ 通过'; summary.className = 'status-badge ok'; }
  }

  // 色标上限：基于 3D 热力面实际使用的聚合尺度计算分位数。
  // 原始细网格与聚合网格的密度量级不同（聚合后更平滑），必须与显示数据同尺度。
  const aggForScale = chooseHeatAggregation(scene.grid);
  const scaleSource = aggForScale === 1
    ? fieldForHeat
    : {
      ...fieldForHeat,
      frames: fieldForHeat.frames.map((f) => {
        const ds = downsample(scene.grid, f.density, f.velocity, aggForScale);
        return { timeS: f.timeS, density: ds.density, velocity: ds.velocity };
      }),
    };
  // 回放与实时共用同一条密度量程：以警示阈值为上限，避免切换时色标跳动。
  const thresholdValue = analysis.threshold?.value ?? DENSITY_WARNING_THRESHOLD;
  const dMax = Math.max(robustDensityMax(scaleSource.frames), thresholdValue);
  const legendDmax = document.getElementById('legend-dmax');
  if (legendDmax) legendDmax.textContent = dMax.toFixed(2);
  const notch = document.getElementById('legend-threshold');
  if (notch) {
    if (dMax > thresholdValue) {
      notch.hidden = false;
      notch.style.left = `${((thresholdValue / dMax) * 100).toFixed(1)}%`;
      notch.title = `警示阈值 ${thresholdValue} ${analysis.threshold?.unit || '人/m²'}`;
    } else {
      notch.hidden = true;
    }
  }

  const hotspotLegend = document.getElementById('legend-hotspot');
  if (hotspotLegend) hotspotLegend.hidden = !(analysis.hotspots?.length > 0);
  renderAnalysisPanel(scene, analysis);
  init3d(scene, playback, fieldForHeat, dMax, analysis);
}

// ---------------------------------------------------------------------------
// 3D 初始化与动画循环
// ---------------------------------------------------------------------------

function init3d(scene, playback, fieldForHeat, dMax, analysis) {
  const container = document.getElementById('viewport-3d');
  const field = fieldForHeat;          // 热力图与 2D 速度箭头用（轨迹已聚合）
  const warningThreshold = analysis.threshold?.value ?? DENSITY_WARNING_THRESHOLD;
  const { nx, ny, dx, dy, origin } = scene.grid;
  const worldW = nx * dx;
  const worldD = ny * dy;
  const centerX = origin[0] + worldW / 2;
  const centerZ = -(origin[1] + worldD / 2);
  const maxDim = Math.max(worldW, worldD);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const sceneRoot = new THREE.Scene();
  sceneRoot.background = null; // 透明背景，交给 CSS 渐变

  // 相机预设：透视 / 俯视，过渡用缓动补间
  const VIEWS = {
    persp: {
      // 低斜角更接近站在中庭里看商场：能看到店面、招牌和人的高度，
      // 不再是从屋顶俯视一片方块。俯视仍可从“俯视”按钮进入。
      pos: [centerX + worldW * 0.18, Math.max(8, maxDim * 0.32 + 1.5), centerZ + worldD * 0.64],
      target: [centerX, 1.0, centerZ - worldD * 0.04],
    },
    top: {
      pos: [centerX, maxDim * 1.05 + 4, centerZ + maxDim * 0.02],
      target: [centerX, 0, centerZ],
    },
  };

  const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 300);
  camera.position.set(...VIEWS.persp.pos);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...VIEWS.persp.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 1.5;
  controls.maxDistance = 80;
  controls.update();

  // 灯光：半球环境光 + 投影主光 + 补光
  sceneRoot.add(new THREE.HemisphereLight(0xffe4ba, 0x100d09, 0.85));
  const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.35);
  keyLight.position.set(centerX + worldW * 0.4, maxDim * 1.2 + 6, centerZ + worldD * 0.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  const shadowExtent = maxDim * 1.4;
  keyLight.shadow.camera.left = -shadowExtent;
  keyLight.shadow.camera.right = shadowExtent;
  keyLight.shadow.camera.top = shadowExtent;
  keyLight.shadow.camera.bottom = -shadowExtent;
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = maxDim * 4 + 30;
  keyLight.shadow.bias = -0.0005;
  sceneRoot.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x8a6a3a, 0.3);
  fillLight.position.set(centerX - worldW * 0.5, maxDim * 0.8 + 4, centerZ - worldD * 0.6);
  sceneRoot.add(fillLight);

  // 出口单元集合：3D 高亮与 2D 俯视图共用
  const exitCells = new Set(scene.exits.flatMap((e) => e.cells.map(([ix, iy]) => `${ix},${iy}`)));

  buildStaticStructure(scene, sceneRoot, exitCells);

  // 2D 俯视图用细网格（保留单格细节），3D 热力面用更粗的聚合（形成连续人群分布）。
  // 两者都只影响显示精度，数据本身不变。
  const stride2d = chooseStride(scene.grid);            // 2D 视图
  const agg3d = chooseHeatAggregation(scene.grid);      // 3D 热力面

  const makeAggregated = (agg) => (agg === 1 ? scene : {
    ...scene,
    grid: {
      nx: Math.ceil(scene.grid.nx / agg),
      ny: Math.ceil(scene.grid.ny / agg),
      dx: scene.grid.dx * agg,
      dy: scene.grid.dy * agg,
      origin: scene.grid.origin,
    },
    walkable: (() => {
      const { nx, ny } = scene.grid;
      const rnx = Math.ceil(nx / agg);
      const rny = Math.ceil(ny / agg);
      const out = Array.from({ length: rny }, () => new Array(rnx).fill(false));
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          if (scene.walkable[iy][ix]) out[Math.floor(iy / agg)][Math.floor(ix / agg)] = true;
        }
      }
      return out;
    })(),
  });

  const scene2d = makeAggregated(stride2d);
  const sceneHeat = makeAggregated(agg3d);

  const heat = new THREE.Mesh(
    buildHeatSurface(sceneHeat),
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      toneMapped: false,
      // 顶点 alpha：零密度完全透出地面铺装，高密度才出现琥珀热斑。
      transparent: true,
      opacity: 1,
      depthWrite: false,
    })
  );
  sceneRoot.add(heat);

  // 大网格：预先把每帧降采样并缓存，播放时只在粗网格上插值（性能关键）
  const cacheFor = (agg) => (agg === 1 ? field : {
    ...field,
    frames: field.frames.map((f) => {
      const ds = downsample(scene.grid, f.density, f.velocity, agg);
      return { timeS: f.timeS, density: ds.density, velocity: ds.velocity };
    }),
  });
  const field2d = cacheFor(stride2d);
  const fieldHeat = cacheFor(agg3d);

  const particles = playback.kind === 'trajectory'
    ? null                                    // 轨迹模式：不用示意粒子
    : createParticles(scene);
  if (particles) sceneRoot.add(particles.points);

  // 轨迹模式：真实个体点（C 输出的逐人位置，不是示意粒子）
  // 点大小按场馆尺寸缩放（约 1.5% 场馆长边），保证 4m 小馆到 60m 体育馆都看得清
  // 轨迹模式：真实个体以 3D 人形（胶囊）沿地面滑动展示（参考演示视频）
  const trajectoryFigures = playback.kind === 'trajectory'
    ? createTrajectoryFigures(playback)
    : null;
  if (trajectoryFigures) {
    for (const mesh of [trajectoryFigures.torsoMesh, trajectoryFigures.headMesh,
      trajectoryFigures.leftLegMesh, trajectoryFigures.rightLegMesh,
      trajectoryFigures.leftArmMesh, trajectoryFigures.rightArmMesh]) {
      sceneRoot.add(mesh);
    }
    const paths = new Map();
    for (const frame of playback.frames) {
      for (const agent of frame.agents || []) {
        if (!paths.has(agent.id)) paths.set(agent.id, []);
        paths.get(agent.id).push(new THREE.Vector3(agent.x, 0.06, -agent.y));
      }
    }
    for (const points of paths.values()) {
      if (points.length < 3) continue;
      const trail = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color: 0xd99a32, transparent: true, opacity: 0.2, depthWrite: false }),
      );
      sceneRoot.add(trail);
    }
  }

  // --- 视角切换 ---
  let camTween = null; // { fromPos, toPos, fromTarget, toTarget, start, dur }
  function setView(name) {
    const view = VIEWS[name];
    camTween = {
      fromPos: camera.position.clone(),
      toPos: new THREE.Vector3(...view.pos),
      fromTarget: controls.target.clone(),
      toTarget: new THREE.Vector3(...view.target),
      start: performance.now(),
      dur: 450,
    };
  }
  const btnPersp = document.getElementById('btn-view-persp');
  const btnTop = document.getElementById('btn-view-top');
  const btnReset = document.getElementById('btn-view-reset');
  function markActive(name) {
    btnPersp.classList.toggle('active', name === 'persp');
    btnTop.classList.toggle('active', name === 'top');
  }
  btnPersp.addEventListener('click', () => {
    setView('persp');
    markActive('persp');
  });
  btnTop.addEventListener('click', () => {
    setView('top');
    markActive('top');
  });
  btnReset.addEventListener('click', () => {
    setView('persp');
    markActive('persp');
  });

  // --- 时间轴状态 ---
  const times = field.frames.map((f) => f.timeS);
  const tMax = Math.max(...times);
  const tMin = Math.min(...times);
  const span = Math.max(tMax - tMin, EPS);

  // 底部播放横栏的时间边界
  const timeMinEl = document.getElementById('time-min');
  const timeMaxEl = document.getElementById('time-max');
  if (timeMinEl) timeMinEl.textContent = `${tMin.toFixed(1)} s`;
  if (timeMaxEl) timeMaxEl.textContent = `${tMax.toFixed(1)} s`;

  let playing = true;
  let speed = 1;
  let tau = tMin; // 当前时间（秒）
  let lastClock = performance.now();

  const btnPlay = document.getElementById('btn-play');
  const slider = document.getElementById('timeline');
  const speedSel = document.getElementById('speed');
  const timeLabel = document.getElementById('time-label');
  const canvas2d = document.getElementById('view-2d');
  const cellInfo = document.getElementById('cell-info');
  let hover = null;

  btnPlay.addEventListener('click', () => {
    playing = !playing;
    btnPlay.textContent = playing ? '暂停' : '播放';
  });
  slider.addEventListener('input', () => {
    tau = tMin + (Number(slider.value) / 1000) * span;
    playing = false;
    btnPlay.textContent = '播放';
    lastClock = performance.now();
    PERF.dragPendingAt = performance.now(); // 功能③：拖动响应起点
  });
  speedSel.addEventListener('change', () => {
    speed = Number(speedSel.value);
  });
  canvas2d.addEventListener('mousemove', (evt) => {
    hover = cellFromMouse(canvas2d, scene2d, evt);
  });
  canvas2d.addEventListener('mouseleave', () => {
    hover = null;
  });

  // --- 功能①：按对象查结果（点击出口 / 楼梯带 / 热点显示统计卡片） ---
  const objectInfoEl = document.getElementById('object-info');
  // 选中状态存模块级 selectedObject（draw2d 高亮用），见 draw2d 上方说明

  canvas2d.addEventListener('click', (evt) => {
    const cell = cellFromMouse(canvas2d, scene2d, evt);
    if (!cell) {
      selectedObject = null;
      renderObjectInfo();
      return;
    }
    selectedObject = pickObjectAt(scene, scene2d.grid, analysis, cell, tau);
    renderObjectInfo();
  });

  // 统计卡片：标题 + 数据条 + 口径标注；热点额外提供“跳到起始时刻”
  function renderObjectInfo() {
    if (!objectInfoEl) return;
    const selected = selectedObject;
    if (!selected) {
      objectInfoEl.classList.add('hidden');
      objectInfoEl.replaceChildren();
      return;
    }
    objectInfoEl.classList.remove('hidden');
    objectInfoEl.replaceChildren();

    const title = document.createElement('h3');
    title.className = 'object-info-title';
    const dot = document.createElement('span');
    dot.className = 'object-info-dot';
    title.appendChild(dot);
    const chips = document.createElement('div');
    chips.className = 'object-info-chips';
    const badge = document.createElement('span');
    badge.className = 'object-info-badge';
    const addChip = (label, value) => {
      const chip = document.createElement('span');
      chip.className = 'object-chip';
      chip.innerHTML = `${escapeHtml(label)} <strong>${escapeHtml(value)}</strong>`;
      chips.appendChild(chip);
    };

    if (selected.kind === 'exit') {
      title.appendChild(document.createTextNode(`出口 ${selected.exitId} · 分段通过人数`));
      const stats = exitSegmentStats(playback, selected.exitId);
      if (!stats) {
        chips.innerHTML = '<span class="object-chip">当前数据为格子场，不含逐人离场事件，无法统计</span>';
      } else {
        for (const seg of stats.segments) {
          addChip(`${seg.t0}–${seg.t1} s`, `${seg.count} 人`);
        }
        addChip('合计', `${stats.total} 人`);
      }
      badge.textContent = '口径：B 由 C 轨迹 exit_events 统计，正式口径以 D 输出为准';
    } else if (selected.kind === 'stair') {
      title.appendChild(document.createTextNode('楼梯 · 跨层人数'));
      const stats = crossFloorStats(scene, playback);
      if (!stats) {
        chips.innerHTML = '<span class="object-chip">当前数据无逐人轨迹或非双层场景，无法统计</span>';
      } else {
        addChip('跨层人数', `${stats.total} 人`);
        addChip('上行（L1→L2）', `${stats.up} 人`);
        addChip('下行（L2→L1）', `${stats.down} 人`);
        if (stats.round > 0) addChip('往返', `${stats.round} 人`);
      }
      badge.textContent = '口径：B 由 C 轨迹逐帧楼层位置统计，正式口径以 D 输出为准';
    } else {
      const h = selected.hotspot;
      title.appendChild(document.createTextNode(`热点 @ (${h.ix}, ${h.iy}) · 拥堵时段`));
      addChip('起始时刻', `${formatNum(h.startS)} s`);
      addChip('结束', `${formatNum(h.endS)} s`);
      addChip('持续', `${formatNum(h.durationS)} s`);
      addChip('峰值密度', `${formatNum(h.peakDensity)} ${h.unit === 'person/m2' ? '人/m²' : h.unit || ''}`);
      badge.textContent = `口径：D analysis 热点片段（${sourceLabel(analysis.source)}）`;
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'object-jump';
      jump.textContent = `跳到起始时刻 ${formatNum(h.startS)} s`;
      jump.addEventListener('click', () => {
        tau = h.startS;
        playing = false;
        btnPlay.textContent = '播放';
        slider.value = String(Math.round(((tau - tMin) / span) * 1000));
        lastClock = performance.now();
      });
      objectInfoEl.append(title, chips, badge, jump);
      return;
    }
    objectInfoEl.append(title, chips, badge);
  }


  // --- 3D / 2D 视图切换 ---
  let activeView = '3d';
  const view3dEl = document.getElementById('viewport-3d');
  const view2dEl = document.getElementById('view-2d-pane');
  const tab3d = document.getElementById('tab-3d');
  const tab2d = document.getElementById('tab-2d');
  const viewToolbar = document.querySelector('.view-toolbar');

  function setView2dEnabled(on) {
    activeView = on ? '2d' : '3d';
    view3dEl.classList.toggle('hidden', on);
    view2dEl.classList.toggle('hidden', !on);
    tab3d.classList.toggle('active', !on);
    tab2d.classList.toggle('active', on);
    tab3d.setAttribute('aria-selected', String(!on));
    tab2d.setAttribute('aria-selected', String(on));
    if (viewToolbar) viewToolbar.classList.toggle('hidden', on);
    // 2D 俯视时隐藏 3D 楼层标尺（N/比例/L1·L2），避免与底部单元数据条互相遮挡。
    const mapMeta = document.querySelector('.map-meta');
    if (mapMeta) mapMeta.style.display = on ? 'none' : '';
    if (!on) {
      // 回到 3D 时按新尺寸重设渲染器（3D 容器在隐藏期间尺寸为 0）
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    }
  }
  if (tab3d) tab3d.addEventListener('click', () => setView2dEnabled(false));
  if (tab2d) tab2d.addEventListener('click', () => setView2dEnabled(true));

  window.addEventListener('resize', () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w > 0 && h > 0) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    }
  });

  function tick(now) {
    const dt = Math.min((now - lastClock) / 1000, 0.1);
    lastClock = now;
    const perfFrameStart = performance.now(); // 功能③：每帧绘制成本计时起点

    if (playing) {
      tau += dt * speed;
      if (tau > tMax) tau = tMin; // 循环播放
      slider.value = String(Math.round(((tau - tMin) / span) * 1000));
    }

    // 采样用最近帧（零分配）；density/velocity 直接引用预计算数组
    const sampleHeat = sampleNearest(fieldHeat.frames, tau);
    const sample2d = stride2d === agg3d ? sampleHeat : sampleNearest(field2d.frames, tau);

    // 只更新当前可见视图，避免隐藏视图做无用功
    if (activeView === '3d') {
      updateHeatSurface(heat, sceneHeat, sampleHeat.density, dMax);
      if (trajectoryFigures) {
        updateTrajectoryFigures(trajectoryFigures, tau);
      } else if (playing) {
        updateParticles(particles, scene, sample2d.density, sample2d.velocity, dMax, dt * speed);
      }
    } else {
      // 2D 视图：轨迹模式下叠加个体位置（与 3D 的点同源）
      const frame2d = playback.kind === 'trajectory'
        ? sampleNearest(playback.frames, tau)
        : null;
      draw2d(canvas2d, scene2d,
        sample2d.density, sample2d.velocity, dMax, hover, exitCells, analysis, tau,
        frame2d ? frame2d.agents : null, scene.grid);
    }

    if (activeView === '3d') {
      // 相机补间（透视 / 俯视切换）
      if (camTween) {
        const k = Math.min(1, (now - camTween.start) / camTween.dur);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        camera.position.lerpVectors(camTween.fromPos, camTween.toPos, e);
        controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, e);
        if (k >= 1) camTween = null;
      }
      controls.update();
    }

    timeLabel.textContent = `t = ${tau.toFixed(2)} s`;
    const legendCurrent = document.getElementById('legend-current');
    if (legendCurrent) {
      let currentMax = 0;
      for (const row of sampleHeat.density) {
        for (const value of row) if (value > currentMax) currentMax = value;
      }
      legendCurrent.textContent = currentMax < warningThreshold
        ? `当前最高 ${formatNum(currentMax)} 人/m² · 低于 ${formatNum(warningThreshold)} 阈值`
        : `当前最高 ${formatNum(currentMax)} 人/m² · 达到 ${formatNum(warningThreshold)} 阈值`;
    }
    if (analysis && analysis.available) updateAnalysisTimeMarker(tau);
    if (hover && activeView === '2d') {
      // 悬停读数对应 2D 视图实际显示的数据（细网格），不是 3D 的聚合结果
      const [vx, vy] = sample2d.velocity[hover.iy][hover.ix];
      cellInfo.textContent = `单元 (ix=${hover.ix}, iy=${hover.iy})：density=${sample2d.density[hover.iy][hover.ix].toFixed(2)} 人/m²，v=[${vx.toFixed(2)}, ${vy.toFixed(2)}] m/s${scene2d.walkable[hover.iy][hover.ix] ? '' : '（不可通行）'}`;
    } else if (activeView === '2d') {
      cellInfo.textContent = '将鼠标移到俯视图上查看单元数据。';
    }

    renderer.render(sceneRoot, camera);
    // 功能③：记录每帧绘制成本 / 首帧完成时刻 / 拖动响应延迟
    if (PERF.firstFrameMs == null) PERF.firstFrameMs = performance.now() - PERF.t0;
    perfRecordFrame(performance.now() - perfFrameStart);
    if (PERF.dragPendingAt != null) {
      PERF.drag.push(performance.now() - PERF.dragPendingAt);
      if (PERF.drag.length > 60) PERF.drag.shift();
      PERF.dragPendingAt = null;
    }
    if (!tick.perfPanelLast || now - tick.perfPanelLast > 1000) {
      tick.perfPanelLast = now;
      renderPerfPanel();
    }
    // 页面在后台/被遮挡时 rAF 会暂停；用 setTimeout 兜底，保证播放不中断
    // （切回前台后 rAF 恢复，setTimeout 分支自动退出）
    if (document.visibilityState === 'hidden' || window.__forceTimers) {
      setTimeout(() => tick(performance.now()), 33);
    } else {
      requestAnimationFrame(tick);
    }
  }

  // 调试钩子：在某些嵌入环境里 rAF 完全不被调度，
  // 用 ?driver=timer 可强制走 setTimeout 驱动，便于验证与录屏。
  if (new URLSearchParams(location.search).get('driver') === 'timer') {
    window.__forceTimers = true;
  }
  if (window.__forceTimers) {
    setTimeout(() => tick(performance.now()), 33);
  } else {
    requestAnimationFrame(tick);
  }
}

// ---------------------------------------------------------------------------
// 双方案对比（?run=…&cmp=视图A,视图B）
// 同步回放 · 统一色标 · 指标与累计离场曲线对照；只消费运行产物，不重定义指标。
// ---------------------------------------------------------------------------

const CMP_METRIC_LABELS = {
  exited_people: '累计离场',
  remaining_at_end: '期末残留',
  congestion_area_time: '累计拥堵',
  evacuation_time: '疏散完成时间',
};

// 对比页配色跟随页面主题（纸张/墨色）计算，不写死深浅色。
function cmpPalette(host) {
  const css = getComputedStyle(host || document.body);
  const pick = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: pick('--bg-raised', '#fbf7ed'),
    axis: pick('--border', '#d6c8b2'),
    text: pick('--text-dim', '#716b5c'),
    colors: [pick('--accent', '#b4562e'), pick('--green', '#1d6b58')],
  };
}

// 异常与参数错误的友好卡片：说明原因，并列出该运行中实际可对比的视图。
async function cmpRenderError(pane, banner, runId, headline, detail) {
  if (banner) banner.textContent = '两方案对比 · 无法对比';
  if (!pane) return;
  pane.replaceChildren();
  const card = document.createElement('div');
  card.className = 'cmp-error-card';
  const h2 = document.createElement('h2');
  h2.textContent = headline;
  const p = document.createElement('p');
  p.textContent = detail;
  card.append(h2, p);
  if (runId) {
    let record = null;
    try {
      const resp = await fetch(`/api/workbench/runs/${encodeURIComponent(runId)}`);
      if (resp.ok) record = (await resp.json()).run;
    } catch { /* 记录读取失败不阻塞卡片展示 */ }
    const views = record && (Array.isArray(record.views) ? record.views : Object.keys(record.views || {}));
    const candidates = record?.comparison?.candidates || [];
    if (views && views.length) {
      const tip = document.createElement('p');
      tip.textContent = '本次运行中已有产物的视图：';
      const list = document.createElement('ul');
      for (const view of views) {
        const item = document.createElement('li');
        const candidate = candidates.find((c) => c.candidate_id === view);
        const statusText = candidate && candidate.status !== 'pending' ? `（${candidate.status}）` : '';
        item.textContent = `${view}${statusText}`;
        list.append(item);
      }
      card.append(tip, list);
      if (views.length >= 2) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `改用 ${views[0]} vs ${views[1]} 对比`;
        button.addEventListener('click', () => {
          const next = new URLSearchParams(location.search);
          next.set('cmp', `${views[0]},${views[1]}`);
          location.search = next.toString();
        });
        card.append(button);
      }
    } else {
      const tip = document.createElement('p');
      tip.className = 'cmp-dim';
      tip.textContent = '未读到本次运行的产物清单；请确认运行编号是否正确、运行是否已完成。';
      card.append(tip);
    }
  }
  const hint = document.createElement('p');
  hint.className = 'cmp-dim';
  hint.textContent = '地址格式：/viewer/index.html?run=<运行编号>&cmp=<视图A>,<视图B>；两个视图必须都已求解。';
  card.append(hint);
  pane.append(card);
}

function cmpMetric(metrics, id) {
  return (metrics || []).find((m) => m.id === id) || null;
}

function cmpFormatValue(metric) {
  if (!metric || !Number.isFinite(metric.value)) return '—';
  return `${metric.value}${metric.unit ? ` ${metric.unit}` : ''}`;
}

function cmpExitedSeries(playback) {
  const initial = playback.frames[0]?.agents.length ?? 0;
  return playback.frames.map((f) => ({ timeS: f.timeS, exited: initial - f.agents.length }));
}

function cmpExitCells(scene) {
  return new Set(scene.exits.flatMap((e) => e.cells.map(([x, y]) => `${x},${y}`)));
}

function cmpRenderMetrics(target, side, other, color) {
  if (!target) return;
  target.replaceChildren(...['exited_people', 'remaining_at_end', 'congestion_area_time'].map((id) => {
    const wrap = document.createElement('div');
    wrap.style.borderLeft = `3px solid ${color}`;
    wrap.style.paddingLeft = '8px';
    const dt = document.createElement('dt');
    dt.textContent = CMP_METRIC_LABELS[id] || id;
    const dd = document.createElement('dd');
    const mine = cmpMetric(side.analysis.metrics, id);
    const theirs = other ? cmpMetric(other.analysis.metrics, id) : null;
    dd.textContent = cmpFormatValue(mine);
    if (mine && theirs && Number.isFinite(mine.value) && Number.isFinite(theirs.value)) {
      const delta = mine.value - theirs.value;
      const small = document.createElement('small');
      small.textContent = ` Δ ${delta >= 0 ? '+' : ''}${Number(delta.toFixed(4))}`;
      dd.append(small);
    }
    wrap.append(dt, dd);
    return wrap;
  }));
  const timing = document.createElement('div');
  timing.className = 'cmp-completion';
  timing.style.borderLeft = `3px solid ${color}`;
  timing.style.paddingLeft = '8px';
  const label = document.createElement('dt');
  label.textContent = '全部离场时间（未参与排名）';
  const value = document.createElement('dd');
  value.textContent = side.timing.label;
  if (side.timing.status === 'complete' && other?.timing.status === 'complete') {
    const delta = side.timing.completion_s - other.timing.completion_s;
    const diff = document.createElement('small');
    diff.textContent = ` Δ ${delta > 0 ? '+' : ''}${delta.toFixed(2)} s`;
    value.append(diff);
  }
  timing.append(label, value);
  target.append(timing);
}

function cmpDrawChart(canvas, sides, tau, tMin, tMax, palette) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const maxExited = Math.max(1, ...sides.map((s) => s.exitedSeries.at(-1)?.exited ?? 0));
  const x = (t) => padL + ((t - tMin) / Math.max(tMax - tMin, EPS)) * (W - padL - padR);
  const y = (v) => padT + (1 - v / maxExited) * (H - padT - padB);
  ctx.strokeStyle = palette.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, H - padB);
  ctx.lineTo(W - padR, H - padB);
  ctx.stroke();
  ctx.fillStyle = palette.text;
  ctx.font = '10px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(String(maxExited), padL - 6, padT + 10);
  ctx.fillText('0', padL - 6, H - padB);
  ctx.textAlign = 'center';
  ctx.fillText(`${tMax.toFixed(1)} s`, W - padR, H - 8);
  ctx.fillText(`${tMin.toFixed(1)} s`, padL + 14, H - 8);
  sides.forEach((side, index) => {
    ctx.strokeStyle = palette.colors[index];
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (const point of side.exitedSeries) {
      if (point.timeS < tMin - EPS) continue;
      const px = x(Math.max(point.timeS, tMin));
      const py = y(Math.min(point.exited, maxExited));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    const frame = side.exitedSeries.findLast((p) => p.timeS <= tau) || side.exitedSeries[0];
    if (frame) {
      ctx.fillStyle = palette.colors[index];
      ctx.beginPath();
      ctx.arc(x(Math.max(frame.timeS, tMin)), y(frame.exited), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  ctx.strokeStyle = palette.text;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(x(tau), padT);
  ctx.lineTo(x(tau), H - padB);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

function cmpRenderDelta(target, sides, rangeNote, palette) {
  if (!target) return;
  target.replaceChildren();
  const legend = document.createElement('div');
  sides.forEach((side, index) => {
    const item = document.createElement('span');
    item.className = 'cmp-legend';
    const line = document.createElement('i');
    line.style.background = palette.colors[index];
    item.append(line, document.createTextNode(`${side.id} · ${side.name}`));
    legend.append(item);
  });
  target.append(legend);
  sides.forEach((side) => {
    const check = directionSelfCheck(side.scene, side.playback);
    const line = document.createElement('div');
    line.textContent = `${check.pass ? '✓' : '✗'} ${side.id} 自检：${check.message}`;
    if (!check.pass) line.style.color = 'var(--danger, #a83a2d)';
    target.append(line);
  });
  const solved = sides.every((s) => s.analysis.available);
  const note = document.createElement('div');
  note.className = 'cmp-dim';
  note.textContent = solved
    ? (rangeNote || '两侧为同条件运行的产物；指标差异只来自几何变化，两图使用统一色标。')
    : '存在未求解或无分析的方案：画面仍可播放，但指标栏缺失，不能当作有效的对比结论。';
  target.append(note);
  const timing = document.createElement('p');
  timing.className = 'cmp-timing-note';
  const metrics = side => Object.fromEntries(side.analysis.metrics.map(metric => [metric.id, metric]));
  const comparison = timingComparison(sides[0].timing, sides[1].timing, metrics(sides[0]), metrics(sides[1]));
  timing.textContent = comparison.note;
  target.append(timing);
}

// ---------------------------------------------------------------------------
// 几何变化标注（REQ-04）：两侧“运行快照场景 + 各自候选 changes”得到有效几何后 diff。
// changes 口径按 D 的 building 契约：{floor_index, exit_id|passage_id|facility_id, ...}
// 或 {stair_width_m}；不依赖 D 的指标结论，只看几何本身。
// ---------------------------------------------------------------------------

function cmpAngleDelta(a, b) {
  return Math.abs((Number(b) - Number(a) + 180) % 360 - 180);
}

// 把一个视图的候选 changes 应用到保存的场景副本，得到该视图的实际计算几何。
function cmpApplyChanges(saved, changes) {
  const scene = JSON.parse(JSON.stringify(saved));
  for (const change of changes || []) {
    if (!change || typeof change !== 'object') continue;
    if (Number.isFinite(change.stair_width_m) && scene.stair) {
      scene.stair.width_m = change.stair_width_m;
      continue;
    }
    const floor = (scene.floors || [])[change.floor_index ?? 0];
    if (!floor) continue;
    if (change.exit_id) {
      const exit = (floor.exits || []).find((e) => e.id === change.exit_id);
      if (exit && Number.isFinite(change.width)) exit.width = change.width;
    } else if (change.passage_id) {
      const passage = (floor.geometry?.passages || []).find((p) => p.id === change.passage_id);
      if (passage && Number.isFinite(change.width)) passage.width = change.width;
    } else if (change.facility_id) {
      const facility = (floor.geometry?.facilities || []).find((f) => f.id === change.facility_id);
      if (facility) {
        if (Array.isArray(change.center) && change.center.length === 2) facility.center = [change.center[0], change.center[1]];
        if (Number.isFinite(change.rotation_deg)) facility.rotation_deg = change.rotation_deg;
        if (Number.isFinite(change.length)) facility.length = change.length;
        if (Number.isFinite(change.width)) facility.width = change.width;
      }
    }
  }
  return scene;
}

// 出口在楼层局部坐标中的墙中点位置（标注定位用）
function cmpExitPoint(exit, size) {
  const [L, H] = Array.isArray(size) && size.length === 2 ? size : [0, 0];
  const mid = exit.offset + exit.width / 2;
  if (exit.side === 'S') return [mid, 0];
  if (exit.side === 'N') return [mid, H];
  if (exit.side === 'W') return [0, mid];
  return [L, mid];
}

// 两侧有效几何 diff。position 为楼层局部坐标；画布标注时再叠加楼层行偏移。
function cmpGeometryDiff(sceneA, sceneB) {
  const items = [];
  const fmt = (v) => Number(v.toFixed(2));
  const floorCount = Math.max(sceneA.floors?.length ?? 0, sceneB.floors?.length ?? 0);
  for (let fi = 0; fi < floorCount; fi++) {
    const a = sceneA.floors?.[fi];
    const b = sceneB.floors?.[fi];
    if (!a || !b) continue;
    const floorLabel = `L${fi + 1}`;
    const size = a.geometry?.size;

    const exitsB = new Map((b.exits || []).map((e) => [e.id, e]));
    for (const exit of a.exits || []) {
      const other = exitsB.get(exit.id);
      const base = {kind: 'exit', floor: fi, floorLabel, id: exit.id, name: exit.name || exit.id, unit: 'm',
        position: cmpExitPoint(exit, size), exitRef: {side: exit.side, offset: exit.offset, width: exit.width}};
      if (!other) {
        items.push({...base, values: [exit.width, null], note: '仅 A 侧存在'});
      } else if (Math.abs(exit.width - other.width) > 1e-9) {
        items.push({...base, values: [exit.width, other.width]});
      }
    }

    const facilitiesB = new Map((b.geometry?.facilities || []).map((f) => [f.id, f]));
    for (const facility of a.geometry?.facilities || []) {
      const other = facilitiesB.get(facility.id);
      if (!other) continue;
      const move = Math.hypot(facility.center[0] - other.center[0], facility.center[1] - other.center[1]);
      const rotation = cmpAngleDelta(facility.rotation_deg || 0, other.rotation_deg || 0);
      const resize = Math.abs(facility.length - other.length) + Math.abs(facility.width - other.width);
      if (move > 1e-9 || rotation > 1e-9 || resize > 1e-9) {
        const parts = [];
        if (move > 1e-9) parts.push(`位移 ${fmt(move)} m`);
        if (rotation > 1e-9) parts.push(`旋转 ${fmt(rotation)}°`);
        if (resize > 1e-9) parts.push(`尺寸 ${facility.length}×${facility.width} → ${other.length}×${other.width} m`);
        items.push({kind: 'facility', floor: fi, floorLabel, id: facility.id, name: facility.name || facility.id,
          text: parts.join(' · '), position: [...facility.center]});
      }
    }

    const passagesB = new Map((b.geometry?.passages || []).map((p) => [p.id, p]));
    for (const passage of a.geometry?.passages || []) {
      const other = passagesB.get(passage.id);
      if (other && Math.abs(passage.width - other.width) > 1e-9) {
        items.push({kind: 'passage', floor: fi, floorLabel, id: passage.id, name: passage.name || passage.id,
          values: [passage.width, other.width], unit: 'm', position: [...passage.center]});
      }
    }
  }

  const stairA = Number(sceneA.stair?.width_m);
  const stairB = Number(sceneB.stair?.width_m);
  if (Number.isFinite(stairA) && Number.isFinite(stairB) && Math.abs(stairA - stairB) > 1e-9) {
    items.push({kind: 'stair', floorLabel: '楼梯', id: '楼梯', name: '楼梯宽度', values: [stairA, stairB], unit: 'm'});
  }
  return items;
}

// 在 2D 对比画布上叠加变化标记：琥珀色虚线圆 + 该侧数值标签。
// 与 draw2d 相同的网格→像素映射（ix = (x-origin)/dx，canvas 行号 ny-1-iy）。
function cmpDrawAnnotations(canvas, scene, items, sideIndex) {
  if (!items.length || !scene?.grid) return;
  const ctx = canvas.getContext('2d');
  const { nx, ny, dx, dy, origin } = scene.grid;
  const W = canvas.width;
  const H = canvas.height;
  const cs = Math.min((W - 70) / nx, (H - 70) / ny);
  const ox = (W - cs * nx) / 2 + 25;
  const oy = (H - cs * ny) / 2 + 25;
  const toPx = (x, y) => [ox + ((x - origin[0]) / dx) * cs, oy + (ny - (y - origin[1]) / dy) * cs];
  const floors = scene.building?.floors || [];
  const rowOffset = (fi) => (floors[fi]?.row ?? 0) * dy;
  const value = (item) => (Array.isArray(item.values) ? item.values[sideIndex] : null);

  ctx.save();
  ctx.font = '600 11px "Microsoft YaHei", sans-serif';
  for (const item of items) {
    let px, py, label;
    if (item.kind === 'stair') {
      // 楼梯区域直接用各侧 bundle 的 building.stair（已反映该侧有效宽度）
      const stair = scene.building?.stair;
      if (!stair) continue;
      const [x0, y0] = toPx(stair.left_m, stair.row * dy);
      const [x1, y1] = toPx(stair.right_m, (stair.row + stair.rows) * dy);
      ctx.strokeStyle = '#d99a32';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(Math.min(x0, x1) - 4, Math.min(y0, y1) - 4, Math.abs(x1 - x0) + 8, Math.abs(y1 - y0) + 8);
      ctx.setLineDash([]);
      label = `${item.id} ${value(item)}${item.unit}`;
      px = (x0 + x1) / 2;
      py = Math.min(y0, y1) - 10;
    } else {
      if (!item.position) continue;
      [px, py] = toPx(item.position[0], item.position[1] + rowOffset(item.floor ?? 0));
      ctx.strokeStyle = '#d99a32';
      ctx.fillStyle = 'rgba(217, 154, 50, 0.14)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      label = Array.isArray(item.values)
        ? `${item.id} ${value(item) ?? '—'}${item.unit}`
        : `${item.id} ${item.text || item.note || ''}`;
    }
    // 同步楼层裁剪视图下，其他楼层的标注会算出画布外坐标，直接跳过
    if (py < -24 || py > H + 24 || px < -24 || px > W + 24) continue;
    // 标签底牌
    const tw = ctx.measureText(label).width;
    const bx = Math.min(Math.max(px - tw / 2 - 6, 4), W - tw - 16);
    const by = Math.max(py - 22, 4);
    ctx.fillStyle = 'rgba(20, 16, 8, 0.82)';
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + 12, 18, 4);
    ctx.fill();
    ctx.strokeStyle = '#d99a32';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f5d9a0';
    ctx.fillText(label, bx + 6, by + 13);
  }
  ctx.restore();
}

// delta 区的几何变化清单
function cmpRenderGeometry(target, items, note) {
  if (!target) return;
  const section = document.createElement('div');
  section.className = 'cmp-geom';
  const title = document.createElement('div');
  title.className = 'cmp-geom-title';
  title.textContent = items.length
    ? `几何变化 · ${items.length} 处（画布上以琥珀虚线圈标注）`
    : note ? '几何变化 · 无法核对' : '几何变化 · 未检测到可标注的参数变化';
  section.append(title);
  if (!items.length && note) {
    const dim = document.createElement('div');
    dim.className = 'cmp-dim';
    dim.textContent = note;
    section.append(dim);
  }
  const kindLabel = {exit: '出口', passage: '通道', facility: '设施', stair: '楼梯'};
  const fmt = (v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : '—');
  for (const item of items) {
    const line = document.createElement('div');
    line.className = 'cmp-geom-item';
    const change = Array.isArray(item.values)
      ? `${fmt(item.values[0])} → ${fmt(item.values[1])} ${item.unit}`
      : (item.text || item.note || '');
    const kind = kindLabel[item.kind] || item.kind;
    const name = item.name.startsWith(kind) ? item.name : `${kind} ${item.name}`;
    line.textContent = `${item.floorLabel} · ${name} · ${change}`;
    section.append(line);
  }
  target.append(section);
}

// ---------------------------------------------------------------------------
// 功能② 多方案比较增强
// 1) 方案差异总览（?run=<id>&cmp=overview）：先列出本次运行所有可比候选的
//    关键指标与相对基准差异，点击进入双画面对比；指标读运行记录里的
//    comparison 报告（D 汇总），B 只做展示。
// 2) 双画面对比：两侧同步楼层 / 时间 / 色标（时间与色标原有逻辑已统一，
//    楼层由工具条选择，两侧同时裁剪到同一层）。
// 3) 切换候选保持同一位置：切换候选或返回总览时把当前时间与楼层写进 URL，
//    页面载入后恢复到同一时间点与楼层。
// ---------------------------------------------------------------------------

const CANDIDATE_STATUS_LABELS = {
  improved: '优于基准',
  worsened: '劣于基准',
  unchanged: '与基准相同',
  pending: '未评价',
  failed: '求解失败',
  skipped: '已跳过',
};

// 总览/切换候选共用的地址拼装：保留时间 t 与楼层 floor，实现“同一位置”
function cmpHref(runId, cmp, extra = {}) {
  const q = new URLSearchParams({ run: runId, cmp });
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && value !== '') q.set(key, String(value));
  }
  return `${location.pathname}?${q.toString()}`;
}

// 按楼层裁剪显示数据：只影响 B 的显示范围，不改动任何数据本体。
// 行带取 building.floors[fi] 的 [row, row+rows)，y 原点平移到该层底部，
// 出口、热点与楼层始终保留源行号，绘制时才换算坐标。
function cropFloorView(scene, analysis, field, fi) {
  const floors = scene.building?.floors || [];
  const floor = floors[fi];
  if (!floor) return null;
  const { nx, dx, dy, origin } = scene.grid;
  const row = floor.row;
  const rows = floor.rows;
  const grid = { nx, ny: rows, dx, dy, origin: [origin[0], origin[1] + row * dy] };
  const stair0 = scene.building?.stair;
  const stair = stair0 && stair0.row + stair0.rows > row && stair0.row < row + rows
    ? stair0
    : undefined;
  const exits = new Set();
  for (const exit of scene.exits) {
    for (const [ix, iy] of exit.cells) {
      if (iy >= row && iy < row + rows) exits.add(`${ix},${iy}`);
    }
  }
  const hotspots = analysis?.available
    ? analysis.hotspots.filter((h) => h.iy >= row && h.iy < row + rows)
    : [];
  return {
    scene: {
      ...scene,
      grid,
      walkable: scene.walkable.slice(row, row + rows),
      building: { ...(scene.building || {}), stair },
    },
    field: {
      ...field,
      frames: field.frames.map((f) => ({
        timeS: f.timeS,
        density: f.density.slice(row, row + rows),
        velocity: f.velocity.slice(row, row + rows),
      })),
    },
    analysis: analysis ? { ...analysis, hotspots } : analysis,
    exits,
  };
}

// 方案差异总览（对比页第一屏）
async function runCompareOverview(params) {
  document.body.classList.add('cmp-mode', 'cmp-overview');
  const pane = document.getElementById('cmp-pane');
  const mockBanner = document.querySelector('.mock-banner');
  const runId = params.get('run');
  if (pane) pane.classList.remove('hidden');
  if (!runId) {
    await cmpRenderError(pane, mockBanner, null, '无法打开方案差异总览',
      '地址缺少运行编号：/viewer/index.html?run=<运行编号>&cmp=overview');
    return;
  }
  if (mockBanner) mockBanner.textContent = 'STDDN · 方案差异总览 · 点击方案进入双画面对比';

  let run = null;
  let fetchNote = '';
  try {
    const resp = await fetch(`/api/workbench/runs/${encodeURIComponent(runId)}`);
    if (resp.ok) run = (await resp.json()).run;
    else fetchNote = `HTTP ${resp.status}`;
  } catch {
    fetchNote = '网络请求失败';
  }

  const report = run?.comparison;
  const candidates = (report?.candidates || [])
    .filter((c) => !run?.views || run.views.includes(c.candidate_id));
  if (!report || candidates.length === 0) {
    await cmpRenderError(pane, mockBanner, runId, '没有可对比的方案',
      fetchNote ? `读取运行记录失败（${fetchNote}）。` : '本次运行没有已求解的候选方案，或运行编号不存在。');
    return;
  }
  if (!pane) return;

  pane.replaceChildren();
  const section = document.createElement('section');
  section.className = 'cmp-overview';
  const h2 = document.createElement('h2');
  h2.textContent = `方案差异总览 · 运行 ${runId}`;
  const note = document.createElement('p');
  note.className = 'cmp-dim';
  note.textContent = '指标来自 D 的 analysis 汇总（运行记录 comparison 报告），相对基准的变化按同一时刻口径对照；B 只做展示与跳转。';
  section.append(h2, note);

  // 表格：方案 / 状态 / 关键指标（值 + 相对基准变化）
  const metricIds = ['exited_people', 'remaining_at_end', 'congestion_area_time']
    .filter((id) => report.baseline_metrics?.[id] || candidates.some((c) => c.metrics?.[id]));
  const baseline = report.baseline_metrics || {};
  const table = document.createElement('table');
  table.className = 'cmp-overview-table';
  const head = document.createElement('tr');
  for (const label of ['方案', '状态', ...metricIds.map((id) => CMP_METRIC_LABELS[id] || id), '']) {
    const th = document.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  table.append(head);

  const fmtValue = (m) => (m && Number.isFinite(m.value) ? formatNum(m.value) : '—');
  const deltaCell = (metric) => {
    const td = document.createElement('td');
    const base = baseline[metric?.id]?.value;
    td.append(document.createTextNode(fmtValue(metric)));
    if (typeof base === 'number' && metric && Number.isFinite(metric.value)) {
      const delta = metric.value - base;
      if (Math.abs(delta) > 1e-9) {
        const sign = delta > 0 ? '+' : '';
        // 方向好坏由指标含义决定：离场人数增加是改善，其余增加是恶化
        const good = metric.id === 'exited_people' ? delta > 0 : delta < 0;
        const span = document.createElement('span');
        span.className = good ? 'delta-good' : 'delta-bad';
        span.textContent = ` (${sign}${formatNum(delta)})`;
        td.append(span);
      }
    }
    return td;
  };

  const addRow = (id, statusLabel, metrics, isBaseline) => {
    const tr = document.createElement('tr');
    if (isBaseline) tr.className = 'cmp-overview-baseline';
    const name = document.createElement('td');
    name.textContent = isBaseline ? `${id}（基准）` : id;
    const status = document.createElement('td');
    status.textContent = statusLabel;
    tr.append(name, status);
    for (const metricId of metricIds) {
      tr.append(deltaCell({ id: metricId, ...(metrics?.[metricId] || {}) }));
    }
    const action = document.createElement('td');
    if (!isBaseline) {
      const link = document.createElement('a');
      link.className = 'cmp-overview-link';
      link.href = cmpHref(runId, `baseline,${id}`, {
        t: params.get('t'), floor: params.get('floor'), field: params.get('field'),
      });
      link.textContent = '双画面对比 →';
      action.append(link);
    }
    tr.append(action);
    table.append(tr);
  };

  addRow('baseline', '基准', baseline, true);
  for (const candidate of candidates) {
    if (candidate.candidate_id === 'baseline') continue;
    addRow(candidate.candidate_id, CANDIDATE_STATUS_LABELS[candidate.status] || candidate.status || '—', candidate.metrics, false);
  }
  section.append(table);
  pane.append(section);
}

async function runCompare(params, cmpParam) {
  document.body.classList.add('cmp-mode');
  const pane = document.getElementById('cmp-pane');
  const mockBanner = document.querySelector('.mock-banner');
  const runId = params.get('run');
  const ids = cmpParam.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 2);
  if (!runId || ids.length !== 2 || ids[0] === ids[1]) {
    if (pane) pane.classList.remove('hidden');
    await cmpRenderError(pane, mockBanner, runId,
      '无法开始对比',
      ids.length !== 2 ? '地址中的 cmp 参数需要恰好两个视图，例如 cmp=baseline,S0001。' : '两个视图相同：对比需要选择两个不同的方案视图。');
    return;
  }
  if (mockBanner) mockBanner.textContent = 'STDDN · 两方案对比 · 统一色标 · 同步回放';
  if (pane) pane.classList.remove('hidden');
  const palette = cmpPalette(pane);

  const includeField = params.get('field') === '1';
  let sides;
  try {
    sides = await Promise.all(ids.map(async (id) => {
      const view = await loadWorkbenchView(runId, id, {includeField});
      const rawScene = view.scene;
      const scene = rawScene.building
        ? {...adaptSceneBundle(rawScene), building: rawScene.building}
        : adaptSceneBundle(rawScene);
      const stair = rawScene.stair || rawScene.building?.stair;
      if (stair) scene.stair = stair;
      const playback = adaptTrajectory(view.trajectory);
      const analysis = view.analysis ? adaptAnalysis(view.analysis) : emptyAnalysis();
      // 显示热力：默认从轨迹聚合；显式 ?field=1 时改用 D 聚合场复核。
      const field = view.field ? adaptDerivedField(view.field) : trajectoryToField(playback, scene);
      return {
        id,
        name: rawScene.meta?.name || rawScene.name || '未命名方案',
        scene, playback, analysis, field, timing: view.timing, revision: view.trajectory.scene_revision,
        exitedSeries: cmpExitedSeries(playback),
      };
    }));
  } catch (error) {
    await cmpRenderError(pane, mockBanner, runId,
      `无法对比 ${ids.join(' 与 ')}：${error.message}`,
      '通常是被选中的方案没有实际运行产物（例如超预算、重复、失败或尚未评价），或运行编号不存在。下方列出本次运行中可用的视图。');
    return;
  }

  // 统一色标：两侧显示场与警示阈值一起取最大，保证同一颜色对应同一密度。
  const dMax = Math.max(
    robustDensityMax(sides[0].field.frames),
    robustDensityMax(sides[1].field.frames),
    ...sides.map((s) => s.analysis.threshold?.value ?? DENSITY_WARNING_THRESHOLD),
  );
  const legendDmax = document.getElementById('legend-dmax');
  if (legendDmax) legendDmax.textContent = dMax.toFixed(2);

  sides.forEach((side, index) => {
    const title = document.getElementById(index === 0 ? 'cmp-title-a' : 'cmp-title-b');
    if (title) title.textContent = `${side.id} · ${side.name}`;
    const badge = document.getElementById(index === 0 ? 'cmp-badge-a' : 'cmp-badge-b');
    if (badge) {
      badge.textContent = side.analysis.available
        ? (side.analysis.status === 'normal' ? '已求解' : side.analysis.status)
        : '无分析';
      badge.className = `status-badge ${side.analysis.available ? 'ok' : 'warn'}`;
    }
    cmpRenderMetrics(
      document.getElementById(index === 0 ? 'cmp-metrics-a' : 'cmp-metrics-b'),
      side, sides[1 - index], palette.colors[index],
    );
  });

  // 时间范围：优先取两侧交集（同一时刻对照）；交集为空时退回并集并明确提示。
  const tMinA = sides[0].field.frames[0]?.timeS ?? 0;
  const tMaxA = sides[0].field.frames.at(-1)?.timeS ?? 0;
  const tMinB = sides[1].field.frames[0]?.timeS ?? 0;
  const tMaxB = sides[1].field.frames.at(-1)?.timeS ?? 0;
  let tMin = Math.max(tMinA, tMinB);
  let tMax = Math.min(tMaxA, tMaxB);
  let rangeNote = '';
  if (!(tMax > tMin)) {
    tMin = Math.min(tMinA, tMinB);
    tMax = Math.max(tMaxA, tMaxB);
    rangeNote = '两侧时间范围不一致，已按并集播放；重叠区间之外没有可比性。';
  }
  const span = Math.max(tMax - tMin, EPS);
  const timeMinEl = document.getElementById('time-min');
  const timeMaxEl = document.getElementById('time-max');
  if (timeMinEl) timeMinEl.textContent = `${tMin.toFixed(1)} s`;
  if (timeMaxEl) timeMaxEl.textContent = `${tMax.toFixed(1)} s`;

  // 播放控制：复用底部播放横栏，同步驱动两侧画面。
  const btnPlay = document.getElementById('btn-play');
  const slider = document.getElementById('timeline');
  const speedSel = document.getElementById('speed');
  const timeLabel = document.getElementById('time-label');
  let speed = 1;
  // 功能②：从 URL 恢复“同一位置”——时间 t（秒）与楼层 floor
  const tInit = params.has('t') ? Number(params.get('t')) : NaN;
  let playing = !Number.isFinite(tInit);
  let tau = Number.isFinite(tInit) ? Math.min(tMax, Math.max(tMin, tInit)) : tMin;
  btnPlay.textContent = playing ? '暂停' : '播放';
  slider.value = String(Math.round(((tau - tMin) / span) * 1000));
  let lastClock = performance.now();
  btnPlay.addEventListener('click', () => {
    playing = !playing;
    btnPlay.textContent = playing ? '暂停' : '播放';
  });
  slider.addEventListener('input', () => {
    tau = tMin + (Number(slider.value) / 1000) * span;
    playing = false;
    btnPlay.textContent = '播放';
    lastClock = performance.now();
  });
  speedSel.addEventListener('change', () => {
    speed = Number(speedSel.value);
  });

  const exitSets = sides.map((s) => cmpExitCells(s.scene));
  const canvasEls = [document.getElementById('cmp-canvas-a'), document.getElementById('cmp-canvas-b')];
  cmpRenderDelta(document.getElementById('cmp-delta'), sides, rangeNote, palette);

  // 几何变化标注：读取运行快照场景，叠加两侧候选 changes 后做几何 diff。
  // 读取失败不阻塞对比（只少标注，不影响画面与指标）。
  let geomItems = [];
  let geomNote = '';
  let runRecord = null; // 功能②：候选切换下拉需要本次运行的视图清单
  try {
    const resp = await fetch(`/api/workbench/runs/${encodeURIComponent(runId)}`);
    if (resp.ok) {
      runRecord = await resp.json();
      const saved = runRecord.scene;
      if (saved && Array.isArray(saved.floors)) {
        const candidates = runRecord.run?.comparison?.candidates || [];
        const effective = await Promise.all(sides.map(async (side) => {
          if (side.id === 'baseline') return saved;
          const proposal = candidates.find((c) => c.candidate_id === side.id);
          if (!proposal) throw new Error('缺少候选记录');
          if (!proposal.candidate_revision) return cmpApplyChanges(saved, proposal.changes || []);
          const path = `/api/workbench/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(side.id)}`;
          const response = await fetch(`${path}/layout`);
          if (!response.ok) throw new Error('候选布局不可用');
          const layout = await response.json();
          if (layout.meta?.revision !== side.revision || side.revision !== proposal.candidate_revision) {
            throw new Error('候选布局与轨迹修订不一致');
          }
          return layout;
        }));
        geomItems = cmpGeometryDiff(effective[0], effective[1]);
      } else if (saved) {
        geomNote = '运行快照不是双层楼层场景，未做几何 diff。';
      }
    } else {
      geomNote = '读取运行快照失败，未做几何 diff。';
    }
  } catch {
    geomNote = '读取运行快照失败，未做几何 diff。';
  }
  cmpRenderGeometry(document.getElementById('cmp-delta'), geomItems, geomNote);
  const chart = document.getElementById('cmp-chart');

  // --- 功能②：同步楼层 / 候选切换工具条（插在双画面上方） ---
  // 色标（dMax 全局统一）与时间（单一 tau 驱动两侧）本就同步；楼层在此选择。
  const runViews = runRecord?.run?.views || [];
  const syncBar = document.createElement('div');
  syncBar.className = 'cmp-sync-bar';
  const gridEl = pane.querySelector('.cmp-grid');
  if (gridEl) pane.insertBefore(syncBar, gridEl);

  const hasFloors = sides.every((s) => (s.scene.building?.floors?.length || 0) >= 2);
  const floorParam = params.get('floor');
  let floorSel = (floorParam === '0' || floorParam === '1') && hasFloors ? Number(floorParam) : 'all';
  const floorCache = new Map(); // key: `${sideIndex}:${floorSel}` → 裁剪视图
  const floorLabels = ['一层 L1', '二层 L2'];

  function viewFor(side, index) {
    if (floorSel === 'all') {
      return { scene: side.scene, field: side.field, analysis: side.analysis, exits: exitSets[index] };
    }
    const key = `${index}:${floorSel}`;
    let view = floorCache.get(key);
    if (!view) {
      view = cropFloorView(side.scene, side.analysis, side.field, floorSel)
        || { scene: side.scene, field: side.field, analysis: side.analysis, exits: exitSets[index] };
      floorCache.set(key, view);
    }
    return view;
  }

  function currentLink(cmp) {
    return cmpHref(runId, cmp, {
      t: tau.toFixed(2), floor: floorSel === 'all' ? null : floorSel, field: params.get('field'),
    });
  }

  function gotoPair(idA, idB) {
    location.href = currentLink(`${idA},${idB}`);
  }

  if (hasFloors) {
    const label = document.createElement('span');
    label.textContent = '同步楼层：';
    syncBar.append(label);
    const options = [['all', '全部（含楼梯）'], ['0', floorLabels[0]], ['1', floorLabels[1]]];
    for (const [value, text] of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmp-sync-btn' + (floorSel === (value === 'all' ? 'all' : Number(value)) ? ' active' : '');
      btn.textContent = text;
      btn.addEventListener('click', () => {
        floorSel = value === 'all' ? 'all' : Number(value);
        syncBar.querySelectorAll('.cmp-sync-btn').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
      });
      syncBar.append(btn);
    }
  }

  if (runViews.length > 0) {
    // 候选切换：任一侧换成其他方案时，时间与楼层不变（经 URL 恢复）
    for (const [slot, current] of [[0, ids[0]], [1, ids[1]]]) {
      const select = document.createElement('select');
      select.className = 'cmp-select';
      select.setAttribute('aria-label', slot === 0 ? '左侧方案' : '右侧方案');
      for (const viewId of runViews) {
        const option = document.createElement('option');
        option.value = viewId;
        option.textContent = viewId;
        if (viewId === current) option.selected = true;
        select.append(option);
      }
      select.addEventListener('change', () => {
        const other = ids[1 - slot];
        const chosen = select.value;
        if (chosen === other) {
          // 两侧相同没有可比性：直接交换两侧（cmp=B,A）
          gotoPair(ids[1], ids[0]);
          return;
        }
        if (slot === 0) gotoPair(chosen, other);
        else gotoPair(other, chosen);
      });
      syncBar.append(select);
    }
    const overviewLink = document.createElement('a');
    overviewLink.className = 'cmp-sync-overview-link';
    const updateOverview = () => { overviewLink.href = currentLink('overview'); };
    updateOverview();
    overviewLink.addEventListener('click', updateOverview);
    overviewLink.addEventListener('contextmenu', updateOverview);
    overviewLink.addEventListener('auxclick', updateOverview);
    overviewLink.textContent = '← 方案差异总览';
    syncBar.append(overviewLink);
  }

  function drawAt(time) {
    sides.forEach((side, index) => {
      const view = viewFor(side, index);
      const sampled = sampleNearest(view.field.frames, time) || view.field.frames[0];
      const people = sampleNearest(side.playback.frames, time) || side.playback.frames[0];
      draw2d(canvasEls[index], view.scene, sampled.density, sampled.velocity, dMax, null,
        view.exits, view.analysis, sampled.timeS, people?.agents ?? null, side.scene.grid);
      cmpDrawAnnotations(canvasEls[index], view.scene, geomItems, index);
    });
    if (chart) cmpDrawChart(chart, sides, time, tMin, tMax, palette);
    if (timeLabel) timeLabel.textContent = `t = ${time.toFixed(2)} s`;
  }

  function tickCompare(now) {
    const dt = Math.min((now - lastClock) / 1000, 0.1);
    lastClock = now;
    // 写成 tau = tau + dt * speed：刻意避开联调补丁锚点 "    if (playing) {\n      tau += dt * speed;"（要求全文唯一）
    if (playing) {
      tau = tau + dt * speed;
      if (tau > tMax) tau = tMin; // 循环播放
      slider.value = String(Math.round(((tau - tMin) / span) * 1000));
    }
    drawAt(tau);
    // 页面在后台/被遮挡时 rAF 会暂停；与单视图播放保持同一兜底策略
    if (document.visibilityState === 'hidden' || window.__forceTimers) {
      setTimeout(() => tickCompare(performance.now()), 33);
    } else {
      requestAnimationFrame(tickCompare);
    }
  }
  if (params.get('driver') === 'timer') window.__forceTimers = true;
  if (window.__forceTimers) {
    setTimeout(() => tickCompare(performance.now()), 33);
  } else {
    requestAnimationFrame(tickCompare);
  }
}
