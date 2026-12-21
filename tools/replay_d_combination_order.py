"""Replay hotspot-guided ordering against fixed widening, current order and uniform picks."""

import argparse
import gzip
import hashlib
from itertools import combinations
import json
from math import fsum, isclose
from pathlib import Path

from run_d_combination_search import BASELINE, EPS, budgets, check_record, checked_sources, digest, read_json, write_json
from crowdturb_analysis.comparison import comparability_errors
from crowdturb_analysis.diagnostics import GATE_APPROACH_M, diagnostic_regions, nearby_cells
from crowdturb_analysis.recommendation import recommend


def read_view(directory, config, label, key):
    path = directory / f"{label}-{key}.json.gz"
    raw = path.read_bytes()
    record = json.loads(gzip.decompress(raw))
    check_record(config, label, key, record)
    return record["view"], hashlib.sha256(raw).hexdigest()


def hotspot_evidence(view, passage_binding):
    layout, scene = view["layout"], view["scene"]
    regions, _ = diagnostic_regions(scene, layout)
    floor = ("一层", "二层")[passage_binding["floor_index"]]
    passage_name = f"{floor}通道 {passage_binding['target_id']}"
    grid = scene["grid"]
    passage = set(nearby_cells(regions[passage_name][1], regions[floor][1], grid["dx"], grid["dy"]))
    stair = set().union(*(regions[name][1] for name in ("一层楼梯口", "二层楼梯口", "连接楼梯")
                        if name in regions))
    overlap = stair & passage
    analysis = view["analysis"]
    cell_area = grid["dx"] * grid["dy"]
    hot = [(row["ix"], row["iy"], row["observed_duration_s"] * cell_area) for row in analysis["hotspots"]]
    official = analysis["metrics"]["congestion_area_time"]["value"]
    if not isclose(fsum(value for _, _, value in hot), official, rel_tol=0, abs_tol=EPS):
        raise ValueError("The saved hotspots do not reconstruct the baseline congestion integral.")

    def measure(cells):
        return {"cells": len(cells), "area_m2": len(cells) * cell_area,
                "congestion_m2s": fsum(value for x, y, value in hot if (x, y) in cells)}

    exclusive = {"stair": measure(stair - overlap), "passage": measure(passage - overlap)}
    flagged = [key for key, row in exclusive.items() if row["congestion_m2s"] > EPS]
    outside = fsum(value for x, y, value in hot if (x, y) not in stair and (x, y) not in passage)
    return {"exclusive": exclusive, "overlap": measure(overlap), "flagged": flagged,
            "outside_m2s": outside, "official_m2s": official, "threshold": analysis["threshold"],
            "density_estimator": analysis["density_estimator"], "approach_m": GATE_APPROACH_M}


def width_changes(config, root_layout, passage_binding):
    target = passage_binding["target_id"]
    passages = root_layout["floors"][passage_binding["floor_index"]]["geometry"]["passages"]
    original_width = next(row["width"] for row in passages if row["id"] == target)
    original_stair = root_layout["stair"]["width_m"]
    changes = {}
    for key in config["order"]:
        edits = config["pool_audit"][key]["changes"]
        passage = next(row["width"] for row in edits if row.get("passage_id") == target)
        stair = next(row["stair_width_m"] for row in edits if "stair_width_m" in row)
        changes[key] = {"stair": (stair - original_stair) / original_stair,
                        "passage": (passage - original_width) / original_width}
    return changes


def order_widening(current, changes, flagged):
    if not flagged:
        return current

    def score(candidate):
        deltas = changes[candidate]
        return (
            -sum(deltas[key] > EPS for key in flagged),
            fsum(abs(delta) for key, delta in deltas.items() if key not in flagged),
            fsum(abs(deltas[key]) for key in flagged),
        )

    return sorted(current, key=score)


def plan_study(directory, config):
    binding = next(row for row in config["options"]["combination"] if row["type"] == "passage_width")
    current = config["order"]
    groups = {}
    for label, group in config["groups"].items():
        original, file_sha256 = read_view(directory, config, label, BASELINE)
        evidence = hotspot_evidence(original, binding)
        changes = width_changes(config, group["layouts"][BASELINE], binding)
        groups[label] = {
            "baseline_file_sha256": file_sha256, "evidence": evidence, "changes": changes,
            "orders": {"current": current, "widen_first": order_widening(current, changes, ("stair", "passage")),
                       "hotspot_first": order_widening(current, changes, evidence["flagged"])},
        }
    return {"protocol_sha256": digest(config), "budgets": config["budgets"], "groups": groups}


