"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const editorHtml = fs.readFileSync(path.join(__dirname, "../editor/editor.html"), "utf8");
const coreMatch = editorHtml.match(/\/\/ BEGIN FLOORPLAN_CORE\r?\n([\s\S]*?)\r?\n\/\/ END FLOORPLAN_CORE/);
if (!coreMatch) throw new Error("editor.html 缺少 FLOORPLAN_CORE");
const coreSandbox = {module: {exports: {}}, exports: {}};
vm.runInNewContext(coreMatch[1], coreSandbox);
const Floorplan = coreSandbox.module.exports;
const ROOT = path.resolve(__dirname, "..");

function sameJSON(actual, expected) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

function calibration(overrides) {
  return Object.assign({
    point_a_px: [160, 860],
    point_b_px: [560, 860],
    real_distance_m: 10,
    pixels_per_meter: 40,
    origin_px: [160, 860],
    rotation_deg: 0,
    width_px: 1600,
    height_px: 1000,
  }, overrides || {});
}

test("two-point scale and image/world transforms stay invertible", () => {
  const ppm = Floorplan.pixelsPerMeter([10, 20], [410, 20], 10);
  assert.equal(ppm, 40);
  const cal = calibration({pixels_per_meter: ppm});
  const world = Floorplan.imageToWorld([360, 780], cal);
  sameJSON(world, [5, 2]);
  sameJSON(Floorplan.worldToImage(world, cal), [360, 780]);
});

test("rotation follows scene +x clockwise from image +u", () => {
  const cal = calibration({origin_px: [0, 0], pixels_per_meter: 1, rotation_deg: 90});
  const first = Floorplan.imageToWorld([10, 0], cal);
  const second = Floorplan.imageToWorld([0, 10], cal);
  assert.ok(Math.abs(first[0]) < 1e-9 && Math.abs(first[1] - 10) < 1e-9);
  assert.ok(Math.abs(second[0] - 10) < 1e-9 && Math.abs(second[1]) < 1e-9);
  const roundTrip = Floorplan.worldToImage([10, 0], cal);
  assert.ok(Math.abs(roundTrip[0]) < 1e-9 && Math.abs(roundTrip[1] - 10) < 1e-9);
});

test("crop normalization keeps rotated image inside non-negative scene bounds", () => {
  const cal = calibration({origin_px: [50, 50], pixels_per_meter: 10, rotation_deg: 90,
    width_px: 100, height_px: 100});
  const normalized = Floorplan.normalizeCalibration(cal, [0, 0, 100, 100]);
  sameJSON(normalized.size, [10, 10]);
  sameJSON(normalized.calibration.origin_px, [0, 0]);
  for (const corner of normalized.crop_world) {
    assert.ok(corner[0] >= -1e-9 && corner[0] <= 10 + 1e-9);
    assert.ok(corner[1] >= -1e-9 && corner[1] <= 10 + 1e-9);
  }
});

test("minimum-area rectangle recovers a rotated facility", () => {
  const angle = Math.PI / 6;
  const c = Math.cos(angle), s = Math.sin(angle);
  const points = [[-2, -1], [2, -1], [2, 1], [-2, 1]].map(([x, y]) => [c * x - s * y, s * x + c * y]);
  const rect = Floorplan.minimumAreaRect(points);
  assert.ok(Math.abs(Math.max(rect.length, rect.width) - 4) < 1e-6);
  assert.ok(Math.abs(Math.min(rect.length, rect.width) - 2) < 1e-6);
  assert.ok(Math.abs(rect.area - 8) < 1e-6);
});

test("image requirements reject unsupported metadata", () => {
  assert.equal(Floorplan.validateImageMetadata({file_name: "plan.png", media_type: "image/png",
    size_bytes: 1024, width_px: 1600, height_px: 1000}).ok, true);
  const result = Floorplan.validateImageMetadata({file_name: "photo.webp", media_type: "image/webp",
    size_bytes: 1024, width_px: 1600, height_px: 1000});
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("PNG")));
  assert.equal(Floorplan.validateImageMetadata({file_name: "huge.png", media_type: "image/png",
    size_bytes: Floorplan.MAX_IMAGE_BYTES + 1, width_px: 1600, height_px: 1000}).ok, false);
});

