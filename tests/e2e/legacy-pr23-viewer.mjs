// Read-only replay of the Building 910 V6 / V11 comparison through prepare_viewer.
// Set CROWDTURB_LEGACY_URL and CROWDTURB_LEGACY_RUN to the isolated workbench and run ID.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_LEGACY_URL;
const run = process.env.CROWDTURB_LEGACY_RUN;
assert.ok(base && run, "Set CROWDTURB_LEGACY_URL and CROWDTURB_LEGACY_RUN");
const viewer = new URL("/viewer/index.html", base);
const pair = "baseline,V0001";
const reverse = "V0001,baseline";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
await page.route("**/api/**", route => {
  const request = route.request();
  if (request.method() === "GET" && !request.url().endsWith("/field")) return route.continue();
  errors.push(`Unexpected ${request.method()} ${request.url()}`);
  return route.abort();
});

// Keep only the current frame's map labels. All canvas calls still draw normally.
await page.addInitScript(() => {
  const proto = CanvasRenderingContext2D.prototype;
  const { clearRect, fillText } = proto;
  proto.clearRect = function (...args) {
    this.canvas.mapLabels = {};
    return clearRect.apply(this, args);
  };
  proto.fillText = function (text, x, y, ...args) {
    if (/^(1F|2F|楼梯|P1\s)/.test(text)) (this.canvas.mapLabels ??= {})[text] = y;
    return fillText.call(this, text, x, y, ...args);
  };
});

const goto = params => page.goto(`${viewer}?${new URLSearchParams({ run, ...params })}`);
async function pausedAt(seconds) {
  await page.waitForFunction(label => document.querySelector("#time-label").textContent === label,
    `t = ${seconds.toFixed(2)} s`);
  assert.equal(await page.locator("#btn-play").textContent(), "播放");
  assert.equal(await page.locator("#timeline").inputValue(), String(Math.round(seconds * 10)));
}

