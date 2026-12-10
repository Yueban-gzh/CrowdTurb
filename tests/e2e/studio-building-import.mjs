import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium } from "playwright";
const base = process.env.CROWDTURB_STUDIO_URL || "http://127.0.0.1:8874";
const legacyBase = process.env.CROWDTURB_STUDIO_API_URL || "http://127.0.0.1:8776";
if (process.env.CROWDTURB_STUDIO_ALLOW_WRITES !== "1") throw new Error("Use an isolated DB and explicitly enable writes.");
await fs.mkdir("output/import-review", { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: {width:1600,height:1100}, reducedMotion:"reduce" });
const errors=[]; page.on("pageerror",e=>errors.push(e.message));
const get=async path=>(await page.request.get(base+path)).json();
const wait=async(fn,label)=>{for(let i=0;i<150;i++){if(await fn())return;await page.waitForTimeout(100);}throw new Error("Timeout: "+label);};
const button=name=>page.getByRole("button",{name,exact:true});
const engine=fn=>page.locator(".scene-host").first().evaluate((el,source)=>Function("e",`return (${source})(e)`)(el.__studioScene),fn.toString());
const scene=()=>engine(e=>e.props.native);
async function clickImage([x, y]) {
  const [screenX, screenY] = await page.getByLabel("图片标定画布", { exact: true }).evaluate((svg, [x, y]) => {
    const point = svg.createSVGPoint(); point.x = x; point.y = y;
    const screen = point.matrixTransform(svg.getScreenCTM()); return [screen.x, screen.y];
  }, [x, y]);
  await page.mouse.click(screenX, screenY);
}
async function drawTestImage(floor) {
  const payload = await page.evaluate((floor) => {
    const canvas = document.createElement("canvas");
    canvas.width = floor < 0 ? 800 : floor === 1 ? 1600 : 1920;
    canvas.height = floor < 0 ? 400 : floor === 1 ? 1120 : 1280;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.lineWidth = 6; ctx.strokeStyle = "#162942"; ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
    ctx.strokeRect(920, 480, 80, 320);
    ctx.beginPath(); ctx.moveTo(160, 1000); ctx.lineTo(560, 1000); ctx.stroke();
    ctx.font = "24px sans-serif";
    ctx.fillStyle = "#18283a"; ctx.fillText("10 m", 300, 985);
    if (floor) {
      ctx.fillStyle = "#e3f4ed"; ctx.fillRect(965, 180, 420, 190);
      ctx.fillStyle = "#23563a"; ctx.fillText("EXIT / PLAN KEY", 985, 216);
      ctx.fillText("STAIR", 1010, 720);
    }
    return canvas.toDataURL(floor === 1 ? "image/jpeg" : "image/png").split(",")[1];
  }, floor);
  return { name: floor < 0 ? "small.png" : floor === 1 ? "floor-2.jpg" : "floor-1.png", mimeType: floor === 1 ? "image/jpeg" : "image/png", buffer: Buffer.from(payload, "base64") };
}
async function openImport(floor){await button("导入建筑").first().click();await page.getByLabel("导入目标楼层",{exact:true}).selectOption(String(floor));}
async function addImage(floor, file){
  await openImport(floor);
  await page.getByLabel("选择平面图",{exact:true}).setInputFiles(file);
  await page.getByLabel("图片标定画布",{exact:true}).waitFor();
  await clickImage([160,1000]);await clickImage([560,1000]);
  if(floor===0){await button("预览导入影响").click();await page.getByRole("dialog",{name:"导入建筑",exact:true}).getByRole("alert").waitFor();await page.getByLabel("图片标定画布",{exact:true}).waitFor();}
  await page.getByLabel("这段实际长度（m）",{exact:true}).fill("10");
  if(floor===1){
    await page.getByText("旋转、对齐和裁剪设置（可选）", { exact: true }).click();
    await button("与 L1 底图选点对齐").click();
    const pos=await page.getByLabel("另一层对齐选点",{exact:true}).evaluate(el=>{const p=el.createSVGPoint();p.x=920;p.y=800;const q=p.matrixTransform(el.getScreenCTM());return[q.x,q.y];});
    await page.mouse.click(...pos);await clickImage([920,800]);
  }
  await page.screenshot({path:`output/import-review/calibration-L${floor+1}.png`,fullPage:true});
  await button("预览导入影响").click();await page.getByLabel("楼层对齐预览",{exact:true}).waitFor();
  const replace = page.getByRole("radio", { name: /清空本层后重新描绘/ });
  assert.equal(await replace.isChecked(), true);
  if (floor === 0) {
    await page.getByRole("radio", { name: /从图纸新建整栋/ }).check();
    await page.getByText(/两层从空布局开始/).waitFor();
  }
  await page.getByRole("radio", { name: /保留构件，只替换底图/ }).check();
  if(floor===0){
    const deny=route=>route.fulfill({status:503,json:{error:{message:"测试：本地图片存储暂不可用，请重试。"}}});
    await page.route("**/api/workbench/floorplans?**",deny);await button("应用到 L1 草稿").click();
    await page.getByText("测试：本地图片存储暂不可用，请重试。",{exact:true}).waitFor();await page.getByLabel("楼层对齐预览",{exact:true}).waitFor();
    await page.unroute("**/api/workbench/floorplans?**",deny);
  }
  await button(`应用到 L${floor+1} 草稿`).click();await page.getByRole("dialog",{name:"导入建筑",exact:true}).waitFor({state:"hidden"});
  await wait(async()=>await page.getByTestId("floorplan-overlay").count()>0,"2D floorplan");
}
try{
  const template=(await get("/api/workbench/scene")).building;
  template.meta.name="建筑图片导入功能核验";
  template.floors.forEach((f,i)=>{for(const k of ["walls","obstacles","facilities","passages"])f.geometry[k]=[];f.variable_parameters=[];f.params.T=.16;f.crowd.zones=[{id:"Z1",name:"测试人员",polygon:i?[[3,22],[10,22],[10,28],[3,28]]:[[3,3],[10,3],[10,9],[3,9]],count:2,profile:"standing"}];f.exits=[{id:"E1",name:"南侧出口",side:"S",offset:22,width:4}];});
  template.stair={x_m:24,lower_y_m:12,upper_y_m:20,width_m:2};
  await page.goto(base);await page.getByTestId("scene-canvas").first().waitFor({timeout:30000});
  await page.locator('input[accept=".json,application/json"]').setInputFiles({name:"import-test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(template))});
  await page.getByText("导入校验通过，已打开为新的布局草稿。",{exact:true}).waitFor();
  await button("建筑").click();
  const initial=await scene();
  // A small reference is usable without upscaling; cancelling keeps the entire draft.
  const beforeImages=(await get("/api/workbench/floorplans")).images.length;
  await openImport(0);await page.getByLabel("选择平面图",{exact:true}).setInputFiles(await drawTestImage(-1));
  await page.getByText(/图片较小，仍可作底图/).waitFor();await button("关闭建筑导入").click();
  assert.equal((await get("/api/workbench/floorplans")).images.length,beforeImages);assert.deepEqual(await scene(),initial);
  const gallery = page.getByLabel("平面图选图示例", { exact: true });
  const exampleTypes = ["扫描蓝图", "CAD / PDF 导出图", "电子平面简图", "消防疏散图", "场馆导览 / 布置图", "纸图正拍照", "手绘平面草图"];
  const sampleUrls = [];
  for (const type of exampleTypes) {
    await openImport(0);
    await gallery.getByRole("button", { name: type, exact: true }).click();
    await gallery.getByRole("img").evaluate((image) => image.decode());
    sampleUrls.push(await gallery.getByRole("img").getAttribute("src"));
    if (type === "扫描蓝图") {
      await page.screenshot({ path: "output/import-review/gallery-desktop.png" });
      await page.setViewportSize({ width: 390, height: 900 });
      assert.equal(await gallery.evaluate((el) => el.getBoundingClientRect().right > innerWidth), false);
      await gallery.scrollIntoViewIfNeeded();
      await page.screenshot({ path: "output/import-review/gallery-mobile.png" });
      await page.setViewportSize({ width: 1600, height: 1100 });
      await gallery.getByRole("button", { name: "二层图", exact: true }).click();
      await gallery.getByRole("img").evaluate((image) => image.decode());
      sampleUrls.push(await gallery.getByRole("img").getAttribute("src"));
    }
    await button("用这张示例练习导入").click();
    await page.getByLabel("图片标定画布", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("这段实际长度（m）", { exact: true }).inputValue(), "");
    if (type === "扫描蓝图") {
      const points = await page.getByLabel("图片标定画布", { exact: true }).evaluate((svg) => [412, 543].map((x) => {
        const point = svg.createSVGPoint(); point.x = x; point.y = 934;
        const screen = point.matrixTransform(svg.getScreenCTM()); return [screen.x, screen.y];
      }));
      for (const point of points) await page.mouse.click(...point);
      await page.getByLabel("这段实际长度（m）", { exact: true }).fill("3");
      await button("预览导入影响").click();
      await page.getByLabel("楼层对齐预览", { exact: true }).waitFor();
    }
    await button("关闭建筑导入").click();
  }
  assert.equal((await get("/api/workbench/floorplans")).images.length, beforeImages);
  assert.deepEqual(await scene(), initial);
  for (const [index, url] of sampleUrls.entries()) {
    const raw = await page.request.get(new URL(url, base).href);
    assert.ok(raw.ok());
    const file = `floorplan-example-${index}.${url.includes(".png") ? "png" : "jpg"}`;
    const uploaded = await page.request.post(base + "/api/workbench/floorplans?floor=0&filename=" + file, { data: await raw.body() });
    assert.equal(uploaded.status(), 201, file);
  }
  const fixtureFirst = await drawTestImage(0), fixtureSecond = await drawTestImage(1);
  await addImage(0, fixtureFirst); await button("三维").click();
  let first=await scene();assert.ok(Math.abs(first.floors[0].meta.floorplan.calibration.pixels_per_meter-40)<.3);assert.deepEqual(first.floors[0].geometry,initial.floors[0].geometry);
  await wait(()=>engine(e=>e.roots[0].children.some(o=>o.userData.floorplan&&o.material.map.image)) ,"3D texture");
  assert.equal(await engine(e=>e.pickables.some(o=>o.userData.floorplan)),false);
  await page.getByLabel("显示本层底图",{exact:true}).uncheck();assert.equal(await engine(e=>e.roots[0].children.find(o=>o.userData.floorplan).visible),false);await page.getByLabel("显示本层底图",{exact:true}).check();
  await page.getByText("按底图描绘建筑", { exact: true }).click();
  await page.getByLabel("导入后的描绘指引",{exact:true}).getByRole("button",{name:"对照底图画墙",exact:true}).waitFor();
  await page.getByText("按底图描绘建筑", { exact: true }).click();
  const three = page.locator(".editor-three");
  assert.ok((await three.boundingBox()).height >= 380);
  await button("放大编辑区").click();
  assert.equal(await page.locator(".object-panel").isVisible(), false);
  await button("恢复工作区").click();
  await page.getByText("实验工具", { exact: true }).click();
  await button("试用墙线候选").click();
  const review = page.getByRole("dialog", { name: "核对识别墙线", exact: true });
  await review.getByRole("checkbox").first().check();
  await review.getByRole("button", { name:"加入 1 段墙", exact: true }).click();
  await review.waitFor({ state:"hidden" });
  const converted = await scene();
  assert.equal(converted.floors[0].geometry.walls.length, first.floors[0].geometry.walls.length + 1);
  const wallId = converted.floors[0].geometry.walls.at(-1).id;
  await wait(() => page.locator(".editor-three .scene-host").evaluate((el,id) => el.__studioScene.objectGroups.has("wall:0:" + id), wallId), "recognized 3D wall");
  await button("撤销修改").click();
  assert.deepEqual((await scene()).floors[0], first.floors[0]);
  await page.screenshot({path:"output/import-review/floorplan-3d.png",fullPage:true});
  await addImage(1, fixtureSecond); await button("三维").click();
  const both=await scene();assert.deepEqual(both.floors[0],first.floors[0]);assert.equal(both.floorplan_hashes.filter(Boolean).length,2);
  assert.deepEqual(both.floors.map(f => [f.meta.floorplan.width_px, f.meta.floorplan.height_px]), [[1920, 1280], [1600, 1120]]);
  // Recalibrate without re-uploading and retain all authored objects. Undo is one step.
  const imagesBefore=(await get("/api/workbench/floorplans")).images.length;
  await button("调整底图").click();await button("调整本层已有底图").click();await page.getByText("旋转、对齐和裁剪设置（可选）", { exact: true }).click();await page.getByLabel("图片旋转角度（°）",{exact:true}).fill("37.5");
  await button("预览导入影响").click();await button("应用到 L2 草稿").click();await page.getByRole("dialog",{name:"导入建筑",exact:true}).waitFor({state:"hidden"});
  await button("三维").click();assert.equal((await scene()).floors[1].meta.floorplan.calibration.rotation_deg,37.5);assert.equal((await get("/api/workbench/floorplans")).images.length,imagesBefore);
  await button("撤销修改").click();assert.deepEqual((await scene()).floors,both.floors);
  await button("二维").click();await page.getByLabel("叠看另一层底图（二维）",{exact:true}).check();assert.equal(await page.getByTestId("floorplan-overlay").count(),2);
  // Existing plan tools create real geometry on top of the reference.
  if (!(await button("对照底图画墙").isVisible())) await page.getByText("按底图描绘建筑", { exact: true }).click();
  await button("对照底图画墙").click();
  assert.equal(await page.getByLabel("建筑工具", { exact: true }).inputValue(), "wall");
  const svg=page.getByLabel("可编辑楼层平面",{exact:true});
  await svg.scrollIntoViewIfNeeded();
  const coordinates=await svg.evaluate(el=>{const height=el.querySelector("g > rect").height.baseVal.value;return [[5,22],[15,22]].map(([x,y])=>{const p=el.createSVGPoint();p.x=x;p.y=height-y;const q=p.matrixTransform(el.getScreenCTM());return[q.x,q.y];});});
  await page.mouse.move(...coordinates[0]);await page.mouse.down();await page.mouse.move(...coordinates[1],{steps:10});await page.mouse.up();
  await svg.locator(".plan-shape.wall").first().waitFor({ state: "attached" });
  await button("三维").click();assert.equal((await scene()).floors[1].geometry.walls.length,1);
  await button("撤销修改").click();assert.equal((await scene()).floors[1].geometry.walls.length,0);
  await page.getByText("按底图描绘建筑", { exact: true }).click();
  await button("定位共同楼梯").click();
  await page.getByLabel("楼梯横坐标（m）", { exact: true }).waitFor();
  await button("设置初始人群").click();
  assert.equal(await button("人群").getAttribute("aria-current"), "page");
  await button("建筑").click();
  if (!(await button("查看问题与修改位置").isVisible())) await page.getByText("按底图描绘建筑", { exact: true }).click();
  await button("查看问题与修改位置").click();
  await page.getByRole("dialog", { name: "检查与问题", exact: true }).waitFor();
  await button("关闭问题清单").click();
  const oldRevision=(await get("/api/workbench/scene/confirmed")).building?.meta.revision || 0;
  await button("保存场景").click();await wait(async()=>((await get("/api/workbench/scene/confirmed")).building?.meta.revision || 0)>oldRevision,"new saved source links");
  await wait(()=>Promise.resolve(new URL(page.url()).searchParams.has("layout")),"saved layout URL");
  const saved=(await get("/api/workbench/scene/confirmed")).building;assert.equal(saved.floorplan_sources.length,2);
  const original=await page.request.get(base+saved.floorplan_sources[0].image.original_url);assert.deepEqual(await original.body(),fixtureFirst.buffer);
  await page.reload();await page.getByTestId("unified-editor").waitFor({timeout:30000});await button("三维").click();
  assert.deepEqual((await scene()).floors,saved.floors);
  await button("运行仿真").click();await button("检查并开始计算").click();await page.getByText("计算完成",{exact:true}).first().waitFor({timeout:120000});
  const run=(await get("/api/workbench/runs")).runs[0], archive=await get(`/api/workbench/runs/${run.run_id}`),trace=await get(`/api/workbench/runs/${run.run_id}/views/baseline/trajectory`);
  assert.equal(run.status,"succeeded");assert.equal(trace.source,"stddn");assert.equal(trace.frames[0].agents.length,4);assert.deepEqual(archive.scene.floorplan_hashes,saved.floorplan_hashes);assert.equal(archive.scene.floorplan_sources.length,2);
  await button("建筑").click();await openImport(1);await button("调整本层已有底图").click();
  for(const width of [1024,390]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:`output/import-review/import-${width}.png`,fullPage:true});}
  await button("关闭建筑导入").click();await page.setViewportSize({width:1600,height:1100});
  await button("三维").click();
  const preClear = await scene();
  await openImport(0);
  await page.getByLabel("选择平面图", { exact: true }).setInputFiles(fixtureFirst);
  await page.getByLabel("图片标定画布", { exact: true }).waitFor();
  await clickImage([160, 1000]); await clickImage([560, 1000]);
  await page.getByLabel("这段实际长度（m）", { exact: true }).fill("10");
  await button("预览导入影响").click();
  assert.ok(await page.getByRole("radio", { name: /保留构件，只替换底图/ }).isChecked());
  await page.getByRole("radio", { name: /清空本层后重新描绘/ }).check();
  await button("应用到 L1 草稿").click();
  await page.getByRole("dialog", { name: "导入建筑", exact: true }).waitFor({ state: "hidden" });
  await button("三维").click();
  assert.deepEqual((await scene()).floors[0].exits, []);
  assert.deepEqual((await scene()).floors[1], preClear.floors[1]);
  await button("撤销修改").click();
  await button("三维").click();
  assert.deepEqual((await scene()).floors, preClear.floors);
  await page.goto(new URL("/editor/index.html", legacyBase).href);await wait(()=>page.evaluate(()=>!!globalThis.Floorplan),"legacy shared calibration module");
  assert.deepEqual(errors,[]);
  await fs.writeFile("output/import-review/browser-evidence.json",JSON.stringify({run_id:run.run_id,saved_revision:saved.meta.revision,images:saved.floorplan_sources.map(s=>({file:s.image.file_name,sha256:s.image.image_sha256})),gallery_images:sampleUrls.length,layout_test_image_dimensions:[[1920,1280],[1600,1120]],people:4,horizon:trace.frames.at(-1).time_s,errors},null,2));
  console.log("PASS: seven real example categories, eight accepted PNG/JPG files, import guide navigation, real image import, click calibration, 2D/3D, two floors, cancellation, re-calibration, undo, draw wall, save/reload/source bytes, four-person STDDN, mobile, legacy editor",run.run_id);
}catch(error){await page.screenshot({path:"output/import-review/failure.png",fullPage:true}).catch(()=>{});console.error(await page.locator("body").innerText().catch(()=>""));throw error;}finally{await browser.close();}
