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


def building_geometry(scene):
    return {"stair": scene["stair"], "floors": [{key: floor[key] for key in ("geometry", "exits")}
                                              for floor in scene["floors"]]}


def changed_components(baseline, candidate):
    result = ["楼梯"] if baseline["stair"] != candidate["stair"] else []
    for index, (old, new) in enumerate(zip(baseline["floors"], candidate["floors"]), 1):
        prefix = "一层" if index == 1 else "二层"
        for key, label in (("exits", "出口"), ("passages", "通道"), ("facilities", "设施"), ("openings", "洞口")):
            before = {item["id"]: item for item in (old if key == "exits" else old["geometry"]).get(key, [])}
            after = {item["id"]: item for item in (new if key == "exits" else new["geometry"]).get(key, [])}
            result.extend(f"{prefix}{label} {identifier}" for identifier in sorted(before.keys() | after.keys())
                          if before.get(identifier) != after.get(identifier))
        if any(old["geometry"].get(key) != new["geometry"].get(key) for key in ("walls", "obstacles", "size", "resolution")):
            result.append(prefix + "墙体或楼板")
    return result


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


def _without_landing(rect, landing):
    """Subtract restored landing cells from an opening in local metres."""
    left, bottom, right, top = rect
    x1, y1, x2, y2 = landing
    if right <= x1 or left >= x2 or top <= y1 or bottom >= y2:
        yield rect
        return
    if bottom < y1:
        yield left, bottom, right, y1
    if top > y2:
        yield left, y2, right, top
    if left < x1:
        yield left, max(bottom, y1), x1, min(top, y2)
    if right > x2:
        yield x2, max(bottom, y1), right, min(top, y2)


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
    restored = [col for col in columns if upper["opening_mask"][upper_cell, col]
                and not upper["wall_mask"][upper_cell, col] and not upper["obstacle_mask"][upper_cell, col]]
    if any(lower["opening_mask"][lower_cell, col] for col in columns):
        raise ValueError("一楼楼梯平台被开洞占用，请调整端点或宽度。")
    if not columns or not all(lower["walkable"][lower_cell, col] and
                              (upper["walkable"][upper_cell, col] or col in restored) for col in columns):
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
    walkable[upper_start + upper_cell, restored] = True
    walkable[stair_start:stair_start + stair_rows, columns] = True
    density[:lower_rows] = lower["rho0"]
    density[upper_start:] = upper["rho0"]

    # Keep floor rasters and spawn areas intact. Only the composed route can
    # use the restored deck. No continuous path may cross the rest of a hole.
    upper_rects = upper["opening_rects"]
    for col in restored:
        landing = (col * resolution, upper_cell * resolution,
                   (col + 1) * resolution, (upper_cell + 1) * resolution)
        upper_rects = [part for rect in upper_rects for part in _without_landing(rect, landing)]
    offset = upper_start * resolution
    opening_rects = tuple(lower["opening_rects"]) + tuple(
        (left, bottom + offset, right, top + offset) for left, bottom, right, top in upper_rects)

    # Passage banks are solid even where no raster cell centre falls inside.
    bank_rects = lower["bank_rects"] + tuple(
        (left, bottom + offset, right, top + offset) for left, bottom, right, top in upper["bank_rects"])

    connections = {}
    for column in columns:
        for a, b in (((column, lower_cell), (column, stair_start)),
                     ((column, stair_start + stair_rows - 1), (column, upper_start + upper_cell))):
            connections[a] = b
            connections[b] = a

    return {
        "grid": {"nx": nx, "ny": total_rows, "dx": resolution, "dy": resolution, "origin": [0, 0]},
        "walkable": walkable.tolist(), "density": density.tolist(), "connections": connections,
        "opening_rects": opening_rects, "bank_rects": bank_rects,
        "exits": [{"exit_id": key, "cells": cells, "width_m": widths[key]}
                  for key, cells in sorted(lower["exit_cells"].items())],
        "building": {
            "floors": [{"row": 0, "rows": lower_rows, "height_m": 0},
                       {"row": upper_start, "rows": upper_rows, "height_m": FLOOR_HEIGHT}],
            "stair": {**{key: stair[key] for key in names}, "row": stair_start, "rows": stair_rows,
                      "left_m": columns[0] * resolution, "right_m": (columns[-1] + 1) * resolution},
        },
    }


