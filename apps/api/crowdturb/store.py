"""SQLite persistence for double-floor workbench runs."""

from __future__ import annotations

import json
import sqlite3
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from threading import RLock
from typing import Any


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


class DatabaseInUse(RuntimeError):
    """Another workbench owns scheduling and crash recovery for this database."""


def database_lease(path: str | Path) -> sqlite3.Connection:
    """Keep a transaction open on a separate lock file, never on the run database.

    Close the returned handle to release it. Process exit releases the OS lock
    even after a crash. The file must remain in place between owners.
    """
    target = Path(path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    handle = sqlite3.connect(target.with_name(target.name + ".service.sqlite3"),
                             timeout=0, check_same_thread=False)
    try:
        handle.execute("BEGIN EXCLUSIVE")
    except sqlite3.Error as exc:
        handle.close()
        if exc.sqlite_errorcode in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise DatabaseInUse("此数据库已由另一工作台使用。请先停止该服务，或用 --db 指定独立数据库。") from exc
        raise
    return handle


class Store:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = RLock()
        self._runs: OrderedDict[str, tuple[dict, dict]] = OrderedDict()
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    def _initialize(self) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS review_runs (
                    run_id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    record_json TEXT NOT NULL,
                    artifacts_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS floorplan_uploads (
                    image_id TEXT PRIMARY KEY,
                    floor_index INTEGER NOT NULL CHECK (floor_index IN (0, 1)),
                    metadata_json TEXT NOT NULL,
                    original BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS floorplan_drafts (
                    image_id TEXT PRIMARY KEY REFERENCES floorplan_uploads(image_id),
                    draft_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS floorplan_parse_jobs (
                    image_id TEXT PRIMARY KEY REFERENCES floorplan_uploads(image_id),
                    status TEXT NOT NULL,
                    job_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS confirmed_buildings (
                    revision INTEGER PRIMARY KEY,
                    scene_json TEXT NOT NULL
                );
                """
            )

    def save_floorplan(self, metadata: dict, original: bytes) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT INTO floorplan_uploads VALUES (?, ?, ?, ?)",
                (metadata["image_id"], metadata["floor_index"], _json(metadata), original),
            )

    def latest_floorplans(self) -> list[dict]:
        with closing(self._connect()) as connection:
            rows = connection.execute(
                """
                SELECT metadata_json FROM floorplan_uploads
                WHERE rowid IN (SELECT MAX(rowid) FROM floorplan_uploads GROUP BY floor_index)
                ORDER BY floor_index
                """
            ).fetchall()
        return [json.loads(row["metadata_json"]) for row in rows]

    def get_floorplan(self, image_id: str) -> tuple[dict, bytes] | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT metadata_json, original FROM floorplan_uploads WHERE image_id = ?", (image_id,)
            ).fetchone()
        if row is None:
            return None
        return json.loads(row["metadata_json"]), row["original"]

    def find_floorplan(self, floor_index: int, digest: str, filename: str) -> dict | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                """
                SELECT metadata_json FROM floorplan_uploads
                WHERE floor_index = ?
                AND json_extract(metadata_json, '$.image_sha256') = ?
                AND json_extract(metadata_json, '$.file_name') = ?
                ORDER BY rowid DESC LIMIT 1
                """,
                (floor_index, digest, filename),
            ).fetchone()
        return json.loads(row["metadata_json"]) if row else None

    def save_floorplan_draft(self, image_id: str, draft: dict) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                """
                INSERT INTO floorplan_drafts VALUES (?, ?)
                ON CONFLICT(image_id) DO UPDATE SET draft_json = excluded.draft_json
                """,
                (image_id, _json(draft)),
            )

    def get_floorplan_draft(self, image_id: str) -> dict | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT draft_json FROM floorplan_drafts WHERE image_id = ?", (image_id,)
            ).fetchone()
        return json.loads(row["draft_json"]) if row else None

    def enqueue_floorplan_parse(self, job: dict) -> bool:
        with closing(self._connect()) as connection, connection:
            result = connection.execute(
                """
                INSERT INTO floorplan_parse_jobs VALUES (?, ?, ?)
                ON CONFLICT(image_id) DO UPDATE
                SET status = excluded.status, job_json = excluded.job_json
                WHERE floorplan_parse_jobs.status IN ('succeeded', 'failed')
                """,
                (job["image_id"], job["status"], _json(job)),
            )
        return result.rowcount == 1

    def update_floorplan_parse(self, job: dict, previous_status: str) -> bool:
        with closing(self._connect()) as connection, connection:
            result = connection.execute(
                "UPDATE floorplan_parse_jobs SET status = ?, job_json = ? WHERE image_id = ? AND status = ?",
                (job["status"], _json(job), job["image_id"], previous_status),
            )
        return result.rowcount == 1

    def get_floorplan_parse(self, image_id: str) -> dict | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT job_json FROM floorplan_parse_jobs WHERE image_id = ?", (image_id,)
            ).fetchone()
        return json.loads(row["job_json"]) if row else None

    def interrupt_floorplan_parses(self, timestamp: str) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                """
                UPDATE floorplan_parse_jobs
                SET status = 'failed', job_json = json_set(job_json,
                    '$.status', 'failed', '$.updated_at', ?, '$.error', '服务重启，识别已中断，请重试。')
                WHERE status IN ('queued', 'running')
                """,
                (timestamp,),
            )

    def save_confirmed_building(self, scene: dict) -> dict:
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            revision = connection.execute(
                "SELECT COALESCE(MAX(revision), 0) + 1 FROM confirmed_buildings"
            ).fetchone()[0]
            scene = {**scene, "meta": {**scene["meta"], "revision": revision}}
            connection.execute("INSERT INTO confirmed_buildings VALUES (?, ?)", (revision, _json(scene)))
        return scene

    def latest_confirmed_building(self) -> dict | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT scene_json FROM confirmed_buildings ORDER BY revision DESC LIMIT 1"
            ).fetchone()
        return json.loads(row["scene_json"]) if row else None

    def get_confirmed_building(self, revision: int) -> dict | None:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT scene_json FROM confirmed_buildings WHERE revision = ?", (revision,)
            ).fetchone()
        return json.loads(row["scene_json"]) if row else None

    def save_run(self, record: dict, artifacts: dict) -> None:
        with self._lock:
            self._runs.pop(record["run_id"], None)
            with closing(self._connect()) as connection, connection:
                connection.execute(
                    "INSERT INTO review_runs VALUES (?, ?, ?, ?)",
                    (record["run_id"], record["created_at"], _json(record), _json(artifacts)),
                )

    def list_runs(self) -> list[dict]:
        with closing(self._connect()) as connection:
            rows = connection.execute(
                """
                SELECT record_json, CASE
                    WHEN json_type(record_json, '$.baseline_stair_width_m') IS NULL
                    THEN json_extract(artifacts_json, '$.scene.stair.width_m')
                END AS saved_stair_width
                FROM review_runs ORDER BY created_at DESC, rowid DESC
                """
            ).fetchall()
        runs = []
        for row in rows:
            record = json.loads(row["record_json"])
            if row["saved_stair_width"] is not None:
                record["baseline_stair_width_m"] = row["saved_stair_width"]
            runs.append(record)
        return runs

    def update_run(self, record: dict, artifacts: dict | None = None) -> None:
        with self._lock:
            self._runs.pop(record["run_id"], None)
            with closing(self._connect()) as connection, connection:
                connection.execute(
                    """
                    UPDATE review_runs SET record_json = ?, artifacts_json = COALESCE(?, artifacts_json)
                    WHERE run_id = ?
                    """,
                    (_json(record), _json(artifacts) if artifacts is not None else None, record["run_id"]),
                )

    def get_run(self, run_id: str) -> tuple[dict, dict] | None:
        with self._lock:
            cached = self._runs.get(run_id)
            if cached is not None:
                self._runs.move_to_end(run_id)
                return cached
            with closing(self._connect()) as connection:
                row = connection.execute(
                    "SELECT record_json, artifacts_json FROM review_runs WHERE run_id = ?", (run_id,)
                ).fetchone()
            if row is None:
                return None
            result = json.loads(row["record_json"]), json.loads(row["artifacts_json"])
            self._runs[run_id] = result
            while len(self._runs) > 4:
                self._runs.popitem(last=False)
            return result
