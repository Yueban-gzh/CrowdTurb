"""Read-only, per-run exports. Never resolve a layout against the current editor."""
from __future__ import annotations

import hashlib
import json
import math
import re
from copy import deepcopy
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from jsonschema import Draft202012Validator

from .building_workbench import BUILDING_VERSION

FORMAT = "crowdturb-run-archive-1"
RUN_FIELDS = (
    "run_id", "created_at", "updated_at", "source", "status", "scene_id", "scene_name",
    "scene_revision", "confirmed_scene_revision", "baseline_run_id", "candidate_revision", "candidate_revisions",
    "input_hash", "model_sha256", "baseline_only", "optimization", "problems", "reconstruction",
)


class ArchiveError(ValueError):
    """A stored run is not ready or lacks a consistent set of artifacts."""


def require(value, message):
    if not value:
        raise ArchiveError(message)


def archive_json(raw):
    # Python also accepts NaN, +/-Infinity and float overflow. Browsers cannot
    # reliably round-trip those values through the JSON replay endpoint.
    def finite(number):
        value = float(number)
        require(math.isfinite(value), "归档 JSON 包含非有限数值。")
        return value

    return json.loads(raw, parse_constant=finite, parse_float=finite)


def filename(run_id):
    require(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run_id), "运行编号无效。")
    return f"crowdturb-{run_id}.zip"


def validate_manifest(manifest):
    schema = Path(__file__).resolve().parents[3] / "contracts/run-archive.schema.json"
    validator = Draft202012Validator(json.loads(schema.read_text(encoding="utf-8")))
    require(validator.is_valid(manifest), "归档清单缺少必要信息，或数据版本不受支持。")


def archive_scene(scene):
    # Omit previews and upload jobs. Keep dimensions, calibration and simulation geometry.
    result = deepcopy({k: v for k, v in scene.items() if k != "floorplan_sources"})
    for floor in result["floors"]:
        require(floor["geometry"] and floor["crowd"] and floor["params"], "楼层输入不完整。")
        plan = floor.get("meta", {}).get("floorplan")
        if plan:
            plan.pop("data_url", None)
    return result


def _check_native_scene(scene, grid_scene, trajectory):
    """Check stored facts without applying today's rasterization rules to old runs."""
    require(scene["version"] == BUILDING_VERSION and len(scene["floors"]) == 2
            and scene["meta"]["revision"] == trajectory["scene_revision"], "原生场景与轨迹版本不一致。")
    stair = grid_scene["building"]["stair"]
    require(all(scene["stair"][k] == stair[k] for k in ("x_m", "lower_y_m", "upper_y_m", "width_m")),
            "原生场景与计算网格的楼梯不一致。")
    lower = scene["floors"][0]
    exits = sorted((e["id"], e["width"]) for e in lower["exits"])
    require(exits == sorted((e["exit_id"], e["width_m"]) for e in grid_scene["exits"])
            and [key for key, _ in exits] == sorted(trajectory["exit_ids"]), "一楼出口与归档产物不一致。")
    grid = trajectory["grid"]
    require(all(f["geometry"]["resolution"] == grid["dx"] == grid["dy"] for f in scene["floors"]),
            "原生场景与计算网格的分辨率不一致。")
    require(math.isclose(lower["params"]["T"], trajectory["frames"][-1]["time_s"], abs_tol=1e-9)
            and sum(z["count"] for f in scene["floors"] for z in f["crowd"]["zones"])
            == len(trajectory["frames"][0]["agents"]), "原生场景与轨迹的人数或时长不一致。")


