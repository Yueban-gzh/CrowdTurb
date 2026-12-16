"""STDDN trajectories on CrowdTurb's rasterized floor plans."""

from collections import deque
from hashlib import sha256
import json
from math import ceil, floor
from time import monotonic

import numpy as np

from .stddn import HISTORY_STEPS
from .population import agent_radius, validate_initial_agents, PLACEMENT_VERSION
from .resources import check_population_workspace, check_output_budget, runtime_budget_s, ResourceBudgetExceeded


DT = 0.08
OBSERVE_EVERY = 5
# This constant belongs to the separate continuous realtime admission path.
MAX_PEOPLE = 120
DETOUR_ANGLES = np.deg2rad([0, 35, -35, 65, -65, 85, -85])
DETOUR_ROTATIONS = tuple(zip(np.cos(DETOUR_ANGLES), np.sin(DETOUR_ANGLES)))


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
        # Scalar bounds/cell checks keep the original sampled-cell and side-cell
        # rule, but avoid the per-segment NumPy overhead that bottlenecked live.
        ox, oy, dx, dy = self.ox, self.oy, self.dx, self.dy
        nx, ny, walkable = self.nx, self.ny, self.walkable
        sx, sy = float(start[0]), float(start[1])
        ex, ey = float(end[0]), float(end[1])
        divisions = max(1, ceil(max(abs(ex - sx) / dx, abs(ey - sy) / dy) * 2))
        ax = floor((sx - ox) / dx)
        ay = floor((sy - oy) / dy)
        if not (0 <= ax < nx and 0 <= ay < ny and walkable[ay][ax]):
            return False
        step_x = (ex - sx) / divisions
        step_y = (ey - sy) / divisions
        for part in range(1, divisions + 1):
            bx = floor((sx + step_x * part - ox) / dx)
            by = floor((sy + step_y * part - oy) / dy)
            if not (0 <= bx < nx and 0 <= by < ny and walkable[by][bx]
                    and walkable[by][ax] and walkable[ay][bx]):
                return False
            ax, ay = bx, by
        return True

    def goal(self, position, lane_offset=0.0):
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
        if abs(lane_offset) < 1e-6:
            return goal
        # A single BFS flow field otherwise converges every pedestrian onto the
        # same cell-centre line. Offset the aim point sideways by a stable,
        # agent-specific amount so the same corridor carries a band of walkers
        # instead of a one-person queue. Narrow passages fall back towards zero
        # when the offset target loses line of sight.
        direction = self.center(following) - self.center(cell)
        norm = float(np.linalg.norm(direction))
        if norm < 1e-9:
            return goal
        normal = np.array([direction[1], -direction[0]], dtype=np.float32) / norm
        for factor in (1.0, 0.65, 0.35):
            candidate = goal + normal * np.float32(lane_offset * factor)
            if self.permits(position, candidate):
                return candidate
        return goal

    def transition(self, point):
        cell = self.cell(point)
        target = self.connections.get(cell)
        if target is not None and self.next_cell.get(cell) == target:
            if np.linalg.norm(point - self.center(cell)) <= min(self.dx, self.dy) * 0.9:
                return self.center(target)
        return None


def _digest(data):
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return sha256(payload.encode("utf-8")).hexdigest()


