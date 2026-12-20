"""Derive observed slowdowns and estimated queues from saved fixed-population traces."""

from collections import defaultdict
from heapq import heappop, heappush
import math


SLOW_SPEED_MPS = 0.30
MIN_EPISODE_S = 2.0
NEIGHBOR_M = 1.0
GATE_APPROACH_M = 2.0
EPS = 1e-9


def nearby_cells(seeds, walkable, dx, dy):
    """Four-way walkable approach distance from a gate or landing."""
    distances = {cell: 0.0 for cell in seeds}
    pending = [(0.0, x, y) for x, y in seeds]
    pending.sort()
    while pending:
        cost, x, y = heappop(pending)
        if cost > distances[x, y]:
            continue
        for nx, ny, step in ((x - 1, y, dx), (x + 1, y, dx), (x, y - 1, dy), (x, y + 1, dy)):
            cell = nx, ny
            distance = cost + step
            if cell in walkable and distance <= GATE_APPROACH_M + EPS and distance < distances.get(cell, math.inf):
                distances[cell] = distance
                heappush(pending, (distance, nx, ny))
    return distances


def diagnostic_regions(scene, layout):
    grid, building = scene["grid"], scene["building"]
    dx, dy = grid["dx"], grid["dy"]
    ox, oy = grid["origin"]
    walkable = {(x, y) for y, row in enumerate(scene["walkable"]) for x, open_cell in enumerate(row) if open_cell}
    regions, gate_distances = {}, {}

    def add(name, kind, cells):
        if cells:
            regions[name] = (kind, cells)

    stair = building["stair"]
    for index, floor in enumerate(building["floors"]):
        name = "一层" if index == 0 else "二层"
        cells = {(x, y) for x, y in walkable if floor["row"] <= y < floor["row"] + floor["rows"]}
        add(name, "floor", cells)
        landing_y = floor["row"] + math.floor(stair["upper_y_m" if index else "lower_y_m"] / dy)
        landing = {cell for cell in cells if cell[1] == landing_y and stair["left_m"] <= ox + (cell[0] + 0.5) * dx < stair["right_m"]}
        gate = name + "楼梯口"
        gate_distances[gate] = nearby_cells(landing, cells, dx, dy)
        add(gate, "gate", gate_distances[gate].keys())
        for passage in layout["floors"][index]["geometry"].get("passages", []):
            px, py = passage["center"]
            width, height = ((passage["length"], passage["width"]) if passage["direction"] == "x"
                             else (passage["width"], passage["length"]))
            inside = {cell for cell in cells if abs(ox + (cell[0] + 0.5) * dx - px) <= width / 2
                      and abs(oy + (cell[1] - floor["row"] + 0.5) * dy - py) <= height / 2}
            add(f"{name}通道 {passage['id']}", "passage", inside)
    add("连接楼梯", "stair", {(x, y) for x, y in walkable if stair["row"] <= y < stair["row"] + stair["rows"]})
    for exit_ in scene["exits"]:
        gate = f"出口 {exit_['exit_id']}"
        gate_distances[gate] = nearby_cells({tuple(cell) for cell in exit_["cells"]} & walkable, walkable, dx, dy)
        add(gate, "gate", gate_distances[gate].keys())
    return regions, gate_distances


def peer_until(agent, frame_cells, buckets, grid, ends, end, same_gate=False):
    identifier, x, y, ix, iy, gate = agent
    dx, dy = grid["dx"], grid["dy"]
    ox, oy = grid["origin"]
    last = -math.inf
    for bx in range(math.floor((x - NEIGHBOR_M - ox) / dx), math.floor((x + NEIGHBOR_M - ox) / dx) + 1):
        for by in range(math.floor((y - NEIGHBOR_M - oy) / dy), math.floor((y + NEIGHBOR_M - oy) / dy) + 1):
            if (bx, by) not in frame_cells:
                continue
            for other, px, py, _, _, peer_gate in buckets.get((bx, by), ()):
                if (other == identifier or ends[other] <= last or (same_gate and peer_gate != gate)
                        or math.hypot(px - x, py - y) > NEIGHBOR_M):
                    continue
                # Check the intervening grid cells. Padding and blocked cells separate physical spaces.
                steps = max(abs(ix - bx), abs(iy - by)) * 2 + 1
                if all(frame_cells.get((math.floor((x + (px - x) * i / steps - ox) / dx),
                                        math.floor((y + (py - y) * i / steps - oy) / dy)))
                       for i in range(1, steps)):
                    last = min(end, ends[other])
                    if last >= end:
                        return end
    return last


