import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8874";
const samples = process.env.CROWDTURB_IFC_TEST_MODELS || "output/ifc-test-models";
const evidence = "output/ifc-preview-e2e";
await fs.mkdir(evidence, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
const button = (name) => page.getByRole("button", { name, exact: true });
const input = page.getByLabel("选择 IFC 文件", { exact: true });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

async function upload(file) {
  const pending = page.waitForResponse((res) => res.url().endsWith("/api/workbench/ifc/preview"), { timeout: 45000 });
  await input.setInputFiles(path.join(samples, file));
  const response = await pending;
  assert.equal(response.status(), 200);
  await page.getByText(file, { exact: false }).waitFor();
  // Chromium can discard request metadata for large uploads before
  // Playwright reads the response body. Check parsed values over HTTP.
  const checked = await page.request.post(base + "/api/workbench/ifc/preview", {
    data: await fs.readFile(path.join(samples, file)),
  });
  assert.equal(checked.status(), 200);
  return checked.json();
}

try {
  await page.goto(base + "/#projects");
  await button("从图纸新建").click();
  await page.getByLabel("选择平面图", { exact: true }).waitFor();
  assert.equal(await button("预览 IFC 模型").count(), 0);
  await button("关闭建筑导入").click();
  await button("导入 IFC").click();
  await page.getByRole("heading", { name: "IFC 建筑预览" }).waitFor();

  await input.setInputFiles({ name: "invalid.ifc", mimeType: "application/octet-stream", buffer: Buffer.from("not an IFC model") });
  await page.getByRole("alert").getByText("请选择有效的 .ifc 建筑文件。").waitFor();

  const house = await upload("01-FZK-Haus-IFC2X3.ifc");
  const [ground, upper] = house.floors;
  assert.deepEqual(house.floors.map((floor) => floor.elevation_m), [0, 2.7]);
  assert.deepEqual(house.floors.map((floor) => floor.objects.length), [15, 4]);
  assert.deepEqual(house.floors.map((floor) => floor.unshown), [{}, {}]);
  const doors = ground.objects.filter(({ kind }) => kind === "door");
  assert.deepEqual(doors.map(({ width_m }) => width_m).sort(), [.885, .885, .885, 1.01, 2.01]);
  assert.ok(doors.every((door) => door.wall && door.rings.length));
  const houseWalls = house.floors.flatMap((floor) => floor.objects.filter(({ kind }) => kind === "wall"));
  assert.equal(houseWalls.reduce((total, wall) => total + wall.segments.length, 0), 18);
  assert.equal(houseWalls.reduce((total, wall) => total + wall.preserved_doors, 0), 5);
  assert.equal(upper.objects.filter(({ lowered_section }) => lowered_section).length, 2);
  assert.equal(await page.locator("path[data-ifc-kind=wall]").count(), 13);
  assert.equal(await page.locator("path[data-ifc-kind=door]").count(), 5);
  assert.equal(await page.locator("path[data-ifc-kind=stair]").count(), 1);
  await page.getByRole("region", { name: ground.name }).getByLabel("查看构件").selectOption(doors[0].id);
  await page.getByText(/门宽 .* m · 关联墙体/).waitFor();
  await page.screenshot({ path: evidence + "/fz-k-haus.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: evidence + "/fz-k-haus-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 980 });

  const simple = await upload("02-buildingSMART-Simple-Scene-IFC4.ifc");
  assert.equal(simple.meters_per_unit, .001);
  await page.getByText(/文件只有一层/).waitFor();
  assert.equal(await page.getByLabel("第二预览楼层").count(), 0);
  assert.equal(await page.locator("path[data-ifc-kind=wall]").count(), 4);
  assert.ok(await button("生成可编辑草稿").isDisabled());

  const revit = await upload("03-Revit-RAC-Basic-IFC4.ifc");
  assert.equal(revit.floors.length, 6);
  const first = page.getByLabel("第一预览楼层");
  const second = page.getByLabel("第二预览楼层");
  assert.equal(await first.locator("option:checked").innerText(), "Level 1 · 0 m");
  assert.equal(await second.locator("option:checked").innerText(), "Level 2 · 3 m");
  await page.getByText(/扇门缺少开洞与墙体关联/).first().waitFor();
  await second.selectOption(revit.floors.find((floor) => floor.name === "Roof Line").id);
  await page.getByRole("region", { name: "Roof Line" }).getByText("该标高暂无可绘制轮廓").waitFor();
  assert.ok(await button("生成可编辑草稿").isDisabled());
  await page.screenshot({ path: evidence + "/revit-level-choice.png", fullPage: true });
  await button("返回场馆首页").click();
  await page.getByRole("heading", { name: "你的场馆" }).waitFor();
  await button("导入 IFC").click();
  await upload("01-FZK-Haus-IFC2X3.ifc");
  await page.getByLabel("场馆名称", { exact: true }).fill("FZK-Haus 导入测试");
  await page.getByText(/转换 13\/13 面墙.*保留 5\/5 处/).waitFor();
  await button("生成可编辑草稿").click();
  await page.getByRole("button", { name: "FZK-Haus 导入测试", exact: true }).waitFor();
  await button("二维").click();
  const editor = page.getByLabel("可编辑楼层平面", { exact: true });
  const walls = editor.locator('[data-plan-id^="wall:"]');
  assert.equal(await walls.count(), 14);
  assert.equal(await editor.locator(".plan-shape.exit").count(), 0);
  await page.getByLabel("编辑楼层", { exact: true }).selectOption("1");
  assert.equal(await walls.count(), 4);
  await page.screenshot({ path: evidence + "/fz-k-haus-draft.png", fullPage: true });
  await button("撤销修改").click();
  assert.equal(await page.locator('[data-plan-id*="W-IFC-"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: separate IFC entry, real model uploads, wall and door geometry, single-floor and empty level guard, both editable floors, one-step undo");
} catch (error) {
  await page.screenshot({ path: evidence + "/failure.png", fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
