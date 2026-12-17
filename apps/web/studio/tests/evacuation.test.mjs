import test from "node:test";
import assert from "node:assert/strict";
import { lowMotion, sampleLive, extendedScene } from "../src/evacuation.mjs";
import { mergeWallSegments, addSuggestedWalls } from "../src/floorplan.mjs";

const frame = (time_s, ...positions) => ({ time_s, agents: positions.map((x, i) =>
  ({ agent_id: String(i), position_m: [x, 0] })) });

test("short observations are inconclusive, completed evacuations have no stragglers", () => {
  assert.equal(lowMotion([frame(0, 1), frame(10, 1)]), null);
  assert.deepEqual(lowMotion([frame(0, 1), frame(10)]), []);
});
test("only continuously present low-motion agents count, excluding returns and new arrivals", () => {
  assert.deepEqual(lowMotion([frame(0, 0, 1), frame(10, 0.2, 3), frame(20, 0, 1, 2)]), ["0"]);
});
test("live sampling is bounded and resets when time returns to zero", () => {
  const samples = [];
  for (let t = 0; t <= 40; t++) sampleLive(samples, frame(t, 0));
  assert.equal(samples.length, 21);
  assert.equal(sampleLive(samples, frame(0, 0)), null);
  assert.equal(samples.length, 1);
});
test("extension changes both floors without mutating the original", () => {
  const scene = { floors: [0, 1].map(() => ({ params: { T: 45 } })) };
  const next = extendedScene(scene, 45);
  assert.deepEqual(next.floors.map(f => f.params.T), [120, 120]);
  assert.equal(scene.floors[0].params.T, 45);
  assert.equal(extendedScene(next, 120).floors[1].params.T, 180);
});
test("merge reversed and overlapping walls, keep gaps, corners and source records", () => {
  const parts = [[0, 1], [3, 2], [1, 2], [1, 1.5], [3.1, 4]].map(([a, b], id) =>
    ({ a: [a, 1], b: [b, 1], id }));
  parts.push({ a: [3, 1], b: [3, 2], id: 5 });
  const merged = mergeWallSegments(parts);
  assert.equal(merged.length, 3);
  const scene = addSuggestedWalls({ floors: [{ geometry: {}, meta: { floorplan: {} } }] }, 0, merged);
  assert.equal(scene.floors[0].meta.floorplan.object_map.length, 6);
  assert.deepEqual(scene.floors[0].geometry.walls[0].b, [3, 1]);
});
