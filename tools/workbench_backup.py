"""Online backup and verified restore of a local CrowdTurb workspace (standard library)."""
from __future__ import annotations

import argparse
from contextlib import closing
from hashlib import file_digest
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory
from time import monotonic


TABLES = {
    "review_runs": ("run_id", "created_at", "record_json", "artifacts_json"),
    "confirmed_buildings": ("revision", "scene_json"),
    "floorplan_uploads": ("image_id", "floor_index", "metadata_json", "original"),
    "floorplan_drafts": ("image_id", "draft_json"),
    "floorplan_parse_jobs": ("image_id", "status", "job_json"),
}
JOURNALS = ("-wal", "-shm", "-journal")


def _check_database(path: Path) -> dict[str, int]:
    """Audit a closed, single-file snapshot, never the active WAL database."""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "review_runs" not in tables:
            raise ValueError("未找到工作台运行表，请检查数据库类型。")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite 完整性校验失败。")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("工作台数据关联不完整。")
        counts = {}
        for name, required in TABLES.items():
            if name not in tables:  # Older workspaces may not have drawings or saved versions.
                continue
            columns = tuple(row[1] for row in db.execute(f"PRAGMA table_info({name})"))
            if columns != required:
                raise ValueError(f"工作台表 {name} 的结构与当前版本不兼容。")
            for column in required:
                if column.endswith("_json") and db.execute(
                        f"SELECT 1 FROM {name} WHERE json_valid({column}) IS NOT 1 LIMIT 1").fetchone():
                    raise ValueError(f"工作台表 {name} 中的 {column} 无法读取。")
            counts[name] = db.execute(f"SELECT count(*) FROM {name}").fetchone()[0]
        if db.execute("SELECT 1 FROM review_runs WHERE json_extract(record_json,'$.run_id') IS NOT run_id "
                      "OR json_type(artifacts_json) IS NOT 'object' LIMIT 1").fetchone():
            raise ValueError("运行编号或产物结构不完整。")
        return counts


def _hash(path: Path) -> str:
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def _checksum(path: Path) -> Path:
    return path.with_name(path.name + ".sha256")


def _ensure_closed(path: Path) -> None:
    if any(os.path.lexists(str(path) + suffix) for suffix in JOURNALS):
        raise ValueError("发现同名 WAL、SHM 或回滚日志。请选择独立的单文件备份或新的目标路径。")


def _ensure_new(target: Path) -> None:
    if os.path.lexists(target) or os.path.lexists(_checksum(target)):
        raise FileExistsError(f"目标文件或摘要已存在，未覆盖 {target}")
    _ensure_closed(target)


def snapshot(source: Path, target: Path, *, checksum: bool = True) -> dict[str, int]:
    """Read committed rows including WAL into an isolated file and publish without overwrite."""
    _ensure_new(target)
    uri = source.resolve(strict=True).as_uri() + "?mode=ro"
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as temp:
        staged = Path(temp) / "snapshot.sqlite3"
        with closing(sqlite3.connect(uri, uri=True)) as db, closing(sqlite3.connect(staged)) as out:
            db.execute("BEGIN")
            db.execute("SELECT count(*) FROM sqlite_master").fetchone()  # Pin one committed snapshot.
            deadline = monotonic() + 10

            def progress(status, remaining, total):
                if status in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) and monotonic() >= deadline:
                    raise RuntimeError("源数据库持续忙碌，请在稍后重试。")

            db.backup(out, pages=256, progress=progress)
            if out.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                raise ValueError("无法生成独立的单文件快照。")
        _ensure_closed(staged)
        counts = _check_database(staged)
        _ensure_new(target)
        if checksum:
            # Publish the checksum first so an incomplete operation never exposes
            # an unverified database as a usable backup.
            digest = _checksum(staged)
            digest.write_text(_hash(staged) + "\n", encoding="ascii")
            os.link(digest, _checksum(target))
        try:
            os.link(staged, target)
        except OSError:
            if checksum and _checksum(target).samefile(digest):
                _checksum(target).unlink()
            raise
        return counts


def verify(source: Path, target: Path | None = None) -> dict[str, int]:
    """Verify a backup. When restoring, check the exact bytes to be published."""
    _ensure_closed(source)
    if target is not None:
        _ensure_new(target)
        target.parent.mkdir(parents=True, exist_ok=True)
    digest = _checksum(source).read_text(encoding="ascii").strip()
    if len(digest) != 64:
        raise ValueError("找不到有效的 SHA-256 摘要。")
    if target is None:
        return _verify_bytes(source, digest)
    with TemporaryDirectory(dir=target.parent) as temp:
        staged = Path(temp) / "restore.sqlite3"
        shutil.copyfile(source, staged)
        counts = _verify_bytes(staged, digest)
        _ensure_new(target)
        os.link(staged, target)
        return counts


def _verify_bytes(path: Path, digest: str) -> dict[str, int]:
    if _hash(path) != digest:
        raise ValueError("SHA-256 摘要不一致，未使用这份备份。")
    return _check_database(path)


def main(argv=None):
    parser = argparse.ArgumentParser(description="工作台 SQLite 在线备份、校验和恢复到新库")
    commands = parser.add_subparsers(dest="action", required=True)
    backup = commands.add_parser("backup", help="在线备份已提交的运行、版本与图纸")
    backup.add_argument("--db", type=Path, required=True)
    backup.add_argument("--out", type=Path, required=True)
    commands.add_parser("verify", help="校验摘要、数据库结构与完整性").add_argument("backup", type=Path)
    restore = commands.add_parser("restore", help="校验并恢复到全新的数据库文件")
    restore.add_argument("backup", type=Path)
    restore.add_argument("--db", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "backup":
            counts = snapshot(args.db, args.out)
            print(f"已备份至 {args.out}，请同时保留 {_checksum(args.out)}。")
        elif args.action == "restore":
            counts = verify(args.backup, args.db)
            print(f"已校验并恢复至新库 {args.db}。")
        else:
            counts = verify(args.backup)
            print("备份摘要、数据库结构和完整性校验通过。")
        print(f"运行 {counts['review_runs']} 条，布局 {counts.get('confirmed_buildings', 0)} 版，"
              f"原图 {counts.get('floorplan_uploads', 0)} 张。")
    except (OSError, sqlite3.Error, ValueError, RuntimeError) as exc:
        print(f"数据库操作失败，{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
