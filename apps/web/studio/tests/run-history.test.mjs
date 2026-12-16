import assert from "node:assert/strict";
import test from "node:test";
import { filterRuns, readTaskInput, taskInputSource, taskSummary, runStatus } from "../src/run-model.mjs";

const runs = [
  {run_id: "demo-a", status: "failed", error: {code: "task_cancelled"}, confirmed_scene_revision: 12},
  {run_id: "demo-b", status: "failed", error: {code: "resource_budget_exceeded"}},
  {run_id: "demo-c", status: "succeeded", retry_of: "demo-a", scene_name: "演示 910"},
  {run_id: "demo-d", status: "queued", baseline_run_id: "demo-c"},
];

test("task history distinguishes intentional cancellation from failure", () => {
  assert.equal(runStatus(runs[0]), "cancelled");
  assert.equal(taskSummary(runs[0]).stage, "已取消");
  assert.deepEqual(filterRuns(runs, "", "failed"), [runs[1]]);
  assert.deepEqual(filterRuns(runs, "v12", "cancelled"), [runs[0]]);
  const snapshot = { candidates: [{ status: "running" }, { status: "pending" }] };
  assert.deepEqual(taskSummary({ ...runs[0], progress: snapshot }).rows.map(r => r.label), ["已中止", "未执行"]);
});

test("record search matches scene, comparison and retry origins without reordering", () => {
  assert.deepEqual(filterRuns(runs, " DEMO-a ", ""), [runs[0], runs[2]]);
  assert.deepEqual(filterRuns(runs, "演示", "succeeded"), [runs[2]]);
  assert.deepEqual(filterRuns(runs, "demo-c", "queued"), [runs[3]]);
  assert.deepEqual(filterRuns(runs, "none", ""), []);
});

const comparison = { run_id: "compare", baseline_run_id: "source", confirmed_scene_revision: 6, status: "failed" };
const savedComparison = { ...comparison, candidate_revision: 11 };

test("failed and cancelled saved comparisons inspect the candidate that retry will use", async () => {
  const candidate = { meta: { revision: 11 } };
  for (const error of [{ code: "task_cancelled" }, { code: "resource_budget_exceeded" }]) {
    const job = { ...savedComparison, error }, input = taskInputSource(job);
    assert.equal(input.source, "原方案 V6 · 候选布局 V11");
    assert.equal(input.action, "检查候选布局 V11");
    const result = await readTaskInput(job, async path => {
      assert.equal(path, "/api/workbench/scene/confirmed/11");
      return { building: candidate };
    });
    assert.deepEqual(result, { scene: candidate, revision: 11 });
  }
});

test("missing, invalid or mismatched candidates never fall back to the baseline or latest layout", async () => {
  const calls = [];
  const unavailable = async path => { calls.push(path); throw new Error("候选已失效"); };
  for (const candidate_revision of [null, undefined, 0, -1, 1.5, "11", 2 ** 53]) {
    await assert.rejects(readTaskInput({ ...savedComparison, candidate_revision }, unavailable), /候选布局版本无效/);
  }
  assert.deepEqual(calls, []);
  await assert.rejects(readTaskInput(savedComparison, unavailable), /候选已失效/);
  assert.deepEqual(calls, ["/api/workbench/scene/confirmed/11"]);
  for (const building of [null, { meta: { revision: 6 } }])
    await assert.rejects(readTaskInput(savedComparison, async () => ({ building })), /候选布局 V11/);
});

test("parameter comparisons show the original targets and open their source layout or run snapshot", async () => {
  const passage = { type: "passage_width", target_id: "P1", floor_index: 0 };
  const job = { ...comparison, optimization: { parameter: passage, target_values: [1.8, 2] } };
  const input = taskInputSource(job);
  assert.equal(input.source, "输入布局 V6");
  assert.equal(input.parameter, "L1 · P1 · 通道净宽 · 目标 1.8、2 m");
  const source = { meta: { revision: 6 } };
  assert.deepEqual(await readTaskInput(job, async path => {
    assert.equal(path, "/api/workbench/scene/confirmed/6");
    return { building: source };
  }), { scene: source, revision: 6 });
  const rotation = { type: "facility_rotation", target_id: "F1", floor_index: 1 };
  const snapshot = { ...job, confirmed_scene_revision: null, optimization: { parameter: rotation, target_value: 0 } };
  assert.equal(taskInputSource(snapshot).parameter, "L2 · F1 · 旋转角度 · 目标 0 °");
  assert.deepEqual(await readTaskInput(snapshot, async path => {
    assert.equal(path, "/api/workbench/runs/compare");
    return { scene: source };
  }), { scene: source });
  const scan = { ...comparison, optimization: { parameter: { type: "stair_width" }, max_runs: 3 } };
  assert.equal(taskInputSource(scan).parameter, "连接楼梯 · 设计宽度 · 参数试验");
  assert.match(taskInputSource({ ...comparison, optimization: { parameter: passage, target_values: [null] } }).parameter, /目标值不可用/);
});