def _validate_building_routes(floors, rasters, layout, *, crowd_policy="redistribute"):
    import numpy as np
    from scene_io import _reachable, validate

    lower, upper = rasters
    stair = layout["building"]["stair"]
    dx = layout["grid"]["dx"]
    columns = range(round(stair["left_m"] / dx), round(stair["right_m"] / dx))
    upper_row = math.floor(stair["upper_y_m"] / dx)
    stair_cells = [(column, upper_row) for column in columns]
    # Run A's geometry and crowd checks with the real upper-floor destination.
    # Keep the original raster intact so stair targets are never exported as exits.
    upper_start = layout["building"]["floors"][1]["row"]
    upper_validation = {**upper, "walkable": np.asarray(layout["walkable"][upper_start:], dtype=bool),
                        "exit_cells": {"楼梯": stair_cells}, "exit_blocked_by_facility": {}}
    problems = []
    for label, floor, raster in (("一楼", floors[0], lower), ("二楼", floors[1], upper_validation)):
        validation_floor = floor
        if label == "二楼":
            # Upper-floor destinations are the stair cells, not the boundary
            # exits retained in A's floor template. Do not apply their opening
            # clearance rules to this floor. load_layout already checks the
            # original declarations; exclude only unused exit bindings from
            # this validation view, without changing the saved/solver scene.
            validation_floor = {**floor, "exits": [], "variable_parameters": [
                item for item in floor.get("variable_parameters", [])
                if not item["type"].startswith("exit_")
            ]}
        results = validate(validation_floor, raster, crowd_policy=crowd_policy)
        errors = [
            item["msg"].replace("出口", "楼梯") if label == "二楼" and "人群区" in item["msg"] else item["msg"]
            for item in results if item["level"] == "error"
        ]
        if errors:
            raise ValueError(f"{label}场景校验失败：" + "；".join(errors))
        problems.extend({**item, "msg": f"{label}检查提示：{item['msg']}"} if item["level"] == "warning" else item for item in results)
    lower_exits = [cell for cells in lower["exit_cells"].values() for cell in cells]
    reachable = _reachable(lower["walkable"], lower_exits)
    lower_row = math.floor(stair["lower_y_m"] / dx)
    if not all(reachable[lower_row, column] for column in columns):
        raise ValueError("一楼楼梯平台无法到达外部出口，请检查楼梯与出口之间的通路。")
    return problems


def prepare_building_layout(scene, load_layout, *, crowd_policy="redistribute"):
    floors = scene.get("floors")
    if not isinstance(floors, list) or len(floors) != 2:
        raise ValueError("双层场景需要一楼和二楼两个布局。")
    normalized, rasters = zip(*(load_layout(floor) for floor in floors))
    widths = {item["id"]: item["width"] for item in normalized[0]["exits"]}
    layout = _layout(rasters, scene.get("stair"), widths)
    problems = _validate_building_routes(normalized, rasters, layout, crowd_policy=crowd_policy)
    return normalized, rasters, layout, problems


def prepare_building(scene, load_layout):
    if not isinstance(scene, dict) or scene.get("version") != BUILDING_VERSION:
        raise ValueError("工作台只支持完整双层场景。")
    floors = scene.get("floors")
    if not isinstance(floors, list) or len(floors) != 2:
        raise ValueError("双层场景需要一楼和二楼两个布局。")
    loaded, rasters, layout, problems = prepare_building_layout(scene, load_layout)
    normalized = {**deepcopy(scene), "floors": list(loaded)}
    meta = normalized.setdefault("meta", {})
    if not isinstance(meta, dict):
        raise ValueError("双层场景 meta 必须是对象。")
    meta.setdefault("name", "双层展厅")
    meta.setdefault("revision", max(f["meta"].get("revision", 1) for f in normalized["floors"]))
    if (not isinstance(meta["name"], str) or not meta["name"].strip()
            or type(meta["revision"]) is not int or meta["revision"] < 1):
        raise ValueError("场景名称须非空，修订号须为正整数。")
    return normalized, rasters, layout, problems


