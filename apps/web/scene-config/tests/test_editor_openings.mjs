import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const sceneFile = async name => JSON.parse(await readFile(new URL(`../scenes/${name}`, import.meta.url), "utf8"));
const floor = (await sceneFile("acceptance/05_stair.building.json")).floors[0];
const opening = {id: "OP1", name: "楼梯洞口", x: 6, y: 4, w: 1, h: 1};
const withOpenings = (openings, version = floor.version) => ({
  ...floor, version, geometry: {...floor.geometry, openings},
});
const pageErrors = [];
let browser, page;

before(async () => {
  browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});
  page = await browser.newPage({viewport: {width: 1600, height: 1000}});
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(new URL("../editor/editor.html", import.meta.url).href);
});
after(async () => {
  await browser?.close();
  assert.deepEqual(pageErrors, []);
});

async function load(name, scene, failure) {
  await page.locator("#fileIn").setInputFiles({
    name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(scene)),
  });
  const notice = page.locator(failure ? "#actionNotice.error" : "#actionNotice.success");
  await notice.filter({hasText: failure || name}).waitFor();
  if (failure) assert.match(await notice.innerText(), /^加载失败/);
}

async function check() {
  await page.locator("#btnCheck").click();
  return page.locator("#problemBox .error").allTextContents();
}

test("a slab opening is visible and removes only its four interior cells", async () => {
  const pixel = () => page.evaluate(() => {
    const [x, y] = W2C(6.2, 4.65);
    return [...document.querySelector("#cv").getContext("2d").getImageData(x, y, 1, 1).data];
  });
  await load("plain.json", floor);
  const before = await pixel();
  await load("opened.json", withOpenings([opening]));
  assert.deepEqual(await check(), []);
  assert.notDeepEqual(await pixel(), before);
  assert.equal(await page.getByText("楼板洞口", {exact: true}).isVisible(), true);
  assert.deepEqual(await page.evaluate(() => {
    const grid = rasterize();
    return Array.from(grid.opening).flatMap((v, i) => v ? [[i % grid.Nx, Math.floor(i / grid.Nx), grid.walk[i]]] : []);
  }), [[12, 8, 0], [13, 8, 0], [12, 9, 0], [13, 9, 0]]);
});

test("malformed openings do not replace a modified draft or reset its revision", async () => {
  await load("draft.json", withOpenings([opening]));
  await page.locator("#geoL").fill("11");
  await page.locator("#geoL").blur();
  for (const [value, failure, version] of [
    [{}, /必须是数组/], [null, /必须是数组/], [[null], /必须是对象/],
    [[{...opening, id: ""}], /非空字符串/], [[opening, opening], /id 重复/],
    [[{...opening, name: 1}], /name 必须是字符串/], [[{...opening, w: undefined}], /缺少字段 w/],
    [[{...opening, x: "6"}], /有限数/], [[{...opening, h: false}], /有限数/],
    [[{...opening, w: 0}], /宽高必须为正/], [[{...opening, unknown: true}], /不支持的字段/],
    [[opening], /需要场景版本 0.3/, "0.2"],
  ]) {
    await load("invalid.json", withOpenings(value, version), failure);
    assert.deepEqual(await check(), []);
    assert.equal(await page.locator("#geoL").inputValue(), "11");
  }
  const downloaded = page.waitForEvent("download");
  await page.locator("#btnSave").click();
  const saved = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  assert.deepEqual(saved.geometry.openings, [opening]);
  assert.equal(saved.geometry.size[0], 11);
  assert.equal(saved.meta.revision, floor.meta.revision + 1);
  assert.equal(saved.meta.parent_revision, floor.meta.revision);
});

test("exit overlap checks cover continuous segments and grid centers separately", async () => {
  for (const [side, x, y, w, h, blocked] of [
    ["S", 4, 0, 0.5, 0.5, true],   // first exit cell only
    ["S", 4.1, 0.1, 0.3, 0.3, true], // cell center only
    ["S", 4, 0, 0.1, 0.1, true],   // segment only
    ["N", 4, 9.9, 0.1, 0.1, true],
    ["E", 9.9, 4, 0.1, 0.1, true],
    ["W", 0, 4, 0.1, 0.1, true],
    ["S", 5, 0, 0.5, 0.5, false],   // endpoint only
    ["S", 4, 0.25, 0.5, 0.5, false], // center on hole boundary
    ["S", 4, 0.05, 0.5, 0.1, false],
  ]) {
    const scene = withOpenings([{...opening, x, y, w, h}]);
    scene.exits = [{...floor.exits[0], side}];
    await load("exit.json", scene);
    const errors = await check();
    assert.equal(errors.length, Number(blocked), JSON.stringify({side, x, y, errors}));
    if (blocked) assert.match(errors[0], /开洞 OP1.*出口 E1/);
  }
});

test("out-of-bounds geometry is reported and older scenes without openings still load", async () => {
  await load("outside.json", withOpenings([{...opening, x: 9.5}]));
  assert.match((await check()).join(" "), /超出场地边界/);
  await load("legacy.json", withOpenings(undefined, "0.2"));
  assert.equal(await page.locator("#problemBox .error").count(), 0);
  assert.deepEqual(await check(), []);
});

test("the sub-grid warning disappears when P1 uses the full envelope", async () => {
  const corridor = await sceneFile("passage_optimization_example.json");
  corridor.geometry.resolution = 0.6;
  corridor.variable_parameters = [];
  const passage = corridor.geometry.passages[0];
  Object.assign(passage, {width: 1.2, envelope_width: 2, width_limits: [0.5, 2]});
  await load("thin.json", corridor);
  assert.deepEqual(await check(), []);
  assert.match(await page.locator("#problemBox").innerText(), /P1 隔挡厚度/);
  passage.width = 2;
  await load("full.json", corridor);
  assert.deepEqual(await check(), []);
  assert.doesNotMatch(await page.locator("#problemBox").innerText(), /隔挡厚度/);
});