def crowd_diagnostics(trace, scene, layout):
    regions, gates = diagnostic_regions(scene, layout)
    grid = scene["grid"]
    dx, dy = grid["dx"], grid["dy"]
    ox, oy = grid["origin"]
    frames = trace["frames"]
    horizon = frames[-1]["time_s"]
    elapsed = horizon - frames[0]["time_s"]
    exits = {event["agent_id"]: event["time_s"] for event in trace["exit_events"]}
    membership = defaultdict(list)
    walkable = {}
    for name, (_, cells) in regions.items():
        for cell in cells:
            membership[cell].append(name)
            walkable[cell] = True
    approach = {}
    for name, cells in gates.items():
        for cell, distance in cells.items():
            approach[cell] = min(approach.get(cell, (math.inf, "")), (distance, name))
    totals = {name: {"person_s": 0.0, "peak_people": 0, "visitors": set(), "waiting_s": 0.0,
                     "waiting_people": set(), "waiting_events": defaultdict(int)}
              for name in regions}
    people = {agent["agent_id"]: {"agent_id": agent["agent_id"], "slow_s": 0.0, "waiting_s": 0.0,
                                 "longest_slow": None, "longest_wait": None, "wait_at_end": False}
              for agent in frames[0]["agents"]}
    active = {}

    def finish(key, episode):
        mode, identifier = key
        start, end, ix, iy, area = episode
        duration = end - start
        if duration + EPS < MIN_EPISODE_S:
            return
        person = people[identifier]
        person[mode + "_s"] += duration
        longest = "longest_wait" if mode == "waiting" else "longest_slow"
        if person[longest] is None or duration > person[longest]["duration_s"]:
            person[longest] = {"start_s": start, "end_s": end, "duration_s": duration, "cell": [ix, iy], "area": area}
        if mode == "waiting":
            summary = totals[area]
            summary["waiting_s"] += duration
            summary["waiting_people"].add(identifier)
            summary["waiting_events"][start] += 1
            summary["waiting_events"][end] -= 1
            person["wait_at_end"] |= end >= horizon - EPS and identifier not in exits

    for index, frame in enumerate(frames):
        start = frame["time_s"]
        stop = frames[index + 1]["time_s"] if index + 1 < len(frames) else start
        buckets, slow, slow_gates = defaultdict(list), [], defaultdict(list)
        counts, ends = defaultdict(int), {}
        for agent in frame["agents"]:
            identifier = agent["agent_id"]
            x, y = agent["position_m"]
            ix, iy = math.floor((x - ox) / dx), math.floor((y - oy) / dy)
            gate = approach.get((ix, iy), (0, None))[1]
            row = identifier, x, y, ix, iy, gate
            end = min(stop, exits.get(identifier, stop))
            for area in membership.get((ix, iy), ()):
                counts[area] += 1
                totals[area]["visitors"].add(identifier)
                totals[area]["person_s"] += max(0, end - start)
            if end <= start:
                continue
            ends[identifier] = end
            buckets[ix, iy].append(row)
            if math.hypot(*agent["velocity_mps"]) <= SLOW_SPEED_MPS:
                slow.append((row, end))
                if gate:
                    slow_gates[ix, iy].append(row)
        for area, count in counts.items():
            totals[area]["peak_people"] = max(totals[area]["peak_people"], count)
        observed = {}
        for row, end in slow:
            identifier, _, _, ix, iy, gate = row
            slow_end = peer_until(row, walkable, buckets, grid, ends, end)
            if slow_end > start:
                areas = membership.get((ix, iy), ())
                observed["slow", identifier] = (slow_end, ix, iy, gate or (areas[-1] if areas else ""))
            if gate:
                wait_end = peer_until(row, walkable, slow_gates, grid, ends, end, same_gate=True)
                if wait_end > start:
                    observed["waiting", identifier] = (wait_end, ix, iy, gate)
        following = {}
        for key, (end, ix, iy, area) in observed.items():
            previous = active.pop(key, None)
            if previous and abs(start - previous[1]) <= EPS and (key[0] == "slow" or previous[4] == area):
                following[key] = (previous[0], end, *previous[2:])
            else:
                if previous:
                    finish(key, previous)
                following[key] = (start, end, ix, iy, area)
        for key, episode in active.items():
            finish(key, episode)
        active = following

    summaries = []
    for area, (kind, cells) in regions.items():
        stats = totals[area]
        area_m2 = len(cells) * dx * dy
        queued, peak_queue = 0, 0
        for time in sorted(stats["waiting_events"]):
            queued += stats["waiting_events"][time]
            peak_queue = max(peak_queue, queued)
        summaries.append({"area": area, "kind": kind, "area_m2": area_m2, "visitors": len(stats["visitors"]),
                          "peak_people": stats["peak_people"],
                          "mean_density": stats["person_s"] / (elapsed * area_m2) if elapsed > 0 else None,
                          "waiting_people": len(stats["waiting_people"]), "waiting_s": stats["waiting_s"],
                          "peak_queue": peak_queue})
    return {"input_hash": trace["input_hash"], "horizon_s": horizon, "population": len(people),
            "slow_speed_mps": SLOW_SPEED_MPS, "min_episode_s": MIN_EPISODE_S, "neighbor_m": NEIGHBOR_M,
            "gate_approach_m": GATE_APPROACH_M, "regions": summaries,
            "people": sorted(people.values(), key=lambda row: (-row["waiting_s"], -row["slow_s"], row["agent_id"]))}
