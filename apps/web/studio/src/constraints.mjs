// UI hints and bounded proposals from existing scene constraints, not a geometry validator.
// Every repair proposal must still pass A/E's complete check before it is applied.
import { objectsFor } from "./model.mjs";
import { layoutCommand } from "./layout-editor.mjs";

const round = (v) => Math.round(v * 1000) / 1000;
export function rectangleBounds(points) {
  if (!Array.isArray(points) || points.length !== 4) return null;
  const xs = [...new Set(points.map((p) => p[0]))], ys = [...new Set(points.map((p) => p[1]))];
  if (xs.length !== 2 || ys.length !== 2 || new Set(points.map((p) => p.join(","))).size !== 4) return null;
  // Four corners must be connected around the perimeter, not a crossed polygon.
  if (points.some((p, i) => p[0] !== points[(i + 1) % 4][0] && p[1] !== points[(i + 1) % 4][1])) return null;
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
export function knownLimits(scene, id) {
  const object = objectsFor(scene).find((o) => o.id === id), fields = {}, notes = [];
  const add = (key, min, max, label, source, unit = "m") => {
    if (![min, max].every(Number.isFinite)) return;
    const previous = fields[key];
    fields[key] = { key, min: Math.max(previous?.min ?? -Infinity, min), max: Math.min(previous?.max ?? Infinity, max), label, unit, sources: [...(previous?.sources || []), source] };
  };
  if (!object) return { fields, notes };
  if (id === "stair") {
    const width = scene.stair.width_m, widths = scene.floors.map((f) => f.geometry.size[0]);
    add("width_m", 1, 4, "楼梯设计宽度", "当前双层连接支持范围");
    add("x_m", width / 2, Math.min(...widths) - width / 2, "楼梯横坐标", "楼梯整个宽度留在楼板内");
    for (const [fi, key] of [[0, "lower_y_m"], [1, "upper_y_m"]]) add(key, 0, scene.floors[fi].geometry.size[1] - .001, `${fi + 1}层端点Y`, "楼板范围，另需平台通路检查");
    notes.push("两端的水平距离为3～12 m；平台必须可通行。单个坐标在范围内不代表连接有效。");
    return { fields, notes };
  }
  const floor = scene.floors[object.floor], s = object.source, [w, h] = floor.geometry.size;
  if (object.kind === "facility") {
    const angle = s.rotation_deg * Math.PI / 180;
    const halfX = (Math.abs(Math.cos(angle)) * s.length + Math.abs(Math.sin(angle)) * s.width) / 2;
    const halfY = (Math.abs(Math.sin(angle)) * s.length + Math.abs(Math.cos(angle)) * s.width) / 2;
    let box = [0, 0, w, h], source = "场地边界，已计入当前尺寸和方向";
    const region = rectangleBounds(s.allowed_region);
    if (region) { box = [Math.max(0, region[0]), Math.max(0, region[1]), Math.min(w, region[2]), Math.min(h, region[3])]; source = "原允许区域，已计入当前尺寸和方向"; }
    else if (s.allowed_region) {
      // A bounding box can include forbidden pockets for concave polygons.
      // Keep the visual overlay, but never present its bounds as a safe repair.
      notes.push("允许区域是不规则多边形：图中虚线表示原范围；外接矩形可能包含禁放位置，因此不提供自动夹回建议，需移动后完整检查。");
      return { fields, notes };
    }
    add("cx", box[0] + halfX, box[2] - halfX, "中心X", source);
    add("cy", box[1] + halfY, box[3] - halfY, "中心Y", source);
    for (const key of ["length", "width"]) if (s.resizable && s.size_limits?.[key]) add(key, ...s.size_limits[key], key === "length" ? "长度" : "宽度", "原尺寸限制");
  }
  if (object.kind === "exit") {
    const length = ["N", "S"].includes(s.side) ? w : h;
    add("offset", .3, length - .3 - s.width, "沿边界起点", "原出口离墙角0.3 m要求");
    notes.push("开口还须避开其他出口，设施不能堵住出口及预留空间。");
  }
  if (object.kind === "passage") {
    add("width", Math.max(s.width_limits[0], floor.geometry.layout_policy?.min_passage_width ?? .9), Math.min(s.width_limits[1], s.envelope_width), "通道净宽", "原通道净宽范围、预留宽度和场景通路要求");
    notes.push("预留范围内不能已有固定结构；人群不能放在两侧隔挡上。");
  }
  if (object.kind === "obstacle") { add("x", 0, w - s.w, "左下X", "整个障碍留在场地内"); add("y", 0, h - s.h, "左下Y", "整个障碍留在场地内"); }
  const types = { facility_center_x: "cx", facility_center_y: "cy", facility_rotation: "rotation_deg", facility_length: "length", facility_width: "width", passage_width: "width", exit_width: "width" };
  const binding = (type) => type.startsWith("facility_") ? "facility" : type.startsWith("passage_") ? "passage" : "exit";
  for (const d of floor.variable_parameters || []) if (d.target_id === s.id && binding(d.type) === object.kind && types[d.type]) {
    add(types[d.type], d.allowed_range[0], d.allowed_range[1], { cx: "中心X", cy: "中心Y", rotation_deg: "方向", length: "长度", width: object.kind === "exit" ? "出口宽度" : "宽度" }[types[d.type]], `原比较声明：${d.name}`, d.unit === "deg" ? "°" : d.unit);
  }
  if (object.kind !== "crowd") notes.push(`本层场景要求：通路至少 ${floor.geometry.layout_policy?.min_passage_width ?? .9} m，设施距真实外部出口至少 ${floor.geometry.layout_policy?.exit_clearance ?? .5} m；不是建筑规范认证。`);
  return { fields, notes };
}
function readValue(object, key) { return key === "cx" ? object.source.center[0] : key === "cy" ? object.source.center[1] : object.source[key]; }
function editValues(object, values) {
  const next = { ...values };
  if ("cx" in next || "cy" in next) { next.center = [next.cx ?? object.source.center[0], next.cy ?? object.source.center[1]]; delete next.cx; delete next.cy; }
  return next;
}
export function fitKnownLimits(scene, id) {
  const object = objectsFor(scene).find((o) => o.id === id); if (!object) return null;
  const { fields } = knownLimits(scene, id), values = {}, changes = [];
  if (Object.values(fields).some((f) => f.min > f.max)) return null;
  for (const [key, f] of Object.entries(fields)) {
    const before = readValue(object, key); if (!Number.isFinite(before)) continue;
    // Round inward; outward rounding could put the footprint just outside a bound.
    const min = Math.ceil((f.min - 1e-10) * 1000) / 1000, max = Math.floor((f.max + 1e-10) * 1000) / 1000;
    if (min > max) return null;
    const after = round(Math.max(min, Math.min(max, before)));
    if (Math.abs(after - before) > 1e-7) { values[key] = after; changes.push({ label: f.label, before, after, unit: f.unit }); }
  }
  if (!changes.length) return null;
  const next = layoutCommand(scene, id === "stair" ? { type: "stair", values: { ...scene.stair, ...values } } : { type: "edit", id, values: editValues(object, values) }).scene;
  return { id, title: "按已知范围修正", changes, scene: next };
}
export function restoreObjectProposal(scene, reference, id) {
  if (!reference) return null;
  const object = objectsFor(scene).find((o) => o.id === id), old = objectsFor(reference).find((o) => o.id === id);
  if (!object || !old) return null;
  const keys = { facility: ["center", "length", "width", "rotation_deg"], obstacle: ["x", "y", "w", "h"], wall: ["a", "b"], passage: ["center", "direction", "length", "width"], exit: ["side", "offset", "width"], crowd: ["polygon"], stair: ["x_m", "lower_y_m", "upper_y_m", "width_m"] }[object.kind];
  if (!keys) return null;
  const labels = { center: "中心坐标", length: "长度", width: "宽度", rotation_deg: "方向", polygon: "初始位置区域", a: "墙起点", b: "墙终点", x_m: "楼梯横坐标", lower_y_m: "一层端点", upper_y_m: "二层端点", width_m: "楼梯宽度" };
  const changes = keys.filter((key) => JSON.stringify(object.source[key]) !== JSON.stringify(old.source[key])).map((key) => ({ label: labels[key] || key, before: object.source[key], after: old.source[key], unit: key === "rotation_deg" ? "°" : key === "direction" || key === "side" || key === "polygon" ? "" : "m" }));
  if (!changes.length || keys.some((key) => old.source[key] == null)) return null;
  const values = Object.fromEntries(keys.map((key) => [key, structuredClone(old.source[key])]));
  const next = layoutCommand(scene, object.kind === "stair" ? { type: "stair", values } : { type: "edit", id, values }).scene;
  return { id, title: "恢复此构件上次通过检查的位置与尺寸", changes, scene: next };
}
export function boundDrag(scene, result, id) {
  const proposal = fitKnownLimits(result.scene, id);
  if (!proposal) return { ...result, notice: "" };
  return { ...result, scene: proposal.scene, notice: "已停在已知范围边界；仍需检查附近对象和通路。" };
}
