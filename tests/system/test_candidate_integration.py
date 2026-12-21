"""D/E integration with explicit stationary mock trajectories, without model inference."""

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from test_system_api import ApiServerHarness, MODEL_PATH, dummy_model
from apps.api.crowdturb.building_workbench import build_building_preview, default_building
from apps.api.crowdturb.workbench import initial_building, load_layout, set_team_paths

set_team_paths(ROOT)
from crowdturb_analysis.core import initial_state_hash
from crowdturb_analysis.building import building_candidates


def upper_scene():
    scene = default_building(json.loads((ROOT / "apps/web/scene-config/scenes/passage_optimization_example.json").read_bytes()))
    for floor in scene["floors"]:
        floor["crowd"]["zones"][0]["count"] = 2
    scene["floors"][0]["params"]["T"] = 1
    upper = scene["floors"][1]
    upper["exits"] = []
    upper["variable_parameters"] = [p for p in upper["variable_parameters"] if p["type"] != "exit_width"]
    return scene


def options(max_runs=2):
    return {"parameter": {"type": "passage_width", "floor_index": 1, "target_id": "P1"},
            "max_runs": max_runs}


def stationary_mock(request):
    """Contract fixture only: everyone stays in place; no STDDN or evacuation claim."""
    agents = copy.deepcopy(request.initial_agents)
    return {
        "schema_version": "0.2.0", "result_id": request.result_id,
        "scene_id": request.scene_id, "scene_revision": request.revision,
        "input_hash": request.input_hash, "initial_state_hash": initial_state_hash(agents),
        "behavior_hash": "1" * 64, "source": "mock", "population_mode": "fixed_closed",
        "model_sha256": None, "reproducibility_record": None,
        "simulation_settings": {"dt_s": request.step_s, "seed": request.seed,
                                "integrator": "stationary-mock", "planner_version": "mock",
                                "collision_version": "mock-1"},
        "grid": copy.deepcopy(request.grid), "walkable": copy.deepcopy(request.walkable),
        "exit_ids": list(request.exit_ids), "exit_events": [],
        "frames": [{"time_s": time, "agents": copy.deepcopy(agents)} for time in (0, request.horizon_s)],
    }


