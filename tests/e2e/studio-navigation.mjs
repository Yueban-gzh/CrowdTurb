import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8874";
if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES !== "1") throw Error("Use an isolated preview database and explicitly allow test writes.");
const archive = "preview-1fa5d9789bf049f392a38fa4549a74e4";
const report = "output/navigation-review";
await fs.mkdir(report, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const canvas = () => page.getByLabel("图片标定画布", { exact: true });
const currentFloor = () => page.getByLabel("编辑楼层", { exact: true });
const stairTool = () => page.locator(".unified-toolbar").getByRole("button", { name: "连接楼梯", exact: true });
const get = async (path) => (await page.request.get(base + path)).json();
const render = (name) => page.screenshot({ path: `${report}/${name}.png` });

async function point(x, y) {
  const screen = await canvas().evaluate((svg, [x, y]) => {
    const p = svg.createSVGPoint(); p.x = x; p.y = y;
    const position = p.matrixTransform(svg.getScreenCTM());
    return [position.x, position.y];
  }, [x, y]);
  await page.mouse.click(...screen);
}

async function selectFixture(name, drop = false) {
  const png = await page.evaluate((name) => {
    const c = document.createElement("canvas");
    c.width = 1920; c.height = 1280;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = "#193453"; ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, 1900, 1260);
    ctx.strokeRect(900, 540, 120, 200);
    ctx.beginPath(); ctx.moveTo(160, 1000); ctx.lineTo(560, 1000); ctx.stroke();
    ctx.font = "42px sans-serif"; ctx.fillStyle = "#193453"; ctx.fillText("10 m", 290, 980);
    ctx.fillText(name, 60, 80);
    return c.toDataURL("image/png").split(",")[1];
  }, name);
  const input = page.getByLabel("选择平面图", { exact: true });
  if (drop) {
    const transfer = await page.evaluateHandle(([name, png]) => {
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], name, { type: "image/png" }));
      return transfer;
    }, [name, png]);
    await page.locator(".import-file").dispatchEvent("drop", { dataTransfer: transfer });
    await transfer.dispose();
  } else {
    await input.setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  }
  await canvas().waitFor();
}

async function calibrate() {
  await point(160, 1000); await point(560, 1000);
  await page.getByLabel("这段实际长度（m）", { exact: true }).fill("10");
  await button("预览导入影响").click();
  await page.getByLabel("楼层对齐预览").waitFor();
}

