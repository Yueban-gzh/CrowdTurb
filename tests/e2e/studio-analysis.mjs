import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const runId = process.env.CROWDTURB_STUDIO_RUN || "preview-c4f8b2e83e624e72ac60ac86a86dd3a0";
const emptyStairRunId = process.env.CROWDTURB_STUDIO_EMPTY_STAIR_RUN || "preview-8606a5298618441287ff850c4511dbeb";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [], requests = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) requests.push({ method: r.method(), url: r.url() }); });
const get = async (path) => (await page.request.get(base + path)).json();
const wait = async (fn, label) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
const engine = (fn) => page.locator(".scene-host").first().evaluate((el, text) => Function("e", `return (${text})(e)`)(el.__studioScene), fn.toString());
const selected = page.getByTestId("selected-hotspot");
const setRange = async (value) => page.getByLabel("回放时刻", { exact: true }).evaluate((el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(value)); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, value);
try {
  const before = await get(`/api/workbench/runs/${runId}`);
  const analysisBefore = await get(`/api/workbench/runs/${runId}/views/baseline/analysis`);
  const savedBefore = await get("/api/workbench/scene/confirmed");
  const runsBefore = await get("/api/workbench/runs");
  await page.goto(`${base}/?run=${runId}`);
  await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  const original = await engine((e) => ({ native: e.props.native, positions: e.props.view.trajectory.frames[0].agents, hash: e.props.view.trajectory.input_hash }));
  await page.getByRole("button", { name: "分析", exact: true }).click();
  assert.match(await page.locator(".analysis-overview").innerText(), new RegExp(analysisBefore.metrics.congestion_area_time.value.toFixed(2)));
  assert.match(await page.locator(".analysis-overview").innerText(), /全场/);
  await page.getByRole("button", { name: "显示密度图", exact: true }).click();
  await wait(() => engine((e) => e.heatLayers.some(l => l.mesh.visible && l.field.some(v => v > 0))), "current-frame heat");
  assert.match(await page.locator(".heat-legend").innerText(), /当前帧[\s\S]*保存帧/);
  await page.getByText("怎样理解网格和门槛", { exact: true }).click();
  assert.match(await page.locator(".analysis-method").innerText(), /1 人占满一格约 2.78[\s\S]*严格大于 1.5[\s\S]*单人占格也可能超门槛/);

  for (const zone of ["lower", "upper", "stair"]) {
    await page.getByLabel("热点位置筛选", { exact: true }).selectOption(zone);
    const item = page.locator(".hotspot-list > button").first();
    await item.click();
    await selected.waitFor();
    const focus = await engine((e) => ({ hotspot: e.props.hotspot, time: e.props.time, floor: e.props.floor, marker: e.hotspotMarker.visible, target: e.controls.target.toArray(), expected: e.displayPoint(e.props.hotspot.x, e.props.hotspot.y, 0.1) }));
    assert.equal(focus.hotspot.zone, zone); assert.equal(focus.time, focus.hotspot.start_time_s);
    assert.equal(focus.floor, zone === "lower" ? 0 : zone === "upper" ? 1 : -1);
    assert.equal(focus.marker, true);
    assert.ok(focus.target.every((v, i) => Math.abs(v - focus.expected[i]) < 1e-5));
    const raw = analysisBefore.hotspots.find((h) => h.ix === focus.hotspot.ix && h.iy === focus.hotspot.iy && h.start_time_s === focus.hotspot.start_time_s);
    assert.equal(raw.peak_density, focus.hotspot.peak_density); assert.equal(raw.observed_duration_s, focus.hotspot.observed_duration_s);
    const expected = await engine((e) => { const frame = e.props.view.trajectory.frames.findLast((f) => f.time_s <= e.props.time), h = e.props.hotspot, g = e.props.view.scene.grid; return frame.agents.filter((a) => Math.floor((a.position_m[0] - g.origin[0]) / g.dx) === h.ix && Math.floor((a.position_m[1] - g.origin[1]) / g.dy) === h.iy).length / g.dx / g.dy; });
    assert.equal(await page.getByTestId("selected-cell-density").innerText(), `${expected.toFixed(2)} 人/m²`);
  }
  await page.screenshot({ path: "output/studio-analysis-hotspot-3d.png", fullPage: true });
  await page.getByRole("button", { name: "2D", exact: true }).click();
  await page.getByRole("button", { name: "回到这段记录起点", exact: true }).click();
  assert.equal(await engine((e) => e.camera.isOrthographicCamera), true);
  await setRange(20.16);
  await wait(async () => /20.16/.test(await page.getByTestId("current-time").innerText()), "timeline cursor");
  assert.match(await page.locator(".analysis-sample").innerText(), /20.00 s 保存帧[\s\S]*20.16 s/);
  assert.equal(await engine((e) => e.hotspotMarker.visible), true);
  await page.getByRole("img", { name: /选中网格密度/ }).click({ position: { x: 85, y: 35 } });
  assert.notEqual(await page.getByTestId("current-time").innerText(), "20.16");
  await page.getByRole("button", { name: "回到这段记录起点", exact: true }).click();
  await page.screenshot({ path: "output/studio-analysis-hotspot-2d.png", fullPage: true });
  await page.getByLabel("热点排序", { exact: true }).selectOption("peak");
  const countBefore = await page.locator(".hotspot-list > button").count();
  if (await page.getByRole("button", { name: /再显示 12 条/ }).count()) {
    await page.getByRole("button", { name: /再显示 12 条/ }).click();
    assert.ok(await page.locator(".hotspot-list > button").count() > countBefore);
  }
  await page.getByLabel("结果方案", { exact: true }).selectOption("S0002");
  await wait(async () => await selected.count() === 0, "view switch clears previous hotspot");
  assert.equal(await engine((e) => e.hotspotMarker.visible), false);
  await page.getByLabel("结果方案", { exact: true }).selectOption("baseline");
  await page.locator(".hotspot-list > button").first().click();
  await page.getByRole("button", { name: "取消热点定位", exact: true }).click();
  assert.equal(await selected.count(), 0); assert.equal(await engine((e) => e.hotspotMarker.visible), false);

  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    if (width < 900) await page.getByRole("button", { name: "打开属性面板", exact: true }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.getByLabel("热点位置筛选", { exact: true }).isVisible(), true);
    if (width < 900) {
      await page.locator(".hotspot-list > button").first().click();
      await page.getByRole("button", { name: "打开属性面板", exact: true }).waitFor();
      assert.equal(await engine((e) => e.hotspotMarker.visible), true);
      await page.getByRole("button", { name: "查看选中网格过程", exact: true }).click();
      assert.equal(await selected.isVisible(), true);
    }
    await page.screenshot({ path: `output/studio-analysis-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  if (await page.getByRole("button", { name: "打开属性面板", exact: true }).isVisible()) await page.getByRole("button", { name: "打开属性面板", exact: true }).click();
  await page.getByRole("button", { name: "布局", exact: true }).click();
  await page.getByLabel("楼梯设计宽度", { exact: true }).fill("1.8");
  await page.getByLabel("楼梯设计宽度", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "分析", exact: true }).click();
  assert.equal(await page.locator(".analysis-panel").count(), 1);
  assert.equal(await engine((e) => e.props.native.stair.width_m), 2);
  assert.match(await page.locator(".toast").innerText(), /上次计算/);
  await page.getByRole("button", { name: "布局", exact: true }).click();
  assert.equal(await engine((e) => e.props.native.stair.width_m), 1.8);
  assert.equal(await engine((e) => e.props.geometryOnly && !e.figures), true);
  await page.getByRole("button", { name: "撤销修改", exact: true }).click();
  await page.getByRole("button", { name: "回放", exact: true }).click();
  const after = await engine((e) => ({ native: e.props.native, positions: e.props.view.trajectory.frames[0].agents, hash: e.props.view.trajectory.input_hash }));
  assert.deepEqual(after, original);
  assert.deepEqual(await get(`/api/workbench/runs/${runId}`), before);
  assert.deepEqual(await get(`/api/workbench/runs/${runId}/views/baseline/analysis`), analysisBefore);
  assert.deepEqual(await get("/api/workbench/scene/confirmed"), savedBefore);
  await page.goto(`${base}/?run=${emptyStairRunId}`);
  await page.getByTestId("scene-canvas").first().waitFor();
  await page.getByRole("button", { name: "分析", exact: true }).click();
  await page.getByLabel("热点位置筛选", { exact: true }).selectOption("stair");
  assert.match(await page.locator(".analysis-empty").innerText(), /没有保存的超限记录.*不等于/s);
  assert.match(await page.locator(".analysis-overview").innerText(), /仍有 4 人/);
  await page.getByLabel("热点位置筛选", { exact: true }).selectOption("all");
  await page.locator(".properties-scroll").evaluate((el) => el.scrollTop = 0);
  await page.screenshot({ path: "output/studio-analysis-overview.png", fullPage: true });
  assert.equal(requests.some((r) => r.method === "POST" && !r.url.endsWith("/validate")), false);
  assert.equal(requests.some((r) => r.url.endsWith("/field")), false);
  assert.deepEqual(await get("/api/workbench/runs"), runsBefore);
  assert.deepEqual(errors, []);
  console.log("PASS: real analysis overview/legend, unchanged metrics and source data, original hotspot intervals, all floor/stair mapping, camera and time focus, saved-frame density values, charts, paging/filter/sort, view/draft isolation and 1024/390 layout; no persistent writes, dense field fetch or pageerror");
} finally { await browser.close(); }
