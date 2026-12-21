"""Read Building 910's two original views and reconstruct a separate Studio comparison."""
from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

from apps.api.crowdturb.run_archive import archive_json, archive_scene, require
from apps.api.crowdturb.workbench import build_preview
from packages.analysis.crowdturb_analysis.recommendation import LEGACY_COMPARISON

ROOT = Path(__file__).resolve().parents[1]
RUNS = {
    "baseline-V6": ("preview-4ae23a6650ec40ed9139a5b90940725a", "baseline", 6),
    "p1-candidate-V11": ("preview-5758e6e76cce46ef835532ce17708472", "V0001", 11),
}
FILES = {name + suffix for name in RUNS for suffix in (".building.json", ".trajectory.json")}
FILES.update(("baseline-V6.tail-66-100s.json", "baseline-V6.p1-bank-hits.json"))


def read_package(archive, manifest):
    """The two supplemental reports are checksummed, never used as solver input."""
    require(manifest.get("issue") == 22 and "format" not in manifest
            and set(manifest["runs"]) == set(RUNS), "这不是 Issue #22 的两方案专项包。")
    entries = manifest["files"]
    require(set(archive.namelist()) == FILES | {"manifest.json"} and len(archive.infolist()) == len(FILES) + 1
            and len(entries) == len(FILES) and {item["file"] for item in entries} == FILES,
            "专项包文件缺失、重复或包含非预期条目。")
    for entry in entries:
        name = entry["file"]
        require(archive.getinfo(name).file_size == entry["bytes"], f"{name} 长度不符。")
        require(hashlib.sha256(archive.read(name)).hexdigest() == entry["sha256"], f"{name} 的 SHA-256 不符。")

    scenes, traces = {}, {}
    for name, (run_id, key, revision) in RUNS.items():
        row = manifest["runs"][name]
        require(row["run_id"] == run_id and row["view"] == key and row["layout_revision"] == revision
                and row["building_file"] == name + ".building.json" and row["trajectory_file"] == name + ".trajectory.json",
                f"{name} 对应的运行、版本或文件名不符。")
        scene = archive_json(archive.read(row["building_file"]))
        trace = archive_json(archive.read(row["trajectory_file"]))
        frames = trace["frames"]
        require(scene["meta"]["revision"] == revision == trace["scene_revision"]
                and trace["result_id"] == key and trace["input_hash"] == row["input_hash"]
                and trace["source"] == "stddn" and trace["schema_version"] == "0.2.0"
                and trace["grid"] == manifest["grid"] and trace["grid"]["dx"] == trace["grid"]["dy"] == 0.6,
                f"{name} 场景、轨迹或网格身份不符。")
        require(len(frames) == row["frame_count"] == 251 and len(frames[0]["agents"]) == row["start_people"] == 300
                and frames[-1]["time_s"] == 100 and len(frames[-1]["agents"]) == row["end_people"]
                and len(trace["exit_events"]) == row["exit_event_count"]
                and max(e["time_s"] for e in trace["exit_events"]) == row["last_exit_time_s"],
                f"{name} 的人员、离场事件或时间范围与清单不符。")
        passages = scene["floors"][0]["geometry"]["passages"]
        require([p for p in passages if p["id"] == "P1"] == [row["P1"]], f"{name} 的 P1 与清单不一致。")
        scenes[key], traces[key] = archive_scene(scene), trace
    return scenes, traces


def reconstruct(path):
    """Use the existing A/E/D pipeline, supplying archived trajectories instead of running C."""
    with (nullcontext(path) if hasattr(path, "read") else Path(path).open("rb")) as source:
        source.seek(0)
        digest = hashlib.file_digest(source, "sha256").hexdigest()
        source.seek(0)
        with ZipFile(source) as archive:
            manifest = archive_json(archive.read("manifest.json"))
            scenes, traces = read_package(archive, manifest)

    def recorded(request):
        trace = traces[request.result_id]
        require(request.input_hash == trace["input_hash"] and request.grid == trace["grid"]
                and request.walkable == trace["walkable"] and request.revision == trace["scene_revision"]
                and request.scene_id == trace["scene_id"] and sorted(request.exit_ids) == sorted(trace["exit_ids"])
                and request.initial_agents == trace["frames"][0]["agents"]
                and request.horizon_s == trace["frames"][-1]["time_s"]
                and request.step_s == trace["simulation_settings"]["dt_s"]
                and request.seed == trace["simulation_settings"]["seed"],
                f"{request.result_id} 当前代码重建的输入与历史轨迹不符。")
        return trace

    result = build_preview(ROOT, scenes["baseline"], recorded, candidate=scenes["V0001"],
                           replay_grid_only_banks=True, comparison_format=LEGACY_COMPARISON)
    views, comparison = result["views"], result["comparison"]
    row, = comparison["candidates"]
    require(set(views) == set(traces) and row["metrics"] is not None,
            "无法重建可比的 V0001 方案，请检查布局、轨迹及模块版本。" + " ".join(row["reasons"]))
    for name, (_, key, _) in RUNS.items():
        grid = views[key]["scene"]
        # The in-process layout uses tuples for cells. The archive and HTTP contract use arrays.
        require(grid["building"] == manifest["building_grid_mapping"]
                and json.loads(json.dumps(grid["exits"])) == manifest["runs"][name]["exits"],
                f"{name} 楼层映射或出口格与清单不符。")
    baseline = traces["baseline"]
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    record = {
        "run_id": "issue22-" + digest[:16], "kind": "workbench", "status": "succeeded", "source": "stddn",
        "created_at": now, "updated_at": now, "scene_id": baseline["scene_id"], "scene_version": result["scene"]["version"],
        "scene_name": "Building 910 · 专项轨迹复核（本地重建分析）",
        "scene_revision": baseline["scene_revision"], "candidate_revision": traces["V0001"]["scene_revision"],
        "input_hash": baseline["input_hash"], "model_sha256": baseline["model_sha256"],
        "views": list(views), "comparison": comparison, "problems": result["problems"], "applicable_candidates": [],
        "reconstruction": {
            "source": "building-910-issue-22-json", "package_sha256": digest,
            "source_runs": {key: rid for rid, key, _ in RUNS.values()},
            "rebuilt": ["grid-scene", "analysis", "comparison"],
        },
    }
    # A review copy has no version history, editable plans or original machine metadata.
    return record, {"scene": result["scene"], "views": views, "editable_scenes": {}}
