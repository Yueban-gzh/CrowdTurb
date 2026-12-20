"""Review a width change across matched fixed-population STDDN ZIP archives."""
import argparse
from copy import deepcopy
import csv
from functools import partial
import hashlib
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile
import zlib

import numpy as np
from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.archive_review import read_verified
from apps.api.crowdturb.building_workbench import building_geometry
from apps.api.crowdturb.run_archive import archive_json, require
from packages.analysis.crowdturb_analysis.comparison import comparability_errors
from packages.analysis.crowdturb_analysis.density import aggregate, estimator_config


EPS = 1e-9
MINIMUM_STARTS = 3
TIME_MARGIN_S = 1.0
DENSITY_CONTROLS = {"cell": (estimator_config(), (1.5, 3.0, 4.0)),
                    "gaussian_0.6m": (estimator_config("gaussian_visible", 0.6), (1.5, 3.0))}


def read_standard_archive(path):
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        with ZipFile(stream) as archive:
            require(archive_json(archive.read("manifest.json")).get("format") == "crowdturb-run-archive-1",
                    "请提供 Studio 标准运行 ZIP。")
        stream.seek(0)
        manifest, views, _ = read_verified(stream)
    return manifest["run"]["run_id"], views, digest


def get_view(reference, directory, archives):
    require(isinstance(reference, dict) and isinstance(reference.get("zip"), str) and reference["zip"],
            "请提供 ZIP 路径。")
    key = reference.get("view", "baseline")
    require(isinstance(key, str) and key, "请提供有效的方案键。")
    path = (directory / reference["zip"]).resolve()
    try:
        if path not in archives:
            archives[path] = read_standard_archive(path)
        run_id, views, digest = archives[path]
        require(key in views, f"运行 {run_id} 缺少方案 {key}。")
        view = views[key]
        require(view["layout"] is not None, f"运行 {run_id}/{key} 没有原生场景。")
    except ValidationError as exc:
        location = "/".join(map(str, exc.absolute_path)) or "根节点"
        raise ValueError(f"{path.name}/{key}：归档数据在 {location} 不符合契约。") from exc
    except (OSError, BadZipFile, EOFError, zlib.error, ValueError, RuntimeError, KeyError, TypeError,
            IndexError, AttributeError, ArithmeticError) as exc:
        raise ValueError(f"{path.name}/{key}：{exc}") from exc
    origin = {"zip": reference["zip"], "zip_sha256": digest, "run_id": run_id, "view": key,
              "input_hash": view["trajectory"]["input_hash"]}
    return view, origin


def width_target(geometry, parameter):
    if parameter["type"] == "stair_width":
        return geometry["stair"], "width_m"
    floor = geometry["floors"][parameter["floor_index"]]
    objects = floor["geometry"].get("passages", []) if parameter["type"] == "passage_width" else floor["exits"]
    matches = [obj for obj in objects if obj["id"] == parameter["target_id"]]
    require(len(matches) == 1, f"找不到唯一的指定构件 {parameter['target_id']}。")
    return matches[0], "width"


def check_width_change(baseline, candidate, parameter):
    expected = deepcopy(baseline)
    source, key = width_target(expected, parameter)
    target, _ = width_target(candidate, parameter)
    old, new = source[key], target[key]
    require(old != new, "指定构件的宽度没有改变，请核对构件与归档。")
    source[key] = new
    require(expected == candidate, "候选还修改了指定宽度以外的建筑几何。")
    return old, new


def paired_settings(view):
    trace, analysis, layout = view["trajectory"], view["analysis"], view["layout"]
    return {"model_sha256": trace["model_sha256"], "grid": trace["grid"],
            "simulation_settings": {key: value for key, value in trace["simulation_settings"].items() if key != "seed"},
            "time_range_s": analysis["time_range_s"], "threshold": analysis["threshold"],
            "density_estimator": analysis["density_estimator"], "population": len(trace["frames"][0]["agents"]),
            "floor_parameters": [floor["params"] for floor in layout["floors"]]}


def measure(view):
    trace, analysis = view["trajectory"], view["analysis"]
    frames, grid = trace["frames"], trace["grid"]
    population = len(frames[0]["agents"])
    require(population > 0, "空人群运行不能用于推荐复核。")
    exits = sorted(event["time_s"] for event in trace["exit_events"])
    remaining = population - len(exits)
    horizon = frames[-1]["time_s"]
    cell_area = grid["dx"] * grid["dy"]
    walkable = np.asarray(trace["walkable"], dtype=bool)
    intervals = np.diff([frame["time_s"] for frame in frames])
    congestion = {"official": analysis["metrics"]["congestion_area_time"]["value"]}
    for method, (config, thresholds) in DENSITY_CONTROLS.items():
        regular = [threshold for threshold in thresholds
                   if config != analysis["density_estimator"] or threshold != analysis["threshold"]["value"]]
        areas = {threshold: [] for threshold in regular}
        if regular:
            for frame in frames[:-1]:
                density, _ = aggregate(frame["agents"], grid, walkable, config)
                for threshold in regular:
                    areas[threshold].append(np.count_nonzero(density > threshold) * cell_area)
        for threshold, values in areas.items():
            congestion[f"{method}/{threshold:g}"] = float(np.dot(values, intervals))
    return {"remaining": remaining, "completion_s": exits[-1] if remaining == 0 else None,
            "mean_presence_s": (math.fsum(exits) + remaining * horizon) / population,
            "congestion_m2s": congestion}


