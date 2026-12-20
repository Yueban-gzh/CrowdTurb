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

test("复核可并列最快，综合建议只使用报告确认的候选", () => {
  const group = { [ORIGINAL_PLAN]: plan(0, 55, 70), a: plan(0, 49, 60), b: plan(0, 50, 60) };
  const result = compareObjectives([group, group], { eligible: ["a"] });
  assert.deepEqual(result.preferred, ["a"]);
  assert.deepEqual(result.fastest, ["a", "b"]);
});
