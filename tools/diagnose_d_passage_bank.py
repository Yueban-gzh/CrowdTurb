"""Audit a subcell passage-bank stall and test a local goal recovery offline."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np

from replay_d_combination_order import read_view
from run_d_combination_search import (
    BASELINE, DEFAULT_LIMITS, analyze, checked_sources, digest, encoded, read_json, write_json,
)
from apps.api.crowdturb.building_workbench import building_identity, check_building_agents, prepare_building
from apps.api.crowdturb.simulation_input import SimulationInput
from apps.api.crowdturb.workbench import load_layout
from crowdturb_analysis.building import building_candidates, optimization_settings
from crowdturb_analysis.stationary import stationary_tail
from packages.solver import trajectory
from packages.solver.population import agent_radius, placement_version
from packages.solver.stddn import StddnModel


EXPERIMENTAL_PLANNER = "grid-visible-turn-4-experimental-local-bank-recovery"


def visible_neighbors(route, point):
    x, y = route.cell(point)
    return [(i, j) for i, j in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))
            if (i, j) in route.next_cell and route.permits(point, route.center((i, j)))]


class BankSideNavigation(trajectory.Navigation):
    """An experimental target fallback, with the original segment checks intact."""

    def goal(self, position, lane_offset=0.0):
        aim = super().goal(position, lane_offset)
        center = self.center(self.cell(position))
        if not np.array_equal(aim, center) or self.permits(position, center):
            return aim
        options = visible_neighbors(self, position)
        if options:
            return min(map(self.center, options), key=lambda point: float(np.linalg.norm(point - position)))
        return aim


def make_navigation(layout, navigation_type=trajectory.Navigation):
    exits = {item["exit_id"]: item["cells"] for item in layout["exits"]}
    return navigation_type(layout["walkable"], layout["grid"], exits, layout["connections"],
                           layout["opening_rects"] + layout["bank_rects"])


def point_evidence(route, point, identifier):
    current = route.cell(point)
    following = route.next_cell.get(current)
    center = route.center(current)
    lane_offset = np.float32((trajectory._stable_unit(identifier) - 0.5) * 0.9 + 0.12)
    goal = route.goal(point, lane_offset)
    return {
        "cell": current, "center_m": center.tolist(), "next_cell": following,
        "next_center_m": route.center(following).tolist() if following else None,
        "goal_m": goal.tolist(), "goal_equals_center": bool(np.array_equal(goal, center)),
        "center_visible": bool(route.permits(point, center)),
        "next_visible": bool(following is not None and route.permits(point, route.center(following))),
        "goal_visible": bool(route.permits(point, goal)),
        "visible_neighbors": [{"cell": cell, "center_m": route.center(cell).tolist()}
                              for cell in visible_neighbors(route, point)],
    }


def archives(directory, protocol):
    view_cache, hashes = {}, {}

    def load(label, key):
        pair = (label, key)
        if pair not in view_cache:
            view_cache[pair], hashes[f"{label}-{key}"] = read_view(directory, protocol, label, key)
        return view_cache[pair]

    rows, isolated = [], []
    for label in protocol["groups"]:
        for key in protocol["order"]:
            if protocol["pool_audit"][key]["widths_m"]["passage"] != 8.5:
                continue
            view = load(label, key)
            *_, layout, _ = prepare_building(view["layout"], load_layout)
            route = make_navigation(layout)
            terminal = stationary_tail(view["trajectory"], 20)
            for person in terminal["people"]:
                identifier = person["agent_id"]
                point = np.asarray(person["position_m"], dtype=np.float32)
                evidence = point_evidence(route, point, identifier)
                rows.append({"group": label, "candidate": key, **person, **evidence})
                if label == "S1" and identifier in {"F2-0020", "F2-0010"} and key in {"F0008", "F0010"}:
                    isolated.append((identifier, point, layout))
    return load, hashes, rows, isolated


def isolated_trials(model, cases):
    trials = []
    for identifier, start, layout in cases:
        for mode, navigation_type in (("original", trajectory.Navigation), ("recovery", BankSideNavigation)):
            route = make_navigation(layout, navigation_type)
            radius = agent_radius(route.dx, route.dy)
            crowd = trajectory.CrowdMotion(model, {0: route}, radius)
            speed = 1.2 * (0.9 + 0.2 * trajectory._stable_unit(identifier))
            crowd.admit(identifier, start, [0, 0], 0, speed)
            events = []
            samples = [crowd.frame(0)]
            for step in range(1, 151):
                time = step * trajectory.DT
                new_events, _ = crowd.advance(trajectory.DT, time)
                events.extend(new_events)
                if step % trajectory.OBSERVE_EVERY == 0:
                    samples.append(crowd.frame(time))
            trials.append({"agent_id": identifier, "mode": mode, "start_m": start.tolist(),
                           "initial_goal": point_evidence(route, start, identifier), "frames": samples,
                           "exit_events": events})
    return trials


def align_passage(scene):
    binding = {"type": "passage_width", "floor_index": 0, "target_id": "P1"}
    options = optimization_settings(scene, {"parameter": binding, "target_value": 8.4,
                                             "limits": {**DEFAULT_LIMITS, "passage_added_area_m2": 12}})
    candidate, = building_candidates(scene, options)
    if candidate["status"] != "pending":
        raise ValueError(candidate["reasons"])
    return candidate["scene"]


def request_for(scene, archived):
    raw, rasters, layout, _ = prepare_building(scene, load_layout)
    trace = archived["trajectory"]
    agents = trace["frames"][0]["agents"]
    check_building_agents(agents, raw, rasters, layout)
    cells = {item["exit_id"]: item["cells"] for item in layout["exits"]}
    request = SimulationInput(
        result_id=trace["result_id"], scene_id=trace["scene_id"], revision=raw["meta"]["revision"],
        input_hash=building_identity(layout, rasters)[1], scene=raw["floors"][0], grid=layout["grid"],
        walkable=layout["walkable"], exit_ids=tuple(cells), exit_cells=cells, initial_agents=agents,
        seed=trace["simulation_settings"]["seed"], horizon_s=trace["frames"][-1]["time_s"],
        step_s=raw["floors"][0]["params"]["dt"], connections=layout["connections"],
        placement_version=placement_version(rasters), opening_rects=layout["opening_rects"],
        bank_rects=layout["bank_rects"],
    )
    return request, layout


def full_trial(name, model, directory, archived, scene, recovery):
    request, layout = request_for(scene, archived)
    path = directory / f"{name}.json.gz"
    if path.exists():
        raw = path.read_bytes()
        trace = json.loads(gzip.decompress(raw))
    else:
        solver = trajectory.TrajectorySolver(model)
        print(f"STDDN start {name}", flush=True)
        if recovery:
            with patch.object(trajectory, "Navigation", BankSideNavigation):
                trace = solver(request)
            trace["simulation_settings"]["planner_version"] = EXPERIMENTAL_PLANNER
        else:
            trace = solver(request)
        raw = gzip.compress(encoded(trace), compresslevel=3, mtime=0)
        temporary = path.with_suffix(".part")
        temporary.write_bytes(raw)
        temporary.replace(path)
    reference = archived["trajectory"]
    same_settings = {**trace, "simulation_settings": {**trace["simulation_settings"],
                     "planner_version": reference["simulation_settings"]["planner_version"]}}
    expected_planner = EXPERIMENTAL_PLANNER if recovery else reference["simulation_settings"]["planner_version"]
    if (trace["frames"][0]["agents"] != request.initial_agents
            or trace["input_hash"] != request.input_hash or trace["model_sha256"] != model.model_sha256
            or trace["simulation_settings"]["planner_version"] != expected_planner
            or trace["initial_state_hash"] != reference["initial_state_hash"]
            or trace["behavior_hash"] != reference["behavior_hash"]):
        raise ValueError(f"Trial inputs differ from the frozen archive: {name}")
    threshold = archived["analysis"]["threshold"]
    _, analysis = analyze(trace, threshold["value"], threshold["basis"], include_field=False)
    stationary = stationary_tail(trace, 20)
    route = make_navigation(layout)
    inside = sum(not route.clear_of_openings(agent["position_m"]) for frame in trace["frames"]
                 for agent in frame["agents"])
    remaining = len(trace["frames"][-1]["agents"])
    return {
        "trace_file": path.name, "trace_sha256": hashlib.sha256(raw).hexdigest(), "source": trace["source"],
        "planner_version": trace["simulation_settings"]["planner_version"],
        "input_hash": trace["input_hash"], "initial_state_hash": trace["initial_state_hash"],
        "matches_archive_except_planner_label": same_settings == reference,
        "remaining": remaining, "stationary_20s": stationary["stationary"],
        "completion_s": None if remaining else max(event["time_s"] for event in trace["exit_events"]),
        "recorded_positions_inside_bank_or_hole": inside,
        "congestion_m2s": analysis["metrics"]["congestion_area_time"]["value"],
        "bank_rects": request.bank_rects, "layout": scene,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()
    protocol = read_json(args.archive / "protocol.json")
    checked_sources(protocol, args.archive / "runner.py")
    model = StddnModel(args.model)
    if protocol["scenario"] != "mall" or model.model_sha256 != protocol["model_sha256"]:
        raise ValueError("Use the mall holdout and its frozen ONNX model.")
    load, hashes, rows, isolated = archives(args.archive, protocol)
    if not rows or len(isolated) != 2:
        raise ValueError("The archived endpoints needed by this study are missing.")
    standard = load("S1", "F0008")
    aligned = align_passage(standard["layout"])
    cases = [("S1-wide-original", standard, standard["layout"], False),
             ("S1-aligned-original", standard, aligned, False)]
    for label in protocol["groups"]:
        view = load(label, "F0008")
        cases.append((f"{label}-wide-recovery", view, view["layout"], True))
    for name, key in (("S1-wide-four-meter-stair", "F0002"), ("S1-seven-meter-control", BASELINE)):
        view = load("S1", key)
        cases.append((name, view, view["layout"], True))
    frozen = {
        "archive_protocol_sha256": digest(protocol), "archive_file_sha256": hashes,
        "model_sha256": model.model_sha256, "script_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "cases": {name: {"recovery": recovery, "layout": scene} for name, _, scene, recovery in cases},
    }
    args.out_dir.mkdir(parents=True, exist_ok=True)
    protocol_path = args.out_dir / "protocol.json"
    if protocol_path.exists() and digest(read_json(protocol_path)) != digest(frozen):
        raise ValueError("Inputs differ from the saved probe protocol.")
    write_json(protocol_path, frozen)
    write_json(args.out_dir / "archived-endpoints.json", rows)
    write_json(args.out_dir / "isolated-trials.json", isolated_trials(model, isolated))
    print(f"Archived endpoints inspected: {len(rows)}", flush=True)
    results = {name: full_trial(name, model, args.out_dir, view, scene, recovery)
               for name, view, scene, recovery in cases}
    if not results["S1-wide-original"]["matches_archive_except_planner_label"]:
        raise ValueError("The unmodified run did not reproduce the archived case.")
    write_json(args.out_dir / "summary.json", {"protocol_sha256": digest(frozen), "runs": results})
    print(f"PASS {len(results)} STDDN probe results: {args.out_dir / 'summary.json'}", flush=True)


if __name__ == "__main__":
    main()