def compare_group(group, settings, baseline_geometry, candidate_geometries, parameter, load_view):
    baseline, origin = load_view(group["baseline"])
    trace = baseline["trajectory"]
    geometry = building_geometry(baseline["layout"])
    current = paired_settings(baseline)
    if settings is not None:
        require(current == settings, "跨组模型、网格、观察时长、人数或分析口径不一致。")
        require(geometry == baseline_geometry, "跨组的基准建筑几何不一致。")
    baseline_snapshot = measure(baseline)
    positions = tuple(sorted(tuple(agent["position_m"]) for agent in trace["frames"][0]["agents"]))
    rows = {}
    for identifier, reference in group["candidates"].items():
        try:
            candidate, provenance = load_view(reference)
            candidate_trace = candidate["trajectory"]
            different = comparability_errors(trace, candidate_trace)
            require(not different, "基准与候选组内不可比：" + "；".join(different))
            require(current == paired_settings(candidate), "组内人数、时长、运行参数或分析口径不一致。")
            require([floor["crowd"] for floor in baseline["layout"]["floors"]]
                    == [floor["crowd"] for floor in candidate["layout"]["floors"]], "候选人群配置与基准不一致。")
            proposed = building_geometry(candidate["layout"])
            if parameter["type"] == "layout":
                require(geometry != proposed, "候选布局没有建筑几何改动。")
                widths = {}
            else:
                old, new = check_width_change(geometry, proposed, parameter)
                widths = {"baseline_width_m": old, "candidate_width_m": new}
            require(proposed == candidate_geometries.setdefault(identifier, proposed),
                    "同一候选在不同起点下使用了不同的建筑几何或目标宽度。")
            result = measure(candidate)
            time_key = ("completion_s" if baseline_snapshot["remaining"] == result["remaining"] == 0
                        else "mean_presence_s")
            congestion = {key: round(value - baseline_snapshot["congestion_m2s"][key], 9)
                          for key, value in result["congestion_m2s"].items()}
            rows[identifier] = {"origin": provenance, **widths,
                                "metrics": result, "remaining_delta": result["remaining"] - baseline_snapshot["remaining"],
                                "time_metric": time_key,
                                "time_delta_s": round(result[time_key] - baseline_snapshot[time_key], 9),
                                "congestion_delta_m2s": congestion}
        except (ValueError, TypeError, KeyError, IndexError) as exc:
            raise ValueError(f"候选 {identifier}：{exc}") from exc
    return ({"group": group["name"], "baseline": origin, "baseline_metrics": baseline_snapshot,
             "initial_state_hash": trace["initial_state_hash"], "model_sha256": trace["model_sha256"],
             "candidates": rows}, current, geometry, positions)


def sign(value, margin=0):
    return 0 if abs(value) <= margin + EPS else (-1 if value < 0 else 1)


def summarize_candidate(identifier, groups, minimum_starts, time_margin_s):
    pairs = [(group, group["candidates"][identifier]) for group in groups if identifier in group["candidates"]]
    reasons = []
    observations = [(sign(row["remaining_delta"]),
                     sign(row["time_delta_s"], time_margin_s) if row["time_metric"] == "completion_s" else 0, sign(value))
                    for _, row in pairs for value in row["congestion_delta_m2s"].values()]
    if len(pairs) < len(groups):
        reasons.append("候选未覆盖全部提交的配对起点")
    if len(pairs) < minimum_starts:
        reasons.append(f"候选只有 {len(pairs)} 组不同起点，少于试行要求的 {minimum_starts} 组")
    if any(left > 0 for left, _, _ in observations):
        reasons.append("至少一组的期末剩余人数增加")
    if any(timing > 0 for _, timing, _ in observations):
        reasons.append("至少一组的时间指标在试验差异带之外变差")
    congestion_signs = {value for _, _, value in observations}
    if {-1, 1} <= congestion_signs:
        reasons.append("累计拥堵差值随起点或口径反向")
    elif 1 in congestion_signs:
        reasons.append("至少一种已测条件的累计拥堵量升高")

    fastest = len(pairs) == len(groups) and len(pairs) >= 2
    for group, row in pairs:
        peers = [group["baseline_metrics"]["completion_s"]]
        peers.extend(other["metrics"]["completion_s"] for key, other in group["candidates"].items() if key != identifier)
        arrival = row["metrics"]["completion_s"]
        fastest &= arrival is not None and any(t is not None for t in peers) and all(
            t is None or t - arrival > time_margin_s + EPS for t in peers)
    state = "综合优势待复核" if reasons else "未形成一致改善"
    if not reasons and all(-1 in observation for observation in observations):
        state = "已测条件一致支持改善"
    widths = {key: pairs[0][1][key] for key in ("baseline_width_m", "candidate_width_m") if key in pairs[0][1]}
    return {"candidate": identifier, **widths, "matched_starts": len(pairs),
            "fastest_in_all_supplied_groups": fastest, "overall": state, "reasons": reasons,
            "evidence": [{"group": group["group"], "baseline": group["baseline"], "candidate": row["origin"]}
                         for group, row in pairs]}


