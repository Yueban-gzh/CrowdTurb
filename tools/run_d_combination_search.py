"""Compare the existing combination order with exact uniform sampling on real STDDN runs."""

import argparse
from copy import deepcopy
import gzip
import hashlib
import json
from itertools import product
from math import comb
from pathlib import Path
import subprocess
from time import perf_counter

from run_building_experiments import (
    ROOT, DEFAULT_LIMITS, analyze, digest, encoded, experiment_scene,
    source_hashes, validate_trajectory, write_json,
)
from apps.api.crowdturb.building_workbench import (
    build_building_preview, building_identity, building_initial_agents,
    check_building_agents, prepare_building,
)
from apps.api.crowdturb.workbench import load_layout
from crowdturb_analysis.building import building_candidates, combination_candidates, optimization_settings, over_budget
from crowdturb_analysis.recommendation import COMPLETION_MARGIN_S, EPS, recommend
from review_archive_pairs import MINIMUM_STARTS, review

BASELINE = "baseline"
BUDGETS = (1, 3, 6)
SCENARIOS = ("reference", "pressure", "mall")


def read_json(path):
    return json.loads(path.read_bytes())


def scenario_inputs(scenario):
    if scenario == "mall":
        scene = experiment_scene(96, 80, "mall")
        # Align the stair with a cell centre and place Z0 upstream of the smallest P1.
        scene["stair"]["x_m"] = 24.3
        scene["floors"][0]["crowd"]["zones"][0]["polygon"] = [
            [21.0, 9.1], [27.0, 9.1], [27.0, 10.3], [21.0, 10.3],
        ]
        return scene, 0, ((0, 0), (0.35, -0.35), (-0.35, 0.35))
    if scenario == "pressure":
        scene = experiment_scene(160, 66, "passage")
        lower = scene["floors"][0]
        # Put P1 downstream of the stair landing so both floors use it.
        lower["geometry"]["passages"][0]["center"][1] = 6.0
        lower["geometry"]["facilities"] = []
        lower["variable_parameters"] = [
            entry for entry in lower["variable_parameters"] if not entry["type"].startswith("facility_")
        ]
        return scene, 0, ((0, 0), (0.4, -0.4), (-0.4, 0.4))
    return experiment_scene(72, 66, "passage"), 1, ((0, 0), (0.4, 0), (-0.4, 0))


def mall_factorial_candidates(scene, options):
    """Extend the distance order to a grid that also keeps either width at baseline."""
    axes = ([1.0, 2.0, 3.0, 4.0], [6.0, 7.0, 8.5])
    original = (2.0, 7.0)
    single_plans = []
    for values, baseline, parameter in zip(axes, original, options["combination"]):
        targets = [value for value in values if value != baseline]
        single_options = optimization_settings(scene, {"parameter": parameter, "target_values": targets,
                                                        "limits": options["limits"]})
        single_plans.append(dict(zip(targets, building_candidates(scene, single_options))))

    pending = [point for point in product(*(range(len(values)) for values in axes))
               if tuple(values[i] for values, i in zip(axes, point)) != original]
    scales = [len(values) - 1 for values in axes]
    ordered = [pending.pop(0)]
    while pending:
        index = max(range(len(pending)), key=lambda i: min(
            sum(((a - b) / scale) ** 2 for a, b, scale in zip(pending[i], chosen, scales))
            for chosen in ordered))
        ordered.append(pending.pop(index))

    plans = []
    for index, (i, j) in enumerate(ordered, 1):
        stair, passage = axes[0][i], axes[1][j]
        stair_plan, passage_plan = single_plans[0].get(stair), single_plans[1].get(passage)
        layout = deepcopy(passage_plan["scene"] if passage_plan else scene)
        layout["stair"]["width_m"] = stair
        parts = [plan for plan in (stair_plan, passage_plan) if plan is not None]
        plans.append({
            "candidate_id": f"F{index:04d}", "scene": layout,
            "widths_m": {"stair": stair, "passage": passage},
            "changes": [change for plan in parts for change in plan["changes"]],
            "costs": {key: sum(plan["costs"][key] for plan in parts) for key in options["limits"]},
            "status": "pending" if all(plan["status"] == "pending" for plan in parts) else "invalid",
            "reasons": [reason for plan in parts for reason in plan["reasons"]],
        })
    return plans


