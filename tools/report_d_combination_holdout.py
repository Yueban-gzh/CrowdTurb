"""Freeze baseline-only ordering and evaluate a new factorial layout study."""

import argparse
import hashlib
from pathlib import Path

import replay_d_combination_order as replay
from run_d_combination_search import BASELINE, checked_sources, digest, read_json, write_json
from crowdturb_analysis.recommendation import Objectives, outcome


def provenance():
    sources = [Path(__file__), Path(replay.__file__)]
    return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sources}


def freeze_ordering(directory, config, *, verify=False):
    if config.get("ordering_sources") != provenance():
        raise ValueError("The ordering rules differ from the frozen holdout protocol.")
    binding = config["options"]["combination"][1]
    order = config["order"]
    groups = {}
    for label, group in config["groups"].items():
        baseline, sha = replay.read_view(directory, config, label, BASELINE)
        evidence = replay.hotspot_evidence(baseline, binding)
        original = group["layouts"][BASELINE]
        floor = original["floors"][binding["floor_index"]]
        original_passage = next(row["width"] for row in floor["geometry"]["passages"]
                                if row["id"] == binding["target_id"])
        original_stair = original["stair"]["width_m"]
        widths = {key: config["pool_audit"][key]["widths_m"] for key in order}
        changes = {key: {"stair": (row["stair"] - original_stair) / original_stair,
                         "passage": (row["passage"] - original_passage) / original_passage}
                   for key, row in widths.items()}
        groups[label] = {
            "baseline_file_sha256": sha, "evidence": evidence, "changes": changes,
            "original_widths_m": {"stair": original_stair, "passage": original_passage},
            "orders": {"current": order, "widen_first": replay.order_widening(order, changes, ("stair", "passage")),
                       "hotspot_first": replay.order_widening(order, changes, evidence["flagged"])},
        }
    plan = {"protocol_sha256": digest(config), "budgets": config["budgets"], "groups": groups}
    path = directory / "ordering-plan.json"
    if verify or path.exists():
        if digest(read_json(path)) != digest(plan):
            raise ValueError("The saved baseline-only ordering differs from the reconstructed plan.")
    else:
        if any(directory.glob("S*-F*.json.gz")):
            raise ValueError("The ordering must be frozen before the first candidate solve.")
        write_json(path, plan)
        print(f"ORDERING {digest(plan)}", flush=True)
    return plan


def factorial_controls(config, plan, replay_result):
    """Compare each joint edit against both single-facility edits at the same widths."""
    candidates = {tuple(config["pool_audit"][key]["widths_m"][axis] for axis in ("stair", "passage")): key
                  for key in config["order"]}
    groups = {}
    for label, group in replay_result["groups"].items():
        base = plan["groups"][label]["original_widths_m"]
        original_stair, original_passage = base["stair"], base["passage"]
        metrics = group["full_metrics"]
        objectives = {key: Objectives(row["remaining"], row["congestion_m2s"], row["completion_s"])
                      for key, row in metrics.items()}
        contrasts = {}
        for (stair, passage), key in candidates.items():
            if stair == original_stair or passage == original_passage:
                continue
            stair_only = candidates[(stair, original_passage)]
            passage_only = candidates[(original_stair, passage)]
            contrasts[key] = {
                "controls": {"stair_only": stair_only, "passage_only": passage_only},
                "outcomes": {other: outcome(objectives[key], objectives[other])
                             for other in (BASELINE, stair_only, passage_only)},
                "congestion_deltas_m2s": {other: objectives[key].congestion - objectives[other].congestion
                                         for other in (BASELINE, stair_only, passage_only)},
            }
        groups[label] = contrasts
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--study", type=Path, required=True)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    config = read_json(args.study / "protocol.json")
    checked_sources(config, args.study / "runner.py")
    plan = freeze_ordering(args.study, config, verify=True)
    result = replay.evaluate_study(args.study, config, plan)
    output = {"ordering_plan_sha256": digest(plan), "replay": result,
              "factorial": factorial_controls(config, plan, result)}
    path = args.study / "holdout-summary.json"
    if args.verify:
        if digest(read_json(path)) != digest(output):
            raise ValueError("The saved holdout report differs from the rebuilt replay.")
    else:
        write_json(path, output)
    count = sum(len(group["trajectory_sha256"]) for group in result["groups"].values())
    print(f"PASS {count} holdout trajectories checked: {path}", flush=True)


if __name__ == "__main__":
    main()