def _stable_unit(identifier):
    """Deterministic [0, 1] value for an agent id, stable across runs."""
    digest = sha256(str(identifier).encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") / 0xFFFFFFFF


class CrowdMotion:
    """Advance a working population over one or more destination routing maps."""

    def __init__(self, model, routes, radius):
        self.model = model
        self.routes = routes
        self.radius = radius
        self.ids = []
        self.route_ids = []
        self.state = np.empty((0, 6), dtype=np.float32)
        self.history = np.empty((0, HISTORY_STEPS, 6), dtype=np.float32)
        self.speeds = np.empty(0, dtype=np.float32)
        self.lane_offsets = np.empty(0, dtype=np.float32)

    def admit(self, identifier, position, velocity, route_id, speed):
        row = np.array([*position, *velocity, 0, 0], dtype=np.float32)
        # Stable per-agent lateral preference, derived from the id so replay,
        # comparison runs and live sessions use the same walking line.
        lane_offset = np.float32((_stable_unit(identifier) - 0.5) * 0.9 + 0.12)
        self.ids.append(identifier)
        self.route_ids.append(route_id)
        self.state = np.concatenate((self.state, row[None]))
        self.history = np.concatenate((self.history, np.repeat(row[None, None], HISTORY_STEPS, axis=1)))
        self.speeds = np.append(self.speeds, np.float32(speed))
        self.lane_offsets = np.append(self.lane_offsets, lane_offset)

    def frame(self, time):
        return {"time_s": time, "agents": [
            {"agent_id": identifier, "position_m": row[:2].tolist(), "velocity_mps": row[2:4].tolist()}
            for identifier, row in zip(self.ids, self.state)
        ]}

    def _accepted_step(self, route, start, proposed, goal, step_limit, neighbors):
        minimum_spacing = np.minimum(self.radius * 2, np.linalg.norm(neighbors - start, axis=1))

        def clear(end):
            return (route.permits(start, end)
                    and np.all(np.linalg.norm(neighbors - end, axis=1) >= minimum_spacing))

        if clear(proposed) and np.any(proposed != start):
            return proposed

        delta = goal - start
        distance = np.linalg.norm(delta)
        if distance > 1e-6:
            forward = delta * (min(distance, step_limit) / distance)
            sideways = np.array([-forward[1], forward[0]])
            for scale in (1.0, 0.5):
                for along, across in DETOUR_ROTATIONS:
                    end = start + scale * (along * forward + across * sideways)
                    if clear(end):
                        return end
        return start

    def advance(self, elapsed, time):
        if not self.ids:
            return [], []
        rows = self.state.copy()
        points = rows[:, :2].copy()
        navigation = [self.routes[key] for key in self.route_ids]
        goals = np.array([route.goal(point, lane) for route, point, lane in
                          zip(navigation, points, self.lane_offsets)], dtype=np.float32)
        acceleration = self.model.predict(rows, self.history, goals, self.speeds).clip(-3, 3)
        velocity = rows[:, 2:4] + elapsed * acceleration
        # A light social-force term keeps neighbouring walkers from collapsing
        # onto one another when the learned acceleration is too weak.
        if len(points) > 1:
            delta = points[:, None, :] - points[None, :, :]
            distance = np.linalg.norm(delta, axis=-1)
            close = (distance > 1e-6) & (distance < 0.8)
            if close.any():
                weight = np.where(close, (0.8 - distance) / 0.8, 0.0)
                repulsion = np.sum(delta / np.maximum(distance, 1e-6)[..., None] * weight[..., None], axis=1)
                magnitude = np.linalg.norm(repulsion, axis=1, keepdims=True)
                repulsion *= np.minimum(1.0, 1.2 / np.maximum(magnitude, 1e-6))
                velocity += repulsion * 0.55
        velocity *= np.minimum(1, self.speeds[:, None] * 1.5 / np.maximum(np.linalg.norm(velocity, axis=1, keepdims=True), 1e-7))
        proposed = points + elapsed * velocity
        accepted = points.copy()
        jumped = np.zeros(len(self.ids), dtype=bool)
        live = np.ones(len(self.ids), dtype=bool)
        events, transfers = [], []
        for local_index, route in enumerate(navigation):
            start, end, goal = points[local_index], proposed[local_index], goals[local_index]
            goal_delta = goal - start
            goal_distance = np.linalg.norm(goal_delta)
            if goal_distance < np.linalg.norm(end - start):
                end = goal
            elif not route.permits(start, end) or float(np.dot(end - start, goal_delta)) <= 0:
                end = start + goal_delta * min(1, elapsed * self.speeds[local_index] / max(goal_distance, 1e-6))
            nearby = live.copy()
            nearby[local_index] = False
            neighbors = accepted[nearby]
            accepted[local_index] = self._accepted_step(
                route, start, end, goal, elapsed * self.speeds[local_index], neighbors,
            )
            point = accepted[local_index]
            destination = route.transition(point)
            if destination is not None and np.all(np.linalg.norm(neighbors - destination, axis=1) >= self.radius * 2):
                transfers.append((point.tolist(), destination.tolist()))
                accepted[local_index] = destination
                jumped[local_index] = True
                continue
            cell = route.cell(point)
            if cell in route.exits:
                events.append({"agent_id": self.ids[local_index], "exit_id": route.exits[cell], "time_s": time})
                live[local_index] = False
        actual_velocity = (accepted - points) / elapsed
        actual_velocity[jumped] = 0
        rows[:, 4:6] = ((actual_velocity - rows[:, 2:4]) / elapsed).clip(-3, 3)
        rows[jumped, 4:6] = 0
        rows[:, 2:4] = actual_velocity
        rows[:, :2] = accepted
        history = self.history
        history[:, :-1] = history[:, 1:]
        history[:, -1] = rows
        history[jumped] = rows[jumped, None]
        self.state, self.history, self.speeds = rows[live], history[live], self.speeds[live]
        self.lane_offsets = self.lane_offsets[live]
        self.ids = [identifier for identifier, keep in zip(self.ids, live) if keep]
        self.route_ids = [route_id for route_id, keep in zip(self.route_ids, live) if keep]
        return events, transfers


class TrajectorySolver:
    def __init__(self, model):
        self.model = model

    def __call__(self, request):
        if not np.isfinite(request.horizon_s) or request.horizon_s <= 0 or not np.isfinite(request.horizon_s / DT):
            raise ValueError("观察时长须为正的有限秒数。")
        ticks = max(1, ceil(round(request.horizon_s / DT, 10)))
        check_population_workspace(len(request.initial_agents))
        deadline = monotonic() + runtime_budget_s()
        grid = request.grid
        navigation = Navigation(request.walkable, grid, request.exit_cells, request.connections)
        initial = sorted(request.initial_agents, key=lambda agent: agent["agent_id"])
        speed = float(request.scene["params"]["walk_speed"])
        radius = agent_radius(grid["dx"], grid["dy"])
        validate_initial_agents(initial, request.walkable, grid, reachable=navigation.next_cell)
        crowd = CrowdMotion(self.model, {0: navigation}, radius)
        for agent in initial:
            position = agent["position_m"]
            if request.connections and navigation.cell(position) not in navigation.next_cell:
                raise ValueError("楼层人群起点与楼梯或一楼出口不连通。")
            personal_speed = speed * (0.9 + 0.2 * _stable_unit(agent["agent_id"]))
            crowd.admit(agent["agent_id"], position, agent["velocity_mps"], 0, personal_speed)
        frames, events = [{"time_s": 0.0, "agents": initial}], []
        agent_records = len(initial)
        for step in range(1, ticks + 1):
            if monotonic() >= deadline:
                raise ResourceBudgetExceeded("计算达到实际耗时预算，尚未完成规定观察时段；输入保留。这不是人员未能离场的判定。")
            time = min(step * DT, request.horizon_s)
            exits, _ = crowd.advance(time - (step - 1) * DT, time)
            events.extend(exits)
            if step % OBSERVE_EVERY == 0 or step == ticks:
                agent_records += len(crowd.ids)
                check_output_budget(agent_records, len(frames) + 1)
                frames.append(crowd.frame(time))

        initial_hash_rows = [{"agent_id": item["agent_id"],
                              "position_m": [float(v) if v else 0.0 for v in item["position_m"]],
                              "velocity_mps": [float(v) if v else 0.0 for v in item["velocity_mps"]]} for item in initial]
        return {
            "schema_version": "0.2.0", "result_id": request.result_id,
            "scene_id": request.scene_id, "scene_revision": request.revision, "input_hash": request.input_hash,
            "source": "stddn", "population_mode": "fixed_closed", "model_sha256": self.model.model_sha256,
            "initial_state_hash": _digest(initial_hash_rows),
            "behavior_hash": _digest({"initial": initial_hash_rows, "desired_speed": speed, "radius": radius,
                                      "initial_placement_policy": PLACEMENT_VERSION,
                                      "lane_offset_policy": "id-hash-right-0.12-0.9",
                                      "speed_policy": "id-hash-0.9-1.1"}),
            "reproducibility_record": "packages/solver/README.md#stddn-workbench",
            "simulation_settings": {"dt_s": DT, "seed": request.seed, "integrator": "stddn-euler-1",
                                    "planner_version": "grid-four-neighbor-2-lane", "collision_version": "local-separation-2"},
            "grid": grid, "walkable": request.walkable, "exit_ids": list(request.exit_ids),
            "frames": frames, "exit_events": events,
        }
