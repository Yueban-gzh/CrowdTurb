import test from "node:test";
import assert from "node:assert/strict";
import {
  timing,
  countsAt,
  frameAt,
  candidateScene,
  isComparable,
  objectsFor,
  populationZones,
  populationAllocationPreview,
  setPopulationZoneCount,
} from "../src/model.mjs";

const agent = (id, y = 1) => ({
  agent_id: id,
  position_m: [1, y],
  velocity_mps: [0, 0],
});
const trace = () => ({
  population_mode: "fixed_closed",
  initial_state_hash: "a",
  behavior_hash: "b",
  model_sha256: "c",
  simulation_settings: { dt_s: 1, seed: 3 },
  exit_ids: ["E1"],
  frames: [
    { time_s: 0, agents: [agent("a"), agent("b", 9)] },
    { time_s: 1, agents: [agent("a"), agent("b", 9)] },
    { time_s: 2, agents: [agent("b", 9)] },
    { time_s: 3, agents: [] },
  ],
  exit_events: [
    { agent_id: "a", exit_id: "E1", time_s: 1.25 },
    { agent_id: "b", exit_id: "E1", time_s: 2.5 },
  ],
});
const scene = {
  grid: { dy: 1 },
  building: { floors: [{ row: 0 }, { row: 8 }], stair: { row: 4, rows: 2 } },
};
test("精确退出时间与 T90 取事件，不取末帧或线性插值", () => {
  const t = timing(trace());
  assert.equal(t.complete, 2.5);
  assert.equal(t.t90, 2.5);
  assert.equal(t.horizon, 3);
});
test("未完成时不把观测时长当成完成时间", () => {
  const t = trace();
  t.exit_events.pop();
  t.frames.at(-1).agents = [agent("b", 9)];
  assert.equal(timing(t).complete, null);
  assert.equal(timing(t).t90, null);
});
test("重复或与帧矛盾的退出事件拒绝生成指标", () => {
  const t = trace();
  t.exit_events[1].agent_id = "a";
  assert.throws(() => timing(t), /不完整/);
});
test("两个保存帧之间按精确退出事件核对人数，分层合计守恒", () => {
  const c = countsAt(trace(), scene, 1.5);
  assert.equal(c.present, 1);
  assert.equal(c.exited, 1);
  assert.deepEqual(c.split, [0, 1, 0]);
  assert.equal(c.sampleTime, 1);
  assert.equal(frameAt(trace(), 1.5).time_s, 1);
});
test("空人群没有伪造的完成时间", () => {
  const t = trace();
  t.frames.forEach((f) => (f.agents = []));
  t.exit_events = [];
  assert.equal(timing(t).complete, null);
  assert.equal(timing(t).t90, null);
});
test("少人数按比例分配且不向 A 发送 count=0，模板仍可恢复", () => {
  const zones = [
    { id: "a", count: 2 },
    { id: "b", count: 3 },
    { id: "c", count: 5 },
  ];
  assert.deepEqual(populationZones(zones, 2), [
    { id: "b", count: 1 },
    { id: "c", count: 1 },
  ]);
  assert.deepEqual(populationZones(zones, 0), []);
  assert.deepEqual(populationZones(zones, 10), zones);
  assert.equal(zones[0].count, 2);
});
test("人数预览显示每个区域的分配和暂停区域，不改变原模板", () => {
  const zones = [{ id: "a", name: "入口区", count: 2 }, { id: "b", name: "大厅区", count: 8 }];
  assert.deepEqual(populationAllocationPreview(zones, 3).map(({ id, count }) => ({ id, count })), [
    { id: "a", count: 1 }, { id: "b", count: 2 },
  ]);
  assert.deepEqual(populationAllocationPreview(zones, 0).map(({ id, count }) => ({ id, count })), [
    { id: "a", count: 0 }, { id: "b", count: 0 },
  ]);
  assert.deepEqual(zones.map((zone) => zone.count), [2, 8]);
});
test("单区人数可直接修改或恢复暂停区，其他暂停区保持暂停", () => {
  const templates = [{ id: "a", count: 4 }, { id: "b", count: 6 }, { id: "c", count: 2 }];
  assert.deepEqual(setPopulationZoneCount(templates, [{ id: "a", count: 3 }], "b", 7), [
    { id: "a", count: 3 }, { id: "b", count: 7 },
  ]);
  assert.deepEqual(setPopulationZoneCount(templates, [], "c", 2), [{ id: "c", count: 2 }]);
  assert.throws(() => setPopulationZoneCount(templates, [], "c", 0), /正整数/);
  assert.equal(setPopulationZoneCount(templates, [], "c", 501)[0].count, 501);
});
test("公平比较不受设置字段顺序影响，但行为和模型不同会拒绝", () => {
  const a = trace(),
    b = trace();
  b.simulation_settings = { seed: 3, dt_s: 1 };
  assert.equal(isComparable(a, b), true);
  b.behavior_hash = "other";
  assert.equal(isComparable(a, b), false);
});
test("候选补丁保留原场景，对象 ID 在楼层间独立", () => {
  const floor = {
    geometry: { walls: [], facilities: [], obstacles: [], passages: [] },
    exits: [{ id: "E1", width: 2 }],
    crowd: { zones: [] },
  };
  const a = {
    stair: { width_m: 2 },
    floors: [structuredClone(floor), structuredClone(floor)],
  };
  const b = candidateScene(a, {
    changes: [
      { stair_width_m: 1 },
      { floor_index: 0, exit_id: "E1", width: 3 },
    ],
  });
  assert.equal(a.stair.width_m, 2);
  assert.equal(a.floors[0].exits[0].width, 2);
  assert.equal(b.stair.width_m, 1);
  assert.equal(b.floors[0].exits[0].width, 3);
  const ids = objectsFor(a).map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length);
});
