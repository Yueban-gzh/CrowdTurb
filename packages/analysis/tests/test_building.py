import copy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages/analysis"))
from crowdturb_analysis.building import (
    BUILDING_COSTS, building_candidates, compare_building, optimization_settings, over_budget,
)


class BuildingSearchTests(unittest.TestCase):
    def setUp(self):
        floor = json.loads((ROOT / "apps/web/scene-config/scenes/passage_optimization_example.json").read_text(encoding="utf-8"))
        self.scene = {"floors": [copy.deepcopy(floor), copy.deepcopy(floor)], "stair": {"width_m": 2}}

    def test_floor_parameter_applies_to_only_the_bound_floor(self):
        options = optimization_settings(self.scene, {"parameter": {"type": "passage_width", "floor_index": 1, "target_id": "P1"}})
        rows = building_candidates(self.scene, options)
        runnable = [r for r in rows if r["status"] == "pending"]
        self.assertTrue(runnable)
        for row in runnable:
            self.assertEqual(row["scene"]["floors"][0], self.scene["floors"][0])
            self.assertNotEqual(row["scene"]["floors"][1]["geometry"]["passages"][0]["width"], 4)
            self.assertEqual(row["changes"][0]["floor_index"], 1)

    def test_stair_costs_respect_explicit_budget(self):
        options = optimization_settings(self.scene)
        options["limits"]["stair_expansion_m"] = 0
        widened = building_candidates(self.scene, options)[0]
        self.assertEqual(widened["costs"]["stair_expansion_m"], 1)
        self.assertEqual(over_budget(widened, options), ["stair_expansion_m"])

    def test_combination_generates_joint_edits_and_preserves_baseline(self):
        combination = [{"type": "stair_width"}, {"type": "passage_width", "floor_index": 1, "target_id": "P1"}]
        before = copy.deepcopy(self.scene)
        options = optimization_settings(self.scene, {"combination": combination, "max_runs": 2})
        rows = building_candidates(self.scene, options)
        self.assertEqual(self.scene, before)
        self.assertGreater(len(rows), 2)
        layouts = [row for row in rows if row["status"] == "pending"]
        self.assertTrue(layouts)
        for row in layouts:
            self.assertNotEqual(row["scene"]["stair"]["width_m"], 2)
            self.assertNotEqual(row["scene"]["floors"][1]["geometry"]["passages"][0]["width"], 4)
            self.assertEqual(row["scene"]["floors"][0], before["floors"][0])
        with self.assertRaisesRegex(ValueError, "重复"):
            optimization_settings(self.scene, {"combination": combination[:1] * 2})

    def test_upper_floor_without_external_exits_can_sample_passage_width(self):
        upper = self.scene["floors"][1]
        upper["exits"] = []
        upper["variable_parameters"] = [p for p in upper["variable_parameters"] if p["type"] != "exit_width"]
        options = optimization_settings(self.scene, {
            "parameter": {"type": "passage_width", "floor_index": 1, "target_id": "P1"},
        })
        rows = building_candidates(self.scene, options)
        self.assertEqual([r["changes"][0]["width"] for r in rows], [2, 4, 6])
        self.assertEqual([r["status"] for r in rows], ["pending", "duplicate", "pending"])
        self.assertEqual(rows[-1]["costs"]["passage_added_area_m2"], 8)
        self.assertTrue(all(not r["scene"]["floors"][1]["exits"] for r in rows))

    def test_unknown_parameters_and_invalid_budgets_are_rejected(self):
        for options in ({"max_runs": True}, {"max_runs": 7}, {"limits": {}},
                        {"parameter": {"type": "exit_width", "floor_index": 1, "target_id": "unknown"}}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                optimization_settings(self.scene, options)

    def test_comparison_rejects_wrong_geometry_and_keeps_pending_separate(self):
        trajectory = json.loads((ROOT / "examples/trajectory.mock.json").read_text(encoding="utf-8"))
        trajectory["behavior_hash"] = "1" * 64
        geometry = {k: copy.deepcopy(trajectory[k]) for k in ("scene_id", "scene_revision", "grid", "walkable")}
        geometry.update(provenance={"input_hash": trajectory["input_hash"]}, exits=[{"exit_id": e} for e in trajectory["exit_ids"]])
        baseline = {"scene": geometry, "trajectory": trajectory}
        candidate = copy.deepcopy(baseline)
        candidate["trajectory"]["result_id"] = "A"
        options = optimization_settings(self.scene)
        plans = [{"candidate_id": key, "status": "pending", "reasons": [], "changes": [],
                  "costs": dict.fromkeys(BUILDING_COSTS, 0)} for key in ("A", "B")]
        report = compare_building({"baseline": baseline, "A": candidate}, plans, options, 1.5, "unit test")
        self.assertEqual([r["status"] for r in report["candidates"]], ["unchanged", "pending"])
        self.assertEqual(report["recommendation"]["preferred"], [])
        candidate["scene"]["walkable"][0][0] = not candidate["scene"]["walkable"][0][0]
        report = compare_building({"baseline": baseline, "A": candidate}, plans, options, 1.5, "unit test")
        self.assertEqual(report["candidates"][0]["status"], "incomparable")
