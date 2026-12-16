"""Studio import verifies archives without publishing a run or loading a model."""
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from test_candidate_integration import upper_scene
from test_system_api import ApiServerHarness, MODEL_PATH, dummy_model


class ArchiveReviewTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.receiver = ApiServerHarness(self.root / "receiving.sqlite3", dummy_model(self.root))
        self.addCleanup(self.receiver.close)

    def inspect(self, data):
        req = Request(self.receiver.url + "/api/workbench/archives/inspect", data=data,
                      headers={"Content-Type": "application/zip"})
        try:
            with urlopen(req, timeout=40) as response:
                self.assertEqual(response.headers["Cache-Control"], "no-store")
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def test_reject_invalid_input_without_publishing(self):
        for count in (0, 1, 513):
            data = BytesIO()
            if count:
                with ZipFile(data, "w") as package:
                    package.writestr("manifest.json", '{"format":"unsupported"}')
                    for n in range(count - 1):
                        package.writestr(str(n), b"")
            status, result = self.inspect(data.getvalue())
            self.assertEqual(status, 422)
            self.assertEqual(result["error"]["code"], "invalid_archive")
            if count == 513:
                self.assertIn("512", result["error"]["message"])
        self.assertEqual(self.receiver.request("GET", "/api/workbench/runs"), (200, {"runs": []}))

    def test_nonfinite_archive_numbers_rejected_before_replay(self):
        for token in ("NaN", "Infinity", "-Infinity", "1e309"):
            data = BytesIO()
            with ZipFile(data, "w") as package:
                package.writestr("manifest.json", '{"value":' + token + '}')
            status, result = self.inspect(data.getvalue())
            self.assertEqual(status, 422)
            self.assertIn("非有限", result["error"]["message"])

    @unittest.skipUnless(MODEL_PATH.is_file(), "requires local model for source run only")
    def test_review_in_a_different_workbench_without_database_writes(self):
        sender = ApiServerHarness(self.root / "source.sqlite3", MODEL_PATH)
        try:
            status, task = sender.request("POST", "/api/workbench/runs",
                                          {"scene": upper_scene(), "baseline_only": True})
            self.assertEqual(status, 202, task)
            run = sender.wait_for_run(task["run"]["run_id"])
            self.assertEqual(run["status"], "succeeded", run)
            with urlopen(sender.url + "/api/workbench/runs/" + run["run_id"] + "/archive") as response:
                raw = response.read()
        finally:
            sender.close()
        with patch.dict(os.environ, {"CROWDTURB_ANALYSIS_WORKSPACE_MB": "0.0001"}):
            status, result = self.inspect(raw)
            self.assertEqual(status, 422)
            self.assertEqual(result["error"]["code"], "resource_budget_exceeded")
            self.assertIn("CROWDTURB_ANALYSIS_WORKSPACE_MB", result["error"]["message"])
        status, result = self.inspect(raw)
        self.assertEqual(status, 200, result.get("error"))
        self.assertEqual(result["manifest"]["run"]["run_id"], run["run_id"])
        self.assertIsNone(result["comparison"])
        view = result["views"]["baseline"]
        self.assertEqual(view["trajectory"]["input_hash"], run["input_hash"])
        self.assertEqual(view["layout"]["meta"]["revision"], run["scene_revision"])
        self.assertEqual(view["analysis"]["source"], "stddn")
        broken = BytesIO()
        with ZipFile(BytesIO(raw)) as source, ZipFile(broken, "w") as target:
            for name in source.namelist():
                target.writestr(name, b"{}" if name.endswith("trajectory.json") else source.read(name))
        self.assertEqual(self.inspect(broken.getvalue())[0], 422)
        self.assertEqual(self.receiver.request("GET", "/api/workbench/runs"), (200, {"runs": []}))
        self.assertIsNone(self.receiver.request("GET", "/api/workbench/scene/confirmed")[1]["building"])
