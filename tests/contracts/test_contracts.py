"""Regression checks against plausible STDDN integration mistakes, not solver tests."""

import copy
import sys
import unittest
from pathlib import Path

from jsonschema import ValidationError, Draft202012Validator

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
sys.path.insert(0, str(REPO / "packages/analysis"))
from check_repository import ROOT, load_json
from crowdturb_analysis.core import analyze, check_schema, validate_trajectory


class ContractTests(unittest.TestCase):
    def test_run_archive_requires_the_baseline_and_rejects_ambiguous_sources(self):
        schema = load_json(ROOT / "contracts/run-archive.schema.json")
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        sample = load_json(ROOT / "examples/run-archive.manifest.json")
        validator.validate(sample)
        legacy = dict(sample, execution=None, baseline_execution=None)
        validator.validate(legacy)
        for section, key, value in (("run", "source", "mock"), ("run", "status", "running"),
                                    ("views", "baseline", None), ("format", None, "unsupported")):
            changed = copy.deepcopy(sample)
            if key:
                changed[section][key] = value
            else:
                changed[section] = value
            with self.assertRaises(ValidationError):
                validator.validate(changed)

    def test_initial_population_preview_has_local_floor_coordinates_and_valid_counts(self):
        schema = load_json(ROOT / "contracts/initial-population.schema.json")
        Draft202012Validator.check_schema(schema)
        sample = load_json(ROOT / "examples/initial-population.preview.json")
        validator = Draft202012Validator(schema)
        validator.validate(sample)
        self.assertEqual([f["floor_index"] for f in sample["floors"]], [0, 1])
        self.assertEqual(sample["count"], sum(len(f["agents"]) for f in sample["floors"]))
        broken = copy.deepcopy(sample)
        broken["floors"][0]["agents"][0]["position_m"] = [1, 2, 3]
        with self.assertRaises(ValidationError):
            validator.validate(broken)

    def test_building_optimization_request_has_explicit_bindings_and_budgets(self):
        schema = load_json(ROOT / "contracts/building-optimization.schema.json")
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        validator.validate({"parameter": {"type": "passage_width", "floor_index": 1, "target_id": "P1"}, "max_runs": 2})
        combination = [{"type": "stair_width"}, {"type": "passage_width", "floor_index": 1, "target_id": "P1"}]
        validator.validate({"combination": combination, "max_runs": 2})
        for request in ({"parameter": {"type": "exit_width", "target_id": "E1"}},
                        {"combination": combination, "target_value": 2}, {"combination": combination[:1]},
                        {"max_runs": True}, {"max_runs": 7}, {"limits": {}}, {"unexpected": 1}):
            with self.subTest(request=request), self.assertRaises(ValidationError):
                validator.validate(request)

    def setUp(self):
        self.trajectory = load_json(ROOT / "examples/trajectory.mock.json")
        self.analysis = load_json(ROOT / "examples/analysis.mock.json")
        self.derived = load_json(ROOT / "examples/field-from-trajectory.mock.json")
        self.comparison = load_json(ROOT / "examples/comparison.mock.json")

    def rejects(self, callback):
        with self.assertRaises((ValueError, ValidationError)):
            callback()

    def test_shared_mock_bundle_is_valid(self):
        validate_trajectory(self.trajectory)
        check_schema(self.derived, "derived-field")
        check_schema(self.analysis, "analysis")
        check_schema(self.comparison, "comparison")

    def test_derived_field_and_analysis_match_the_trajectory(self):
        field, analysis = analyze(
            self.trajectory, self.analysis["threshold"]["value"], self.analysis["threshold"]["basis"],
        )
        self.assertEqual(field, self.derived)
        self.assertEqual(analysis, self.analysis)

    def test_unordered_or_duplicate_timestamps_rejected(self):
        for time in (0.0, -1.0):
            with self.subTest(time=time):
                bad = copy.deepcopy(self.trajectory)
                bad["frames"][1]["time_s"] = time
                self.rejects(lambda: validate_trajectory(bad))

    def test_missing_exit_event_rejected(self):
        bad = copy.deepcopy(self.trajectory)
        bad["exit_events"].pop()
        self.rejects(lambda: validate_trajectory(bad))

    def test_nonfinite_derived_values_rejected(self):
        bad = copy.deepcopy(self.derived)
        bad["frames"][0]["density"][0][0] = float("nan")
        self.rejects(lambda: check_schema(bad, "derived-field"))

    def test_stddn_trajectory_requires_model_identity(self):
        bad = copy.deepcopy(self.trajectory)
        bad["source"] = "stddn"
        bad["model_sha256"] = None
        self.rejects(lambda: check_schema(bad, "trajectory"))

    def test_removed_w1_contracts_are_not_reintroduced(self):
        for name in ("scene", "field-result", "task"):
            with self.subTest(name=name):
                self.assertFalse((ROOT / "contracts" / f"{name}.schema.json").exists())


if __name__ == "__main__":
    unittest.main()
