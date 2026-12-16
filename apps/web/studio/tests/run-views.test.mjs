import test from "node:test";
import assert from "node:assert/strict";
import { loadBaseline, readRunView, withLoadedView } from "../src/run-views.mjs";
import { inspectObject, hotspotAt } from "../src/inspection.mjs";

const baseline = "baseline", runId = "demo";
const baseScene = { meta: { revision: 2 }, floors: [{ geometry: { passages: [{ id: "P1", width: 1.2 }] } }, { geometry: {} }], stair: { width_m: 2 } };
const result = { scene: baseScene, run: { run_id: runId, status: "succeeded", views: [baseline, "D0001", "V0001"],
  comparison: { candidates: [
    { candidate_id: "D0001", changes: [{ passage_id: "P1", width: 2 }] },
    { candidate_id: "V0001", candidate_revision: 7 },
    { candidate_id: "D0002", status: "over_budget" },
  ] } } };
const scene = { grid: { origin: [0, 1], dx: 1, dy: 1, nx: 2, ny: 4 }, walkable: Array.from({ length: 4 }, () => [true, true]),
  building: { floors: [{ row: 0, rows: 2 }, { row: 3, rows: 1 }], stair: { row: 2, rows: 1 } },
  provenance: { input_hash: "test" } };
const person = (id, y) => ({ agent_id: id, position_m: [.5, y] });
const trace = {
  source: "stddn", population_mode: "fixed_closed", input_hash: "test", exit_ids: ["E1", "E2"],
  frames: [
    { time_s: 0, agents: [person("a", 1.5), person("b", 4.5), person("c", 4.5)] },
    { time_s: 2, agents: [person("a", 4.5), person("b", 3.5), person("c", 1.5)] },
    { time_s: 4, agents: [person("a", 1.5), person("b", 1.5), person("c", 1.5)] },
    { time_s: 20, agents: [] },
  ], exit_events: [{ exit_id: "E1", agent_id: "a", time_s: 10 }, { exit_id: "E1", agent_id: "b", time_s: 20 },
    { exit_id: "E2", agent_id: "c", time_s: 9 }],
};
const analysis = { source: "stddn", grid: scene.grid, input_hash: "test", time_range_s: [0, 20],
  metrics: { congestion_area_time: { value: 0 } }, hotspots: [0, 4].map(t => ({
    ix: 1, iy: 0, start_time_s: t, end_time_s: t + 1, peak_density: 1, observed_duration_s: 1,
    source: "stddn", status: "normal",
  })) };

function setup(t) {
  const paths = [];
  let failed = false, revision = 7;
  const api = async path => {
    paths.push(path);
    return path.endsWith("/layout") ? { ...baseScene, meta: { revision } } : result;
  };
  const fetchMock = t.mock.method(global, "fetch", async (path, { signal }) => {
    if (signal?.aborted) throw signal.reason;
    paths.push(path);
    if (failed && path === "/V0001/trajectory")
      return Response.json({ error: { message: "暂时离线" } }, { status: 503 });
    const key = path.split("/").at(-1);
    if (path.includes("/views/")) return Response.json({
      schema_version: "1.0.0", run_id: runId, view: key, input_hash: "test",
      artifacts: { scene: `/${key}/scene`, trajectory: `/${key}/trajectory`, analysis: `/${key}/analysis` },
    });
    const id = path.split("/")[1];
    return Response.json({ scene, analysis: { ...analysis, derived_from: id },
      trajectory: { ...trace, result_id: id, scene_revision: id === "V0001" ? 7 : 2 },
    }[key]);
  });
  return { api, paths, fetchMock, fail: x => { failed = x; }, changeRevision: n => { revision = n; } };
}

