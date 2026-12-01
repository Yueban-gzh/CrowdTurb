import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const team = process.env.CROWDTURB_TEAM_FIXTURES;
const viewer = process.env.CROWDTURB_VIEWER_ROOT;
assert.ok(team && viewer, "Run tools/start_workbench.py --prepare-only and set its environment variables.");

const directory = await mkdtemp(join(tmpdir(), "crowdturb-browser-"));
const realModel = process.env.CROWDTURB_ONNX_MODEL;
const modelPath = realModel || join(directory, "dummy.onnx");
if (!realModel) await writeFile(modelPath, "not an onnx model");
const server = spawn(process.env.CROWDTURB_PYTHON || "python", [
  "-u", "-m", "apps.api.crowdturb", "--port", "0",
  "--db", join(directory, "workbench.sqlite3"), "--team-fixtures", team, "--viewer-root", viewer,
  "--onnx-model", modelPath,
], {stdio: ["ignore", "pipe", "pipe"]});
let logs = "";
const stopped = new Promise((resolve) => {
  server.once("close", resolve);
  server.once("error", resolve);
});
server.stderr.on("data", (chunk) => { logs += chunk; });
let browser;

try {
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Workbench startup timed out.")), 15000);
    server.stdout.on("data", (chunk) => {
      logs += chunk;
      const address = logs.match(/CrowdTurb workbench: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (address) {
        clearTimeout(timer);
        resolve(address);
      }
    });
    stopped.then((exit) => {
      clearTimeout(timer);
      reject(new Error(`Workbench stopped before it was ready: ${exit}`));
    });
  });

  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({baseURL: address, viewport: {width: 1366, height: 900}});
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const gatePage = await browser.newPage();
  await gatePage.goto(`${address}/workbench`, {waitUntil: "domcontentloaded"});
  await gatePage.waitForURL(`${address}/`, {timeout: 10000});
  await gatePage.close();
  await page.goto(address);
  await page.locator("#intro").waitFor({state: "hidden", timeout: 10000}).catch(() => {});
  await page.getByRole("heading", {name: /让每一层/}).waitFor();
  await page.getByRole("link", {name: /进入工作台/}).first().click();
  await page.waitForURL(/\/workbench\?enter=1/);
  await page.waitForSelector("body.city-ready", {timeout: 30000});
  assert.equal(await page.locator("#city-canvas").isVisible(), true, "isometric city home must render");
  await page.locator('.city-marker[data-district="layout"] .city-marker-chip').click();
  await page.waitForSelector("body:not(.city-home)");
  await page.locator("#city-home").waitFor({state: "hidden"});
  await page.locator("#scene-facts").waitFor();
  assert.equal(await page.locator("#sound-toggle").count(), 1, "tactile sound control must be present");
  assert.equal(await page.locator("#layout-mode").count(), 0, "single/double switch must be removed");
  assert.equal(await page.locator("#parameter").count(), 0, "single-floor parameter selector must be removed");
  await page.locator("#building-controls").waitFor();
  assert.equal(await page.locator("#stair-width_m").inputValue(), "2");

  const editor = page.frameLocator("#editor");
  await editor.getByText("一楼展厅", {exact: false}).waitFor();
  await page.locator("#run").waitFor({state: "visible"});
  await page.waitForFunction(() => !document.querySelector("#run").disabled);

  const openCity = async () => {
    await page.locator("#city-home-button").click();
    await page.waitForSelector("body.city-ready", {timeout: 10000});
  };
  const enterDistrict = async (id) => {
    await page.locator(`.city-marker[data-district="${id}"] .city-marker-chip`).click();
    await page.locator("#city-home").waitFor({state: "hidden", timeout: 10000});
  };

  if (!realModel) {
    await openCity();
    await enterDistrict("compare");
    await page.locator("#candidates .compare-empty").waitFor();
    assert.deepEqual(pageErrors, []);
    console.log("PASS: double-floor shell without single-floor controls (no ONNX model)");
  } else {
    await page.locator("#stair-width_m").fill("2.5");
    const queued = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/workbench/runs" && response.request().method() === "POST");
    await page.locator("#run").click();
    const accepted = await queued;
    assert.equal(accepted.status(), 202);
    const {run} = await accepted.json();
    await page.waitForURL(`**/workbench?run=${run.run_id}`, {timeout: 120000});
    let saved;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      saved = await (await page.request.get(`/api/workbench/runs/${run.run_id}`)).json();
      if (saved.run.status === "succeeded" || saved.run.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.equal(saved.run.status, "succeeded");
    assert.equal(saved.scene.stair.width_m, 2.5);
    assert.equal(saved.run.source, "stddn");
    await page.waitForFunction(() => document.querySelector("#heading-status")?.textContent.includes("ONNX"), null, {timeout: 120000});
    assert.equal(await page.locator("#edit").isVisible(), true, "evaluation stays in layout until the city is used");

    await openCity();
    await enterDistrict("compare");
    await page.locator("#comparison-verdict .verdict-word").waitFor();
    await page.locator("#comparison-deltas .delta-table").waitFor();
    assert.match(await page.locator("#comparison-verdict").innerText(), /未检出差异|持平|改善|变差/);

    await openCity();
    await enterDistrict("live");
    const frame = page.frameLocator("#viewer");
    await frame.locator(".analysis-note").waitFor({timeout: 120000});
    await page.locator("#view-live-start").waitFor();
    await page.waitForFunction(() => !document.querySelector("#view-live-start").disabled, null, {timeout: 30000});

    const liveResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/workbench/live" && response.request().method() === "POST");
    await page.locator("#view-live-start").click();
    assert.equal((await liveResponse).status(), 201);
    await page.waitForSelector("body.live-stage");
    assert.equal(await page.locator("#stage-hud").isVisible(), true);
    await frame.locator("#live-panel").waitFor({state: "visible", timeout: 30000});
    await page.waitForFunction(() => {
      const doc = document.querySelector("#viewer")?.contentDocument;
      return doc && doc.querySelector("#live-panel-time")?.textContent !== "0.00 s";
    }, null, {timeout: 30000});
    await page.locator("#stage-exit").click();
    await page.waitForFunction(() => !document.body.classList.contains("viewer-stage"));
    assert.equal(await page.locator("#viewer").isVisible(), true);
    assert.equal(await page.locator("#live-controls").isVisible(), false);

    await openCity();
    await enterDistrict("archive");
    await page.locator("#archive-runs .archive-run-button").first().waitFor();
    assert.ok(await page.locator("#archive-runs .archive-day-row").count() >= 1, "archive groups runs by day");
    assert.ok(await page.locator("#archive-runs .archive-result").count() >= 1, "archive rows carry a result summary");
    await page.locator("#archive-search").fill("不可能匹配的词");
    await page.locator("#archive-runs .archive-empty").waitFor();
    await page.locator("#archive-search").fill("");
    await page.locator("#archive-runs .archive-run-button").first().waitFor();

    await page.reload();
    await page.waitForSelector("body.city-ready", {timeout: 30000});
    assert.equal(await page.locator("#city-home").isVisible(), true, "reload returns to the city, not a deep-linked tab");
    assert.deepEqual(pageErrors, []);
    console.log("PASS: city-gated destinations, ONNX run, replay chart, live stage shell, archive table");
  }
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await browser?.close();
  server.kill();
  await stopped;
  await rm(directory, {recursive: true, force: true, maxRetries: 4});
}
