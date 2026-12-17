import assert from "node:assert/strict";
import { chromium } from "playwright";

const url = process.env.CROWDTURB_STUDIO_URL;
if (!url || process.env.CROWDTURB_DISPOSABLE_DB !== "1") {
  throw Error("Use a fresh, disposable Studio database.");
}
async function api(path, data) {
  const response = await fetch(new URL("/api/workbench/" + path, url), data && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}

assert.equal((await api("runs")).runs.length, 0);
const building = (await api("scene")).building;
assert.deepEqual(building.floors.map(f => f.params.T), [66, 66]);
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const button = name => page.getByRole("button", { name, exact: true });
const shot = name => page.screenshot({ path: "output/p0-" + name + ".png" });
const ratesPacket = () => page.waitForResponse(r =>
  r.url().endsWith("/controls") && r.request().postData()?.includes('"rates"'));
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  await page.goto(url);
  await button("进入实时观察").click();
  const stopped = ratesPacket();
  await button("停止入场").click();
  const ack = await (await stopped).json();
  assert.deepEqual(ack.rates, [0, 0]);
  assert.ok(ack.running);
  const tick = await (await page.waitForResponse(async response =>
    response.url().endsWith("/step") && (await response.json()).frame.time_s >= ack.frame.time_s + 1
  )).json();
  assert.equal(tick.frame.entered, ack.frame.entered);
  await shot("live");
  const resumed = ratesPacket();
  await page.getByLabel("一楼入场", { exact: true }).press("ArrowRight");
  assert.deepEqual((await (await resumed).json()).rates, [0.1, 0]);
  await page.goto("about:blank");

  // Reproduce an incomplete result, then extend through the UI.
  for (const floor of building.floors) floor.params.T = 45;
  const confirmed = await api("scene/confirmed", { scene: building });
  const { scene } = await api("scene/validate", { scene: confirmed.building });
  let { run } = await api("runs", { scene, baseline_only: true });
  const path = "runs/" + run.run_id;
  for (let i = 0; i < 160 && !["failed", "succeeded"].includes(run.status); i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    run = (await api(path)).run;
  }
  assert.equal(run.status, "succeeded");
  const original = await api(path + "/views/baseline/trajectory");
  assert.ok(original.frames.at(-1).agents.length > 0);
  await page.goto(url + "/?run=" + run.run_id + "#playback");
  const summary = page.getByLabel("固定疏散诊断");
  assert.ok((await summary.innerText()).includes("剩余 " + original.frames.at(-1).agents.length + " 人"));
  await shot("fixed");
  await button("延长观察并重算").click();
  await shot("extend");
  const queued = page.waitForResponse(r =>
    r.url().endsWith("/workbench/runs") && r.request().method() === "POST");
  await button("检查并开始计算").click();
  const result = await (await queued).json();
  await page.getByText(/观察结束（120 秒）剩余 0 人/).waitFor({ timeout: 80000 });
  await shot("done");
  assert.equal((await api("runs")).runs.length, 2);
  const finalTrace = await api("runs/" + result.run.run_id + "/views/baseline/trajectory");
  assert.equal(finalTrace.frames.at(-1).agents.length, 0);
  assert.equal(finalTrace.exit_events.length, 72);
  assert.equal(finalTrace.initial_state_hash, original.initial_state_hash);
  assert.deepEqual(errors, []);
  console.log("PASS: admissions, initial state, extended run and original history");
} finally {
  await browser.close();
}
