"""Isolated full-rollout scale experiment; never changes production limits or DBs."""
import argparse
from copy import deepcopy
from datetime import datetime, timezone
import gzip
import hashlib
import importlib.metadata
import json
from pathlib import Path
import platform
import subprocess
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def case_scene(template, people, horizon):
    from tools.run_building_experiments import experiment_scene
    from tools.audit_workbench_validation import empty_building
    scene = empty_building() if template == "open" else experiment_scene(64, horizon, "mall")
    if template == "open":
        scene["floors"][0]["crowd"]["zones"][0]["polygon"] = [[3, 3], [45, 3], [45, 10], [3, 10]]
        scene["floors"][1]["crowd"]["zones"][0]["polygon"] = [[3, 22], [45, 22], [45, 29], [3, 29]]
    for floor in scene["floors"]:
        zones = floor["crowd"]["zones"]
        total = sum(z["count"] for z in zones)
        exact = [people // 2 * z["count"] / total for z in zones]
        counts = [int(n) for n in exact]
        order = sorted(range(len(zones)), key=lambda i: (-(exact[i] - counts[i]), i))
        for i in order[:people // 2 - sum(counts)]:
            counts[i] += 1
        floor["crowd"]["zones"] = [{**z, "count": count} for z, count in zip(zones, counts) if count]
        floor["params"]["T"] = horizon
    scene["meta"]["name"] = f"Isolated scale test: {template}, {people} people"
    return scene


def worker(args):
    import numpy as np
    import psutil
    from unittest.mock import patch
    from apps.api.crowdturb.workbench import set_team_paths, build_preview
    set_team_paths(ROOT)
    from crowdturb_analysis.core import validate_trajectory
    from crowdturb_analysis.building import DEFAULT_LIMITS
    from packages.solver import trajectory
    from packages.solver.stddn import StddnModel
    from packages.solver.population import agent_radius
    directory = args.out
    scene = case_scene(args.template, args.people, args.horizon)
    save(directory / "scene.json", scene)
    calls, active = [], {}
    original_advance = trajectory.CrowdMotion.advance
    def audited_advance(motion, elapsed, time):
        result = original_advance(motion, elapsed, time)
        audit_start = perf_counter()
        points = motion.state[:, :2].astype(float)
        active["ticks_checked"] += 1
        if len(points) > 1:
            distances = np.linalg.norm(points[:, None] - points[None, :], axis=-1)
            np.fill_diagonal(distances, np.inf)
            minimum = float(distances.min())
            active["min_pair_distance_m"] = min(active["min_pair_distance_m"], minimum)
            active["overlap_ticks"] += int(minimum < active["required_spacing_m"] - 1e-5)
        active["finite_state"] &= bool(np.isfinite(motion.state).all())
        # Model operates on raster centres; wall footprint validity is recorded
        # independently from centre walkability (no silent passing of either).
        for index, route_id in enumerate(motion.route_ids):
            route = motion.routes[route_id]
            active["blocked_centre_ticks"] += int(not route.free(route.cell(points[index])))
        active["audit_elapsed_s"] += perf_counter() - audit_start
        return result
    start = perf_counter()
    result = {"template": args.template, "people": args.people, "horizon_s": args.horizon, "repeat": args.repeat,
              "production_limit": trajectory.MAX_PEOPLE, "isolated_override": args.ceiling, "status": "running"}
    try:
        model_start = perf_counter()
        model = StddnModel(args.model)
        result["model_load_s"] = perf_counter() - model_start
        result["model_sha256"] = model.model_sha256
        solver = trajectory.TrajectorySolver(model)
        def simulate(request):
            active.clear()
            active.update(ticks_checked=0, min_pair_distance_m=float("inf"), overlap_ticks=0, blocked_centre_ticks=0,
                          finite_state=True, audit_elapsed_s=0.0,
                          required_spacing_m=2 * agent_radius(request.grid["dx"], request.grid["dy"]))
            tick_start = perf_counter()
            trace = solver(request)
            elapsed = perf_counter() - tick_start
            validate_trajectory(trace)
            frame = trace["frames"][-1]
            active["min_pair_distance_m"] = None if active["min_pair_distance_m"] == float("inf") else active["min_pair_distance_m"]
            calls.append({"view": request.result_id, "rollout_wall_s_with_audit": elapsed,
                          "rollout_wall_s_excluding_audit": elapsed - active["audit_elapsed_s"],
                          **deepcopy(active), "initial_state_hash": trace["initial_state_hash"],
                          "remaining": len(frame["agents"]), "exited": len(trace["exit_events"]),
                          "conservation_pass": len(frame["agents"]) + len(trace["exit_events"]) == args.people,
                          "observed_horizon_s": frame["time_s"],
                          "no_exit_in_last_10s": not any(e["time_s"] > args.horizon - 10 for e in trace["exit_events"]),
                          "trace_sha256": hashlib.sha256(json.dumps(trace, sort_keys=True, separators=(",", ":")).encode()).hexdigest()})
            return trace
        # Only this child interpreter changes the entry guard. HTTP/UI and
        # realtime limits remain untouched. All other solver code is unchanged.
        with patch.object(trajectory, "MAX_PEOPLE", args.ceiling), patch.object(trajectory.CrowdMotion, "advance", audited_advance):
            preview = build_preview(ROOT, scene, simulate, {"parameter": {"type": "stair_width"}, "max_runs": 1,
                "limits": {**DEFAULT_LIMITS, "stair_expansion_m": 3}})
        raw = json.dumps(preview, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        (directory / "run.json.gz").write_bytes(gzip.compress(raw))
        results_ok = all(c["finite_state"] and not c["overlap_ticks"] and not c["blocked_centre_ticks"] and c["conservation_pass"] for c in calls)
        all_people_cleared = all(c["remaining"] == 0 for c in calls)
        result.update(status="completed", artifact_sha256=hashlib.sha256(raw).hexdigest(),
                      calls=calls, candidates=[{"id": c["candidate_id"], "status": c["status"], "reasons": c["reasons"]} for c in preview["comparison"]["candidates"]],
                      initial_states_identical=len({c["initial_state_hash"] for c in calls}) == 1,
                      numerical_checks_pass=results_ok, all_people_cleared=all_people_cleared,
                      interpretation=("rollout cleared the tested population by the selected horizon" if all_people_cleared else
                                      "rollout retained people at the selected horizon; this is a task/model result, not by itself a numerical failure"))
    except Exception as exc:
        result.update(status="failed", error=f"{type(exc).__name__}: {exc}", calls=calls)
    result["wall_s"] = perf_counter() - start
    memory = psutil.Process().memory_info()
    result["peak_process_rss_bytes"] = getattr(memory, "peak_wset", memory.rss)
    save(directory / "result.json", result)
    print(f"{args.template} p{args.people} r{args.repeat}: {result['status']} {result['wall_s']:.2f}s", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT / "data/models/eth-hotel-joint.onnx")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--people", type=int, nargs="+", default=[64, 120, 200, 300, 500])
    parser.add_argument("--templates", nargs="+", choices=["open", "mall"], default=["open", "mall"])
    parser.add_argument("--horizon", type=float, default=60)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--repeat-people", type=int, nargs="*", default=[120, 200])
    parser.add_argument("--timeout", type=float, default=150)
    parser.add_argument("--ceiling", type=int, default=500)
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--template", choices=["open", "mall"])
    args = parser.parse_args()
    if args.worker:
        args.people = args.people[0]
        worker(args)
        return
    if any(p < 2 or p % 2 or p > args.ceiling for p in args.people) or not 0 < args.horizon <= 128:
        parser.error("Use even populations within the isolated ceiling and horizon (0,128].")
    args.out.mkdir(parents=True, exist_ok=False)
    sources = [p for folder in ("packages/solver", "apps/api/crowdturb", "apps/web/scene-config/python", "packages/analysis/crowdturb_analysis") for p in (ROOT / folder).glob("*.py")]
    sources.append(Path(__file__).resolve())
    summary = {"format": "crowdturb-population-scale-1", "started_at": datetime.now(timezone.utc).isoformat(),
               "status": "running", "code_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
               "sources": {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources},
               "environment": {"python": platform.python_version(), "platform": platform.platform(), "processor": platform.processor(),
                   **{n: importlib.metadata.version(n) for n in ("numpy", "onnxruntime", "psutil")}},
               "protocol": {"people": args.people, "templates": args.templates, "horizon_s": args.horizon, "timeout_s_per_case": args.timeout,
                            "repeat_people": args.repeat_people, "seed": 0, "numerical_spacing_tolerance_m": 1e-5,
                            "isolated_ceiling": args.ceiling, "production_guard_modified": False,
                            "note": "Single host synthetic tests; numerical checks are not calibrated physical validity or realtime performance."}, "cases": []}
    save(args.out / "summary.json", summary)
    for template in args.templates:
        for people in args.people:
            for repeat in range(1, 3 if people in args.repeat_people else 2):
                folder = args.out / f"{template}-p{people}-r{repeat}"
                folder.mkdir()
                command = [sys.executable, str(Path(__file__).resolve()), "--worker", "--out", str(folder), "--model", str(args.model.resolve()),
                           "--template", template, "--people", str(people), "--horizon", str(args.horizon), "--repeat", str(repeat), "--ceiling", str(args.ceiling)]
                print(f"START {folder.name}", flush=True)
                start = perf_counter()
                with (folder / "worker.log").open("w", encoding="utf-8") as log:
                    try:
                        completed = subprocess.run(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=args.timeout)
                        result = json.loads((folder / "result.json").read_text(encoding="utf-8")) if (folder / "result.json").exists() else {"status": "crashed", "returncode": completed.returncode}
                    except subprocess.TimeoutExpired:
                        result = {"status": "timeout", "wall_s": perf_counter() - start}
                result.update(case=folder.name, template=template, people=people, repeat=repeat)
                summary["cases"].append(result)
                save(args.out / "summary.json", summary)
                print(f"DONE {folder.name}: {result['status']}", flush=True)
    summary.update(status="complete", finished_at=datetime.now(timezone.utc).isoformat())
    save(args.out / "summary.json", summary)


if __name__ == "__main__":
    main()
