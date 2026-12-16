import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const team = process.env.CROWDTURB_TEAM_FIXTURES;
const viewer = process.env.CROWDTURB_VIEWER_ROOT;
assert.ok(team && viewer, "Run tools/start_legacy_workbench.py --prepare-only and set its environment variables.");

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

  assert.equal(await editor.locator("#btnSave").isVisible(), true);
  const downloadEvent = page.waitForEvent("download");
  await page.locator("#scene-export").click();
  const download = await downloadEvent;
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(exported.version, "crowdturb-building-1");
  assert.equal(exported.floors.length, 2);
  assert.equal(exported.floors[1].variable_parameters.some(item => item.type === "passage_width"), true);
  const invalid = structuredClone(exported);
  invalid.stair.width_m = 99;
  await page.locator("#scene-file").setInputFiles({name: "invalid.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(invalid))});
  await page.waitForFunction(() => document.querySelector("#heading-status").textContent === "场景操作失败");
  assert.equal(await page.locator("#stair-width_m").inputValue(), "2");
  exported.meta.name = "Imported building";
  exported.floors[0].meta.name = "Imported lower";
  await page.locator("#scene-file").setInputFiles({name: "roundtrip.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported))});
  await page.getByText("已导入 roundtrip.json", {exact: true}).waitFor();
  await editor.getByText("Imported lower", {exact: false}).waitFor();
  assert.equal(await page.locator("#optimization-parameter option").count() > 3, true);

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
    const { candidates, recommendation } = saved.run.comparison;
    const selected = candidates.find(item => item.candidate_id === recommendation) || candidates.find(item => item.metrics);
    const verdict = page.locator("#comparison-verdict .verdict-word");
    const labels = { unchanged: "未检出差异", improved: "改善", worsened: "变差", tradeoff: "各有优劣" };
    assert.ok(selected?.metrics && Object.hasOwn(labels, selected.status), "expected an evaluated comparison");
    assert.equal(await verdict.getAttribute("data-state"), selected.status);
    assert.equal(await verdict.innerText(), labels[selected.status]);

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

    await enterDistrict("layout");
    await page.locator("#optimization-controls summary").click();
    const parameter = {type: "exit_width", floor_index: 0, target_id: "E1"};
    await page.locator("#optimization-parameter").selectOption(JSON.stringify(parameter));
    await page.locator("#budget-exit_expansion_m").fill("0");
    const parameterQueued = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/workbench/runs" && response.request().method() === "POST");
    await page.locator("#run").click();
    const parameterRun = (await (await parameterQueued).json()).run;
    await page.waitForURL(`**/workbench?run=${parameterRun.run_id}`, {timeout: 120000});
    await page.waitForFunction(() => document.querySelector("#heading-status")?.textContent === "ONNX 评估完成", null, {timeout: 120000});
    const parameterSaved = await (await page.request.get(`/api/workbench/runs/${parameterRun.run_id}`)).json();
    assert.deepEqual(parameterSaved.run.comparison.policy.parameter, parameter);
    assert.equal(parameterSaved.run.comparison.candidates.some(item => item.status === "over_budget"), true);
    await openCity();
    await enterDistrict("compare");
    await page.waitForFunction(() => {
      const row = document.querySelector("#comparison-deltas .completion-row");
      return row && !row.textContent.includes("读取中");
    });
    assert.match(await page.locator("#comparison-deltas .delta-footnote").innerText(), /不参与当前排名/);
    const solved = page.locator(".candidate").filter({has: page.getByRole("button", {name: "同屏对比"})}).first();
    await solved.getByRole("button", {name: "同屏对比"}).click();
    await page.locator("#paired-scale").waitFor();
    assert.match(await page.locator("#paired-change").innerText(), /出口 E1/);
    assert.deepEqual(pageErrors, []);
    console.log("PASS: scene JSON roundtrip/rejection, floor controls, parameter budgets, real ONNX, generic comparison, live and archive");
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
