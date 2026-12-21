// Run against an isolated ONNX workbench DB containing the original P1 demo.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.CROWDTURB_STUDIO_URL;
assert.ok(baseURL, "Set CROWDTURB_STUDIO_URL to the isolated demo database workbench");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ baseURL, viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const api = async (path, data) => {
  const response = data === undefined ? await page.request.get(path) : await page.request.post(path, { data });
  const json = await response.json();
  assert.ok(response.ok(), JSON.stringify(json));
  return json;
};
const endpoint = "/api/workbench/runs";
const original = "d-p1-original-pair-review";
const openRun = async (id, mode) => {
  await page.goto(`/?run=${encodeURIComponent(id)}#${mode}`);
  await page.getByTestId("scene-canvas").first().waitFor();
  const openProperties = page.getByRole("button", { name: "打开属性面板", exact: true });
  if (await openProperties.isVisible()) await openProperties.click();
};
const waitForRun = async (id) => {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const { run } = await api(`${endpoint}/${id}`);
    if (run.status === "succeeded") return run;
    assert.notEqual(run.status, "failed", JSON.stringify(run.error));
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Run ${id} timed out`);
};
const baselineScene = (await api("/api/workbench/scene")).building;
baselineScene.meta.name = "组合布局验收";
for (const floor of baselineScene.floors) {
  floor.params.T = 3.2;
  floor.crowd.zones = floor.crowd.zones.slice(1, 2);
  floor.crowd.zones[0].count = 3;
}
const table = page.getByRole("table", { name: "原方案与候选方案" });
const settings = page.getByRole("dialog", { name: "本次计算设置" });

async function startComparison(runId) {
  const accepted = page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname === `${endpoint}/${runId}/compare`);
  await settings.getByRole("button", { name: "开始方案对比" }).click();
  const response = await accepted;
  const body = await response.json();
  assert.equal(response.status(), 202, JSON.stringify(body));
  return waitForRun(body.run.run_id);
}

try {
  const revisions = [];
  for (const [stair, passage] of [[1.4, 6], [2.8, 8]]) {
    const scene = structuredClone(baselineScene);
    scene.meta.name = `组合布局验收 · 楼梯 ${stair} / 通道 ${passage}`;
    scene.stair.width_m = stair;
    const lower = scene.floors[0];
    lower.geometry.passages[0].width = passage;
    const declaration = lower.variable_parameters.find(item => item.type === "passage_width");
    Object.assign(declaration, { current_value: passage, scene_diff: [{ passage_id: "P1", width: passage }] });
    const { building } = await api("/api/workbench/scene/confirmed", { scene });
    revisions.push(building.meta.revision);
  }
  const baselines = [];
  for (const shift of [0, 0.8, 1.6]) {
    const scene = structuredClone(baselineScene);
    scene.meta.name += ` · 站位 ${shift}`;
    for (const point of scene.floors[0].crowd.zones[0].polygon) point[0] += shift;
    const { run } = await api(endpoint, { scene, baseline_only: true });
    baselines.push(await waitForRun(run.run_id));
  }
  await openRun(baselines[0].run_id, "analysis");
  await page.getByRole("button", { name: "基于本次结果新建对比" }).click();
  await settings.getByRole("button", { name: "选择已保存布局" }).click();
  await settings.getByLabel("对比布局", { exact: true }).selectOption(String(revisions[0]));
  await settings.getByRole("button", { name: "再选一个布局" }).click();
  await settings.getByLabel("对比布局 2", { exact: true }).selectOption(String(revisions[1]));
  const first = await startComparison(baselines[0].run_id);
  assert.deepEqual(first.candidate_revisions, revisions);
  assert.deepEqual(first.views, ["baseline", "V0001", "V0002"]);
  const others = [];
  for (const baseline of baselines.slice(1)) {
    const { run } = await api(`${endpoint}/${baseline.run_id}/compare`, { candidate_revisions: revisions });
    others.push(await waitForRun(run.run_id));
  }
  await openRun(first.run_id, "compare");
  await table.getByRole("rowheader", { name: new RegExp(`布局 V${revisions[1]}`) }).getByRole("button").click();
  await page.getByRole("heading", { name: new RegExp(`布局 V${revisions[1]}\\s*的改动`) }).waitFor();
  assert.match(await table.innerText(), /楼梯.*一层通道 P1/);
  await page.getByRole("button", { name: "多起点复核", exact: true }).click();
  const paired = page.getByRole("dialog", { name: "多起点复核报告" });
  for (const run of others) await paired.locator(`input[value="${run.run_id}"]`).check();
  await paired.getByRole("button", { name: "比较所选记录（3 组）" }).click();
  await paired.getByRole("heading", { name: "整套布局对比" }).waitFor();
  assert.equal(await paired.getByRole("table", { name: "跨起点候选结论" }).getByRole("row").count(), 4);

  await openRun(baselines[0].run_id, "analysis");
  await page.getByRole("button", { name: "基于本次结果新建对比" }).click();
  await settings.getByRole("button", { name: "搜索组合改动" }).click();
  await settings.getByRole("checkbox", { name: /连接楼梯/ }).check();
  await settings.getByRole("checkbox", { name: /L1.*通道/ }).first().check();
  await settings.getByLabel("候选最多执行数量").fill("2");
  await settings.getByLabel(/最多增加通道面积/).fill("12");
  await settings.getByLabel(/最多拓宽楼梯/).fill("2");
  const combined = await startComparison(baselines[0].run_id);
  assert.equal(combined.views.length, 3);
  await openRun(combined.run_id, "compare");
  await table.getByRole("rowheader", { name: /组合 C0001/ }).waitFor();
  assert.match(await table.innerText(), /未执行/);
  assert.equal(combined.comparison.format, "crowdturb-building-comparison-2");
  assert.equal(await table.getByText("本次建议", { exact: true }).count(), combined.comparison.recommendation.preferred.length);
  const zip = await page.request.get(`${endpoint}/${combined.run_id}/archive`);
  assert.ok(zip.ok());
  await page.getByRole("button", { name: "查看运行记录", exact: true }).click();
  const project = page.getByRole("dialog", { name: "项目与运行记录" });
  await project.getByLabel("选择运行归档 ZIP").setInputFiles({
    name: "组合验收.zip", mimeType: "application/zip", buffer: await zip.body(),
  });
  const archive = page.getByRole("dialog", { name: "归档只读回放" });
  await archive.getByLabel("归档建议摘要").waitFor();
  const preferred = combined.comparison.recommendation.preferred;
  await archive.getByText(preferred.length ? `本次建议 ${preferred.join("、")}` : "没有符合综合改善条件的候选", { exact: true }).waitFor();
  assert.equal(await archive.getByText("按当前规则复核历史记录", { exact: true }).count(), 0);

  await openRun(original, "analysis");
  await page.getByRole("button", { name: "查看受阻与排队" }).click();
  const regions = page.getByRole("table", { name: "区域统计", exact: true });
  await regions.getByRole("rowheader", { name: "一层通道 P1", exact: false }).waitFor();
  await page.getByText("逐人受阻与等待", { exact: true }).click();
  const people = page.getByRole("table", { name: "人员诊断" });
  await people.getByRole("button", { name: /受阻.*秒/ }).first().click();
  await page.getByRole("heading", { name: "人员片段起点" }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开属性面板" }).click();
  assert.ok(await regions.evaluate(el => el.parentElement.clientWidth < el.scrollWidth && el.parentElement.clientWidth <= 390));
  const queuedCase = process.env.STUDIO_QUEUE_RUN;
  if (queuedCase) {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await openRun(queuedCase, "analysis");
    await page.getByRole("button", { name: "查看受阻与排队" }).click();
    await regions.getByRole("row", { name: /出口 E1/ }).getByText("33 / 33", { exact: true }).waitFor();
    await page.getByText("逐人受阻与等待", { exact: true }).click();
    await people.getByRole("button", { name: /等待.*秒/ }).first().click();
    await page.getByRole("heading", { name: "人员片段起点" }).waitFor();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ first_batch: first.run_id, other_starts: others.map(run => run.run_id), automatic: combined.run_id,
    diagnostics: original, queued_case: queuedCase, revisions }));
} finally {
  await browser.close();
}
