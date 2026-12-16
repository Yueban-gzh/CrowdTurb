"""Summarize a fresh Issue #22 matrix independently of the historical exact replay."""
from __future__ import annotations

import argparse
import gzip
import json
from itertools import groupby
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from apps.api.crowdturb.building_workbench import building_identity, prepare_building
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from packages.analysis.crowdturb_analysis.comparison import comparability_errors
from packages.analysis.crowdturb_analysis.core import analyze, require
from packages.analysis.crowdturb_analysis.stationary import stationary_tail
from packages.solver.population import agent_radius
from tools.issue22_matrix import CASES, DISTRIBUTIONS, digest, read_original, variant, worker_hash
from tools.issue22_scenarios import SMALL_CASES, scenario

LABELS = {"base": "原布局", "p1": "仅 P1", "e1": "仅 E1", "both": "E1 与 P1",
          "straight": "直道", "corner": "转角", "door": "门口", "merge": "合流", "stairs": "楼梯"}
GROUPS = {"original": "原起点", "shifted": "Z1 东移", "small": "小场"}
DIFFS = {"p1": "only_P1_vs_original", "e1": "only_E1_vs_original", "both": "E1_and_P1_vs_original"}
MEASURES = ("exited", "remaining", "stationary", "bank_people", "bank_hits", "spacing_hits",
            "congestion_m2s")
SPACING_TOLERANCE_M = 1e-6


def bank_boxes(banks):
    """Ignore names/order, but keep the two physical strips in the exported coordinate system."""
    return sorted(tuple(b[k] for k in ("x", "y", "w", "h")) for b in banks)


def reference_banks(manifest, case):
    """The original physical measurement must not disappear with a change in rasterization."""
    narrow = case in ("base", "e1")
    source = "baseline-V6" if narrow else "p1-candidate-V11"
    banks = manifest["runs"][source]["solid_banks_m"]
    # Independent Building 910 fixture from the two original layouts, in metres.
    expected = [(5.5, 10.5, 0.4, 6), (7.1, 10.5, 0.4, 6)] if narrow else []
    require(bank_boxes(banks) == expected, f"{source} 的专项包隔挡位置或尺寸不符")
    return banks


def bank_observations(trace, banks):
    hits = []
    if banks:
        for frame in trace["frames"]:
            for agent in frame["agents"]:
                x, y = agent["position_m"]
                for index, bank in enumerate(banks):
                    if bank["x"] < x < bank["x"] + bank["w"] and bank["y"] < y < bank["y"] + bank["h"]:
                        hits.append({"time_s": frame["time_s"], "agent_id": agent["agent_id"],
                                     "position_m": [x, y], "bank_index": index})
    return {"bank_hits": len(hits), "bank_people": len({h["agent_id"] for h in hits}), "hits": hits}


def bank_geometry(trace, reference, generated):
    """Keep both measurements if the live geometry no longer describes the same solids."""
    old, new = bank_boxes(reference), bank_boxes(generated)
    if len(old) == len(new) and np.allclose(old, new, rtol=0, atol=1e-9):
        return {"banks_match_history": True}
    return {"banks_match_history": False, "reference_banks_m": reference,
            "generated_banks_m": generated,
            "generated_bank_observations": bank_observations(trace, generated) if generated else None}


def sample_checks(trace, banks):
    """Count centre hits per observation, and close pairs once per pair per saved frame."""
    spacing = 2 * agent_radius(trace["grid"]["dx"], trace["grid"]["dy"])
    violations, minimum = 0, None
    for frame in trace["frames"]:
        agents = frame["agents"]
        if len(agents) >= 2:
            points = np.array([a["position_m"] for a in agents])
            i, j = np.triu_indices(len(agents), k=1)
            distances = np.linalg.norm(points[i] - points[j], axis=1)
            closest = float(distances.min())
            minimum = min(minimum, closest) if minimum is not None else closest
            violations += int(np.count_nonzero(distances < spacing - SPACING_TOLERANCE_M))
    return {"min_distance_m": minimum, "model_spacing_m": spacing, "spacing_hits": violations,
            **bank_observations(trace, banks)}


