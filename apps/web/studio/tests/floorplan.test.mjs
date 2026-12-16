import test from "node:test";
import assert from "node:assert/strict";
import { addSuggestedWalls, applyFloorplan, calibrationFor, floorplanCore as core, planMatrix, planMesh, planCorners, placePlanAtOrigin, removeFloorplan, validPlan, wallSuggestions } from "../src/floorplan.mjs";
import { blankBuilding } from "../src/layout-editor.mjs";
import { componentCount } from "../src/floor-components.mjs";
const image = { format: core.IMAGE_FORMAT, file_name: "plan.png", media_type: "image/png", size_bytes: 100, width_px: 1920, height_px: 1280, data_url: "data:image/png;base64,AAAA", crop_px: [0, 0, 1920, 1280] };
const options = { a: [0, 1280], b: [400, 1280], distance: 10, anchor: [0, 1280], world: [0, 0], rotation: 0, crop: image.crop_px };
const plan = () => ({ ...image, calibration: calibrationFor(image, options) });
const floor = () => ({ meta: {}, geometry: { size: [48, 32], resolution: 1, walls: [{ id: "W", a: [1, 1], b: [2, 2] }], facilities: [], obstacles: [], passages: [] }, exits: [{ id: "E" }], crowd: { zones: [{ count: 4 }] }, params: {}, variable_parameters: [] });
const building = () => ({ floors: [floor(), floor()], stair: { x_m: 24, lower_y_m: 12, upper_y_m: 20, width_m: 2 }, floorplan_hashes: [null, "b".repeat(64)], floorplan_sources: [{ old: true }] });
const hash = "a".repeat(64);
test("已知10米标定、任意旋转与跨层共同参考点一致，SVG使用同一变换", () => {
  for (const rotation of [0, 37.5, 90, -90]) {
    const cal = calibrationFor(image, { ...options, anchor: [640, 800], world: [12, 8], rotation });
    const p = core.imageToWorld([640, 800], cal); assert.ok(Math.abs(p[0]-12)<1e-8 && Math.abs(p[1]-8)<1e-8);
    const shifted = calibrationFor(image, { ...options, anchor: [740, 900], world: [12, 8], rotation });
    assert.deepEqual(core.imageToWorld([740, 900], shifted).map(Math.round), [12, 8]);
    const [a,b,c,d,e,f] = planMatrix(cal), q = core.imageToWorld([333, 555], cal);
    assert.ok(Math.abs(q[0]-(a*333+c*555+e))<1e-8); assert.ok(Math.abs(q[1]-(b*333+d*555+f))<1e-8);
  }
});
test("底图替换保留几何、人群、另一层及源输入，撤回可使用原场景", () => {
  const source = building(), before = structuredClone(source), next = applyFloorplan(source, { floor: 0, plan: plan(), hash });
  assert.deepEqual(source, before); assert.deepEqual(next.floors[0].geometry, before.floors[0].geometry); assert.deepEqual(next.floors[0].crowd, before.floors[0].crowd); assert.deepEqual(next.floors[1], before.floors[1]);
  assert.deepEqual(next.floorplan_hashes,[hash,"b".repeat(64)]); assert.equal(next.floorplan_sources, undefined);
  const removed = removeFloorplan(next,0); assert.equal(removed.floors[0].meta.floorplan,undefined); assert.equal(removed.floorplan_hashes[1],"b".repeat(64));
});
test("清空只影响目标层，缩放画布不缩放原几何和楼梯", () => {
  const source = building(), next = applyFloorplan(source, { floor: 0, plan: plan(), hash, clear: true, size: [60,40] });
  assert.equal(next.floors[0].geometry.walls.length,0); assert.deepEqual(next.floors[0].crowd.zones,[]); assert.deepEqual(next.floors[0].exits,[]);
  assert.deepEqual(next.floors[1].geometry.walls,source.floors[1].geometry.walls); assert.deepEqual(next.stair,source.stair); assert.deepEqual(next.floors[1].geometry.size,[60,40]);
  const blank = blankBuilding({ ...next, meta:{ name:"x" } }); assert.equal(blank.floorplan_hashes,undefined); assert.equal(blank.floors[0].meta.floorplan,undefined);
});
test("裁剪后3D网格限制在画布内，UV仍使用原图坐标，不拉伸", () => {
  const p = plan(), mesh = planMesh(p, [24,16]); assert.ok(mesh);
  const coords = [];
  for(let i=0;i<mesh.positions.length;i+=3) { const x=mesh.positions[i], y=-mesh.positions[i+2]; assert.ok(x>=0&&x<=24&&y>=0&&y<=16); coords.push([x,y]); }
  coords.forEach(([x,y],i) => { assert.ok(Math.abs(mesh.uv[2*i]-x/48)<1e-8); assert.ok(Math.abs(mesh.uv[2*i+1]-y/32)<1e-8); });
  const outside = { ...p, calibration: calibrationFor(image, { ...options, world:[100,100] }) }; assert.equal(planMesh(outside,[24,16]),null);
});
test("空值、无效比例、裁剪、危险图片URL与超网格均拒绝，原输入不变", () => {
  assert.throws(()=>calibrationFor(image,{...options,distance:0}), /正数/); assert.throws(()=>calibrationFor(image,{...options,a:[1,1],b:[1,1]}),/太近/);
  assert.throws(()=>calibrationFor(image,{...options,crop:[0,0,2000,1280]}),/裁剪/);
  assert.equal(validPlan({...plan(),data_url:"javascript:alert(1)"}),false); assert.equal(validPlan({...plan(),crop_px:[4,4,0,0]}),false);
  assert.throws(()=>applyFloorplan(building(),{floor:0,plan:plan(),hash,size:[80,80]}),/网格/);
});
test("低分辨率可作人工描绘参考，不把清晰度建议变成导入失败", () => {
  assert.equal(core.validateImageMetadata({...image,width_px:800,height_px:400}).ok,true);
});

