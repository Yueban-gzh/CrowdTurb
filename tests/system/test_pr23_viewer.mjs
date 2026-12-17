// PR #23 behavior now exercised through Studio's production adapters and selectors.
import test from "node:test";
import assert from "node:assert/strict";
import { adaptTrajectory, trajectoryToField } from "../../apps/web/studio/src/adapters.js";
import { frameAt, countsAt, isComparable } from "../../apps/web/studio/src/model.mjs";
import { inspectObject, hotspotAt } from "../../apps/web/studio/src/inspection.mjs";
import { cellLocation } from "../../apps/web/studio/src/analysis-model.mjs";

const grid = { nx: 3, ny: 5, origin: [0, 0], dx: 1, dy: 1 };
const scene = { grid, walkable: Array.from({length: 5}, () => [true, true, true]),
  building: { floors: [{row: 0, rows: 2}, {row: 3, rows: 2}],
    stair: {row: 2, rows: 1, lower_y_m: 1, upper_y_m: 0} } };
const person = (agent_id, y) => ({ agent_id, position_m: [1.5, y], velocity_mps: [y, 0] });
const trajectory = { source: "fixture", result_id: "baseline", input_hash: "input",
  initial_state_hash: "start", behavior_hash: "behavior", model_sha256: "model",
  population_mode: "fixed", simulation_settings: { dt_s: 0.1 },
  frames: [{time_s: 0, agents: [person("a", .5), person("b", 4.5)]},
    {time_s: 10, agents: [person("b", .5)]}, {time_s: 20, agents: []}],
  exit_events: [{agent_id: "a", time_s: 9, exit_id: "E1"}, {agent_id: "b", time_s: 20, exit_id: "E1"}] };
const view = {scene, trajectory, analysis: {grid, source: "fixture", derived_from: "baseline",
  input_hash: "input", time_range_s: [0,20], hotspots: [0,10].map(t => ({
    ix: 1, iy: 4, source: "fixture", status: "normal", start_time_s: t,
    end_time_s: t + 2, observed_duration_s: 2, peak_density: 3 }))}};
test("outer rows align velocity with density", () => {
  const f = trajectoryToField(adaptTrajectory(trajectory), scene).frames[0];
  for (const row of [0,4]) {
    assert.equal(f.density[row][1], 1);
    assert.deepEqual(f.velocity[row][1], [row + .5, 0]);
  }
});
test("floor and landing labels use physical locations", () => {
  assert.deepEqual([0,2,4].map(y => cellLocation(scene,1,y).zone), ["lower","stair","upper"]);
  assert.equal(cellLocation(scene,1,4).localY, 1.5);
});
test("floor counts follow displayed identities", () => {
  assert.deepEqual(countsAt(trajectory,scene,0).split, [1,1,0]);
  assert.deepEqual(countsAt(trajectory,scene,10).split, [1,0,0]);
});
test("hold preceding frame until the next exact timestamp", () => {
  assert.deepEqual([9.99,10,19.99,20].map(t => frameAt(trajectory,t).time_s), [0,10,10,20]);
});
test("hotspots respect the selected time interval", () => {
  assert.equal(hotspotAt(view,1,4,5), undefined);
  assert.equal(hotspotAt(view,1,4,11).start_time_s, 10);
});
test("hotspot selection excludes adjacent cells", () => {
  assert.equal(hotspotAt(view,1,4,1).ix, 1);
  assert.equal(hotspotAt(view,2,4,1), undefined);
});
test("exit inspection includes the final event exactly once", () => {
  const stats = inspectObject(view,{kind:"exit",source:{id:"E1"}});
  assert.deepEqual(stats.segments.map(s => s.count), [1,1]);
  assert.equal(inspectObject(view,{kind:"exit",source:{id:"E2"}}).total, 0);
});
test("stair inspection counts the descending person", () => {
  assert.deepEqual(inspectObject(view,{kind:"stair"}), {total:1, up:0, down:1, round:0});
});
test("comparison requires equal starting conditions", () => {
  assert.ok(isComparable(trajectory, structuredClone(trajectory)));
  assert.ok(!isComparable(trajectory,{...trajectory,initial_state_hash:"other"}));
});
test("exact exit events take precedence between samples", () => {
  assert.deepEqual(countsAt(trajectory,scene,9), {sampleTime:0, split:[0,1,0], present:1, exited:1});
});
