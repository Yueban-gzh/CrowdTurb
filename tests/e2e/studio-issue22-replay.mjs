// Read-only. Point Studio at the isolated Building 910 V6 / V11 comparison.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { adaptTrajectory, trajectoryToField } from "../../apps/web/studio/src/adapters.js";
import { countsAt, isComparable, timing } from "../../apps/web/studio/src/model.mjs";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const run = process.env.CROWDTURB_STUDIO_RUN;
assert.ok(run, "Set CROWDTURB_STUDIO_RUN to the Building 910 comparison run");
const path = `${base}/api/workbench/runs/${encodeURIComponent(run)}`;
const keys = ["baseline", "V0001"];
const read = async url => {
  const response = await fetch(url);
  assert.ok(response.ok, `${url} returned ${response.status}`);
  return response.json();
};

// Cross-check B's adapter and timeline against D for every saved frame.
// Aggregate one frame at a time to avoid materializing a dense 100 s field.
async function checkView(key, revision, remaining, completion) {
  const [scene, trace, analysis] = await Promise.all(["scene", "trajectory", "analysis"]
    .map(name => read(`${path}/views/${key}/${name}`)));
  assert.equal(trace.schema_version, "0.2.0");
  assert.equal(trace.source, "stddn");
  assert.equal(trace.result_id, key);
  assert.equal(trace.scene_revision, revision);
  assert.equal(scene.provenance.input_hash, trace.input_hash);
  assert.equal(analysis.input_hash, trace.input_hash);
  assert.equal(analysis.derived_from, key);
  assert.deepEqual(scene.grid, trace.grid);
  assert.deepEqual(scene.walkable, trace.walkable);
  assert.deepEqual([scene.grid.dx, scene.grid.dy], [0.6, 0.6]);
  const [lower, upper] = scene.building.floors, stair = scene.building.stair;
  assert.ok(lower.row === 0 && lower.rows < stair.row && stair.row + stair.rows < upper.row);
  assert.equal(upper.row + upper.rows, scene.grid.ny);
  const stats = timing(trace);
  assert.deepEqual([stats.initial, stats.horizon, stats.remaining, stats.complete], [300, 100, remaining, completion]);
  assert.equal(analysis.metrics.remaining_at_end.value, remaining);
  assert.equal(analysis.metrics.exited_people.value, 300 - remaining);
  const playback = adaptTrajectory(trace);
  assert.equal(playback.frames.length, 251);
  assert.deepEqual(playback.exitEvents.map(e => [e.agentId, e.exitId, e.timeS]),
    trace.exit_events.map(e => [e.agent_id, e.exit_id, e.time_s]));
  const series = id => analysis.series.find(s => s.metric_id === id);
  const present = series("remaining_people"), exits = series("exit_cumulative:E1"), area = series("congested_area");
  for (const s of [present, exits, area]) assert.deepEqual(s.time_s, playback.frames.map(f => f.timeS));
  const heatCells = new Map();
  for (const [i, frame] of playback.frames.entries()) {
    const counts = countsAt(trace, scene, frame.timeS);
    assert.deepEqual(counts.split, [frame.agents.length, 0, 0]);
    assert.equal(counts.present, present.values[i]);
    assert.equal(counts.exited, exits.values[i]);
    const { density } = trajectoryToField({ frames: [frame] }, scene).frames[0];
    let occupied = 0, congested = 0;
    for (const row of density) for (const value of row) {
      if (value > 0) occupied++;
      if (value > analysis.threshold.value) congested++;
    }
    heatCells.set(frame.timeS, occupied);
    assert.ok(Math.abs(congested * scene.grid.dx * scene.grid.dy - area.values[i]) < 1e-8);
  }
  console.log("PASS", key, "251 saved frames, remaining", remaining, "exits", stats.events.length);
  return { scene, trace, heatCells };
}

const views = {
  baseline: await checkView("baseline", 6, 192, null),
  V0001: await checkView("V0001", 11, 0, 75.2),
};
assert.ok(isComparable(views.baseline.trace, views.V0001.trace));
assert.notEqual(views.baseline.trace.input_hash, views.V0001.trace.input_hash);

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.route("**/api/**", route => {
  const request = route.request();
  if (request.method() === "GET" && !request.url().endsWith("/field")) return route.continue();
  errors.push(`Unexpected ${request.method()} ${request.url()}`);
  return route.abort();
});
const button = name => page.getByRole("button", { name, exact: true });
const floors = page.getByLabel("查看楼层", { exact: true });
const seek = time => page.getByLabel("回放时刻", { exact: true }).evaluate((slider, seconds) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(seconds));
  slider.dispatchEvent(new Event("input", { bubbles: true }));
}, time);

