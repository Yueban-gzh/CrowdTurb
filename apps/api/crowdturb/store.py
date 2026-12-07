"""SQLite persistence for double-floor workbench runs."""

from __future__ import annotations

import json
import sqlite3
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from typing import Any
from threading import RLock


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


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
                """
            )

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