def check_candidate(scene, row):
    # Parameter candidates can share a revision with the baseline.
    if "candidate_revision" in row:
        require(row["candidate_revision"] == scene["meta"]["revision"], "候选布局与比较版本不一致。")
    for change in row.get("changes", []):
        if "stair_width_m" in change:
            require(scene["stair"]["width_m"] == change["stair_width_m"], "候选楼梯宽度与比较记录不一致。")
            continue
        floor = scene["floors"][change["floor_index"]]
        for field, objects in (("passage_id", floor["geometry"].get("passages", [])),
                               ("exit_id", floor["exits"]), ("facility_id", floor["geometry"].get("facilities", []))):
            if field in change:
                obj = next((item for item in objects if item["id"] == change[field]), None)
                require(obj and all(obj.get(k) == v for k, v in change.items() if k not in ("floor_index", field)),
                        "候选构件与比较记录不一致。")


def view_entry(key, view, native_scene):
    """Check the stored identities and population balance, then describe this view."""
    require(re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key), "方案编号无效。")
    t, grid_scene, analysis = view["trajectory"], view["scene"], view["analysis"]
    if native_scene is not None:
        _check_native_scene(native_scene, grid_scene, t)
    require(t["source"] == "stddn" and t["result_id"] == key == analysis["derived_from"],
            "方案、轨迹或分析的来源不一致。")
    require(t["input_hash"] == grid_scene["provenance"]["input_hash"] and
            all(grid_scene[k] == t[k] for k in ("scene_id", "scene_revision", "grid", "walkable")),
            "回放网格与归档轨迹不一致。")
    require(all(analysis[k] == t[k] for k in ("source", "scene_id", "scene_revision", "input_hash",
                "initial_state_hash", "model_sha256", "simulation_settings", "grid")),
            "分析与归档轨迹的输入不一致。")
    grid = t["grid"]
    require(len(t["walkable"]) == grid["ny"] and all(len(row) == grid["nx"] for row in t["walkable"])
            and grid["dx"] > 0 and grid["dy"] > 0, "轨迹网格尺寸无效。")
    frames = t["frames"]
    require(frames[0]["time_s"] == 0 and analysis["time_range_s"] == [0, frames[-1]["time_s"]],
            "分析与轨迹的记录时段不一致。")
    active = {a["agent_id"] for a in frames[0]["agents"]}
    initial = len(active)
    events = sorted(t["exit_events"], key=lambda e: e["time_s"])
    previous, index = -1, 0
    for frame in frames:
        time = frame["time_s"]
        require(time > previous, "轨迹保存时刻异常。")
        previous = time
        while index < len(events) and events[index]["time_s"] <= time:
            event = events[index]
            require(event["time_s"] > 0 and event["agent_id"] in active and event["exit_id"] in t["exit_ids"],
                    "离场事件与人员或出口不匹配。")
            active.remove(event["agent_id"])
            index += 1
        agents = frame["agents"]
        require(len(agents) == len(active) and {a["agent_id"] for a in agents} == active,
                "人员记录与离场事件不匹配。")
        for agent in agents:
            x, y = agent["position_m"]
            require(math.isfinite(x) and math.isfinite(y), "轨迹坐标无效。")
    require(index == len(events), "离场事件超出记录时段。")
    counts = {"exited_people": index, "remaining_at_end": len(active)}
    require(all(analysis["metrics"][k]["value"] == v for k, v in counts.items()), "归档分析人数不一致。")
    return {
        "initial_people": initial, **counts, "frame_count": len(frames), "time_range_s": analysis["time_range_s"],
        "native_scene": native_scene is not None, "scene_revision": t["scene_revision"],
        "input_hash": t["input_hash"], "initial_state_hash": t["initial_state_hash"],
        "behavior_hash": t.get("behavior_hash"), "model_sha256": t["model_sha256"],
        "simulation_settings": t["simulation_settings"], "grid": grid,
        "trajectory_version": t["schema_version"], "analysis_version": analysis["schema_version"],
    }


def _put_json(z, name, data, files):
    """Compress large trajectories one frame at a time; hash the exact UTF-8 bytes."""
    digest = hashlib.sha256()
    with z.open(name, "w") as stream:
        def write(value):
            stream.write(value)
            digest.update(value)

        def encode(value):
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")

        if name.endswith("/trajectory.json"):
            header = encode({k: v for k, v in data.items() if k != "frames"})
            write(header[:-1] + b',"frames":[')
            for i, frame in enumerate(data["frames"]):
                write((b"," if i else b"") + encode(frame))
            write(b"]}")
        else:
            write(encode(data))
    files[name] = {"sha256": digest.hexdigest(), "bytes": z.getinfo(name).file_size}


