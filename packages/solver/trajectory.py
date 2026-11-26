"""STDDN trajectories on CrowdTurb's rasterized floor plans."""

from collections import deque
from hashlib import sha256
import json
from math import ceil, floor

import numpy as np

from .stddn import HISTORY_STEPS


DT = 0.08
OBSERVE_EVERY = 5
MAX_STEPS = 1600
MAX_PEOPLE = 120


class Navigation:
    def __init__(self, walkable, grid, exits, connections):
        self.walkable = walkable
        self.ny, self.nx = len(walkable), len(walkable[0])
        self.dx, self.dy = grid["dx"], grid["dy"]
        self.ox, self.oy = grid["origin"]
        self.connections = connections
        self.exits = {(x, y): exit_id for exit_id, cells in sorted(exits.items(), reverse=True) for x, y in cells}
        self.next_cell = dict.fromkeys(self.exits)
        pending = deque(self.exits)
        while pending:
            x, y = pending.popleft()
            adjacent = [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)]
            if (x, y) in connections:
                adjacent.append(connections[x, y])
            for cell in adjacent:
                if cell not in self.next_cell and self.free(cell):
                    self.next_cell[cell] = x, y
                    pending.append(cell)

    def free(self, cell):
        x, y = cell
        return 0 <= x < self.nx and 0 <= y < self.ny and self.walkable[y][x]

    def cell(self, xy):
        x, y = xy
        return floor((x - self.ox) / self.dx), floor((y - self.oy) / self.dy)

    def center(self, cell):
        x, y = cell
        return np.array([self.ox + (x + 0.5) * self.dx, self.oy + (y + 0.5) * self.dy], dtype=np.float32)

    def permits(self, start, end):
        divisions = max(1, ceil(max(abs(end[0] - start[0]) / self.dx, abs(end[1] - start[1]) / self.dy) * 2))
        a = self.cell(start)
        for part in range(1, divisions + 1):
            b = self.cell(start + (end - start) * (part / divisions))
            if not (self.free(a) and self.free(b) and self.free((a[0], b[1])) and self.free((b[0], a[1]))):
                return False
            a = b
        return True

    def goal(self, position):
        cell = self.cell(position)
        following = self.next_cell.get(cell)
        if following is None:
            return self.center(cell) if cell in self.exits else position
        if self.connections.get(cell) == following:
            return self.center(cell)
        # Extend an axis-aligned segment so the model aims beyond the next cell.
        dx, dy = following[0] - cell[0], following[1] - cell[1]
        target = following
        for _ in range(7):
            candidate = target[0] + dx, target[1] + dy
            if self.next_cell[target] != candidate:
                break
            target = candidate
        goal = self.center(target)
        if not self.permits(position, self.center(following)):
            return self.center(cell)
        return goal

    def transition(self, point):
        cell = self.cell(point)
        target = self.connections.get(cell)
        if target is not None and self.next_cell.get(cell) == target:
            if np.linalg.norm(point - self.center(cell)) <= min(self.dx, self.dy) * 0.35:
                return self.center(target)
        return None


def _digest(data):
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return sha256(payload.encode("utf-8")).hexdigest()