def review(spec, directory=None, *, load_view=None):
    parameter = spec["parameter"]
    kind = parameter["type"]
    require(kind in ("stair_width", "passage_width", "exit_width", "layout"), "请选择完整布局、楼梯、通道或出口宽度。")
    if kind in ("passage_width", "exit_width"):
        require(type(parameter.get("floor_index")) is int and parameter["floor_index"] in (0, 1)
                and isinstance(parameter.get("target_id"), str) and parameter["target_id"], "请选择楼层和构件编号。")
    minimum = spec.get("minimum_starts", MINIMUM_STARTS)
    margin = spec.get("time_margin_s", TIME_MARGIN_S)
    require(type(minimum) is int and minimum >= 2 and type(margin) in (int, float)
            and math.isfinite(margin) and margin >= 0, "试行起点组数或时间差异带无效。")
    groups = spec["groups"]
    require(isinstance(groups, list) and groups, "请至少提供一组基准与候选。")
    results, names, starts = [], set(), set()
    settings, base_geometry, candidates = None, None, {}
    for group in groups:
        name = group["name"]
        require(isinstance(name, str) and name and name not in names, "起点组名为空或重复。")
        names.add(name)
        require(isinstance(group.get("candidates"), dict) and group["candidates"]
                and all(isinstance(key, str) and key for key in group["candidates"]), f"{name} 缺少有效候选。")
        try:
            resolve = load_view or partial(get_view, directory=directory, archives={})
            result, settings, base_geometry, position_key = compare_group(
                group, settings, base_geometry, candidates, parameter, resolve)
            require(position_key not in starts, "与此前的起点组使用相同的实际初始站位。")
            starts.add(position_key)
            results.append(result)
        except (ValueError, TypeError, KeyError, IndexError) as exc:
            raise ValueError(f"起点组 {name}：{exc}") from exc
    return {"parameter": parameter, "minimum_starts": minimum, "time_margin_s": margin,
            "assessment_time_basis": "completion_only",
            "shared_settings": settings, "horizon_s": settings["time_range_s"][-1], "population": settings["population"],
            "density_controls": {method: {"estimator": estimator, "thresholds": thresholds}
                                 for method, (estimator, thresholds) in DENSITY_CONTROLS.items()}, "groups": results,
            "candidates": [summarize_candidate(identifier, results, minimum, margin) for identifier in candidates]}


def write_csv(stream, result):
    writer = csv.DictWriter(stream, fieldnames=("候选", "基准宽度_m", "候选宽度_m", "已测起点组数",
                                                "单项结论", "综合判断", "待复核原因", "运行编号与方案键"))
    writer.writeheader()
    for row in result["candidates"]:
        sources = [f"{item['group']} {item['baseline']['run_id']}/{item['baseline']['view']} → "
                   f"{item['candidate']['run_id']}/{item['candidate']['view']}" for item in row["evidence"]]
        writer.writerow({"候选": row["candidate"], "基准宽度_m": row.get("baseline_width_m"),
                         "候选宽度_m": row.get("candidate_width_m"), "已测起点组数": row["matched_starts"],
                         "单项结论": "各组清空最快" if row["fastest_in_all_supplied_groups"] else "",
                         "综合判断": row["overall"], "待复核原因": "；".join(row["reasons"]),
                         "运行编号与方案键": "；".join(sources)})


def main(argv=None):
    parser = argparse.ArgumentParser(description="从标准运行 ZIP 只读复核多个配对起点")
    parser.add_argument("plan", type=Path, help="分组及对比类型 JSON")
    parser.add_argument("--out-dir", type=Path, required=True, help="新建输出目录")
    args = parser.parse_args(argv)
    try:
        require(not args.out_dir.exists(), f"输出目录已存在：{args.out_dir}")
        result = review(archive_json(args.plan.read_bytes()), args.plan.resolve().parent)
        args.out_dir.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=args.out_dir.parent) as temporary:
            stage = Path(temporary) / "review"
            stage.mkdir()
            (stage / "review.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            with (stage / "candidates.csv").open("w", encoding="utf-8-sig", newline="") as stream:
                write_csv(stream, result)
            require(not args.out_dir.exists(), f"输出目录已存在：{args.out_dir}")
            stage.rename(args.out_dir)
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, RuntimeError, ArithmeticError) as exc:
        print(f"归档复核失败：{exc}", file=sys.stderr)
        return 1
    print(f"完成 {len(result['groups'])} 组配对复核，输出 {args.out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
