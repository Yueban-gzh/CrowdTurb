import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8874";
if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES !== "1") throw new Error("Use an isolated DB and explicitly enable writes.");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, reducedMotion: "reduce" });
const page = await context.newPage(), errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => dialog.accept());
const get = async (path) => (await page.request.get(base + path)).json();
const records = [];
const template = await get("/api/workbench/scene");
function experimentScene(people, horizon) {
  const scene = structuredClone(template.building);
  scene.meta.name = `人数与观察时长功能检查：${people}人/${horizon}秒`;
  scene.floors.forEach((floor, index) => {
    floor.geometry.walls = []; floor.geometry.obstacles = []; floor.geometry.facilities = []; floor.geometry.passages = [];
    floor.variable_parameters = [];
    floor.crowd.zones = [{ id: "Z1", name: "测试分布区", polygon: index ? [[3, 22], [45, 22], [45, 29], [3, 29]] : [[3, 3], [45, 3], [45, 10], [3, 10]], count: people / 2, profile: "standing" }];
    floor.exits = [{ id: "E1", name: "南侧出口", side: "S", offset: 22, width: 4 }];
    floor.params.T = horizon;
  });
  scene.stair = { x_m: 24, lower_y_m: 12, upper_y_m: 20, width_m: 2 };
  return scene;
}
try {
  assert.equal((await get("/api/workbench/runs")).runs.length, 0);
  for (const [people, horizon] of [[502, .16], [4, 300]]) {
    await page.goto(base);
    await page.getByRole("button", { name: "修改布局", exact: true }).click();
    await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
    const scene = experimentScene(people, horizon);
    await page.locator('input[type="file"]').setInputFiles({ name: "experiment.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(scene)) });
    await page.getByText("导入校验通过，已打开为新的布局草稿。", { exact: true }).waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "人群", exact: true }).click();
    await page.getByRole("button", { name: "全场人群", exact: true }).click();
    assert.equal(await page.getByLabel("观察时长", { exact: true }).inputValue(), String(horizon));
    assert.equal(await page.getByLabel("观察时长", { exact: true }).getAttribute("max"), null);
    assert.equal(await page.getByLabel("一层初始人数", { exact: true }).getAttribute("max"), null);
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "本次计算设置", exact: true });
    assert.equal(await setup.getByTestId("execution-limit-issues").count(), 0);
    assert.match(await setup.getByLabel("本次输入摘要").innerText(), new RegExp(`共 ${people} 人`));
    await setup.getByText("当前计算资源预算", { exact: true }).click();
    assert.match(await setup.innerText(), /600 秒/);
    await page.screenshot({ path: `output/studio-resources-${people}-${horizon}.png`, fullPage: true });
    await setup.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.getByText("计算完成", { exact: true }).first().waitFor({ timeout: 180000 });
    const run = (await get("/api/workbench/runs")).runs[0];
    assert.equal(run.status, "succeeded");
    const trace = await get(`/api/workbench/runs/${run.run_id}/views/baseline/trajectory`);
    assert.equal(trace.frames[0].agents.length, people);
    assert.equal(trace.frames.at(-1).time_s, horizon);
    if (people === 502) {
      assert.ok(trace.frames.at(-1).agents.length > 0);
      await page.getByRole("button", { name: "分析", exact: true }).click();
      assert.match(await page.locator(".analysis-overview").innerText(), /观察结束仍有/);
    }
    records.push({ run_id: run.run_id, people, horizon, remaining: trace.frames.at(-1).agents.length });
    await page.reload();
    await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  }
  await page.getByRole("button", { name: "人群", exact: true }).click();
  await page.getByRole("button", { name: "全场人群", exact: true }).click();
  await page.getByLabel("一层初始人数", { exact: true }).fill("1000000");
  await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
  await page.getByRole("button", { name: "检查与问题", exact: true }).click();
  const problems = page.getByRole("dialog", { name: "检查与问题", exact: true });
  await problems.getByText("当前检查达到计算资源预算", { exact: true }).waitFor({ timeout: 30000 });
  assert.match(await problems.innerText(), /人数保留|场景和人数保留/);
  assert.deepEqual(errors, []);
  console.log("PASS: real 502-person and 300-second runs, editable inputs, visible resource budgets, incomplete evacuation as result, saved reload", JSON.stringify(records));
} catch (error) {
  await page.screenshot({ path: "output/studio-resources-failure.png", fullPage: true }).catch(() => {});
  throw error;
} finally { await browser.close(); }
