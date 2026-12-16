"""Build a real-time double-floor scene with walkable destinations."""

import math

from .building_workbench import BUILDING_VERSION, prepare_building_layout
from .simulation_input import initial_agents


def _nearest_walkable(raster, point):
    walkable = raster["walkable"]
    ny, nx = walkable.shape
    ix = min(max(int(point[0] / raster["res"]), 0), nx - 1)
    iy = min(max(int(point[1] / raster["res"]), 0), ny - 1)
    for radius in range(0, 8):
        for dy in range(-radius, radius + 1):
            for dx in range(-radius, radius + 1):
                if max(abs(dx), abs(dy)) != radius:
                    continue
                x, y = ix + dx, iy + dy
                if 0 <= x < nx and 0 <= y < ny and walkable[y][x]:
                    return [x, y]
    return None


def prepare_live_layout(raw, load_layout):
    import numpy as np

    if raw.get("version") != BUILDING_VERSION:
        raise ValueError("实时仿真只支持双层场景。")
    floors, rasters, layout, _ = prepare_building_layout(raw, load_layout, crowd_policy="fixed")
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

    building = layout["building"]
    offsets = [floor["row"] for floor in building["floors"]]
    stair = building["stair"]
    stair_rows = range(stair["row"], stair["row"] + stair["rows"])
    lanes = [index for index, free in enumerate(layout["walkable"][stair["row"]]) if free]
    if len(lanes) < 2:
        raise ValueError("双向楼梯至少需要两列通行栅格，请增大楼梯宽度或减小栅格尺寸。")
    split = len(lanes) // 2
    # Only the lower floor has external exits; the upper floor uses the stairs.
    exit_routes = [exits_for(0, offsets[0])]
    connections = [[list(a), list(b)] for a, b in layout["connections"].items()]
    route_lanes = [lanes[split:], lanes[:split]]
    raw = {"version": BUILDING_VERSION, "meta": {"name": "双层展厅"}, "floors": floors,
           "stair": {key: stair[key] for key in ("x_m", "lower_y_m", "upper_y_m", "width_m")}}
    grid, walkable, density = (layout[key] for key in ("grid", "walkable", "density"))
    bundle = {"building": building}

    destinations = []
    used_cells = {0: set(), 1: set()}

    def add_destination(level, identifier, label, kind, cell):
        if cell is None:
            return
        x, y = cell
        if not (0 <= x < rasters[level]["Nx"] and 0 <= y < rasters[level]["Ny"]):
            return
        if not rasters[level]["walkable"][y][x] or (x, y) in used_cells[level]:
            return
        used_cells[level].add((x, y))
        destinations.append({
            "id": f"F{level + 1}-{identifier}", "label": label, "kind": kind,
            "floor": level, "cell": [int(x), int(y) + offsets[level]],
        })

    def add_area(level, identifier, label, kind, center, spread=1.5):
        for suffix, (dx, dy) in enumerate(((0, 0), (spread, 0), (-spread, 0), (0, spread), (0, -spread))):
            add_destination(level, f"{identifier}-{suffix}", label, kind,
                            _nearest_walkable(rasters[level], [center[0] + dx, center[1] + dy]))

    for level, (floor, raster) in enumerate(zip(floors, rasters)):
        if level == 0:
            for exit_id, cells in sorted(raster["exit_cells"].items()):
                add_destination(level, exit_id, exit_id, "exit", cells[len(cells) // 2])
        for facility in floor["geometry"].get("facilities", []):
            add_area(level, facility["id"], facility.get("name", facility["id"]), "facility",
                     facility["center"])
        for zone in floor["crowd"]["zones"]:
            polygon = zone["polygon"]
            center = [sum(point[0] for point in polygon) / len(polygon),
                      sum(point[1] for point in polygon) / len(polygon)]
            add_area(level, zone["id"], zone.get("name", zone["id"]), "zone", center)
    if not destinations:
        raise ValueError("实时仿真没有可用的目的地。")

    def near_cells(raster, targets, radius_m):
        """Walkable cells within radius_m of a door or stair landing."""
        walkable = raster["walkable"]
        ny, nx = walkable.shape
        cells, seen = [], set()
        radius = max(1, int(round(radius_m / resolution)))
        for target in targets:
            cx, cy = int(target[0] / resolution), int(target[1] / resolution)
            for iy in range(max(0, cy - radius), min(ny, cy + radius + 1)):
                for ix in range(max(0, cx - radius), min(nx, cx + radius + 1)):
                    if walkable[iy][ix] and (ix, iy) not in seen:
                        seen.add((ix, iy))
                        cells.append([ix, iy])
        return cells

    exit_targets = [
        [(x + 0.5) * resolution, (y + 0.5) * resolution]
        for cells in rasters[0]["exit_cells"].values() for x, y in cells
    ]
    lower_sources = near_cells(rasters[0], exit_targets, 2.4)
    stair_top = (stair["x_m"], stair["upper_y_m"])
    upper_sources = near_cells(rasters[1], [stair_top], 2.4)
    if not lower_sources or not upper_sources:
        raise ValueError("入口或楼梯附近没有可用的入场栅格。")

    openings = []
    agents = []
    for level, (floor, raster, offset) in enumerate(zip(floors, rasters, offsets)):
        people = sum(zone["count"] for zone in floor["crowd"]["zones"])
        for agent in initial_agents(raster, people, id_prefix=f"F{level + 1}"):
            agent["position_m"][1] += offset * resolution
            agents.append({**agent, "floor": level, "route": destinations[0]["id"]})
        sources = lower_sources if level == 0 else upper_sources
        openings.append([[int(x), int(y) + offset] for x, y in sources])

    bundle.update(schema_version="1.0.0", scene_id="workbench-live", scene_revision=1,
                  grid=grid, walkable=walkable, initial_density=density,
                  exits=[item for route in exit_routes for item in route])
    return {"scene": raw, "bundle": bundle, "speed": speed, "threshold": threshold,
            "opening_rects": layout["opening_rects"] + layout["bank_rects"],
            "agents": agents, "openings": openings, "destinations": destinations,
            "connections": connections, "stair_rows": list(stair_rows), "route_lanes": route_lanes}
