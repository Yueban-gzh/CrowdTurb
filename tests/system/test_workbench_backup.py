"""Online database backups keep committed WAL rows, original drawings and layout revisions."""
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from apps.api.crowdturb.store import Store, database_lease
from tools.workbench_backup import snapshot, verify


class BackupTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.db = self.folder / "source.sqlite3"
        self.store = Store(self.db)
        self.archive = self.folder / "备份" / "copy.sqlite3"
        self.digest = self.archive.with_suffix(".sqlite3.sha256")
        self.target = self.folder / "新库.sqlite3"

    def cli(self, *args, status=0):
        script = Path(__file__).resolve().parents[2] / "tools/workbench_backup.py"
        result = subprocess.run([sys.executable, "-S", str(script), *args], cwd=self.folder,
                                timeout=20, capture_output=True, encoding="utf-8",
                                env={**os.environ, "PYTHONUTF8": "1"})
        self.assertEqual(result.returncode, status, result.stderr)
        return result

    def test_standalone_cli_captures_committed_wal_only_and_preserves_all_tables(self):
        with closing(database_lease(self.db)), closing(sqlite3.connect(self.db)) as writer:
            writer.execute("PRAGMA wal_autocheckpoint=0")
            writer.execute("SELECT count(*) FROM review_runs").fetchone()  # Keep WAL open across Store writes.
            self.store.save_confirmed_building({"meta": {"name": "第一版"}})
            self.store.save_confirmed_building({"meta": {"name": "第二版"}})
            image = {"image_id": "lower", "floor_index": 0}
            image_bytes = bytes(range(256))
            self.store.save_floorplan(image, image_bytes)
            draft = {"objects": [{"id": 1}]}
            self.store.save_floorplan_draft("lower", draft)
            job = {"image_id": "lower", "status": "queued", "created_at": "2026-12-16"}
            self.store.enqueue_floorplan_parse(job)
            record = {"run_id": "historical", "status": "succeeded", "created_at": "2026-12-16"}
            artifacts = {"views": {"baseline": {"probe": 4}}}
            self.store.save_run(record, artifacts)
            self.assertGreater(Path(str(self.db) + "-wal").stat().st_size, 0)
            writer.execute("INSERT INTO review_runs VALUES (?,?,?,?)",
                           ("pending", "2026", json.dumps({"run_id": "pending"}), "{}"))
            self.cli("backup", "--db", self.db, "--out", self.archive)
            self.assertTrue(writer.in_transaction)
            writer.rollback()
        self.assertEqual(self.digest.read_text().strip(), hashlib.sha256(self.archive.read_bytes()).hexdigest())
        self.cli("verify", self.archive)
        self.cli("restore", self.archive, "--db", self.target)
        self.assertEqual(self.archive.read_bytes(), self.target.read_bytes())
        self.assertFalse(self.archive.samefile(self.target))
        restored = Store(self.target)
        self.assertEqual(restored.get_run("historical"), (record, artifacts))
        self.assertIsNone(restored.get_run("pending"))
        self.assertEqual(restored.get_floorplan("lower"), (image, image_bytes))
        self.assertEqual(restored.get_floorplan_draft("lower"), draft)
        self.assertEqual(restored.get_floorplan_parse("lower"), job)
        self.assertEqual(restored.get_confirmed_building(1)["meta"]["name"], "第一版")
        self.assertEqual(restored.latest_confirmed_building()["meta"]["name"], "第二版")
        restored.save_confirmed_building({"meta": {"name": "恢复后的变更"}})
        self.assertEqual(self.store.latest_confirmed_building()["meta"]["name"], "第二版")
        self.assertEqual(verify(self.archive)["confirmed_buildings"], 2)

    def test_never_overwrite_existing_files_or_recover_sidecars(self):
        snapshot(self.db, self.archive)
        with self.assertRaises(FileExistsError):
            snapshot(self.db, self.archive)
        with self.assertRaises(FileExistsError):
            verify(self.archive, self.db)
        for suffix in ("-wal", "-journal", "-shm"):
            target = self.target.with_name("copy" + suffix + ".sqlite3")
            journal = Path(str(target) + suffix)
            journal.write_bytes(b"preserve")
            with self.assertRaises(ValueError):
                verify(self.archive, target)
            self.assertEqual(journal.read_bytes(), b"preserve")
            self.assertFalse(target.exists())
        self.target.write_bytes(b"existing")
        self.cli("restore", self.archive, "--db", self.target, status=1)
        self.assertEqual(self.target.read_bytes(), b"existing")

    def test_corruption_and_wrong_workspace_are_rejected_before_publication(self):
        snapshot(self.db, self.archive)
        with self.archive.open("ab") as stream:
            stream.write(b"changed")
        self.assertIn("SHA-256", self.cli("verify", self.archive, status=1).stderr)
        with self.assertRaises(ValueError):
            verify(self.archive, self.target)
        self.assertFalse(self.target.exists())
        foreign = self.folder / "unrelated.sqlite3"
        with closing(sqlite3.connect(foreign)) as connection:
            connection.execute("CREATE TABLE example(value TEXT)")
        with self.assertRaisesRegex(ValueError, "数据库类型"):
            snapshot(foreign, self.target)
        with closing(sqlite3.connect(self.db)) as connection, connection:
            connection.execute("INSERT INTO review_runs VALUES ('x','x','corrupt','{}')")
        with self.assertRaisesRegex(ValueError, "无法读取"):
            snapshot(self.db, self.target)
        self.assertFalse(self.target.exists())

    def test_seed_requires_new_path_and_does_not_publish_partial_output_on_race(self):
        snapshot(self.db, self.target, checksum=False)
        self.assertTrue(self.target.exists())
        self.assertFalse(Path(str(self.target) + ".sha256").exists())
        with self.assertRaises(FileExistsError):
            snapshot(self.db, self.target, checksum=False)
        original_link = os.link

        def raced_link(src, dst):
            if dst == self.archive:
                dst.write_bytes(b"published by another process")
            original_link(src, dst)

        with patch("tools.workbench_backup.os.link", side_effect=raced_link):
            with self.assertRaises(FileExistsError):
                snapshot(self.db, self.archive)
        self.assertFalse(self.digest.exists())
        self.assertEqual(self.archive.read_bytes(), b"published by another process")
