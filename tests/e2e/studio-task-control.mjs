// This test creates and cancels tasks. Only use a disposable local copy of Building 910.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL, id = process.env.CROWDTURB_STUDIO_RUN;
assert.ok(base && id && process.env.CROWDTURB_DISPOSABLE_DB === "1", "Use a disposable test workspace");
assert.equal(new URL(base).hostname, "127.0.0.1");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ baseURL: base, viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const runs = "/api/workbench/runs";
const read = async key => (await page.request.get(runs + "/" + key)).json();
const button = name => page.getByRole("button", { name, exact: true });
const task = page.getByRole("region", { name: "计算任务" });
try {
  const source = await read(id);
  assert.equal(source.run.status, "succeeded");
  const queued = await page.request.post(runs, { data: { scene: source.scene, baseline_only: true } });
  assert.equal(queued.status(), 202);
  const original = (await queued.json()).run.run_id;
  await page.goto("/?run=" + id + "&task=" + original);
  await button("取消计算").click();
  await button("继续计算").click();
  await task.getByText(/用时|已等待/).waitFor();
  await button("取消计算").click();
  await button("确认取消计算").click();
  await button("按原输入重试").waitFor();
  const first = await read(original);
  assert.equal(first.run.error.code, "task_cancelled");
  assert.deepEqual(first.run.views, []);
  await button("收起本次任务通知").click();
  await button("打开项目").click();
  await page.getByRole("tab", { name: /计算记录/ }).click();
  await page.getByLabel("搜索计算记录").fill(original);
  await page.getByLabel("筛选计算状态").selectOption("cancelled");
  await page.locator(".run-list > button").click();
  const retried = page.waitForResponse(r => r.url().endsWith("/" + original + "/retry"));
  await button("按原输入重试").click();
  const response = await retried;
  assert.equal(response.status(), 202);
  const second = (await response.json()).run;
  assert.equal(second.retry_of, original);
  assert.notEqual(second.run_id, original);
  await button("取消计算").click();
  await button("确认取消计算").click();
  await button("按原输入重试").waitFor();
  const retriedRecord = await read(second.run_id);
  assert.deepEqual(retriedRecord.scene, first.scene);
  assert.equal(retriedRecord.run.error.code, "task_cancelled");
  assert.deepEqual((await read(original)).run, first.run);
  assert.deepEqual((await read(id)).run, source.run);
  await page.goto("/?run=" + id + "&task=missing-test-record");
  await page.waitForURL(url => !url.searchParams.has("task"));
  assert.equal(await task.count(), 0);
  await page.route("**/api/workbench/runs/" + original, route =>
    route.fulfill({ status: 503, json: { error: { message: "测试连接中断" } } }), { times: 1 });
  await page.goto("/?run=" + id + "&task=" + original);
  await button("停止跟踪，保留后台任务").click();
  await page.waitForURL(url => !url.searchParams.has("task"));
  assert.deepEqual((await read(original)).run, first.run);
  assert.deepEqual(errors, []);
  console.log("PASS cancel, dismiss, history filter, retry, input and original record preservation");
} finally {
  await browser.close();
}
