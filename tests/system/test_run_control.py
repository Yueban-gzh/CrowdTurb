"""E service lifecycle. Subprocess tests exercise cancellation, not solver accuracy."""
from __future__ import annotations

import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from test_candidate_integration import upper_scene
from test_system_api import ApiServerHarness, MODEL_PATH, ROOT, dummy_model
from apps.api.crowdturb.service import AppService, utc_now
from apps.api.crowdturb.store import DatabaseInUse, database_lease
from apps.api.crowdturb.workbench import _run_reporting_worker

RUNS = "/api/workbench/runs"


def fixture(key, **fields):
    return {"run_id": key, "kind": "workbench", "status": "failed", "source": "stddn",
            "scene_version": "crowdturb-building-1", "created_at": utc_now(), "updated_at": utc_now(),
            "views": [], "error": None, **fields}


class DatabaseLeaseTests(unittest.TestCase):
    def test_exclusive_across_processes_without_blocking_readers_or_other_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "runs.sqlite3"
            with closing(AppService(db)) as owner, closing(AppService(db.with_name("other.sqlite3"))):
                owner.store.save_run(fixture("active", status="running"), {"scene": upper_scene()})
                with self.assertRaises(DatabaseInUse):
                    AppService(db.parent / "unused" / ".." / db.name)
                conflict = subprocess.run(
                    [sys.executable, "-m", "apps.api.crowdturb", "--db", str(db),
                     "--onnx-model", str(dummy_model(Path(tmp))), "--port", "0"],
                    cwd=ROOT, timeout=15, capture_output=True, env=self.utf8_env())
                self.assertEqual(conflict.returncode, 73, conflict.stderr)
                self.assertIn("另一工作台", conflict.stderr.decode("utf-8"))
                with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as reader:
                    row = reader.execute("SELECT json_extract(record_json,'$.status') FROM review_runs").fetchone()
                    self.assertEqual(row, ("running",))
            with closing(AppService(db)) as restarted:
                self.assertEqual(restarted.get_preview("active")[0]["error"]["code"], "task_interrupted")

    @staticmethod
    def utf8_env():
        import os
        return {**os.environ, "PYTHONUTF8": "1"}

    def test_abrupt_exit_releases_lock_and_real_startup_failure_does_not_leak_lease(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "crash.sqlite3"
            process = subprocess.run([sys.executable, "-c",
                                      "import os,sys; from apps.api.crowdturb.service import AppService; "
                                      "service=AppService(sys.argv[1]); os._exit(7)", str(db)],
                                     cwd=ROOT, timeout=15)
            self.assertEqual(process.returncode, 7)
            with patch.object(AppService, "_recover_interrupted_runs", side_effect=sqlite3.OperationalError):
                with self.assertRaises(sqlite3.OperationalError):
                    AppService(db)
            with closing(database_lease(db)):
                with self.assertRaises(DatabaseInUse):
                    AppService(db)
            with closing(AppService(db)) as service:
                self.assertEqual(service.list_previews(), [])


class RunControlTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.db = self.folder / "runs.sqlite3"
        self.api = ApiServerHarness(self.db, dummy_model(self.folder))
        self.addCleanup(self.api.close)
        self.service = self.api.server.service

    def post(self, path, expected=202, **payload):
        status, response = self.api.request("POST", RUNS + path, payload)
        self.assertEqual(status, expected, response)
        return response.get("run") or response["error"]

    def test_cancel_queued_and_running_stop_subprocess_retry_preserves_input(self):
        marker = self.folder / "started"
        stopped = threading.Event()

        def blocking_worker(*args, on_progress, cancel_event, **kwargs):
            command = [sys.executable, "-c",
                       "import pathlib,sys,time; pathlib.Path(sys.argv[1]).touch(); time.sleep(20)", str(marker)]
            try:
                _run_reporting_worker(command, "{}", 30, on_progress, cancel_event)
            finally:
                stopped.set()

        # A real subprocess sends no progress at all. It must still be reaped.
        with patch("apps.api.crowdturb.service.run_preview", side_effect=blocking_worker) as worker:
            first = self.post("", scene=upper_scene(), baseline_only=True)["run_id"]
            deadline = time.monotonic() + 6
            while not marker.exists() and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertTrue(marker.exists())
            running = self.service.get_preview(first)[0]
            self.assertIn("started_at", running)
            self.assertGreaterEqual(running["elapsed_s"], 0)
            self.assertEqual(self.post(f"/{first}/retry", 409)["code"], "retry_unavailable")
            options = {"max_runs": 2}
            key = self.post("", scene=upper_scene(), optimization=options)["run_id"]
            self.assertEqual(self.service.get_preview(key)[0]["status"], "queued")
            cancelled = self.post(f"/{key}/cancel", 200)
            self.assertEqual(cancelled["status"], "failed")
            self.assertEqual(cancelled["error"]["code"], "task_cancelled")
            self.assertEqual(self.post(f"/{key}/cancel", 200), cancelled)
            self.assertEqual(self.post(f"/{key}/retry", 400, baseline_only=True)["code"], "unexpected_fields")
            retry = self.post(f"/{key}/retry")
            self.assertNotEqual(retry["run_id"], key)
            self.assertEqual(retry["retry_of"], key)
            self.assertEqual(retry["optimization"], options)
            self.assertEqual(self.service.get_preview(key)[1]["scene"],
                             self.service.get_preview(retry["run_id"])[1]["scene"])
            self.assertEqual(self.post(f"/{key}/retry", 409)["code"], "retry_active")
            self.post("/" + retry["run_id"] + "/cancel", 200)
            self.assertEqual(self.service.get_preview(key)[0], cancelled)
            with patch.object(self.service.store, "update_run", side_effect=sqlite3.OperationalError):
                self.assertEqual(self.post(f"/{first}/cancel", 503)["code"], "run_storage_unavailable")
            self.assertEqual(self.service.get_preview(first)[0]["status"], "running")
            self.assertFalse(stopped.is_set())
            self.post(f"/{first}/cancel", 200)
            self.assertTrue(stopped.wait(5), "A cancelled worker blocked the executor")
            self.service.executor.submit(lambda: None).result(3)
            self.assertEqual(worker.call_count, 1)
            self.assertEqual(self.service.get_preview(first)[0]["error"]["code"], "task_cancelled")
            self.assertEqual(self.api.request("GET", f"{RUNS}/{first}/archive")[0], 409)

    def test_late_progress_and_failure_do_not_replace_a_cancellation(self):
        entered = threading.Event()

        def late_failure(*args, on_progress, cancel_event, **kwargs):
            entered.set()
            cancel_event.wait(4)
            on_progress({"stage": "complete"})
            raise ValueError("late failure")

        with patch("apps.api.crowdturb.service.run_preview", side_effect=late_failure):
            key = self.post("", scene=upper_scene(), baseline_only=True)["run_id"]
            self.assertTrue(entered.wait(3))
            cancelled = self.post(f"/{key}/cancel", 200)
            self.service.executor.submit(lambda: None).result(4)
            self.assertEqual(self.service.get_preview(key)[0], cancelled)

    def test_missing_sources_and_ambiguous_legacy_inputs_are_not_retried(self):
        self.assertEqual(self.post("/absent/cancel", 404)["code"], "preview_not_found")
        for key, fields in [
            ("legacy", {}), ("dangling", {"baseline_run_id": "absent", "candidate_revision": 12}),
            ("orphan", {"candidate_revision": 2}), ("completed", {"status": "succeeded"}),
            ("mock", {"source": "mock", "baseline_only": True}),
        ]:
            self.service.store.save_run(fixture(key, **fields), {"scene": upper_scene(), "views": {}})
            self.assertEqual(self.post(f"/{key}/retry", 409)["code"], "retry_unavailable")
            self.assertEqual(self.post(f"/{key}/cancel", 409)["code"], "run_not_active")
        self.assertEqual(len(self.service.list_previews()), 5)


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN model")
class RealRetryTests(unittest.TestCase):
    def test_failed_run_can_be_retried_after_restart_with_valid_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "comparison.sqlite3"
            with closing(ApiServerHarness(db, dummy_model(Path(tmp)))) as api:
                code, response = api.request("POST", RUNS, {"scene": upper_scene(), "baseline_only": True})
                self.assertEqual(code, 202, response)
                key = response["run"]["run_id"]
                failed = api.wait_for_run(key)
                self.assertEqual(failed["status"], "failed")
            with closing(ApiServerHarness(db, MODEL_PATH)) as api:
                status, retry = api.request("POST", f"{RUNS}/{key}/retry", {})
                self.assertEqual(status, 202, retry)
                done = api.wait_for_run(retry["run"]["run_id"])
                self.assertEqual(done["status"], "succeeded", done)
                self.assertEqual(done["views"], ["baseline"])
                self.assertEqual(done["retry_of"], key)
                self.assertGreater(done["elapsed_s"], 0)
                self.assertEqual(api.request("GET", f"{RUNS}/{key}")[1]["run"], failed)
                # Saved-layout retries must use the original baseline and selected revision.
                _, stored = api.request("POST", "/api/workbench/scene/confirmed", {"scene": upper_scene()})
                revision = stored["building"]["meta"]["revision"]
                saved = api.server.service.store
                scene = api.request("GET", f"{RUNS}/" + done["run_id"])[1]["scene"]
                saved.save_run(fixture("compare", baseline_run_id=done["run_id"], candidate_revision=revision),
                               {"scene": scene, "views": {}})
                status, retry = api.request("POST", f"{RUNS}/compare/retry", {})
                self.assertEqual(status, 202, retry)
                self.assertEqual(retry["run"]["candidate_revision"], revision)
                self.assertEqual(retry["run"]["baseline_run_id"], done["run_id"])
                result = api.wait_for_run(retry["run"]["run_id"])
                self.assertEqual(result["status"], "succeeded", result)
                self.assertEqual(result["retry_of"], "compare")
                self.assertEqual(api.request("POST", f"{RUNS}/" + result["run_id"] + "/cancel", {})[0], 409)
