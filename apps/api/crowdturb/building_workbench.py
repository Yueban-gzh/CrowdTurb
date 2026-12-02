"""Compose a two-floor run from native A scenes for the workbench."""

from copy import deepcopy
from hashlib import sha256
import json
import math

from .simulation_input import SimulationInput, initial_agents


BUILDING_VERSION = "crowdturb-building-1"
FLOOR_HEIGHT = 3.5


def _hash(data):
    return sha256(json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def default_building(floor):
    width, depth = floor["geometry"]["size"]
    lower = deepcopy(floor)
    upper = deepcopy(floor)
    lower["meta"]["name"] = "一楼展厅"
    upper["meta"]["name"] = "二楼展厅"
    return {
        "version": BUILDING_VERSION,
        "meta": {"name": "双层展厅", "revision": 1},
        "floors": [lower, upper],
        "stair": {"x_m": width / 2, "lower_y_m": depth * 0.45, "upper_y_m": depth * 0.65, "width_m": 2},
    }


def _layout(floors, stair, widths):
    import numpy as np

    lower, upper = floors
    resolution = float(lower["res"])
    nx, lower_rows, upper_rows = lower["Nx"], lower["Ny"], upper["Ny"]
    if upper["res"] != resolution or upper["Nx"] != nx:
        raise ValueError("两层楼板需要相同宽度与网格分辨率。")
    names = ("x_m", "lower_y_m", "upper_y_m", "width_m")
    if not isinstance(stair, dict) or any(type(stair.get(key)) not in (int, float) for key in names):
        raise ValueError("请提供楼梯横坐标、两端纵坐标与宽度。")
    x, lower_y, upper_y, width = (stair[key] for key in names)
    if not (1 <= width <= 4 and 0 <= lower_y < lower_rows * resolution and 0 <= upper_y < upper_rows * resolution
            and width / 2 <= x <= nx * resolution - width / 2 and 3 <= abs(upper_y - lower_y) <= 12):
        raise ValueError("楼梯须位于楼板内，宽度 1–4 米，水平长度 3–12 米。")
    lower_cell = math.floor(lower_y / resolution)
    upper_cell = math.floor(upper_y / resolution)
    columns = [ix for ix in range(nx) if abs((ix + 0.5) * resolution - x) <= width / 2]
    if not columns or not all(lower["walkable"][lower_cell, column] and upper["walkable"][upper_cell, column]
                              for column in columns):
        raise ValueError("楼梯平台被墙或设施占用，请调整端点或宽度。")

    stair_rows = max(2, math.ceil(math.hypot(upper_y - lower_y, FLOOR_HEIGHT) / resolution))
    # Insert blocked rows between physical spaces to prevent spurious STDDN neighbours.
    padding = math.ceil(4.25 / resolution)
    stair_start = lower_rows + padding
    upper_start = stair_start + stair_rows + padding
    total_rows = upper_start + upper_rows
    if nx * total_rows > 12000:
        raise ValueError("双层评估最多支持 12000 个栅格单元，请增大两层场景的网格分辨率。")
    walkable = np.zeros((total_rows, nx), dtype=bool)
    density = np.zeros((total_rows, nx), dtype=float)
    walkable[:lower_rows] = lower["walkable"]
    walkable[upper_start:] = upper["walkable"]
    walkable[stair_start:stair_start + stair_rows, columns] = True
    density[:lower_rows] = lower["rho0"]
    density[upper_start:] = upper["rho0"]

    connections = {}
    for column in columns:
        for a, b in (((column, lower_cell), (column, stair_start)),
                     ((column, stair_start + stair_rows - 1), (column, upper_start + upper_cell))):
            connections[a] = b
            connections[b] = a

    return {
        "grid": {"nx": nx, "ny": total_rows, "dx": resolution, "dy": resolution, "origin": [0, 0]},
        "walkable": walkable.tolist(), "density": density.tolist(), "connections": connections,
        "exits": [{"exit_id": key, "cells": cells, "width_m": widths[key]}
                  for key, cells in sorted(lower["exit_cells"].items())],
        "building": {
            "floors": [{"row": 0, "rows": lower_rows, "height_m": 0},
                       {"row": upper_start, "rows": upper_rows, "height_m": FLOOR_HEIGHT}],
            "stair": {**{key: stair[key] for key in names}, "row": stair_start, "rows": stair_rows,
                      "left_m": columns[0] * resolution, "right_m": (columns[-1] + 1) * resolution},
        },
    }


def build_building_preview(scene, load_layout, simulate):
    from crowdturb_analysis.comparison import comparability_errors
    from crowdturb_analysis.core import analyze

    floors = scene.get("floors")
    if not isinstance(floors, list) or len(floors) != 2:
        raise ValueError("双层场景需要一楼和二楼两个布局。")
    (lower, lower_raster, lower_problems), (upper, upper_raster, upper_problems) = map(load_layout, floors)
    rasters = lower_raster, upper_raster
    widths = {exit_item["id"]: exit_item["width"] for exit_item in lower["exits"]}
    stair = scene.get("stair")
    baseline = _layout(rasters, stair, widths)
    upper_offset = baseline["building"]["floors"][1]["row"] * baseline["grid"]["dy"]
    agents = []
    for level, (floor, raster) in enumerate(zip((lower, upper), rasters), 1):
        people = sum(zone["count"] for zone in floor["crowd"]["zones"])
        for agent in initial_agents(raster, people, id_prefix=f"F{level}"):
            if level == 2:
                agent["position_m"][1] += upper_offset
            agents.append(agent)
    params = lower["params"]
    if not all(math.isfinite(params[key]) and params[key] > 0 for key in ("T", "walk_speed")):
        raise ValueError("评估时长和步行速度必须为正的有限数值。")
    threshold = params.get("jam_density", 1.5)
    basis = "楼层和楼梯的格子密度，阈值取自一楼场景参数"
    revision = max(lower["meta"].get("revision", 1), upper["meta"].get("revision", 1))

    def artifacts(layout, result_id):
        mask_hash = _hash(layout["walkable"])
        stair_layout = layout["building"]["stair"]
        projected_stair = {key: stair_layout[key] for key in ("x_m", "lower_y_m", "upper_y_m", "row", "rows")}
        input_hash = _hash({"floors": [raster["input_hash"] for raster in rasters],
                            "mask": mask_hash, "stair": projected_stair})
        cells = {exit_item["exit_id"]: exit_item["cells"] for exit_item in layout["exits"]}
        trajectory = simulate(SimulationInput(
            result_id=result_id, scene_id="workbench-building", revision=revision, input_hash=input_hash,
            scene=lower, grid=layout["grid"], walkable=layout["walkable"], exit_ids=tuple(cells), exit_cells=cells,
            initial_agents=agents, seed=0, horizon_s=params["T"], step_s=params.get("dt", 0.08),
            connections=layout["connections"],
        ))
        _, analysis = analyze(trajectory, threshold, basis)
        bundle = {"schema_version": "1.0.0", "scene_id": trajectory["scene_id"], "scene_revision": revision,
                  "grid": layout["grid"], "walkable": layout["walkable"], "initial_density": layout["density"],
                  "exits": layout["exits"], "building": layout["building"],
                  "provenance": {"input_hash": input_hash, "mask_hash": mask_hash}}
        # The viewer derives display heat from the trajectory; D's metrics stay authoritative.
        return {"scene": bundle, "trajectory": trajectory, "analysis": analysis}

    views = {"baseline": artifacts(baseline, "baseline")}
    metrics = views["baseline"]["analysis"]["metrics"]
    width = stair["width_m"]
    increment = max(0.5, 2 * baseline["grid"]["dx"])
    expanded = width + increment
    new_width = round(expanded if expanded <= 4 else max(1, width - increment), 4)
    modified = {**stair, "width_m": new_width}
    candidate_id = "S0001"
    candidate = {"candidate_id": candidate_id, "changes": [{"stair_width_m": new_width}],
                 "status": "pending", "reasons": [], "metrics": None}
    recommendation = "baseline"
    try:
        alternate = _layout(rasters, modified, widths)
        if baseline["walkable"] == alternate["walkable"]:
            candidate.update(status="duplicate", reasons=["在当前栅格精度下，两种宽度使用相同的通行单元。"])
        else:
            result = artifacts(alternate, candidate_id)
            errors = comparability_errors(views["baseline"]["trajectory"], result["trajectory"])
            if errors:
                candidate.update(status="incomparable", reasons=errors)
            else:
                views[candidate_id] = result
                compared = result["analysis"]["metrics"]
                deltas = {key: compared[key]["value"] - metric["value"] for key, metric in metrics.items()}
                changes = [deltas[key] for key in ("remaining_at_end", "congestion_area_time")]
                better = any(delta < -1e-9 for delta in changes)
                worse = any(delta > 1e-9 for delta in changes)
                status = "tradeoff" if better and worse else "worsened" if worse else "improved" if better else "unchanged"
                candidate.update(status=status, metrics=compared, deltas=deltas)
                if status == "improved":
                    recommendation = candidate_id
    except (RuntimeError, ValueError) as error:
        candidate.update(status="failed", reasons=[str(error)])

    return {"scene": {"version": BUILDING_VERSION, "meta": {"name": "双层展厅", "revision": revision},
                      "floors": [lower, upper], "stair": stair},
            "views": views, "comparison": {"baseline_metrics": metrics, "candidates": [candidate],
                                           "recommendation": recommendation},
            "problems": [*lower_problems, *upper_problems]}
