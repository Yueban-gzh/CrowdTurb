// Point Studio at an isolated Building 910 review database with the corresponding standard ZIP.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL, id = process.env.CROWDTURB_STUDIO_RUN;
const zip = process.env.STUDIO_REVIEW_ZIP;
assert.ok(base && id && zip, "Set CROWDTURB_STUDIO_URL, CROWDTURB_STUDIO_RUN and STUDIO_REVIEW_ZIP");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ baseURL: base, viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const button = name => page.getByRole("button", { name, exact: true });
const input = page.getByLabel("选择运行归档 ZIP");
const review = page.getByRole("dialog", { name: "归档只读回放" });
const records = async () => (await page.request.get("/api/workbench/runs")).json();
try {
  const before = await records();
  await page.goto("/?run=" + id);
  await page.getByTestId("scene-canvas").first().waitFor();
  await button("打开项目").click();
  await page.getByRole("tab", { name: /计算记录/ }).click();
  await page.getByLabel("搜索计算记录").fill("不存在的记录");
  await page.getByText(/没有匹配的记录/).waitFor();
  await page.getByLabel("搜索计算记录").fill(id);
  await page.getByLabel("筛选计算状态").selectOption("succeeded");
  assert.equal(await page.locator(".run-list > button").count(), 1);
  await input.setInputFiles({ name: "broken.zip", mimeType: "application/zip", buffer: Buffer.from("broken") });
  await page.locator(".review-open [role=alert]").waitFor();
  assert.equal(await review.count(), 0);
  for (const path of [zip, process.env.CROWDTURB_ISSUE22_ZIP].filter(Boolean)) {
    const start = Date.now();
    await input.setInputFiles(path);
    await review.waitFor({ timeout: 110000 });
    await review.getByTestId("scene-canvas").waitFor();
    assert.match(await review.innerText(), /preview-4ae23a6650ec40ed9139a5b90940725a/);
    await review.getByRole("button", { name: "播放归档" }).click();
    await page.waitForFunction(() => Number(document.querySelector(".review-timeline input").value) > 0);
    await review.getByRole("button", { name: "暂停归档" }).click();
    const seek = async time => {
      await review.getByLabel("归档回放时间").evaluate((slider, t) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(t));
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      }, time);
    };
    await seek(100);
    await review.getByText(/全场在场 192 人 · 已离场 108 人/).waitFor();
    await review.getByRole("button", { name: "2D" }).click();
    await review.getByLabel("归档楼层").selectOption("0");
    await review.getByRole("button", { name: "热力图" }).click();
    await review.getByLabel("归档方案").selectOption("V0001");
    await review.getByText(/全场在场 0 人 · 已离场 300 人/).waitFor();
    assert.match(await review.innerText(), /preview-5758e6e76cce46ef835532ce17708472/);
    await seek(75.12);
    await review.getByText(/全场在场 1 人 · 已离场 299 人/).waitFor();
    await page.waitForFunction(() => {
      const e = document.querySelector(".review-viewport .scene-host").__studioScene;
      return e.props.view.key === "V0001" && e.props.dimension === "2d" && e.props.floor === 0 &&
        e.props.time === 75.12 && e.figures.count === 1 && e.heatLayers[0].mesh.visible && e.heatLayers[0].field.some(v => v > 0);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "review exceeds mobile viewport");
    await review.getByRole("button", { name: "关闭归档回放" }).click();
    await page.getByRole("dialog", { name: "项目与运行记录" }).waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log("PASS", path === zip ? "standard ZIP" : "Issue 22 source", "review roundtrip (ms)", Date.now() - start);
  }
  await button("关闭窗口").click();
  assert.equal(await page.getByTestId("scene-canvas").count(), 1);
  assert.deepEqual(await records(), before);
  assert.deepEqual(errors, []);
  console.log("PASS history search, invalid ZIP, playback, frame timing, original IDs and read-only isolation");
} finally {
  await browser.close();
}
