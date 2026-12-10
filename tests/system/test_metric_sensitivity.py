"""Hand checks for offline research; these fixtures are not simulation evidence."""
import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.run_metric_sensitivity import summarize, timing, compare_case, collect


class MetricSensitivityTests(unittest.TestCase):
    def test_nonuniform_hold_and_spatial_contributions(self):
        volume = np.array([[[2., 0.]], [[0., 2.]], [[3., 0.]]])
        partitions = {"left": np.array([[True, False]]), "right": np.array([[False, True]])}
        result = summarize(volume, np.array([0., 1.5, 2.]), 1., partitions, 1.5)
        self.assertEqual(result["congestion_area_time"], 2.)
        self.assertEqual(result["region_contributions"], {"left": 1.5, "right": .5})
        self.assertEqual(result["hotspot_intervals"], 3)
        self.assertEqual(result["peak_density"], 3.)

    def test_final_snapshot_is_not_extrapolated(self):
        volume = np.array([[[0.]], [[2.]]])
        result = summarize(volume, np.array([0., 1.]), 1., {"all": np.array([[True]])}, 1.5)
        self.assertEqual(result["congestion_area_time"], 0.)
        self.assertEqual(result["hotspot_intervals"], 1)

    def test_unfinished_population_has_no_completion_time(self):
        trace = json.loads((ROOT / "examples/trajectory.mock.json").read_bytes())
        result = timing(trace)
        self.assertEqual(result["initial_people"], 3)
        self.assertEqual(result["remaining_people"], 1)
        self.assertIsNone(result["completion_s"])
        self.assertIsNone(result["t90_s"])

    def test_research_rule_keeps_unrun_status_and_exposes_timing_tradeoff(self):
        case = {"views": {"baseline": "a", "S1": "b"}, "candidates": [
            {"candidate_id": "S1", "status": "improved", "metrics": {}},
            {"candidate_id": "S2", "status": "over_budget", "metrics": None}]}
        measures = {key: {"cell": {"1.5": {"congestion_area_time": value}}} for key, value in (("a", 2.), ("b", 1.))}
        traces = {"a": {"timing": {"remaining_people": 0, "completion_s": 5.}},
                  "b": {"timing": {"remaining_people": 0, "completion_s": 6.}}}
        result = compare_case(case, measures, traces, "cell", 1.5)
        self.assertEqual(result["existing_rule_recommendation"], "S1")
        self.assertTrue(result["candidates"][0]["timing_tradeoff"])
        self.assertEqual(result["candidates"][1]["status"], "over_budget")
        self.assertIsNone(result["candidates"][1]["congestion_area_time"])

    def test_changed_input_archive_is_rejected_before_analysis(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sample.gz").write_bytes(gzip.compress(b'{}'))
            (root / "summary.json").write_text(json.dumps({"status": "complete", "protocol": {"scene_template": "mall"},
                "cases": [{"runs": [{"artifact": "sample.gz", "artifact_sha256": "0" * 64}]}]}))
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                collect(root)
