"""Build a real-time scene from the workbench's validated A layouts."""

import math

from .building_workbench import BUILDING_VERSION, _layout
from .trajectory_mock import initial_agents


def prepare_live_layout(raw, load_layout):
    import numpy as np

    is_building = raw.get("version") == BUILDING_VERSION
    inputs = raw.get("floors") if is_building else [raw]
    if not isinstance(inputs, list) or len(inputs) != (2 if is_building else 1):
        raise ValueError("实时仿真需要有效的楼层布局。")
    floors, rasters, _ = zip(*(load_layout(item) for item in inputs))
    lower = rasters[0]
    resolution = float(lower["res"])
    speed = float(floors[0]["params"]["walk_speed"])
    threshold = float(floors[0]["params"].get("jam_density", 1.5))
    if not all(math.isfinite(value) and value > 0 for value in (speed, threshold)):
        raise ValueError("步行速度与热力色标上限须为正的有限数值。")
    widths = [{item["id"]: item["width"] for item in floor["exits"]} for floor in floors]

    def exits_for(level, row_offset):
        return [{"exit_id": f"F{level + 1}-{key}", "width_m": widths[level][key],
                 "cells": [[x, y + row_offset] for x, y in cells]}
                for key, cells in sorted(rasters[level]["exit_cells"].items())]

    if is_building:
        layout = _layout(rasters, raw.get("stair"), widths[0])
        building = layout["building"]
        offsets = [floor["row"] for floor in building["floors"]]
        stair = building["stair"]
        stair_rows = range(stair["row"], stair["row"] + stair["rows"])
        lanes = [index for index, free in enumerate(layout["walkable"][stair["row"]]) if free]
        if len(lanes) < 2:
            raise ValueError("双向楼梯至少需要两列通行栅格，请增大楼梯宽度或减小栅格尺寸。")
        split = len(lanes) // 2
        exit_routes = [exits_for(level, offset) for level, offset in enumerate(offsets)]
        connections = [[list(a), list(b)] for a, b in layout["connections"].items()]
        route_lanes = [lanes[split:], lanes[:split]]
        raw = {"version": BUILDING_VERSION, "meta": {"name": "双层展厅"}, "floors": floors,
               "stair": {key: stair[key] for key in ("x_m", "lower_y_m", "upper_y_m", "width_m")}}
        grid, walkable, density = (layout[key] for key in ("grid", "walkable", "density"))
        bundle = {"building": building}
    else:
        offsets = [0]
        stair_rows, route_lanes, connections = [], [[]], []
        exit_routes = [exits_for(0, 0)]
        raw = floors[0]
        grid = {"nx": lower["Nx"], "ny": lower["Ny"], "dx": resolution, "dy": resolution, "origin": [0, 0]}
        walkable, density = lower["walkable"].tolist(), lower["rho0"].tolist()
        bundle = {}

    openings = []
    agents = []
    for level, (floor, raster, offset) in enumerate(zip(floors, rasters, offsets)):
        route = 1 - level if is_building else 0
        people = sum(zone["count"] for zone in floor["crowd"]["zones"])
        for agent in initial_agents(raster, people, id_prefix=f"F{level + 1}"):
            agent["position_m"][1] += offset * resolution
            agents.append({**agent, "route": route})
        openings.append([[int(x), int(y) + offset] for y, x in np.argwhere(raster["rho0"] > 0)])

    bundle.update(schema_version="1.0.0", scene_id="workbench-live", scene_revision=1,
                  grid=grid, walkable=walkable, initial_density=density,
                  exits=[item for route in exit_routes for item in route])
    return {"scene": raw, "bundle": bundle, "speed": speed, "threshold": threshold,
            "agents": agents, "openings": openings, "routes": exit_routes,
            "connections": connections, "stair_rows": list(stair_rows), "route_lanes": route_lanes}
