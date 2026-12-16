import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as THREE from "three";
import { slabGeometry } from "../src/slab-geometry.mjs";

const scene = JSON.parse(readFileSync(new URL("../../scene-config/scenes/acceptance/05_stair.building.json", import.meta.url)));
const floor = scene.floors[1].geometry;
const opening = { x: 3, y: 4, w: 4, h: 4.5 };
const g = { ...floor, openings: [opening] };

function hit(geometry, x, y, direction = [0, -1, 0]) {
  const mesh = new THREE.Mesh(geometry, Array(6).fill(new THREE.MeshBasicMaterial()));
  mesh.position.set(5, -0.16, -5);
  mesh.updateMatrixWorld();
  const ray = new THREE.Raycaster(new THREE.Vector3(x, direction[1] ? 3 : -0.16, -y), new THREE.Vector3(...direction));
  return ray.intersectObject(mesh)[0]?.face;
}

function topArea(geometry) {
  const pos = geometry.getAttribute("position");
  const p = i => new THREE.Vector3().fromBufferAttribute(pos, i);
  const { start, count } = geometry.groups.find(group => group.materialIndex === 2);
  let area = 0;
  for (let i = start; i < start + count; i += 3) {
    const triangle = new THREE.Triangle(p(i), p(i + 1), p(i + 2));
    assert.equal(triangle.getNormal(new THREE.Vector3()).y, 1);
    area += triangle.getArea();
  }
  return area;
}

function topPerimeter(geometry) {
  const edges = new THREE.EdgesGeometry(geometry).getAttribute("position");
  let perimeter = 0;
  for (let i = 0; i < edges.count; i += 2) {
    if (edges.getY(i) > 0 && edges.getY(i + 1) > 0)
      perimeter += Math.hypot(edges.getX(i) - edges.getX(i + 1), edges.getZ(i) - edges.getZ(i + 1));
  }
  return perimeter;
}

test("无洞口的楼板保留原有盒体、厚度和顶面材质", () => {
  for (const openings of [undefined, []]) {
    const geometry = slabGeometry({ ...floor, openings }, scene.stair);
    assert.ok(geometry instanceof THREE.BoxGeometry);
    assert.equal(geometry.parameters.height, 0.24);
    assert.equal(hit(geometry, 4.25, 7.75).materialIndex, 2);
  }
});

test("相交和贴边洞口按真实并集切透，洞壁可拾取，楼板表面没有拼接线", () => {
  const openings = [
    { x: 2, y: 2, w: 4, h: 3 }, { x: 4, y: 4, w: 3, h: 3 },
    { x: 0, y: 8, w: 1, h: 2 }, { x: 8, y: 0, w: 2, h: 1 },
  ];
  const geometry = slabGeometry({ ...floor, openings });
  assert.equal(topArea(geometry), 77);
  for (const [x, y] of [[5, 4.5], [6.5, 6], [0.5, 9], [9, 0.5]]) assert.equal(hit(geometry, x, y), undefined);
  assert.equal(hit(geometry, 1.5, 8.5).materialIndex, 2);
  const rim = hit(geometry, 3, 3, [-1, 0, 0]);
  assert.equal(rim.materialIndex, 0);
  assert.equal(rim.normal.x, 1);
  assert.equal(topPerimeter(geometry), 60);
});

test("仅二楼命中洞内格心的四个上平台格恢复，邻格及一楼洞口保持贯通", () => {
  const upper = slabGeometry(g, scene.stair), lower = slabGeometry(g);
  assert.equal(topArea(lower), 82);
  assert.equal(topArea(upper), 83);
  for (const x of [4.25, 4.75, 5.25, 5.75]) {
    assert.equal(hit(upper, x, 7.75).materialIndex, 2);
    assert.equal(hit(lower, x, 7.75), undefined);
  }
  for (const [x, y] of [[3.75, 7.75], [6.25, 7.75], [4.25, 7.25], [4.25, 8.25]]) assert.equal(hit(upper, x, y), undefined);
  const partial = slabGeometry({ ...floor, openings: [{ x: 4.25, y: 7, w: 1, h: 1 }] }, scene.stair);
  assert.equal(topArea(partial), 99.25);
  assert.equal(hit(partial, 4.4, 7.75), undefined);
  assert.equal(hit(partial, 4.6, 7.75).materialIndex, 2);

  // The 0.6 m landing cells must not introduce false edges due to rounding.
  const decimal = slabGeometry(
    { size: [12, 12], resolution: 0.6, openings: [{ x: 1.2, y: 4.2, w: 6, h: 4.2 }] },
    { x_m: 4.2, upper_y_m: 7.3, width_m: 2.4 },
  );
  assert.ok(Math.abs(topPerimeter(decimal) - (48 + 20.4 + 6)) < 1e-5);
});

test("正式回放按组合栅格的楼层偏移决定能否补回平台", () => {
  const offset = 49;
  const derived = { building: { floors: [{ row: 0 }, { row: offset }] }, walkable: [] };
  derived.walkable[offset + 15] = Array(20).fill(true);
  derived.walkable[offset + 15][9] = false;
  const geometry = slabGeometry(g, scene.stair, derived);
  assert.equal(topArea(geometry), 82.75);
  assert.equal(hit(geometry, 4.75, 7.75), undefined);
  assert.equal(hit(geometry, 5.25, 7.75).materialIndex, 2);
});

test("草稿中被墙、固定障碍、旋转设施或通道隔挡占用的格不补回", () => {
  for (const blockers of [
    { walls: [{ a: [4, 7], b: [4, 8] }] },
    { obstacles: [{ x: 4, y: 7.5, w: 0.5, h: 0.5 }] },
    { facilities: [{ center: [4.25, 7.5], length: 1, width: 0.4, rotation_deg: 90 }] },
    { passages: [{ center: [5, 7.75], direction: "y", length: 1, width: 1, envelope_width: 2 }] },
  ]) {
    const geometry = slabGeometry({ ...g, ...blockers }, scene.stair);
    assert.equal(hit(geometry, 4.25, 7.75), undefined);
    assert.equal(hit(geometry, 4.75, 7.75).materialIndex, 2);
  }
});
