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
  await page.goto(address);
  await page.locator("#intro").waitFor({state: "hidden", timeout: 10000}).catch(() => {});
  await page.getByRole("heading", {name: /让每一层/}).waitFor();
  await page.getByRole("link", {name: /进入工作台/}).first().click();
  await page.waitForURL(/\/workbench\?enter=1/);
  await page.waitForSelector("body.city-ready", {timeout: 30000});
  assert.equal(await page.locator("#city-canvas").isVisible(), true, "isometric city home must render");
  await page.locator('.city-home-map [data-district="layout"]').click();
  await page.waitForSelector("body:not(.city-home)");
  await page.locator("#city-home").waitFor({state: "hidden"});
  await page.getByText("双层展厅", {exact: false}).waitFor();
  assert.equal(await page.locator("#sound-toggle").count(), 1, "tactile sound control must be present");
  assert.equal(await page.locator("#layout-mode").count(), 0, "single/double switch must be removed");
  assert.equal(await page.locator("#parameter").count(), 0, "single-floor parameter selector must be removed");
  await page.locator("#building-controls").waitFor();
  assert.equal(await page.locator("#stair-width_m").inputValue(), "2");

  const editor = page.frameLocator("#editor");
  await editor.getByText("一楼展厅", {exact: false}).waitFor();
  await page.getByRole("button", {name: "评估当前布局"}).waitFor({state: "visible"});
  await page.waitForFunction(() => !document.querySelector("#run").disabled);

  if (!realModel) {
    assert.equal(await page.getByRole("button", {name: "方案比较", exact: true}).isDisabled(), true);
    assert.deepEqual(pageErrors, []);
    console.log("PASS: double-floor shell without single-floor controls (no ONNX model)");
  } else {
    await page.locator("#stair-width_m").fill("2.5");
    const queued = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/workbench/runs" && response.request().method() === "POST");
    await page.getByRole("button", {name: "评估当前布局"}).click();
    const accepted = await queued;
    assert.equal(accepted.status(), 202);
    const {run} = await accepted.json();
    await page.waitForURL(`**/workbench?run=${run.run_id}`, {timeout: 120000});
    await page.getByRole("heading", {name: "ONNX 评估完成"}).waitFor({timeout: 120000});
    const saved = await (await page.request.get(`/api/workbench/runs/${run.run_id}`)).json();
    assert.equal(saved.scene.stair.width_m, 2.5);
    assert.equal(saved.run.source, "stddn");

    await page.getByRole("button", {name: "方案比较"}).click();
    await page.locator("#candidates").waitFor();
    await page.getByRole("button", {name: "人流与热点"}).click();
    const frame = page.frameLocator("#viewer");
    await frame.getByText("✓ 通过", {exact: true}).waitFor({timeout: 120000});
    await page.reload();
    await page.getByRole("heading", {name: "ONNX 评估完成"}).waitFor({timeout: 120000});

    const liveResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/workbench/live" && response.request().method() === "POST");
    await page.getByRole("button", {name: "开始实时仿真"}).click();
    assert.equal((await liveResponse).status(), 201);
    await page.locator("#live-metrics").waitFor();
    await page.waitForSelector("body.live-stage");
    assert.equal(await page.locator("#stage-hud").isVisible(), true);
    await page.waitForFunction(() => document.querySelector("#live-time")?.textContent !== "0.00 s", null, {timeout: 30000});
    assert.notEqual(await page.locator("#live-present").textContent(), "0 人");
    await page.locator("#stage-exit").click();
    await page.waitForFunction(() => !document.body.classList.contains("viewer-stage"));
    assert.deepEqual(pageErrors, []);
    console.log("PASS: double-floor ONNX run, stair candidate, reload, B playback, full-screen live stage and destinations");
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
