"""Boundary checks for the one-off JSON package and its independent review copy."""
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from apps.api.crowdturb.run_archive import ArchiveError, archive_scene
from apps.api.crowdturb.store import Store
from tools.issue22_archive import FILES, RUNS
from tools.run_archive import adapt_issue22, export_runs, verify


class Issue22BoundaryTests(unittest.TestCase):
    def test_incomplete_or_corrupted_package_never_publishes(self):
        # This is a malformed input fixture only. It has no valid scenes or trajectories.
        with TemporaryDirectory() as directory:
            root = Path(directory)
            src = root / "broken.zip"
            dest = root / "out"
            for damage, error in (("missing", "文件缺失"), ("digest", "SHA-256"), ("id", "对应的运行")):
                with self.subTest(damage=damage):
                    files = {name: b"{}" for name in FILES}
                    entries = [{"file": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                               for name, data in files.items()]
                    manifest = {"issue": 22, "runs": {name: {"run_id": "wrong"} for name in RUNS}, "files": entries}
                    if damage == "missing":
                        files.pop("baseline-V6.trajectory.json")
                    elif damage == "digest":
                        entries[0]["sha256"] = "0" * 64
                    with ZipFile(src, "w") as z:
                        for name, data in files.items():
                            z.writestr(name, data)
                        z.writestr("manifest.json", json.dumps(manifest))
                    with self.assertRaisesRegex(ArchiveError, error):
                        adapt_issue22(src, dest, studio_db=True)
                    self.assertFalse(dest.exists())


@unittest.skipUnless(os.environ.get("CROWDTURB_ISSUE22_ZIP"), "set CROWDTURB_ISSUE22_ZIP to the original JSON export")
class Issue22ArchiveTests(unittest.TestCase):
    def test_reconstructed_archive_and_sqlite_round_trip(self):
        src = Path(os.environ["CROWDTURB_ISSUE22_ZIP"])
        digest = hashlib.sha256(src.read_bytes()).hexdigest()
        with TemporaryDirectory() as directory:
            root = Path(directory)
            target, db = adapt_issue22(src, root, studio_db=True)
            # adapt_issue22 runs the regular archive verifier before publishing either file.
            with ZipFile(target) as converted, ZipFile(src) as original:
                manifest = json.loads(converted.read("manifest.json"))
                run = manifest["run"]
                self.assertEqual(manifest["format"], "crowdturb-run-archive-1")
                self.assertEqual(run["reconstruction"]["package_sha256"], digest)
                self.assertEqual(run["run_id"], "issue22-" + digest[:16])
                self.assertIsNone(manifest["execution"])
                self.assertIsNone(manifest["baseline_execution"])
                self.assertTrue(any("重建" in note for note in manifest["notes"]))
                for name, (rid, key, rev) in RUNS.items():
                    self.assertEqual(run["reconstruction"]["source_runs"][key], rid)
                    self.assertEqual(manifest["views"][key]["scene_revision"], rev)
                    scene = json.loads(converted.read(f"views/{key}/scene.json"))
                    self.assertTrue(scene == archive_scene(json.loads(original.read(name + ".building.json"))))
                    self.assertNotIn("floorplan_sources", scene)
                    self.assertNotIn("data_url", scene["floors"][0]["meta"]["floorplan"])
                    trace = json.loads(converted.read(f"views/{key}/trajectory.json"))
                    self.assertTrue(trace == json.loads(original.read(name + ".trajectory.json")))
                self.assertEqual(json.loads(converted.read("comparison.json"))["recommendation"], "V0001")
            record, artifacts = Store(db).get_run(run["run_id"])
            self.assertEqual(record["reconstruction"], run["reconstruction"])
            self.assertEqual(artifacts["editable_scenes"], {})
            copy, = export_runs(db, root / "export", [run["run_id"]])
            self.assertTrue(copy.read_bytes() == target.read_bytes())
            self.assertEqual(hashlib.sha256(src.read_bytes()).hexdigest(), digest)

            # A normal archive may not relabel a different source as the V11 run.
            changed = root / "mismatch.zip"
            with ZipFile(target) as archive, ZipFile(changed, "w") as output:
                run["reconstruction"]["source_runs"]["V0001"] = run["reconstruction"]["source_runs"]["baseline"]
                for name in archive.namelist():
                    output.writestr(name, json.dumps(manifest) if name == "manifest.json" else archive.read(name))
            with self.assertRaisesRegex(ArchiveError, "来源"):
                verify(changed)
