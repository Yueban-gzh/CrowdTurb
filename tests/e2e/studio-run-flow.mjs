import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const runId = process.env.CROWDTURB_STUDIO_RUN || "preview-c4f8b2e83e624e72ac60ac86a86dd3a0";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const page = await context.newPage(), errors = [], writes = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => { if (r.method() === "POST" && !r.url().endsWith("/validate")) writes.push(r.url()); });
const get = async (path) => (await page.request.get(base + path)).json();
const wait = async (fn, label) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
async function open(extra = "") { await page.goto(`${base}/?run=${runId}${extra}`); await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 }); }
const setup = page.getByRole("dialog", { name: "本次计算设置", exact: true });
const task = page.getByRole("region", { name: "计算任务", exact: true });
try {
  const archive = await get(`/api/workbench/runs/${runId}`), confirmed = await get("/api/workbench/scene/confirmed"), allRuns = await get("/api/workbench/runs");
  await open();
  await page.getByRole("button", { name: "运行仿真", exact: true }).click();
  assert.match(await setup.getByLabel("本次输入摘要").innerText(), /L1.*L2.*共.*观察/s);
  const expectedTotal = archive.scene.floors.reduce((n, f) => n + f.crowd.zones.reduce((n, z) => n + z.count, 0), 0);
  assert.match(await setup.innerText(), new RegExp(`共 ${expectedTotal} 人`));
  assert.equal(await setup.getByLabel("本次比较参数").count(), 0);
  assert.equal(await setup.getByLabel("候选最多执行数量").count(), 0);
  await page.screenshot({ path: "output/studio-run-settings.png", fullPage: true });
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.getByRole("button", { name: "检查并开始计算", exact: true }).isVisible(), true);
    await page.screenshot({ path: `output/studio-run-settings-${width}.png`, fullPage: true });
  }
  await page.keyboard.press("Escape"); assert.equal(await setup.count(), 0);
  assert.deepEqual(writes, []);
  await page.setViewportSize({ width: 1600, height: 1000 });

  const building910 = process.env.CROWDTURB_STUDIO_BUILDING_910_RUN;
  if (building910) {
    await page.goto(`${base}/?run=${building910}`);
    await page.getByTestId("scene-canvas").first().waitFor();
    await page.getByRole("button", { name: "分析", exact: true }).click();
    const stalled = page.getByRole("button", { name: /定位一层.*192 人/ });
    await stalled.click();
    const selected = page.getByTestId("selected-hotspot");
    assert.match(await selected.innerText(), /末段停留最集中的网格/);
    await selected.getByRole("button", { name: "从此热点新建对比", exact: true }).click();
    assert.match(await setup.innerText(), /一层 · 100.00 s/);
    await setup.getByLabel("选择构件").selectOption("exit:0:E1");
    assert.match(await setup.innerText(), /原开口宽度 2 m/);
    await setup.getByLabel("目标值").fill("4");
    await setup.getByRole("button", { name: "开始方案对比" }).click();
    assert.match(await setup.getByRole("alert").innerText(), /超出本次拓宽额度/);
    await setup.getByLabel("目标值").fill("3");
    await setup.getByRole("button", { name: "添加目标值" }).click();
    await setup.getByRole("spinbutton", { name: "目标值 2", exact: true }).fill("3");
    await setup.getByRole("button", { name: "开始方案对比" }).click();
    assert.match(await setup.getByRole("alert").innerText(), /不同的目标值/);
    await setup.getByRole("spinbutton", { name: "目标值 2", exact: true }).fill("2.6");
    assert.equal(await setup.getByRole("button", { name: "开始方案对比" }).isEnabled(), true);
    await setup.getByRole("button", { name: "关闭计算设置" }).click();
    assert.equal(await setup.count(), 0);
    await open();
  }

  // Explicit UI response fixtures: these do not represent solver execution.
  const fixtureId = "fixture-ui-task-progress";
  let phase = "offline";
  await page.route(`**/api/workbench/runs/${fixtureId}`, async (route) => {
    if (phase === "offline") return route.fulfill({ status: 503, json: { error: { message: "测试状态读取暂不可用" } } });
    const progress = phase === "candidates"
      ? { stage: "candidates", attempts: 2, max_runs: 2, candidates: [{ candidate_id: "D1", status: "evaluated" }, { candidate_id: "D2", status: "running" }, { candidate_id: "D3", status: "over_budget", reasons: ["测试：超过通道新增面积额度"] }] }
      : { stage: "baseline", attempts: 0, max_runs: 2, candidates: [] };
    return route.fulfill({ json: { run: { run_id: fixtureId, status: phase === "failed" ? "failed" : "running", progress, error: phase === "failed" ? { message: "测试失败：请检查出口与楼梯连接。" } : null, confirmed_scene_revision: confirmed.building.meta.revision }, scene: archive.scene } });
  });
  await open(`&task=${fixtureId}`);
  await task.getByRole("button", { name: "重新连接任务", exact: true }).waitFor();
  assert.match(await task.innerText(), /不会重复提交/);
  phase = "baseline";
  await page.getByRole("button", { name: "重新连接任务", exact: true }).click();
  await wait(async () => /计算当前布局/.test(await task.innerText()), "reconnected fixture baseline");
  phase = "candidates";
  await wait(async () => /已开始 2 次.*上限 2 次.*已完成 1 个/.test(await task.innerText()), "candidate counts independent");
  assert.match(await task.locator('[data-candidate="D3"]').innerText(), /超出修改额度.*超过通道/s);
  assert.equal(await task.getByRole("progressbar").count(), 0);
  await page.screenshot({ path: "output/studio-task-progress-fixture.png", fullPage: true });
  phase = "failed";
  await wait(async () => /测试失败/.test(await task.innerText()), "fixture failure guidance");
  await task.getByRole("button", { name: "返回检查输入", exact: true }).click();
  await wait(async () => /已保存 V/.test(await page.getByTestId("version-context").innerText()), "saved input recovery");

  // A cancelled saved-layout comparison must inspect the same version as retry.
  const original = confirmed.building.meta.revision, revision = original + 4243;
  const candidate = structuredClone(confirmed.building);
  candidate.meta.revision = revision;
  candidate.meta.name = "测试候选布局";
  candidate.stair.width_m = candidate.stair.width_m === 1.8 ? 2 : 1.8;
  const comparisonId = "fixture-ui-task-comparison", comparison = {
    run_id: comparisonId, baseline_run_id: runId, confirmed_scene_revision: original, status: "failed",
  };
  let job = { ...comparison, candidate_revision: revision, error: { code: "task_cancelled", message: "已取消布局比较。" } };
  let unavailable = true;
  await page.route(`**/api/workbench/runs/${comparisonId}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { run: job, scene: confirmed.building } }) : route.continue());
  await page.route(`**/api/workbench/scene/confirmed/${revision}`, route => {
    if (route.request().method() !== "GET") return route.continue();
    if (unavailable) return route.fulfill({ status: 404, json: { error: { message: "测试候选暂不可读" } } });
    return route.fulfill({ json: { building: candidate } });
  });
  await open(`&task=${comparisonId}`);
  const inspect = task.getByRole("button", { name: `检查候选布局 V${revision}`, exact: true });
  await inspect.waitFor();
  assert.ok((await task.innerText()).includes(`原方案 V${original} · 候选布局 V${revision}`));
  const beforeInspect = page.url();
  await inspect.click();
  await task.getByText(/测试候选暂不可读/).waitFor();
  assert.equal(page.url(), beforeInspect);
  unavailable = false;
  await inspect.click();
  await page.waitForURL(url => url.searchParams.get("layout") === String(revision) && !url.searchParams.has("task"));
  await page.getByTestId("version-context").getByText(`已保存 V${revision} · 待计算`).waitFor();
  assert.equal(Number(await page.getByLabel("楼梯设计宽度", { exact: true }).inputValue()), candidate.stair.width_m);

  // A parameter failure keeps the original targets visible and opens the baseline.
  job = { ...comparison, optimization: { parameter: { type: "stair_width" }, target_values: [1.5, 2.5] },
    error: { message: "测试参数比较失败。" } };
  await open(`&task=${comparisonId}`);
  await task.getByText(/连接楼梯 · 设计宽度 · 目标 1.5、2.5 m/).waitFor();
  await task.getByRole("button", { name: "返回检查输入", exact: true }).click();
  await page.waitForURL(url => url.searchParams.get("layout") === String(original) && !url.searchParams.has("task"));
  await page.getByTestId("version-context").getByText(`已保存 V${original} · 待计算`).waitFor();
  assert.equal(Number(await page.getByLabel("楼梯设计宽度", { exact: true }).inputValue()), confirmed.building.stair.width_m);
  assert.deepEqual(writes, []);

  // Isolated browser fixture for validation failure; no request reaches the API.
  const invalidContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const invalid = await invalidContext.newPage(); let created = 0;
  await invalid.route("**/api/workbench/scene/confirmed", async (route) => route.request().method() === "POST" ? route.fulfill({ json: { building: { ...archive.scene, meta: { ...archive.scene.meta, revision: 4242 } } } }) : route.continue());
  await invalid.route("**/api/workbench/scene/validate", (route) => route.fulfill({ status: 422, json: { error: { message: "测试校验失败：一楼楼梯平台无法到达出口。" } } }));
  await invalid.route("**/api/workbench/runs", (route) => { if (route.request().method() === "POST") created++; return route.continue(); });
  await invalid.goto(`${base}/?run=${runId}`); await invalid.getByTestId("scene-canvas").waitFor();
  await invalid.getByRole("button", { name: "运行仿真", exact: true }).click();
  await invalid.getByRole("button", { name: "检查并开始计算", exact: true }).click();
  await invalid.getByRole("dialog", { name: "本次计算设置" }).getByRole("alert").waitFor();
  assert.match(await invalid.getByRole("dialog").innerText(), /一楼楼梯平台/); assert.equal(created, 0);
  assert.equal(await invalid.getByRole("button", { name: "返回调整", exact: true }).isEnabled(), true);
  await invalidContext.close();

  const uncertainContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const uncertain = await uncertainContext.newPage(); let submissions = 0;
  await uncertain.route("**/api/workbench/scene/confirmed", (route) => route.request().method() === "POST" ? route.fulfill({ json: { building: { ...archive.scene, meta: { ...archive.scene.meta, revision: 4242 } } } }) : route.continue());
  await uncertain.route("**/api/workbench/scene/validate", (route) => route.fulfill({ json: { scene: archive.scene } }));
  await uncertain.route("**/api/workbench/runs", (route) => { if (route.request().method() === "POST") { submissions++; return route.abort("failed"); } return route.continue(); });
  await uncertain.goto(`${base}/?run=${runId}`); await uncertain.getByTestId("scene-canvas").waitFor();
  await uncertain.getByRole("button", { name: "运行仿真", exact: true }).click();
  await uncertain.getByRole("button", { name: "检查并开始计算", exact: true }).click();
  await uncertain.getByRole("button", { name: "先查看计算记录", exact: true }).waitFor();
  assert.equal(submissions, 1); assert.match(await uncertain.getByRole("dialog").innerText(), /未能确认任务是否创建/);
  await uncertain.getByRole("button", { name: "先查看计算记录", exact: true }).click();
  await uncertain.getByRole("dialog", { name: "项目与运行记录", exact: true }).waitFor();
  assert.equal(submissions, 1); await uncertainContext.close();

  if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES === "1") {
    await open();
    await page.getByRole("button", { name: "人群", exact: true }).click();
    await page.getByLabel("一层初始人数", { exact: true }).fill("2");
    await page.getByLabel("二层初始人数", { exact: true }).fill("2");
    // A small source run may already have two people per floor and last 8 s.
    const duration = page.getByLabel("观察时长", { exact: true });
    const seconds = Number(await duration.inputValue()) === 8 ? 10 : 8;
    await duration.fill(String(seconds));
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    assert.equal(await setup.count(), 0); // unapplied population inputs are not silently ignored
    assert.match(await page.locator(".toast").innerText(), /尚未应用/);
    await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("task"), { timeout: 15000 });
    const taskId = new URL(page.url()).searchParams.get("task");
    await page.reload();
    await page.waitForURL((url) => url.searchParams.get("run") === taskId && !url.searchParams.has("task"), { timeout: 120000 });
    await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
    const computed = await get(`/api/workbench/runs/${taskId}`);
    assert.equal(computed.run.status, "succeeded");
    assert.equal(computed.scene.floors[0].params.T, seconds);
    assert.deepEqual(computed.run.views, ["baseline"]);
    assert.equal(computed.run.comparison, null);
    assert.ok(computed.run.confirmed_scene_revision);
    assert.match(await task.innerText(), /计算完成/);
    assert.equal(writes.filter((url) => new URL(url).pathname === "/api/workbench/runs").length, 1);
    await page.screenshot({ path: "output/studio-task-real-complete.png", fullPage: true });
    await page.reload();
    await page.getByTestId("scene-canvas").first().waitFor();
    await page.getByRole("button", { name: "分析", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "分析", exact: true }).getAttribute("aria-current"), "page");
    await page.getByRole("button", { name: "基于本次结果新建对比", exact: true }).click();
    await setup.getByLabel("选择构件").selectOption("stair");
    await setup.getByRole("button", { name: /参数试验/ }).click();
    await setup.getByLabel("候选最多执行数量").fill("");
    await setup.getByRole("button", { name: "开始方案对比", exact: true }).click();
    assert.match(await setup.getByRole("alert").innerText(), /1～6/);
    await setup.getByRole("button", { name: "返回单项对比" }).click();
    const originalWidth = computed.scene.stair.width_m;
    const target = originalWidth > 1 ? 1 : 2;
    await setup.getByLabel("目标值").fill(String(target));
    await setup.getByRole("button", { name: "开始方案对比", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("task"));
    const compareId = new URL(page.url()).searchParams.get("task");
    await page.waitForURL((url) => url.searchParams.get("run") === compareId && !url.searchParams.has("task"), { timeout: 120000 });
    const comparison = await get(`/api/workbench/runs/${compareId}`);
    assert.equal(comparison.run.baseline_run_id, taskId);
    assert.deepEqual(comparison.run.views, ["baseline", "S0001"]);
    assert.deepEqual(comparison.run.comparison.candidates[0].changes, [{ stair_width_m: target }]);
    assert.deepEqual(await get(`/api/workbench/runs/${compareId}/views/baseline/trajectory`), await get(`/api/workbench/runs/${taskId}/views/baseline/trajectory`));
    await page.getByTestId("compared-change").waitFor();
    assert.equal(await page.getByRole("button", { name: "比较", exact: true }).getAttribute("aria-current"), "page");
    // The comparison metadata is available before the on-demand candidate arrives.
    await page.getByTestId("scene-canvas").nth(1).waitFor();
    assert.equal(await page.getByTestId("scene-canvas").count(), 2);
    assert.deepEqual(await page.locator(".scene-host").evaluateAll(hosts =>
      hosts.map(host => host.__studioScene.props.view.key)), ["baseline", "S0001"]);
    assert.deepEqual(await get(`/api/workbench/runs/${taskId}`), computed);
    await page.getByRole("button", { name: "查看原方案运行记录", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("run") === taskId);
    console.log("PASS: real STDDN baseline run, refresh, exact one-candidate comparison, archived trajectory reused and original result reopened", taskId, compareId);
  } else {
    assert.deepEqual(await get("/api/workbench/scene/confirmed"), confirmed);
    assert.deepEqual(await get("/api/workbench/runs"), allRuns);
    assert.deepEqual(writes, []);
  }
  assert.deepEqual(await get(`/api/workbench/runs/${runId}`), archive);
  assert.deepEqual(errors, []);
  console.log("PASS: actual input setup, declared parameter choices, empty counts, mobile dialogs, Escape, explicit response fixtures for disconnect/reconnect/states/failure, rejected validation without task, original archive preserved; no pageerror");
} finally { await context.close(); await browser.close(); }
