import test from "node:test";
import assert from "node:assert/strict";
import { blankBuilding, editorBackupKey, geometryDisplay, layoutCommand, normalizeLayout, readEditorBackup, snapPoint } from "../src/layout-editor.mjs";
const floor = () => ({ version: "0.3", meta: { name: "楼层" }, geometry: { size: [48, 32], resolution: .6, walls: [[0, 0, 1, 1]], obstacles: [], facilities: [{ id: "F1", name: "设施", center: [8, 6], length: 2, width: 1, rotation_deg: 0, movable: true, resizable: false }], passages: [] }, exits: [{ id: "E1", name: "出口", side: "S", offset: 8, width: 2 }], crowd: { zones: [{ id: "Z1", name: "人群", polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], count: 4 }] }, variable_parameters: [{ name: "X", type: "facility_center_x", target_id: "F1", current_value: 8, allowed_range: [5, 10], scene_diff: [{ facility_id: "F1", center: [8, 6] }] }], params: { T: 8 } });
const building = () => ({ version: "crowdturb-building-1", meta: { name: "测试", revision: 1 }, floors: [floor(), floor()], stair: { x_m: 24, lower_y_m: 12, upper_y_m: 19, width_m: 2 } });
test("建模修改隔离原始输入和楼层，保持声明当前值一致，不扩大范围", () => {
  const input = building(), before = structuredClone(input);
  const { scene } = layoutCommand(input, { type: "move", id: "facility:1:F1", delta: [1, 2] });
  assert.deepEqual(input, before); assert.deepEqual(scene.floors[0].geometry.facilities[0].center, [8, 6]);
  assert.deepEqual(scene.floors[1].geometry.facilities[0].center, [9, 8]);
  const d = scene.floors[1].variable_parameters[0]; assert.equal(d.current_value, 9); assert.deepEqual(d.allowed_range, [5, 10]); assert.deepEqual(d.scene_diff[0].center, [9, 8]);
});
test("复制生成稳定独立 ID，不复制比较权限，删除仅移除对应类型声明", () => {
  const input = building(); input.floors[0].exits[0].id = "F1";
  input.floors[0].variable_parameters.push({ type: "exit_width", target_id: "F1", current_value: 2 });
  let r = layoutCommand(input, { type: "copy", id: "facility:0:F1" });
  assert.equal(r.selected, "facility:0:F1_copy1"); assert.equal(r.scene.floors[0].variable_parameters.length, 2);
  r = layoutCommand(r.scene, { type: "delete", id: "facility:0:F1" });
  assert.equal(r.scene.floors[0].variable_parameters.length, 1); assert.equal(r.scene.floors[0].variable_parameters[0].type, "exit_width");
  assert.equal(r.scene.floors[1].geometry.facilities.length, 1);
});
test("画墙、矩形与出口遵循本地格式，拒绝空数值和上层外部出口", () => {
  let r = layoutCommand(building(), { type: "add", floor: 0, kind: "wall", a: [4, 4], b: [9, 4] });
  assert.equal(r.selected, "wall:0:W2"); assert.deepEqual(r.scene.floors[0].geometry.walls[1].a, [4, 4]);
  for (const kind of ["facility", "obstacle", "crowd", "passage"]) { const r = layoutCommand(building(), { type: "add", floor: 1, kind, a: [10, 10], b: [13, 12] }); assert.ok(r.selected.startsWith(kind + ":1:")); }
  r = layoutCommand(building(), { type: "add", floor: 0, kind: "exit", a: [47.8, 12], b: [47.8, 12] });
  assert.equal(r.scene.floors[0].exits[1].side, "E");
  assert.throws(() => layoutCommand(building(), { type: "add", floor: 1, kind: "exit", a: [2, 0], b: [2, 0] }), /一层/);
  assert.throws(() => layoutCommand(building(), { type: "edit", id: "facility:0:F1", values: { center: [NaN, 0] } }), /无效/);
});
test("模板清理旧图纸与来源，不产生人员轨迹或密度；原输入保持不变", () => {
  const input = building(); input.floorplan_sources = [{ id: "old" }]; input.applied_from = { run_id: "old" };
  const scene = blankBuilding(input); assert.equal(scene.floors[0].geometry.walls.length, 0); assert.equal(scene.floors[0].variable_parameters.length, 0);
  assert.equal(scene.floors[0].crowd.zones[0].count, 4); assert.equal(scene.floorplan_sources, undefined); assert.ok(input.applied_from);
  assert.equal(geometryDisplay(scene).trajectory, undefined); assert.equal(geometryDisplay(scene).walkable, undefined);
});
test("草稿恢复有格式门槛，旧墙线稳定归一，吸附保持米制", () => {
  const input = building(), a = normalizeLayout(input), b = normalizeLayout(a);
  assert.deepEqual(a, b); assert.deepEqual(snapPoint([1.24, 2.76], .5), [1, 3]);
  assert.deepEqual(snapPoint([1.24, 2.76], 0), [1.24, 2.76]);
  const storage = { getItem(key) { assert.equal(key, editorBackupKey); return JSON.stringify({ format: "studio-layout-draft-1", scene: input }); } };
  assert.deepEqual(readEditorBackup(storage).scene, input);
  assert.throws(() => readEditorBackup({ getItem: () => '{"format":"unknown"}' }), /不兼容/);
});
