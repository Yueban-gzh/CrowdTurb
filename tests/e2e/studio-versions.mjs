import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873";
const runId = process.env.CROWDTURB_STUDIO_RUN || "preview-c4f8b2e83e624e72ac60ac86a86dd3a0";
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const page = await context.newPage(), errors = [], writes = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());
page.on("request", (r) => { if (r.method() === "POST" && !r.url().endsWith("/validate")) writes.push(r.url()); });
const wait = async (predicate, label) => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await page.waitForTimeout(100); } throw new Error("Timeout: " + label); };
const get = async (path) => (await page.request.get(base + path)).json();
const scene = () => page.locator(".scene-host").first().evaluate((el) => el.__studioScene.props.native);
const version = page.getByTestId("version-context");
async function open(view = "") {
  await page.goto(`${base}/?run=${runId}${view ? "&view=" + view : ""}`);
  await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
}
async function history() { await page.getByRole("button", { name: "打开项目", exact: true }).click(); await page.locator(".version-card").first().waitFor(); }
async function edit(width) {
  await page.getByRole("button", { name: "建筑", exact: true }).click();
  await page.getByLabel("楼梯设计宽度", { exact: true }).fill(String(width));
  await page.getByLabel("楼梯设计宽度", { exact: true }).press("Enter");
  await wait(async () => (await scene()).stair.width_m === width, "edit width");
}
async function compare() {
  await page.getByTestId("scene-canvas").first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "比较", exact: true }).click();
  await page.locator('[data-candidate-result="S0002"] .candidate-card-details').click();
  await page.getByRole("button", { name: "选择修改方案 B", exact: true }).waitFor();
}
try {
  const archive = await get(`/api/workbench/runs/${runId}`), savedBefore = await get("/api/workbench/scene/confirmed");
  const runsBefore = await get("/api/workbench/runs");
  await open();
  if (!archive.run.confirmed_scene_revision) {
    assert.match(await version.innerText(), /归档快照/);
    assert.doesNotMatch(await version.innerText(), /结果对应已保存 V/);
  }
  await history();
  const latest = savedBefore.building.meta.revision;
  await page.locator(`.version-card[data-revision="${latest}"]`).getByRole("button", { name: `打开 V${latest} 继续编辑`, exact: true }).click();
  await wait(async () => new URL(page.url()).searchParams.get("layout") === String(latest), "version deep link");
  assert.match(await version.innerText(), new RegExp(`已保存 V${latest}.*待计算`));
  assert.equal(await page.locator(".timeline-panel").count(), 0);
  await page.reload();
  await wait(async () => (await version.innerText()).includes(`已保存 V${latest}`), "refresh keeps opened layout");
  await page.getByRole("button", { name: "撤销修改", exact: true }).click();
  await wait(async () => !(new URL(page.url()).searchParams.has("layout")), "undo restored snapshot returns to result link");
  await history();
  await page.locator(`.version-card[data-revision="${latest}"]`).getByRole("button", { name: `打开 V${latest} 继续编辑`, exact: true }).click();
  await edit(1.8);
  assert.match(await version.innerText(), /未保存草稿/);
  await page.getByText("主要修改", { exact: false }).first().click();
  assert.match(await page.locator(".change-summary").innerText(), new RegExp(`楼梯设计宽度[\\s\\S]*${savedBefore.building.stair.width_m} → 1.8`));
  await page.getByRole("button", { name: "撤销修改", exact: true }).click();
  await wait(async () => (await version.innerText()).includes(`已保存 V${latest}`), "undo saved state");
  await page.getByRole("button", { name: "重做修改", exact: true }).click();
  assert.match(await version.innerText(), /未保存草稿/);
  await history();
  await page.getByRole("tab", { name: /计算记录/ }).click();
  await page.locator(".run-list > button").filter({ hasText: runId }).click();
  assert.match(await page.locator(".toast").innerText(), /先保存场景或撤销/);
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click();

  await open(); await compare();
  await page.locator('[data-candidate-result="S0001"] .candidate-card-details').click();
  assert.match(await version.innerText(), /尚无结果/);
  assert.equal(await page.locator(".decision-panel").count(), 0);
  await page.locator('[data-candidate-result="S0002"] .candidate-card-details').click();
  await page.getByRole("button", { name: "保留原方案 A", exact: true }).click();
  await page.getByLabel("方案选择理由", { exact: true }).fill("优先考虑全部人员离场时间。");
  const exporting = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出真实比较记录", exact: true }).click();
  const exported = await exporting, exportPath = await exported.path();
  const fs = await import("node:fs/promises"), record = JSON.parse(await fs.readFile(exportPath, "utf8"));
  assert.equal(record.candidate.view_id, "S0002"); assert.equal(record.draft_choice, "baseline");
  assert.equal(record.run_id, runId); assert.equal(record.saved_decision, null);
  await page.screenshot({ path: "output/studio-versions-comparison.png", fullPage: true });

  if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES === "1") {
    // Only point this branch at an independent database copy.
    await page.getByRole("button", { name: "选择修改方案 B", exact: true }).click();
    await page.getByLabel("方案选择理由", { exact: true }).fill("功能检查：保留这次修改布局，不作效果结论。");
    await page.getByRole("button", { name: "保留布局并记录选择", exact: true }).click();
    await page.getByTestId("decision-receipt").waitFor();
    assert.match(await page.getByTestId("decision-receipt").innerText(), /方案 S0002/);
    const selected = (await get("/api/workbench/scene/confirmed")).building;
    assert.deepEqual(selected.applied_from, { run_id: runId, candidate_id: "S0002" });
    assert.equal(selected.stair.width_m, 1);
    const chosenRevision = selected.meta.revision;
    await page.reload(); await compare();
    await wait(async () => (await page.getByTestId("decision-receipt").innerText()).includes(`V${chosenRevision}`), "browser selection restored");
    assert.match(await page.getByLabel("方案选择理由", { exact: true }).inputValue(), /功能检查/);
    await history();
    assert.match(await page.locator(`.version-card[data-revision="${chosenRevision}"]`).innerText(), /S0002/);
    await page.locator(`.version-card[data-revision="${chosenRevision}"]`).getByRole("button", { name: "查看来源方案结果", exact: true }).click();
    await wait(async () => new URL(page.url()).searchParams.get("view") === "S0002", "exact candidate link");
    await wait(async () => (await scene()).stair.width_m === 1, "candidate scene identity");
    await page.reload(); await wait(async () => (await scene()).stair.width_m === 1, "candidate refresh identity");

    await compare();
    await page.getByRole("button", { name: "保留原方案 A", exact: true }).click();
    await page.getByLabel("方案选择理由", { exact: true }).fill("功能检查：改为保留原方案。");
    await page.getByRole("button", { name: "保留布局并记录选择", exact: true }).click();
    await wait(async () => /原方案 A/.test(await page.getByTestId("decision-receipt").innerText()), "baseline selection saved");
    const baselineVersion = (await get("/api/workbench/scene/confirmed")).building;
    assert.ok(baselineVersion.meta.revision > chosenRevision);
    assert.equal(baselineVersion.stair.width_m, 2);
    assert.deepEqual((await get(`/api/workbench/scene/confirmed/${chosenRevision}`)).building, selected);
    await page.getByLabel("方案选择理由", { exact: true }).fill("只更新理由，布局不再重复另存。");
    await page.getByRole("button", { name: "保留布局并记录选择", exact: true }).click();
    await wait(async () => /只更新理由/.test(await page.getByTestId("decision-receipt").innerText()), "reason update");
    assert.equal((await get("/api/workbench/scene/confirmed")).building.meta.revision, baselineVersion.meta.revision);

    const stored = await page.evaluate((id) => localStorage.getItem(`archflow.studio.choice.v1:${id}`), runId);
    await page.evaluate(({ id, revision }) => { const key = `archflow.studio.choice.v1:${id}`, note = JSON.parse(localStorage.getItem(key)); note.saved_revision = revision; localStorage.setItem(key, JSON.stringify(note)); }, { id: runId, revision: chosenRevision });
    await page.reload(); await compare();
    await wait(async () => /引用的布局与当前服务不一致/.test(await page.locator(".decision-panel").innerText()), "stale snapshot reference rejected");
    assert.equal(await page.getByTestId("decision-receipt").count(), 0);
    await page.evaluate(({ id, stored }) => localStorage.setItem(`archflow.studio.choice.v1:${id}`, stored), { id: runId, stored });
    await page.reload(); await compare();
    await page.getByTestId("decision-receipt").waitFor();

    const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const otherPage = await other.newPage();
    await otherPage.goto(`${base}/?run=${runId}`); await otherPage.getByTestId("scene-canvas").waitFor();
    await otherPage.getByRole("button", { name: "比较", exact: true }).click();
    assert.equal(await otherPage.getByTestId("decision-receipt").count(), 0); // browser scope is explicit
    await otherPage.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("Test storage unavailable", "QuotaExceededError"); }; });
    await otherPage.getByRole("button", { name: "保留原方案 A", exact: true }).click();
    await otherPage.getByRole("button", { name: "保留布局并记录选择", exact: true }).click();
    await otherPage.getByTestId("decision-receipt").waitFor();
    assert.match(await otherPage.locator(".decision-panel").innerText(), /浏览器无法保存选择理由/);
    assert.match(await otherPage.getByTestId("decision-receipt").innerText(), /仅本页记录/);
    assert.equal(await otherPage.getByRole("button", { name: "保留布局并记录选择", exact: true }).isEnabled(), true);
    await other.close();

    await open(); await edit(1.8);
    await page.getByRole("button", { name: "保存场景", exact: true }).click();
    await wait(async () => /已保存 V/.test(await version.innerText()), "saved draft state");
    const savedDraft = (await get("/api/workbench/scene/confirmed")).building;
    await edit(1.6); assert.match(await version.innerText(), /未保存草稿/);
    await page.getByRole("button", { name: "撤销修改", exact: true }).click();
    assert.match(await version.innerText(), new RegExp(`已保存 V${savedDraft.meta.revision}`));
    await page.getByRole("button", { name: "重做修改", exact: true }).click();
    await page.getByRole("button", { name: "人群", exact: true }).click();
    await page.getByLabel("一层初始人数", { exact: true }).fill("2");
    await page.getByLabel("二层初始人数", { exact: true }).fill("2");
    await page.getByLabel("观察时长", { exact: true }).fill("8");
    await page.getByRole("button", { name: "预览后应用全场设置", exact: true }).click();
    await page.getByRole("button", { name: "运行仿真", exact: true }).click();
    await page.getByRole("button", { name: "检查并开始计算", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("task"), { timeout: 15000 });
    const taskId = new URL(page.url()).searchParams.get("task");
    const running = (await get(`/api/workbench/runs/${taskId}`)).run;
    assert.ok(running.confirmed_scene_revision > savedDraft.meta.revision);
    await page.reload();
    await page.waitForURL((url) => url.searchParams.get("run") === taskId && !url.searchParams.has("task"), { timeout: 120000 });
    const computed = await get(`/api/workbench/runs/${taskId}`);
    assert.equal(computed.run.status, "succeeded");
    const input = (await get(`/api/workbench/scene/confirmed/${computed.run.confirmed_scene_revision}`)).building;
    assert.deepEqual(computed.scene.floors, input.floors); assert.deepEqual(computed.scene.stair, input.stair);
    assert.match(await version.innerText(), new RegExp(`结果对应已保存 V${computed.run.confirmed_scene_revision}`));
    console.log("PASS: candidate/baseline retention, immutable historical versions, reason-only update without duplicate layout, browser-scoped persistence, stale references rejected, storage failure retains server snapshot with explicit warning, exact candidate refresh and real 4-person run linked to saved version", taskId);
  } else {
    assert.deepEqual(writes, []);
    assert.deepEqual(await get("/api/workbench/scene/confirmed"), savedBefore);
    assert.deepEqual(await get("/api/workbench/runs"), runsBefore);
  }
  await history();
  if (await page.getByRole("button", { name: "加载更早版本", exact: true }).count()) {
    const before = await page.locator(".version-card").count();
    await page.getByRole("button", { name: "加载更早版本", exact: true }).click();
    await wait(async () => await page.locator(".version-card").count() > before, "older versions pagination");
  }
  await page.screenshot({ path: "output/studio-versions-history.png", fullPage: true });
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click();
  for (const [width, height] of [[1024, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const bar = await version.boundingBox(); assert.ok(bar.width <= width);
    await page.screenshot({ path: `output/studio-versions-${width}.png`, fullPage: true });
  }
  assert.deepEqual(await get(`/api/workbench/runs/${runId}`), archive);
  assert.deepEqual(errors, []);
  console.log("PASS: layout/result distinction, deep links and refresh, saved-state undo/redo, change summary, draft protection, unrun states, exact export identities, responsive layouts and original archive preservation; no pageerror");
} finally { await context.close(); await browser.close(); }
