// Run only against a disposable local Studio database with the ONNX model.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const baseURL = process.env.CROWDTURB_STUDIO_URL;
assert.equal(process.env.CROWDTURB_DISPOSABLE_DB, "1");
assert.equal(new URL(baseURL).hostname, "127.0.0.1");
const scene = JSON.parse(await readFile(new URL(
  "../../apps/web/scene-config/scenes/acceptance/05_stair.building.json", import.meta.url), "utf8"));
const opening = { id: "OP1", name: "楼梯洞口", x: 3, y: 4, w: 4, h: 4 };
scene.floors[1].geometry.openings = [opening];
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
const page = await browser.newPage({ baseURL, viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const button = name => page.getByRole("button", { name, exact: true });

async function upload() {
  const response = page.waitForResponse(r => r.url().endsWith("/scene/validate") && r.request().method() === "POST");
  await page.locator('input[accept=".json,application/json"]').setInputFiles({
    name: "stair.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(scene)),
  });
  return response;
}

async function checkSlab(dimension) {
  await page.waitForFunction(mode => {
    const e = document.querySelector(".scene-host")?.__studioScene;
    return e?.props.dimension === mode && e.roots[1]?.children.some(m => m.userData.floorSlab);
  }, dimension);
  const area = await page.locator(".scene-host").first().evaluate(host => {
    const slab = host.__studioScene.roots[1].children.find(m => m.userData.floorSlab);
    const { groups, attributes: { position } } = slab.geometry;
    const { start, count } = groups.find(group => group.materialIndex === 2);
    let total = 0;
    for (let i = start; i < start + count; i += 3) {
      const dx = j => position.getX(i + j) - position.getX(i);
      const dz = j => position.getZ(i + j) - position.getZ(i);
      total += Math.abs(dx(1) * dz(2) - dx(2) * dz(1)) / 2;
    }
    return total;
  });
  assert.ok(Math.abs(area - 85) < 1e-5, "100 m² slab minus 16 m² opening plus 1 m² landing");
}

try {
  await page.goto("/");
  await button("修改布局").click();
  await page.getByTestId("scene-canvas").first().waitFor();
  assert.equal((await upload()).status(), 200);
  await page.locator(".toast").filter({ hasText: "导入校验通过" }).waitFor();
  await button("运行仿真").click();
  const queued = page.waitForResponse(r => r.url().endsWith("/workbench/runs") && r.request().method() === "POST");
  await button("检查并开始计算").click();
  const run = (await (await queued).json()).run.run_id;
  await page.waitForURL(u => u.searchParams.get("run") === run && !u.searchParams.has("task"), { timeout: 90000 });
  const path = "/api/workbench/runs/" + run + "/views/baseline/trajectory";
  const trace = await (await page.request.get(path)).json();
  assert.equal(trace.frames[0].agents.length, 25);
  assert.equal(trace.exit_events.length, 25);
  await button("3D").click();
  await checkSlab("3d");
  await button("2D").click();
  await page.getByLabel("查看楼层", { exact: true }).selectOption("1");
  await checkSlab("2d");
  scene.floors[0].geometry.openings = [{ ...opening, x: 4, y: 0, w: 0.5, h: 0.5 }];
  const response = await upload();
  assert.equal(response.status(), 422);
  assert.match((await response.json()).error.message, /开洞覆盖出口 E1/);
  await page.locator(".error-banner").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("run"), run);
  assert.deepEqual(errors, []);
  console.log("PASS Studio stair opening, 25 exits, 85 m² in 3D and 2D, invalid import kept the run");
} finally {
  await browser.close();
}