class CandidateIntegrationTests(unittest.TestCase):
    def test_pre_recovery_collision_version_requires_new_baseline(self):
        first = build_building_preview(upper_scene(), load_layout, stationary_mock, baseline_only=True)
        saved = first["views"]["baseline"]
        saved["trajectory"]["simulation_settings"]["collision_version"] = "local-separation-3-banks"
        with self.assertRaisesRegex(ValueError, "重新运行原方案"):
            build_building_preview(first["scene"], load_layout, self.fail, options(), saved_baseline=saved)

    def test_previous_planner_requires_a_new_baseline(self):
        first = build_building_preview(upper_scene(), load_layout, stationary_mock, baseline_only=True)
        saved = first["views"]["baseline"]
        for version in ("grid-visible-turn-3", "grid-visible-turn-4"):
            with self.subTest(version=version):
                saved["trajectory"]["simulation_settings"]["planner_version"] = version
                with self.assertRaisesRegex(ValueError, "旧版路径算法，请重新运行原方案"):
                    build_building_preview(first["scene"], load_layout, self.fail, options(), saved_baseline=saved)

    def test_baseline_only_runs_once_and_exact_comparison_reuses_it(self):
        requests, progress = [], []

        def simulate(request):
            requests.append(request.result_id)
            return stationary_mock(request)

        first = build_building_preview(upper_scene(), load_layout, simulate,
                                       baseline_only=True, on_progress=progress.append)
        self.assertEqual(requests, ["baseline"])
        self.assertEqual(list(first["views"]), ["baseline"])
        self.assertIsNone(first["comparison"])
        self.assertEqual([p["stage"] for p in progress], ["baseline", "complete"])
        target = first["scene"]["stair"]["width_m"] - 0.6
        comparison = build_building_preview(
            first["scene"], load_layout, simulate,
            {"parameter": {"type": "stair_width"}, "target_value": target},
            saved_baseline=first["views"]["baseline"],
        )
        self.assertEqual(requests, ["baseline", "S0001"])
        self.assertEqual(comparison["views"]["baseline"], first["views"]["baseline"])
        self.assertEqual(comparison["comparison"]["candidates"][0]["changes"], [{"stair_width_m": target}])

    def test_archived_baseline_allows_one_explicit_width_for_an_undeclared_exit(self):
        scene = upper_scene()
        floor = scene["floors"][0]
        floor["variable_parameters"] = [p for p in floor["variable_parameters"] if p["type"] != "exit_width"]
        original_exit = floor["exits"][0]
        target = original_exit["width"] - floor["geometry"]["resolution"]
        options = {"parameter": {"type": "exit_width", "floor_index": 0, "target_id": original_exit["id"]}}
        first = build_building_preview(scene, load_layout, stationary_mock, baseline_only=True)
        saved = first["views"]["baseline"]
        exact = {**options, "target_value": target}
        for request, baseline in [(exact, None), (options, saved)]:
            with self.assertRaisesRegex(ValueError, "声明"):
                build_building_preview(first["scene"], load_layout, stationary_mock, request, saved_baseline=baseline)
        result = build_building_preview(first["scene"], load_layout, stationary_mock, exact, saved_baseline=saved)
        self.assertEqual(result["views"]["baseline"], saved)
        self.assertEqual(list(result["views"]), ["baseline", "D0001"])
        self.assertEqual(result["comparison"]["candidates"][0]["changes"],
                         [{"floor_index": 0, "exit_id": original_exit["id"], "width": target}])
        candidate = result["editable_scenes"]["D0001"]["floors"][0]
        self.assertEqual(candidate["exits"][0], {**original_exit, "width": target})
        self.assertEqual(candidate["variable_parameters"], floor["variable_parameters"])

        second = target - floor["geometry"]["resolution"]
        request = {**options, "target_values": [target, second]}
        multi = build_building_preview(first["scene"], load_layout, stationary_mock, request, saved_baseline=saved)
        self.assertEqual(multi["views"]["baseline"], saved)
        self.assertEqual(list(multi["views"]), ["baseline", "D0001", "D0002"])
        self.assertEqual([row["changes"][0]["width"] for row in multi["comparison"]["candidates"]], [target, second])
        self.assertEqual(multi["comparison"]["policy"]["max_runs"], 2)

    def test_upper_candidates_keep_population_and_artifact_identity(self):
        requests, progress = [], []

        def simulate(request):
            requests.append(request)
            return stationary_mock(request)

        scene = upper_scene()
        before = copy.deepcopy(scene)
        preview = build_building_preview(scene, load_layout, simulate, options(), on_progress=progress.append)
        self.assertEqual(scene, before)
        self.assertEqual(len(requests), 3)
        baseline = requests[0]
        self.assertEqual(preview["comparison"]["recommendation"]["preferred"], [])
        self.assertEqual([r["status"] for r in preview["comparison"]["candidates"]],
                         ["unchanged", "duplicate", "unchanged"])
        for request in requests[1:]:
            self.assertEqual(request.initial_agents, baseline.initial_agents)
            self.assertEqual((request.seed, request.step_s, request.horizon_s),
                             (baseline.seed, baseline.step_s, baseline.horizon_s))
            self.assertNotEqual(request.walkable, baseline.walkable)
            self.assertNotEqual(request.input_hash, baseline.input_hash)
            view = preview["views"][request.result_id]
            self.assertEqual(view["analysis"]["derived_from"], request.result_id)
            self.assertEqual(view["analysis"]["input_hash"], view["scene"]["provenance"]["input_hash"])
            self.assertEqual(view["analysis"]["source"], "mock")
        self.assertEqual(progress[-1]["stage"], "complete")
        self.assertEqual(progress[-1]["attempts"], 2)
        self.assertEqual(set(preview["editable_scenes"]), {r.result_id for r in requests[1:]})

    def test_failed_attempt_consumes_budget_and_pending_is_not_a_result(self):
        calls = []

        def simulate(request):
            calls.append(request.result_id)
            if request.result_id != "baseline":
                raise RuntimeError("explicit mock simulation failure")
            return stationary_mock(request)

        preview = build_building_preview(upper_scene(), load_layout, simulate, options(1))
        self.assertEqual(calls, ["baseline", "D0001"])
        self.assertEqual([r["status"] for r in preview["comparison"]["candidates"]],
                         ["failed", "duplicate", "pending"])
        self.assertTrue(all(r["metrics"] is None for r in preview["comparison"]["candidates"]))
        self.assertEqual(preview["editable_scenes"], {})
        self.assertEqual(preview["comparison"]["recommendation"]["preferred"], [])

    def test_only_identical_banks_are_duplicates_even_with_same_grid(self):
        scene = upper_scene()
        declaration = next(p for p in scene["floors"][1]["variable_parameters"] if p["type"] == "passage_width")
        declaration["allowed_range"] = [4, 4.1]
        calls = []

        def simulate(request):
            calls.append(request)
            return stationary_mock(request)

        preview = build_building_preview(scene, load_layout, simulate, options())
        self.assertEqual([r.result_id for r in calls], ["baseline", "D0002", "D0003"])
        self.assertTrue(all(r.walkable == calls[0].walkable for r in calls))
        self.assertEqual(len({r.bank_rects for r in calls}), 3)
        self.assertEqual(len({r.input_hash for r in calls}), 3)
        self.assertEqual([r["status"] for r in preview["comparison"]["candidates"]],
                         ["duplicate", "unchanged", "unchanged"])
        self.assertEqual(set(preview["editable_scenes"]), {"D0002", "D0003"})

    def test_collision_version_drift_excludes_candidate_from_application(self):
        def simulate(request):
            trace = stationary_mock(request)
            if request.result_id != "baseline":
                trace["simulation_settings"]["collision_version"] = "mock-2"
            return trace

        preview = build_building_preview(upper_scene(), load_layout, simulate, options())
        compared = [r for r in preview["comparison"]["candidates"] if r["status"] != "duplicate"]
        self.assertTrue(all(r["status"] == "incomparable" and r["metrics"] is None for r in compared))
        self.assertTrue(all("simulation_settings" in " ".join(r["reasons"]) for r in compared))
        self.assertEqual(preview["editable_scenes"], {})

    def test_disconnected_candidate_is_invalid_without_consuming_a_solve(self):
        calls, progress = [], []

        def plans_with_blocked_stair(scene, settings):
            plans = building_candidates(scene, settings)
            # Simulate an invalid upstream candidate; A's real reachability
            # check must reject the wall between the crowd and upper landing.
            plans[0]["scene"]["floors"][1]["geometry"]["walls"] = [[0, 13.75, 30, 13.75]]
            return plans

        def simulate(request):
            calls.append(request.result_id)
            return stationary_mock(request)

        with patch("crowdturb_analysis.building.building_candidates", side_effect=plans_with_blocked_stair):
            preview = build_building_preview(upper_scene(), load_layout, simulate, options(1),
                                             on_progress=progress.append)
        rows = preview["comparison"]["candidates"]
        self.assertEqual([r["status"] for r in rows], ["invalid", "duplicate", "unchanged"])
        self.assertIn("楼梯", " ".join(rows[0]["reasons"]))
        self.assertEqual(calls, ["baseline", "D0003"])
        self.assertEqual(progress[-1]["attempts"], 1)

    def test_apply_creates_new_version_and_preserves_run_after_restart(self):
        def run_fixture(team, scene, model, optimization, *, on_progress, cancel_event=None):
            return build_building_preview(scene, load_layout, stationary_mock, optimization, on_progress=on_progress)

        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "candidate.sqlite3"
            model = dummy_model(Path(directory))
            api = ApiServerHarness(database, model, team_fixtures=ROOT)
            try:
                status, confirmed = api.request("POST", "/api/workbench/scene/confirmed", {"scene": upper_scene()})
                self.assertEqual(status, 201, confirmed)
                original = confirmed["building"]
                with patch("apps.api.crowdturb.service.run_preview", side_effect=run_fixture):
                    status, accepted = api.request("POST", "/api/workbench/runs",
                                                   {"scene": original, "optimization": options()})
                    self.assertEqual(status, 202, accepted)
                    run = api.wait_for_run(accepted["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                self.assertEqual(run["source"], "mock")
                run_path = f"/api/workbench/runs/{run['run_id']}"
                snapshot = api.request("GET", run_path)[1]
                candidate = run["applicable_candidates"][-1]
                view_path = f"{run_path}/views/{candidate}"
                manifest = api.request("GET", view_path)[1]
                field = api.request("GET", manifest["artifacts"]["field"])[1]
                self.assertEqual(field["input_hash"], manifest["input_hash"])
                self.assertEqual(field["derived_from"], candidate)
                status, applied = api.request("POST", view_path + "/apply", {})
                self.assertEqual(status, 201, applied)
                self.assertEqual(applied["building"]["meta"]["revision"], original["meta"]["revision"] + 1)
                self.assertEqual(applied["building"]["applied_from"], {"run_id": run["run_id"], "candidate_id": candidate})
                self.assertEqual(applied["building"]["floors"][0], original["floors"][0])
                self.assertNotEqual(applied["building"]["floors"][1], original["floors"][1])
                self.assertEqual(api.request("GET", run_path)[1], snapshot)
                self.assertEqual(api.request("POST", run_path + "/views/D0002/apply", {})[0], 409)
            finally:
                api.close()
            restarted = ApiServerHarness(database, model, team_fixtures=ROOT)
            try:
                self.assertEqual(restarted.request("GET", run_path)[1], snapshot)
                self.assertEqual(restarted.request("GET", view_path)[1], manifest)
                self.assertEqual(restarted.request("GET", "/api/workbench/scene/confirmed"), (200, applied))
                self.assertEqual(restarted.request("GET", f"/api/workbench/scene/confirmed/{original['meta']['revision']}"),
                                 (200, confirmed))
            finally:
                restarted.close()


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class RealCandidateIntegrationTests(unittest.TestCase):
    def test_real_upper_floor_candidates_keep_population_and_can_be_applied(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "upper-real.sqlite3", MODEL_PATH, team_fixtures=ROOT)
            try:
                scene = upper_scene()
                scene["floors"][0]["params"]["T"] = 60
                status, accepted = api.request("POST", "/api/workbench/runs",
                                               {"scene": scene, "optimization": options()})
                self.assertEqual(status, 202, accepted)
                run = api.wait_for_run(accepted["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                self.assertEqual(run["source"], "stddn")
                self.assertEqual(run["progress"]["attempts"], 2)
                self.assertEqual(len(run["applicable_candidates"]), 2)
                path = f"/api/workbench/runs/{run['run_id']}"
                snapshot = api.request("GET", path)[1]
                baseline = api.request("GET", path + "/views/baseline/trajectory")[1]
                for candidate in run["applicable_candidates"]:
                    trajectory = api.request("GET", f"{path}/views/{candidate}/trajectory")[1]
                    for key in ("source", "model_sha256", "simulation_settings", "initial_state_hash", "behavior_hash"):
                        self.assertEqual(trajectory[key], baseline[key])
                    self.assertEqual(trajectory["frames"][0], baseline["frames"][0])
                    self.assertEqual(trajectory["frames"][-1]["time_s"], 60)
                    self.assertNotEqual(trajectory["input_hash"], baseline["input_hash"])
                    self.assertNotEqual(trajectory["walkable"], baseline["walkable"])
                candidate = run["applicable_candidates"][-1]
                status, applied = api.request("POST", f"{path}/views/{candidate}/apply", {})
                self.assertEqual(status, 201, applied)
                self.assertFalse(applied["building"]["floors"][1]["exits"])
                self.assertEqual(applied["building"]["floors"][0], snapshot["scene"]["floors"][0])
                self.assertEqual(api.request("GET", path)[1], snapshot)
            finally:
                api.close()