def check_building_agents(agents, scene, rasters, layout):
    from packages.solver.population import agent_radius, validate_initial_agents
    from packages.solver.trajectory import Navigation
    cells = {item["exit_id"]: item["cells"] for item in layout["exits"]}
    nav = Navigation(layout["walkable"], layout["grid"], cells, layout["connections"],
                     layout["opening_rects"] + layout["bank_rects"])
    validate_initial_agents(agents, layout["walkable"], layout["grid"], support=layout["density"], reachable=nav.next_cell)
    radius = agent_radius(layout["grid"]["dx"], layout["grid"]["dy"])
    for index, raster in enumerate(rasters):
        offset = layout["building"]["floors"][index]["row"] * layout["grid"]["dy"]
        guard = raster.get("point_permitted")
        for agent in agents:
            if agent["agent_id"].startswith(f"F{index + 1}-") and guard and not guard([agent["position_m"][0], agent["position_m"][1] - offset], radius):
                raise ValueError(f"候选覆盖初始人员 {agent['agent_id']} 或其所需空间；比较时不会重新分布人员，请移动设施或建立独立设计。")


def building_initial_agents(scene, rasters, layout):
    from packages.solver.resources import check_population_workspace
    check_population_workspace(sum(z["count"] for f in scene["floors"] for z in f["crowd"]["zones"]))
    agents = []
    for index, (floor, raster) in enumerate(zip(scene["floors"], rasters)):
        offset = layout["building"]["floors"][index]["row"] * layout["grid"]["dy"]
        try:
            local = initial_agents(raster, sum(z["count"] for z in floor["crowd"]["zones"]), id_prefix=f"F{index + 1}")
        except ValueError as exc:
            raise ValueError(f"{'一楼' if index == 0 else '二楼'}{exc}") from exc
        for agent in local:
            agent["position_m"][1] += offset
            agents.append(agent)
    check_building_agents(agents, scene, rasters, layout)
    return agents


def preview_initial_population(scene, load_layout, *, recorded_start=None):
    from packages.solver.population import placement_version, agent_radius
    normalized, rasters, layout, problems = prepare_building(scene, load_layout)
    if recorded_start is not None:
        if building_identity(layout, rasters)[1] != recorded_start["input_hash"]:
            raise ValueError("当前版本生成的计算输入与历史轨迹不一致，请重新计算修改方案后再保留。")
        check_building_agents(recorded_start["agents"], normalized, rasters, layout)
    agents = building_initial_agents(normalized, rasters, layout)
    floors = []
    for index, raster in enumerate(rasters):
        offset = layout["building"]["floors"][index]["row"] * layout["grid"]["dy"]
        local = [{**agent, "position_m": [agent["position_m"][0], agent["position_m"][1] - offset]} for agent in agents if agent["agent_id"].startswith(f"F{index + 1}-")]
        area = float(((raster["rho0"] > 0) & raster["walkable"]).sum()) * raster["res"] ** 2
        floors.append({"floor_index": index, "agents": local, "usable_area_m2": area})
    return {"scene": normalized, "problems": problems, "initial_population": {
        "format": "crowdturb-initial-population-1", "placement_version": placement_version(rasters),
        "model_spacing_m": agent_radius(layout["grid"]["dx"], layout["grid"]["dy"]) * 2,
        "count": len(agents), "floors": floors}}


def building_identity(layout, floor_rasters, *, version=None, legacy_banks=False):
    """Identity shared by new solves, baseline reuse and offline verification."""
    from packages.solver.population import ZONED_PLACEMENT_VERSION, placement_version
    mask_hash = _hash(layout["walkable"])
    stair = layout["building"]["stair"]
    policy = version or placement_version(floor_rasters)
    inputs = {"floors": [r["input_hash"] for r in floor_rasters], "mask": mask_hash,
              "initial_placement": policy,
              "stair": {k: stair[k] for k in ("x_m", "lower_y_m", "upper_y_m", "row", "rows")}}
    if layout["bank_rects"] and not legacy_banks:
        inputs["bank_rects"] = sorted(layout["bank_rects"])
    if policy == ZONED_PLACEMENT_VERSION:
        # Aggregate density and the last zone label lose overlap and sub-cell boundaries.
        inputs["zones"] = [list(zip(r["zone_counts"], r["zone_polygons"])) if r.get("zone_polygons") else []
                           for r in floor_rasters]
    return mask_hash, _hash(inputs)