def path_errors(case, trace, building):
    """Small-fixture checks on recorded samples. Never join floors by straight-line segments."""
    paths = {}
    for frame in trace["frames"]:
        for agent in frame["agents"]:
            paths.setdefault(agent["agent_id"], []).append(agent["position_m"])
    errors = []
    for aid, path in paths.items():
        if case == "stairs":
            def level(y):
                row = int(y // trace["grid"]["dy"])
                lower, upper = building["floors"]
                for name, part in (("upper", upper), ("stairs", building["stair"]), ("lower", lower)):
                    if part["row"] <= row < part["row"] + part["rows"]:
                        return name
                return "padding"

            valid = [k for k, _ in groupby(level(y) for x, y in path)] == ["upper", "stairs", "lower"]
        elif case == "straight":
            valid = all(3 < x < 7 for x, y in path)
        else:
            gate = [x for x, y in path if 3.5 <= y < 4.5]
            low, high = (7, 10) if case == "corner" else (4, 6)
            valid = bool(gate) and all(low <= x < high for x in gate)
        if not valid:
            errors.append(aid)
    return errors


def summarize(trace, banks, threshold, *, small=False, analysis=None):
    # D checks the schema, unique IDs, exits, walkability and per-frame conservation.
    tail = stationary_tail(trace, min_duration_s=5 if small else 20)
    require(trace["source"] == "stddn" and trace["exit_ids"] == ["E1"], "运行来源或出口不符")
    require(tail["initial"] == tail["exited"] + tail["remaining"], "离场收支不符")
    if analysis is None:
        _, analysis = analyze(trace, threshold, "一层参数", include_field=False)
    require(analysis["threshold"]["value"] == threshold and analysis["input_hash"] == trace["input_hash"]
            and analysis["model_sha256"] == trace["model_sha256"] and analysis["source"] == "stddn"
            and analysis["derived_from"] == trace["result_id"], "分析与轨迹或阈值不符")
    metrics = analysis["metrics"]
    require(metrics["remaining_at_end"]["value"] == tail["remaining"]
            and metrics["exited_people"]["value"] == tail["exited"], "分析人数不符")
    checks = sample_checks(trace, banks)
    last = max((e["time_s"] for e in trace["exit_events"]), default=None)
    return {
        **{k: trace[k] for k in ("input_hash", "initial_state_hash", "behavior_hash",
                                 "simulation_settings", "model_sha256")},
        **{k: tail[k] for k in ("initial", "exited", "remaining", "stationary", "min_duration_s",
                                "observed_until_s", "longest_observed_duration_s", "cells")},
        **checks, "threshold": threshold, "frames": len(trace["frames"]), "last_exit_s": last,
        "completion_s": last if tail["remaining"] == 0 else None,
        "congestion_m2s": round(metrics["congestion_area_time"]["value"], 9),
        "walkable": sum(sum(row) for row in trace["walkable"]),
        "bank_stalled_overlap": len({h["agent_id"] for h in checks["hits"]} &
                                    {p["agent_id"] for p in tail["people"]}),
    }


def checked_view(directory, name, expected, package_hash, worker):
    record = json.loads((directory / f"{name}.json").read_bytes())
    require("error" not in record, f"{name} 计算失败，{record.get('error')}")
    target = directory / f"{name}.json.gz"
    require(record["run_id"] == name and record["package_sha256"] == package_hash
            and record["result_sha256"] == digest(target), f"{name} 文件身份或摘要不符")
    require(record["worker_sha256"] == worker, f"{name} 请用执行该矩阵时的仿真代码生成报告")
    with gzip.open(target, "rt", encoding="utf-8") as stream:
        preview = json.load(stream)
    native, rasters, layout, _ = prepare_building(expected, load_layout)
    view = preview["views"]["baseline"]
    trace = view["trajectory"]
    require(preview["scene"] == native and trace["model_sha256"] == record["model_sha256"]
            and trace["input_hash"] == building_identity(layout, rasters)[1]
            and trace["walkable"] == layout["walkable"] and trace["grid"] == layout["grid"]
            and trace["scene_revision"] == native["meta"]["revision"], f"{name} 输入、网格或模型不匹配")
    params = native["floors"][0]["params"]
    require(trace["frames"][-1]["time_s"] == params["T"]
            and len(trace["frames"][0]["agents"]) == sum(z["count"] for f in native["floors"] for z in f["crowd"]["zones"]),
            f"{name} 人数或观察时间不符")
    return record, view


def same_conditions(reference, candidate):
    reasons = comparability_errors(reference, candidate)
    require(not reasons, "组内不可比较，" + "、".join(reasons))
    require(reference["frames"][0] == candidate["frames"][0], "组内起点不同")


def mask_change(reference, candidate, expected):
    delta = np.asarray(candidate, dtype=int) - np.asarray(reference, dtype=int)
    added = np.argwhere(delta > 0)[:, ::-1].tolist()
    removed = np.argwhere(delta < 0)[:, ::-1].tolist()
    return {"added": added, "removed": removed, "matches_history":
            sorted(added) == sorted(expected["added_ix_iy"]) and sorted(removed) == sorted(expected["removed_ix_iy"])}


def historical_mask(baseline, changes):
    """Rebuild a mask for diagnostics only. Never feed it to the current solver."""
    result = [row.copy() for row in baseline]
    for key, value in (("added_ix_iy", True), ("removed_ix_iy", False)):
        for ix, iy in changes[key]:
            result[iy][ix] = value
    return result


def differences(before, after, *, before_tolerance=None):
    require(before["initial_state_hash"] == after["initial_state_hash"]
            and before["model_sha256"] == after["model_sha256"]
            and before["observed_until_s"] == after["observed_until_s"]
            and before["threshold"] == after["threshold"]
            and before["min_duration_s"] == after["min_duration_s"], "跨版本的输入条件不符，不能直接比较")
    changed = [k for k in ("behavior_hash", "simulation_settings", "input_hash", "frames")
               if before[k] != after[k]]
    result = {"changed": changed, "delta": {k: round(after[k] - before[k], 9) for k in MEASURES}}
    missing = []
    for key, old, new in (("model_spacing_m", before.get("model_spacing_m"), after.get("model_spacing_m")),
                          ("spacing_tolerance_m", before_tolerance, SPACING_TOLERANCE_M)):
        if old is None or new is None:
            missing.append(key)
        elif old != new:
            changed.append(key)
    if missing or "model_spacing_m" in changed or "spacing_tolerance_m" in changed:
        result["delta"]["spacing_hits"] = None
        result["spacing_note"] = ("缺少 " + "、".join(missing)) if missing else "间距判据改变"
    return result


def review_flags(row, small=False):
    flags = []
    for key, label in (("spacing_hits", "采样人际间距不足"), ("bank_hits", "中心落入 P1 隔挡"),
                       ("stationary", "末段持续静止"), ("path_errors", "小场路径异常")):
        if row.get(key):
            flags.append(label)
    if small and row["remaining"]:
        flags.append("小场未清空")
    if row.get("banks_match_history") is False:
        flags.append("当前 P1 隔挡与专项包实体不一致")
    if row.get("mask_matches_history") is False:
        flags.append("可走格与专项包不一致")
    elif row.get("mask_change", {}).get("matches_history") is False:
        flags.append("相对原布局的增减格与专项包不一致")
    return flags


def build_report(package, directory, before=None):
    set_team_paths(ROOT)
    from passages import passage_banks
    manifest, scenes, old_traces = read_original(package)
    package_hash = digest(package)
    worker = worker_hash()
    rows, history, flags = {}, {}, {}
    if before is not None:
        require(before["package_sha256"] == package_hash, "旧报告来自另一份原始包")
    for key, case in (("baseline", "base"), ("V0001", "p1")):
        row = summarize(old_traces[key], reference_banks(manifest, case),
                        scenes[key]["floors"][0]["params"]["jam_density"])
        history[f"original-{case}"] = row
    for group in GROUPS:
        for case in SMALL_CASES if group == "small" else CASES:
            name = f"{group}-{case}"
            print(f"核对 {name}", flush=True)
            small = group == "small"
            scene = scenario(case) if small else variant(scenes, group, case)
            record, view = checked_view(directory, name, scene, package_hash, worker)
            trace = view["trajectory"]
            floor = scene["floors"][0]
            banks = [] if small else reference_banks(manifest, case)
            row = summarize(trace, banks, floor["params"]["jam_density"], small=small, analysis=view["analysis"])
            row["execution"] = record
            if small:
                row["path_errors"] = path_errors(case, trace, view["scene"]["building"])
            else:
                row.update(bank_geometry(trace, banks, passage_banks(floor["geometry"]["passages"][0])))
                expected_mask = old_traces["baseline"]["walkable"]
                if case == "base":
                    reference = trace
                else:
                    same_conditions(reference, trace)
                    changes = manifest["mask_differences"][DIFFS[case]]
                    row["mask_change"] = mask_change(reference["walkable"], trace["walkable"], changes)
                    expected_mask = historical_mask(expected_mask, changes)
                row["mask_matches_history"] = trace["walkable"] == expected_mask
            if name in history:
                # Historical trajectories are remeasured under the current spacing rule.
                row["vs_archive"] = differences(history[name], row, before_tolerance=SPACING_TOLERANCE_M)
            if before is not None:
                row["vs_before"] = differences(before["runs"][name], row,
                                               before_tolerance=before.get("spacing_tolerance_m"))
            if problems := review_flags(row, small):
                flags[name] = problems
            rows[name] = row
    require(rows["original-base"]["initial_state_hash"] != rows["shifted-base"]["initial_state_hash"],
            "第二组未改变起点")
    require(len({row["model_sha256"] for row in rows.values()}) == 1, "矩阵中混入了其他模型")
    return {"package_sha256": package_hash, "worker_sha256": worker, "history": history,
            "spacing_tolerance_m": SPACING_TOLERANCE_M, "runs": rows, "review": flags}


def compact(report):
    """Retain rerun identity and hashes while keeping detailed hit/position lists local."""
    runs = {}
    for name, row in report["runs"].items():
        runs[name] = {k: row[k] for k in (*MEASURES, "initial", "frames", "min_duration_s", "observed_until_s",
                                         "initial_state_hash", "input_hash", "model_sha256", "behavior_hash",
                                         "simulation_settings", "threshold", "last_exit_s", "completion_s",
                                         "min_distance_m", "model_spacing_m", "bank_stalled_overlap", "walkable")}
        for key in ("banks_match_history", "mask_matches_history"):
            if key in row:
                runs[name][key] = row[key]
        runs[name]["result_sha256"] = row["execution"]["result_sha256"]
        runs[name]["worker_elapsed_s"] = row["execution"]["worker_elapsed_s"]
    return {**{k: report[k] for k in ("package_sha256", "worker_sha256", "spacing_tolerance_m", "review")},
            "runs": runs}


def markdown(report):
    lines = ["# Building 910 与五个小场的回归记录", "",
             f"需人工核对的场景共 {len(report['review'])} 个。诊断结果不能代替人工评审或实际安全验收。", "",
             "第二组将一层 Z1 沿 x 正方向平移 1.2 米后重新生成起点。两组分别比较，E1 从 2 米增至 3 米，P1 净宽从 1.2 米增至 2 米。", "",
             "| 起点 | 布局 | 初始 | 离场 | 剩余 | 末段静止 | 隔挡人数 / 次数 | 间距不足次 | 末次离场 s | 全员离场 s | 拥堵量 m²·s |",
             "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for name, row in report["runs"].items():
        group, case = name.split("-")
        lines.append(f"| {GROUPS[group]} | {LABELS[case]} | {row['initial']} | {row['exited']} | {row['remaining']} | "
                     f"{row['stationary']} | {row['bank_people']} / {row['bank_hits']} | {row['spacing_hits']} | "
                     f"{row['last_exit_s'] or '无'} | {row['completion_s'] or '未完成'} | {row['congestion_m2s']:.3f} |")
    lines += ["", "末段静止取连续记录位置不变，Building 910 至少 20 秒，小场至少 5 秒。"
              "隔挡按专项包中对应净宽的实体矩形统计，只计采样中心严格落入者。当前实体变化时另存两套几何和观测。"
              f"间距不足按每帧每对计数，容差为 {report['spacing_tolerance_m']:g} 米。"
              "无法据此排除两帧之间的穿越、接触或停滞。", ""]
    for source, title in (("vs_archive", "与原始专项包比较"), ("vs_before", "与上一轮报告比较")):
        selected = [(k, v[source]) for k, v in report["runs"].items() if source in v]
        if not selected:
            continue
        lines += [f"## {title}", "", "差值均为本轮减此前。参数变更需结合两次报告核对。", "",
                  "| 场景 | 离场 | 剩余 | 静止 | 隔挡人数 | 隔挡次数 | 间距不足 | 拥堵量 m²·s | 变化项 |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|---|"]
        for name, item in selected:
            values = " | ".join(f"{item['delta'][k]:+}" if item["delta"][k] is not None
                                else f"不可核对（{item['spacing_note']}）" for k in MEASURES)
            lines.append(f"| {name} | {values} | {'、'.join(item['changed']) or '无'} |")
        lines.append("")
    lines += ["## 需核对的观测", ""]
    for name, reasons in report["review"].items():
        lines.append(f"- {name} 出现{'、'.join(reasons)}。")
    if not report["review"]:
        lines.append("本轮未触发上述检查项。")
    lines += ["", "逐案初始状态、模型、配置、时间、停滞位置、逐帧隔挡记录和掩码差异详见同目录 report.json。"]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description="只读复核 Issue #22 矩阵并输出 JSON 与中文报告")
    parser.add_argument("package", type=Path)
    parser.add_argument("directory", type=Path, help="issue22_matrix.py 的结果目录")
    parser.add_argument("--before", type=Path, help="上一版本生成的 report.json 或 summary.json")
    parser.add_argument("--out", type=Path, required=True, help="新建报告目录，保留旧记录")
    parser.add_argument("--check", action="store_true", help="报告中存在需核对项时返回 2")
    args = parser.parse_args()
    before = json.loads(args.before.read_bytes()) if args.before else None
    if args.out.exists():
        raise FileExistsError(f"请指定尚不存在的报告目录 {args.out}")
    report = build_report(args.package, args.directory, before)
    if args.before:
        report["before_sha256"] = digest(args.before)
    args.out.mkdir(parents=True)
    (args.out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    (args.out / "summary.json").write_text(json.dumps(compact(report), ensure_ascii=False, indent=2,
                                                     allow_nan=False) + "\n", encoding="utf-8")
    (args.out / "report.md").write_text(markdown(report), encoding="utf-8")
    print(f"结果见 {args.out}，需核对 {len(report['review'])} 个场景。")
    return 2 if args.check and report["review"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
