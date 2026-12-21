// Use an isolated Studio DB with the three original-start P1 STDDN views.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const { CROWDTURB_STUDIO_URL: base, CROWDTURB_STUDIO_RUN: run, STUDIO_PAIRED_REPORT: reportPath,
  STUDIO_REVIEW_ZIP: zip } = process.env;
assert.ok(base && run && reportPath && zip, "Set CROWDTURB_STUDIO_URL, CROWDTURB_STUDIO_RUN, STUDIO_PAIRED_REPORT and STUDIO_REVIEW_ZIP");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ baseURL: base, viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [], candidatesFetched = [];
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => {
  const candidate = new URL(request.url()).pathname.match(/\/views\/(D000[23])\/trajectory$/);
  if (candidate) candidatesFetched.push(candidate[1]);
});
const url = `/?run=${encodeURIComponent(run)}`;
const table = page.getByRole("table", { name: "原方案与候选方案" });
const row = id => table.locator(`[data-candidate-result="${id}"]`);
const review = page.getByRole("dialog", { name: "多起点复核报告" });
const replay = page.getByRole("dialog", { name: "归档只读回放" });
const records = async () => (await page.request.get("/api/workbench/runs")).json();
const storedBefore = await records();

const checkViews = (candidate, time, floor) => page.waitForFunction(({ candidate, time, floor }) => {
  const views = [...document.querySelectorAll(".viewports .scene-host")].map(host => host.__studioScene?.props);
  return views.length === 2 && views[0]?.view?.key === "baseline" && views[1]?.view?.key === candidate
    && views.every(view => view.time === time && view.floor === floor);
}, { candidate, time, floor });