def freeze(directory, model_path, scenario):
    """Fix the pool, starts and decision rules before any solver calls."""
    template, passage_floor, starts_by_floor = scenario_inputs(scenario)
    options = optimization_settings(template, {
        "combination": [{"type": "stair_width"}, {"type": "passage_width", "floor_index": passage_floor,
                                               "target_id": "P1"}],
        "limits": {**DEFAULT_LIMITS, "stair_expansion_m": 2, "passage_added_area_m2": 12},
        "max_runs": max(BUDGETS),
    })
    plans = (mall_factorial_candidates(template, options) if scenario == "mall"
             else combination_candidates(template, options))
    groups = {}
    for index, shifts in enumerate(starts_by_floor, 1):
        label = f"S{index}"
        scene = deepcopy(template)
        for floor, shift in zip(scene["floors"], shifts):
            for zone in floor["crowd"]["zones"]:
                for point in zone["polygon"]:
                    point[0] += shift
        scene, rasters, layout, _ = prepare_building(scene, load_layout)
        starts = building_initial_agents(scene, rasters, layout)
        groups[label] = {
            "zone_shifts_x_m": shifts, "initial_agents": starts,
            "layouts": {BASELINE: scene},
            "inputs": {BASELINE: building_identity(layout, rasters)[1]},
        }
    order, audit = [], {}
    for plan in plans:
        key = plan["candidate_id"]
        candidate = {k: plan[k] for k in ("changes", "costs", "status", "reasons")}
        if "widths_m" in plan:
            candidate["widths_m"] = plan["widths_m"]
        audit[key] = candidate
        if plan["status"] != "pending":
            continue
        if exceeded := over_budget(plan, options):
            candidate.update(status="over_budget", reasons=exceeded)
            continue
        staged = {}
        for label, group in groups.items():
            scene = deepcopy(plan["scene"])
            for floor, original in zip(scene["floors"], group["layouts"][BASELINE]["floors"]):
                floor["crowd"] = original["crowd"]
            try:
                scene, rasters, layout, _ = prepare_building(scene, load_layout)
                check_building_agents(group["initial_agents"], scene, rasters, layout)
            except ValueError as error:
                candidate.update(status="invalid", reasons=[f"{label}: {error}"])
                break
            identity = building_identity(layout, rasters)[1]
            if identity in group["inputs"].values():
                duplicate = next(k for k, value in group["inputs"].items() if value == identity)
                candidate.update(status="duplicate", reasons=[f"{label}: {duplicate}"])
                break
            staged[label] = (scene, identity)
        else:
            for label, (scene, identity) in staged.items():
                groups[label]["layouts"][key] = scene
                groups[label]["inputs"][key] = identity
            order.append(key)
            candidate.update(status="eligible")
    starts = {tuple(sorted(tuple(a["position_m"]) for a in g["initial_agents"])) for g in groups.values()}
    if len(starts) != MINIMUM_STARTS or not order:
        raise ValueError("The experiment needs distinct starts and at least one shared candidate.")
    runner = Path(__file__).read_bytes()
    config = {
        "scenario": scenario,
        "code_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "source_sha256": source_hashes(),
        "runner_sha256": hashlib.sha256(runner).hexdigest(),
        "model_sha256": hashlib.sha256(model_path.read_bytes()).hexdigest(),
        "budgets": BUDGETS, "options": options, "order": order, "pool_audit": audit, "groups": groups,
        "time_margin_s": COMPLETION_MARGIN_S, "minimum_starts": MINIMUM_STARTS,
        "random_method": "exact uniform distinct subsets at each prefix; no random seeds",
        "discovery_group": "S1",
    }
    if scenario == "mall":
        from report_d_combination_holdout import provenance
        if len(order) != len(plans):
            raise ValueError("The holdout requires the full grid and both matching single-edit controls.")
        config["ordering_sources"] = provenance()
    directory.mkdir(parents=True, exist_ok=False)
    (directory / "runner.py").write_bytes(runner)
    write_json(directory / "protocol.json", config)
    print(f"FROZEN {len(order)} candidates, {len(groups)} starts, protocol {digest(config)}", flush=True)
    return config


