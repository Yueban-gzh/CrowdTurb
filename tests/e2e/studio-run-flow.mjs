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
  await page.getByLabel("候选最多执行数量", { exact: true }).fill("");
  await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
  assert.match(await setup.getByRole("alert").innerText(), /1～6/);
  await page.getByLabel("候选最多执行数量", { exact: true }).fill("2");
  const options = await page.getByLabel("本次比较参数", { exact: true }).locator("option").evaluateAll((els) => els.map((e) => ({ value: e.value, text: e.textContent })));
  assert.ok(options.some((o) => /L2.*通道/.test(o.text)));
  const rotation = options.find((o) => /L1.*旋转/.test(o.text));
  await page.getByLabel("本次比较参数", { exact: true }).selectOption(rotation.value);
  assert.match(await setup.innerText(), /额度为 0/);
  assert.equal(await page.getByLabel("本次修改额度", { exact: true }).inputValue(), "0");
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
    await page.getByLabel("观察时长", { exact: true }).fill("8");
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    assert.equal(await setup.count(), 0); // unapplied population inputs are not silently ignored
    assert.match(await page.locator(".toast").innerText(), /尚未应用/);
    await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    const upperPassage = options.find((o) => /L2.*通道/.test(o.text));
    await page.getByLabel("本次比较参数", { exact: true }).selectOption(upperPassage.value);
    await page.getByLabel("候选最多执行数量", { exact: true }).fill("2");
    await page.getByLabel("本次修改额度", { exact: true }).fill("100");
    await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("task"), { timeout: 15000 });
    const taskId = new URL(page.url()).searchParams.get("task");
    await page.reload();
    await page.waitForURL((url) => url.searchParams.get("run") === taskId && !url.searchParams.has("task"), { timeout: 120000 });
    await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
    const computed = await get(`/api/workbench/runs/${taskId}`);
    assert.equal(computed.run.status, "succeeded");
    assert.deepEqual(computed.run.optimization.parameter, JSON.parse(upperPassage.value));
    assert.equal(computed.run.optimization.max_runs, 2);
    assert.equal(computed.run.optimization.limits.passage_added_area_m2, 100);
    assert.equal(Object.keys(computed.run.optimization.limits).length, 5);
    assert.ok(computed.run.confirmed_scene_revision);
    assert.match(await task.innerText(), /计算完成/);
    for (const row of computed.run.comparison.candidates) {
      const visible = task.locator(`[data-candidate="${row.candidate_id}"]`);
      assert.equal(await visible.count(), 1);
      if (row.reasons.length) assert.ok((await visible.innerText()).includes(row.reasons[0]));
    }
    assert.equal(writes.filter((url) => new URL(url).pathname === "/api/workbench/runs").length, 1);
    await page.screenshot({ path: "output/studio-task-real-complete.png", fullPage: true });
    await task.getByRole("button", { name: "查看分析", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "分析", exact: true }).getAttribute("aria-current"), "page");
    await task.locator(".run-task-toggle").click();
    await task.getByRole("button", { name: "比较方案", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "比较", exact: true }).getAttribute("aria-current"), "page");
    console.log("PASS: real four-person STDDN upper-floor passage comparison receives exact parameter/budget, creates one saved input and one task, refresh reconnects, final states match API and result actions work", taskId);
  } else {
    assert.deepEqual(await get("/api/workbench/scene/confirmed"), confirmed);
    assert.deepEqual(await get("/api/workbench/runs"), allRuns);
    assert.deepEqual(writes, []);
  }
  assert.deepEqual(await get(`/api/workbench/runs/${runId}`), archive);
  assert.deepEqual(errors, []);
  console.log("PASS: actual input setup, declared parameter choices, empty counts, mobile dialogs, Escape, explicit response fixtures for disconnect/reconnect/states/failure, rejected validation without task, original archive preserved; no pageerror");
} finally { await context.close(); await browser.close(); }