try {
  let omitTimingOnce = true;
  await page.route(`**/runs/${encodeURIComponent(run)}/recommendation`, route => {
    if (!omitTimingOnce) return route.continue();
    omitTimingOnce = false;
    return route.fulfill({ status: 503, json: { error: { message: "摘要故障演练" } } });
  });
  await page.goto(url);
  await page.getByTestId("scene-canvas").waitFor();
  await page.getByRole("button", { name: "对比", exact: true }).click();
  const retry = page.getByRole("button", { name: "重试读取方案建议" });
  await retry.waitFor();
  await retry.click();
  await row("D0003").getByText(/75\.20 s/).waitFor();
  assert.equal(await table.locator("tbody tr").count(), 3);
  assert.match(await table.locator("tbody tr").first().innerText(), /85\.28 s.*2,982\.528/s);
  assert.match(await row("D0002").innerText(), /85\.20 s.*2,978\.496.*最低.*本次建议/s);
  assert.match(await row("D0003").innerText(), /75\.20 s.*最快.*3,101\.76/s);
  assert.ok(!candidatesFetched.includes("D0003"), "the summary should never prefetch a nonselected trajectory");
  await page.getByLabel("查看楼层", { exact: true }).selectOption("0");
  await page.getByLabel("回放时刻", { exact: true }).evaluate(slider => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, "24");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await row("D0003").locator(".candidate-card-details").click();
  await checkViews("D0003", 24, 0);
  await row("D0002").locator(".candidate-card-details").click();
  await checkViews("D0002", 24, 0);
  const openProperties = page.getByRole("button", { name: "打开属性面板", exact: true });
  if (await openProperties.isVisible()) await openProperties.click();
  const chooseCandidate = page.getByRole("button", { name: "选择修改方案 B" });
  await chooseCandidate.click();
  assert.equal(await chooseCandidate.getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await table.evaluate(el => el.parentElement.clientWidth < el.scrollWidth && el.parentElement.clientWidth <= 390),
    "the table should scroll within the mobile workbench");
  await page.setViewportSize({ width: 1600, height: 1000 });

  await page.getByRole("button", { name: "多起点复核", exact: true }).click();
  const conclusions = review.getByRole("table", { name: "跨起点候选结论" });
  const showGroups = () => review.getByText("查看各组结果", { exact: true }).click();
  const editRecords = () => review.getByRole("button", { name: "更换对比记录" }).click();
  const checkP1 = async (timeout = 15000) => {
    await review.getByRole("heading", { name: "一层 P1 通道宽度对比" }).waitFor({ timeout });
    await review.getByRole("heading", { name: "建议优先考虑 1.6 米" }).waitFor();
    const original = conclusions.locator("tbody tr").first();
    assert.match(await original.innerText(), /原方案.*1\.2 米.*0 人.*85\.28–87\.92 秒.*2,982\.528–3,123\.792 m²·s/s);
    assert.match(await conclusions.locator("tbody tr").nth(1).innerText(), /84\.08–85\.2 秒.*比原方案早 0\.08–3\.76 秒.*比原方案少 4\.032–61\.2 m²·s/s);
    assert.match(await conclusions.locator("tbody tr").nth(2).innerText(), /74\.88–77\.92 秒.*比原方案早 9\.6–13\.04 秒.*比原方案多 108\.72–232\.56 m²·s/s);
    await review.getByText(/2 米.*各组清空最快/).waitFor();
    assert.equal(await review.getByLabel("首组对比记录").isVisible(), false);
  };
  if (process.env.STUDIO_SAVED_PAIRED_TEST) {
    const first = review.getByLabel("首组对比记录");
    await first.waitFor();
    assert.equal(await first.inputValue(), run);
    const savedOption = group => review.locator(`input[type="checkbox"][value="d-p1-${group}-pair-review"]`);
    assert.equal(await review.getByRole("checkbox").count(), 3);
    await review.getByText("补写站位名称", { exact: true }).click();
    await review.getByLabel("第 1 组站位名称", { exact: false }).fill("原始站位（测试名称）");
    await review.getByRole("button", { name: "关闭多起点复核" }).click();
    await page.getByRole("button", { name: "多起点复核", exact: true }).click();
    await first.waitFor();
    assert.match(await first.locator("option:checked").innerText(), /原始站位（测试名称）/);
    await savedOption("duplicate").check();
    await review.getByRole("button", { name: "比较所选记录（2 组）" }).click();
    await review.getByRole("alert").getByText(/相同的实际初始站位/).waitFor({ timeout: 110000 });
    await savedOption("duplicate").uncheck();
    await savedOption("shifted").check();
    await savedOption("third").check();
    await review.getByRole("button", { name: "比较所选记录（3 组）" }).click();
    await checkP1(145000);
    await showGroups();
    await review.locator(".paired-review-group > summary").filter({ hasText: "原始站位（测试名称）" }).click();
    const popupPromise = page.waitForEvent("popup");
    await review.getByRole("link", { name: `对比回放 · ${run} / D0003`, exact: true }).click();
    const popup = await popupPromise;
    await popup.waitForFunction(() => {
      const hosts = [...document.querySelectorAll(".viewports .scene-host")];
      return hosts.map(host => host.__studioScene?.props.view?.key).join(",") === "baseline,D0003" &&
        document.querySelectorAll(".exit-curve path").length === 2;
    }, undefined, { timeout: 110000 });
    await popup.close();
    await editRecords();
    console.log("PASS station label persistence, saved-run comparison, and direct A/B curves");
  }
  await review.getByText("导入已有报告", { exact: true }).click();
  const file = review.getByLabel("选择多起点复核报告");
  const duplicate = JSON.parse(await readFile(reportPath, "utf8"));
  duplicate.groups[1].initial_state_hash = duplicate.groups[0].initial_state_hash;
  await file.setInputFiles({ name: "duplicate.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(duplicate)) });
  await review.getByRole("alert").getByText(/重复的起点组/).waitFor();
  await file.setInputFiles(reportPath);
  await checkP1();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await conclusions.evaluate(el => el.scrollWidth <= el.parentElement.clientWidth + 1),
    "mobile overview should show each recommendation without horizontal scrolling");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await showGroups();
  await review.getByText("原起点", { exact: true }).click();
  await review.getByRole("button", { name: `归档回放 · ${run} / D0003`, exact: true }).click();
  const archive = review.getByLabel("选择运行归档 ZIP");
  await archive.setInputFiles({ name: "wrong.zip", mimeType: "application/zip", buffer: Buffer.from("wrong") });
  await review.getByRole("alert").getByText(/文件摘要不一致/).waitFor();
  await archive.setInputFiles(zip);
  await replay.getByTestId("scene-canvas").waitFor({ timeout: 110000 });
  assert.equal(await replay.getByLabel("归档方案").inputValue(), "D0003");
  const advice = replay.getByLabel("归档建议摘要");
  await advice.getByText("本次建议 D0002", { exact: true }).waitFor();
  await advice.getByText("清空最快 D0003", { exact: true }).waitFor();
  await advice.getByText("按当前规则复核历史记录", { exact: true }).waitFor();
  await replay.getByRole("button", { name: "关闭归档回放" }).click();
  const refreshedArchive = await page.request.get(`/api/workbench/runs/${encodeURIComponent(run)}/archive`, { timeout: 90000 });
  assert.ok(refreshedArchive.ok());
  const refreshedReview = await page.request.post("/api/workbench/archives/inspect", {
    data: await refreshedArchive.body(), headers: { "Content-Type": "application/zip" }, timeout: 110000,
  });
  assert.ok(refreshedReview.ok());
  const refreshed = await refreshedReview.json();
  assert.equal(refreshed.comparison.format, "crowdturb-building-comparison-2");
  assert.deepEqual(refreshed.comparison.recommendation, refreshed.recommendation);
  assert.deepEqual(refreshed.recommendation.preferred, ["D0002"]);
  assert.deepEqual(refreshed.recommendation.fastest, ["D0003"]);
  if (process.env.STUDIO_STAIR_PAIRED_REPORT) {
    await editRecords();
    await file.setInputFiles(process.env.STUDIO_STAIR_PAIRED_REPORT);
    await review.getByText(/2 组的全员离场时间比原方案多/).waitFor();
    await review.getByText(/采用不同的拥堵统计方法/).waitFor();
  }
  if (process.env.STUDIO_SHORT_PAIRED_REPORT) {
    await editRecords();
    await file.setInputFiles(process.env.STUDIO_SHORT_PAIRED_REPORT);
    await conclusions.getByText(/已离场 65 \/ 84 人/).first().waitFor();
    assert.equal(await conclusions.getByText(/19 人/).count(), 2);
    assert.equal(await conclusions.getByRole("cell", { name: /^未全部离场/ }).count(), 2);
    assert.equal(await review.getByRole("heading", { name: /建议优先考虑/ }).count(), 0);
    await showGroups();
    await review.getByText("短窗起点", { exact: true }).click();
    const diagnostic = review.getByText("人均在场时间", { exact: true });
    await diagnostic.click();
    await review.getByText(/25\.07 秒/).waitFor();
  }
  await review.getByRole("button", { name: "关闭多起点复核" }).click();
  await checkViews("D0002", 24, 0);

  // Inject presentation cases without changing the real run stored in the test DB.
  await page.route(`**/runs/${encodeURIComponent(run)}`, async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.run.comparison.candidates.find(row => row.candidate_id === "D0003").metrics.remaining_at_end.value = 19;
    data.run.comparison.candidates.push({ candidate_id: "pending", status: "not_evaluated" },
      { candidate_id: "failed", status: "failed", reasons: ["求解器异常结束"] });
    await route.fulfill({ response, json: data });
  });
  await page.route(`**/runs/${encodeURIComponent(run)}/recommendation`, async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.recommendation.completion_s.D0003 = null;
    data.recommendation.fastest = ["D0002", "baseline"];
    await route.fulfill({ response, json: data });
  });
  await page.reload();
  await row("D0003").getByText("未全部离场").waitFor();
  assert.match(await row("D0003").innerText(), /19 人/);
  assert.match(await row("pending").innerText(), /—\s+—\s+—\s+未执行/);
  assert.match(await row("failed").innerText(), /计算失败\s+求解器异常结束/);
  assert.deepEqual(await records(), storedBefore);
  assert.deepEqual(errors, []);
  console.log("PASS stored STDDN schemes, recommendation retry, shared archive advice, paired evidence and archive replay");
} finally {
  await browser.close();
}