def build_building_preview(scene, load_layout, simulate, optimization=None, *, on_progress=None,
                           baseline_only=False, saved_baseline=None, candidate=None, replay_grid_only_banks=False,
                           comparison_format=None):
    from packages.solver.population import placement_version
    from crowdturb_analysis.building import optimization_settings, building_candidates, over_budget, compare_building
    from crowdturb_analysis.core import analyze
    from crowdturb_analysis.recommendation import BUILDING_COMPARISON

    scene, rasters, baseline, problems = prepare_building(scene, load_layout)
    if isinstance(candidate, list):
        options = {"candidate_revisions": [layout["meta"]["revision"] for layout in candidate],
                   "max_runs": len(candidate), "limits": {}}
    elif candidate is not None:
        options = {"candidate_revision": candidate["meta"]["revision"], "max_runs": 1, "limits": {}}
    else:
        options = None if baseline_only else optimization_settings(
            scene, optimization, archived_baseline=saved_baseline is not None)
    agents = (saved_baseline["trajectory"]["frames"][0]["agents"] if saved_baseline is not None
              else building_initial_agents(scene, rasters, baseline))
    params = scene["floors"][0]["params"]
    if not all(math.isfinite(params[key]) and params[key] > 0 for key in ("T", "walk_speed")):
        raise ValueError("评估时长和步行速度必须为正的有限数值。")
    from packages.solver.resources import check_analysis_workspace, check_output_budget
    from packages.solver.trajectory import DT, OBSERVE_EVERY
    if not math.isfinite(params["T"] / DT):
        raise ValueError("观察时长过大，无法表示计算步数。")
    expected_frames = 1 + math.ceil(math.ceil(round(params["T"] / DT, 10)) / OBSERVE_EVERY)
    check_analysis_workspace(baseline["grid"]["nx"] * baseline["grid"]["ny"], expected_frames)
    check_output_budget(0, expected_frames)
    threshold = params.get("jam_density", 1.5)
    basis = "楼层和楼梯的格子密度，阈值取自一楼场景参数"

    def identity(layout, floor_rasters):
        return building_identity(layout, floor_rasters, legacy_banks=replay_grid_only_banks)

    def artifacts(raw, floor_rasters, layout, result_id):
        check_building_agents(agents, raw, floor_rasters, layout)
        mask_hash, input_hash = identity(layout, floor_rasters)
        grid = layout["grid"]
        revision = raw["meta"]["revision"]
        cells = {item["exit_id"]: item["cells"] for item in layout["exits"]}
        trajectory = simulate(SimulationInput(
            result_id=result_id, scene_id="workbench-building", revision=revision, input_hash=input_hash,
            scene=raw["floors"][0], grid=grid, walkable=layout["walkable"], exit_ids=tuple(cells), exit_cells=cells,
            replay_grid_only_banks=replay_grid_only_banks,
            opening_rects=layout["opening_rects"], bank_rects=layout["bank_rects"],
            initial_agents=deepcopy(agents), seed=0, horizon_s=params["T"], step_s=params.get("dt", 0.08),
            placement_version=placement_version(rasters),
            connections=layout["connections"],
        ))
        from packages.solver.resources import check_analysis_workspace, check_output_budget
        check_analysis_workspace(grid["nx"] * grid["ny"], len(trajectory["frames"]))
        retained = [view["trajectory"] for view in views.values()] + [trajectory]
        check_output_budget(sum(len(frame["agents"]) for trace in retained for frame in trace["frames"]),
                            sum(len(trace["frames"]) for trace in retained))
        _, analysis = analyze(trajectory, threshold, basis, include_field=False)
        bundle = {"schema_version": "1.0.0", "scene_id": trajectory["scene_id"], "scene_revision": revision,
                  "grid": grid, "walkable": layout["walkable"], "initial_density": layout["density"],
                  "exits": layout["exits"], "building": layout["building"],
                  "provenance": {"input_hash": input_hash, "mask_hash": mask_hash}}
        return {"scene": bundle, "trajectory": trajectory, "analysis": analysis}

    views = {}
    plans = []
    attempts = 0

    def report(stage, active_candidate=None):
        if on_progress is None:
            return
        candidates = []
        for plan in plans:
            candidate_id = plan["candidate_id"]
            state = plan["status"]
            if candidate_id == active_candidate:
                state = "running"
            elif state == "pending":
                if candidate_id in views:
                    state = "evaluated"
                elif plan.get("reasons"):
                    state = "not_evaluated"
            candidates.append({"candidate_id": candidate_id, "status": state, "reasons": plan.get("reasons", [])})
        on_progress({
            "stage": stage, "active_candidate": active_candidate, "attempts": attempts,
            "max_runs": options["max_runs"] if options else None, "candidates": candidates,
        })

    if saved_baseline is None:
        report("baseline")
        views["baseline"] = artifacts(scene, rasters, baseline, "baseline")
    else:
        trajectory = saved_baseline["trajectory"]
        settings = trajectory.get("simulation_settings", {})
        if (settings.get("collision_version") in ("local-separation-2", "local-separation-3-banks")
                or settings.get("planner_version") in ("grid-visible-turn-3", "grid-visible-turn-4")):
            raise ValueError("原结果使用旧版路径算法，请重新运行原方案。")
        if (trajectory["input_hash"] != identity(baseline, rasters)[1]
                or trajectory["scene_revision"] != scene["meta"]["revision"]
                or trajectory["frames"][-1]["time_s"] != params["T"]):
            raise ValueError("原结果与保存的布局或观察时长不一致，请重新运行原方案。")
        views["baseline"] = saved_baseline
    if baseline_only:
        report("complete")
        return {"scene": scene, "views": views, "editable_scenes": {},
                "comparison": None, "problems": problems}
    report("planning")
    editable_scenes = {}
    if candidate is None:
        plans = building_candidates(scene, options)
    else:
        plans = [{"candidate_id": f"V{index:04d}", "scene": layout, "candidate_revision": layout["meta"]["revision"],
                  "layout_changes": changed_components(scene, layout), "changes": [], "costs": {},
                  "status": "pending", "reasons": []}
                 for index, layout in enumerate(candidate if isinstance(candidate, list) else [candidate], 1)]
    complete_layouts = candidate is not None or "combination" in options
    if complete_layouts:
        for plan in plans:
            if plan["status"] == "pending":
                plan["geometry_key"] = _hash(building_geometry(plan["scene"]))
    report("candidates")
    seen = {identity(baseline, rasters)[1]}
    for plan in plans:
        if plan["status"] != "pending":
            continue
        exceeded = over_budget(plan, options)
        if exceeded:
            plan.update(status="over_budget", reasons=["超出修改预算：" + ", ".join(exceeded)])
            report("candidates")
            continue
        started = False
        try:
            raw, candidate_rasters, candidate_layout, _ = prepare_building(plan["scene"], load_layout)
            if candidate is not None and candidate_layout["grid"] != baseline["grid"]:
                raise ValueError("所选版本改变了计算网格。请选择楼层尺寸、分辨率和楼层映射一致的版本。")
            check_building_agents(agents, raw, candidate_rasters, candidate_layout)
            digest = identity(candidate_layout, candidate_rasters)[1]
            if digest in seen:
                plan.update(status="duplicate", reasons=["与基准或已有候选使用相同计算输入。"])
                continue
            seen.add(digest)
            if attempts >= options["max_runs"]:
                plan["reasons"] = ["达到候选实际运行次数，尚未评价。"]
                continue
            attempts += 1
            started = True
            report("candidates", plan["candidate_id"])
            views[plan["candidate_id"]] = artifacts(raw, candidate_rasters, candidate_layout, plan["candidate_id"])
            editable_scenes[plan["candidate_id"]] = raw
            if complete_layouts:
                views[plan["candidate_id"]]["layout"] = raw
        except (RuntimeError, ValueError, ValidationError) as error:
            plan.update(status="failed" if started else "invalid", reasons=[str(error)])
        finally:
            report("candidates")
    report("comparing")
    comparison = compare_building(views, plans, options, threshold, basis,
                                  comparison_format=comparison_format if comparison_format is not None else BUILDING_COMPARISON)
    if complete_layouts:
        comparison["baseline_geometry_key"] = _hash(building_geometry(scene))
    plans = comparison["candidates"]
    report("complete")
    applied = {row["candidate_id"]: editable_scenes[row["candidate_id"]]
               for row in comparison["candidates"] if row.get("metrics") is not None}
    # Retain a computed but incomparable layout for inspection without making it applicable.
    for key in editable_scenes.keys() - applied.keys():
        views[key]["layout"] = editable_scenes[key]
    return {"scene": scene, "views": views, "editable_scenes": applied,
            "comparison": comparison, "problems": problems}
