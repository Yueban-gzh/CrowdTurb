import test from "node:test";
import assert from "node:assert/strict";
import { editableParameters, editObject, refreshFloorParameters } from "../src/editing.mjs";
import { candidateScene, objectsFor } from "../src/model.mjs";

function scene() {
  const parameter = (type, target_id, allowed_range, current_value) => ({ type, target_id, allowed_range, current_value, scene_diff: [] });
  const floor = { geometry: { facilities: [{ id: "F1", center: [4, 5], length: 2, width: 1, rotation_deg: 0, movable: true }, { id: "F2", center: [1, 2], movable: false }], passages: [{ id: "P1", width: 3, width_limits: [2, 4], envelope_width: 5, adjustable: true }] }, exits: [{ id: "E1", width: 3, offset: 4 }], variable_parameters: [parameter("exit_width", "E1", [2, 5], 3), parameter("passage_width", "P1", [2, 4], 3), parameter("facility_center_x", "F1", [3, 7], 4), parameter("facility_center_y", "F1", [4, 7], 5), parameter("facility_rotation", "F1", [0, 90], 0)] };
  refreshFloorParameters(floor);
  return { stair: { width_m: 2 }, floors: [structuredClone(floor), structuredClone(floor)] };
}
const object = (s, id) => objectsFor(s).find((o) => o.id === id);
test("只开放对应楼层已声明且有权限的字段", () => {
  const s = scene();
  assert.deepEqual(editableParameters(s, object(s, "facility:0:F1")).map((f) => f.type), ["facility_center_x", "facility_center_y", "facility_rotation"]);
  assert.deepEqual(editableParameters(s, object(s, "facility:0:F2")), []);
  s.floors[0].geometry.facilities[0].movable = false;
  assert.throws(() => editObject(s, "facility:0:F1", { facility_center_x: 5 }), /没有已声明/);
  s.floors[0].geometry.passages[0].adjustable = false;
  assert.throws(() => editObject(s, "passage:0:P1", { passage_width: 3 }), /没有已声明/);
});
test("越界、空值、非有限值、无声明参数均拒绝且不改变输入", () => {
  const s = scene(), before = JSON.stringify(s);
  for (const v of ["", " ", "NaN", "Infinity", null, true, 1, 6]) assert.throws(() => editObject(s, "exit:0:E1", { exit_width: v }), /需要在/);
  assert.throws(() => editObject(s, "facility:0:F1", { facility_width: 3 }), /没有调整权限/);
  assert.equal(JSON.stringify(s), before);
});
test("两层相同 ID 独立，开口起点与其他几何保持，声明与差异同步", () => {
  const s = scene(), changed = editObject(s, "exit:0:E1", { exit_width: "4.5" });
  assert.equal(s.floors[0].exits[0].width, 3);
  assert.equal(changed.floors[0].exits[0].width, 4.5);
  assert.equal(changed.floors[0].exits[0].offset, 4);
  assert.deepEqual(changed.floors[1], s.floors[1]);
  assert.equal(changed.floors[0].variable_parameters[0].current_value, 4.5);
  assert.deepEqual(changed.floors[0].variable_parameters[0].scene_diff, [{ exit_id: "E1", width: 4.5 }]);
});
test("同时移动两轴时所有位置声明刷新到同一最终中心，保留尺寸", () => {
  const s = editObject(scene(), "facility:1:F1", { facility_center_x: 6, facility_center_y: 7 });
  assert.deepEqual(s.floors[1].geometry.facilities[0].center, [6, 7]);
  for (const d of s.floors[1].variable_parameters.filter((d) => d.type.startsWith("facility_center"))) assert.deepEqual(d.scene_diff, [{ facility_id: "F1", center: [6, 7] }]);
  assert.equal(s.floors[1].geometry.facilities[0].length, 2);
});
test("通道保留硬范围，360 度按 A 规则规范化并重新检查声明", () => {
  const s = scene();
  s.floors[0].variable_parameters[1].allowed_range = [1, 6];
  assert.throws(() => editObject(s, "passage:0:P1", { passage_width: 4.5 }), /2～4/);
  const p = s.floors[0].variable_parameters[4]; p.allowed_range = [0, 360];
  assert.equal(editObject(s, "facility:0:F1", { facility_rotation: 360 }).floors[0].geometry.facilities[0].rotation_deg, 0);
  p.allowed_range = [90, 360];
  assert.throws(() => editObject(s, "facility:0:F1", { facility_rotation: 360 }), /0° 不在/);
});
test("打开已计算的楼层候选时更新声明，后续保存不会携带原方案的旧参数", () => {
  const s = candidateScene(scene(), { changes: [{ floor_index: 0, facility_id: "F1", center: [6, 7] }, { floor_index: 0, passage_id: "P1", width: 4 }] });
  assert.equal(s.floors[0].variable_parameters[1].current_value, 4);
  assert.equal(s.floors[0].variable_parameters[2].current_value, 6);
  assert.deepEqual(s.floors[0].variable_parameters[3].scene_diff, [{ facility_id: "F1", center: [6, 7] }]);
});
