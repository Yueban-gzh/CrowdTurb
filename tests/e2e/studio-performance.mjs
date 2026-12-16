// Real Building 910 in the default Studio dev server. No request mocks or FPS estimates.
// Output reflects the active browser and machine, not the model's performance or accuracy.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL, run = process.env.CROWDTURB_STUDIO_RUN;
assert.ok(base && run, "Set CROWDTURB_STUDIO_URL and CROWDTURB_STUDIO_RUN");
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  args: ["--enable-precise-memory-info"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("request", request => {
  if (request.method() !== "GET" && request.url().includes("/api/")) errors.push("Non-read API call");
});
const button = name => page.getByRole("button", { name, exact: true });
const round = n => Math.round(n * 100) / 100;
function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return round(sorted[Math.ceil(sorted.length * fraction) - 1]);
}

async function ready(keys) {
  await page.waitForFunction(keys => {
    const scenes = [...document.querySelectorAll(".scene-host")].map(e => e.__studioScene);
    return scenes.length === keys.length && scenes.every((engine, i) =>
      engine?.props.view.key === keys[i] && engine.props.dimension === "3d" && engine.props.floor === -1 &&
      engine.props.heat === (keys.length > 1) && engine.figures.count > 0);
  }, keys);
  const facts = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const entries = performance.getEntriesByType("resource").filter(r => r.name.includes("/views/"));
    return {
      readyMs: Math.round(performance.now()),
      heapUsedBytes: performance.memory?.usedJSHeapSize ?? null,
      allViewDecodedBytes: entries.reduce((sum, r) => sum + r.decodedBodySize, 0),
      trajectories: entries.filter(r => r.name.endsWith("/trajectory")).map(r => ({
        view: r.name.split("/").at(-2),
        transferredBytes: r.transferSize, encodedBytes: r.encodedBodySize, decodedBytes: r.decodedBodySize,
      })),
    };
  });
  assert.deepEqual(facts.trajectories.map(r => r.view), keys);
  return facts;
}

async function playWindow() {
  await button("播放回放").click();
  const sample = await page.evaluate(async () => {
    const engine = document.querySelector(".scene-host").__studioScene;
    const stamps = [];
    const from = engine.props.time;
    await new Promise((resolve, reject) => {
      function tick(t) {
        if (document.hidden) return reject(new Error("The page became hidden during measurement"));
        stamps.push(t);
        if (t - stamps[0] >= 5000) resolve();
        else requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
    return {
      from, to: engine.props.time, intervals: stamps.slice(1).map((t, i) => t - stamps[i]),
      elapsed: stamps.at(-1) - stamps[0], heapUsedBytes: performance.memory?.usedJSHeapSize ?? null,
    };
  });
  await button("暂停回放").click();
  assert.ok(sample.intervals.length && sample.to > sample.from, "Playback cursor must advance");
  return {
    windowMs: round(sample.elapsed), fromS: round(sample.from), toS: round(sample.to),
    count: sample.intervals.length, medianMs: percentile(sample.intervals, .5),
    p95Ms: percentile(sample.intervals, .95), maxMs: percentile(sample.intervals, 1),
    heapUsedBytes: sample.heapUsedBytes,
  };
}

try {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2000));
  await page.goto(base + "/?run=" + encodeURIComponent(run));
  const baseline = await ready(["baseline"]);
  const single = await playWindow();
  const start = await page.evaluate(() => performance.now());
  await button("比较").click();
  const comparison = await ready(["baseline", "V0001"]);
  comparison.readyMs = Math.round(comparison.readyMs - start);
  const paired = await playWindow();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: browser.version(), baseline, single, comparison, paired }, null, 2));
} finally {
  await browser.close();
}