class TrajectorySolver:
    def __init__(self, model):
        self.model = model

    def __call__(self, request):
        ticks = max(1, ceil(round(request.horizon_s / DT, 10)))
        if ticks > MAX_STEPS or len(request.initial_agents) > MAX_PEOPLE:
            raise ValueError(f"STDDN 单次评估支持至多 {MAX_PEOPLE} 人和 {MAX_STEPS * DT:g} 秒。")
        grid = request.grid
        navigation = Navigation(request.walkable, grid, request.exit_cells, request.connections)
        initial = sorted(request.initial_agents, key=lambda agent: agent["agent_id"])
        ids = [agent["agent_id"] for agent in initial]
        state = np.zeros((len(ids), 6), dtype=np.float32)
        state[:, :4] = np.asarray([agent["position_m"] + agent["velocity_mps"] for agent in initial]).reshape(-1, 4)
        if request.connections and any(navigation.cell(point) not in navigation.next_cell for point in state[:, :2]):
            raise ValueError("楼层人群起点与楼梯或一楼出口不连通。")
        history = np.repeat(state[:, None], HISTORY_STEPS, axis=1)
        speed = float(request.scene["params"]["walk_speed"])
        speeds = np.full(len(ids), speed, dtype=np.float32)
        active = np.ones(len(ids), dtype=bool)
        radius = min(0.16, grid["dx"] * 0.3, grid["dy"] * 0.3)
        frames, events = [{"time_s": 0.0, "agents": initial}], []

        for step in range(1, ticks + 1):
            previous_time = (step - 1) * DT
            time = min(step * DT, request.horizon_s)
            elapsed = time - previous_time
            selected = np.flatnonzero(active)
            if len(selected):
                rows = state[selected]
                points = rows[:, :2].copy()
                goals = np.array([navigation.goal(point) for point in points], dtype=np.float32)
                acceleration = self.model.predict(rows, history[selected], goals, speeds[selected]).clip(-3, 3)
                velocity = rows[:, 2:4] + elapsed * acceleration
                velocity *= np.minimum(1, speed * 1.5 / np.maximum(np.linalg.norm(velocity, axis=1, keepdims=True), 1e-7))
                proposed = points + elapsed * velocity
                accepted = points.copy()
                jumped = np.zeros(len(selected), dtype=bool)
                for local_index, global_index in enumerate(selected):
                    start, end, goal = points[local_index], proposed[local_index], goals[local_index]
                    goal_delta = goal - start
                    goal_distance = np.linalg.norm(goal_delta)
                    if goal_distance < np.linalg.norm(end - start):
                        end = goal
                    elif not navigation.permits(start, end) or float(np.dot(end - start, goal_delta)) <= 0:
                        end = start + goal_delta * min(1, elapsed * speed / max(goal_distance, 1e-6))
                    if navigation.permits(start, end):
                        distances = np.linalg.norm(accepted - end, axis=1)
                        distances[local_index] = np.inf
                        initial_distances = np.linalg.norm(accepted - start, axis=1)
                        if np.all(distances >= np.minimum(radius * 2, initial_distances)):
                            accepted[local_index] = end
                    point = accepted[local_index]
                    destination = navigation.transition(point)
                    if destination is not None and np.all(np.linalg.norm(accepted - destination, axis=1) >= radius * 2):
                        accepted[local_index] = destination
                        jumped[local_index] = True
                        continue
                    cell = navigation.cell(point)
                    if cell in navigation.exits and np.linalg.norm(point - navigation.center(cell)) <= min(grid["dx"], grid["dy"]) * 0.35:
                        events.append({"agent_id": ids[global_index], "exit_id": navigation.exits[cell], "time_s": time})
                        active[global_index] = False
                actual_velocity = (accepted - points) / elapsed
                actual_velocity[jumped] = 0
                rows[:, 4:6] = ((actual_velocity - rows[:, 2:4]) / elapsed).clip(-3, 3)
                rows[jumped, 4:6] = 0
                rows[:, 2:4] = actual_velocity
                rows[:, :2] = accepted
                state[selected] = rows
                history[selected, :-1] = history[selected, 1:]
                history[selected, -1] = rows
                history[selected[jumped]] = rows[jumped, None]
            if step % OBSERVE_EVERY == 0 or step == ticks:
                frames.append({"time_s": time, "agents": [
                    {"agent_id": ids[index], "position_m": state[index, :2].tolist(),
                     "velocity_mps": state[index, 2:4].tolist()} for index in np.flatnonzero(active)
                ]})

        initial_hash_rows = [{"agent_id": item["agent_id"],
                              "position_m": [float(v) if v else 0.0 for v in item["position_m"]],
                              "velocity_mps": [float(v) if v else 0.0 for v in item["velocity_mps"]]} for item in initial]
        return {
            "schema_version": "0.2.0", "result_id": request.result_id,
            "scene_id": request.scene_id, "scene_revision": request.revision, "input_hash": request.input_hash,
            "source": "stddn", "population_mode": "fixed_closed", "model_sha256": self.model.model_sha256,
            "initial_state_hash": _digest(initial_hash_rows),
            "behavior_hash": _digest({"initial": initial_hash_rows, "desired_speed": speed, "radius": radius}),
            "reproducibility_record": "packages/solver/README.md#stddn-workbench",
            "simulation_settings": {"dt_s": DT, "seed": request.seed, "integrator": "stddn-euler-1",
                                    "planner_version": "grid-four-neighbor-1", "collision_version": "local-separation-1"},
            "grid": grid, "walkable": request.walkable, "exit_ids": list(request.exit_ids),
            "frames": frames, "exit_events": events,
        }
