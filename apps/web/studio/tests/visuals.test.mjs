import test from "node:test";
import assert from "node:assert/strict";
import { layoutAnnotations, overlaps, densityHex } from "../src/visuals.mjs";

const label = (id, priority, x, y, width = 90, height = 30) => ({
  id,
  priority,
  anchorX: x,
  anchorY: y,
  width,
  height,
});
test("拥挤的标签先保留选中对象，互不重叠且不超出视口", () => {
  const items = layoutAnnotations(
    [
      label("exit", 30, 140, 100),
      label("floor", 20, 140, 100),
      label("selected", 100, 140, 100),
    ],
    300,
    200,
    [],
    2,
  );
  assert.equal(items[0].id, "selected");
  assert.equal(items.length, 2);
  assert.equal(overlaps(items[0], items[1], 4), false);
  for (const p of items) {
    assert.ok(p.x >= 8 && p.y >= 8);
    assert.ok(p.x + p.width <= 292 && p.y + p.height <= 192);
  }
});
test("标签避开工具区，世界锚点在屏幕外时不贴边伪装位置", () => {
  const blocked = [{ x: 100, y: 20, width: 180, height: 100 }];
  const items = layoutAnnotations(
    [label("offscreen", 120, -20, 100), label("stairs", 100, 150, 90)],
    320,
    220,
    blocked,
    4,
  );
  assert.equal(
    items.some((p) => p.id === "offscreen"),
    false,
  );
  assert.equal(items.length, 1);
  assert.equal(overlaps(items[0], blocked[0], 4), false);
});
test("放不下的低优先级标签隐藏，不强行覆盖选中标签", () => {
  const items = layoutAnnotations(
    [
      label("selected", 100, 70, 45, 110, 35),
      label("other", 10, 70, 45, 110, 35),
    ],
    150,
    90,
    [],
    6,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "selected");
});
test("密度色阶随扩散密度连续变化，2 以上保持同一上限颜色", () => {
  const colors = [0, 0.5, 1, 1.5, 2].map((value) => densityHex(value));
  assert.equal(new Set(colors).size, colors.length);
  assert.equal(densityHex(2), densityHex(10));
  assert.equal(densityHex(-1), densityHex(0));
});
