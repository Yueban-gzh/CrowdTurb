import assert from "node:assert/strict";
import test from "node:test";
import { compareObjectives, ORIGINAL_PLAN } from "../src/recommendation.mjs";

const plan = (remaining, complete, congestion) => ({ remaining, complete, congestion });

test("有两种取舍时保留两项建议，去掉每组都被另一候选比下去的方案", () => {
  const one = { [ORIGINAL_PLAN]: plan(0, 90, 100), balanced: plan(0, 80, 70), quick: plan(0, 75, 90), dominated: plan(0, 85, 75) };
  const two = { [ORIGINAL_PLAN]: plan(0, 92, 101), balanced: plan(0, 83, 75), quick: plan(0, 71, 94), dominated: plan(0, 86, 76) };
  const result = compareObjectives([one, two], { eligible: ["balanced", "quick", "dominated"] });
  assert.deepEqual(result.preferred, ["balanced", "quick"]);
  assert.deepEqual(result.fastest, ["quick"]);
  assert.deepEqual(result.lowestCongestion, ["balanced"]);
});

test("短窗只能比较已观察到的结果，拥堵变差的候选可标最快但不进本次建议", () => {
  const group = { [ORIGINAL_PLAN]: plan(8, null, 30), fewer: plan(3, null, 22), quickest: plan(0, 40, 45) };
  assert.deepEqual(compareObjectives([group]), {
    preferred: ["fewer"], fewestRemaining: ["quickest"], fastest: ["quickest"], lowestCongestion: ["fewer"],
  });
});

test("接近的时间保留并列，缺少未加载的完成用时不会提前给建议", () => {
  const group = { [ORIGINAL_PLAN]: plan(0, 55, 70), a: plan(0, 49, 60), b: plan(0, 50, 60) };
  assert.deepEqual(compareObjectives([group]).preferred, ["a", "b"]);
  assert.deepEqual(compareObjectives([group]).fastest, ["a", "b"]);
  assert.deepEqual(compareObjectives([group], { timingReady: false }).preferred, []);
});