def evaluate_study(directory, config, plan):
    prior = read_json(directory / "summary.json")
    if prior["protocol_sha256"] != plan["protocol_sha256"]:
        raise ValueError("Reference summary does not match the frozen candidate pool.")
    output = {}
    for paired in prior["paired_review"]["groups"]:
        label = paired["group"]
        current = config["order"]
        group_plan = plan["groups"][label]
        prior_group = prior["groups"][label]
        hashes = {BASELINE: paired["baseline"]["sha256"],
                  **{key: row["origin"]["sha256"] for key, row in paired["candidates"].items()}}
        views = {}
        for key in [BASELINE, *current]:
            view, sha = read_view(directory, config, label, key)
            if sha != hashes[key] or (key == BASELINE and sha != group_plan["baseline_file_sha256"]):
                raise ValueError(f"Saved trajectory checksum mismatch: {label}/{key}")
            views[key] = view
        baseline = views[BASELINE]["trajectory"]
        if any(comparability_errors(baseline, views[key]["trajectory"]) for key in current):
            raise ValueError(f"Group {label} has incomparable runs.")
        metrics = {key: view["analysis"]["metrics"] for key, view in views.items()}

        def recommend_prefix(keys):
            subset = {key: views[key] for key in [BASELINE, *keys]}
            return recommend(subset, metrics[BASELINE],
                             [{"candidate_id": key, "metrics": metrics[key]} for key in keys])

        if recommend_prefix(current) != prior_group["full"]:
            raise ValueError(f"Full-pool recommendation differs from the reference: {label}")
        objectives = prior_group["metrics"]
        congestion = {key: row["congestion_m2s"] for key, row in objectives.items()}
        best = min(congestion.values())

        def gap(keys):
            return min(congestion[key] for key in [BASELINE, *keys]) - best

        scheduled = plan["budgets"]
        modes = {}
        for mode, order in group_plan["orders"].items():
            modes[mode] = {"targets": {name: budgets(order, target["ids"], scheduled)
                                       for name, target in prior_group["targets"].items()},
                           "prefixes": {str(n): {"evaluated": order[:n], "congestion_gap_m2s": gap(order[:n]),
                                                 "recommendation": recommend_prefix(order[:n])}
                                        for n in scheduled}}
        uniform = {}
        for n in scheduled:
            subsets = list(combinations(current, min(n, len(current))))
            uniform[str(n)] = fsum(gap(keys) for keys in subsets) / len(subsets)
        output[label] = {"modes": modes, "uniform_expected_congestion_gap_m2s": uniform,
                         "full_metrics": objectives, "trajectory_sha256": hashes}
    if set(output) != set(plan["groups"]):
        raise ValueError("Replay groups differ from the frozen plan.")
    return {"source_summary_sha256": digest(prior), "groups": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--study", type=Path, action="append", required=True,
                        help="Prior experiment directory (repeat for each study)")
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    studies = {directory.name: (directory, read_json(directory / "protocol.json")) for directory in args.study}
    if len(studies) != len(args.study):
        parser.error("Study directory names must be unique.")
    for directory, config in studies.values():
        checked_sources(config, directory / "runner.py")
    plan = {"runner_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "scope": "retrospective; original baseline only for ordering",
            "studies": {key: plan_study(directory, config) for key, (directory, config) in studies.items()}}
    plan_path = args.out_dir / "ordering-plan.json"
    if args.verify or plan_path.exists():
        if digest(read_json(plan_path)) != digest(plan):
            raise ValueError("Rebuilt ordering plan differs from the saved baseline-only plan.")
    else:
        args.out_dir.mkdir(parents=True, exist_ok=True)
        write_json(plan_path, plan)
    print(f"ORDERING {digest(plan)}", flush=True)
    result = {
        "ordering_plan_sha256": digest(plan),
        "studies": {key: evaluate_study(directory, config, plan["studies"][key])
                    for key, (directory, config) in studies.items()},
    }
    summary = args.out_dir / "summary.json"
    if args.verify:
        if digest(read_json(summary)) != digest(result):
            raise ValueError("Replay summary differs from the saved result.")
    else:
        write_json(summary, result)
    count = sum(len(group["trajectory_sha256"]) for study in result["studies"].values()
                for group in study["groups"].values())
    print(f"PASS {count} saved trajectories checked: {summary}", flush=True)


if __name__ == "__main__":
    main()
