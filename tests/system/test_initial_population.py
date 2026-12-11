"""Real A/C inputs, without ONNX for geometric preview checks."""
from copy import deepcopy
import json
import unittest
import tempfile
import subprocess
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from apps.api.crowdturb.building_workbench import preview_initial_population, building_initial_agents, check_building_agents, prepare_building
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from tools.audit_workbench_validation import ROOT, empty_building, facility


class InitialPopulationIntegrationTests(unittest.TestCase):
    def test_preflight_timeout_is_not_reported_as_invalid_geometry(self):
        from unittest.mock import patch
        from apps.api.crowdturb.service import AppService, ApiError
        with tempfile.TemporaryDirectory() as directory:
            service = AppService(Path(directory) / "timeout.sqlite3", team_fixtures=ROOT)
            try:
                with patch("apps.api.crowdturb.service._run_workbench_worker", side_effect=TimeoutError), self.assertRaises(ApiError) as caught:
                    service.validate_scene(empty_building())
                self.assertEqual(caught.exception.status, 503)
                self.assertEqual(caught.exception.code, "validation_timeout")
            finally:
                service.close()
    @classmethod
    def setUpClass(cls):
        set_team_paths(ROOT)

    def test_geometric_preview_does_not_require_inference_runtime(self):
        script = """
import sys
from pathlib import Path
sys.modules['onnxruntime'] = None
from apps.api.crowdturb.workbench import set_team_paths, load_layout
from apps.api.crowdturb.building_workbench import preview_initial_population
from tools.audit_workbench_validation import ROOT, empty_building
set_team_paths(ROOT)
assert preview_initial_population(empty_building(), load_layout)['initial_population']['count'] == 4
from packages.solver.stddn import StddnModel
try:
    StddnModel(Path('unused-model.onnx'))
except ModuleNotFoundError as error:
    assert error.name == 'onnxruntime'
else:
    raise AssertionError('Inference must still require the real runtime')
"""
        result = subprocess.run([sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_partial_facility_overlap_preserves_count_and_actual_starts(self):
        scene = empty_building()
        scene["floors"][0]["geometry"]["facilities"] = [facility("F1", "服务台", [3, 3], 1, 1)]
        before = deepcopy(scene)
        result = preview_initial_population(scene, load_layout)
        self.assertEqual(scene, before)
        self.assertEqual(result["initial_population"]["count"], 4)
        self.assertTrue(any(p["level"] == "warning" and "剩余空间" in p["msg"] for p in result["problems"]))
        normalized, rasters, layout, _ = prepare_building(scene, load_layout)
        agents = building_initial_agents(normalized, rasters, layout)
        self.assertEqual(result["initial_population"]["floors"][0]["agents"], [a for a in agents if a["agent_id"].startswith("F1-")])
        schema = json.loads((ROOT / "contracts/initial-population.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator(schema).validate(result["initial_population"])
        self.assertEqual(result, preview_initial_population(scene, load_layout))

    def test_no_usable_cells_and_dense_placement_fail_before_simulation(self):
        scene = empty_building()
        scene["floors"][0]["geometry"]["facilities"] = [facility("F1", "填满区域", [4, 4], 5, 5)]
        with self.assertRaisesRegex(ValueError, "没有人能站|完全被"):
            preview_initial_population(scene, load_layout)
        scene = empty_building()
        zone = scene["floors"][0]["crowd"]["zones"][0]
        zone.update(polygon=[[3, 3], [4, 3], [4, 4], [3, 4]], count=120)
        with self.assertRaisesRegex(ValueError, "无法.*120.*不会自动减人"):
            preview_initial_population(scene, load_layout)

    def test_candidate_collision_rejected_without_reseeding(self):
        scene = empty_building()
        normalized, rasters, layout, _ = prepare_building(scene, load_layout)
        agents = building_initial_agents(normalized, rasters, layout)
        before = deepcopy(agents)
        x, y = agents[0]["position_m"]
        scene["floors"][0]["geometry"]["facilities"] = [facility("F1", "占用原起点", [x, y], .5, .5)]
        changed, new_rasters, new_layout, _ = prepare_building(scene, load_layout)
        with self.assertRaisesRegex(ValueError, "初始人员.*(冲突|覆盖|空间)"):
            check_building_agents(agents, changed, new_rasters, new_layout)
        self.assertEqual(agents, before)
        self.assertEqual(preview_initial_population(scene, load_layout)["initial_population"]["count"], 4)

    def test_overlapping_zones_are_not_misreported_as_empty_and_threshold_stays_warning(self):
        scene = empty_building()
        first = scene["floors"][0]["crowd"]["zones"][0]
        scene["floors"][0]["crowd"]["zones"].append({**deepcopy(first), "id": "Z2", "name": "重叠人员区"})
        scene["floors"][0]["params"]["jam_density"] = .01
        result = preview_initial_population(scene, load_layout)
        self.assertEqual(result["initial_population"]["count"], 6)
        self.assertTrue(any(p["level"] == "warning" and "拥堵阈值" in p["msg"] for p in result["problems"]))
        self.assertEqual(result["scene"]["floors"][0]["params"]["jam_density"], .01)

    def test_candidate_conflict_is_invalid_before_any_solve_budget_is_used(self):
        from unittest.mock import patch
        from apps.api.crowdturb.building_workbench import build_building_preview
        from test_candidate_integration import stationary_mock
        scene = empty_building()
        normalized, rasters, layout, _ = prepare_building(scene, load_layout)
        original = building_initial_agents(normalized, rasters, layout)
        changed = deepcopy(scene)
        x, y = original[0]["position_m"]
        changed["floors"][0]["geometry"]["facilities"] = [facility("F1", "覆盖原起点", [x, y], .5, .5)]
        plan = {"candidate_id": "T0001", "scene": changed, "changes": [], "costs": {}, "status": "pending", "reasons": []}
        calls, progress = [], []
        def simulate(request):
            calls.append(request)
            return stationary_mock(request)
        with patch("crowdturb_analysis.building.building_candidates", return_value=[plan]):
            result = build_building_preview(scene, load_layout, simulate, on_progress=progress.append)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].initial_agents, original)
        self.assertEqual(result["comparison"]["candidates"][0]["status"], "invalid")
        self.assertEqual(progress[-1]["attempts"], 0)

    def test_http_preflight_returns_preview_and_rejects_bad_starts_before_creating_task(self):
        from test_system_api import ApiServerHarness, dummy_model
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "preview.sqlite3", dummy_model(Path(directory)))
            try:
                scene = empty_building()
                status, preview = api.request("POST", "/api/workbench/scene/validate", {"scene": scene})
                self.assertEqual(status, 200, preview)
                self.assertEqual(preview["initial_population"]["count"], 4)
                scene["floors"][0]["geometry"]["facilities"] = [facility("F1", "部分占用", [3, 3], 1, 1)]
                status, saved = api.request("POST", "/api/workbench/scene/confirmed", {"scene": scene})
                self.assertEqual(status, 201, saved)
                self.assertEqual(saved["building"]["floors"][0]["crowd"]["zones"][0]["count"], 2)
                zone = scene["floors"][0]["crowd"]["zones"][0]
                zone.update(polygon=[[3, 3], [4, 3], [4, 4], [3, 4]], count=120)
                status, error = api.request("POST", "/api/workbench/runs", {"scene": scene})
                self.assertEqual(status, 422, error)
                self.assertEqual(api.request("GET", "/api/workbench/runs")[1]["runs"], [])
                scene = empty_building()
                scene["floors"][0]["crowd"]["zones"][0]["count"] = 1000000
                status, error = api.request("POST", "/api/workbench/runs", {"scene": scene})
                self.assertEqual(status, 422, error)
                self.assertIn("预算", error["error"]["message"])
                self.assertEqual(api.request("GET", "/api/workbench/runs")[1]["runs"], [])
            finally:
                api.close()


if __name__ == "__main__":
    unittest.main()
