"""Compose a two-floor run from native A scenes for the workbench."""

from copy import deepcopy
from hashlib import sha256
import json
import math
from jsonschema import ValidationError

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


def prepare_building(scene, load_layout):
    if not isinstance(scene, dict) or scene.get("version") != BUILDING_VERSION:
        raise ValueError("工作台只支持完整双层场景。")
    floors = scene.get("floors")
    if not isinstance(floors, list) or len(floors) != 2:
        raise ValueError("双层场景需要一楼和二楼两个布局。")
    loaded = [load_layout(floor) for floor in floors]
    normalized = {**deepcopy(scene), "floors": [item[0] for item in loaded]}
    meta = normalized.setdefault("meta", {})
    if not isinstance(meta, dict):
        raise ValueError("双层场景 meta 必须是对象。")
    meta.setdefault("name", "双层展厅")
    meta.setdefault("revision", max(f["meta"].get("revision", 1) for f in normalized["floors"]))
    if (not isinstance(meta["name"], str) or not meta["name"].strip()
            or type(meta["revision"]) is not int or meta["revision"] < 1):
        raise ValueError("场景名称须非空，修订号须为正整数。")
    rasters = [item[1] for item in loaded]
    widths = {item["id"]: item["width"] for item in normalized["floors"][0]["exits"]}
    layout = _layout(rasters, normalized.get("stair"), widths)
    return normalized, rasters, layout, [p for item in loaded for p in item[2]]


def build_building_preview(scene, load_layout, simulate, optimization=None):
    from crowdturb_analysis.building import optimization_settings, building_candidates, over_budget, compare_building
    from crowdturb_analysis.core import analyze

    scene, rasters, baseline, problems = prepare_building(scene, load_layout)
    options = optimization_settings(scene, optimization)
    agents = []
    for index, (floor, raster) in enumerate(zip(scene["floors"], rasters)):
        offset = baseline["building"]["floors"][index]["row"] * baseline["grid"]["dy"]
        for agent in initial_agents(raster, sum(z["count"] for z in floor["crowd"]["zones"]), id_prefix=f"F{index + 1}"):
            agent["position_m"][1] += offset
            agents.append(agent)
    params = scene["floors"][0]["params"]
    if not all(math.isfinite(params[key]) and params[key] > 0 for key in ("T", "walk_speed")):
        raise ValueError("评估时长和步行速度必须为正的有限数值。")
    threshold = params.get("jam_density", 1.5)
    basis = "楼层和楼梯的格子密度，阈值取自一楼场景参数"

    def identity(layout, floor_rasters):
        mask_hash = _hash(layout["walkable"])
        stair = layout["building"]["stair"]
        digest = _hash({"floors": [r["input_hash"] for r in floor_rasters], "mask": mask_hash,
                       "stair": {k: stair[k] for k in ("x_m", "lower_y_m", "upper_y_m", "row", "rows")}})
        return mask_hash, digest

    def artifacts(raw, floor_rasters, layout, result_id):
        mask_hash, input_hash = identity(layout, floor_rasters)
        grid = layout["grid"]
        for agent in agents:
            x, y = agent["position_m"]
            ix, iy = math.floor(x / grid["dx"]), math.floor(y / grid["dy"])
            if not layout["walkable"][iy][ix] or layout["density"][iy][ix] <= 0:
                raise ValueError("候选覆盖初始人员或改变了其初始支撑区域。")
        revision = max(f["meta"].get("revision", 1) for f in raw["floors"])
        cells = {item["exit_id"]: item["cells"] for item in layout["exits"]}
        trajectory = simulate(SimulationInput(
            result_id=result_id, scene_id="workbench-building", revision=revision, input_hash=input_hash,
            scene=raw["floors"][0], grid=grid, walkable=layout["walkable"], exit_ids=tuple(cells), exit_cells=cells,
            initial_agents=deepcopy(agents), seed=0, horizon_s=params["T"], step_s=params.get("dt", 0.08),
            connections=layout["connections"],
        ))
        _, analysis = analyze(trajectory, threshold, basis)
        bundle = {"schema_version": "1.0.0", "scene_id": trajectory["scene_id"], "scene_revision": revision,
                  "grid": grid, "walkable": layout["walkable"], "initial_density": layout["density"],
                  "exits": layout["exits"], "building": layout["building"],
                  "provenance": {"input_hash": input_hash, "mask_hash": mask_hash}}
        return {"scene": bundle, "trajectory": trajectory, "analysis": analysis}

    views = {"baseline": artifacts(scene, rasters, baseline, "baseline")}
    plans = building_candidates(scene, options)
    seen = {identity(baseline, rasters)[1]}
    attempts = 0
    for plan in plans:
        if plan["status"] != "pending":
            continue
        exceeded = over_budget(plan, options)
        if exceeded:
            plan.update(status="over_budget", reasons=["超出修改预算：" + ", ".join(exceeded)])
            continue
        try:
            raw, candidate_rasters, candidate_layout, _ = prepare_building(plan["scene"], load_layout)
            digest = identity(candidate_layout, candidate_rasters)[1]
            if digest in seen:
                plan.update(status="duplicate", reasons=["与基准或已有候选使用相同计算输入。"])
                continue
            seen.add(digest)
            if attempts >= options["max_runs"]:
                plan["reasons"] = ["达到候选实际运行次数，尚未评价。"]
                continue
            attempts += 1
            views[plan["candidate_id"]] = artifacts(raw, candidate_rasters, candidate_layout, plan["candidate_id"])
        except (RuntimeError, ValueError, ValidationError) as error:
            plan.update(status="failed", reasons=[str(error)])
    comparison = compare_building(views, plans, options, threshold, basis)
    return {"scene": scene, "views": views, "comparison": comparison, "problems": problems}
