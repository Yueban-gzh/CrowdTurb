import test from "node:test";
import assert from "node:assert/strict";
import { angleDegrees, rotationDelta } from "../src/rotation.mjs";
import { layoutCommand, transformLayout } from "../src/layout-editor.mjs";

test("自由角度保留小数，整圈和负角正确归一，空输入不能冒充零", () => {
  assert.equal(angleDegrees("37.5"), 37.5); assert.equal(angleDegrees(-10), 350); assert.equal(angleDegrees(720), 0);
  assert.throws(() => angleDegrees(""), /有效角度/); assert.throws(() => angleDegrees(NaN), /有效角度/);
  const end = [Math.cos(37.5 * Math.PI / 180), Math.sin(37.5 * Math.PI / 180)];
  assert.ok(Math.abs(rotationDelta([0, 0], [1, 0], end, 0) - 37.5) < 1e-9);
  assert.equal(rotationDelta([0, 0], [1, 0], end, 15), 45);
});
test("设施可带任意方向添加和修改，绕自身中心旋转不移动另一层或扩大比较权限", () => {
  const floor = { geometry: { size: [48, 32], facilities: [], walls: [], obstacles: [], passages: [] }, exits: [], crowd: { zones: [] }, variable_parameters: [] };
  const s = { floors: [structuredClone(floor), structuredClone(floor)], stair: {} };
  const added = layoutCommand(s, { type: "add", floor: 0, kind: "facility", facilityKind: "info", a: [10, 20], b: [13, 22], rotation_deg: 22.5 });
  const moved = transformLayout(added.scene, added.selected, { rotation: 15 });
  assert.equal(moved.scene.floors[0].geometry.facilities[0].rotation_deg, 37.5);
  assert.deepEqual(moved.scene.floors[0].geometry.facilities[0].center, [11.5, 21]); assert.deepEqual(s.floors[0].geometry.facilities, []);
  assert.deepEqual(moved.scene.floors[1], s.floors[1]); assert.deepEqual(moved.scene.floors[0].variable_parameters, []);
});