test("draft conversion maps boundary, walls, exit, obstacle and facility", () => {
  const draft = JSON.parse(fs.readFileSync(path.join(ROOT, "scenes/floorplan_draft_example.json"), "utf8"));
  const converted = Floorplan.convertDraft(draft, calibration());
  sameJSON(converted.size, [32, 18]);
  assert.equal(converted.walls.length, 5);
  assert.ok(converted.walls.every((wall) => wall.id && wall.name && wall.a.length === 2 && wall.b.length === 2));
  assert.equal(new Set(converted.walls.map((wall) => wall.id)).size, converted.walls.length);
  const wallMapIds = converted.object_map.filter((item) => item.scene_type === "wall").flatMap((item) => item.scene_ref.ids);
  assert.deepEqual(wallMapIds, converted.walls.map((wall) => wall.id));
  assert.equal(converted.exits.length, 1);
  assert.equal(converted.exits[0].side, "S");
  assert.ok(Math.abs(converted.exits[0].offset - 12.25) < 1e-6);
  assert.ok(Math.abs(converted.exits[0].width - 4) < 1e-6);
  assert.equal(converted.obstacles.length, 1);
  assert.ok(converted.obstacles[0].id);
  assert.equal(converted.object_map.find((item) => item.scene_type === "obstacle").scene_ref.id, converted.obstacles[0].id);
  assert.ok(Math.abs(converted.obstacles[0].x - 21.75) < 1e-6);
  assert.equal(converted.facilities.length, 1);
  assert.ok(Math.abs(converted.facilities[0].center[0] - 7) < 1e-6);
  assert.ok(Math.abs(converted.facilities[0].center[1] - 5) < 1e-6);
  assert.equal(converted.facilities[0].movable, true);
  assert.equal(converted.object_map.length, draft.objects.length);
  assert.ok(converted.warnings.some((message) => message.includes("D1")));
});

test("interior openings are not silently exported as exits", () => {
  const draft = {
    format: Floorplan.DRAFT_FORMAT,
    source: {image_name: "plan.png", image_width_px: 1600, image_height_px: 1000},
    objects: [{
      id: "D1", type: "opening", name: "内门", opening_type: "interior_door",
      points: [[400, 400], [500, 400]], source_region: [390, 390, 510, 410],
      confidence: 0.8, needs_review: false,
    }],
  };
  const converted = Floorplan.convertDraft(draft, calibration());
  assert.equal(converted.exits.length, 0);
  assert.ok(converted.warnings.some((message) => message.includes("内部门洞")));
  assert.ok(converted.object_map.some((item) => item.draft_id === "D1" && item.unconverted && item.needs_review));
});

test("too-small draft objects remain traceable as unconverted", () => {
  const draft = {
    format: Floorplan.DRAFT_FORMAT,
    source: {image_name: "plan.png", image_width_px: 1600, image_height_px: 1000},
    objects: [{
      id: "O1", type: "obstacle", name: "细小障碍", polygon: [[400, 400], [402, 400], [402, 402], [400, 402]],
      source_region: [400, 400, 402, 402], confidence: 0.7, needs_review: false,
    }],
  };
  const converted = Floorplan.convertDraft(draft, calibration());
  assert.equal(converted.obstacles.length, 0);
  assert.ok(converted.object_map.some((item) => item.draft_id === "O1" && item.unconverted && item.needs_review));
});

test("draft validation rejects duplicate ids and image mismatch", () => {
  const draft = {
    format: Floorplan.DRAFT_FORMAT,
    source: {image_name: "plan.png", image_width_px: 1600, image_height_px: 1000},
    objects: [
      {id: "W1", type: "wall", name: "墙", points: [[0, 0], [10, 0]], source_region: [0, 0, 10, 10], confidence: 1, needs_review: false},
      {id: "W1", type: "wall", name: "墙", points: [[0, 0], [10, 0]], source_region: [0, 0, 10, 10], confidence: 1, needs_review: false},
    ],
  };
  assert.throws(() => Floorplan.convertDraft(draft, calibration()), /id 重复/);
  draft.objects.pop();
  assert.throws(() => Floorplan.convertDraft(draft, calibration({width_px: 1200})), /宽度不一致/);
});
