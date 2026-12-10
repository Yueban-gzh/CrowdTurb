import assert from "node:assert/strict";
import { chromium } from "playwright";

// Real writes require a fresh, dedicated database. No external product results.
const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8874";
if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES !== "1") throw new Error("Use a fresh isolated DB and explicitly enable writes.");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => dialog.accept());
const get = async (path) => (await page.request.get(base + path)).json();
const wait = async (fn, label) => { for (let i = 0; i < 160; i++) { if (await fn()) return; await page.waitForTimeout(125); } throw new Error("Timeout: " + label); };
const field = async (label, value) => { await page.getByLabel(label, { exact: true }).fill(String(value)); await page.getByLabel(label, { exact: true }).press("Enter"); };
const check = page.getByTestId("layout-check");
const scene = () => page.locator(".editor-three .scene-host").evaluate((el) => el.__studioScene.props.native);
const point = (x, y) => page.locator(".floor-plan").evaluate((svg, [x, y]) => { const p = svg.createSVGPoint(); p.x = x; p.y = 32 - y; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
try {
  assert.equal((await get("/api/workbench/runs")).runs.length, 0);
  await page.goto(base); await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "建筑", exact: true }).click();
  await page.getByRole("button", { name: "新建场馆", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "新建场馆", exact: true });
  await modal.getByLabel("场馆名称").fill("初始人员分布与设施重叠检查");
  await modal.getByRole("button", { name: "创建场馆草稿" }).click(); await modal.waitFor({ state: "detached" });
  await wait(async () => /检查通过/.test(await check.innerText()), "initial check");
  await page.getByLabel("建筑工具", { exact: true }).selectOption("facility");
  const p = await point(8, 8); await page.mouse.click(p.x, p.y);
  await wait(async () => /检查通过/.test(await check.innerText()), "partial overlap accepted");
  const preview = page.getByLabel("初始起点预览", { exact: true });
  assert.match(await preview.innerText(), /8 人/);
  assert.equal(await page.locator("[data-initial-agent]").count(), 4);
  const native = await scene();
  const response = await page.request.post(base + "/api/workbench/scene/validate", { data: { scene: native } });
  assert.equal(response.status(), 200); const verified = await response.json();
  assert.equal(verified.initial_population.count, 8);
  assert.ok(verified.problems.some((p) => p.level === "warning" && p.msg.includes("剩余空间")));
  const rendered = await page.locator("[data-initial-agent]").evaluateAll((els) => els.map((el) => ({ id: el.getAttribute("data-initial-agent"), x: Number(el.getAttribute("cx")), y: Number(el.getAttribute("cy")) })));
  assert.deepEqual(rendered, verified.initial_population.floors[0].agents.map((a) => ({ id: a.agent_id, x: a.position_m[0], y: a.position_m[1] })));
  await page.getByRole("button", { name: "检查与问题", exact: true }).click();
  const problems = page.getByRole("dialog", { name: "检查与问题", exact: true });
  assert.match(await problems.innerText(), /初始分布区已避开设施/);
  await page.getByRole("button", { name: "关闭问题清单", exact: true }).click();
  await page.getByLabel("显示初始起点", { exact: true }).uncheck(); assert.equal(await page.locator("[data-initial-agent]").count(), 0);
  await page.getByLabel("显示初始起点", { exact: true }).check(); assert.equal(await page.locator("[data-initial-agent]").count(), 4);
  await page.getByRole("button", { name: "三维", exact: true }).click();
  await wait(() => page.locator(".editor-three .scene-host").evaluate((el) => el.__studioScene.initialMarkers.children.reduce((s, child) => s + child.userData.initialCount, 0) === 4), "3D actual starts");
  await page.route("**/api/workbench/scene/validate", (route) => route.abort("failed"));
  await page.getByRole("button", { name: "重新检查", exact: true }).click();
  await wait(async () => /暂时无法检查/.test(await check.innerText()), "connection failure");
  assert.equal(await page.locator(".editor-three .scene-host").evaluate((el) => el.__studioScene.initialMarkers.children.length), 0);
  await page.unroute("**/api/workbench/scene/validate");
  await page.getByRole("button", { name: "重新检查", exact: true }).click();
  await wait(async () => /检查通过/.test(await check.innerText()), "fresh preview restored");
  await page.getByRole("button", { name: "人群", exact: true }).click();
  await page.getByRole("button", { name: "全场人群", exact: true }).click();
  const populationPanel = page.locator(".properties-scroll");
  assert.match(await populationPanel.innerText(), /初始人群总览[\s\S]*全场合计/);
  assert.match(await populationPanel.innerText(), /L1 · 一层[\s\S]*L2 · 二层/);
  assert.equal(await populationPanel.getByRole("button", { name: "应用单区人数" }).count(), 2);
  const zoneInput = populationPanel.getByLabel(/^L1 .*区域人数$/);
  const originalZoneCount = Number(await zoneInput.inputValue());
  await zoneInput.fill(String(originalZoneCount + 1));
  await populationPanel.getByRole("button", { name: "应用单区人数" }).first().click();
  assert.equal((await scene()).floors[0].crowd.zones.reduce((n, zone) => n + zone.count, 0), originalZoneCount + 1);
  await page.getByLabel("撤销修改", { exact: true }).click();
  assert.equal((await scene()).floors[0].crowd.zones.reduce((n, zone) => n + zone.count, 0), originalZoneCount);
  await populationPanel.locator(".population-zone-list li").first().locator(".population-zone-locate").click();
  await page.locator('[data-testid="editor-properties"]').waitFor();
  assert.equal(await page.getByLabel("初始人数", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "全场人群", exact: true }).click();
  await field("一层初始人数", 2); await field("二层初始人数", 2); await field("观察时长", 8);
  assert.match(await populationPanel.innerText(), /现有 4 人 · 调整后 2 人/);
  await page.screenshot({ path: "output/studio-population-overview.png", fullPage: true });
  await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
  await wait(async () => /4 人/.test(await preview.innerText()), "updated population preview");
  await page.getByRole("button", { name: "建筑", exact: true }).click();
  const finalScene = await scene();
  const expected = await (await page.request.post(base + "/api/workbench/scene/validate", { data: { scene: finalScene } })).json();
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `output/studio-population-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.screenshot({ path: "output/studio-population-3d.png", fullPage: true });
  await page.getByRole("button", { name: "运行仿真", exact: true }).click();
  await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
  await wait(async () => {
    const problem = page.getByRole("dialog", { name: "本次计算设置", exact: true }).locator('[role="alert"]');
    if (await problem.count()) throw new Error("Run refused: " + await problem.innerText());
    return (await get("/api/workbench/runs")).runs.length > 0;
  }, "task created after successful save and preflight");
  await page.getByText("计算完成", { exact: true }).first().waitFor({ timeout: 180000 });
  const run = (await get("/api/workbench/runs")).runs[0]; assert.equal(run.status, "succeeded");
  const view = await get(`/api/workbench/runs/${run.run_id}/views/baseline`);
  const trace = await get(`/api/workbench/runs/${run.run_id}/views/baseline/trajectory`);
  const layout = view.scene || (await get(`/api/workbench/runs/${run.run_id}/views/baseline/scene`));
  // Use archived geometry for the upper-floor row offset, never a display guess.
  const geometry = layout.building ? layout : layout.scene;
  const localExpected = expected.initial_population.floors.flatMap((f) => f.agents.map((a) => ({ ...a, position_m: [a.position_m[0], a.position_m[1] + geometry.building.floors[f.floor_index].row * geometry.grid.dy] })));
  assert.deepEqual(trace.frames[0].agents, localExpected);
  assert.equal(trace.source, "stddn"); assert.equal(trace.frames[0].agents.length, 4);
  const saved = await get(`/api/workbench/runs/${run.run_id}`);
  assert.ok(saved.run.comparison.candidates.some((c) => c.metrics));
  for (const row of saved.run.comparison.candidates.filter((c) => c.metrics)) {
    const candidate = await get(`/api/workbench/runs/${run.run_id}/views/${row.candidate_id}/trajectory`);
    assert.deepEqual(candidate.frames[0].agents, trace.frames[0].agents);
    assert.equal(candidate.initial_state_hash, trace.initial_state_hash);
  }
  assert.deepEqual(errors, []);
  console.log("PASS: real partial-overlap placement, matching 2D/3D starts, warning display, toggle/connection freshness, responsive UI, ONNX run and unchanged candidate initial states", run.run_id);
} catch (error) { await page.screenshot({ path: "output/studio-population-failure.png", fullPage: true }).catch(() => {}); throw error; }
finally { await browser.close(); }
