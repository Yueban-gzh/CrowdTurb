import test from "node:test";
import assert from "node:assert/strict";
import { defaultLimits, executionProblems, runParameters, optimizationRequest, runSummary, taskRows, taskSummary } from "../src/run-model.mjs";

function scene() {
  const floor = { meta: { name: "楼层" }, geometry: { facilities: [{ id: "F1", name: "台", center: [4, 5], movable: true }], passages: [{ id: "P1", name: "道", width: 3, adjustable: true, width_limits: [2, 4], envelope_width: 5 }] }, exits: [{ id: "E1", width: 2 }], crowd: { zones: [{ count: 2 }, { count: 3 }] }, params: { T: 8 }, variable_parameters: [{ type: "facility_center_x", target_id: "F1", allowed_range: [3, 7] }, { type: "passage_width", target_id: "P1", allowed_range: [2, 4] }] };
  return { stair: { width_m: 2 }, floors: [structuredClone(floor), structuredClone(floor)] };
}
test("比较参数从现有声明和权限生成，同名对象按楼层区分", () => {
  const s = scene(), options = runParameters(s);
  assert.equal(options.length, 5); assert.equal(new Set(options.map((o) => o.id)).size, 5);
  assert.equal(options[0].parameter.type, "stair_width");
  const upper = options.find((o) => o.parameter.floor_index === 1 && o.parameter.type === "facility_center_x");
  assert.deepEqual(optimizationRequest(s, upper.id, "2", defaultLimits), { parameter: upper.parameter, max_runs: 2, limits: defaultLimits });
  s.floors[1].geometry.facilities[0].movable = false;
  assert.throws(() => optimizationRequest(s, upper.id, 2, defaultLimits), /不可用/);
});
test("数量和额度必须明确有效，不把空白当 0，不省略其余服务额度", () => {
  for (const count of ["", " ", 0, 7, 1.5, Infinity, null]) assert.throws(() => optimizationRequest(scene(), "stair_width", count, defaultLimits), /1～6/);
  for (const value of ["", " ", -1, Infinity, null]) assert.throws(() => optimizationRequest(scene(), "stair_width", 1, { ...defaultLimits, stair_expansion_m: value }), /不能留空/);
  const request = optimizationRequest(scene(), "stair_width", "6", { ...defaultLimits, stair_expansion_m: "0" });
  assert.equal(request.limits.stair_expansion_m, 0); assert.equal(Object.keys(request.limits).length, 5);
});
test("输入摘要来自实际场景，各层人数和总人数一致", () => {
  assert.deepEqual(runSummary(scene()), { counts: [5, 5], total: 10, duration: 8 });
});

test("在提交任务前检查双层总人数和真实求解时长上限，边界值可运行且不改输入", () => {
  const s = scene(); s.floors.forEach((f) => { f.crowd.zones = [{ count: 60 }]; f.params.T = 128; });
  assert.deepEqual(executionProblems(s), []); assert.ok(optimizationRequest(s, "stair_width", 1, defaultLimits));
  s.floors[1].crowd.zones[0].count = 61; s.floors[0].params.T = 129;
  const before = structuredClone(s), issues = executionProblems(s);
  assert.equal(issues.length, 2); assert.match(issues[0], /合计 121 人.*120 人/); assert.match(issues[1], /129 秒.*128 秒/);
  assert.throws(() => optimizationRequest(s, "stair_width", 1, defaultLimits), /前往|人群页/);
  assert.deepEqual(s, before);
});
test("开始次数、完成次数与执行上限分别展示，预算外候选不计完成", () => {
  const job = { status: "running", progress: { stage: "candidates", attempts: 2, max_runs: 3, candidates: [{ candidate_id: "D1", status: "evaluated" }, { candidate_id: "D2", status: "running" }, { candidate_id: "D3", status: "over_budget", reasons: ["超过额度"] }] } };
  const summary = taskSummary(job);
  assert.equal(summary.attempts, 2); assert.equal(summary.completed, 1); assert.equal(summary.limit, 3);
  assert.equal(summary.rows[2].label, "超出修改额度");
  assert.equal(taskSummary({ status: "running", progress: { stage: "complete" } }).stage, "保存计算结果");
});
test("最终候选状态替换中间状态，旧记录不编造进度", () => {
  const job = { status: "succeeded", comparison: { candidates: [{ candidate_id: "D1", status: "tradeoff", metrics: {} }, { candidate_id: "D2", status: "pending", reasons: ["达到次数"] }] }, progress: { candidates: [{ candidate_id: "D1", status: "running" }] } };
  assert.equal(taskRows(job)[0].label, "已完成 · 存在取舍");
  assert.equal(taskSummary(job).completed, 1);
  assert.equal(taskRows(job)[1].label, "未执行");
  const incomparable = { status: "succeeded", views: ["baseline", "D3"], comparison: { candidates: [{ candidate_id: "D3", status: "incomparable", metrics: null }] } };
  assert.equal(taskSummary(incomparable).completed, 1);
  assert.equal(taskSummary({ status: "succeeded" }).attempts, null);
  assert.deepEqual(taskRows({ status: "succeeded" }), []);
});
