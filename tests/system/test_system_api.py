"""End-to-end checks for the double-floor workbench."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from uuid import UUID
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.server import ApiServer
from apps.api.crowdturb.service import AppService
from apps.api.crowdturb.store import Store

TEAM = Path(os.environ.get("CROWDTURB_TEAM_FIXTURES", ROOT))
LOCAL_MODEL = ROOT / "data/models/eth-hotel-joint.onnx"
MODEL_PATH = Path(os.environ.get("CROWDTURB_ONNX_MODEL") or os.environ.get("CROWDTURB_STDDN_MODEL") or LOCAL_MODEL)


class ApiServerHarness:
    def __init__(self, database_path: Path, model_path: Path, team_fixtures: Path | None = TEAM) -> None:
        self.server = ApiServer(
            host="127.0.0.1",
            port=0,
            database_path=database_path,
            team_fixtures=team_fixtures,
            model_path=model_path,
        )
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self) -> str:
        return self.server.url

    def close(self) -> None:
        self.server.httpd.shutdown()
        self.thread.join(timeout=5)
        self.server.close()

    def request(self, method: str, path: str, payload: dict | None = None) -> tuple[int, dict]:
        data = None
        headers = {}
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = Request(f"{self.url}{path}", data=data, headers=headers, method=method)
        try:
            with urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def wait_for_run(self, run_id: str, timeout: float = 120) -> dict:
        path = f"/api/workbench/runs/{run_id}"
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status, payload = self.request("GET", path)
            if status != 200:
                raise AssertionError(payload)
            run = payload["run"]
            if run["status"] in ("succeeded", "failed"):
                return run
            time.sleep(0.2)
        raise AssertionError("run did not finish in time")


def dummy_model(directory: Path) -> Path:
    path = directory / "dummy.onnx"
    path.write_bytes(b"not an onnx model")
    return path


class ShellTests(unittest.TestCase):
    def test_old_double_floor_run_has_saved_width_and_no_lazy_field_without_team(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "legacy.sqlite3"
            version = "crowdturb-building-1"
            run = {"run_id": "old", "created_at": "2026-12-01", "source": "stddn", "scene_version": version}
            trajectory = {"input_hash": "input", "scene_id": "building", "scene_revision": 1, "model_sha256": "model"}
            Store(database).save_run(run, {
                "scene": {"version": version, "stair": {"width_m": 2.5}},
                "views": {"baseline": {"trajectory": trajectory}},
            })
            api = ApiServerHarness(database, dummy_model(database.parent), team_fixtures=None)
            try:
                root = "/api/workbench/runs"
                detail = root + "/old"
                view = detail + "/views/baseline"
                self.assertEqual(api.request("GET", root)[1]["runs"][0]["baseline_stair_width_m"], 2.5)
                self.assertEqual(api.request("GET", detail)[1]["run"]["baseline_stair_width_m"], 2.5)
                status, manifest = api.request("GET", view)
                self.assertEqual(status, 200)
                self.assertEqual(manifest["artifacts"], {"trajectory": view + "/trajectory"})
                self.assertEqual(api.request("GET", view + "/trajectory"), (200, trajectory))
                self.assertEqual(api.request("GET", view + "/field")[0], 404)
            finally:
                api.close()

    def test_run_cache_does_not_reinsert_a_record_while_it_is_being_updated(self):
        from apps.api.crowdturb import store as store_module
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / "cache.sqlite3")
            record = {"run_id": "r", "created_at": "2026-12-02", "status": "queued"}
            store.save_run(record, {"scene": {}, "views": {}})
            serializing, release, read_started, read_done = (threading.Event() for _ in range(4))
            original = store_module._json
            result = []
            def serialize(value):
                if value.get("status") == "running":
                    serializing.set()
                    release.wait(3)
                return original(value)
            def read():
                read_started.set()
                result.append(store.get_run("r"))
                read_done.set()
            with patch.object(store_module, "_json", side_effect=serialize):
                writer = threading.Thread(target=store.update_run, args=({**record, "status": "running"},))
                writer.start()
                self.assertTrue(serializing.wait(3))
                reader = threading.Thread(target=read)
                reader.start()
                try:
                    self.assertTrue(read_started.wait(3))
                    self.assertFalse(read_done.wait(0.1), "reader must not cache the old DB row during an update")
                finally:
                    release.set()
                    writer.join(3)
                    reader.join(3)
            self.assertEqual(result[0][0]["status"], "running")
            self.assertEqual(store.get_run("r")[0]["status"], "running")

    def test_scene_validation_round_trip_preserves_both_floors_and_rejects_invalid_stairs(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "files.sqlite3", dummy_model(Path(directory)))
            try:
                scene = api.request("GET", "/api/workbench/scene")[1]["building"]
                scene["meta"]["name"] = "Round trip"
                scene["floors"][1]["meta"]["name"] = "Upper edited"
                status, result = api.request("POST", "/api/workbench/scene/validate", {"scene": scene})
                self.assertEqual(status, 200, result)
                self.assertEqual(result["scene"], scene)
                scene["stair"]["width_m"] = 99
                self.assertEqual(api.request("POST", "/api/workbench/scene/validate", {"scene": scene})[0], 422)
                self.assertEqual(api.request("GET", "/api/workbench/runs")[1]["runs"], [])
            finally:
                api.close()

    def test_health_scene_and_static_shell_are_available(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "shell.sqlite3", dummy_model(Path(directory)))
            try:
                status, health = api.request("GET", "/api/health")
                self.assertEqual(status, 200)
                self.assertEqual(health["source"], "stddn")
                self.assertTrue(health["model_configured"])

                status, configuration = api.request("GET", "/api/workbench/scene")
                self.assertEqual(status, 200)
                self.assertEqual(configuration["source"], "stddn")
                self.assertEqual(configuration["building"]["version"], "crowdturb-building-1")
                self.assertEqual(len(configuration["building"]["floors"]), 2)

                status, _ = api.request("GET", "/api/projects")
                self.assertEqual(status, 404)
                status, _ = api.request("GET", "/api/review-runs")
                self.assertEqual(status, 404)
            finally:
                api.close()

    def test_non_building_scene_and_invalid_body_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "reject.sqlite3", dummy_model(Path(directory)))
            try:
                status, payload = api.request("POST", "/api/workbench/runs", {"scene": {"version": "single"}})
                self.assertEqual(status, 400)
                self.assertEqual(payload["error"]["code"], "unsupported_scene")
                status, _ = api.request("POST", "/api/workbench/runs", {"scene": None})
                self.assertEqual(status, 400)
            finally:
                api.close()

    def test_invalid_model_fails_the_run_with_a_readable_reason(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "failure.sqlite3", dummy_model(Path(directory)))
            try:
                _, configuration = api.request("GET", "/api/workbench/scene")
                status, payload = api.request("POST", "/api/workbench/runs", {"scene": configuration["building"]})
                self.assertEqual(status, 202)
                run = api.wait_for_run(payload["run"]["run_id"])
                self.assertEqual(run["status"], "failed")
                self.assertTrue(run["error"]["message"])
            finally:
                api.close()

    def test_missing_model_is_rejected_at_startup(self):
        with self.assertRaises(ValueError):
            ApiServer(database_path=":memory:", model_path=None)

    def test_legacy_single_floor_run_is_hidden_and_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "legacy.sqlite3"
            Store(database).save_run({
                "run_id": "preview-legacy", "kind": "workbench", "source": "stddn",
                "created_at": "2026-11-29T00:00:00.000Z", "updated_at": "2026-11-29T00:00:00.000Z",
                "status": "succeeded", "error": None, "scene_name": "单层展厅",
                "scene_revision": 1, "views": ["baseline"],
            }, {"scene": {"version": "single-floor"}, "views": {}})
            api = ApiServerHarness(database, dummy_model(Path(directory)))
            try:
                status, payload = api.request("GET", "/api/workbench/runs")
                self.assertEqual(status, 200)
                self.assertEqual(payload["runs"], [])
                status, payload = api.request("GET", "/api/workbench/runs/preview-legacy")
                self.assertEqual(status, 410)
                self.assertEqual(payload["error"]["code"], "legacy_run_removed")
            finally:
                api.close()

    def test_interrupted_run_is_marked_failed_on_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "restart.sqlite3"
            store = Store(database)
            store.save_run({
                "run_id": "preview-interrupted", "kind": "workbench", "source": "stddn",
                "created_at": "2026-11-30T00:00:00.000Z", "updated_at": "2026-11-30T00:00:00.000Z",
                "status": "running", "error": None, "scene_name": "双层展厅",
                "scene_revision": 1, "views": [],
            }, {"scene": {"version": "crowdturb-building-1"}, "views": {}})
            service = AppService(database, team_fixtures=TEAM, model_path=dummy_model(Path(directory)))
            try:
                record, _ = service.get_preview("preview-interrupted")
                self.assertEqual(record["status"], "failed")
                self.assertEqual(record["error"]["code"], "task_interrupted")
            finally:
                service.close()


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class OnnxWorkbenchTests(unittest.TestCase):
    def test_floor_parameter_evaluation_keeps_population_and_exposes_lazy_field(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "parameters.sqlite3", MODEL_PATH)
            try:
                scene = api.request("GET", "/api/workbench/scene")[1]["building"]
                scene["meta"]["revision"] = 7
                options = {"parameter": {"type": "passage_width", "floor_index": 0, "target_id": "P1"}, "max_runs": 2}
                status, queued = api.request("POST", "/api/workbench/runs", {"scene": scene, "optimization": options})
                self.assertEqual(status, 202, queued)
                self.assertEqual(queued["run"]["scene_revision"], 7)
                run = api.wait_for_run(queued["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                self.assertEqual(run["scene_revision"], 7)
                self.assertEqual(run["baseline_stair_width_m"], scene["stair"]["width_m"])
                self.assertGreater(len(run["views"]), 1)
                prefix = f"/api/workbench/runs/{run['run_id']}/views/"
                baseline = api.request("GET", prefix + "baseline/trajectory")[1]
                for view in run["views"]:
                    manifest = api.request("GET", prefix + view)[1]
                    trajectory = api.request("GET", manifest["artifacts"]["trajectory"])[1]
                    self.assertEqual(manifest["scene_revision"], 7)
                    self.assertEqual(trajectory["scene_revision"], 7)
                    field = api.request("GET", manifest["artifacts"]["field"])[1]
                    self.assertEqual(field["input_hash"], trajectory["input_hash"])
                    self.assertEqual(field["derived_from"], trajectory["result_id"])
                    self.assertEqual(trajectory["initial_state_hash"], baseline["initial_state_hash"])
                    if view != "baseline":
                        self.assertNotEqual(trajectory["walkable"], baseline["walkable"])
                self.assertEqual(run["comparison"]["policy"]["parameter"], options["parameter"])
            finally:
                api.close()

    def test_double_floor_run_produces_artifacts_and_a_stair_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "run.sqlite3", MODEL_PATH)
            try:
                _, configuration = api.request("GET", "/api/workbench/scene")
                building = configuration["building"]
                status, payload = api.request("POST", "/api/workbench/runs", {"scene": building})
                self.assertEqual(status, 202, payload)
                run = api.wait_for_run(payload["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                self.assertEqual(run["source"], "stddn")
                self.assertEqual(len(run["model_sha256"]), 64)
                self.assertIn("baseline", run["views"])
                candidate = run["comparison"]["candidates"][0]
                self.assertEqual(candidate["changes"][0]["stair_width_m"] > 0, True)

                prefix = f"/api/workbench/runs/{run['run_id']}/views/baseline"
                status, manifest = api.request("GET", prefix)
                self.assertEqual(status, 200)
                self.assertEqual(manifest["source"], "stddn")
                self.assertNotIn("route", manifest["artifacts"])
                trajectory = api.request("GET", manifest["artifacts"]["trajectory"])[1]
                self.assertEqual(trajectory["scene_id"], "workbench-building")
                self.assertEqual(trajectory["source"], "stddn")
                self.assertEqual(len(trajectory["model_sha256"]), 64)
            finally:
                api.close()

    def test_live_assigns_varied_destinations_and_uses_only_lower_exits(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "destinations.sqlite3", MODEL_PATH)
            try:
                _, configuration = api.request("GET", "/api/workbench/scene")
                # A random four-person sample need not contain two distinct labels.
                # Fix the route-allocation seed so this diversity regression is repeatable.
                with patch("apps.api.crowdturb.live_workbench.uuid4", return_value=UUID(int=0)):
                    status, session = api.request("POST", "/api/workbench/live", {
                        "scene": configuration["building"], "rates": [0, 0],
                    })
                self.assertEqual(status, 201, session)
                destinations = {agent.get("destination") for agent in session["frame"]["agents"]}
                self.assertGreaterEqual(len(destinations), 2)
                self.assertTrue(all(exit_item["exit_id"].startswith("F1-") for exit_item in session["layout"]["exits"]))
            finally:
                api.close()

    def test_live_session_advances_once_per_tick_and_retains_state_on_layout_edit(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "live.sqlite3", MODEL_PATH)
            try:
                _, configuration = api.request("GET", "/api/workbench/scene")
                scene = configuration["building"]
                status, session = api.request("POST", "/api/workbench/live", {"scene": scene, "rates": [0, 0]})
                self.assertEqual(status, 201, session)
                start = session["frame"]
                path = "/api/workbench/live/" + session["live_id"]
                command = {"version": session["version"], "step": start["step"]}
                status, advanced = api.request("POST", path + "/step", command)
                self.assertEqual(status, 200, advanced)
                self.assertEqual(advanced["frame"]["step"], 1)
                self.assertNotEqual(advanced["frame"]["agents"], start["agents"])
                self.assertEqual(api.request("POST", path + "/step", command)[1]["frame"], advanced["frame"])
                _, paused = api.request("POST", path + "/controls", {"running": False})
                command["step"] = 1
                self.assertFalse(paused["running"])
                self.assertEqual(api.request("POST", path + "/step", command)[1]["frame"], advanced["frame"])

                scene["stair"]["width_m"] = 2.5
                status, updated = api.request("POST", path + "/layout", {"version": paused["version"], "scene": scene})
                self.assertEqual(status, 200, updated)
                self.assertEqual(updated["frame"], advanced["frame"])
                self.assertEqual(updated["layout"]["building"]["stair"]["width_m"], 2.5)
                self.assertGreater(updated["layout_version"], session["layout_version"])
                scene["stair"]["width_m"] = 99
                status, invalid = api.request("POST", path + "/layout", {"version": updated["version"], "scene": scene})
                self.assertEqual(status, 422, invalid)
                self.assertEqual(api.request("GET", path)[1]["frame"], updated["frame"])

                _, reset = api.request("POST", path + "/controls", {"reset": True, "rates": [1, 0.8]})
                self.assertEqual(reset["frame"]["step"], 0)
                self.assertEqual(reset["frame"]["agents"], start["agents"])
                self.assertEqual(reset["rates"], [1, 0.8])
            finally:
                api.close()


if __name__ == "__main__":
    unittest.main()
