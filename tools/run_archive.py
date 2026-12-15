"""Export selected workbench runs from SQLite, or verify one ZIP without extracting it."""

import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import SpooledTemporaryFile, TemporaryDirectory
from zipfile import BadZipFile, ZipFile
import zlib

from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.building_workbench import building_identity, prepare_building
from apps.api.crowdturb.run_archive import check_candidate, filename, require, validate_manifest, view_entry, write_archive
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from packages.analysis.crowdturb_analysis import analyze
from packages.analysis.crowdturb_analysis.building import compare_building
from packages.solver.resources import check_analysis_workspace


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
                    write_archive(stream, run_id, json.loads(row[0]), json.loads(row[1]))
        # Publish complete files only. A concurrent export cannot overwrite an existing ZIP.
        for path in targets:
            os.link(Path(scratch) / path.name, path)
    return targets


def _verify_view(key, entry, read):
    prefix = f"views/{key}/"
    native = read(prefix + "scene.json") if entry["native_scene"] else None
    trace = read(prefix + "trajectory.json")
    analysis = read(prefix + "analysis.json")
    view = {"scene": read(prefix + "grid-scene.json"), "trajectory": trace, "analysis": analysis, "layout": native}
    require(view_entry(key, view, native) == entry, f"{key} 方案摘要与内容不一致。")
    if native is not None:
        _, rasters, layout, _ = prepare_building(native, load_layout)
        mask_hash, input_hash = building_identity(layout, rasters)
        # A returns cell tuples in process. The stored worker result uses JSON arrays.
        exits = [{**e, "cells": [list(cell) for cell in e["cells"]]} for e in layout["exits"]]
        require(input_hash == trace["input_hash"] and mask_hash == view["scene"]["provenance"]["mask_hash"]
                and exits == view["scene"]["exits"] and layout["density"] == view["scene"]["initial_density"]
                and all(layout[k] == view["scene"][k] for k in ("building", "grid", "walkable")),
                f"{key} 原生布局与计算输入不匹配，请核对归档和运行时的模块版本。")
    require(sorted(trace["exit_ids"]) == sorted(e["exit_id"] for e in view["scene"]["exits"]),
            f"{key} 出口与回放网格不一致。")
    grid = trace["grid"]
    check_analysis_workspace(grid["nx"] * grid["ny"], len(trace["frames"]))
    threshold, estimator = analysis["threshold"], analysis["density_estimator"]
    # D also checks trajectory identity, finite values, walkability and explicit exit events.
    _, rebuilt = analyze(trace, threshold["value"], threshold["basis"], include_field=False,
                         density_method=estimator["method"], bandwidth_m=estimator["bandwidth_m"])
    require(rebuilt == analysis, f"{key} 保存的分析与轨迹重算结果不一致。")
    return view


def _verify_comparison(comparison, views):
    baseline = views["baseline"]["analysis"]
    rows = comparison["candidates"]
    candidates = {row["candidate_id"]: row for row in rows}
    require(len(candidates) == len(rows) and "baseline" not in candidates, "比较方案编号重复或无效。")
    require(set(views) - {"baseline"} <= set(candidates), "方案缺少对应比较记录。")
    # Replay only computed views. Leave unrun and failed plans out of D's ranking.
    plans = []
    for key, row in candidates.items():
        if key not in views:
            require(row["status"] in ("invalid", "duplicate", "over_budget", "pending", "not_evaluated", "failed")
                    and all(row.get(k) is None for k in ("metrics", "result_id", "rank", "deltas")),
                    f"{key} 缺少已计算方案的产物。")
            continue
        view = views[key]
        if view["layout"] is not None:
            check_candidate(view["layout"], row)
        if row.get("metrics") is not None:
            require(row["metrics"] == view["analysis"]["metrics"], f"{key} 比较指标与方案不一致。")
        else:
            require(row["status"] == "incomparable", f"{key} 比较记录缺少指标。")
        # Do not feed archived outcomes (rank, deltas, status) back into the evaluator.
        plans.append({"candidate_id": key, "status": "pending", "costs": row["costs"]})
    threshold = baseline["threshold"]
    rebuilt = compare_building(views, plans, comparison["policy"], threshold["value"], threshold["basis"])
    for field in ("format", "threshold", "time_range_s", "density_estimator", "baseline_metrics", "recommendation"):
        require(comparison[field] == rebuilt[field], f"比较记录 {field} 与重算结果不一致。")
    for expected in rebuilt["candidates"]:
        key = expected["candidate_id"]
        for field in ("status", "metrics", "deltas", "rank", "result_id"):
            require(candidates[key].get(field) == expected.get(field), f"{key} 的 {field} 与比较重算结果不一致。")


def verify(path):
    set_team_paths(ROOT)
    with ZipFile(path) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)) and "manifest.json" in names, "归档缺少清单或含重复文件。")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("issue") == 22 and "format" not in manifest:
            from tools.issue22_archive import reconstruct
            record, artifacts = reconstruct(path)
            with SpooledTemporaryFile(max_size=4 * 1024 * 1024) as stream:
                write_archive(stream, record["run_id"], record, artifacts)
                return verify(stream)
        validate_manifest(manifest)
        run, views, files = manifest["run"], manifest["views"], manifest["files"]
        filename(run["run_id"])
        if run.get("reconstruction") is not None:
            from tools.issue22_archive import RUNS
            origin = run["reconstruction"]
            require(run["run_id"] == "issue22-" + origin["package_sha256"][:16]
                    and origin["source_runs"] == {key: rid for rid, key, _ in RUNS.values()}
                    and set(views) == set(origin["source_runs"])
                    and all(views[key]["scene_revision"] == revision for _, key, revision in RUNS.values())
                    and manifest["execution"] is None and manifest["baseline_execution"] is None,
                    "专项包复核记录的来源、版本或运行编号不一致。")
        require(run["source"] == "stddn" and run.get("status", "succeeded") == "succeeded",
                "归档不是已完成的 STDDN 运行。")
        if manifest["execution"] is not None:
            require(manifest["execution"]["run_id"] == run["run_id"], "执行记录与运行编号不一致。")
        if not run.get("baseline_run_id"):
            require(manifest["execution"] == manifest["baseline_execution"], "原方案执行记录不一致。")
        require("baseline" in views and views["baseline"]["native_scene"], "缺少原方案布局。")
        base = views["baseline"]
        require(all(run.get(k, base[k]) == base[k] for k in ("input_hash", "scene_revision", "model_sha256")),
                "运行与原方案身份不一致。")
        require(set(names) == set(files) | {"manifest.json"}, "归档文件与清单不一致。")
        pending = set(files)

        def read(name):
            require(name in pending, f"缺少文件 {name}")
            pending.remove(name)
            raw = archive.read(name)
            require(files[name]["bytes"] == len(raw) and files[name]["sha256"] == hashlib.sha256(raw).hexdigest(),
                    f"文件长度或 SHA-256 不一致 {name}")
            return json.loads(raw)

        verified = {key: _verify_view(key, entry, read) for key, entry in views.items()}
        if len(views) > 1 or run.get("baseline_run_id") or run.get("optimization") or "comparison.json" in pending:
            require(not run.get("baseline_only"), "单次运行不应包含方案比较。")
            _verify_comparison(read("comparison.json"), verified)
        require(not pending, f"归档包含未识别的文件 {sorted(pending)}")
        return manifest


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
