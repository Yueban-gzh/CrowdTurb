"""Offline archive checks. Only the ONNX tests create successful simulation records."""

from contextlib import closing, redirect_stderr, redirect_stdout
from copy import deepcopy
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from zipfile import ZipFile

from test_candidate_integration import upper_scene
from test_system_api import MODEL_PATH, ROOT
from apps.api.crowdturb.run_archive import ArchiveError, filename
from apps.api.crowdturb.store import Store
from apps.api.crowdturb.workbench import build_preview
from packages.analysis.crowdturb_analysis.recommendation import BUILDING_COMPARISON, LEGACY_COMPARISON
from packages.solver.stddn import StddnModel
from packages.solver.trajectory import TrajectorySolver
from tools.run_archive import export_runs, main, verify


class ArchiveCliFailureTests(unittest.TestCase):
    def test_missing_db_failed_run_and_bad_zip_return_nonzero(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "runs.sqlite3"
            out = root / "archives"
            args = ["export", "--db", str(db), "--out-dir", str(out), "failed"]
            with redirect_stderr(StringIO()), redirect_stdout(StringIO()) as stdout:
                self.assertNotEqual(main(args), 0)
                self.assertFalse(db.exists())
                Store(db).save_run({"run_id": "failed", "status": "failed", "source": "stddn",
                                    "created_at": "2026-12-15"}, {"views": {}})
                self.assertNotEqual(main(args), 0)
                self.assertEqual(list(out.glob("*.zip")), [])
                self.assertNotEqual(main(["verify", str(db)]), 0)
                self.assertEqual(stdout.getvalue(), "")


@unittest.skipUnless(MODEL_PATH.is_file(), "requires the local STDDN ONNX file")
class RealArchiveCliTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Generate both views once. The CLI itself never loads a model or starts a service.
        cls.preview = build_preview(ROOT, upper_scene(), TrajectorySolver(StddnModel(MODEL_PATH)),
                                    {"parameter": {"type": "stair_width"}, "target_value": 3})
        assert set(cls.preview["views"]) == {"baseline", "S0001"}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / "runs.sqlite3"
        self.out = self.root / "archives"
        self.store = Store(self.db)

    def save(self, run_id):
        t = self.preview["views"]["baseline"]["trajectory"]
        self.store.save_run({
            "run_id": run_id, "created_at": "2026-12-15", "source": t["source"], "status": "succeeded",
            "input_hash": t["input_hash"], "model_sha256": t["model_sha256"],
            "scene_revision": t["scene_revision"], "views": list(self.preview["views"]),
            "comparison": self.preview["comparison"],
        }, self.preview)

    def test_wal_snapshot_batch_and_no_overwrite(self):
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("SELECT count(*) FROM review_runs").fetchone()
            self.save("a")
            self.save("b")
            self.assertGreater(Path(str(self.db) + "-wal").stat().st_size, 0)
            writer.execute("BEGIN IMMEDIATE")
            before = writer.execute("SELECT * FROM review_runs").fetchall()
            with self.assertRaises(ArchiveError):
                export_runs(self.db, self.out, ["a", "missing"])
            self.assertEqual(list(self.out.iterdir()), [])
            args = ["export", "--db", str(self.db), "--out-dir", str(self.out), "a", "b"]
            with redirect_stdout(StringIO()):
                self.assertEqual(main(args), 0)
                for run_id in ("a", "b"):
                    path = self.out / filename(run_id)
                    self.assertEqual(verify(path)["run"]["run_id"], run_id)
                self.assertEqual(main(["verify", str(path)]), 0)
            original = path.read_bytes()
            with self.assertRaises(ArchiveError):
                export_runs(self.db, self.out, ["b"])
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(writer.execute("SELECT * FROM review_runs").fetchall(), before)

    def test_reject_incomplete_corrupt_or_semantically_inconsistent_zip(self):
        self.save("sample")
        path, = export_runs(self.db, self.out, ["sample"])
        with ZipFile(path) as archive:
            original = {name: archive.read(name) for name in archive.namelist()}
        for damage in ("missing", "extra", "hash", "entry", "layout", "density", "analysis", "comparison",
                       "changes", "status", "deltas", "rank", "recommendation", "completion", "time-margin"):
            with self.subTest(damage=damage):
                files = original.copy()
                manifest = json.loads(files["manifest.json"])
                key = "views/S0001/analysis.json"
                if damage == "missing":
                    del files[key]
                    del manifest["files"][key]
                elif damage == "extra":
                    files["unknown"] = b"unexpected"
                elif damage == "hash":
                    manifest["files"][key]["sha256"] = "0" * 64
                elif damage == "entry":
                    manifest["views"]["S0001"]["input_hash"] = "0" * 64
                else:
                    if damage == "layout":
                        key = "views/S0001/scene.json"
                        content = json.loads(files["views/baseline/scene.json"])
                    elif damage == "density":
                        key = "views/S0001/grid-scene.json"
                        content = json.loads(files[key])
                        content["initial_density"][0][0] += 1
                    elif damage == "analysis":
                        content = json.loads(files[key])
                        content["metrics"]["congestion_area_time"]["value"] += 1
                    else:
                        key = "comparison.json"
                        content = json.loads(files[key])
                        candidate = content["candidates"][0]
                        if damage == "comparison":
                            content["baseline_metrics"]["congestion_area_time"]["value"] += 1
                        elif damage == "changes":
                            candidate["changes"][0]["stair_width_m"] = 2
                        elif damage == "status":
                            candidate["status"] = "improved" if candidate["status"] != "improved" else "unchanged"
                        elif damage == "deltas":
                            candidate["deltas"]["remaining_at_end"] -= 1
                        elif damage == "rank":
                            candidate["rank"] = 99
                        elif damage == "recommendation":
                            selected = content["recommendation"]["preferred"]
                            content["recommendation"]["preferred"] = [] if selected else ["S0001"]
                        elif damage == "completion":
                            content["recommendation"]["completion_s"]["baseline"] = 0.125
                        elif damage == "time-margin":
                            content["recommendation"]["time_margin_s"] = True
                    raw = files[key] = json.dumps(content).encode()
                    manifest["files"][key] = {"sha256": sha256(raw).hexdigest(), "bytes": len(raw)}
                files["manifest.json"] = json.dumps(manifest).encode()
                changed = self.root / f"{damage}.zip"
                with ZipFile(changed, "w") as archive:
                    for name, raw in files.items():
                        archive.writestr(name, raw)
                with self.assertRaises(ArchiveError):
                    verify(changed)

    def test_incomparable_history_without_native_candidate_retains_trajectory(self):
        # Simulate a legacy archive missing one optional behavior digest and candidate layout.
        self.preview = deepcopy(self.preview)
        view = self.preview["views"]["S0001"]
        for data in (view["trajectory"], view["analysis"]):
            data.pop("behavior_hash")
        self.preview["editable_scenes"].clear()
        comparison = self.preview["comparison"]
        comparison["format"] = LEGACY_COMPARISON
        comparison["recommendation"] = "baseline"
        row = comparison["candidates"][0]
        for field in ("result_id", "rank", "deltas"):
            row.pop(field, None)
        row.update(status="incomparable", metrics=None, reasons=["missing behavior digest"])
        self.save("legacy")
        path, = export_runs(self.db, self.out, ["legacy"])
        entry = verify(path)["views"]["S0001"]
        self.assertFalse(entry["native_scene"])
        self.assertIsNone(entry["behavior_hash"])
        self.assertGreater(entry["frame_count"], 1)
        with ZipFile(path) as archive:
            exported = json.loads(archive.read("comparison.json"))
        self.assertEqual(exported["format"], BUILDING_COMPARISON)
        self.assertEqual(exported["recommendation"]["preferred"], [])
        self.assertEqual(self.store.get_run("legacy")[0]["comparison"]["format"], LEGACY_COMPARISON)
