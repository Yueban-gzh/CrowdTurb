"""Opt in with CROWDTURB_ISSUE22_ZIP to re-solve both archived Building 910 layouts.

Run from the repository root with
python -m unittest discover -s tests/system -p test_issue22_replay.py -v
The ZIP and the local ONNX weights remain outside version control.
"""

import hashlib
import json
import os
from pathlib import Path
import time
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[2]
CASES = (
    ("baseline-V6", "preview-4ae23a6650ec40ed9139a5b90940725a", "baseline", 6),
    ("p1-candidate-V11", "preview-5758e6e76cce46ef835532ce17708472", "V0001", 11),
)


def first_difference(expected, actual, path="trajectory"):
    """Report one unequal JSON leaf, without printing entire frames or masks."""
    if isinstance(expected, dict) and isinstance(actual, dict):
        if expected.keys() != actual.keys():
            return f"{path} differing keys: {sorted(expected.keys() ^ actual.keys())}"
        for key, value in expected.items():
            if value != actual[key]:
                return first_difference(value, actual[key], f"{path}.{key}")
    elif isinstance(expected, list) and isinstance(actual, list):
        for i, (left, right) in enumerate(zip(expected, actual)):
            if left != right:
                return first_difference(left, right, f"{path}[{i}]")
        if len(expected) != len(actual):
            return f"{path} length: expected {len(expected)}, got {len(actual)}"
    elif expected != actual:
        return f"{path}: expected {str(expected)[:120]}, got {str(actual)[:120]}"
    return None


class Issue22ReplayTests(unittest.TestCase):
    def test_building_910_exact_replay(self):
        archive = os.environ.get("CROWDTURB_ISSUE22_ZIP")
        if not archive:
            self.skipTest("set CROWDTURB_ISSUE22_ZIP to the original Building 910 export")
        model_path = Path(os.environ.get("CROWDTURB_ONNX_MODEL")
                          or os.environ.get("CROWDTURB_STDDN_MODEL")
                          or ROOT / "data/models/eth-hotel-joint.onnx")
        if not model_path.is_file():
            self.skipTest("requires local STDDN weights (CROWDTURB_ONNX_MODEL)")

        from apps.api.crowdturb.workbench import build_preview
        from packages.solver.stddn import StddnModel
        from packages.solver.trajectory import TrajectorySolver

        model = StddnModel(model_path)
        buildings, expected = [], {}
        with zipfile.ZipFile(archive) as source:
            manifest = json.loads(source.read("manifest.json"))
            self.assertEqual(manifest["issue"], 22)
            hashes = {item["file"]: item["sha256"] for item in manifest["files"]}

            def read(name):
                payload = source.read(name)
                self.assertEqual(hashlib.sha256(payload).hexdigest(), hashes[name], name)
                return json.loads(payload)

            for label, run_id, view, revision in CASES:
                run = manifest["runs"][label]
                self.assertEqual((run["run_id"], run["view"]), (run_id, view))
                building = read(run["building_file"])
                trace = read(run["trajectory_file"])
                self.assertEqual(building["meta"]["revision"], revision)
                self.assertEqual((trace["scene_revision"], trace["result_id"]), (revision, view))
                self.assertEqual(trace["input_hash"], run["input_hash"])
                self.assertEqual(trace["source"], "stddn")
                self.assertEqual(trace["model_sha256"], model.model_sha256)
                self.assertEqual(len(trace["frames"]), 251)
                self.assertEqual(len(trace["frames"][0]["agents"]), 300)
                self.assertEqual(trace["frames"][-1]["time_s"], 100)
                buildings.append(building)
                expected[view] = trace

        for key in ("initial_state_hash", "behavior_hash", "simulation_settings"):
            self.assertEqual(expected["baseline"][key], expected["V0001"][key], key)
        self.assertIsNone(first_difference(expected["baseline"]["frames"][0],
                                           expected["V0001"]["frames"][0], "start"))

        # No saved_baseline. The workbench generates the initial population from
        # V6 and supplies the same starting agents to two real solver calls.
        calls = []
        solver = TrajectorySolver(model)

        def simulate(request):
            start = time.perf_counter()
            calls.append(request.result_id)
            print(f"Solving {request.result_id} V{request.revision}", flush=True)
            trace = solver(request)
            print(f"{request.result_id}: {time.perf_counter() - start:.2f}s, "
                  f"{len(trace['frames'])} frames, {len(trace['exit_events'])} exits, "
                  f"{len(trace['frames'][-1]['agents'])} remaining", flush=True)
            return trace

        result = build_preview(ROOT, buildings[0], simulate, candidate=buildings[1], replay_grid_only_banks=True)
        self.assertEqual(calls, ["baseline", "V0001"])
        for view, archive_trace in expected.items():
            actual = result["views"][view]["trajectory"]
            with self.subTest(view=view):
                self.assertIsNone(first_difference(archive_trace, actual, view))
