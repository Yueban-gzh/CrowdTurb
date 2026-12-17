// CI shell check with a local scene fixture. No inference or persisted writes.
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const building = JSON.parse(await readFile(new URL("../../apps/web/scene-config/scenes/acceptance/05_stair.building.json", import.meta.url)));
const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const data = {"/api/workbench/runs": {runs: []}, "/api/workbench/scene/confirmed": {building: null},
      "/api/workbench/scene": {building}}[path];
    return data ? route.fulfill({json:data}) : route.abort();
  });
  await page.goto(process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8873");
  const click = name => page.getByRole("button", {name, exact:true}).click();
  await click("修改布局");
  await page.getByTestId("scene-canvas").first().waitFor();
  await click("结果");
  await page.getByLabel("结果空状态").waitFor();
  await click("对比");
  await page.getByLabel("方案对比空状态").waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS Studio layout and empty result/compare navigation");
} finally { await browser.close(); }
