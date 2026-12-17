import { clearComponents } from "./floor-components.mjs";
// Authoring adapter for A's native scene format. A/API remains the geometry authority.
import { objectsFor } from "./model.mjs";
import { facilityPreset, nextFacilityName } from "./facility-catalog.mjs";
import { angleDegrees } from "./rotation.mjs";
export const editorBackupKey = "archflow.studio.layout-editor.v1";
export const toolNames = { select: "选择与移动", wall: "画墙", obstacle: "画障碍", facility: "放设施", passage: "画通道", crowd: "画人群区", exit: "加出口" };
const clone = (v) => structuredClone(v);
const round = (v) => { const n = Math.round(v * 1000) / 1000; return n === 0 ? 0 : n; };
export function normalizeLayout(scene) {
  const next = clone(scene);
  for (const floor of next.floors) {
    const g = floor.geometry;
    const used = new Set((g.walls || []).filter((w) => !Array.isArray(w)).map((w) => w.id));
    g.walls = (g.walls || []).map((w, i) => {
      if (!Array.isArray(w)) return w;
      let id = `W${i + 1}`; while (used.has(id)) id += "_"; used.add(id);
      return { id, name: `墙段 ${i + 1}`, a: w.slice(0, 2), b: w.slice(2, 4) };
    });
    for (const key of ["obstacles", "facilities", "passages"]) g[key] ||= [];
    const obstacleIds = new Set(g.obstacles.map((o) => o.id).filter(Boolean));
    g.obstacles.forEach((o, i) => { if (!o.id) { let id = `O${i + 1}`; while (obstacleIds.has(id)) id += "_"; o.id = id; obstacleIds.add(id); } });
  }
  return next;
}
export function planObjects(scene, floor) { return objectsFor(scene).filter((o) => o.floor === floor && o.kind !== "floor"); }
function collection(scene, floor, kind) {
  if (kind === "exit") return scene.floors[floor].exits;
  if (kind === "crowd") return scene.floors[floor].crowd.zones;
  return scene.floors[floor].geometry[{ wall: "walls", obstacle: "obstacles", facility: "facilities", passage: "passages" }[kind]];
}
function decode(scene, id) {
  const o = objectsFor(scene).find((o) => o.id === id);
  if (!o || ["floor", "stair"].includes(o.kind)) throw new Error("请选择一个楼层构件。");
  return o;
}
function refreshDeclarations(floor) {
  for (const d of floor.variable_parameters || []) {
    const kind = d.type.startsWith("exit_") ? "exit" : d.type.startsWith("passage_") ? "passage" : "facility";
    const obj = (kind === "exit" ? floor.exits : floor.geometry[kind === "passage" ? "passages" : "facilities"]).find((o) => o.id === d.target_id);
    if (!obj) continue;
    const field = d.type === "facility_center_x" || d.type === "facility_center_y" ? "center" : d.type === "facility_rotation" ? "rotation_deg" : d.type.split("_").at(-1);
    d.current_value = field === "center" ? obj.center[d.type.endsWith("_x") ? 0 : 1] : obj[field];
    if ("scene_diff" in d) d.scene_diff = [{ [`${kind}_id`]: obj.id, [field]: clone(obj[field]) }];
  }
}
export function layoutCommand(input, action) {
  const scene = normalizeLayout(input), fi = action.floor;
  if (action.type === "add") {
    if (![0, 1].includes(fi) || !Object.keys(toolNames).includes(action.kind) || action.kind === "select") throw new Error("请选择楼层和绘制工具。");
    if (action.kind === "exit" && fi !== 0) throw new Error("外部出口仅在一层设置，二层经连接楼梯离场。");
    const [w, h] = scene.floors[fi].geometry.size;
    const bounded = (p) => p.map((n, i) => round(Math.max(0, Math.min(i ? h : w, n))));
    if (![...action.a, ...action.b].every(Number.isFinite)) throw new Error("绘制坐标无效。");
    if (action.kind === "facility" && action.facilityKind) {
      if (!facilityPreset(action.facilityKind)) throw new Error("请选择一个设施类型。");
      if ([action.a, action.b].some((p) => p[0] < 0 || p[0] > w || p[1] < 0 || p[1] > h)) throw new Error("设施占地超出本层边界，请向场地内移动后放置。");
    }
    const a = bounded(action.a), b = bounded(action.b), x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
    const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]), kind = action.kind, items = collection(scene, fi, kind);
    const prefix = { wall: "W", obstacle: "O", facility: "F", passage: "P", crowd: "Z", exit: "E" }[kind];
    let i = 1; while (items.some((o) => o.id === prefix + i)) i++;
    const id = prefix + i, base = { id, name: `${toolNames[kind].replace(/^[画放加]/, "")} ${id}` };
    let obj;
    if (kind === "wall") { if (Math.hypot(dx, dy) < 0.2) throw new Error("墙段至少长 0.2 米。"); obj = { ...base, a, b }; }
    else if (kind === "exit") {
      const sides = [[a[1], "S"], [h - a[1], "N"], [a[0], "W"], [w - a[0], "E"]].sort((a, b) => a[0] - b[0]);
      const side = sides[0][1], horizontal = ["N", "S"].includes(side), length = horizontal ? w : h, width = Math.min(2, length);
      obj = { ...base, side, width, offset: round(Math.max(0, Math.min(length - width, a[horizontal ? 0 : 1] - width / 2))) };
    } else {
      if (dx < 0.5 || dy < 0.5) throw new Error("请拖出至少 0.5 × 0.5 米的范围。");
      if (kind === "obstacle") obj = { ...base, x, y, w: round(dx), h: round(dy) };
      if (kind === "facility") { const facilityKind = action.facilityKind || "exhibit"; obj = { ...base, name: nextFacilityName(items, facilityKind), kind: facilityKind, effect: "block", center: [round(x + dx / 2), round(y + dy / 2)], length: round(dx), width: round(dy), rotation_deg: angleDegrees(action.rotation_deg ?? 0), movable: true, resizable: false }; }
      if (kind === "crowd") obj = { ...base, polygon: [[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy]], count: 4, profile: "standing" };
      if (kind === "passage") { const envelope = round(Math.min(dx, dy)), width = round(envelope * 0.6); obj = { ...base, center: [round(x + dx / 2), round(y + dy / 2)], direction: dx >= dy ? "x" : "y", length: round(Math.max(dx, dy)), width, envelope_width: envelope, width_limits: [width, envelope], adjustable: true }; }
    }
    items.push(obj);
    return { scene, selected: `${kind}:${fi}:${id}` };
  }
  if (action.type === "stair") {
    for (const key of ["x_m", "lower_y_m", "upper_y_m", "width_m"]) {
      if (!Number.isFinite(action.values[key])) throw new Error("楼梯坐标和宽度须填写完整。");
      scene.stair[key] = action.values[key];
    }
    return { scene, selected: "stair" };
  }
  const object = decode(scene, action.id), items = collection(scene, object.floor, object.kind), target = items.find((o) => o.id === object.source.id);
  const floor = scene.floors[object.floor];
  if (action.type === "delete") {
    items.splice(items.indexOf(target), 1);
    // Remove only declarations attached to the deleted object and its kind.
    const prefix = object.kind + "_";
    floor.variable_parameters = (floor.variable_parameters || []).filter((d) => !(d.target_id === target.id && d.type.startsWith(prefix)));
    return { scene, selected: "" };
  }
  if (action.type === "copy") {
    const copy = clone(target); let suffix = 1;
    while (items.some((o) => o.id === `${target.id}_copy${suffix}`)) suffix++;
    copy.id = `${target.id}_copy${suffix}`;
    let nameNumber = 1; const nameBase = `${target.name} 副本`;
    copy.name = nameBase; while (items.some((o) => o.name === copy.name)) copy.name = `${nameBase} ${++nameNumber}`;
    items.push(copy);
    // Keep the copy selected at its original position so the user can place it.
    // No comparison permissions/declarations are invented or duplicated.
    return { scene, selected: `${object.kind}:${object.floor}:${copy.id}` };
  }
  if (action.type === "move") {
    const [dx, dy] = action.delta;
    if (![dx, dy].every(Number.isFinite)) throw new Error("移动距离无效。");
    const move = (p) => [round(p[0] + dx), round(p[1] + dy)];
    if (target.center) target.center = move(target.center);
    else if (target.polygon) target.polygon = target.polygon.map(move);
    else if (target.a) { target.a = move(target.a); target.b = move(target.b); }
    else if (object.kind === "exit") target.offset = round(target.offset + (["N", "S"].includes(target.side) ? dx : dy));
    else { target.x = round(target.x + dx); target.y = round(target.y + dy); }
  } else if (action.type === "edit") {
    const allowed = { wall: ["name", "a", "b"], obstacle: ["name", "x", "y", "w", "h"], facility: ["name", "kind", "center", "length", "width", "rotation_deg"], passage: ["name", "center", "length", "width", "direction", "envelope_width", "width_limits"], crowd: ["name", "count", "polygon"], exit: ["name", "side", "offset", "width"] }[object.kind];
    for (const [key, value] of Object.entries(action.values)) {
      if (!allowed.includes(key)) throw new Error("不支持此属性修改。");
      if (key === "kind" && value !== target.kind && !facilityPreset(value)) throw new Error("请选择目录中的设施类型。");
      if (typeof value === "number" && !Number.isFinite(value) || Array.isArray(value) && value.flat().some((n) => !Number.isFinite(n))) throw new Error("数值不能为空或无效。");
      target[key] = clone(value);
    }
    if (target.rotation_deg != null) target.rotation_deg = angleDegrees(target.rotation_deg);
  } else throw new Error("不支持此编辑操作。");
  refreshDeclarations(floor);
  return { scene, selected: object.id };
}
export function blankBuilding(input) {
  const scene = normalizeLayout(input), [w, h] = scene.floors[0].geometry.size;
  scene.meta = { name: "新建双层场馆", revision: 1 };
  delete scene.floorplan_sources; delete scene.floorplan_hashes; delete scene.applied_from;
  scene.floors.forEach((f, fi) => {
    f.params.T = 66;
    f.meta = { name: `${fi + 1} 层`, revision: 1 };
    clearComponents(f.geometry);
    f.variable_parameters = [];
    f.exits = [{ id: "E1", name: "南侧出口", side: "S", offset: w / 2 - 2, width: 4 }];
    f.crowd.zones = [{ id: "Z1", name: "初始人群", polygon: [[w * .1, h * .15], [w * .25, h * .15], [w * .25, h * .35], [w * .1, h * .35]], count: 4, profile: "standing" }];
  });
  const span = Math.max(3, Math.min(12, h * .2));
  scene.stair = { x_m: w / 2, lower_y_m: (h - span) / 2, upper_y_m: (h + span) / 2, width_m: 2 };
  return scene;
}
// Display placement only: no walkability, trajectory, density or solver result.
export function geometryDisplay(native) {
  return { grid: { nx: 1, ny: 1, dx: 1, dy: 1, origin: [0, 0] }, building: { floors: [{ height_m: 0 }, { height_m: 3.5 }], stair: { ...native.stair, left_m: native.stair.x_m - native.stair.width_m / 2, right_m: native.stair.x_m + native.stair.width_m / 2 } } };
}
export function snapPoint(p, step) { return step > 0 ? p.map((v) => round(Math.round(v / step) * step)) : p.map(round); }
export function objectCenter(scene, id) {
  const o = objectsFor(scene).find((o) => o.id === id), s = o?.source;
  if (!o || ["floor", "stair"].includes(o.kind)) return null;
  if (s.center) return [...s.center];
  if (s.polygon) return [0, 1].map((axis) => s.polygon.reduce((n, p) => n + p[axis], 0) / s.polygon.length);
  if (s.a) return [0, 1].map((axis) => (s.a[axis] + s.b[axis]) / 2);
  if (o.kind === "exit") { const [w, h] = scene.floors[o.floor].geometry.size; return ["N", "S"].includes(s.side) ? [s.offset + s.width / 2, s.side === "N" ? h : 0] : [s.side === "E" ? w : 0, s.offset + s.width / 2]; }
  return [s.x + s.w / 2, s.y + s.h / 2];
}
export function transformLayout(scene, id, change) {
  const { delta, rotation } = change;
  if (delta) return layoutCommand(scene, { type: "move", id, delta });
  scene = normalizeLayout(scene);
  const o = decode(scene, id), s = o.source;
  if (!Number.isFinite(rotation)) throw new Error("旋转角度无效。");
  if (o.kind === "facility") return layoutCommand(scene, { type: "edit", id, values: { rotation_deg: s.rotation_deg + rotation } });
  const center = objectCenter(scene, id), angle = rotation * Math.PI / 180;
  const rotate = ([x, y]) => [round(center[0] + (x - center[0]) * Math.cos(angle) - (y - center[1]) * Math.sin(angle)), round(center[1] + (x - center[0]) * Math.sin(angle) + (y - center[1]) * Math.cos(angle))];
  if (o.kind === "wall") return layoutCommand(scene, { type: "edit", id, values: { a: rotate(s.a), b: rotate(s.b) } });
  if (o.kind === "crowd") return layoutCommand(scene, { type: "edit", id, values: { polygon: s.polygon.map(rotate) } });
  if (Math.abs(rotation / 90 - Math.round(rotation / 90)) > 1e-6 || o.kind === "exit") throw new Error("此类构件请使用属性调整方向或 90° 转向。");
  const odd = Math.abs(Math.round(rotation / 90)) % 2;
  if (o.kind === "passage") return layoutCommand(scene, { type: "edit", id, values: { direction: odd ? s.direction === "x" ? "y" : "x" : s.direction } });
  return layoutCommand(scene, { type: "edit", id, values: { x: center[0] - (odd ? s.h : s.w) / 2, y: center[1] - (odd ? s.w : s.h) / 2, w: odd ? s.h : s.w, h: odd ? s.w : s.h } });
}
export function duplicateAt(scene, id, point) {
  const center = objectCenter(scene, id);
  if (!center) throw new Error("请选择可复制的楼层构件。");
  const copy = layoutCommand(scene, { type: "copy", id });
  return layoutCommand(copy.scene, { type: "move", id: copy.selected, delta: [point[0] - center[0], point[1] - center[1]] });
}
export function snapToObjects(scene, floor, point, step, tolerance, excluded = "", wallEndpointsOnly = false) {
  const grid = snapPoint(point, step), candidates = [];
  for (const o of planObjects(scene, floor)) {
    if (o.id === excluded) continue;
    const s = o.source;
    if (s.a && (!wallEndpointsOnly || o.kind === "wall")) candidates.push(s.a, s.b);
    if (wallEndpointsOnly) continue;
    if (s.polygon) candidates.push(...s.polygon);
    const center = objectCenter(scene, o.id); if (center) candidates.push(center);
  }
  const closest = candidates.map((p) => ({ point: p, distance: Math.hypot(p[0] - point[0], p[1] - point[1]) })).sort((a, b) => a.distance - b.distance)[0];
  return closest?.distance <= tolerance ? { point: [...closest.point], aligned: true } : { point: grid, aligned: false };
}
export function validationTargets(scene, message) {
  if (!message) return [];
  const matches = objectsFor(scene).filter((o) => o.kind !== "floor" && ((o.kind === "stair" && /楼梯|平台/.test(message)) || o.name?.length > 1 && message.includes(o.name)));
  return [...new Set(matches.map((o) => o.id))];
}
export function readEditorBackup(storage) {
  const raw = storage.getItem(editorBackupKey); if (!raw) return null;
  const data = JSON.parse(raw);
  if (data.format !== "studio-layout-draft-1" || data.scene?.version !== "crowdturb-building-1" || data.scene.floors?.length !== 2) throw new Error("本地草稿格式不兼容。");
  return data;
}
