"""End-to-end checks for the double-floor workbench."""

from __future__ import annotations

from contextlib import ExitStack
from copy import deepcopy
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from io import BytesIO
from unittest.mock import patch
from uuid import UUID
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from PIL import Image, ImageDraw
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.server import ApiServer
from apps.api.crowdturb.archive_review import read_verified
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
            with urlopen(request, timeout=30) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def wait_for_run(self, run_id: str, timeout: float = 180) -> dict:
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
    def test_confirmed_building_survives_a_restart_and_failed_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "buildings.sqlite3"
            model = dummy_model(Path(directory))
            endpoint = "/api/workbench/scene/confirmed"
            api = ApiServerHarness(database, model)
            try:
                scene = api.request("GET", "/api/workbench/scene")[1]["building"]
                scene["floors"][1]["exits"] = []
                scene["floors"][1]["variable_parameters"] = []
                scene["stair"]["width_m"] = 2.5
                status, result = api.request("POST", endpoint, {"scene": scene})
                self.assertEqual(status, 201, result)
                saved = result["building"]
                self.assertEqual(saved["meta"]["revision"], 1)
                run_endpoint = "/api/workbench/runs"
                accepted, run = api.request("POST", run_endpoint, {"scene": saved})
                self.assertEqual(accepted, 202)
                self.assertEqual(run["run"]["confirmed_scene_revision"], 1)
                changed = {**saved, "stair": {**saved["stair"], "width_m": 3}}
                accepted, run = api.request("POST", run_endpoint, {"scene": changed})
                self.assertEqual(accepted, 202)
                self.assertNotIn("confirmed_scene_revision", run["run"])
                scene["floors"][1]["geometry"]["walls"] = [[0, 13.75, 48, 13.75]]
                status, failure = api.request("POST", endpoint, {"scene": scene})
                self.assertEqual(status, 422, failure)
                self.assertIn("无法到达任何楼梯", failure["error"]["message"])
                scene["floors"][1]["geometry"]["walls"] = []
                scene["stair"]["width_m"] = 99
                self.assertEqual(api.request("POST", endpoint, {"scene": scene})[0], 422)
                scene["stair"]["width_m"] = 2.5
                scene["floors"][0]["exits"] = []
                scene["floors"][0]["variable_parameters"] = []
                status, failure = api.request("POST", endpoint, {"scene": scene})
                self.assertEqual(status, 422)
                self.assertIn("一楼", failure["error"]["message"])
            finally:
                api.close()
            restarted = ApiServerHarness(database, model)
            try:
                self.assertEqual(restarted.request("GET", endpoint), (200, {"building": saved}))
                self.assertEqual(restarted.request("GET", endpoint + "/1"), (200, {"building": saved}))
            finally:
                restarted.close()

    def test_floorplan_upload_persists_original_by_floor_and_preserves_it_on_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "floorplans.sqlite3"
            model = dummy_model(Path(directory))
            endpoint = "/api/workbench/floorplans"
            original = BytesIO()
            with Image.new("RGB", (1200, 600), "white") as image:
                draw = ImageDraw.Draw(image)
                draw.line((100, 150, 1000, 150), fill="black", width=7)
                draw.line((115, 200, 115, 500), fill="black", width=7)
                image.save(original, "PNG")
            content = original.getvalue()
            api = ApiServerHarness(database, model)
            try:
                url = api.url + endpoint + "?floor=1&filename=upper.png"
                with urlopen(Request(url, data=content, method="POST"), timeout=5) as response:
                    self.assertEqual(response.status, 201)
                    record = json.load(response)["image"]
                self.assertEqual(record["floor_index"], 1)
                self.assertEqual((record["width_px"], record["height_px"]), (1200, 600))
                if (TEAM / "apps/web/scene-config/schema/floorplan_draft.schema.json").is_file():
                    draft = {
                        "format": "crowdturb.floorplan-draft.v1", "objects": [],
                        "source": {"image_name": "upper.png", "image_width_px": 1200, "image_height_px": 600},
                    }
                    draft_endpoint = endpoint + "/" + record["image_id"] + "/draft"
                    self.assertEqual(api.request("POST", draft_endpoint, draft)[0], 201)
                    draft["source"]["image_width_px"] = 1201
                    self.assertEqual(api.request("POST", draft_endpoint, draft)[0], 422)
                    status, result = api.request("GET", draft_endpoint)
                    self.assertEqual(status, 200)
                    self.assertEqual(result["source"], "imported")
                    self.assertEqual(result["draft"]["source"]["image_sha256"], record["image_sha256"])
                    parse_endpoint = endpoint + "/" + record["image_id"] + "/parse"
                    status, result = api.request("POST", parse_endpoint, {})
                    self.assertEqual(status, 202, result)
                    self.assertEqual(result["job"]["status"], "queued")
                    deadline = time.monotonic() + 5
                    while time.monotonic() < deadline:
                        job = api.request("GET", parse_endpoint)[1]["job"]
                        if job["status"] not in ("queued", "running"):
                            break
                        time.sleep(0.05)
                    self.assertEqual(job["status"], "succeeded", job)
                    walls = job["draft"]["objects"]
                    self.assertEqual(len(walls), 2)
                    self.assertTrue(all(w["type"] == "wall" and w["needs_review"] for w in walls))
                    self.assertAlmostEqual(walls[0]["points"][0][1], 150, delta=1)
                    self.assertAlmostEqual(walls[1]["points"][0][0], 115, delta=1)
                    self.assertEqual(api.request("GET", draft_endpoint)[1]["draft"]["objects"], [])
                    scene = api.request("GET", "/api/workbench/scene")[1]["building"]
                    scene["floorplan_hashes"] = [None, record["image_sha256"]]
                    scene["floors"][1]["meta"]["floorplan"] = {
                        "format": "crowdturb.floorplan-image.v1",
                        **{key: record[key] for key in ("file_name", "width_px", "height_px", "size_bytes", "media_type")},
                        "calibration": {
                            "point_a_px": [10, 500], "point_b_px": [410, 500],
                            "real_distance_m": 10, "pixels_per_meter": 40, "origin_px": [0, 600],
                            "rotation_deg": 0, "width_px": 1200, "height_px": 600,
                        },
                    }
                    confirmed_endpoint = "/api/workbench/scene/confirmed"
                    status, result = api.request("POST", confirmed_endpoint, {"scene": scene})
                    self.assertEqual(status, 201, result)
                    snapshot = result["building"]["floorplan_sources"][0]
                    self.assertEqual(snapshot["image"], record)
                    self.assertEqual(snapshot["available_drafts"]["detected"], job)
                    draft["source"]["image_width_px"] = 1200
                    draft["notes"] = ["Replacement draft after this revision was confirmed."]
                    self.assertEqual(api.request("POST", draft_endpoint, draft)[0], 201)
                    historical = api.request("GET", confirmed_endpoint + "/1")[1]["building"]
                    self.assertEqual(historical["floorplan_sources"], [snapshot])
                with self.assertRaises(HTTPError) as rejected:
                    urlopen(Request(url, data=b"not a plan", method="POST"), timeout=5)
                with rejected.exception as error:
                    self.assertEqual(error.code, 422)
            finally:
                api.close()
            restarted = ApiServerHarness(database, model)
            try:
                self.assertEqual(restarted.request("GET", endpoint), (200, {"images": [record]}))
                if (TEAM / "apps/web/scene-config/schema/floorplan_draft.schema.json").is_file():
                    self.assertEqual(restarted.request("GET", parse_endpoint)[1]["job"], job)
                with urlopen(restarted.url + record["original_url"], timeout=5) as response:
                    self.assertEqual(response.headers.get_content_type(), "image/png")
                    self.assertEqual(response.read(), content)
            finally:
                restarted.close()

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

    def test_api_serves_scene_without_legacy_pages(self):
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

                for path in ("/", "/workbench", "/workbench.js", "/viewer/index.html", "/editor/index.html"):
                    with self.subTest(path=path):
                        self.assertEqual(api.request("GET", path)[0], 404)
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
    def test_batch_layout_comparison_combination_search_and_paired_diagnostics(self):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as cleanup:
            api = ApiServerHarness(Path(directory) / "joint-layouts.sqlite3", MODEL_PATH)
            cleanup.callback(api.close)
            runs = "/api/workbench/runs"
            confirmed = "/api/workbench/scene/confirmed"
            source = api.request("GET", "/api/workbench/scene")[1]["building"]
            for floor in source["floors"]:
                floor["params"]["T"] = 3.2
                floor["crowd"]["zones"] = floor["crowd"]["zones"][1:2]
                floor["crowd"]["zones"][0]["count"] = 3

            revisions = []
            for stair_width, passage_width in ((1.4, 6), (2.8, 8)):
                candidate = deepcopy(source)
                candidate["stair"]["width_m"] = stair_width
                candidate["floors"][0]["geometry"]["passages"][0]["width"] = passage_width
                declaration = next(item for item in candidate["floors"][0]["variable_parameters"]
                                   if item["type"] == "passage_width")
                declaration.update(current_value=passage_width, scene_diff=[{"passage_id": "P1", "width": passage_width}])
                status, body = api.request("POST", confirmed, {"scene": candidate})
                self.assertEqual(status, 201, body)
                revisions.append(body["building"]["meta"]["revision"])

            def complete(endpoint, payload):
                status, body = api.request("POST", endpoint, payload)
                self.assertEqual(status, 202, body)
                run = api.wait_for_run(body["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                return run

            batches = []
            for shift in (0, 0.8, 1.6):
                scene = deepcopy(source)
                for point in scene["floors"][0]["crowd"]["zones"][0]["polygon"]:
                    point[0] += shift
                baseline = complete(runs, {"scene": scene, "baseline_only": True})
                compare = f"{runs}/{baseline['run_id']}/compare"
                self.assertEqual(api.request("POST", compare, {"candidate_revisions": [revisions[0]] * 2})[0], 400)
                batch = complete(compare, {"candidate_revisions": revisions})
                self.assertEqual(batch["views"], ["baseline", "V0001", "V0002"], batch)
                self.assertEqual([row["candidate_revision"] for row in batch["comparison"]["candidates"]], revisions)
                batches.append(batch["run_id"])
            status, report = api.request("POST", "/api/workbench/paired-review", {"run_ids": batches})
            self.assertEqual(status, 200, report)
            self.assertEqual((report["parameter"]["type"], report["minimum_starts"], report["time_margin_s"]), ("layout", 3, 1))
            self.assertEqual([row["matched_starts"] for row in report["candidates"]], [3, 3])
            self.assertEqual(len({group["initial_state_hash"] for group in report["groups"]}), 3)

            options = {"combination": [{"type": "stair_width"}, {"type": "passage_width", "floor_index": 0, "target_id": "P1"}],
                       "max_runs": 2}
            combination = complete(compare, {"optimization": options})
            evaluated = [row for row in combination["comparison"]["candidates"] if row["metrics"] is not None]
            self.assertEqual(len(evaluated), 2, combination)
            self.assertTrue(all(row["geometry_key"] and len(row["changes"]) == 2 for row in evaluated))
            self.assertTrue(any(row["metrics"] is None for row in combination["comparison"]["candidates"]))
            for run_id in (batches[0], combination["run_id"]):
                status, match = api.request("GET", f"{runs}/{run_id}/recommendation")
                self.assertEqual(status, 200, match)
                status, saved = api.request("GET", f"{runs}/{run_id}")
                self.assertEqual(status, 200, saved)
                self.assertEqual(saved["run"]["comparison"]["recommendation"], match["recommendation"])
                with urlopen(f"{api.url}{runs}/{run_id}/archive", timeout=15) as response:
                    zip_bytes = response.read()
                manifest, verified, comparison = read_verified(BytesIO(zip_bytes))
                self.assertEqual(manifest["run"]["run_id"], run_id)
                self.assertEqual(len(verified), 3)
                self.assertEqual(comparison["recommendation"], match["recommendation"])
                request = Request(f"{api.url}/api/workbench/archives/inspect", data=zip_bytes, method="POST",
                                  headers={"Content-Type": "application/zip"})
                with urlopen(request, timeout=15) as response:
                    self.assertEqual(json.load(response)["recommendation"], match["recommendation"])

            status, diagnostics = api.request("GET", f"{runs}/{batches[0]}/views/V0001/diagnostics")
            self.assertEqual(status, 200, diagnostics)
            schema = json.loads((ROOT / "contracts/crowd-diagnostics.schema.json").read_text(encoding="utf-8"))
            Draft202012Validator(schema).validate(diagnostics)
            self.assertEqual(len(diagnostics["people"]), diagnostics["population"])
            self.assertTrue(any(region["area"] == "一层通道 P1" for region in diagnostics["regions"]))

            # A local replay record may have full native views and no editable copies.
            store = api.server.service.store
            record, artifacts = store.get_run(batches[0])
            archived_id = "saved-layout-history"
            artifacts["editable_scenes"] = {}
            del artifacts["views"]["V0002"]["layout"]
            store.save_run({**record, "run_id": archived_id, "applicable_candidates": []}, artifacts)
            path = f"{runs}/{archived_id}"
            status, historical = api.request("GET", path)
            self.assertEqual(status, 200, historical)
            self.assertEqual(historical["run"]["applicable_candidates"], ["V0001"])
            status, applied = api.request("POST", path + "/views/V0001/apply", {})
            self.assertEqual(status, 201, applied)
            self.assertEqual(applied["building"]["applied_from"], {"run_id": archived_id, "candidate_id": "V0001"})
            self.assertEqual(applied["building"]["floors"][0]["geometry"]["passages"][0]["width"], 6)
            self.assertEqual(api.request("POST", path + "/views/V0002/apply", {})[0], 409)
            self.assertEqual(store.get_run(archived_id)[0]["applicable_candidates"], [])

            # The view still names the right feature, but its original input identity has changed.
            bad_id = "saved-layout-wrong-input"
            geometry = artifacts["views"]["V0001"]["layout"]["floors"][0]["geometry"]
            geometry["passages"][0]["center"][1] += 0.3
            store.save_run({**record, "run_id": bad_id, "applicable_candidates": []}, artifacts)
            status, rejected = api.request("POST", f"{runs}/{bad_id}/views/V0001/apply", {})
            self.assertEqual(status, 422, rejected)
            self.assertEqual(store.latest_confirmed_building(), applied["building"])

    def test_floor_parameter_evaluation_keeps_population_and_exposes_lazy_field(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "parameters.sqlite3", MODEL_PATH)
            try:
                scene = api.request("GET", "/api/workbench/scene")[1]["building"]
                self.assertEqual([floor["params"]["T"] for floor in scene["floors"]], [66, 66])
                scene["meta"]["revision"] = 7
                baseline_passage_width = scene["floors"][0]["geometry"]["passages"][0]["width"]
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
                status, summary = api.request("GET", f"/api/workbench/runs/{run['run_id']}/exit-times")
                self.assertEqual(status, 200)
                self.assertEqual(set(summary["completion_s"]), set(run["views"]))
                for view in run["views"]:
                    manifest = api.request("GET", prefix + view)[1]
                    trajectory = api.request("GET", manifest["artifacts"]["trajectory"])[1]
                    self.assertEqual(manifest["scene_revision"], 7)
                    self.assertEqual(trajectory["scene_revision"], 7)
                    exits = trajectory["exit_events"]
                    expected = max(event["time_s"] for event in exits) if exits and not trajectory["frames"][-1]["agents"] else None
                    self.assertEqual(summary["completion_s"][view], expected)
                    status, field = api.request("GET", manifest["artifacts"]["field"])
                    self.assertEqual(status, 200)
                    self.assertEqual(len(field["frames"]), len(trajectory["frames"]))
                    self.assertEqual(field["input_hash"], trajectory["input_hash"])
                    self.assertEqual(field["derived_from"], trajectory["result_id"])
                    self.assertEqual(trajectory["initial_state_hash"], baseline["initial_state_hash"])
                    if view != "baseline":
                        self.assertNotEqual(trajectory["walkable"], baseline["walkable"])
                self.assertEqual(run["comparison"]["policy"]["parameter"], options["parameter"])
                chosen = next(item for item in run["comparison"]["candidates"]
                              if item["candidate_id"] in run["applicable_candidates"])
                status, applied = api.request("POST", prefix + chosen["candidate_id"] + "/apply", {})
                self.assertEqual(status, 201, applied)
                version = applied["building"]
                self.assertEqual(version["applied_from"], {
                    "run_id": run["run_id"], "candidate_id": chosen["candidate_id"],
                })
                change = chosen["changes"][0]
                passage = next(item for item in version["floors"][0]["geometry"]["passages"]
                               if item["id"] == change["passage_id"])
                self.assertEqual(passage["width"], change["width"])
                saved_path = f"/api/workbench/scene/confirmed/{version['meta']['revision']}"
                self.assertEqual(api.request("GET", saved_path), (200, applied))
                self.assertEqual(api.request("POST", prefix + "baseline/apply", {})[0], 409)
                historical = api.request("GET", f"/api/workbench/runs/{run['run_id']}")[1]["scene"]
                self.assertEqual(historical["floors"][0]["geometry"]["passages"][0]["width"], baseline_passage_width)
            finally:
                api.close()

    def test_double_floor_run_produces_artifacts_and_a_stair_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            api = ApiServerHarness(Path(directory) / "run.sqlite3", MODEL_PATH)
            try:
                _, configuration = api.request("GET", "/api/workbench/scene")
                building = configuration["building"]
                building["floors"][1]["exits"] = []
                building["floors"][1]["variable_parameters"] = []
                building["stair"]["width_m"] = 2.5
                options = {"max_runs": 2, "limits": {"exit_expansion_m": 1, "passage_added_area_m2": 8,
                           "facility_move_m": 14, "facility_rotation_deg": 0, "stair_expansion_m": 1.2}}
                store = api.server.service.store
                update = store.update_run
                progress = []

                def capture(record, artifacts=None):
                    progress.append(record.get("progress"))
                    update(record, artifacts)

                with patch.object(store, "update_run", side_effect=capture):
                    status, payload = api.request("POST", "/api/workbench/runs", {"scene": building, "optimization": options})
                    self.assertEqual(status, 202, payload)
                    run = api.wait_for_run(payload["run"]["run_id"])
                self.assertEqual(run["status"], "succeeded", run)
                stages = [item["stage"] for item in progress if item]
                self.assertEqual(stages[:3], ["preparing", "baseline", "planning"])
                self.assertIn("comparing", stages)
                started = [item["active_candidate"] for item in progress if item and item.get("active_candidate")]
                self.assertEqual(len(started), 2)
                self.assertEqual(run["progress"]["stage"], "complete")
                self.assertEqual(run["progress"]["attempts"], 2)
                self.assertIn("over_budget", [item["status"] for item in run["progress"]["candidates"]])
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
                configuration["building"]["floors"][1]["exits"] = []
                configuration["building"]["floors"][1]["variable_parameters"] = []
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
