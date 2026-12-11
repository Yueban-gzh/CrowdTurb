import test from "node:test";
import assert from "node:assert/strict";
import { messageProblems, collectProblems } from "../src/problems.mjs";

function scene() {
  const floor = { geometry: { walls: [], facilities: [{ id: "F1", name: "服务台", center: [10, 20] }], obstacles: [], passages: [] }, exits: [], crowd: { zones: [{ id: "Z1", name: "人群区", count: 2 }] }, variable_parameters: [{ name: "横坐标", type: "facility_center_x", target_id: "F1", current_value: 10, allowed_range: [8, 9], unit: "m" }], params: { T: 8 } };
  return { meta: { name: "测试" }, floors: [structuredClone(floor), structuredClone(floor)], stair: {} };
}

test("重新分布与拥堵提示属于当前草稿警告，不冒充布局失败，旧提示在重查时消失", () => {
  const check = { state: "valid", problems: [{ level: "warning", msg: "二楼检查提示：初始人员分布区 Z1『人群区』有 2 个格子被设施占用；保持 2 人，在剩余空间生成起点。" }] };
  const warnings = collectProblems(scene(), check);
  assert.equal(warnings.length, 1); assert.equal(warnings[0].level, "warning");
  assert.equal(warnings[0].title, "初始分布区已避开设施"); assert.deepEqual(warnings[0].targets, ["crowd:1:Z1"]);
  assert.deepEqual(collectProblems(scene(), { state: "pending" }), []);
  const problem = messageProblems(scene(), "初始人员分布区无法按当前摆放方法放置 20 人：不会自动减人。")[0];
  assert.equal(problem.action, "scenario"); assert.match(problem.advice, /扩大或移动/);
});
test("现有错误按条拆分，已知楼层只关联该层稳定对象，不把同名对象跨层误定位", () => {
  const issues = messageProblems(scene(), "二楼场景校验失败：设施 F1『服务台』 超出场地边界；人群区 Z1『人群区』无法到达楼梯");
  assert.equal(issues.length, 2); assert.deepEqual(issues[0].targets, ["facility:1:F1"]); assert.equal(issues[0].floor, 1);
  assert.ok(issues[1].targets.includes("crowd:1:Z1")); assert.ok(issues[1].targets.includes("stair"));
  assert.deepEqual(messageProblems(scene(), "设施『服务台』超出场地边界")[0].targets, []);
});
test("声明错误解释范围与实际值，不修改场景或擅自扩大比较范围", () => {
  const s = scene(), before = structuredClone(s);
  const issue = messageProblems(s, "二楼场景校验失败：可变参数『横坐标』 的 current_value 超出 allowed_range")[0];
  assert.match(issue.title, /比较范围/); assert.match(issue.advice, /当前 10.*8～9/); assert.deepEqual(issue.targets, ["facility:1:F1"]); assert.deepEqual(s, before);
});
test("网络失败不是几何无效，重新等待检查时不继承旧错误", () => {
  const s = scene();
  const unavailable = collectProblems(s, { state: "unavailable", message: "Failed to fetch" });
  assert.equal(unavailable.length, 1); assert.equal(unavailable[0].level, "service"); assert.match(unavailable[0].reason, /不能据此认定布局有错/);
  assert.deepEqual(collectProblems(s, { state: "pending", message: "旧错误" }), []);
});
test("候选跳过、警告与任务失败各自带来源，未执行不伪装成零指标", () => {
  const s = scene();
  const items = collectProblems(s, { state: "valid" }, { rows: [{ candidate_id: "D1", status: "over_budget", reasons: ["旋转额度为0"] }, { candidate_id: "D2", status: "improved" }], archiveWarnings: [{ level: "warning", msg: "设施 F1 在0.6米栅格上不可见" }], runtimeError: "模型读取失败" });
  assert.equal(items.filter((i) => i.level === "candidate").length, 1); assert.equal(items.filter((i) => i.level === "warning").length, 1); assert.equal(items.filter((i) => i.level === "service").length, 1);
  assert.equal(items.find((i) => i.level === "candidate").raw, "旋转额度为0"); assert.equal("metrics" in items[0], false);
});
test("未完成输入与超限归到明确修正入口，无需伪造通过的几何结论", () => {
  const s = scene(); s.floors[0].crowd.zones[0].count = 1.5;
  const items = collectProblems(s, { state: "idle" }, { fields: [{ id: "facility:0:F1", name: "服务台", error: "请填写有效数值" }] });
  assert.equal(items.length, 2); assert.equal(items[0].action, "scenario"); assert.deepEqual(items[1].targets, ["facility:0:F1"]);
});
test("一般界面失败仍能在清单找到，不能因为几何通过而隐藏，也不重复列出相同任务错误", () => {
  const items = collectProblems(scene(), { state: "valid" }, { interfaceError: "无法恢复布局版本：服务暂不可用" });
  assert.equal(items.length, 1); assert.equal(items[0].source, "上次界面操作"); assert.match(items[0].raw, /无法恢复布局版本/);
  assert.equal(collectProblems(scene(), { state: "valid" }, { runtimeError: "模型错误", interfaceError: "模型错误" }).length, 1);
});
test("资源预检受限归为服务预算，不要求用户把人数减回旧上限", () => {
  const s = scene(); s.floors[0].crowd.zones[0].count = 1000000;
  const items = collectProblems(s, { state: "unavailable", errorCode: "resource_budget_exceeded", message: "人员交互工作空间超过当前预算" });
  assert.equal(items.length, 1);
  assert.equal(items[0].level, "service");
  assert.match(items[0].title, /资源预算/);
  assert.match(items[0].advice, /人数保留/);
});