def checked_sources(config, runner_path):
    if (config["source_sha256"] != source_hashes()
            or config["runner_sha256"] != hashlib.sha256(runner_path.read_bytes()).hexdigest()):
        raise ValueError("Source differs from the frozen protocol.")


def solve_record(directory, config, label, key, solver, baseline=None):
    path = directory / f"{label}-{key}.json.gz"
    if path.exists():
        record = json.loads(gzip.decompress(path.read_bytes()))
        check_record(config, label, key, record)
        return record["view"]
    pending = perf_counter()
    layouts = config["groups"][label]["layouts"]
    solo = key == BASELINE
    preview = build_building_preview(
        layouts[BASELINE], load_layout, solver, baseline_only=solo,
        saved_baseline=baseline, candidate=None if solo else [layouts[key]],
    )
    view_key = BASELINE if solo else "V0001"
    if view_key not in preview["views"]:
        raise ValueError(preview["comparison"]["candidates"])
    view = {**preview["views"][view_key], "layout": layouts[key]}
    record = {"view": view, "protocol_sha256": digest(config), "result_key": f"{label}-{key}"}
    check_record(config, label, key, record)
    temp = path.with_suffix(".part")
    temp.write_bytes(gzip.compress(encoded(record), compresslevel=3, mtime=0))
    temp.replace(path)
    print(f"STDDN {label}/{key} in {perf_counter() - pending:.1f}s", flush=True)
    return view


def execute(directory, model_path, scenario):
    from packages.solver.stddn import StddnModel
    from packages.solver.trajectory import TrajectorySolver

    protocol = directory / "protocol.json"
    config = read_json(protocol) if protocol.exists() else freeze(directory, model_path, scenario or "reference")
    if scenario is not None and scenario != config.get("scenario", "reference"):
        raise ValueError("Requested scenario differs from the frozen protocol.")
    checked_sources(config, Path(__file__))
    model = StddnModel(model_path)
    if model.model_sha256 != config["model_sha256"]:
        raise ValueError("Model differs from the frozen protocol.")
    solver = TrajectorySolver(model)
    baselines = {label: solve_record(directory, config, label, BASELINE, solver) for label in config["groups"]}
    if config.get("scenario") == "mall":
        from report_d_combination_holdout import freeze_ordering
        freeze_ordering(directory, config)
    for label, baseline in baselines.items():
        for key in config["order"]:
            solve_record(directory, config, label, key, solver, baseline)
    checked_sources(config, Path(__file__))


def check_record(config, label, key, record):
    group = config["groups"][label]
    view = record["view"]
    trace = view["trajectory"]
    expected_positions = {a["agent_id"]: a["position_m"] for a in group["initial_agents"]}
    actual_positions = {a["agent_id"]: a["position_m"] for a in trace["frames"][0]["agents"]}
    if (record["protocol_sha256"] != digest(config) or record["result_key"] != f"{label}-{key}"
            or view["layout"] != group["layouts"][key] or expected_positions != actual_positions
            or trace["source"] != "stddn" or trace["model_sha256"] != config["model_sha256"]
            or trace["input_hash"] != group["inputs"][key]
            or trace["frames"][-1]["time_s"] != view["layout"]["floors"][0]["params"]["T"]):
        raise ValueError(f"{label}/{key} does not match the frozen inputs.")


def first_hit(order, targets):
    return next((i for i, key in enumerate(order, 1) if key in targets), None)


def budgets(order, targets, scheduled):
    target_set = set(targets)
    n = len(order)
    table = {}
    for requested in scheduled:
        used = min(requested, n)
        bad_subsets = comb(n - len(target_set), used)
        subsets = comb(n, used)
        table[str(requested)] = {
            "evaluated": used, "ordered_hits": [key for key in order[:used] if key in target_set],
            "uniform_hit_subsets": subsets - bad_subsets, "uniform_total_subsets": subsets,
            "uniform_probability": (subsets - bad_subsets) / subsets,
        }
    return {"ids": sorted(target_set), "ordered_first_hit": first_hit(order, target_set), "budgets": table}


