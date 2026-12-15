"""HTTP archive boundary and real saved-layout comparisons on isolated stores."""
import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch
from urllib.request import urlopen
from zipfile import ZipFile

from apps.api.crowdturb.run_archive import ArchiveError, FORMAT, write_archive
from test_candidate_integration import upper_scene
from test_system_api import ApiServerHarness, MODEL_PATH, dummy_model

ROOT = "/api/workbench/runs"


def unpack(content):
    with ZipFile(io.BytesIO(content)) as z:
        manifest = json.loads(z.read("manifest.json"))
        files = {name: z.read(name) for name in z.namelist() if name != "manifest.json"}
    return manifest, files


def passage_case():
    scene = upper_scene()
    for floor in scene["floors"]:
        floor["geometry"]["resolution"] = 0.6
    scene["stair"]["lower_y_m"] = 5.0
    lower = scene["floors"][0]
    lower["geometry"]["passages"][0].update(width=1.2, envelope_width=2.0, width_limits=[1.2, 2.0])
    param = next(p for p in lower["variable_parameters"] if p["type"] == "passage_width")
    param.update(current_value=1.2, allowed_range=[1.2, 2.0])
    param["scene_diff"][0]["width"] = 1.2
    return scene


class ArchiveBoundaryTests(unittest.TestCase):
    def test_no_attachment_for_unfinished_legacy_missing_or_invalid_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            with closing(ApiServerHarness(path / "test.sqlite3", dummy_model(path))) as api:
                store = api.server.service.store
                self.assertEqual(api.request("GET", ROOT + "/unknown/archive")[0], 404)
                for status, source, expected in [
                    ("queued", "stddn", 409), ("running", "stddn", 409), ("failed", "stddn", 409),
                    ("succeeded", "mock", 409), ("succeeded", "stddn", 422)
                ]:
                    rid = status + "-" + source
                    record = {"run_id": rid, "status": status, "source": source, "created_at": "2026-12-15"}
                    store.save_run(record, {"scene": upper_scene(), "views": {}})
                    code, err = api.request("GET", f"{ROOT}/{rid}/archive")
                    self.assertEqual(code, expected, err)
                    self.assertTrue(err["error"]["message"])
                store.save_run({"run_id": "single", "created_at": "2026-12-15"}, {"scene": {"version": "0.3"}})
                self.assertEqual(api.request("GET", ROOT + "/single/archive")[0], 410)
                with patch.object(store, "get_run", side_effect=sqlite3.OperationalError("local path")):
                    status, body = api.request("GET", ROOT + "/test/archive")
                    self.assertEqual(status, 503)
                    self.assertNotIn("local path", str(body))

    def test_storage_failure_never_returns_accepted_task(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            with closing(ApiServerHarness(path / "fail.sqlite3", dummy_model(path))) as api:
                with patch.object(api.server.service.store, "save_run", side_effect=sqlite3.OperationalError):
                    status, response = api.request("POST", ROOT, {"scene": upper_scene(), "baseline_only": True})
                    self.assertEqual(status, 503, response)
                    self.assertEqual(response["error"]["code"], "run_storage_unavailable")
                self.assertEqual(api.request("GET", ROOT)[1]["runs"], [])

    def test_status_write_failure_keeps_reason_and_no_successful_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            with closing(ApiServerHarness(path / "fail.sqlite3", dummy_model(path))) as api:
                store = api.server.service.store
                original = store.update_run

                def fail_while_running(record, artifacts=None):
                    if record["status"] == "running":
                        raise sqlite3.OperationalError("disk full")
                    return original(record, artifacts)

                with patch.object(store, "update_run", side_effect=fail_while_running):
                    status, data = api.request("POST", ROOT, {"scene": upper_scene(), "baseline_only": True})
                    self.assertEqual(status, 202, data)
                    rid = data["run"]["run_id"]
                    failed = api.wait_for_run(rid)
                    self.assertEqual(failed["status"], "failed")
                    self.assertEqual(failed["error"]["code"], "run_storage_unavailable")
                    self.assertEqual(api.request("GET", f"{ROOT}/{rid}/archive")[0], 409)


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class RealRunArchiveTests(unittest.TestCase):
    def test_same_revision_passage_candidate_keeps_its_own_geometry(self):
        # Synthetic four-person fixture. Only the widths and grid pitch mirror the issue.
        with tempfile.TemporaryDirectory() as tmp:
            with closing(ApiServerHarness(Path(tmp) / "passage.sqlite3", MODEL_PATH)) as api:
                optimization = {"parameter": {"type": "passage_width", "target_id": "P1", "floor_index": 0},
                                "target_value": 2.0}

                def compute():
                    code, data = api.request("POST", ROOT, {"scene": passage_case(), "optimization": optimization})
                    self.assertEqual(code, 202, data)
                    rid = data["run"]["run_id"]
                    record = api.wait_for_run(rid)
                    self.assertEqual(record["status"], "succeeded", record)
                    with urlopen(f"{api.url}{ROOT}/{rid}/archive", timeout=20) as response:
                        return unpack(response.read())

                manifest, files = compute()
                repeat, repeated_files = compute()
                rid = manifest["run"]["run_id"]
                self.assertNotEqual(rid, repeat["run"]["run_id"])
                self.assertEqual(manifest["views"], repeat["views"])
                self.assertEqual(files, repeated_files)  # Exact same-machine replay, excluding execution metadata.
                base, candidate = (manifest["views"][key] for key in ("baseline", "D0001"))
                self.assertEqual(base["scene_revision"], candidate["scene_revision"])
                self.assertEqual(base["initial_state_hash"], candidate["initial_state_hash"])
                self.assertNotEqual(base["input_hash"], candidate["input_hash"])
                for key, width in (("baseline", 1.2), ("D0001", 2.0)):
                    scene = json.loads(files[f"views/{key}/scene.json"])
                    geometry = scene["floors"][0]["geometry"]
                    self.assertEqual(geometry["resolution"], 0.6)
                    passage = geometry["passages"][0]
                    self.assertEqual((passage["id"], passage["width"], passage["envelope_width"]), ("P1", width, 2.0))
                record, artifacts = api.server.service.store.get_run(rid)
                artifacts["editable_scenes"]["D0001"] = artifacts["scene"]
                with self.assertRaisesRegex(ArchiveError, "候选构件"):
                    write_archive(io.BytesIO(), rid, record, artifacts)

    def test_archive_reuses_correct_baseline_after_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "versions.sqlite3"
            with closing(ApiServerHarness(db, MODEL_PATH)) as api:
                def save(scene):
                    code, data = api.request("POST", "/api/workbench/scene/confirmed", {"scene": scene})
                    self.assertEqual(code, 201, data)
                    return data["building"]

                def run(path, payload):
                    code, data = api.request("POST", path, payload)
                    self.assertEqual(code, 202, data)
                    result = api.wait_for_run(data["run"]["run_id"])
                    self.assertEqual(result["status"], "succeeded", result)
                    return result["run_id"]

                original = save(upper_scene())
                base_id = run(ROOT, {"scene": original, "baseline_only": True})
                changed = deepcopy(original)
                changed["stair"]["width_m"] = 3
                candidate = save(changed)
                rid = run(f"{ROOT}/{base_id}/compare", {"candidate_revision": candidate["meta"]["revision"]})
                changed["stair"]["width_m"] = 4
                save(changed)
                before = api.server.service.store.get_run(rid)

            with closing(ApiServerHarness(db, MODEL_PATH)) as api:
                url = f"{api.url}{ROOT}/{rid}/archive"
                with urlopen(url, timeout=20) as res:
                    self.assertEqual(res.headers.get_content_type(), "application/zip")
                    self.assertEqual(res.headers.get_filename(), f"crowdturb-{rid}.zip")
                    self.assertEqual(res.headers.get("Cache-Control"), "no-store")
                    content = res.read()
                    self.assertEqual(len(content), int(res.headers["Content-Length"]))
                manifest, files = unpack(content)
                self.assertEqual(manifest["format"], FORMAT)
                self.assertEqual(manifest["run"]["baseline_run_id"], base_id)
                self.assertEqual(manifest["execution"]["run_id"], rid)
                self.assertEqual(manifest["baseline_execution"]["run_id"], base_id)
                self.assertEqual(len(manifest["execution"]["source_sha256"]), 64)
                self.assertNotIn(str(db), str(manifest))
                self.assertEqual(set(manifest["views"]), {"baseline", "V0001"})
                self.assertEqual(set(files), set(manifest["files"]))
                for name, raw in files.items():
                    self.assertEqual(manifest["files"][name], {"bytes": len(raw), "sha256": sha256(raw).hexdigest()})
                self.assertEqual(json.loads(files["comparison.json"]), before[0]["comparison"])
                for key, scene in (("baseline", original), ("V0001", candidate)):
                    prefix = f"views/{key}/"
                    expected = {k: v for k, v in scene.items() if k != "floorplan_sources"}
                    self.assertEqual(json.loads(files[prefix + "scene.json"]), expected)
                    archived = before[1]["views"][key]
                    for name, data in (("trajectory", "trajectory"), ("analysis", "analysis"), ("grid-scene", "scene")):
                        self.assertEqual(json.loads(files[prefix + name + ".json"]), archived[data])
                self.assertEqual(before, api.server.service.store.get_run(rid))
                with urlopen(f"{api.url}{ROOT}/{base_id}/archive", timeout=20) as res:
                    base, raw = unpack(res.read())
                self.assertNotIn("comparison.json", raw)
                self.assertEqual(base["execution"], manifest["baseline_execution"])
                self.assertEqual(raw["views/baseline/trajectory.json"], files["views/baseline/trajectory.json"])
                self.check_old_and_damaged(*before)

    def check_old_and_damaged(self, record, artifacts):
        old = deepcopy(artifacts)
        old.pop("execution")
        old.pop("baseline_execution")
        old["views"]["V0001"].pop("layout")
        old["editable_scenes"] = {}
        old["scene"]["floors"][0]["meta"]["floorplan"] = {"data_url": "preview-data", "calibration": {}}
        buf = io.BytesIO()
        write_archive(buf, record["run_id"], record, old)
        manifest, files = unpack(buf.read())
        self.assertIsNone(manifest["execution"])
        self.assertIsNone(manifest["baseline_execution"])
        self.assertNotIn("views/V0001/scene.json", files)
        self.assertFalse(manifest["views"]["V0001"]["native_scene"])
        self.assertNotIn(b"preview-data", files["views/baseline/scene.json"])
        self.assertEqual(old["scene"]["floors"][0]["meta"]["floorplan"]["data_url"], "preview-data")
        for damage in ("revision", "input", "agent", "analysis", "view", "stairs", "exit"):
            with self.subTest(damage=damage):
                bad = deepcopy(artifacts)
                v = bad["views"]["V0001"]
                if damage == "revision":
                    v["layout"]["meta"]["revision"] = 999
                elif damage == "input":
                    v["scene"]["provenance"]["input_hash"] = "0" * 64
                elif damage == "agent":
                    v["trajectory"]["frames"][1]["agents"].pop()
                elif damage == "analysis":
                    v["analysis"]["metrics"]["remaining_at_end"]["value"] = 50
                elif damage == "stairs":
                    bad["scene"]["stair"]["width_m"] += 0.1
                elif damage == "exit":
                    bad["scene"]["floors"][0]["exits"][0]["width"] += 0.1
                else:
                    del bad["views"]["V0001"]
                with self.assertRaises(ArchiveError):
                    write_archive(io.BytesIO(), record["run_id"], record, bad)
