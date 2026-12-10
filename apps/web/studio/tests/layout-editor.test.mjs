import test from "node:test";
import assert from "node:assert/strict";
import { blankBuilding, duplicateAt, editorBackupKey, geometryDisplay, layoutCommand, normalizeLayout, objectCenter, readEditorBackup, snapPoint, snapToObjects, transformLayout } from "../src/layout-editor.mjs";
import { facilityCatalog, facilityPlacement } from "../src/facility-catalog.mjs";
const floor = () => ({ version: "0.3", meta: { name: "楼层" }, geometry: { size: [48, 32], resolution: .6, walls: [[0, 0, 1, 1]], obstacles: [], facilities: [{ id: "F1", name: "设施", center: [8, 6], length: 2, width: 1, rotation_deg: 0, movable: true, resizable: false }], passages: [] }, exits: [{ id: "E1", name: "出口", side: "S", offset: 8, width: 2 }], crowd: { zones: [{ id: "Z1", name: "人群", polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], count: 4 }] }, variable_parameters: [{ name: "X", type: "facility_center_x", target_id: "F1", current_value: 8, allowed_range: [5, 10], scene_diff: [{ facility_id: "F1", center: [8, 6] }] }], params: { T: 8 } });
const building = () => ({ version: "crowdturb-building-1", meta: { name: "测试", revision: 1 }, floors: [floor(), floor()], stair: { x_m: 24, lower_y_m: 12, upper_y_m: 19, width_m: 2 } });

test("设施目录以原 kind 字段保存，自动名分楼层唯一，既有声明不变", () => {
  let scene = blankBuilding(building());
  for (const preset of facilityCatalog) {
    const r = layoutCommand(scene, { type: "add", floor: 0, kind: "facility", facilityKind: preset.kind, ...facilityPlacement(preset.kind, [12, 24]) });
    const f = r.scene.floors[0].geometry.facilities.at(-1);
    assert.equal(f.name, `${preset.label} 1`); assert.equal(f.kind, preset.kind); assert.equal(f.effect, "block");
    assert.deepEqual([f.length, f.width], [preset.length, preset.width]); scene = r.scene;
  }
  const next = layoutCommand(scene, { type: "add", floor: 0, kind: "facility", facilityKind: "info", ...facilityPlacement("info", [18, 24]) });
  assert.equal(next.scene.floors[0].geometry.facilities.at(-1).name, "服务台 2");
  assert.equal(next.scene.floors[1].geometry.facilities.length, 0); assert.deepEqual(next.scene.floors[0].variable_parameters, []);
});

test("换设施类型保留命名、几何、允许区域和身份，拒绝未知类型与越界放置", () => {
  const s = building(), original = structuredClone(s); s.floors[0].geometry.facilities[0].allowed_region = [[5, 3], [12, 3], [12, 10], [5, 10]];
  const r = layoutCommand(s, { type: "edit", id: "facility:0:F1", values: { kind: "bench" } });
  const expected = { ...s.floors[0].geometry.facilities[0], kind: "bench" };
  assert.deepEqual(r.scene.floors[0].geometry.facilities[0], expected); assert.deepEqual(s.floors[1], original.floors[1]);
  assert.throws(() => layoutCommand(s, { type: "edit", id: "facility:0:F1", values: { kind: "made-up" } }), /设施类型/);
  assert.throws(() => layoutCommand(s, { type: "add", floor: 0, kind: "facility", facilityKind: "info", ...facilityPlacement("info", [0, 0]) }), /超出本层边界/);
});

test("重命名与连续复制不冲突且不重命名已有设施", () => {
  const s = building(); const a = layoutCommand(s, { type: "copy", id: "facility:0:F1" });
  const b = layoutCommand(a.scene, { type: "copy", id: "facility:0:F1" });
  assert.equal(b.scene.floors[0].geometry.facilities[0].name, "设施");
  assert.equal(b.scene.floors[0].geometry.facilities[1].name, "设施 副本");
  assert.equal(b.scene.floors[0].geometry.facilities[2].name, "设施 副本 2");
});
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
test("三维平面变换保持楼层和原输入，旋转绕对象中心并同步声明", () => {
  const input = building(), before = structuredClone(input);
  const moved = transformLayout(input, "facility:1:F1", { delta: [1, -.5] });
  assert.deepEqual(moved.scene.floors[1].geometry.facilities[0].center, [9, 5.5]);
  const rotated = transformLayout(moved.scene, "facility:1:F1", { rotation: 15 });
  assert.equal(rotated.scene.floors[1].geometry.facilities[0].rotation_deg, 15);
  assert.deepEqual(input, before);
  const wall = transformLayout(input, "wall:0:W1", { rotation: 90 }).scene.floors[0].geometry.walls[0];
  assert.deepEqual(wall.a, [1, 0]); assert.deepEqual(wall.b, [0, 1]);
});
test("复制在指定位置一次形成独立布局，原对象不移动", () => {
  const r = duplicateAt(building(), "facility:0:F1", [12, 10]);
  assert.deepEqual(objectCenter(r.scene, r.selected), [12, 10]);
  assert.deepEqual(objectCenter(r.scene, "facility:0:F1"), [8, 6]);
  assert.equal(r.scene.floors[0].variable_parameters.length, 1);
});
test("对象端点吸附尊重楼层及排除的对象，方向受原格式约束", () => {
  const s = normalizeLayout(building());
  assert.deepEqual(snapToObjects(s, 0, [.98, 1.02], .5, .1).point, [1, 1]);
  assert.equal(snapToObjects(s, 0, [.49, .51], .5, .1, "wall:0:W1").aligned, false);
  assert.throws(() => transformLayout(s, "exit:0:E1", { rotation: 15 }), /方向/);
});
