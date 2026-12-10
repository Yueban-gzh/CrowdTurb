import assert from "node:assert/strict";
import { chromium } from "playwright";
const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873", writes = process.env.CROWDTURB_STUDIO_ALLOW_WRITES === "1";
const runId = "preview-c4f8b2e83e624e72ac60ac86a86dd3a0";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, reducedMotion: "reduce" });
const errors = [], mutations = [];
page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
page.on("request", (r) => { if (r.method() === "POST" && !r.url().endsWith("/validate")) mutations.push(r.url()); });
const get = async (path) => (await page.request.get(base + path)).json();
const wait = async (fn, label) => { for (let i = 0; i < 120; i++) { if (await fn()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
const field = async (label, value) => { await page.getByLabel(label, { exact: true }).fill(String(value)); await page.getByLabel(label, { exact: true }).press("Enter"); };
const scene = () => page.locator(".scene-host").first().evaluate((el) => el.__studioScene.props.native);
const engine = (fn) => page.locator(".editor-three .scene-host").evaluate((el, source) => Function("e", `return (${source})(e)`)(el.__studioScene), fn.toString());
const point = (x, y) => page.locator(".floor-plan").evaluate((svg, [x, y]) => { const p = svg.createSVGPoint(); p.x = x; p.y = 32 - y; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
const issues = page.getByRole("dialog", { name: "检查与问题", exact: true });
const setup = page.getByRole("dialog", { name: "本次计算设置", exact: true });
try {
  const before = await get("/api/workbench/runs"), savedBefore = await get("/api/workbench/scene/confirmed");
  if (writes) assert.equal(before.runs.length, 0, "use a fresh DB for real writes");
  await page.goto(writes ? base : `${base}/?run=${runId}`); await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "建筑", exact: true }).click(); await page.getByRole("button", { name: "新建场馆", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "新建场馆", exact: true }); await modal.getByLabel("场馆名称").fill("旋转与修正功能检查"); await modal.getByRole("button", { name: "创建场馆草稿" }).click(); await modal.waitFor({ state: "detached" });
  await page.getByLabel("建筑工具", { exact: true }).selectOption("facility"); await field("放置方向（°）", 22.5);
  const placement = await point(8, 24); await page.mouse.click(placement.x, placement.y);
  await wait(async () => (await scene()).floors[0].geometry.facilities.length === 1, "placed at chosen angle");
  assert.equal((await scene()).floors[0].geometry.facilities[0].rotation_deg, 22.5);
  await field("方向（°）", 37.5); const original = structuredClone((await scene()).floors[0].geometry.facilities[0]); assert.equal(original.rotation_deg, 37.5);
  await page.getByLabel("角度吸附", { exact: true }).selectOption("0");
  const handle = await page.getByRole("button", { name: "拖动旋转设施", exact: true }).boundingBox();
  const angle = (37.5 + 90 + 17.3) * Math.PI / 180, target = await point(8 + 1.8 * Math.cos(angle), 24 + 1.8 * Math.sin(angle));
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(target.x, target.y, { steps: 10 }); await page.mouse.up();
  await wait(async () => Math.abs((await scene()).floors[0].geometry.facilities[0].rotation_deg - 37.5) > 1, "actual 2D handle rotates");
  const turned = (await scene()).floors[0].geometry.facilities[0]; assert.ok(Math.abs(turned.rotation_deg - 54.8) < .5); assert.deepEqual(turned.center, original.center);
  await page.getByRole("button", { name: "三维", exact: true }).click(); await page.getByRole("button", { name: "旋转", exact: true }).click();
  await wait(() => engine((e) => !!e.transform?.object && e.transform.mode === "rotate"), "3D rotate tool");
  assert.equal(await engine((e) => e.transform.rotationSnap), null);
  const ring = await engine((e) => { const r = e.renderer.domElement.getBoundingClientRect(), center = e.transformPivot.position.clone(), points = []; for (let i = 0; i < 360; i++) { const a = i * Math.PI / 180, v = center.clone().add(new e.transformPivot.position.constructor(Math.cos(a), 0, Math.sin(a)).multiplyScalar(e.transform.worldPosition.distanceTo(e.camera.position) * .085)); v.project(e.camera); points.push({ x: r.x + (v.x + 1) / 2 * r.width, y: r.y + (1 - v.y) / 2 * r.height }); } return points; });
  let ringStart = null;
  for (let i = 0; i < ring.length; i += 4) { const p = ring[i]; await page.mouse.move(p.x, p.y); if (await engine((e) => e.transform.axis === "Y")) { ringStart = p; break; } }
  if (!ringStart) {
    // Use the visible picker geometry to find a genuine pointer hit.
    const samples = await engine((e) => { const mesh = e.transform._gizmo.picker.rotate.children.find((m) => m.name === "Y"), a = mesh.geometry.attributes.position, r = e.renderer.domElement.getBoundingClientRect(), out = []; for (let i = 0; i < a.count; i += 5) { const v = mesh.position.clone().fromBufferAttribute(a, i).applyMatrix4(mesh.matrixWorld).project(e.camera); out.push({ x: r.x + (v.x + 1) / 2 * r.width, y: r.y + (1 - v.y) / 2 * r.height }); } return out; });
    for (const p of samples) { await page.mouse.move(p.x, p.y); if (await engine((e) => e.transform.axis === "Y")) { ringStart = p; break; } }
  }
  assert.ok(ringStart, "find a visible rotation-ring hit"); const beforeDrag = turned.rotation_deg;
  await page.mouse.down(); await page.mouse.move(ringStart.x + 27, ringStart.y + 13, { steps: 10 }); await page.mouse.up();
  await wait(async () => Math.abs((await scene()).floors[0].geometry.facilities[0].rotation_deg - beforeDrag) > .1, "actual unsnapped 3D rotation");
  const afterDrag = (await scene()).floors[0].geometry.facilities[0]; assert.ok(Math.abs(afterDrag.rotation_deg / 15 - Math.round(afterDrag.rotation_deg / 15)) > .001);
  await field("方向（°）", 37.5);
  await page.getByRole("button", { name: "删除", exact: true }).click(); await wait(async () => (await scene()).floors[0].geometry.facilities.length === 0, "delete");
  await page.getByRole("button", { name: "撤销修改", exact: true }).click(); await wait(async () => (await scene()).floors[0].geometry.facilities.length === 1, "undo delete");
  assert.deepEqual((await scene()).floors[0].geometry.facilities[0], original);
  await page.getByRole("button", { name: "重做修改", exact: true }).click(); await wait(async () => (await scene()).floors[0].geometry.facilities.length === 0, "redo delete");
  await page.getByRole("button", { name: "撤销修改", exact: true }).click(); await page.locator(".tree-items button").filter({ hasText: "服务台 1" }).first().click();
  await field("中心 X（m）", 24); await field("中心 Y（m）", 12.8); await wait(async () => /需要修正/.test(await page.getByTestId("layout-check").innerText()), "real blocked stair");
  await page.getByRole("button", { name: "运行仿真", exact: true }).click(); await setup.getByLabel("候选最多执行数量").fill("3"); await setup.getByLabel("本次修改额度").fill("2.5");
  await setup.getByRole("button", { name: "查看当前输入的问题", exact: true }).click();
  await wait(async () => /楼梯平台被占用/.test(await issues.innerText()), "friendly actual issue"); assert.match(await issues.innerText(), /不会|草稿|保留/);
  await page.screenshot({ path: "output/studio-problems-stair.png", fullPage: true });
  await issues.getByRole("button", { name: "定位：连接楼梯", exact: true }).click(); assert.match(await page.getByTestId("editor-properties").innerText(), /连接楼梯/);
  await page.getByRole("button", { name: "撤销修改", exact: true }).click(); await page.getByRole("button", { name: "撤销修改", exact: true }).click();
  await wait(async () => /检查通过/.test(await page.getByTestId("layout-check").innerText()), "repair and recheck");
  await page.getByRole("button", { name: "运行仿真", exact: true }).click(); assert.equal(await setup.getByLabel("候选最多执行数量").inputValue(), "3"); assert.equal(await setup.getByLabel("本次修改额度").inputValue(), "2.5");
  await setup.getByRole("button", { name: "关闭计算设置", exact: true }).click();
  // Delayed old error must not overwrite a newer real validation result.
  let oldCheckHeld = false, releaseOldCheck;
  const oldCheckGate = new Promise((resolve) => { releaseOldCheck = resolve; });
  await page.route("**/api/workbench/scene/validate", async (route) => { if (!oldCheckHeld) { oldCheckHeld = true; await oldCheckGate; await route.fulfill({ status: 422, json: { error: { message: "显式旧响应样例：楼梯平台被占用" } } }).catch(() => {}); } else await route.continue(); });
  await page.getByRole("button", { name: "检查与问题", exact: true }).click(); await issues.getByRole("button", { name: "重新检查当前布局", exact: true }).click(); await wait(() => oldCheckHeld, "hold older validation");
  await page.getByRole("button", { name: "关闭问题清单", exact: true }).click(); await page.locator(".tree-items button").filter({ hasText: "服务台 1" }).first().click(); await field("中心 X（m）", 8.5);
  await wait(async () => /检查通过/.test(await page.getByTestId("layout-check").innerText()), "newer real geometry check passes"); releaseOldCheck(); await page.waitForTimeout(200); assert.match(await page.getByTestId("layout-check").innerText(), /检查通过/);
  await page.unroute("**/api/workbench/scene/validate"); await field("中心 X（m）", 8); await wait(async () => /检查通过/.test(await page.getByTestId("layout-check").innerText()), "restore exact input after stale-response check");
  await page.route("**/api/workbench/scene/validate", (route) => route.abort("failed"));
  await page.getByRole("button", { name: "检查与问题", exact: true }).click(); await issues.getByRole("button", { name: "重新检查当前布局", exact: true }).click();
  await wait(async () => /暂时无法完成检查/.test(await issues.innerText()), "connection problem separated"); assert.match(await issues.innerText(), /不能据此认定布局有错/);
  await page.unroute("**/api/workbench/scene/validate"); await issues.getByRole("button", { name: "重新检查当前布局", exact: true }).click(); await wait(async () => /当前布局检查通过/.test(await issues.innerText()), "reconnected validation");
  await page.getByRole("button", { name: "关闭问题清单", exact: true }).click();
  await page.locator(".tree-items button").filter({ hasText: "服务台 1" }).first().click(); await page.getByRole("button", { name: "编辑视图复位", exact: true }).click(); await page.screenshot({ path: "output/studio-rotation-settings.png", fullPage: true });
  if (!writes) {
    await page.getByRole("button", { name: "比较", exact: true }).click(); await page.getByRole("button", { name: "检查与问题", exact: true }).click();
    const run = await get(`/api/workbench/runs/${runId}`), candidate = run.run.comparison.candidates.find((c) => ["duplicate", "over_budget", "invalid", "pending"].includes(c.status)); assert.ok(candidate);
    assert.match(await issues.innerText(), new RegExp(candidate.candidate_id)); if (candidate.reasons.length) { const item = issues.locator(`[data-problem-id="candidate:${candidate.candidate_id}"]`); await item.locator("summary").click(); assert.ok((await item.innerText()).includes(candidate.reasons[0])); }
    await page.getByRole("button", { name: "关闭问题清单", exact: true }).click(); await page.getByRole("button", { name: "建筑", exact: true }).click();
  }
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height }); assert.equal(await page.getByRole("button", { name: "撤销修改", exact: true }).isVisible(), true);
    await page.getByRole("button", { name: "检查与问题", exact: true }).click(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await page.screenshot({ path: `output/studio-problems-${width}.png`, fullPage: true }); await page.keyboard.press("Escape"); await issues.waitFor({ state: "detached" });
  }
  await page.setViewportSize({ width: 1600, height: 1100 }); await page.screenshot({ path: "output/studio-rotation-actions.png", fullPage: true });
  if (writes) {
    await page.getByRole("button", { name: "人群", exact: true }).click(); await page.getByRole("button", { name: "全场人群", exact: true }).click();
    await field("一层初始人数", 2); await field("二层初始人数", 2); await field("观察时长", 8); await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
    await page.getByRole("button", { name: "运行仿真", exact: true }).click(); await page.getByRole("button", { name: "检查并开始计算", exact: true }).click(); await page.getByText("计算完成", { exact: true }).first().waitFor({ timeout: 180000 });
    const run = (await get("/api/workbench/runs")).runs[0]; assert.equal(run.status, "succeeded"); const saved = await get(`/api/workbench/runs/${run.run_id}`); assert.equal(saved.scene.floors[0].geometry.facilities[0].rotation_deg, 37.5);
    console.log("REAL:", run.run_id, "37.5-degree facility after actual rotation/undo, issue repair and saved STDDN 4 people / 8 s");
  } else { assert.deepEqual(mutations, []); assert.deepEqual(await get("/api/workbench/runs"), before); assert.deepEqual(await get("/api/workbench/scene/confirmed"), savedBefore); }
  assert.deepEqual(errors, []);
  console.log("PASS: arbitrary placement/numeric/actual 2D and 3D rotation, visible undo/redo and deletion recovery, actual validation issue focus/repair, preserved run settings, network isolation and candidate reasons, 1024/390 controls");
} catch (e) { await page.screenshot({ path: "output/studio-problems-failure.png", fullPage: true }).catch(() => {}); throw e; }
finally { await browser.close(); }
