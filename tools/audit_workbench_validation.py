"""Reproduce validation-stage mismatches without running ONNX or changing saved data."""

import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.workbench import load_layout, set_team_paths
from apps.api.crowdturb.building_workbench import default_building, prepare_building
from packages.solver.trajectory import DT, MAX_PEOPLE, MAX_STEPS, TrajectorySolver


def empty_building():
    floor = json.loads((ROOT / "apps/web/scene-config/scenes/mall_demo.json").read_text(encoding="utf-8"))
    scene = default_building(floor)
    for item in scene["floors"]:
        item["geometry"].update(walls=[], obstacles=[], facilities=[], passages=[])
        item["variable_parameters"] = []
        item["crowd"]["zones"] = [{"id": "Z1", "name": "测试人群", "polygon": [[2, 2], [6, 2], [6, 6], [2, 6]],
                                   "count": 2, "profile": "standing"}]
        item["exits"] = [{"id": "E1", "name": "南侧出口", "side": "S", "offset": 22, "width": 4}]
        item["params"]["T"] = 8
    scene["stair"] = {"x_m": 24, "lower_y_m": 12, "upper_y_m": 20, "width_m": 2}
    return scene


def facility(identifier, name, center, length=2, width=2):
    return {"id": identifier, "name": name, "kind": "exhibit", "effect": "block", "center": center,
            "length": length, "width": width, "rotation_deg": 0, "movable": True, "resizable": False}


def audit():
    set_team_paths(ROOT)
    base = empty_building()
    cases = []

    def check(name, scene):
        try:
            result = prepare_building(scene, load_layout)
            cases.append({"case": name, "accepted": True, "warnings": result[3]})
        except (ValueError, RuntimeError) as exc:
            cases.append({"case": name, "accepted": False, "error": str(exc)})

    check("clean_template", base)
    scene = deepcopy(base)
    scene["floors"][0]["crowd"]["zones"][0]["count"] = 121
    check("geometry_accepts_123_people", scene)
    scene = deepcopy(base)
    for floor in scene["floors"]:
        floor["params"]["T"] = 129
    check("geometry_accepts_129_seconds", scene)
    scene = deepcopy(base)
    scene["floors"][1]["geometry"]["facilities"] = [facility("FU", "上层靠南服务台", [24, .8], 2, 1)]
    check("upper_facility_near_unused_boundary_exit", scene)
    scene["floors"][1]["exits"] = []
    check("same_upper_facility_without_unused_exit", scene)
    scene = deepcopy(base)
    scene["floors"][0]["geometry"]["facilities"] = [facility("FX", "测试展台", [10, 24])]
    scene["floors"][0]["variable_parameters"] = [{"name": "测试横坐标范围", "type": "facility_center_x",
        "target_id": "FX", "unit": "m", "allowed_range": [8, 9], "current_value": 10,
        "scene_diff": [{"facility_id": "FX", "center": [10, 24]}]}]
    check("physically_clear_but_outside_comparison_range", scene)
    scene["floors"][0]["variable_parameters"] = []
    check("same_geometry_without_comparison_declaration", scene)
    scene = deepcopy(base)
    scene["floors"][0]["geometry"]["obstacles"] = [{"id": "OB", "name": "平台阻挡", "x": 23, "y": 11.5, "w": 2, "h": 1}]
    check("blocked_stair_control", scene)
    scene = deepcopy(base)
    scene["floors"][0]["geometry"]["facilities"] = [facility("FX", "小座椅", [10, 24], .1, .1)]
    check("subgrid_facility_warning", scene)

    guards = []
    for name, people, horizon in [("population_guard", MAX_PEOPLE + 1, 8), ("horizon_guard", 4, MAX_STEPS * DT + 1)]:
        # Real entry guard, before navigation/model access. None is never used for inference.
        try:
            TrajectorySolver(None)(SimpleNamespace(initial_agents=[None] * people, horizon_s=horizon))
            guards.append({"case": name, "rejected": False})
        except ValueError as exc:
            guards.append({"case": name, "rejected": True, "error": str(exc)})
    sources = ["apps/api/crowdturb/building_workbench.py", "apps/web/scene-config/python/scene_io.py", "packages/solver/trajectory.py"]
    return {"purpose": "synthetic development reproduction; no ONNX inference, no performance or applicability claim",
            "sources_sha256": {name: sha256((ROOT / name).read_bytes()).hexdigest() for name in sources},
            "execution_limits": {"people": MAX_PEOPLE, "seconds": MAX_STEPS * DT}, "cases": cases, "execution_guards": guards}


def archived_failure(db, run_id):
    with sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True) as connection:
        row = connection.execute("SELECT record_json, artifacts_json FROM review_runs WHERE run_id=?", (run_id,)).fetchone()
    if row is None:
        raise ValueError("指定归档不存在")
    record, artifacts = map(json.loads, row)
    scene = artifacts["scene"]
    return {"run_id": run_id, "status": record["status"], "error": record.get("error"),
            "population": sum(zone["count"] for floor in scene["floors"] for zone in floor["crowd"]["zones"]),
            "horizon": [floor["params"]["T"] for floor in scene["floors"]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=ROOT / "output/validation-audit.json")
    parser.add_argument("--db", type=Path, help="Optional existing database; opened read-only")
    parser.add_argument("--run-id", help="Optional archived run to inspect with --db")
    args = parser.parse_args()
    if bool(args.db) != bool(args.run_id):
        parser.error("--db and --run-id must be provided together")
    report = audit()
    if args.db:
        report["archived_failure"] = archived_failure(args.db, args.run_id)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Recorded {len(report['cases'])} geometry cases and {len(report['execution_guards'])} execution guards: {args.report}")


if __name__ == "__main__":
    main()
