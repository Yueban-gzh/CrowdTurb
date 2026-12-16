import assert from "node:assert/strict";
import { chromium } from "playwright";
const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const writes = process.env.CROWDTURB_STUDIO_ALLOW_WRITES === "1";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [], mutations = [];
page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
page.on("request", (r) => { if (r.method() === "POST" && !r.url().endsWith("/validate")) mutations.push(r.url()); });
const get = async (path) => (await page.request.get(base + path)).json();
const wait = async (fn, label) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
const scene = () => page.locator(".scene-host").first().evaluate((el) => el.__studioScene.props.native);
async function clickPoint(x, y) {
  const pos = await page.locator(".floor-plan").evaluate((svg, [x, y]) => { const p = svg.createSVGPoint(); p.x = x; p.y = 32 - y; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  await page.mouse.move(pos.x, pos.y); await page.mouse.click(pos.x, pos.y);
}
const property = (label) => page.getByLabel(label, { exact: true });
try {
  const before = await get("/api/workbench/runs"), savedBefore = await get("/api/workbench/scene/confirmed");
  if (writes) assert.equal(before.runs.length, 0, "real branch requires a new isolated DB");
  await page.goto(writes ? base : `${base}/?run=preview-c4f8b2e83e624e72ac60ac86a86dd3a0`);
  if (writes) await page.getByRole("button", { name: "修改布局", exact: true }).click();
  await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "布局", exact: true }).click();
  await page.getByRole("button", { name: "新建场馆", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "新建场馆", exact: true });
  await modal.getByLabel("场馆名称").fill("设施目录功能检查"); await modal.getByRole("button", { name: "创建场馆草稿" }).click(); await modal.waitFor({ state: "detached" });
  const presets = [["info", "服务台", 3, 1.2], ["exhibit", "展台", 2, 2], ["kiosk", "售卖亭", 3, 2], ["bench", "座椅", 2, .8], ["equipment", "设备柜", 1.2, .8], ["custom", "自定义设施", 2, 1]];
  for (let i = 0; i < presets.length; i++) {
    const [kind, label, length, width] = presets[i];
    await property("建筑工具").selectOption("facility");
    await page.getByRole("button", { name: `添加${label}`, exact: true }).click();
    assert.match(await page.getByLabel("设施目录", { exact: true }).innerText(), /可修改的示例/);
    if (i === 0) await page.screenshot({ path: "output/studio-facility-catalog.png", fullPage: true });
    await clickPoint(7 + i * 6, 25);
    await wait(async () => (await scene()).floors[0].geometry.facilities.length === i + 1, "click places preset");
    const f = (await scene()).floors[0].geometry.facilities.at(-1);
    assert.equal(f.kind, kind); assert.equal(f.name, `${label} 1`); assert.deepEqual([f.length, f.width], [length, width]); assert.equal(f.effect, "block");
    assert.equal(await property("设施类型").inputValue(), kind); assert.equal(await property("建筑工具").inputValue(), "select");
  }
  await property("建筑工具").selectOption("facility"); await page.getByRole("button", { name: "添加服务台", exact: true }).click(); await clickPoint(8, 20);
  assert.equal((await scene()).floors[0].geometry.facilities.at(-1).name, "服务台 2");
  await property("名称").fill("中庭咨询台"); await property("名称").press("Enter");
  const old = structuredClone((await scene()).floors[0].geometry.facilities.at(-1));
  await property("设施类型").selectOption("bench");
  assert.deepEqual((await scene()).floors[0].geometry.facilities.at(-1), { ...old, kind: "bench" });
  await property("设施类型").selectOption("info");
  await wait(async () => /检查通过/.test(await page.getByTestId("layout-check").innerText()), "presets pass actual geometry validation");
  await page.getByRole("button", { name: "三维", exact: true }).click();
  const shapes = await page.locator(".scene-host").first().evaluate((el) => { const e = el.__studioScene; return e.props.native.floors[0].geometry.facilities.map((f) => ({ kind: f.kind, meshes: e.objectGroups.get(`facility:0:${f.id}`).length })); });
  assert.ok(shapes.find((s) => s.kind === "kiosk").meshes > shapes.find((s) => s.kind === "custom").meshes);
  assert.deepEqual((await scene()).floors[1].geometry.facilities, []);
  await page.screenshot({ path: "output/studio-facilities-3d.png", fullPage: true });
  await property("编辑楼层").selectOption("1");
  await property("建筑工具").selectOption("facility"); await page.getByRole("button", { name: "添加服务台", exact: true }).click(); await clickPoint(24, 1);
  await wait(async () => /检查通过/.test(await page.getByTestId("layout-check").innerText()), "upper unused boundary exit no longer rejects a valid placement");
  const upper = (await scene()).floors[1].geometry.facilities[0]; assert.deepEqual(upper.center, [24, 1]);
  const blocked = structuredClone(await scene()); blocked.floors[0].geometry.facilities.push({ ...upper, id: "LOWER_EXIT_TEST" });
  const rejection = await page.request.post(base + "/api/workbench/scene/validate", { data: { scene: blocked } });
  assert.equal(rejection.status(), 422); assert.match((await rejection.json()).error.message, /一楼.*距出口.*小于/);
  await property("编辑楼层").selectOption("0");
  await page.getByRole("button", { name: "人群", exact: true }).click();
  await page.getByRole("button", { name: "全场人群", exact: true }).click();
  await property("一层初始人数").fill("61"); await property("二层初始人数").fill("61"); await property("观察时长").fill("300");
  await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
  await page.getByRole("button", { name: "运行仿真", exact: true }).click();
  const setup = page.getByRole("dialog", { name: "本次计算设置", exact: true });
  assert.equal(await page.getByTestId("execution-limit-issues").count(), 0);
  assert.match(await page.getByTestId("execution-resource-note").innerText(), /耗时.*内存/);
  assert.equal(await setup.getByRole("button", { name: "检查并开始计算", exact: true }).isEnabled(), true);
  assert.deepEqual(mutations, [], "opening settings creates no saved version or task");
  await page.screenshot({ path: "output/studio-execution-limits.png", fullPage: true });
  await page.getByRole("button", { name: "关闭计算设置", exact: true }).click();
  await property("一层初始人数").fill("2"); await property("二层初始人数").fill("2"); await property("观察时长").fill("8"); await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
  await page.getByRole("button", { name: "运行仿真", exact: true }).click(); assert.equal(await setup.getByRole("button", { name: "检查并开始计算", exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "关闭计算设置", exact: true }).click();
  await page.getByRole("button", { name: "布局", exact: true }).click();
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height }); await property("建筑工具").selectOption("facility");
    assert.equal(await page.getByLabel("设施目录", { exact: true }).getByRole("button").count(), 6);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `output/studio-facilities-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1600, height: 1000 }); await property("建筑工具").selectOption("select");
  await page.reload(); await page.getByRole("button", { name: "恢复布局草稿", exact: true }).click(); await page.getByTestId("unified-editor").waitFor();
  assert.deepEqual((await scene()).floors[0].geometry.facilities.map((f) => f.kind), [...presets.map((p) => p[0]), "info"]);
  assert.equal((await scene()).floors[0].geometry.facilities.at(-1).name, "中庭咨询台");
  assert.equal((await scene()).floors[1].geometry.facilities[0].kind, "info");
  if (writes) {
    await page.getByRole("button", { name: "保存布局", exact: true }).click(); await page.getByText(/场景已保存到本地服务/).waitFor();
    await page.reload(); await page.getByTestId("unified-editor").waitFor();
    assert.equal((await scene()).floors[0].geometry.facilities.at(-1).name, "中庭咨询台");
    await page.getByRole("button", { name: "运行仿真", exact: true }).click(); await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.getByText("计算完成", { exact: true }).first().waitFor({ timeout: 180000 });
    const run = (await get("/api/workbench/runs")).runs[0]; assert.equal(run.status, "succeeded");
    const archived = await get(`/api/workbench/runs/${run.run_id}`); assert.deepEqual(archived.scene.floors[0].geometry.facilities.map((f) => f.kind), [...presets.map((p) => p[0]), "info"]);
    assert.equal(archived.scene.floors[1].geometry.facilities[0].center[1], 1);
    console.log("REAL:", run.run_id, "six facility types, custom name and valid upper near-boundary facility saved/reopened, 4 people / 8 s STDDN");
  } else { assert.deepEqual(mutations, []); assert.deepEqual(await get("/api/workbench/runs"), before); assert.deepEqual(await get("/api/workbench/scene/confirmed"), savedBefore); }
  assert.deepEqual(errors, []);
  console.log("PASS: six facility presets, click footprint placement, names, type/geometry preservation, 3D shapes, floor isolation, draft recovery, upper boundary-exit validation corrected while real exit remains protected, population and 300-second settings accepted without a task until submission, 1024/390 layouts");
} catch (e) { await page.screenshot({ path: "output/studio-facilities-failure.png", fullPage: true }).catch(() => {}); throw e; }
finally { await browser.close(); }
