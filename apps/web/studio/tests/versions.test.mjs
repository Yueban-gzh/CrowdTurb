import test from "node:test";
import assert from "node:assert/strict";
import { sameLayout, sceneChanges, versionState, makeDecision, readDecision, decisionKey } from "../src/versions.mjs";

const scene = () => ({ version: "crowdturb-building-1", meta: { revision: 1 }, stair: { width_m: 2 }, floors: [0, 1].map(() => ({ meta: { revision: 1, name: "层" }, geometry: { size: [20, 10], facilities: [{ id: "F1", center: [4, 5], width: 1 }] }, exits: [{ id: "E1", width: 3 }], crowd: { zones: [{ count: 2 }] }, params: { T: 8 } })) });
test("保存编号、来源记录和字段顺序不冒充布局变化，人员/几何/规则变化仍不同", () => {
  const a = scene(), b = structuredClone(a);
  b.meta.revision = 9; b.floors[0].meta.revision = 3; b.floors[0].meta.parent_revision = 2;
  b.applied_from = { run_id: "other" };
  b.stair = { ...b.stair }; assert.equal(sameLayout(a, b), true);
  b.floors[0].params.T = 9; assert.equal(sameLayout(a, b), false);
  b.floors[0].params.T = 8; b.floors[0].exits[0].width = 4; assert.equal(sameLayout(a, b), false);
  const renamed = structuredClone(a); renamed.meta.name = "新的场景名";
  assert.equal(sameLayout(a, renamed), false);
  assert.equal(sameLayout(a, null), false);
});
test("草稿撤销到已保存内容才显示保存编号，不套用场景修订号充当保存版本", () => {
  const a = scene(), b = structuredClone(a), run = { scene_revision: 99 };
  b.stair.width_m = 3;
  assert.match(versionState(b, b, a, run, "baseline").title, /未保存/);
  assert.match(versionState(a, a, a, run, "baseline").title, /V1.*待计算/);
  assert.match(versionState(a, null, null, run, "baseline").detail, /归档快照/);
  run.confirmed_scene_revision = 4;
  assert.match(versionState(a, null, null, run, "baseline").detail, /V4/);
  assert.match(versionState(a, null, null, run, "S0002").detail, /归档快照/);
});
test("修改摘要按楼层列出几何和计算人群变化", () => {
  const a = scene(), b = structuredClone(a);
  b.floors[1].geometry.facilities[0].center = [5, 5];
  b.floors[0].crowd.zones[0].count = 4;
  const changes = sceneChanges(a, b);
  assert.equal(changes.length, 2);
  assert.match(changes[0].label, /L1.*人数/);
  assert.match(changes[1].label, /L2.*中心/);
  assert.deepEqual(sceneChanges(a, a), []);
});
const bundle = () => ({ run: { run_id: "run-a" }, views: { baseline: { trajectory: { input_hash: "hash-a" } }, S0002: { trajectory: { input_hash: "hash-b" } } } });
test("选择记录携带双方身份、准确候选和真实保存版本，拒绝未运行方案", () => {
  const b = bundle(), record = makeDecision(b, "S0002", "S0002", "  取舍说明  ", 8, "2026-12-09T00:00:00Z");
  assert.equal(record.note, "取舍说明"); assert.equal(record.saved_revision, 8);
  assert.equal(record.selected_input_hash, "hash-b"); assert.equal(record.baseline_input_hash, "hash-a");
  assert.throws(() => makeDecision(b, "S0001", "S0002", "", 8), /真实结果/);
  assert.throws(() => makeDecision(b, "baseline", "S0001", "", 8), /真实结果/);
});
test("刷新恢复选择时隔离运行与输入，损坏或过期记录不能冒充当前判断", () => {
  const b = bundle(), record = makeDecision(b, "baseline", "S0002", "原方案", 3);
  const store = new Map([[decisionKey("run-a"), JSON.stringify(record)]]), storage = { getItem: (key) => store.get(key) || null };
  assert.deepEqual(readDecision(storage, b), record);
  const changed = bundle(); changed.views.S0002.trajectory.input_hash = "different";
  assert.equal(readDecision(storage, changed), null);
  changed.run.run_id = "other-run"; assert.equal(readDecision(storage, changed), null);
  store.set(decisionKey("run-a"), "{"); assert.throws(() => readDecision(storage, b));
});

test("版本对比在其他改动同时存在时仍列出洞口增删、移动与缩放", () => {
  const a = scene(), b = scene();
  const op = { id: "OP1", name: "天井", x: 3, y: 4, w: 2, h: 1 };
  a.floors[1].geometry.openings = [op];
  b.stair.width_m = 3;
  assert.ok(sceneChanges(a, b).some(r => r.label.includes("天井") && r.before === "楼板洞口"));
  assert.ok(sceneChanges(b, a).some(r => r.after === "已新增楼板洞口"));
  b.floors[1].geometry.openings = [{ ...op, x: 5, h: 3 }];
  assert.deepEqual(sceneChanges(a, b).filter(r => r.label.includes("天井")).map(r => [r.before, r.after, r.unit]),
    [["3 / 4", "5 / 4", "m"], ["2 / 1", "2 / 3", "m"]]);
});