async function seek(seconds) {
  await page.locator("#timeline").evaluate((slider, t) => {
    slider.value = String(Math.round(t * 10)); // 1000 steps over this 100 s archive
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, seconds);
  await pausedAt(seconds);
}

function checkLink(url, cmp, seconds, floor, field = "0") {
  const params = new URL(url, viewer).searchParams;
  assert.equal(params.get("run"), run);
  assert.equal(params.get("cmp"), cmp);
  assert.equal(Number(params.get("t")), seconds);
  assert.equal(params.get("floor"), String(floor));
  assert.equal(params.get("field"), field);
}

const candidate = page.locator(".cmp-overview-table .cmp-overview-link");
async function checkOverview(seconds, floor, field = "0") {
  await page.locator(".cmp-overview-table").waitFor();
  checkLink(page.url(), "overview", seconds, floor, field);
  assert.equal(await page.locator(".cmp-overview-baseline a").count(), 0);
  assert.equal(await candidate.count(), 1);
  checkLink(await candidate.getAttribute("href"), pair, seconds, floor, field);
  const rows = await page.locator(".cmp-overview-table tr:has(td)").evaluateAll(rows =>
    rows.map(row => [2, 3].map(i => parseFloat(row.cells[i].textContent))));
  assert.deepEqual(rows, [[108, 192], [300, 0]]);
}

const floorNames = ["一层 L1", "二层 L2"];
async function checkFloor(cmp, floor) {
  assert.equal(await page.locator(".cmp-sync-btn.active").innerText(), floorNames[floor]);
  for (const [i, key] of cmp.split(",").entries()) {
    const selector = i === 0 ? "#cmp-canvas-a" : "#cmp-canvas-b";
    const labels = floor === 1 ? ["2F"] : ["1F", key === "baseline" ? "P1 1.2m" : "P1 2m"];
    await page.waitForFunction(({ selector, labels }) => {
      const current = document.querySelector(selector).mapLabels || {};
      return Object.keys(current).length === labels.length && labels.every(label => label in current);
    }, { selector, labels });
  }
}

async function checkPair(cmp, seconds, floor) {
  await page.waitForURL(url => url.searchParams.get("cmp") === cmp);
  await page.locator(".cmp-sync-bar").waitFor();
  checkLink(page.url(), cmp, seconds, floor);
  await pausedAt(seconds);
  for (const [i, key] of cmp.split(",").entries()) {
    const side = i === 0 ? "a" : "b";
    assert.ok((await page.locator(`#cmp-title-${side}`).innerText()).startsWith(key));
    assert.equal(await page.locator(`#cmp-metrics-${side} .cmp-completion dd`).innerText(),
      key === "baseline" ? "观测期内未完成" : "75.20 s");
  }
  const change = await page.locator("#cmp-delta .cmp-geom-item").innerText();
  assert.equal(change, "L1 · 通道 P1 · " + (cmp === pair ? "1.2 → 2 m" : "2 → 1.2 m"));
  await checkFloor(cmp, floor);
  console.log("PASS", cmp, seconds, "s", floorNames[floor], change);
}

async function checkObjects() {
  await goto({ view: "baseline", driver: "timer" });
  await page.waitForFunction(() => typeof window.crowdTurbViewState === "function");
  await page.locator("#tab-2d").click();
  await seek(0);
  const canvas = page.locator("#view-2d");
  await page.waitForFunction(() => document.querySelector("#view-2d").mapLabels);
  const { width, height, mapLabels } = await canvas.evaluate(c =>
    ({ width: c.width, height: c.height, mapLabels: c.mapLabels }));
  // Building 910 has 66 × 157 source cells, grouped 2 × 2 for the 2D canvas.
  const nx = 33, ny = 79, size = Math.min((width - 70) / nx, (height - 70) / ny);
  const left = (width - size * nx) / 2 + 25, top = (height - size * ny) / 2 + 25;
  for (const [name, row] of [["1F", 33], ["楼梯", 78.5], ["2F", 124]]) {
    assert.ok(Math.abs(mapLabels[name] - (top + (ny - row / 2) * size)) < 1, name);
  }
  const clickCell = async (ix, iy) => {
    const box = await canvas.boundingBox();
    const x = left + (ix + 0.5) / 2 * size;
    const y = top + (ny - (iy + 0.5) / 2) * size;
    await page.mouse.click(box.x + x * box.width / width, box.y + y * box.height / height);
  };
  const title = page.locator("#object-info .object-info-title");
  const chips = () => page.locator("#object-info .object-chip strong").evaluateAll(nodes =>
    nodes.map(n => parseFloat(n.textContent)));
  await clickCell(0, 25); // The first E1 cell shares its displayed cell with non-exit row 24.
  assert.match(await title.innerText(), /出口 E1/);
  assert.deepEqual(await chips(), [0, 1, 14, 28, 29, 29, 7, 0, 0, 0, 108]);
  await clickCell(28, 78);
  assert.match(await title.innerText(), /楼梯/);
  assert.deepEqual(await chips(), [0, 0, 0]);
  await clickCell(2, 24);
  assert.ok(await page.locator("#object-info").isHidden());
  const cases = [[40.2, 40, 40.4, { width: 1600, height: 1000 }], [47.8, 47.6, 48, { width: 1366, height: 900 }]];
  for (const [time, start, end, viewport] of cases) {
    await page.setViewportSize(viewport);
    await seek(time);
    await clickCell(3, 24); // Adjacent source cell inside the same downsampled display cell.
    assert.ok(await page.locator("#object-info").isHidden());
    await clickCell(2, 24);
    assert.match(await title.innerText(), /热点 @ \(2, 24\)/);
    assert.deepEqual((await chips()).slice(0, 2), [start, end]);
    const box = await canvas.boundingBox();
    assert.ok(Math.abs(box.width / box.height - 4 / 3) < 0.01, "Selection must preserve the 2D aspect ratio");
    await page.locator("#object-info .object-jump").click();
    await pausedAt(start);
    const state = await page.evaluate(() => window.crowdTurbViewState());
    assert.deepEqual([state.mode, state.time, state.playing], ["2d", start, false]);
    console.log("PASS hotspot (2,24)", time, "s →", start, "s paused");
  }
  console.log("PASS 33 × 79 labels, E1 bins and total, stair counts, inactive hotspot");
}

try {
  // The large D field is optional. Check its URL without materializing it, then use trajectory heat.
  await goto({ cmp: "overview", t: 12, floor: 0, field: 1 });
  await checkOverview(12, 0, "1");
  await goto({ cmp: "overview", t: 12, floor: 0, field: 0 });
  await checkOverview(12, 0);
  await candidate.click();
  await checkPair(pair, 12, 0);
  await seek(66);
  await page.getByRole("button", { name: floorNames[1] }).click();
  await checkFloor(pair, 1);
  await page.getByLabel("左侧方案").selectOption("V0001");
  await checkPair(reverse, 66, 1);
  await seek(75.2);
  await page.locator(".cmp-sync-overview-link").click();
  await checkOverview(75.2, 1);
  await candidate.click();
  await checkPair(pair, 75.2, 1);
  await checkObjects();
  assert.deepEqual(errors, []);
  console.log("PASS PR #23 legacy viewer", run);
} finally {
  await browser.close();
}
