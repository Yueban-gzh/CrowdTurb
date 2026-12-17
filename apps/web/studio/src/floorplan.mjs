import { clearComponents } from "./floor-components.mjs";
// Reuse A's calibration mathematics; pictures remain references, not geometry.
import "../../scene-config/editor/floorplan-core.js";
export const floorplanCore = globalThis.Floorplan;
export function calibrationFor(image, { a, b, distance, anchor, world, rotation, crop }) {
  const c = floorplanCore;
  const points = [a, b, anchor, world];
  if (points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) || !Number.isFinite(rotation)) throw new Error("请完整填写标定点、参考位置和方向。");
  if ([a, b, anchor].some((p) => p[0] < 0 || p[1] < 0 || p[0] > image.width_px || p[1] > image.height_px)) throw new Error("标定点和参考点须位于图片内。");
  c.cropCorners(crop);
  if (crop[0] < 0 || crop[1] < 0 || crop[2] > image.width_px || crop[3] > image.height_px) throw new Error("裁剪范围须位于图片内。");
  const cal = { point_a_px: a, point_b_px: b, real_distance_m: distance, pixels_per_meter: c.pixelsPerMeter(a, b, distance), rotation_deg: c.normalizeAngle(rotation), origin_px: anchor, width_px: image.width_px, height_px: image.height_px };
  cal.origin_px = c.worldToImage(world.map((v) => -v), cal);
  return cal;
}
export function planCorners(plan) {
  return floorplanCore.cropCorners(plan.crop_px || [0, 0, plan.width_px, plan.height_px]).map((p) => floorplanCore.imageToWorld(p, plan.calibration));
}
export function placePlanAtOrigin(plan) {
  const box = floorplanCore.bounds(planCorners(plan));
  const origin_px = floorplanCore.worldToImage([box.minX, box.minY], plan.calibration);
  return { ...plan, calibration: { ...plan.calibration, origin_px } };
}
export function fittedFloorSizes(scene, floor, plan, fresh = false) {
  const bounds = floorplanCore.bounds(planCorners(plan));
  const other = 1 - floor, otherSize = scene.floors[other].geometry.size;
  const resolution = scene.floors[floor].geometry.resolution;
  // Round outward to whole cells so the raster never cuts off a calibrated image edge.
  const cover = (value) => Number((Math.ceil(Math.max(8, value) / resolution - 1e-8) * resolution).toFixed(6));
  const width = cover(fresh ? bounds.maxX : Math.max(bounds.maxX, otherSize[0]));
  const stairY = floor === 0 ? scene.stair.lower_y_m : scene.stair.upper_y_m;
  const depth = cover(fresh ? bounds.maxY : Math.max(bounds.maxY, stairY + resolution));
  return scene.floors.map((_, index) => [width, index === floor || fresh ? depth : otherSize[1]]);
}
export function planMatrix(cal) {
  const r = cal.pixels_per_meter, t = cal.rotation_deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), [u, v] = cal.origin_px;
  return [c / r, s / r, s / r, -c / r, (-c * u - s * v) / r, (-s * u + c * v) / r];
}
export function validPlan(plan) {
  try {
    return !!(plan?.format === floorplanCore.IMAGE_FORMAT && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(plan.data_url || "") && Number.isFinite(plan.calibration?.pixels_per_meter) && plan.calibration.pixels_per_meter > 0 && plan.calibration.origin_px?.length === 2 && plan.calibration.origin_px.every(Number.isFinite) && Number.isFinite(plan.calibration.rotation_deg) && [plan.width_px, plan.height_px].every((v) => Number.isFinite(v) && v > 0) && planCorners(plan).flat().every(Number.isFinite));
  } catch { return false; }
}
export function applyFloorplan(input, { floor, plan, hash, clear = false, fresh = false, fit = false, size, name = undefined }) {
  if (![0, 1].includes(floor) || !validPlan(plan) || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error("底图或图片来源无效，请重新选择。");
  const next = structuredClone(input), target = next.floors[floor];
  planCorners(plan); // Reject invalid crops before changing a draft.
  const sizes = size ? [size, size] : fit ? fittedFloorSizes(input, floor, plan, fresh) : null;
  if (sizes) {
    if (sizes.some((s) => s.length !== 2 || !s.every((v) => Number.isFinite(v) && v >= 8 && v <= 80))) throw new Error("当前画布支持 8～80 米。可裁剪图纸、核对比例，或保留原画布。");
    const resolution = next.floors[0].geometry.resolution;
    const stairSpan = fresh ? 4 : Math.abs(next.stair.upper_y_m - next.stair.lower_y_m);
    const rows = sizes.reduce((sum, s) => sum + Math.ceil(s[1] / resolution - 1e-8), 0)
      + 2 * Math.ceil(4.25 / resolution) + Math.ceil(Math.hypot(stairSpan, 3.5) / resolution);
    if (rows * Math.ceil(sizes[0][0] / resolution - 1e-8) > 12000) throw new Error("画布超过当前 12000 个计算网格，可以裁剪图纸或保留原画布。");
    next.floors.forEach((f, index) => { f.geometry.size = [...sizes[index]]; });
  }
  if (clear || fresh) for (const layer of fresh ? next.floors : [target]) {
    clearComponents(layer.geometry);
    layer.exits = []; layer.crowd.zones = []; layer.variable_parameters = [];
  }
  if (fresh) {
    for (const layer of next.floors) {
      layer.params.T = 66;
      delete layer.meta.floorplan;
    }
    next.floorplan_hashes = [null, null];
    const [width, depth] = target.geometry.size;
    const lowerY = Math.min(depth, next.floors[1 - floor].geometry.size[1]) / 2 - 2;
    next.stair = { x_m: width / 2, lower_y_m: lowerY, upper_y_m: lowerY + 4, width_m: 2 };
    next.meta = { name: name ?? plan.file_name.replace(/\.[^.]+$/, ""), revision: 1 };
  }
  target.meta = { ...target.meta, floorplan: structuredClone(plan) };
  next.floorplan_hashes = [...(next.floorplan_hashes || [null, null])]; next.floorplan_hashes[floor] = hash;
  delete next.floorplan_sources; delete next.applied_from;
  return next;
}
export function removeFloorplan(input, floor) {
  const next = structuredClone(input);
  delete next.floors[floor].meta.floorplan;
  if (next.floorplan_hashes) next.floorplan_hashes[floor] = null;
  delete next.floorplan_sources;
  return next;
}

export function wallSuggestions(draft, plan, size, walls) {
  const source = draft.source;
  if (source.image_width_px !== plan.width_px || source.image_height_px !== plan.height_px) {
    throw new Error("识别结果与当前图纸尺寸不一致。");
  }
  const [left, top, right, bottom] = plan.crop_px || [0, 0, plan.width_px, plan.height_px];
  const inside = ([x, y]) => x >= -0.001 && x <= size[0] + 0.001 && y >= -0.001 && y <= size[1] + 0.001;
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < .12;
  const suggestions = [];
  for (const object of draft.objects) {
    if (object.type !== "wall" || object.points.length !== 2) continue;
    const pixels = object.points;
    if (!pixels.every(([x, y]) => x >= left && x <= right && y >= top && y <= bottom)) continue;
    const [a, b] = pixels.map((point) => floorplanCore.imageToWorld(point, plan.calibration));
    if (![a, b].every(inside) || Math.hypot(b[0] - a[0], b[1] - a[1]) < .2) continue;
    const onEdge = [0, 1].some((axis) => [0, size[axis]].some((edge) => [a, b].every((point) => Math.abs(point[axis] - edge) < .12)));
    if (onEdge || walls.some((wall) => near(wall.a, a) && near(wall.b, b) || near(wall.a, b) && near(wall.b, a))) continue;
    const bounded = (point) => point.map((value, axis) => Number(Math.max(0, Math.min(size[axis], value)).toFixed(4)));
    suggestions.push({ id: object.id, a: bounded(a), b: bounded(b), pixels, region: object.source_region });
  }
  return suggestions;
}

// Merge only the current selection. No snapping across an opening or to a parallel wall.
export function mergeWallSegments(selected) {
  const result = [];
  for (const item of selected) {
    let segment = { ...item, sources: [item] };
    for (let i = 0; i < result.length;) {
      const other = result[i];
      const [x, y] = segment.a;
      const dx = segment.b[0] - x, dy = segment.b[1] - y;
      const length = Math.hypot(dx, dy);
      const distance = ([u, v]) => Math.abs(dx * (v - y) - dy * (u - x)) / length;
      if (!length || distance(other.a) > 0.0002 || distance(other.b) > 0.0002) { i++; continue; }
      const axis = Math.abs(dx) >= Math.abs(dy) ? 0 : 1;
      const byAxis = (a, b) => a[axis] - b[axis];
      const [a, b] = [segment.a, segment.b].sort(byAxis);
      const [c, d] = [other.a, other.b].sort(byAxis);
      if (b[axis] < c[axis] || d[axis] < a[axis]) { i++; continue; }
      segment.a = byAxis(a, c) <= 0 ? a : c;
      segment.b = byAxis(b, d) >= 0 ? b : d;
      segment.sources.push(...other.sources);
      result.splice(i, 1);
      i = 0;
    }
    result.push(segment);
  }
  return result;
}

export function addSuggestedWalls(input, floor, suggestions) {
  const scene = structuredClone(input), target = scene.floors[floor];
  const walls = target.geometry.walls ||= [];
  const map = target.meta.floorplan.object_map ||= [];
  const ids = new Set(walls.map((wall) => wall.id));
  let i = 1;
  for (const item of suggestions) {
    while (ids.has(`W${i}`)) i++;
    const id = `W${i++}`;
    walls.push({ id, name: `图纸墙 ${id}`, a: item.a, b: item.b });
    for (const source of item.sources || [item]) map.push({ draft_id: source.id, scene_type: "wall", scene_id: id, scene_ref: { kind: "wall", ids: [id] }, confidence: .5, needs_review: false, source_region_px: source.region });
  }
  return scene;
}
export function planMesh(plan, size) {
  if (!validPlan(plan)) return null;
  let polygon = planCorners(plan);
  for (const [axis, edge, sign] of [[0, 0, 1], [0, size[0], -1], [1, 0, 1], [1, size[1], -1]]) {
    const output = [], inside = (p) => sign * (p[axis] - edge) >= 0;
    polygon.forEach((b, i) => {
      const a = polygon[(i + polygon.length - 1) % polygon.length];
      if (inside(a) !== inside(b)) { const t = (edge - a[axis]) / (b[axis] - a[axis]); output.push(a.map((v, j) => v + t * (b[j] - v))); }
      if (inside(b)) output.push(b);
    });
    polygon = output;
  }
  if (polygon.length < 3) return null;
  return { positions: polygon.flatMap(([x, y]) => [x, .008, -y]), uv: polygon.flatMap((p) => { const [u, v] = floorplanCore.worldToImage(p, plan.calibration); return [u / plan.width_px, 1 - v / plan.height_px]; }), indices: polygon.slice(2).flatMap((_, i) => [0, i + 1, i + 2]) };
}
