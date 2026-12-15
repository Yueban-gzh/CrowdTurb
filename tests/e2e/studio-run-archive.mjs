// Read-only on the server: run against an existing, successful Studio result.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const id = process.env.CROWDTURB_STUDIO_RUN;
assert.ok(id, "Set CROWDTURB_STUDIO_RUN to a completed STDDN run in the selected database");
const url = `${base}/api/workbench/runs/${encodeURIComponent(id)}`;
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
const button = name => page.getByRole("button", { name, exact: true });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.setDefaultTimeout(15000);

async function download(expectedDigest) {
  const archive = button("导出运行归档");
  await archive.waitFor();
  assert.ok((await page.locator(".run-archive").innerText()).includes(id));
  const [file, response] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse(r => r.url() === url + "/archive" && r.status() === 200),
    archive.click(),
  ]);
  assert.equal(file.suggestedFilename(), `crowdturb-${id}.zip`);
  const hash = createHash("sha256");
  let length = 0;
  for await (const chunk of await file.createReadStream()) {
    length += chunk.length;
    hash.update(chunk);
  }
  assert.equal(length, Number(response.headers()["content-length"]));
  assert.equal(hash.digest("hex"), expectedDigest);
}

try {
  const before = await (await page.request.get(url)).json();
  assert.equal(before.run.status, "succeeded");
  // Chrome may discard the response body after saving a Blob. Use an independent API download.
  const expected = await (await page.request.get(url + "/archive")).body();
  assert.equal(expected.subarray(0, 2).toString(), "PK");
  const digest = createHash("sha256").update(expected).digest("hex");
  await page.goto(`${base}/?run=${encodeURIComponent(id)}`);
  await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  await button("打开项目").click();
  await page.route(url + "/archive", route => route.fulfill({
    status: 409, json: { error: { code: "archive_unavailable", message: "测试归档暂不可用" } },
  }), { times: 1 });
  await button("导出运行归档").click();
  await page.locator(".run-archive [role=alert]").filter({ hasText: "测试归档暂不可用" }).waitFor();
  await download(digest);
  await button("关闭窗口").click();
  await button("数据与版本").click();
  await download(digest);
  await button("关闭窗口").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("打开项目").click();
  await download(digest);
  assert.ok(await page.getByRole("dialog").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  if (before.run.candidate_revision) {
    await button(`打开 V${before.run.candidate_revision} 继续编辑`).click();
    await page.getByRole("dialog", { name: "项目与运行记录" }).waitFor({ state: "hidden" });
    await button("打开项目").click();
    await button("导出场景").waitFor();
    assert.equal(await button("导出运行归档").count(), 0, "a layout draft must not export a stale result");
  }
  await button("关闭窗口").click();
  assert.deepEqual(await (await page.request.get(url)).json(), before);
  assert.deepEqual(errors, []);
  console.log("PASS: archive download, retry, both entry points, narrow viewport and original run", id);
} finally {
  await browser.close();
}
