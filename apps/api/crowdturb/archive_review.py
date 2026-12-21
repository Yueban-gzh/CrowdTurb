"""Shared offline and Studio checks for previously exported runs."""
import hashlib
import json
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from tempfile import SpooledTemporaryFile
from threading import BoundedSemaphore
from zipfile import BadZipFile, ZipFile
import zlib

from jsonschema import Draft202012Validator, ValidationError

from apps.api.crowdturb.building_workbench import building_identity, prepare_building
from apps.api.crowdturb.run_archive import (
    ArchiveError, archive_json, check_candidate, filename, require, validate_manifest, view_entry, write_archive,
)
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from packages.analysis.crowdturb_analysis import analyze
from packages.analysis.crowdturb_analysis.building import compare_building
from packages.analysis.crowdturb_analysis.recommendation import BUILDING_COMPARISON, LEGACY_COMPARISON, recommend
from packages.solver.resources import ResourceBudgetExceeded, check_analysis_workspace


ROOT = Path(__file__).resolve().parents[3]
_review = BoundedSemaphore(1)


@lru_cache(maxsize=1)
def _recommendation_validator():
    schema = ROOT / "contracts/building-recommendation.schema.json"
    return Draft202012Validator(json.loads(schema.read_bytes()))


def _verify_view(key, entry, read):
    prefix = f"views/{key}/"
    native = read(prefix + "scene.json") if entry["native_scene"] else None
    trace = read(prefix + "trajectory.json")
    analysis = read(prefix + "analysis.json")
    view = {"scene": read(prefix + "grid-scene.json"), "trajectory": trace, "analysis": analysis, "layout": native}
    require(view_entry(key, view, native) == entry, f"{key} 方案摘要与内容不一致。")
    if native is not None:
        _, rasters, layout, _ = prepare_building(native, load_layout)
        legacy = trace["simulation_settings"].get("collision_version") == "local-separation-2"
        mask_hash, input_hash = building_identity(layout, rasters, legacy_banks=legacy)
        # Read-only compatibility. A new solve must still match today's placement
        # policy before it can reuse a saved baseline.
        if trace["input_hash"] != input_hash and any(len(f["crowd"]["zones"]) > 1 for f in native["floors"]):
            from packages.solver.population import PLACEMENT_VERSION
            _, input_hash = building_identity(layout, rasters, version=PLACEMENT_VERSION, legacy_banks=legacy)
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
    comparison_format = comparison.get("format")
    require(comparison_format in (BUILDING_COMPARISON, LEGACY_COMPARISON), "不支持的双层比较格式。")
    if comparison_format == BUILDING_COMPARISON:
        require(_recommendation_validator().is_valid(comparison.get("recommendation")),
                "归档中的方案建议格式无效。")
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
    rebuilt = compare_building(views, plans, comparison["policy"], threshold["value"], threshold["basis"],
                               comparison_format=comparison_format)
    for field in ("format", "threshold", "time_range_s", "density_estimator", "baseline_metrics", "recommendation"):
        require(comparison[field] == rebuilt[field], f"比较记录 {field} 与重算结果不一致。")
    for expected in rebuilt["candidates"]:
        key = expected["candidate_id"]
        for field in ("status", "metrics", "deltas", "rank", "result_id"):
            require(candidates[key].get(field) == expected.get(field), f"{key} 的 {field} 与比较重算结果不一致。")


def read_verified(path, *, for_studio=False):
    """Return the manifest and exactly the artifacts that passed verification."""
    set_team_paths(ROOT)
    with ZipFile(path) as archive:
        if for_studio:
            entries = archive.infolist()
            require(len(entries) <= 512 and sum(x.file_size for x in entries) <= 128 * 1024**2,
                    "归档展开后超过 128 MiB 或 512 个条目，请先使用命令行校验。")
        names = archive.namelist()
        require(len(names) == len(set(names)) and "manifest.json" in names, "归档缺少清单或含重复文件。")
        manifest = archive_json(archive.read("manifest.json"))
        if manifest.get("issue") == 22 and "format" not in manifest:
            from tools.issue22_archive import reconstruct
            record, artifacts = reconstruct(path)
            with SpooledTemporaryFile(max_size=4 * 1024 * 1024) as stream:
                write_archive(stream, record["run_id"], record, artifacts)
                return read_verified(stream, for_studio=for_studio)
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
            return archive_json(raw)

        verified = {key: _verify_view(key, entry, read) for key, entry in views.items()}
        comparison = None
        if len(views) > 1 or run.get("baseline_run_id") or run.get("optimization") or "comparison.json" in pending:
            require(not run.get("baseline_only"), "单次运行不应包含方案比较。")
            comparison = read("comparison.json")
            _verify_comparison(comparison, verified)
        require(not pending, f"归档包含未识别的文件 {sorted(pending)}")
        return manifest, verified, comparison


def verify(path):
    return read_verified(path)[0]


def inspect_archive(raw):
    """Validate one upload without a run, database write, model call or extracted files."""
    from .service import ApiError

    if not _review.acquire(blocking=False):
        raise ApiError(503, "archive_busy", "正在校验另一份归档，请稍后重试。")
    try:
        manifest, views, comparison = read_verified(BytesIO(raw), for_studio=True)
        recommendation = None
        if comparison is not None:
            recommendation = (comparison["recommendation"] if comparison["format"] == BUILDING_COMPARISON
                              else recommend(views, comparison["baseline_metrics"], comparison["candidates"]))
        # Never substitute the current editor or baseline for an unknown historical layout.
        return {
            "manifest": manifest, "comparison": comparison, "recommendation": recommendation,
            "views": {key: view for key, view in views.items() if view["layout"] is not None},
        }
    except ResourceBudgetExceeded as error:
        raise ApiError(422, "resource_budget_exceeded", str(error)) from error
    except (BadZipFile, EOFError, zlib.error, KeyError, TypeError, AttributeError, IndexError,
            ArithmeticError, ValidationError, RecursionError, RuntimeError, ValueError) as error:
        detail = str(error)[:200] if isinstance(error, ArchiveError) else "文件损坏、格式不符或版本不受支持。"
        raise ApiError(422, "invalid_archive", "无法打开归档。" + detail) from error
    except OSError as error:
        raise ApiError(503, "archive_io_error", "请检查本地临时目录和可用空间。") from error
    finally:
        _review.release()
