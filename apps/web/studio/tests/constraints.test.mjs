import test from "node:test";
import assert from "node:assert/strict";
import { fitKnownLimits, knownLimits } from "../src/constraints.mjs";

function scene(allowedRegion) {
  return {
    version: "crowdturb-building-1",
    floors: [0, 1].map(() => ({
      geometry: {
        size: [20, 14],
        layout_policy: { min_passage_width: 0.9, exit_clearance: 0.5 },
        facilities: [{ id: "F1", name: "服务台", kind: "info", center: [19, 7], length: 2, width: 1, rotation_deg: 0, movable: true, ...(allowedRegion ? { allowed_region: allowedRegion } : {}) }],
        obstacles: [], walls: [], passages: [],
      }, exits: [], crowd: { zones: [] }, variable_parameters: [],
    })),
    stair: { x_m: 10, lower_y_m: 4, upper_y_m: 10, width_m: 2 },
  };
}

test("rectangular allowed region provides a footprint-aware repair proposal", () => {
  const proposal = fitKnownLimits(scene([[4, 3], [12, 3], [12, 11], [4, 11]]), "facility:0:F1");
  assert.ok(proposal);
  assert.deepEqual(proposal.scene.floors[0].geometry.facilities[0].center, [11, 7]);
});

test("irregular allowed region is shown without unsafe bounding-box clamp", () => {
  const polygon = [[4, 3], [12, 3], [12, 11], [4, 11], [4, 8], [9, 8], [9, 6], [4, 6]];
  const input = scene(polygon);
  const guide = knownLimits(input, "facility:0:F1");
  assert.deepEqual(guide.fields, {});
  assert.ok(guide.notes.some((note) => note.includes("不提供自动夹回建议")));
  assert.equal(fitKnownLimits(input, "facility:0:F1"), null);
});