async function checkFrame(time, expected, { heat = false, floor = -1, dimension = "3d" } = {}) {
  await seek(time);
  const target = Object.entries(expected).map(([key, people]) => {
    const { trace, scene, heatCells } = views[key];
    const { present, sampleTime } = countsAt(trace, scene, time);
    assert.equal(present, people);
    return { key, people: floor === 1 ? 0 : people, sampleTime, heatCells: heatCells.get(sampleTime) };
  });
  await page.waitForFunction(({ target, floor, dimension, time, heat }) => {
    const engines = [...document.querySelectorAll(".scene-host")].map(el => el.__studioScene);
    return engines.length === target.length && engines.every((e, i) =>
      e?.props.view.key === target[i].key && e.props.floor === floor && e.props.dimension === dimension &&
      e.props.time === time && e.figures.frames[0].timeS === target[i].sampleTime &&
      e.figures.count === target[i].people && (!heat || e.heatLayers[0].mesh.visible && e.savedCells.size === target[i].heatCells &&
        e.heatLayers[0].field.some(v => v > 0) === (target[i].people > 0)));
  }, { target, floor, dimension, time, heat });
  assert.equal(await page.getByTestId("current-time").innerText(), time.toFixed(2));
  const results = await page.locator(".scene-host").evaluateAll(hosts => hosts.map(host => {
    const { props, figures, camera, objectGroups, heatLayers, savedCells } = host.__studioScene;
    const trace = props.view.trajectory, sample = trace.frames.findLast(f => f.time_s <= props.time);
    const exited = new Set(trace.exit_events.filter(e => e.time_s <= props.time).map(e => e.agent_id));
    const active = new Map(sample.agents.filter(a => !exited.has(a.agent_id)).map(a => [a.agent_id, a.position_m]));
    const matrix = figures.torsoMesh.instanceMatrix.array;
    const matched = figures.frames[0].agents.every(({ id, x, y }, index) => {
      const position = active.get(id);
      return active.delete(id) && x === position[0] && y === position[1] &&
        Math.abs(matrix[16 * index + 12] - x) < 1e-5 && Math.abs(matrix[16 * index + 14] + y) < 1e-5;
    });
    const passage = objectGroups.get("passage:0:P1").map(mesh => mesh.geometry.parameters.width);
    return { matched, passage, hash: trace.input_hash, orthographic: !!camera.isOrthographicCamera,
      people: figures.torsoMesh.count, sampled: sample.agents.length, cells: heatLayers[0].mesh.visible ? savedCells.size : null };
  }));
  for (const [i, { key, people }] of target.entries()) {
    const result = results[i];
    assert.ok(result.matched, "rendered identities and first-floor positions match saved trajectories");
    assert.equal(result.hash, views[key].trace.input_hash);
    assert.equal(result.orthographic, dimension === "2d");
    assert.equal(result.people, people);
    assert.deepEqual(result.passage, key === "baseline" ? [1.2, 0.4, 0.4] : [2]);
  }
  if (heat) assert.ok((await page.locator(".heat-legend").innerText()).includes(`保存帧 ${target[0].sampleTime.toFixed(2)} s`));
  if (await page.getByTestId("present-count").count()) {
    const count = Object.values(expected)[0];
    assert.deepEqual(await page.locator("dl:has([data-testid=present-count]) dd").allInnerTexts(),
      [`${count} 人`, `${count} / 0 / 0`, `${300 - count} 人`]);
  }
  console.log("PASS", time, "s", dimension, "floor", floor, results.map(r => [r.people, r.sampled, r.cells]));
}

try {
  await page.goto(`${base}/?run=${encodeURIComponent(run)}`);
  await page.getByTestId("scene-canvas").first().waitFor();
  await checkFrame(0, { baseline: 300 });
  await button("2D").click();
  await floors.selectOption("1");
  await checkFrame(0, { baseline: 300 }, { dimension: "2d", floor: 1 });
  await floors.selectOption("0");
  await checkFrame(66, { baseline: 192 }, { dimension: "2d", floor: 0 });
  await button("分析").click();
  await button("显示密度图").click();
  assert.match(await page.locator(".analysis-overview").innerText(), /已离场 108 人 · 仍在场 192 人/);
  await button("定位一层 · 192 人").click();
  await page.getByTestId("selected-hotspot").waitFor();
  await checkFrame(100, { baseline: 192 }, { dimension: "2d", floor: 0, heat: true });
  await button("回放").click();
  await button("3D").click();
  await floors.selectOption("-1");
  await page.getByLabel("结果方案", { exact: true }).selectOption("V0001");
  await checkFrame(75.12, { V0001: 1 });
  await checkFrame(75.2, { V0001: 0 });
  assert.match(await page.locator(".primary-metric").innerText(), /75\.20/);
  await button("对比").click();
  assert.match(await page.locator(".comparison-changes").innerText(), /P1[\s\S]*1\.2 → 2 m/);
  assert.match(await page.locator(".delta-list").innerText(), /108 → 300 人[\s\S]*192 → 0 人/);
  // An exit can fall between samples: figures use the event, diffusion follows events while grid counts use the saved frame.
  await checkFrame(65.68, { baseline: 192, V0001: 22 }, { heat: true });
  await checkFrame(66, { baseline: 192, V0001: 22 }, { heat: true });
  await checkFrame(100, { baseline: 192, V0001: 0 }, { heat: true });
  assert.deepEqual(errors, []);
  console.log("PASS: Issue #22 read-only Studio playback, displayed/sampled people and heat cells", keys);
} finally {
  await browser.close();
}