test("opening an archive reads one view and preserves the full catalog", async t => {
  const { api, paths } = setup(t);
  const bundle = await loadBaseline(runId, api);
  assert.deepEqual(Object.keys(bundle.views), [baseline]);
  assert.deepEqual(bundle.run.views, [baseline, "D0001", "V0001"]);
  assert.deepEqual(paths, ["/api/workbench/runs/demo", "/api/workbench/runs/demo/views/baseline",
    "/baseline/scene", "/baseline/trajectory", "/baseline/analysis"]);
  await assert.rejects(readRunView(bundle, "D0002", api), /没有可读取/);
  assert.equal(paths.length, 5);
});

test("candidate failure leaves baseline intact, can retry, and rejects mismatched layouts", async t => {
  const fixture = setup(t);
  const bundle = await loadBaseline(runId, fixture.api);
  fixture.fail(true);
  await assert.rejects(readRunView(bundle, "V0001", fixture.api), /暂时离线/);
  assert.equal(bundle.views.baseline.stats.complete, 20);
  fixture.fail(false);
  fixture.changeRevision(10);
  await assert.rejects(readRunView(bundle, "V0001", fixture.api), /版本/);
  fixture.changeRevision(7);
  const view = await readRunView(bundle, "V0001", fixture.api);
  assert.equal(view.native.meta.revision, 7);
  assert.equal(bundle.native.meta.revision, 2);
  assert.deepEqual(Object.keys(bundle.views), [baseline]);
});

test("parameter candidates apply their own change without requesting a saved layout", async t => {
  const { api, paths } = setup(t);
  const bundle = await loadBaseline(runId, api);
  const view = await readRunView(bundle, "D0001", api);
  assert.equal(view.native.floors[0].geometry.passages[0].width, 2);
  assert.equal(bundle.native.floors[0].geometry.passages[0].width, 1.2);
  assert.ok(!paths.some(path => path.endsWith("/layout")));
});

test("a superseded request stops fetching and does not replace the displayed result", async t => {
  const { api, paths } = setup(t);
  const bundle = await loadBaseline(runId, api);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readRunView(bundle, "D0001", api, controller.signal), { name: "AbortError" });
  assert.ok(!paths.some(path => path.includes("D0001")));
  assert.deepEqual(Object.keys(bundle.views), [baseline]);
});

test("candidate cache keeps the baseline and displayed view while bounding memory", () => {
  let bundle = { views: { baseline: { key: baseline } } };
  for (const key of ["D1", "D2", "D3", "D4"]) bundle = withLoadedView(bundle, { key }, "D1");
  assert.deepEqual(Object.keys(bundle.views), [baseline, "D1", "D4"]);
  bundle = withLoadedView(bundle, { key: "D5" }, baseline);
  assert.deepEqual(Object.keys(bundle.views), [baseline, "D4", "D5"]);
});

test("exit bins use explicit events, include the horizon and exclude other exits", () => {
  const info = inspectObject({ scene, trajectory: trace }, { kind: "exit", source: { id: "E1" } });
  assert.equal(info.total, 2);
  assert.deepEqual(info.segments.map(s => s.count), [0, 2]);
});

test("stairs count distinct cross-floor identities, omit stairs and classify returns", () => {
  assert.deepEqual(inspectObject({ scene, trajectory: trace }, { kind: "stair" }),
    { total: 3, up: 0, down: 2, round: 1 });
});

test("heat cells identify only the selected grid cell and current recorded interval", () => {
  const view = { scene, analysis: { ...analysis, derived_from: baseline }, trajectory: { ...trace, result_id: baseline } };
  assert.equal(hotspotAt(view, 1, 0, .5).start_time_s, 0);
  assert.equal(hotspotAt(view, 1, 0, 4.5).start_time_s, 4);
  assert.equal(hotspotAt(view, 1, 0, 2), undefined);
  assert.equal(hotspotAt(view, 0, 0, .5), undefined);
  assert.throws(() => hotspotAt({ ...view, analysis: { ...analysis, input_hash: "other" } }, 1, 0, .5), /来源不一致/);
});