try {
  const beforeRuns = (await get("/api/workbench/runs")).runs;
  const beforeImages = (await get("/api/workbench/floorplans")).images.length;
  await page.goto(base);
  await button("进入实时观察").waitFor();
  await page.getByRole("heading", { name: "你的场馆" }).waitFor();
  assert.ok(await button("修改布局").isVisible());
  await page.getByRole("button", { name: /查看示例回放/ }).click();
  await button("播放归档").waitFor();
  await button("关闭归档回放").click();
  assert.deepEqual((await get("/api/workbench/runs")).runs, beforeRuns);
  await render("projects-1440");
  await page.setViewportSize({ width: 390, height: 900 });
  assert.ok(await button("从图纸新建").isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await render("projects-390");
  await page.setViewportSize({ width: 1440, height: 960 });
  await button("从图纸新建").click();
  await page.getByRole("heading", { name: "从图纸新建场馆" }).waitFor();
  await page.getByLabel("平面图选图示例").waitFor();
  await button("取消").click();
  await page.getByRole("heading", { name: "你的场馆" }).waitFor();
  assert.equal((await get("/api/workbench/floorplans")).images.length, beforeImages);

  await button("从图纸新建").click();
  await page.getByLabel("场馆名称", { exact: true }).fill("教学楼东区");
  await selectFixture("navigation-level-1.png", true);
  await button("预览导入影响").click();
  await page.getByText("先在图上标出一段已知长度的起点和终点。", { exact: true }).waitFor();
  await calibrate();
  await page.getByText(/两层从空布局开始。楼梯预留/).waitFor();
  await button("应用到 L1 草稿").click();
  await page.getByTestId("floorplan-overlay").waitFor();
  assert.equal(await currentFloor().inputValue(), "0");
  assert.equal(await button("二维").getAttribute("aria-pressed"), "true");
  await button("自动识别墙线").click();
  await page.getByRole("dialog", { name: "核对识别墙线" }).getByRole("checkbox", { name: /^候选墙线 1\s/ }).waitFor();
  const dialog = page.getByRole("dialog", { name: "核对识别墙线" });
  const target = dialog.locator("line[data-wall]").first();
  const center = await target.evaluate(line => {
    const pt = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
    return [pt.x, pt.y];
  });
  await page.mouse.click(...center);
  const marked = dialog.locator('label[data-active="true"] input');
  assert.ok(await marked.isChecked());
  await page.mouse.click(...center);
  assert.equal(await marked.isChecked(), false);
  await button("返回编辑").click();
  const tools = page.getByLabel("建筑工具", { exact: true });
  await button("沿底图画墙").click();
  const plan = page.getByLabel("可编辑楼层平面", { exact: true });
  const wall = plan.locator(".plan-shape.wall");
  const clickWallPoint = async (x, y) => {
    const position = await plan.evaluate((svg, [x, y]) => {
      const height = svg.querySelector("g > rect").height.baseVal.value;
      const p = new DOMPoint(x, height - y).matrixTransform(svg.getScreenCTM());
      return [p.x, p.y];
    }, [x, y]);
    await page.mouse.click(...position);
  };
  await clickWallPoint(4, 4);
  await plan.locator(".wall-start").waitFor();
  assert.equal(await wall.count(), 0);
  await clickWallPoint(10, 4);
  await wall.first().waitFor({ state: "attached" });
  await page.getByLabel("绘图吸附", { exact: true }).selectOption("0.1");
  await clickWallPoint(10.2, 4);
  await clickWallPoint(10, 7);
  await wall.nth(1).waitFor({ state: "attached" });
  await clickWallPoint(10, 9);
  await clickWallPoint(10, 12);
  await wall.nth(2).waitFor({ state: "attached" });
  assert.deepEqual(await wall.evaluateAll((lines) => lines.map((line) => ["x1", "y1", "x2", "y2"].map((attr) => Number(line.getAttribute(attr))))),
    [[4, 4, 10, 4], [10, 4, 10, 7], [10, 9, 10, 12]]);
  for (let i = 0; i < 3; i++) await button("撤销修改").click();
  assert.equal(await wall.count(), 0);
  await tools.selectOption("exit");
  const edge = page.locator(".plan-exit-boundary");
  await edge.waitFor();
  const [center, west] = await edge.evaluate((element) => {
    const bounds = element.getBBox(), matrix = element.getScreenCTM();
    return [bounds.width / 2, 0].map((x) => {
      const point = new DOMPoint(x, bounds.height / 2).matrixTransform(matrix);
      return [point.x, point.y];
    });
  });
  await page.mouse.click(...center);
  await page.getByText(/当前计算模型只支持矩形场地边界出口/).waitFor();
  assert.equal(await page.locator(".plan-shape.exit").count(), 0);
  await page.mouse.click(...west);
  await page.getByText(/当前计算模型只支持矩形场地边界出口/).waitFor({ state: "hidden" });
  await tools.selectOption("select");

  await currentFloor().selectOption("1");
  await button("添加本层图纸").click();
  await page.getByRole("heading", { name: "L2 楼层图纸" }).waitFor();
  await selectFixture("navigation-level-2.png");
  await render("calibration-1440");
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await button("预览导入影响").boundingBox();
    assert.ok(bounds && bounds.y + bounds.height <= 900, `primary action visible at ${width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await render(`calibration-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await calibrate();
  assert.ok(await page.getByRole("radio", { name: /保留构件，只替换底图/ }).isChecked());
  await button("应用到 L2 草稿").click();
  await page.getByTestId("floorplan-overlay").waitFor();
  assert.equal(await currentFloor().inputValue(), "1");
  await page.getByLabel("叠看另一层底图（二维）", { exact: true }).check();
  assert.equal(await page.getByTestId("floorplan-overlay").count(), 2);
  const buildingCanvas = await page.getByLabel("可编辑楼层平面", { exact: true }).boundingBox();
  assert.ok(buildingCanvas && buildingCanvas.height >= 340 && buildingCanvas.y + buildingCanvas.height <= 960);
  await render("building-1440");

  await button("返回你的场馆").click();
  await page.getByRole("img", { name: "当前场馆平面底图" }).waitFor();
  await page.getByRole("heading", { name: "教学楼东区", exact: true }).waitFor();
  await button("改场馆名").click();
  await page.getByLabel("场馆名称", { exact: true }).fill("教学楼东区复核");
  await button("确认名称").click();
  await page.getByRole("button", { name: "教学楼东区复核", exact: true }).waitFor();
  await button("返回你的场馆").click();
  await button("修改布局").click();
  await page.getByTestId("unified-editor").waitFor();
  assert.equal(await currentFloor().inputValue(), "1");
  await stairTool().click();
  const stair = page.getByLabel("楼梯设计宽度", { exact: true });
  await stair.fill("2.25"); await stair.press("Enter");
  await page.getByRole("navigation", { name: "布局视图" }).getByRole("button", { name: "人群与运行" }).click();
  await button("运行仿真").waitFor();
  await page.getByRole("navigation", { name: "布局视图" }).getByRole("button", { name: "建筑" }).click();
  await stairTool().click();
  assert.equal(await stair.inputValue(), "2.25");
  await page.goto(base);
  await button("修改布局").click();
  assert.equal(await currentFloor().inputValue(), "1");
  await stairTool().click();
  assert.equal(await stair.inputValue(), "2.25");
  await button("保存布局").click();
  await page.getByText(/场景已保存到本地服务/).waitFor();
  const saved = (await get("/api/workbench/scene/confirmed")).building;
  assert.equal(saved.meta.name, "教学楼东区复核");
  assert.equal(saved.floors[0].exits.length, 1);
  assert.equal(saved.floors[0].exits[0].side, "W");
  assert.equal(saved.floors[0].meta.floorplan.file_name, "navigation-level-1.png");
  assert.equal(saved.floors[1].meta.floorplan.file_name, "navigation-level-2.png");
  await page.reload();
  await page.getByRole("button", { name: "教学楼东区复核", exact: true }).waitFor();
  await button("返回你的场馆").click();
  await button("改场馆名").click();
  await page.getByLabel("场馆名称", { exact: true }).fill("教学楼东区最终版");
  await button("确认名称").click();
  assert.equal((await get("/api/workbench/scene/confirmed")).building.meta.name, "教学楼东区复核");
  await button("保存布局").click();
  await page.getByText(/场景已保存到本地服务/).waitFor();
  assert.equal((await get("/api/workbench/scene/confirmed")).building.meta.name, "教学楼东区最终版");

  await page.goto(`${base}/?run=${archive}#analysis`);
  await page.getByRole("heading", { name: /超限热点记录/ }).waitFor({ timeout: 30000 });
  assert.equal(await button("结果").getAttribute("aria-current"), "page");
  assert.equal(await page.getByRole("navigation", { name: "结果视图" }).getByRole("button", { name: "分析" }).getAttribute("aria-current"), "page");
  await page.locator(".heat-legend").waitFor({ state: "visible" });
  await page.locator("[data-hotspot]").first().click();
  await page.getByTestId("selected-hotspot").waitFor();
  await render("archive-analysis-1440");
  await button("回放").click();
  assert.equal(await button("回放").getAttribute("aria-current"), "page");
  await button("对比").click();
  assert.equal(await button("对比").getAttribute("aria-current"), "page");
  assert.equal(new URL(page.url()).searchParams.get("run"), archive);
  assert.deepEqual((await get("/api/workbench/runs")).runs, beforeRuns);
  assert.deepEqual(errors, []);
  console.log("PASS: split import, two-floor draft, stair edit/resume, direct archived analysis, hotspot, 1440/1024/390");
} catch (error) {
  await render("failure").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
