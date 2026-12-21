"""STDDN trajectories on CrowdTurb's rasterized floor plans."""

from collections import deque
from hashlib import sha256
import json
from math import ceil, floor
from time import monotonic

import numpy as np

from .stddn import HISTORY_STEPS
from .population import agent_radius, validate_initial_agents, PLACEMENT_VERSION, ZONED_PLACEMENT_VERSION
from .resources import check_population_workspace, check_output_budget, runtime_budget_s, ResourceBudgetExceeded


DT = 0.08
OBSERVE_EVERY = 5
PLANNER_VERSION = "grid-visible-turn-5"
# This constant belongs to the separate continuous realtime admission path.
MAX_PEOPLE = 120
DETOUR_ANGLES = np.deg2rad([0, 35, -35, 65, -65, 85, -85])
DETOUR_ROTATIONS = tuple(zip(np.cos(DETOUR_ANGLES), np.sin(DETOUR_ANGLES)))


def _crosses_opening(start, end, rects):
    """Clip the complete step against open rectangles. An edge tangent is legal."""
    x, y = map(float, start)
    dx, dy = float(end[0]) - x, float(end[1]) - y
    for left, bottom, right, top in rects:
        if ((x <= left and x + dx <= left) or (x >= right and x + dx >= right)
                or (y <= bottom and y + dy <= bottom) or (y >= top and y + dy >= top)):
            continue
        enter, leave = 0.0, 1.0
        for p, delta, lo, hi in ((x, dx, left, right), (y, dy, bottom, top)):
            if delta == 0:
                if not lo < p < hi:
                    break
                continue
            a, b = (lo - p) / delta, (hi - p) / delta
            enter = max(enter, min(a, b))
            leave = min(leave, max(a, b))
            if enter >= leave:
                break
        else:
            return True
    return False


class Navigation:
    def __init__(self, walkable, grid, exits, connections, opening_rects=(), *, recover_blocked_center=True):
        self.walkable = walkable
        self.ny, self.nx = len(walkable), len(walkable[0])
        self.dx, self.dy = grid["dx"], grid["dy"]
        self.ox, self.oy = grid["origin"]
        self.connections = connections
        self.opening_rects = opening_rects
        self.recover_blocked_center = recover_blocked_center
        # Raster centres are double precision. Round boundary coordinates
        # toward the free side when storing them in the model's float32 state.
        self._xs = self._axis_centres(self.nx, self.ox, self.dx, 0)
        self._ys = self._axis_centres(self.ny, self.oy, self.dy, 1)
        self.exits = {(x, y): exit_id for exit_id, cells in sorted(exits.items(), reverse=True) for x, y in cells}
        for cell, identifier in self.exits.items():
            if not self.free(cell) or not self.clear_of_openings(self.center(cell)):
                raise ValueError(f"出口或目的地 {identifier} 的目标格 {cell} 不可通行。")
        self.next_cell = dict.fromkeys(self.exits)
        pending = deque(self.exits)
        while pending:
            x, y = pending.popleft()
            adjacent = [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)]
            if (x, y) in connections:
                adjacent.append(connections[x, y])
            for cell in adjacent:
                if cell in self.next_cell or not self.free(cell):
                    continue
                if opening_rects:
                    # Connections jump between separate floor coordinate bands.
                    # Test the landing, never the artificial gap between bands.
                    point = self.center(cell)
                    if connections.get((x, y)) == cell:
                        if not self.clear_of_openings(point):
                            continue
                    elif _crosses_opening(self.center((x, y)), point, opening_rects):
                        continue
                self.next_cell[cell] = x, y
                pending.append(cell)

    def clear_of_openings(self, point):
        return not self.opening_rects or not _crosses_opening(point, point, self.opening_rects)

    def free(self, cell):
        x, y = cell
        return 0 <= x < self.nx and 0 <= y < self.ny and self.walkable[y][x]

    def cell(self, xy):
        x, y = xy
        return floor((x - self.ox) / self.dx), floor((y - self.oy) / self.dy)

    def _axis_centres(self, count, origin, step, axis):
        centres = []
        for i in range(count):
            exact = origin + (i + 0.5) * step
            value = np.float32(exact)
            for rect in self.opening_rects:
                if exact <= rect[axis] < float(value) or float(value) < rect[axis + 2] <= exact:
                    value = np.nextafter(value, np.float32(-np.inf if exact < float(value) else np.inf))
                    break
            centres.append(value)
        return centres

    def center(self, cell):
        x, y = cell
        return np.array([self._xs[x], self._ys[y]], dtype=np.float32)

    def permits(self, start, end):
        if self.opening_rects and _crosses_opening(start, end, self.opening_rects):
            return False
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

    def _return_to_route(self, position, cell):
        center = self.center(cell)
        if not self.recover_blocked_center or not self.opening_rects or self.permits(position, center):
            return center
        # A continuous barrier can split a walkable raster cell: the person
        # and its centre may legally sit on opposite sides of a thin bank.
        x, y = cell
        visible = []
        for neighbor in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if neighbor in self.next_cell:
                point = self.center(neighbor)
                if self.permits(position, point):
                    visible.append(point)
        return min(visible, key=lambda point: float(np.linalg.norm(point - position)), default=center)

    def goal(self, position, lane_offset=0.0):
        cell = self.cell(position)
        following = self.next_cell.get(cell)
        if following is None:
            return self.center(cell) if cell in self.exits else position
        if self.connections.get(cell) == following:
            return self._return_to_route(position, cell)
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
            return self._return_to_route(position, cell)
        if self.opening_rects:
            # Avoid aiming through a bank from an off-centre position. Near a
            # turn, use the first visible downstream cell instead of steering
            # the front of a queue sideways into the adjacent lane.
            if target == following:
                beyond = self.next_cell[following]
                if beyond and self.connections.get(following) != beyond:
                    corner = self.center(beyond)
                    if self.permits(position, corner):
                        return corner
                return goal
            if _crosses_opening(position, goal, self.opening_rects):
                return self.center(following)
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


