"""Real runtime checks above the old execution gates; no accuracy claims."""
from pathlib import Path
import tempfile
import time
import unittest

from test_system_api import ApiServerHarness, MODEL_PATH
from tools.run_population_scale import case_scene


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class EvaluationResourceIntegrationTests(unittest.TestCase):
    def test_population_over_500_and_observation_over_128_are_saved_and_run(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "resources.sqlite3", MODEL_PATH)
            try:
                for people, horizon in ((502, .16), (4, 300)):
                    with self.subTest(people=people, horizon=horizon):
                        scene = case_scene("open", people, horizon)
                        status, saved = api.request("POST", "/api/workbench/scene/confirmed", {"scene": scene})
                        self.assertEqual(status, 201, saved)
                        status, run = api.request("POST", "/api/workbench/runs", {"scene": saved["building"], "optimization": {"parameter": {"type": "stair_width"}, "max_runs": 1}})
                        self.assertEqual(status, 202, run)
                        run = run["run"]
                        deadline = time.monotonic() + 120
                        while time.monotonic() < deadline:
                            _, result = api.request("GET", f"/api/workbench/runs/{run['run_id']}")
                            if result["run"]["status"] in ("succeeded", "failed"):
                                break
                            time.sleep(.1)
                        self.assertEqual(result["run"]["status"], "succeeded", result["run"])
                        _, trace = api.request("GET", f"/api/workbench/runs/{run['run_id']}/views/baseline/trajectory")
                        self.assertEqual(trace["frames"][-1]["time_s"], horizon)
                        self.assertEqual(len(trace["frames"][0]["agents"]), people)
                        self.assertEqual(len(trace["frames"][-1]["agents"]) + len(trace["exit_events"]), people)
                        if people == 502:
                            self.assertGreater(len(trace["frames"][-1]["agents"]), 0)
                        else:
                            field_status, detail = api.request("GET", f"/api/workbench/runs/{run['run_id']}/views/baseline/field")
                            self.assertEqual(field_status, 413)
                            self.assertEqual(detail["error"]["code"], "resource_budget_exceeded")
                            self.assertEqual(api.request("GET", f"/api/workbench/runs/{run['run_id']}/views/baseline/analysis")[0], 200)
                        self.assertEqual(result["scene"]["floors"][0]["params"]["T"], horizon)
            finally:
                api.close()


if __name__ == "__main__":
    unittest.main()
