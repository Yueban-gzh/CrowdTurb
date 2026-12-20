"""Export selected workbench runs from SQLite, or verify one ZIP without extracting it."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile
import zlib

from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.archive_review import verify
from apps.api.crowdturb.run_archive import filename, require, write_archive


def adapt_issue22(path, out_dir, *, studio_db=False):
    """Produce an identified reconstruction, never insert into an existing Studio database."""
    from apps.api.crowdturb.store import Store
    from tools.issue22_archive import reconstruct
    record, artifacts = reconstruct(path)
    target = out_dir / filename(record["run_id"])
    targets = [target]
    if studio_db:
        targets.append(target.with_suffix(".sqlite3"))
    for item in targets:
        require(not item.exists(), f"文件已存在，未覆盖 {item}")
    out_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out_dir) as directory:
        scratch = Path(directory)
        with (scratch / target.name).open("xb") as stream:
            write_archive(stream, record["run_id"], record, artifacts)
        verify(scratch / target.name)
        if studio_db:
            # Store closes the WAL connection before publishing the single-file copy.
            db = scratch / targets[1].name
            Store(db).save_run(record, artifacts)
            with closing(sqlite3.connect(db)) as connection:
                connection.execute("PRAGMA journal_mode=DELETE")
        for item in targets:
            os.link(scratch / item.name, item)
    return targets


def export_runs(db, out_dir, run_ids):
    targets = [out_dir / filename(run_id) for run_id in run_ids]
    require(len(set(targets)) == len(targets), "请勿重复指定运行编号。")
    for path in targets:
        require(not path.exists(), f"文件已存在，未覆盖 {path}")

    # Keep SQLite's normal WAL handling. immutable=1 would miss committed WAL rows.
    uri = db.resolve(strict=True).as_uri() + "?mode=ro"
    out_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out_dir) as scratch:
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            connection.execute("BEGIN")
            for run_id, path in zip(run_ids, targets):
                row = connection.execute(
                    "SELECT record_json, artifacts_json FROM review_runs WHERE run_id = ?", (run_id,)
                ).fetchone()
                require(row is not None, f"找不到运行 {run_id}")
                with (Path(scratch) / path.name).open("xb") as stream:
                    write_archive(stream, run_id, json.loads(row[0]), json.loads(row[1]), current_recommendation=True)
        # Publish complete files only. A concurrent export cannot overwrite an existing ZIP.
        for path in targets:
            os.link(Path(scratch) / path.name, path)
    return targets


def main(argv=None):
    parser = argparse.ArgumentParser(description="离线导出或复核 CrowdTurb 运行归档")
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser("export", help="从只读 SQLite 导出指定运行，每次运行一个 ZIP")
    export.add_argument("--db", type=Path, required=True)
    export.add_argument("--out-dir", type=Path, required=True)
    export.add_argument("run_ids", metavar="RUN_ID", nargs="+")
    adapt = commands.add_parser("adapt-issue22", help="将 Building 910 专项包转换成独立的标准复核归档")
    adapt.add_argument("zip", type=Path)
    adapt.add_argument("--out-dir", type=Path, required=True)
    adapt.add_argument("--studio-db", action="store_true", help="同时创建独立的 Studio 回放库")
    commands.add_parser("verify", help="核对清单、文件和逐方案重算结果").add_argument("zip", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "export":
            for path in export_runs(args.db, args.out_dir, args.run_ids):
                print(path)
        elif args.command == "adapt-issue22":
            for path in adapt_issue22(args.zip, args.out_dir, studio_db=args.studio_db):
                print(path)
            print("校验通过。轨迹来自原始记录，网格、分析与比较由本地代码重建。")
        else:
            manifest = verify(args.zip)
            print(f"校验通过 {manifest['run']['run_id']}，共 {len(manifest['views'])} 个方案。")
            for note in manifest["notes"]:
                print(note)
    except (OSError, sqlite3.Error, BadZipFile, EOFError, zlib.error, ValueError, RuntimeError, KeyError, TypeError,
            IndexError, AttributeError, ArithmeticError, ValidationError) as error:
        detail = error.message if isinstance(error, ValidationError) else str(error)
        print(f"归档操作失败，{detail}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
