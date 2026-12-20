"""Cross-start review tests using verified-view mocks and an incomplete ZIP."""
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from tools.review_archive_pairs import main, review, summarize_candidate


ROOT = Path(__file__).resolve().parents[2]


def view(width=1.2, *, x=1, start="start-1", end=60):
    floor = {"geometry": {"passages": [{"id": "P1", "width": width}]},
             "params": {"T": end}, "crowd": {"zones": ["Z1"]}, "exits": [{"id": "E1", "width": 2}]}
    return {"layout": {"floors": [floor, {**deepcopy(floor), "geometry": {"passages": []}, "exits": []}],
                       "stair": {"width_m": 2}},
            "trajectory": {"scene_id": "mall", "source": "stddn", "initial_state_hash": start,
                           "input_hash": f"{start}-{width}", "model_sha256": "model", "behavior_hash": "behavior",
                           "simulation_settings": {"seed": 0}, "grid": {"dx": 1},
                           "frames": [{"time_s": 0, "agents": [{"position_m": [x, 1]}]}, {"time_s": end}]},
            "analysis": {"time_range_s": [0, end], "threshold": {"value": 1.5}, "density_estimator": {"method": "cell"}}}


class ArchivePairReviewTests(unittest.TestCase):
    def test_mean_presence_time_stays_out_of_the_recommendation(self):
        cases = [{"group": name, "baseline": {}, "baseline_metrics": {"completion_s": None},
                  "candidates": {"wide": {"baseline_width_m": 1.2, "candidate_width_m": 1.6, "origin": {},
                                          "metrics": {"completion_s": None}, "remaining_delta": 0,
                                          "congestion_delta_m2s": {"official": 0},
                                          "time_metric": "mean_presence_s", "time_delta_s": -3}}}
                 for name in ("A", "B", "C")]
        self.assertEqual(summarize_candidate("wide", cases, 3, 1)["overall"], "未形成一致改善")
        for group in cases:
            row = group["candidates"]["wide"]
            row.update(remaining_delta=-1, time_delta_s=3)
        self.assertEqual(summarize_candidate("wide", cases, 3, 1)["overall"], "已测条件一致支持改善")

    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.archives = {"a.zip": {"baseline": view(), "D0001": view(1.6)},
                         "b-base.zip": {"baseline": view(x=2, start="start-2")},
                         "b-candidate.zip": {"baseline": view(1.6, x=2, start="start-2")}}
        self.plan = {"parameter": {"type": "passage_width", "floor_index": 0, "target_id": "P1"},
                     "minimum_starts": 2, "groups": [
                         {"name": "A", "baseline": {"zip": "a.zip"},
                          "candidates": {"wide": {"zip": "a.zip", "view": "D0001"}}},
                         {"name": "B", "baseline": {"zip": "b-base.zip"},
                          "candidates": {"wide": {"zip": "b-candidate.zip"}}}]}

    def run_with_verified_views(self):
        def measure(view):
            width = view["layout"]["floors"][0]["geometry"]["passages"][0]["width"]
            return {"remaining": 0, "completion_s": 55 if width > 1.2 else 58,
                    "mean_presence_s": 20, "congestion_m2s": {"official": 40 if width > 1.2 else 60}}

        with patch("tools.review_archive_pairs.read_standard_archive",
                   side_effect=lambda path: (path.stem, self.archives[path.name], "zip-hash")) as reader:
            with patch("tools.review_archive_pairs.measure", side_effect=measure):
                output = review(self.plan, self.directory)
        self.assertEqual(reader.call_count, 3)
        return output

    def test_pairs_can_select_views_in_one_or_two_archives(self):
        result = self.run_with_verified_views()["candidates"][0]
        self.assertEqual(result["overall"], "已测条件一致支持改善")
        self.assertTrue(result["fastest_in_all_supplied_groups"])
        self.assertEqual([(item["baseline"]["run_id"], item["candidate"]["run_id"], item["candidate"]["view"])
                          for item in result["evidence"]], [("a", "a", "D0001"), ("b-base", "b-candidate", "baseline")])
        self.plan["minimum_starts"] = 3
        result = self.run_with_verified_views()["candidates"][0]
        self.assertEqual(result["overall"], "综合优势待复核")
        self.assertIn("只有 2 组不同起点", result["reasons"][0])

    def test_detects_extra_geometry_and_width_drift_across_groups(self):
        candidate = self.archives["a.zip"]["D0001"]
        candidate["layout"]["floors"][0]["exits"][0]["width"] = 3
        with self.assertRaisesRegex(ValueError, "起点组 A.*指定宽度以外"):
            self.run_with_verified_views()
        candidate["layout"]["floors"][0]["exits"][0]["width"] = 2
        self.archives["b-candidate.zip"]["baseline"] = view(1.8, x=2, start="start-2")
        with self.assertRaisesRegex(ValueError, "起点组 B.*不同的建筑几何或目标宽度"):
            self.run_with_verified_views()

    def test_rejects_wrong_construct_and_different_horizon(self):
        self.plan["parameter"]["target_id"] = "P2"
        with self.assertRaisesRegex(ValueError, "起点组 A.*指定构件 P2"):
            self.run_with_verified_views()
        self.plan["parameter"]["target_id"] = "P1"
        self.archives["a.zip"]["D0001"] = view(1.6, end=100)
        with self.assertRaisesRegex(ValueError, "起点组 A.*Different observation times/horizon"):
            self.run_with_verified_views()
        self.archives["a.zip"]["D0001"] = view(1.6)
        self.archives["b-base.zip"]["baseline"] = view(x=2, start="start-2", end=100)
        with self.assertRaisesRegex(ValueError, "起点组 B.*观察时长"):
            self.run_with_verified_views()

    def test_repeating_the_same_physical_start_does_not_count(self):
        self.archives["b-base.zip"]["baseline"] = view(x=1, start="renamed-id")
        self.archives["b-candidate.zip"]["baseline"] = view(1.6, x=1, start="renamed-id")
        with self.assertRaisesRegex(ValueError, "起点组 B.*相同的实际初始站位"):
            self.run_with_verified_views()

    def test_incomplete_zip_has_a_group_error_and_never_publishes_a_table(self):
        manifest = json.loads((ROOT / "examples/run-archive.manifest.json").read_bytes())
        with ZipFile(self.directory / "a.zip", "w") as archive:
            archive.writestr("manifest.json", json.dumps(manifest))
            for name in manifest["files"]:
                if not name.endswith("/trajectory.json"):
                    archive.writestr(name, "{}")
        plan = self.directory / "plan.json"
        plan.write_text(json.dumps(self.plan), encoding="utf-8")
        target = self.directory / "results"
        with redirect_stderr(StringIO()) as error, redirect_stdout(StringIO()):
            self.assertEqual(main([str(plan), "--out-dir", str(target)]), 1)
        self.assertIn("起点组 A", error.getvalue())
        self.assertRegex(error.getvalue(), "清单|轨迹")
        self.assertFalse(target.exists())