# Try the midpoints of wide gaps first, then fill the remaining 5-degree
# headings through 90 degrees. Keep the usual steering order unchanged.
_RECOVERY_ANGLES = np.deg2rad([50, 15, 75, 25, 45, 55, 5, 60, 20, 30, 40, 70, 80, 10, 90])
_RECOVERY = tuple(zip(np.cos(_RECOVERY_ANGLES), np.sin(_RECOVERY_ANGLES)))
COLLISION_VERSION = "local-separation-4-stall"


class CrowdMotion:
    """Advance a working population over one or more destination routing maps."""

    def __init__(self, model, routes, radius, *, recovery_seed=None):
        self.recovery_seed = recovery_seed
        self.blocked_since = {}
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
        if not self.routes[route_id].clear_of_openings(row[:2]):
            raise ValueError(f"行人 {identifier} 的位置落入楼板开洞或通道隔挡。")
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

    def _accepted_step(self, route, start, proposed, goal, step_limit, neighbors, *, rotations=DETOUR_ROTATIONS):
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
            for scale in ((1.0, 0.5, 0.25, 0.125) if route.opening_rects else (1.0, 0.5)):
                for along, across in rotations:
                    end = start + scale * (along * forward + across * sideways)
                    if clear(end):
                        return end
        return start

    def _recover(self, identifier, time, route, start, goal, limit, neighbors):
        # Key by agent, not array position: other agents may leave at any tick.
        since = self.blocked_since.setdefault(identifier, time)
        if time - since < 1.5:
            return start
        key = f"{self.recovery_seed}:{identifier}"
        if time - since < 1.5 + 1.5 * _stable_unit(key):
            return start
        # Prefer a different side per agent and attempt. Never bypass geometry
        # or separation, even if there is no way out of the current queue.
        self.blocked_since[identifier] = time
        side = 1 if _stable_unit(f"{key}:{time}") < .5 else -1
        rotations = [(x, sign * y) for x, y in _RECOVERY for sign in (side, -side)]
        return self._accepted_step(route, start, start, goal, limit, neighbors, rotations=rotations)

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
            identifier = self.ids[local_index]
            if (self.recovery_seed is not None and goal_distance > 1e-6
                    and np.array_equal(accepted[local_index], start)):
                accepted[local_index] = self._recover(
                    identifier, time, route, start, goal, elapsed * self.speeds[local_index], neighbors)
            point = accepted[local_index]
            destination = route.transition(point)
            if destination is not None and np.all(np.linalg.norm(neighbors - destination, axis=1) >= self.radius * 2):
                transfers.append((point.tolist(), destination.tolist()))
                accepted[local_index] = destination
                self.blocked_since.pop(identifier, None)
                jumped[local_index] = True
                continue
            cell = route.cell(point)
            if cell in route.exits:
                events.append({"agent_id": self.ids[local_index], "exit_id": route.exits[cell], "time_s": time})
                live[local_index] = False
            if identifier in self.blocked_since and (
                    not live[local_index] or goal_distance <= 1e-6
                    or not np.array_equal(point, start)):
                self.blocked_since.pop(identifier)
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
        rects = getattr(request, "opening_rects", ())
        if not rects and not request.connections:
            # Direct single-floor requests do not go through building composition.
            rects = tuple((o["x"], o["y"], o["x"] + o["w"], o["y"] + o["h"])
                          for o in request.scene.get("geometry", {}).get("openings", ()))
        legacy = getattr(request, "replay_grid_only_banks", False)
        if not legacy:
            banks = getattr(request, "bank_rects", ())
            if not request.connections and not banks and request.scene.get("geometry", {}).get("passages"):
                from passages import passage_banks
                banks = tuple((b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"])
                              for p in request.scene["geometry"]["passages"] for b in passage_banks(p))
            rects = tuple(rects) + tuple(banks)
        navigation = Navigation(request.walkable, grid, request.exit_cells, request.connections, rects,
                                recover_blocked_center=not legacy)
        initial = sorted(request.initial_agents, key=lambda agent: agent["agent_id"])
        speed = float(request.scene["params"]["walk_speed"])
        radius = agent_radius(grid["dx"], grid["dy"])
        validate_initial_agents(initial, request.walkable, grid, reachable=navigation.next_cell)
        crowd = CrowdMotion(self.model, {0: navigation}, radius, recovery_seed=None if legacy else request.seed)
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
        policy = getattr(request, "placement_version", None)
        if policy is None:  # Direct single-floor solver callers have no building adapter.
            zones = request.scene.get("crowd", {}).get("zones", ())
            policy = ZONED_PLACEMENT_VERSION if len(zones) > 1 else PLACEMENT_VERSION
        return {
            "schema_version": "0.2.0", "result_id": request.result_id,
            "scene_id": request.scene_id, "scene_revision": request.revision, "input_hash": request.input_hash,
            "source": "stddn", "population_mode": "fixed_closed", "model_sha256": self.model.model_sha256,
            "initial_state_hash": _digest(initial_hash_rows),
            "behavior_hash": _digest({"initial": initial_hash_rows, "desired_speed": speed, "radius": radius,
                                      "initial_placement_policy": policy,
                                      "lane_offset_policy": "id-hash-right-0.12-0.9",
                                      "speed_policy": "id-hash-0.9-1.1"}),
            "reproducibility_record": "packages/solver/README.md#stddn-workbench",
            "simulation_settings": {"dt_s": DT, "seed": request.seed, "integrator": "stddn-euler-1",
                                    "planner_version": "grid-four-neighbor-2-lane" if legacy else PLANNER_VERSION,
                                    "collision_version": "local-separation-2" if legacy else COLLISION_VERSION},
            "grid": grid, "walkable": request.walkable, "exit_ids": list(request.exit_ids),
            "frames": frames, "exit_events": events,
        }
