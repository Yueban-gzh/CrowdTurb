"""Audit rules for experiment records; fixtures here are not simulation evidence."""

from copy import deepcopy
import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.run_building_experiments import (digest, encoded, repetition_check, verify_archive, verify_suite,
                                           experiment_scene, frozen_initial_state)
from crowdturb_analysis.core import analyze


class ExperimentRecordTests(unittest.TestCase):
    def test_explicit_templates_preserve_exact_population_across_all_zones(self):
        for template in ("passage", "mall"):
            for people in (4, 16, 32, 64):
                scene = experiment_scene(people, 60, template)
                self.assertEqual(sum(z["count"] for f in scene["floors"] for z in f["crowd"]["zones"]), people)
                self.assertTrue(all(sum(z["count"] for z in f["crowd"]["zones"]) == people // 2
                                    for f in scene["floors"]))
                self.assertFalse(scene["floors"][1]["exits"])
        with self.assertRaises(ValueError):
            experiment_scene(4, 60, "unknown")

    def test_frozen_initial_state_rejects_changed_scene(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "prior.json.gz"
            archive.write_bytes(gzip.compress(encoded({"scene": {"different": True}})))
            with self.assertRaisesRegex(ValueError, "exactly the archived scene"):
                frozen_initial_state(archive, experiment_scene(32, 60), 32)

    def test_metric_tolerance_does_not_hide_count_or_decision_changes(self):
        original = {"recommendation": "baseline", "baseline_metrics": {"remaining_at_end": 3, "congestion_area_time": 2.0},
                    "candidates": [], "identity": {"baseline": {"simulation_settings": "mock"}},
                    "trace_sha256": {"baseline": "mock-fixture"}}
        near = deepcopy(original)
        near["baseline_metrics"]["congestion_area_time"] += 1e-10
        self.assertTrue(repetition_check(original, near)["passed"])
        for key, value in (("remaining_at_end", 4), ("congestion_area_time", 2.1)):
            changed = deepcopy(original)
            changed["baseline_metrics"][key] = value
            self.assertFalse(repetition_check(original, changed)["passed"])
        changed = deepcopy(original)
        changed["recommendation"] = "different"
        self.assertFalse(repetition_check(original, changed)["passed"])

    def test_archive_rederives_metrics_even_with_a_valid_file_digest(self):
        trace = json.loads((ROOT / "examples/trajectory.mock.json").read_text(encoding="utf-8"))
        _, analysis = analyze(trace, 1.5, "mock audit fixture")
        preview = {"views": {"baseline": {"trajectory": trace, "analysis": analysis}}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.json.gz"
            path.write_bytes(gzip.compress(encoded(preview)))
            self.assertEqual(verify_archive(path, digest(preview)), preview)
            preview["views"]["baseline"]["analysis"]["metrics"]["remaining_at_end"]["value"] += 1
            path.write_bytes(gzip.compress(encoded(preview)))
            with self.assertRaisesRegex(ValueError, "analysis does not match"):
                verify_archive(path, digest(preview))

    def test_corrupted_archive_is_rejected_before_analysis(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "corrupt.json.gz"
            path.write_bytes(gzip.compress(b'{}'))
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                verify_archive(path, "0" * 64)

    def test_empty_or_interrupted_experiment_is_not_verified(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            for status in ("running", "complete"):
                record = {"status": status, "protocol": {"populations": [4], "parameters": ["exit"], "repeats": 2}, "cases": []}
                (path / "summary.json").write_bytes(encoded(record))
                with self.assertRaisesRegex(ValueError, "incomplete"):
                    verify_suite(path)
