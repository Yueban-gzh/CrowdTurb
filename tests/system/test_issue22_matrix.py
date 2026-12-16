"""Contract and diagnostic tests. No private Building 910 data or solver required."""
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.issue22_matrix import CASES, variant
from tools.issue22_report import (
    MEASURES, SPACING_TOLERANCE_M, bank_geometry, checked_view, compact, differences, historical_mask,
    markdown, mask_change, path_errors, reference_banks, review_flags, same_conditions, sample_checks, summarize,
)


class MatrixTests(unittest.TestCase):
    def test_layout_factorial_and_independent_start_group(self):
        scene = {"floors": [{"exits": [{"id": "E1", "width": 2}], "p1": 1.2,
                             "crowd": {"zones": [{"id": "Z1", "count": 300, "polygon": [[1, 2]]}]}}]}
        scenes = {"baseline": scene, "V0001": deepcopy(scene)}
        scenes["V0001"]["floors"][0]["p1"] = 2
        frozen = deepcopy(scenes)
        for distribution, start in (("original", 1), ("shifted", 2.2)):
            for case, widths in zip(CASES, ((2, 1.2), (2, 2), (3, 1.2), (3, 2)), strict=True):
                floor = variant(scenes, distribution, case)["floors"][0]
                self.assertEqual((floor["exits"][0]["width"], floor["p1"]), widths)
                self.assertEqual(floor["crowd"]["zones"][0]["polygon"], [[start, 2]])
        self.assertEqual(scenes, frozen)
        scene["floors"][0]["exits"][0]["width"] = 3
        with self.assertRaises(ValueError):
            variant(scenes, "original", "base")

    def test_centres_strictly_inside_counted_once_per_frame_and_person(self):
        agents = [{"agent_id": "first", "position_m": [1, 1]}, {"agent_id": "edge", "position_m": [1.1, 1]}]
        trace = {"grid": {"dx": 0.6, "dy": 0.6}, "frames": [
            {"time_s": 0, "agents": agents}, {"time_s": 1, "agents": agents[:1]}]}
        observed = sample_checks(trace, [{"x": 0, "y": 0, "w": 1.1, "h": 2}])
        self.assertEqual(observed["bank_people"], 1)
        self.assertEqual(observed["bank_hits"], 2)
        self.assertEqual(observed["spacing_hits"], 1)
        self.assertAlmostEqual(observed["min_distance_m"], 0.1)
        self.assertEqual(observed["hits"][1]["agent_id"], "first")
        self.assertEqual(sample_checks(trace, [])["bank_people"], 0)

    def test_mask_coordinates_are_not_row_column_transposed(self):
        expected = {"added_ix_iy": [[2, 0]], "removed_ix_iy": [[0, 1]]}
        a, b = [[1, 1, 0], [1, 1, 1]], [[1, 1, 1], [0, 1, 1]]
        self.assertTrue(mask_change(a, b, expected)["matches_history"])
        self.assertFalse(mask_change(b, a, expected)["matches_history"])
        self.assertEqual(historical_mask(a, expected), b)
        self.assertNotEqual(a, b)

    def test_changed_mask_is_reported_without_requiring_the_previous_grid(self):
        baseline = [[False, True]]
        expected = {"added_ix_iy": [[0, 0]], "removed_ix_iy": []}
        new = [[False, False]]
        delta = mask_change(baseline, new, expected)
        self.assertEqual(delta, {"added": [], "removed": [[1, 0]], "matches_history": False})
        self.assertTrue(review_flags({"mask_matches_history": new == historical_mask(baseline, expected)}))
        # If the reference alone changed, the candidate may still have its original absolute mask.
        self.assertTrue(review_flags({"mask_matches_history": True, "mask_change": delta}))

    def test_missing_or_moved_generated_banks_do_not_erase_physical_hits(self):
        banks = [{"x": x, "y": 10.5, "w": 0.4, "h": 6} for x in [5.5, 7.1]]
        manifest = {"runs": {"baseline-V6": {"solid_banks_m": banks},
                             "p1-candidate-V11": {"solid_banks_m": []}}}
        trace = {"grid": {"dx": 0.6, "dy": 0.6},
                 "frames": [{"time_s": 0, "agents": [{"agent_id": "a", "position_m": [5.6, 11]}]}]}
        for case in ("base", "e1"):
            reference = reference_banks(manifest, case)
            self.assertTrue(bank_geometry(trace, reference, banks[::-1])["banks_match_history"])
            for generated in ([], [{**bank, "x": bank["x"] + 1} for bank in banks]):
                row = {**sample_checks(trace, reference), **bank_geometry(trace, reference, generated)}
                self.assertEqual(row["bank_hits"], 1)
                self.assertFalse(row["banks_match_history"])
                self.assertEqual(row["generated_banks_m"], generated)
                self.assertIn("当前 P1 隔挡与专项包实体不一致", review_flags(row))
                if generated:
                    self.assertEqual(row["generated_bank_observations"]["bank_hits"], 0)
                else:
                    self.assertIsNone(row["generated_bank_observations"])
        for case in ("p1", "both"):
            self.assertTrue(bank_geometry(trace, reference_banks(manifest, case), [])["banks_match_history"])
        banks[0]["w"] = 0.3
        with self.assertRaisesRegex(ValueError, "尺寸"):
            reference_banks(manifest, "base")

    def test_cross_version_can_differ_but_starts_and_model_must_match(self):
        before = {**dict.fromkeys(MEASURES, 0), "initial_state_hash": "fixed",
                  "model_sha256": "same", "observed_until_s": 100, "threshold": 1.5, "min_duration_s": 20,
                  "behavior_hash": "b", "simulation_settings": {"collision_version": "old"},
                  "input_hash": "a", "frames": 251, "bank_people": 63, "bank_hits": 125}
        after = {**before, "input_hash": "new", "bank_people": 0, "bank_hits": 0,
                 "simulation_settings": {"collision_version": "new"}}
        diff = differences(before, after)
        self.assertEqual(diff["changed"], ["simulation_settings", "input_hash"])
        self.assertEqual(diff["delta"]["bank_people"], -63)
        self.assertEqual(diff["delta"]["bank_hits"], -125)
        self.assertEqual(review_flags(after), [])
        for key in ("model_sha256", "initial_state_hash", "observed_until_s", "threshold", "min_duration_s"):
            with self.assertRaises(ValueError):
                differences(before, {**after, key: None})

    def test_legacy_summary_cannot_claim_spacing_improvement(self):
        row = {**dict.fromkeys(MEASURES, 0), "initial": 300, "frames": 251, "initial_state_hash": "i",
               "model_sha256": "m", "observed_until_s": 100, "threshold": 1.5, "min_duration_s": 20,
               "behavior_hash": "b", "simulation_settings": {}, "input_hash": "a", "last_exit_s": 90,
               "completion_s": 90, "model_spacing_m": 0.32, "min_distance_m": 0.33, "bank_stalled_overlap": 0,
               "walkable": 20, "banks_match_history": True, "mask_matches_history": True,
               "execution": {"result_sha256": "r", "worker_elapsed_s": 3}}
        report = {"runs": {"original-base": row}, "review": {}, "spacing_tolerance_m": SPACING_TOLERANCE_M,
                  "worker_sha256": "w", "package_sha256": "p"}
        summary = compact(report)
        before = summary["runs"]["original-base"]
        self.assertEqual(before.pop("model_spacing_m"), 0.32)
        self.assertTrue(before["banks_match_history"] and before["mask_matches_history"])
        before.update(spacing_hits=7, bank_hits=3)
        row["vs_before"] = differences(before, row, before_tolerance=summary["spacing_tolerance_m"])
        self.assertIsNone(row["vs_before"]["delta"]["spacing_hits"])
        self.assertEqual(row["vs_before"]["delta"]["bank_hits"], -3)
        self.assertIn("不可核对（缺少 model_spacing_m）", markdown(report))

    def test_spacing_rule_and_tolerance_must_match_to_compare_hits(self):
        before = {**dict.fromkeys(MEASURES, 0), "model_spacing_m": 0.32, "spacing_hits": 3,
                  "initial_state_hash": "i", "model_sha256": "m", "observed_until_s": 100, "threshold": 1.5,
                  "min_duration_s": 20, "behavior_hash": "b", "simulation_settings": {}, "input_hash": "a",
                  "frames": 251}
        after = {**before, "spacing_hits": 1}
        diff = differences(before, after, before_tolerance=SPACING_TOLERANCE_M)
        self.assertEqual(diff["delta"]["spacing_hits"], -2)
        for spacing, tolerance, key in ((0.33, SPACING_TOLERANCE_M, "model_spacing_m"),
                                        (0.32, 0.01, "spacing_tolerance_m")):
            diff = differences(before, {**after, "model_spacing_m": spacing}, before_tolerance=tolerance)
            self.assertIn(key, diff["changed"])
            self.assertIsNone(diff["delta"]["spacing_hits"])
        self.assertIsNone(differences(before, after, before_tolerance=None)["delta"]["spacing_hits"])

    def test_layout_comparison_requires_matching_starts_and_behavior(self):
        data = {"source": "mock", "scene_id": "s", "model_sha256": None, "behavior_hash": "b",
                "simulation_settings": {"seed": 0}, "grid": {}, "initial_state_hash": "i",
                "frames": [{"time_s": 0, "agents": []}]}
        same_conditions(data, deepcopy(data))
        with self.assertRaisesRegex(ValueError, "组内"):
            same_conditions(data, {**data, "behavior_hash": "changed"})
        with self.assertRaisesRegex(ValueError, "起点"):
            same_conditions(data, {**data, "frames": [{"time_s": 0, "agents": [{}]}]})

    def test_stairs_cannot_skip_landing_and_gates_require_samples(self):
        def trace(ys):
            return {"grid": {"dy": 1}, "frames": [{"agents": [{"agent_id": "a", "position_m": [4, y]}]}
                                                  for y in ys]}
        building = {"floors": [{"row": 0, "rows": 2}, {"row": 6, "rows": 2}], "stair": {"row": 3, "rows": 2}}
        self.assertEqual(path_errors("stairs", trace([6, 5, 1]), building), ["a"])
        self.assertEqual(path_errors("stairs", trace([6, 4, 1]), building), [])
        self.assertEqual(path_errors("corner", trace([6, 4, 2]), {}), ["a"])
        self.assertEqual(path_errors("door", trace([6, 4, 2]), {}), [])
        self.assertEqual(path_errors("door", trace([6, 2]), {}), ["a"])

    def test_interrupted_or_corrupt_result_is_not_zero_people(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            sidecar = root / "original-base.json"
            sidecar.write_text(json.dumps({"error": "timeout"}))
            with self.assertRaisesRegex(ValueError, "timeout"):
                checked_view(root, "original-base", {}, "a", "b")
            sidecar.write_text(json.dumps({"run_id": "original-base", "package_sha256": "a", "result_sha256": "bad"}))
            (root / "original-base.json.gz").write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError, "摘要"):
                checked_view(root, "original-base", {}, "a", "b")

    def test_mock_trajectory_cannot_become_evidence(self):
        path = Path(__file__).resolve().parents[2] / "examples/trajectory.mock.json"
        with self.assertRaisesRegex(ValueError, "来源"):
            summarize(json.loads(path.read_bytes()), [], 1.5)
