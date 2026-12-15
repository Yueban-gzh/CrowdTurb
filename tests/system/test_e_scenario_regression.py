"""Small synthetic A → E → STDDN → D runs, checked through the reopened API."""

import math
import tempfile
import unittest
from contextlib import closing
from hashlib import sha256
from itertools import combinations, groupby
from pathlib import Path

from test_system_api import ApiServerHarness, MODEL_PATH
from packages.analysis.crowdturb_analysis.stationary import stationary_tail
from packages.solver.population import agent_radius
from tools.audit_workbench_validation import empty_building


def zone(name, x):
    return {"id": name, "name": name, "profile": "standing", "count": 2,
            "polygon": [[x, 7], [x + 1, 7], [x + 1, 9], [x, 9]]}


def scenario(case):
    scene = empty_building()
    scene["meta"]["name"] = case
    scene["stair"] = {"x_m": 5, "lower_y_m": 2, "upper_y_m": 6, "width_m": 2}
    for floor in scene["floors"]:
        floor["geometry"].update(size=[10, 10], resolution=0.5)
        floor["params"].update(T=20, walk_speed=1.2)
        floor["crowd"]["zones"] = []
        floor["exits"] = []
    lower, upper = scene["floors"]
    lower["exits"] = [{"id": "E1", "name": "South", "side": "S", "offset": 4, "width": 2}]
    if case == "straight":
        lower["geometry"]["walls"] = [[3, 0, 3, 10], [7, 0, 7, 10]]
        lower["crowd"]["zones"] = [zone("Z1", 4.5)]
    elif case == "corner":
        lower["geometry"]["walls"] = [[0, 4, 7, 4]]
        lower["crowd"]["zones"] = [zone("Z1", 1.5)]
    elif case in ("door", "merge"):
        lower["geometry"]["walls"] = [[0, 4, 4, 4], [6, 4, 10, 4]]
        lower["crowd"]["zones"] = ([zone("Z1", 2)] if case == "door"
                                   else [zone("Z1", 1.5), zone("Z2", 7.5)])
    elif case == "stairs":
        upper["crowd"]["zones"] = [zone("Z1", 4.5)]
    else:
        raise ValueError(case)
    return scene


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class ScenarioRegressionTests(unittest.TestCase):
    def test_small_runs_survive_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "scenarios.sqlite3"
            runs = {}
            with closing(ApiServerHarness(database, MODEL_PATH)) as api:
                for case in ("straight", "corner", "door", "merge", "stairs"):
                    with self.subTest(case=case, stage="run"):
                        scene = scenario(case)
                        status, response = api.request("POST", "/api/workbench/runs",
                                                       {"scene": scene, "baseline_only": True})
                        self.assertEqual(status, 202, response)
                        run = api.wait_for_run(response["run"]["run_id"])
                        self.assertEqual(run["status"], "succeeded", run)
                        runs[case] = (scene, run)

            with closing(ApiServerHarness(database, MODEL_PATH)) as api:
                for case, (scene, run) in runs.items():
                    with self.subTest(case=case, stage="reopen"):
                        path = f"/api/workbench/runs/{run['run_id']}"
                        saved = self.get_json(api, path)
                        self.assertEqual(saved["scene"], scene)
                        self.assertEqual(saved["run"], run)
                        manifest = self.get_json(api, path + "/views/baseline")
                        links = manifest["artifacts"]
                        bundle = self.get_json(api, links["scene"])
                        trace = self.get_json(api, links["trajectory"])
                        analysis = self.get_json(api, links["analysis"])
                        self.assertEqual(trace["walkable"], bundle["walkable"])
                        self.assertEqual(trace["input_hash"], bundle["provenance"]["input_hash"])
                        self.assertEqual(trace["model_sha256"], sha256(MODEL_PATH.read_bytes()).hexdigest())
                        for artifact in (run, manifest, trace, analysis):
                            self.assertEqual(artifact["source"], "stddn")
                            self.assertEqual(artifact["input_hash"], trace["input_hash"])
                        self.check_trajectory(case, trace, bundle["building"], analysis["metrics"])

    def get_json(self, api, path):
        status, data = api.request("GET", path)
        self.assertEqual(status, 200, data)
        return data

    def check_trajectory(self, case, trace, building, metrics):
        # D validates finite states, walkable cells and per-frame membership against exit events.
        tail = stationary_tail(trace, min_duration_s=5)
        self.assertEqual(tail["observed_until_s"], 20)
        self.assertEqual(tail["initial"], 4 if case == "merge" else 2)
        self.assertEqual(tail["initial"], tail["remaining"] + tail["exited"])
        self.assertEqual(metrics["remaining_at_end"]["value"], tail["remaining"])
        self.assertEqual(metrics["exited_people"]["value"], tail["exited"])
        self.assertEqual(tail["stationary"], 0, tail["people"])
        # Only these short, sparse fixture paths are expected to clear within 20 s.
        self.assertEqual(tail["remaining"], 0, tail)
        self.assertEqual({e["exit_id"] for e in trace["exit_events"]}, {"E1"})

        grid = trace["grid"]
        spacing = 2 * agent_radius(grid["dx"], grid["dy"])
        paths = {}
        for frame in trace["frames"]:
            for a, b in combinations(frame["agents"], 2):
                distance = math.dist(a["position_m"], b["position_m"])
                self.assertGreaterEqual(distance, spacing - 1e-6,
                                        (frame["time_s"], a["agent_id"], b["agent_id"]))
            for agent in frame["agents"]:
                paths.setdefault(agent["agent_id"], []).append(agent["position_m"])
        if case == "merge":
            self.assertEqual({path[0][0] < 5 for path in paths.values()}, {True, False})
        for agent_id, path in paths.items():
            with self.subTest(agent=agent_id):
                if case == "stairs":
                    lower, upper = building["floors"]
                    stair = building["stair"]
                    # The combined grid separates floors with padding. Never interpolate jumps.
                    def level(y):
                        row = math.floor(y / grid["dy"])
                        for name, part in (("upper", upper), ("stairs", stair), ("lower", lower)):
                            if part["row"] <= row < part["row"] + part["rows"]:
                                return name
                        self.fail(f"Unexpected row {row} in the padding")

                    self.assertEqual([k for k, _ in groupby(level(y) for x, y in path)],
                                     ["upper", "stairs", "lower"])
                elif case == "straight":
                    self.assertTrue(all(3 < x < 7 for x, y in path))
                else:
                    # The rasterized horizontal wall occupies the two rows around y=4.
                    gate = [x for x, y in path if 3.5 <= y < 4.5]
                    self.assertTrue(gate, "No sample in the opening")
                    low, high = (7, 10) if case == "corner" else (4, 6)
                    self.assertTrue(all(low <= x < high for x in gate), gate)