test("默认自动定位按裁剪边缘放置，保留米数，新建草稿按图适配并清空原构件", () => {
  const crop = [200, 100, 1000, 700];
  const p = placePlanAtOrigin({ ...image, crop_px: crop, calibration: calibrationFor(image, { ...options, crop, anchor: [0, 1280] }) });
  const bounds = core.bounds(planCorners(p));
  assert.deepEqual([bounds.minX, bounds.minY, bounds.width, bounds.height], [0, 0, 20, 15]);
  const original = building();
  const fresh = applyFloorplan(original, { floor: 0, plan: p, hash, fit: true, fresh: true });
  assert.deepEqual(fresh.floors.map((f) => f.geometry.size), [[20, 15], [20, 15]]);
  assert.ok(fresh.floors.every((f) => !f.geometry.walls.length && !f.exits.length && !f.crowd.zones.length));
  assert.deepEqual(fresh.floorplan_hashes, [hash, null]);
  assert.equal(original.floors[1].geometry.walls.length, 1);
  const replacement = applyFloorplan(original, { floor: 0, plan: p, hash, fit: true, clear: true });
  assert.deepEqual(replacement.floors[0].geometry.size, [48, 15]);
  assert.deepEqual(replacement.floors[1], original.floors[1]);
});

test("墙线建议按标定转换，忽略既有墙和边界线，只加入用户勾选的项", () => {
  const source = applyFloorplan(building(), { floor: 0, plan: plan(), hash });
  const draft = { source: { image_width_px: 1920, image_height_px: 1280 }, objects: [
    { id: "boundary", type: "wall", points: [[0,1280], [400,1280]] },
    { id: "duplicate", type: "wall", points: [[40,1240], [80,1200]] },
    { id: "accepted", type: "wall", points: [[200,800], [520,800]], source_region: [200,795,520,805] },
    { id: "skipped", type: "wall", points: [[200,600], [520,600]], source_region: [200,595,520,605] },
  ] };
  const suggestions = wallSuggestions(draft, plan(), [48,32], source.floors[0].geometry.walls);
  assert.deepEqual(suggestions.map((p) => p.id), ["accepted", "skipped"]);
  const applied = addSuggestedWalls(source, 0, suggestions.slice(0, 1));
  assert.deepEqual(applied.floors[0].geometry.walls.at(-1).a, [5,12]);
  assert.equal(applied.floors[0].geometry.walls.length, 2);
  assert.equal(source.floors[0].geometry.walls.length, 1);
  assert.deepEqual(applied.floors[1], source.floors[1]);
});

test("洞口随清空范围移除，只换底图时保留，原场景可撤回", () => {
  const source = building();
  for (const f of source.floors) f.geometry.openings = [{ id: "OP1", name: "洞口", x: 2, y: 3, w: 1, h: 2 }];
  const before = structuredClone(source);
  const apply = opts => applyFloorplan(source, { floor: 1, plan: plan(), hash, ...opts });
  const counts = input => input.floors.map(f => f.geometry.openings?.length ?? 0);
  assert.equal(componentCount(source.floors[1].geometry), 2);
  assert.equal(componentCount(apply({ clear: true }).floors[1].geometry), 0);
  assert.deepEqual(counts(apply({})), [1, 1]);
  assert.deepEqual(counts(apply({ clear: true })), [1, 0]);
  assert.deepEqual(counts(apply({ fresh: true })), [0, 0]);
  assert.deepEqual(counts(blankBuilding(source)), [0, 0]);
  assert.deepEqual(source, before);
});
