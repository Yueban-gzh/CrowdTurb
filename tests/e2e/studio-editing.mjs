import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const runId = process.env.CROWDTURB_STUDIO_RUN || "preview-c4f8b2e83e624e72ac60ac86a86dd3a0";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [], mutations = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => { if (r.method() === "POST" && !r.url().endsWith("/validate")) mutations.push(r.url()); });
const wait = async (predicate, label) => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
const engine = (fn) => page.locator(".scene-host").first().evaluate((el, source) => Function("engine", `return (${source})(engine)`)(el.__studioScene), fn.toString());
const native = () => engine((e) => e.props.native);
const choose = async (name, index = 0) => page.locator(".tree-items button").filter({ hasText: name }).nth(index).click();
const apply = () => page.getByRole("button", { name: "检查并应用修改", exact: true }).click();
const discard = () => page.getByRole("button", { name: "放弃本次输入", exact: true }).click();
const undo = async () => { await page.getByRole("button", { name: "撤销修改", exact: true }).click(); };

try {
  const archiveBefore = await (await page.request.get(`${base}/api/workbench/runs/${runId}`)).json();
  const confirmedBefore = await (await page.request.get(`${base}/api/workbench/scene/confirmed`)).json();
  await page.goto(`${base}/?run=${runId}`);
  await page.getByTestId("scene-canvas").waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "建筑", exact: true }).click();

  await choose("南侧主入口");
  assert.match(await page.locator(".object-editor").innerText(), /允许 5～9 m/);
  await page.getByLabel("出口宽度", { exact: true }).fill("10");
  assert.equal(await page.getByRole("button", { name: "保存场景", exact: true }).isDisabled(), true);
  await choose("南入口通道");
  assert.match(await page.locator(".property-object").innerText(), /南侧主入口/); // pending input is retained
  await apply();
  assert.match(await page.locator(".parameter-error").innerText(), /5～9/);
  assert.equal((await native()).floors[0].exits[0].width, 7);
  await page.getByLabel("出口宽度", { exact: true }).fill(""); await apply();
  assert.match(await page.locator(".parameter-error").innerText(), /5～9/);
  await page.getByLabel("出口宽度", { exact: true }).fill("8"); await apply();
  await wait(async () => (await native()).floors[0].exits[0].width === 8, "validated exit draft");
  assert.equal((await native()).floors[0].exits[0].offset, 20.5);
  assert.equal((await native()).floors[0].variable_parameters[0].current_value, 8);
  assert.equal(await page.getByRole("button", { name: "播放回放", exact: true }).isDisabled(), true);
  assert.match(await page.locator(".draft-timeline").innerText(), /没有计算结果/);
  await undo();
  await wait(async () => (await native()).floors[0].exits[0].width === 7, "undo exit");
  assert.equal(await page.getByRole("button", { name: "播放回放", exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "重做修改", exact: true }).click();
  await wait(async () => (await native()).floors[0].exits[0].width === 8, "redo exit");

  await choose("南入口通道");
  await page.getByLabel("通道净宽", { exact: true }).fill("6.6"); await apply();
  await wait(async () => (await native()).floors[0].geometry.passages[0].width === 6.6, "passage draft");
  assert.equal((await native()).floors[1].geometry.passages[0].width, 7);
  const passage = await engine((e) => e.objectGroups.get("passage:0:P1")[0].geometry.parameters);
  assert.equal(passage.width, 6.6); // geometry follows actual draft

  await choose("中庭服务台");
  assert.equal(await page.getByLabel("纵向位置 Y", { exact: true }).count(), 0); // no undeclared Y editing
  const beforeInvalid = await native();
  await page.getByLabel("横向位置 X", { exact: true }).fill("27"); await apply();
  await wait(async () => await page.locator(".parameter-error").count() > 0, "authoritative allowed-region rejection");
  assert.match(await page.locator(".parameter-error").innerText(), /允许|区域|越界/);
  assert.deepEqual(await native(), beforeInvalid);
  await page.getByLabel("横向位置 X", { exact: true }).fill("25"); await apply();
  await wait(async () => (await native()).floors[0].geometry.facilities[0].center[0] === 25, "facility position");
  assert.equal(await engine((e) => e.outline.children.some((o) => o.userData.editingRegion)), true);
  await page.getByRole("button", { name: "2D", exact: true }).click();
  await page.getByLabel("查看楼层", { exact: true }).selectOption("0");
  await page.getByRole("button", { name: "定位所选构件", exact: true }).click();
  await page.screenshot({ path: "output/studio-editing-facility.png", fullPage: true });

  await page.locator(".floor-header").nth(1).click();
  await choose("中庭服务台", 1);
  assert.equal(await page.getByLabel("横向位置 X", { exact: true }).inputValue(), "24");
  await page.getByLabel("横向位置 X", { exact: true }).fill("25.5"); await apply();
  await wait(async () => (await native()).floors[1].geometry.facilities[0].center[0] === 25.5, "upper floor independent edit");
  assert.equal((await native()).floors[0].geometry.facilities[0].center[0], 25);
  await choose("西北咖啡亭");
  await page.getByLabel("旋转角度", { exact: true }).fill("45"); await apply();
  await wait(async () => await page.locator(".parameter-error").count() > 0, "invalid footprint rotation");
  assert.equal((await native()).floors[0].geometry.facilities[1].rotation_deg, 0);
  await discard();
  await page.getByLabel("旋转角度", { exact: true }).fill("90"); await apply();
  await wait(async () => (await native()).floors[0].geometry.facilities[1].rotation_deg === 90, "valid rotation");
  await choose("北侧休息凳");
  assert.match(await page.locator(".object-editor").innerText(), /固定构件/);
  assert.equal(await page.locator(".object-editor input").count(), 0);
  await choose("西侧疏散门");
  assert.match(await page.locator(".object-editor").innerText(), /未声明可调宽度/);
  await choose("南入口通道");
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByLabel("查看楼层", { exact: true }).selectOption("-1");
  await page.getByRole("button", { name: "适应全场", exact: true }).click();
  await page.screenshot({ path: "output/studio-editing-workspace.png", fullPage: true });
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    if (width < 900) await page.getByRole("button", { name: "打开属性面板", exact: true }).click();
    assert.equal(await page.getByLabel("通道净宽", { exact: true }).isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `output/studio-editing-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  const edited = await native();
  if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES === "1") {
    // Only enable on a disposable database copy. No archive is deleted.
    await page.getByRole("button", { name: "人群", exact: true }).click();
    await page.getByLabel("一层初始人数", { exact: true }).fill("2");
    await page.getByLabel("二层初始人数", { exact: true }).fill("2");
    await page.getByLabel("观察时长", { exact: true }).fill("8");
    await page.getByRole("button", { name: "应用到场景草稿", exact: true }).click();
    await page.getByRole("button", { name: "保存场景", exact: true }).click();
    await wait(async () => /场景已保存到本地服务/.test(await page.locator(".toast").innerText()), "real save");
    const expected = await native();
    const saved = await (await page.request.get(`${base}/api/workbench/scene/confirmed`)).json();
    // E assigns a saved revision and source metadata. Check geometry and parameter
    // declarations exactly, then use the actual saved snapshot for restoration.
    assert.deepEqual(saved.building.floors, expected.floors);
    assert.deepEqual(saved.building.stair, expected.stair);
    await page.getByRole("button", { name: "打开项目", exact: true }).click();
    await page.getByRole("button", { name: "恢复保存场景", exact: true }).click();
    await wait(async () => await page.locator(".modal").count() === 0, "restore saved");
    assert.deepEqual(await native(), saved.building);
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("task"), { timeout: 15000 });
    const taskId = new URL(page.url()).searchParams.get("task");
    await page.reload();
    await page.waitForURL((url) => url.searchParams.get("run") === taskId && !url.searchParams.has("task"), { timeout: 120000 });
    await page.getByTestId("scene-canvas").waitFor({ timeout: 30000 });
    const result = await (await page.request.get(`${base}/api/workbench/runs/${taskId}`)).json();
    assert.equal(result.run.status, "succeeded");
    assert.deepEqual(result.scene.floors, expected.floors);
    assert.deepEqual(result.scene.stair, expected.stair);
    assert.notEqual(result.run.input_hash, archiveBefore.run.input_hash);
    assert.match(await page.locator(".result-context").innerText(), /4 人 · 8 s/);
    assert.equal(result.scene.floors[0].exits[0].width, edited.floors[0].exits[0].width);
    const artifacts = await engine((e) => ({ trace: e.props.view.trajectory.input_hash, geometry: e.props.view.scene.provenance.input_hash, analysis: e.props.view.analysis.input_hash }));
    assert.equal(artifacts.trace, artifacts.geometry); assert.equal(artifacts.trace, artifacts.analysis);
    console.log("PASS: real save/restore and STDDN run retain exit, passage, both-floor facilities and rotation; refresh reconnects and artifacts share identity", taskId);
  } else {
    assert.deepEqual(mutations, []);
    assert.deepEqual(await (await page.request.get(`${base}/api/workbench/scene/confirmed`)).json(), confirmedBefore);
  }
  const archiveAfter = await (await page.request.get(`${base}/api/workbench/runs/${runId}`)).json();
  assert.deepEqual(archiveAfter, archiveBefore);
  assert.deepEqual(errors, []);
  await page.goto(`${base}/?run=${runId}`); // leave original archive open
  await page.getByTestId("scene-canvas").waitFor({ timeout: 30000 });
  console.log("PASS: ranges, permissions, pending input, failed geometry atomicity, undo/redo, floor isolation, actual meshes, allowed-region overlay, responsive controls and unchanged archive; no pageerror");
} finally { await browser.close(); }
