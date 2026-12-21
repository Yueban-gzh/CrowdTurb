"""Run and verify local D experiments through the existing A/C/D workbench adapters."""

import argparse
from collections import Counter
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timezone
import gzip
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import platform
import subprocess
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from apps.api.crowdturb.workbench import build_preview, initial_building, set_team_paths
from apps.api.crowdturb.building_workbench import default_building

set_team_paths(ROOT)
from crowdturb_analysis.building import building_candidates, compare_building, DEFAULT_LIMITS
from crowdturb_analysis.core import analyze, validate_trajectory
from crowdturb_analysis.recommendation import LEGACY_COMPARISON

PARAMETERS = {
    "exit": {"type": "exit_width", "floor_index": 0, "target_id": "E1"},
    "passage": {"type": "passage_width", "floor_index": 1, "target_id": "P1"},
    "stair": {"type": "stair_width"},
}
ABSOLUTE_TOLERANCE = 1e-9


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def digest(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def write_json(path, value):
    path.write_bytes(encoded(value))


def metric_values(metrics):
    return {key: metric["value"] for key, metric in metrics.items()}


def source_hashes():
    paths = [ROOT / "tools/run_building_experiments.py"]
    for directory in ("apps/api/crowdturb", "apps/web/scene-config/python", "packages/solver",
                      "packages/analysis/crowdturb_analysis"):
        paths.extend((ROOT / directory).glob("*.py"))
    paths.extend((ROOT / "contracts").glob("*.json"))
    paths.extend((ROOT / "apps/web/scene-config/scenes").glob("*.json"))
    return {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(paths)}


def experiment_scene(people, horizon, template="passage"):
    if type(people) is not int or people < 2 or people % 2:
        raise ValueError("Total population must be even and at least 2")
    if not math.isfinite(horizon) or horizon <= 0:
        raise ValueError("Horizon must be finite and positive")
    if template not in ("passage", "mall"):
        raise ValueError("Unknown experiment scene template")
    filename = "passage_optimization_example.json" if template == "passage" else "mall_demo.json"
    scene = default_building(json.loads((ROOT / "apps/web/scene-config/scenes" / filename).read_bytes()))
    if template == "passage":
        for floor in scene["floors"]:
            floor["meta"]["notes"] = "双层工作台的楼层输入；单层产品流程已移除。"
    scene["meta"]["name"] = f"D fixed-population experiment: {people} people"
    for floor in scene["floors"]:
        # Largest remainder allocation preserves the declared spatial mixture
        # while assigning exactly half the requested total to each floor.
        zones = floor["crowd"]["zones"]
        weights = [z["count"] for z in zones]
        total = sum(weights)
        if total <= 0:
            raise ValueError("Template must declare a positive crowd population")
        quotas = [people // 2 * value / total for value in weights]
        counts = [math.floor(value) for value in quotas]
        order = sorted(range(len(zones)), key=lambda i: (-(quotas[i] - counts[i]), i))
        for i in order[:people // 2 - sum(counts)]:
            counts[i] += 1
        for zone, count in zip(zones, counts):
            zone["count"] = count
        floor["params"]["T"] = horizon
    upper = scene["floors"][1]
    upper["exits"] = []
    upper["variable_parameters"] = [p for p in upper["variable_parameters"] if p["type"] != "exit_width"]
    return scene


def frozen_initial_state(path, scene, people):
    """Read a saved baseline, rejecting any geometry/population mismatch.

    This experiment adapter changes only initial input; C's solver is untouched.
    """
    preview = json.loads(gzip.decompress(path.read_bytes()))
    if preview["scene"] != scene:
        raise ValueError("Frozen initial state requires exactly the archived scene")
    trace = preview["views"]["baseline"]["trajectory"]
    validate_trajectory(trace)
    agents = trace["frames"][0]["agents"]
    if trace["source"] != "stddn" or len(agents) != people:
        raise ValueError("Frozen initial state must be a real trace with the requested population")
    return trace, {"archive": str(path), "archive_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                   "initial_state_hash": trace["initial_state_hash"], "trace_sha256": digest(trace)}


def budget_recheck(preview):
    """Reanalyze saved runs under zero expansion budgets, without rerunning C."""
    original = preview["comparison"]
    options = deepcopy(original["policy"])
    options["limits"] = dict.fromkeys(DEFAULT_LIMITS, 0)
    plans = building_candidates(preview["scene"], original["policy"])
    original_rows = {r["candidate_id"]: r for r in original["candidates"]}
    for plan in plans:
        row = original_rows[plan["candidate_id"]]
        if row["metrics"] is None:
            plan.update(status=row["status"], reasons=row["reasons"])
    report = compare_building(preview["views"], plans, options,
                              original["threshold"]["value"], original["threshold"]["basis"],
                              comparison_format=original["format"])
    unchanged = all(row["metrics"] == original_rows[row["candidate_id"]]["metrics"]
                    for row in report["candidates"] if row["metrics"] is not None)
    if not unchanged:
        raise ValueError("Budget recheck changed the metrics of a retained candidate")
    return {"method": "saved_results_only_no_new_simulation", "retained_metrics_identical": unchanged,
            "report": report}


def observation(preview):
    report = preview["comparison"]
    return {
        "recommendation": report["recommendation"],
        "baseline_metrics": metric_values(report["baseline_metrics"]),
        "candidates": [{"id": row["candidate_id"], "status": row["status"], "rank": row.get("rank"),
                        "changes": row["changes"], "costs": row["costs"], "reasons": row["reasons"],
                        "metrics": metric_values(row["metrics"]) if row["metrics"] is not None else None}
                       for row in report["candidates"]],
        "trace_sha256": {key: digest(view["trajectory"]) for key, view in preview["views"].items()},
        "identity": {key: {field: view["trajectory"][field]
                            for field in ("input_hash", "initial_state_hash", "behavior_hash", "model_sha256",
                                          "simulation_settings")}
                     for key, view in preview["views"].items()},
    }


def repetition_check(first, repeated):
    metric_match = first["baseline_metrics"].keys() == repeated["baseline_metrics"].keys()

    def equal_metrics(a, b):
        if a is None or b is None:
            return a == b
        return a.keys() == b.keys() and all(
            a[k] == b[k] if k != "congestion_area_time" else
            math.isclose(a[k], b[k], rel_tol=0, abs_tol=ABSOLUTE_TOLERANCE) for k in a)

    metric_match &= equal_metrics(first["baseline_metrics"], repeated["baseline_metrics"])
    candidates = {row["id"]: row for row in first["candidates"]}
    others = {row["id"]: row for row in repeated["candidates"]}
    decision_match = candidates.keys() == others.keys() and first["recommendation"] == repeated["recommendation"]
    for key in candidates.keys() & others.keys():
        metric_match &= equal_metrics(candidates[key]["metrics"], others[key]["metrics"])
        decision_match &= all(candidates[key][k] == others[key][k] for k in ("status", "rank", "costs", "changes"))
    identity_match = first["identity"] == repeated["identity"]
    return {"metrics_within_tolerance": bool(metric_match), "decisions_identical": bool(decision_match),
            "identities_identical": identity_match,
            "trajectories_byte_identical": first["trace_sha256"] == repeated["trace_sha256"],
            "passed": bool(metric_match and decision_match and identity_match)}


def verify_archive(path, expected_digest):
    raw = gzip.decompress(path.read_bytes())
    if hashlib.sha256(raw).hexdigest() != expected_digest:
        raise ValueError(f"Saved artifact digest mismatch: {path.name}")
    preview = json.loads(raw)
    for view in preview["views"].values():
        validate_trajectory(view["trajectory"])
        threshold = view["analysis"]["threshold"]
        _, rebuilt = analyze(view["trajectory"], threshold["value"], threshold["basis"])
        if rebuilt != view["analysis"]:
            raise ValueError(f"Saved analysis does not match trajectory: {path.name}")
    return preview


def verify_suite(directory):
    summary = json.loads((directory / "summary.json").read_bytes())
    protocol = summary["protocol"]
    expected_ids = {f"p{people:03d}-{name}" for people in protocol["populations"] for name in protocol["parameters"]}
    if (summary["status"] != "complete" or not expected_ids
            or {case["id"] for case in summary["cases"]} != expected_ids
            or len(summary["cases"]) != len(expected_ids)):
        raise ValueError("Experiment summary is incomplete")
    count = 0
    for case in summary["cases"]:
        if [run["repeat"] for run in case["runs"]] != list(range(1, protocol["repeats"] + 1)):
            raise ValueError(f"Missing or duplicate repeats: {case['id']}")
        observations = []
        for run in case["runs"]:
            if "error" in run:
                raise ValueError(f"Run failed: {case['id']}: {run['error']}")
            preview = verify_archive(directory / run["artifact"], run["artifact_sha256"])
            actual = observation(preview)
            if actual != run["observation"]:
                raise ValueError(f"Summary differs from saved run: {run['artifact']}")
            if budget_recheck(preview) != run["budget_recheck"]:
                raise ValueError(f"Budget audit differs from saved run: {run['artifact']}")
            observations.append(actual)
            count += 1
        expected = [repetition_check(observations[0], other) for other in observations[1:]]
        if expected != case["repeat_checks"] or not all(row["passed"] for row in expected):
            raise ValueError(f"Repeat audit failed: {case['id']}")
    print(f"PASS: {count} saved runs verified against trajectories, analyses, budgets and repeat checks", flush=True)


def run_suite(model_path, directory, populations, parameters, repeats, horizon, template="passage", frozen_from=None):
    from packages.solver.stddn import StddnModel
    from packages.solver.trajectory import TrajectorySolver

    if repeats < 2:
        raise ValueError("At least two repeats are required for this repeatability protocol")
    if len(set(populations)) != len(populations) or len(set(parameters)) != len(parameters):
        raise ValueError("Populations and parameters must not contain duplicates")
    for people in populations:
        experiment_scene(people, horizon, template)
    frozen = {}
    for people in populations:
        scene = experiment_scene(people, horizon, template)
        if frozen_from:
            for name in parameters:
                archive = frozen_from / f"p{people:03d}-{name}" / "repeat-1.json.gz"
                frozen[(people, name)] = frozen_initial_state(archive, scene, people)
    model = StddnModel(model_path)
    solver = TrajectorySolver(model)
    directory.mkdir(parents=True, exist_ok=False)
    sources = source_hashes()
    patch = subprocess.run(["git", "diff", "HEAD", "--binary", "--", "apps/api/crowdturb",
                            "apps/web/scene-config/python", "packages/solver", "packages/analysis", "tools"],
                           cwd=ROOT, capture_output=True, check=True).stdout
    (directory / "source.patch").write_bytes(patch)
    summary = {
        "format": "crowdturb-d-local-experiments-1", "started_at": datetime.now(timezone.utc).isoformat(),
        "code_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "source_sha256": sources, "source_patch_sha256": hashlib.sha256(patch).hexdigest(),
        "model": {"filename": model_path.name, "sha256": model.model_sha256},
        "environment": {"python": platform.python_version(), "platform": platform.platform(),
                        "processor": platform.processor(),
                        **{p: importlib.metadata.version(p) for p in ("numpy", "jsonschema", "onnxruntime")}},
        "protocol": {"populations": populations, "parameters": parameters, "repeats": repeats,
                     "scene_template": template, "population_allocation": "per-floor largest remainder of template counts",
                     "initial_state_mode": "archived_exact" if frozen_from else "current_sampler",
                     "horizon_s": horizon, "seed": 0, "candidate_execution_budget": 2,
                     "congestion_absolute_tolerance": ABSOLUTE_TOLERANCE,
                     "count_tolerance": 0, "multi_seed_test": False,
                     "note": "Two repeats on this host do not establish general determinism or model validity"},
        "cases": [], "status": "running",
    }
    write_json(directory / "summary.json", summary)
    failures = []
    for people in populations:
        scene = experiment_scene(people, horizon, template)
        for name in parameters:
            case = {"id": f"p{people:03d}-{name}", "people": people, "parameter": name, "runs": [], "repeat_checks": []}
            summary["cases"].append(case)
            case_dir = directory / case["id"]
            case_dir.mkdir()
            write_json(case_dir / "scene.json", scene)
            if frozen_from:
                case["frozen_initial_state"] = frozen[(people, name)][1]
            options = {"parameter": PARAMETERS[name], "max_runs": 2,
                       "limits": {**DEFAULT_LIMITS, "exit_expansion_m": 2}}
            for repeat in range(1, repeats + 1):
                calls = []

                def simulate(request):
                    start = perf_counter()
                    if frozen_from:
                        trace = frozen[(people, name)][0]
                        if request.grid != trace["grid"] or len(request.initial_agents) != people:
                            raise ValueError("Replay grid or population differs from the archived input")
                        agents = deepcopy(trace["frames"][0]["agents"])
                        for agent in agents:
                            x, y = agent["position_m"]
                            grid = request.grid
                            ix = math.floor((x - grid["origin"][0]) / grid["dx"])
                            iy = math.floor((y - grid["origin"][1]) / grid["dy"])
                            if not (0 <= ix < grid["nx"] and 0 <= iy < grid["ny"] and request.walkable[iy][ix]):
                                raise ValueError("Frozen initial person is outside candidate walkable space")
                        request = replace(request, initial_agents=agents)
                    result = solver(request)
                    if result["source"] != "stddn" or result["model_sha256"] != model.model_sha256:
                        raise ValueError("Unexpected simulation provenance")
                    if len(result["frames"][0]["agents"]) != people or result["frames"][-1]["time_s"] != horizon:
                        raise ValueError("Unexpected population or horizon")
                    calls.append({"view": request.result_id, "elapsed_s": perf_counter() - start})
                    print(f"  solved {request.result_id}", flush=True)
                    return result

                print(f"START {case['id']} repeat {repeat}/{repeats}", flush=True)
                start = perf_counter()
                try:
                    preview = build_preview(ROOT, deepcopy(scene), simulate, deepcopy(options),
                                            comparison_format=LEGACY_COMPARISON)
                    before_audit = len(calls)
                    audit = budget_recheck(preview)
                    if len(calls) != before_audit:
                        raise ValueError("Budget audit unexpectedly invoked simulation")
                    observation_data = observation(preview)
                    raw = encoded(preview)
                    relative = f"{case['id']}/repeat-{repeat}.json.gz"
                    (directory / relative).write_bytes(gzip.compress(raw, mtime=0))
                    run = {"repeat": repeat, "artifact": relative,
                           "artifact_sha256": hashlib.sha256(raw).hexdigest(),
                           "elapsed_s": perf_counter() - start, "solver_calls": calls,
                           "observation": observation_data, "budget_recheck": audit}
                    case["runs"].append(run)
                    if repeat > 1 and "observation" in case["runs"][0]:
                        check = repetition_check(case["runs"][0]["observation"], observation_data)
                        case["repeat_checks"].append(check)
                        if not check["passed"]:
                            failures.append(f"{case['id']}: repeat mismatch")
                    states = dict(Counter(r["status"] for r in preview["comparison"]["candidates"]))
                    print(f"DONE {case['id']} repeat {repeat}: baseline={observation_data['baseline_metrics']} "
                          f"recommend={observation_data['recommendation']} states={states}", flush=True)
                except Exception as error:
                    case["runs"].append({"repeat": repeat, "error": f"{type(error).__name__}: {error}"})
                    failures.append(f"{case['id']} repeat {repeat}: {error}")
                    print(f"FAILED {failures[-1]}", flush=True)
                write_json(directory / "summary.json", summary)
    if source_hashes() != sources:
        failures.append("Source code changed during the experiment")
    summary.update(status="failed" if failures else "complete", failures=failures,
                   finished_at=datetime.now(timezone.utc).isoformat())
    write_json(directory / "summary.json", summary)
    if failures:
        raise ValueError("Experiment incomplete: " + "; ".join(failures))
    print(f"PASS: {len(summary['cases'])} cases, {repeats} repeats each; {directory / 'summary.json'}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT / "data/models/eth-hotel-joint.onnx")
    parser.add_argument("--out-dir", type=Path)
    parser.add_argument("--verify", type=Path, help="Verify saved results without loading a model")
    parser.add_argument("--people", nargs="+", type=int, default=[4, 16, 32, 64])
    parser.add_argument("--parameters", nargs="+", choices=tuple(PARAMETERS), default=list(PARAMETERS))
    parser.add_argument("--repeats", type=int, default=2)
    parser.add_argument("--horizon-s", type=float, default=60)
    parser.add_argument("--scene", choices=("passage", "mall"), default="passage",
                        help="Explicit geometry template; independent of the product default")
    parser.add_argument("--frozen-from", type=Path,
                        help="Prior suite directory: reuse exact saved baseline initial agents, not the current sampler")
    args = parser.parse_args()
    if args.verify:
        verify_suite(args.verify.resolve())
    else:
        if args.out_dir is None:
            parser.error("--out-dir is required; use a new local artifacts directory")
        run_suite(args.model.resolve(), args.out_dir.resolve(), args.people, args.parameters,
                  args.repeats, args.horizon_s, args.scene,
                  args.frozen_from.resolve() if args.frozen_from else None)


if __name__ == "__main__":
    main()
