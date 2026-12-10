"""Describe stationary positions at the end of a recorded trajectory."""

from __future__ import annotations

from collections import Counter
import math

from .core import require, validate_trajectory


def stationary_tail(trajectory, min_duration_s):
    """Count remaining people with identical positions in consecutive final frames.

    Duration is the difference between the first and last sampled times of that
    sequence. The diagnostic does not infer motion between frames.
    """
    require(type(min_duration_s) in (int, float) and math.isfinite(min_duration_s) and min_duration_s > 0,
            "Minimum stationary duration must be positive and finite")
    events = validate_trajectory(trajectory)
    frames = trajectory["frames"]
    final = frames[-1]
    positions = {agent["agent_id"]: agent["position_m"] for agent in final["agents"]}
    first_seen = dict.fromkeys(positions, final["time_s"])
    unchanged = set(positions)
    for frame in reversed(frames[:-1]):
        unchanged = {
            agent["agent_id"] for agent in frame["agents"]
            if agent["agent_id"] in unchanged and agent["position_m"] == positions[agent["agent_id"]]
        }
        if not unchanged:
            break
        for agent_id in unchanged:
            first_seen[agent_id] = frame["time_s"]

    grid = trajectory["grid"]
    origin_x, origin_y = grid["origin"]
    people = []
    by_cell = Counter()
    for agent_id, start in sorted(first_seen.items()):
        duration = final["time_s"] - start
        if duration < min_duration_s:
            continue
        x, y = positions[agent_id]
        cell = (math.floor((x - origin_x) / grid["dx"]), math.floor((y - origin_y) / grid["dy"]))
        people.append({"agent_id": agent_id, "position_m": [x, y], "stationary_since_s": start,
                       "observed_duration_s": duration, "cell": list(cell)})
        by_cell[cell] += 1
    cells = [
        {"ix": ix, "iy": iy, "people": count}
        for (ix, iy), count in sorted(by_cell.items(), key=lambda item: (-item[1], item[0][1], item[0][0]))
    ]
    return {
        "source": trajectory["source"],
        "result_id": trajectory["result_id"],
        "input_hash": trajectory["input_hash"],
        "grid": grid,
        "observed_until_s": final["time_s"],
        "min_duration_s": min_duration_s,
        "initial": len(frames[0]["agents"]),
        "exited": len(events),
        "remaining": len(positions),
        "stationary": len(people),
        "longest_observed_duration_s": max((final["time_s"] - start for start in first_seen.values()), default=0),
        "people": people,
        "cells": cells,
    }
