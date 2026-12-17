// Building 910 saved V6/V11. Run against the isolated Studio used by studio-issue22-replay.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL, run = process.env.CROWDTURB_STUDIO_RUN;
assert.ok(base && run, "Set CROWDTURB_STUDIO_URL and CROWDTURB_STUDIO_RUN");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [], paths = [];
const candidate = "/views/V0001";
const button = name => page.getByRole("button", { name, exact: true });
const choice = page.getByLabel("结果方案", { exact: true });
const canvas = page.getByTestId("scene-canvas");
const requestNote = page.getByTestId("view-request");
const inspection = page.getByTestId("playback-inspection");
const floors = page.getByLabel("查看楼层", { exact: true });
const seek = seconds => page.getByLabel("回放时刻", { exact: true }).evaluate((slider, t) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(t));
  slider.dispatchEvent(new Event("input", { bubbles: true }));
}, seconds);
const url = base + "/?run=" + encodeURIComponent(run);
let failOnce = true;
page.on("pageerror", error => errors.push(error.message));
await page.route("**/api/**", route => {
  const request = route.request(), path = new URL(request.url()).pathname;
  paths.push(path);
  if (request.method() !== "GET" || path.endsWith("/field")) {
    errors.push(`Unexpected ${request.method()} ${path}`);
    return route.abort();
  }
  if (failOnce && path.endsWith(candidate + "/trajectory")) {
    failOnce = false;
    return route.fulfill({ status: 503, json: { error: { message: "候选读取故障演练" } } });
  }
  return route.continue();
});

async function checkViews(keys, time, floor) {
  await page.waitForFunction(({ keys, time, floor }) => {
    const views = [...document.querySelectorAll(".scene-host")].map(e => e.__studioScene);
    return views.length === keys.length && views.every((v, i) =>
      v?.props.view.key === keys[i] && v.props.time === time && v.props.floor === floor);
  }, { keys, time, floor });
  assert.equal(await button("播放回放").count(), 1);
}

try {
  await page.goto(url);
  await checkViews(["baseline"], 20, -1);
  assert.equal(paths.filter(path => path.includes(candidate)).length, 0, "no candidate requests on opening");
  const first = await page.evaluate(() => ({
    readyMs: Math.round(performance.now()),
    viewBytes: performance.getEntriesByType("resource")
      .filter(e => e.name.includes("/views/baseline")).reduce((n, e) => n + e.decodedBodySize, 0),
  }));
  console.log("Studio baseline ready", first);
  await page.locator(".tree-items button").filter({ hasText: "E1" }).first().click();
  await inspection.waitFor();
  assert.match(await inspection.innerText(), /出口 E1/);
  assert.equal(await inspection.locator(":scope > p b").innerText(), "108");
  assert.deepEqual(await inspection.locator(".exit-bins b").evaluateAll(list => list.map(el => parseInt(el.innerText))),
    [0, 1, 14, 28, 29, 29, 7, 0, 0, 0]);
  await page.locator(".connector-row").click();
  assert.match(await inspection.innerText(), /连接楼梯/);
  assert.equal(await inspection.locator(":scope > p b").innerText(), "0");
  await button("2D").click();
  await floors.selectOption("0");
  await button("分析").click();
  await button("显示密度图").click();
  await seek(40.16); // Studio slider step = 0.08 s, between saved frames at 40.0 and 40.4.
  await checkViews(["baseline"], 40.16, 0);
  await page.waitForFunction(() => {
    const engine = document.querySelector(".scene-host")?.__studioScene;
    return engine.heatLayers[0].mesh.visible && engine.savedCells.has(24 * engine.props.view.scene.grid.nx + 2);
  });
  // Use the rendered world-to-canvas projection, then send a real pointer click.
  const point = await page.locator(".scene-host").evaluate(host => {
    const engine = host.__studioScene, { grid } = engine.props.view.scene;
    const world = engine.displayPoint(grid.origin[0] + 2.5 * grid.dx, grid.origin[1] + 24.5 * grid.dy, .045);
    const screen = engine.camera.position.clone().fromArray(world).project(engine.camera);
    const rect = engine.renderer.domElement.getBoundingClientRect();
    return [rect.left + (screen.x + 1) * rect.width / 2, rect.top + (1 - screen.y) * rect.height / 2];
  });
  await page.mouse.click(...point);
  const detail = page.getByTestId("selected-hotspot");
  await detail.waitFor();
  assert.match(await detail.innerText(), /40\.00–40\.40/);
  await checkViews(["baseline"], 40.16, 0);
  await button("回到这段记录起点").click();
  await checkViews(["baseline"], 40, 0);

  await button("结果").click();
  await floors.selectOption("1");
  await seek(66);
  await choice.selectOption("V0001");
  await button("重试读取").waitFor();
  assert.match(await requestNote.innerText(), /候选读取故障演练/);
  await checkViews(["baseline"], 66, 1);
  assert.equal(await choice.inputValue(), "baseline");
  await button("重试读取").click();
  await checkViews(["V0001"], 66, 1);
  assert.equal(await choice.inputValue(), "V0001");
  await button("对比").click();
  await checkViews(["baseline", "V0001"], 66, 1);
  assert.match(await page.locator(".comparison-changes").innerText(), /P1[\s\S]*1\.2 → 2 m/);
  assert.equal(paths.filter(p => p.endsWith(candidate + "/trajectory")).length, 2, "failure + retry only");
  await button("结果").click();
  await choice.selectOption("baseline");
  await checkViews(["baseline"], 66, 1);
  assert.equal(paths.filter(p => p.endsWith("/views/baseline/trajectory")).length, 1);
  failOnce = true;
  await page.goto(url + "&view=V0001");
  await button("重试读取").waitFor();
  await button("分析").click();
  await checkViews(["baseline"], 20, -1);
  assert.equal(await requestNote.count(), 0);
  assert.equal(new URL(page.url()).searchParams.has("view"), false);
  failOnce = true;
  await button("对比").click();
  await button("重试读取").waitFor();
  await checkViews(["baseline"], 20, -1);
  assert.equal(await page.locator(".delta-list").count(), 0);
  await button("重试读取").click();
  await checkViews(["baseline", "V0001"], 20, -1);
  await page.goto(url + "&view=V0001");
  await checkViews(["V0001"], 20, -1);
  assert.equal(new URL(page.url()).searchParams.get("view"), "V0001");
  assert.equal(await canvas.count(), 1);
  assert.deepEqual(errors, []);
  console.log("PASS Studio lazy candidates, retry, cache, floor/time retention, direct view, E1, stair and hotspot");
} finally {
  await browser.close();
}