def report(directory):
    config = read_json(directory / "protocol.json")
    archived_runner = directory / "runner.py"
    checked_sources(config, archived_runner if archived_runner.is_file() else Path(__file__))
    order = config["order"]
    views, origins = {}, {}
    spec = {"parameter": {"type": "layout"}, "minimum_starts": config["minimum_starts"],
            "time_margin_s": config["time_margin_s"], "groups": []}
    for label in config["groups"]:
        spec["groups"].append({"name": label, "baseline": f"{label}-{BASELINE}",
                               "candidates": {key: f"{label}-{key}" for key in order}})
        for key in [BASELINE, *order]:
            name = f"{label}-{key}"
            path = directory / f"{name}.json.gz"
            raw = path.read_bytes()
            record = json.loads(gzip.decompress(raw))
            check_record(config, label, key, record)
            view = record["view"]
            trace = view["trajectory"]
            validate_trajectory(trace)
            threshold = view["analysis"]["threshold"]
            _, analysis = analyze(trace, threshold["value"], threshold["basis"], include_field=False)
            if analysis != view["analysis"]:
                raise ValueError(f"Stored metrics differ from trajectory: {name}")
            views[name] = view
            origins[name] = {"file": path.name, "sha256": hashlib.sha256(raw).hexdigest(),
                             "input_hash": trace["input_hash"]}
    paired = review(spec, load_view=lambda reference: (views[reference], origins[reference]))
    stable = {row["candidate"] for row in paired["candidates"]
              if row["overall"] == "已测条件一致支持改善"}
    results = {}
    for label in config["groups"]:
        group = {key: views[f"{label}-{key}"] for key in [BASELINE, *order]}
        metrics = {key: view["analysis"]["metrics"] for key, view in group.items()}
        baseline = metrics[BASELINE]

        def pick(ids):
            return recommend({k: group[k] for k in [BASELINE, *ids]}, baseline,
                             [{"candidate_id": k, "metrics": metrics[k]} for k in ids])

        full = pick(order)
        qualified = {key for key, status in full["outcomes"].items() if status == "improved"}
        remaining = {k: m["remaining_at_end"]["value"] for k, m in metrics.items()}
        congestion = {k: m["congestion_area_time"]["value"] for k, m in metrics.items()}
        times = full["completion_s"]
        clear = {k: t for k, t in times.items() if t is not None}
        best_time = min(clear.values(), default=None)
        best_congestion = min(congestion.values())
        result = {
            "full": full,
            "targets": {
                "qualified": qualified,
                "full_preferred": set(full["preferred"]),
                "stable": stable,
                "competitive_fastest": {k for k, t in clear.items()
                                        if t <= best_time + config["time_margin_s"] + EPS} - {BASELINE},
                "minimum_congestion": {k for k, v in congestion.items() if v <= best_congestion + EPS} - {BASELINE},
            },
            "ordered_prefixes": {},
            "metrics": {key: {"remaining": remaining[key], "completion_s": times[key],
                              "congestion_m2s": congestion[key]} for key in metrics},
        }
        result["targets"] = {name: budgets(order, targets, config["budgets"])
                             for name, targets in result["targets"].items()}
        for budget in config["budgets"]:
            ids = order[:budget]
            compared = [BASELINE, *ids]
            t = min((clear[k] for k in compared if k in clear), default=None)
            result["ordered_prefixes"][str(budget)] = {
                "evaluated": ids, "recommendation": pick(ids),
                "remaining_gap": min(remaining[k] for k in compared) - min(remaining.values()),
                "completion_gap_s": t - best_time if t is not None else None,
                "congestion_gap_m2s": min(congestion[k] for k in compared) - best_congestion,
            }
        results[label] = result
    return {"protocol_sha256": digest(config), "verified_trajectories": len(views),
            "groups": results, "paired_review": paired}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--model", type=Path)
    parser.add_argument("--scenario", choices=SCENARIOS,
                        help="Geometry and loading protocol for new runs (default: reference)")
    parser.add_argument("--verify", action="store_true", help="Rebuild and compare the report without solving")
    args = parser.parse_args()
    if not args.verify:
        if args.model is None:
            parser.error("--model is required for solving")
        execute(args.out_dir, args.model, args.scenario)
    result = report(args.out_dir)
    summary = args.out_dir / "summary.json"
    if args.verify:
        if digest(read_json(summary)) != digest(result):
            raise ValueError("Stored report differs from rebuilt report.")
    else:
        write_json(summary, result)
    print(f"PASS {result['verified_trajectories']} verified trajectories: {summary}", flush=True)


if __name__ == "__main__":
    main()