def _write(z, record, artifacts, *, current_recommendation):
    views = artifacts["views"]
    require("baseline" in views and set(record.get("views", views)) == set(views),
            "运行清单缺少对应的方案产物。")
    require(artifacts["scene"], "归档缺少原生双层场景。")
    require(record["source"] == "stddn" and record.get("status", "succeeded") == "succeeded",
            "只能导出已完成的 STDDN 运行。")
    base = views["baseline"]["trajectory"]
    require(all(record.get(k, base[k]) == base[k] for k in ("input_hash", "scene_revision", "model_sha256")),
            "运行与基准输入不匹配。")
    execution = artifacts.get("execution")
    original = artifacts.get("baseline_execution") if record.get("baseline_run_id") else execution
    files, entries, notes = {}, {}, []
    comparison = record.get("comparison")
    if current_recommendation and comparison:
        from packages.analysis.crowdturb_analysis.recommendation import LEGACY_COMPARISON, upgrade_comparison

        if comparison.get("format") == LEGACY_COMPARISON:
            comparison = upgrade_comparison(comparison, views)
            notes.append("方案建议按当前规则复核。轨迹和指标沿用该次运行的保存结果。")
    candidates = {row["candidate_id"]: row for row in comparison["candidates"]} if comparison is not None else {}
    require(set(views) - {"baseline"} <= candidates.keys(), "已计算的方案缺少比较记录。")
    if not execution or not original:
        notes.append("部分历史运行未记录执行环境，缺失项保留为空。")
    if record.get("reconstruction"):
        notes.append("专项包复核记录。场景与轨迹来自原包，网格、分析及比较由本地代码重建。"
                     "编号及创建时间属于本次复核，原始运行编号见 run.reconstruction。")
    for key, view in views.items():
        t = view["trajectory"]
        folder = f"views/{key}"
        if key == "baseline":
            scene = artifacts["scene"]
        else:
            editable = artifacts.get("editable_scenes", {}).get(key)
            layout = view.get("layout")
            require(not layout or not editable or layout == editable, "候选的两份布局记录不一致。")
            scene = layout or editable
            if scene is not None:
                check_candidate(scene, candidates[key])
        entries[key] = view_entry(key, view, scene)
        if scene is not None:
            _put_json(z, f"{folder}/scene.json", archive_scene(scene), files)
        else:
            notes.append(f"{key} 没有保存原生候选布局，仅保留该方案的网格、轨迹与分析。")
        _put_json(z, f"{folder}/grid-scene.json", view["scene"], files)
        _put_json(z, f"{folder}/trajectory.json", t, files)
        _put_json(z, f"{folder}/analysis.json", view["analysis"], files)
    if comparison is not None:
        _put_json(z, "comparison.json", comparison, files)
    manifest = {"format": FORMAT, "run": {k: record[k] for k in RUN_FIELDS if k in record},
                "execution": execution, "baseline_execution": original, "views": entries,
                "notes": notes, "files": files}
    validate_manifest(manifest)
    with z.open("manifest.json", "w") as stream:
        stream.write(json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8"))


def write_archive(target, run_id, record, artifacts, *, current_recommendation=False):
    """The caller owns the binary file and publishes it only after successful completion."""
    try:
        require(record["run_id"] == run_id, "运行编号与记录不一致。")
        with ZipFile(target, "w", compression=ZIP_DEFLATED, compresslevel=3) as z:
            _write(z, record, artifacts, current_recommendation=current_recommendation)
    except ArchiveError:
        raise
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError) as exc:
        raise ArchiveError("该运行的归档数据不完整或格式有误，无法导出。") from exc
    target.seek(0)
