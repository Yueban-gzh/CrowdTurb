"""Two floor plans connected by a shared, sloped pedestrian passage."""

from math import cos, dist, radians, sin
from time import perf_counter

import numpy as np

from .pedestrian import DT, EXIT_RADIUS, MAX_PEOPLE, FloorPlan, PedestrianState, inside, shape


BUILDING_BOUNDS = (-19.0, -9.0, 25.0, 17.0)
FLOOR_HEIGHT = 3.5
DEFAULT_RATES = (1.4, 1.05)
MIN_GAP = 0.48
TRANSFER_RADIUS = 0.085
BOARDING_RADIUS = 0.64
AVOID_TURNS = tuple((cos(radians(angle)), sin(radians(angle))) for angle in (0, 24, -24, 43, -43, 64, -64))


DEFAULT_BUILDING = {
    "floors": [
        {"entrance": [-17.0, 11.8], "exit": [-17.0, -2.0], "objects": [
            {"id": "wall-1", "kind": "block", "x": -5.4, "z": 4.1, "w": 0.72, "d": 3.5, "h": 1.45, "yaw": 0},
            {"id": "planter-1", "kind": "planter", "x": 1.8, "z": 8.8, "w": 3.0, "d": 1.15, "h": 1.24, "yaw": 0},
            {"id": "bench-1", "kind": "bench", "x": 5.7, "z": -2.7, "w": 3.5, "d": 1.0, "h": 0.75, "yaw": 0},
            {"id": "column-1", "kind": "column", "x": -1.7, "z": -0.7, "w": 0.9, "d": 0.9, "h": 2.55, "yaw": 0},
        ]},
        {"entrance": [23.0, -3.15], "exit": [23.0, 11.5], "objects": [
            {"id": "wall-2", "kind": "block", "x": 11.15, "z": 4.1, "w": 0.72, "d": 3.15, "h": 1.5, "yaw": 0},
            {"id": "planter-2", "kind": "planter", "x": 3.6, "z": 8.8, "w": 3.4, "d": 1.3, "h": 1.2, "yaw": 0},
            {"id": "bench-2", "kind": "bench", "x": -5.25, "z": 7.1, "w": 3.65, "d": 1.02, "h": 0.75, "yaw": 90},
            {"id": "column-2", "kind": "column", "x": 9.65, "z": -0.5, "w": 0.92, "d": 0.92, "h": 2.55, "yaw": 0},
        ]},
    ],
    "stair": {"lower": [-2.5, 4.0], "upper": [7.5, 4.0], "width": 2.6, "up_speed": 0.92, "down_speed": 1.16},
}


def placement_rectangle(item):
    width, depth = item.get("footprint", [item["w"], item["d"]])
    angle = radians(item["yaw"])
    c, s = abs(cos(angle)), abs(sin(angle))
    half_x, half_z = (width * c + depth * s) / 2, (width * s + depth * c) / 2
    x, z = item["x"], item["z"]
    return x - half_x, z - half_z, x + half_x, z + half_z


def number(value, lower, upper, message):
    if type(value) not in (float, int) or not lower <= value <= upper:
        raise ValueError(message)
    return value


class Stair:
    def __init__(self, spec):
        if not all(inside(spec[end], BUILDING_BOUNDS) for end in ("lower", "upper")):
            raise ValueError("楼梯端点必须在楼板范围内")
        self.lower = np.array(spec["lower"], dtype=np.float32)
        self.upper = np.array(spec["upper"], dtype=np.float32)
        self.width = spec["width"]
        self.up_speed = spec["up_speed"]
        self.down_speed = spec["down_speed"]
        delta = self.upper - self.lower
        run = float(np.linalg.norm(delta))
        if min(abs(delta[0]), abs(delta[1])) > 1e-5 or not 4 <= run <= 18:
            raise ValueError("楼梯需沿地图轴向布置，两端水平相距 4–18 米")
        self.length = (run ** 2 + FLOOR_HEIGHT ** 2) ** 0.5
        self.axis = delta / run
        self.side = np.array([-self.axis[1], self.axis[0]], dtype=np.float32)
        # Keep both landing areas open for handoffs.
        start, end = self.lower + self.axis * 0.9, self.upper - self.axis * 0.9
        spread = np.abs(self.side) * (self.width / 2)
        self.opening = tuple(float(v) for v in np.r_[np.minimum(start, end) - spread, np.maximum(start, end) + spread])
        if not inside(self.opening[:2], BUILDING_BOUNDS) or not inside(self.opening[2:], BUILDING_BOUNDS):
            raise ValueError("楼梯的占地必须在楼板范围内")

    def lane(self, direction):
        return direction * self.width / 4

    def point(self, distance, lateral):
        progress = distance / self.length
        position = self.lower + (self.upper - self.lower) * progress + self.side * lateral
        return position, FLOOR_HEIGHT * progress

    def landing(self, floor, direction):
        edge = self.lower if floor == 0 else self.upper
        return tuple(float(coord) for coord in edge + self.side * self.lane(direction))

    def exit_buffer(self, floor):
        direction = 2 * floor - 1
        point = np.array(self.landing(floor, direction))
        start, end = point - self.axis * direction * 0.24, point + self.axis * direction * 1.35
        spread = np.abs(self.side) * 0.28
        return tuple(float(v) for v in np.r_[np.minimum(start, end) - spread, np.maximum(start, end) + spread])


def parse_building(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("floors"), list) or len(raw["floors"]) != 2:
        raise ValueError("场景需要包含两层楼板")
    spec = raw.get("stair")
    if not isinstance(spec, dict):
        raise ValueError("场景需要设置一段楼梯")
    stair_spec = {
        "lower": list(shape(spec.get("lower"), 2)),
        "upper": list(shape(spec.get("upper"), 2)),
        "width": number(spec.get("width"), 1.2, 4.0, "楼梯宽度须在 1.2–4 米之间"),
        "up_speed": number(spec.get("up_speed"), 0.25, 2.0, "上楼限速须在 0.25–2 米/秒之间"),
        "down_speed": number(spec.get("down_speed"), 0.25, 2.0, "下楼限速须在 0.25–2 米/秒之间"),
    }
    stair = Stair(stair_spec)
    floors, plans = [], []
    ids = set()
    for index, floor in enumerate(raw["floors"]):
        if not isinstance(floor, dict):
            raise ValueError("楼层格式无效")
        entrance, exit_point = shape(floor.get("entrance"), 2), shape(floor.get("exit"), 2)
        if not all(inside(point, BUILDING_BOUNDS) for point in (entrance, exit_point)):
            raise ValueError("出入口必须在楼板范围内")
        objects = floor.get("objects")
        if not isinstance(objects, list) or len(objects) > 24:
            raise ValueError("每层最多放置 24 件物体")
        clean, rectangles = [], [stair.opening]
        for item in objects:
            if not isinstance(item, dict) or item.get("kind") not in ("block", "column", "planter", "bench", "model"):
                raise ValueError("物件类型无效")
            identifier = item.get("id")
            if not isinstance(identifier, str) or not 0 < len(identifier) <= 64 or identifier in ids:
                raise ValueError("物件编号无效或重复")
            ids.add(identifier)
            x, z = shape([item.get("x"), item.get("z")], 2)
            if not inside((x, z), BUILDING_BOUNDS):
                raise ValueError("物件中心必须在楼板范围内")
            parsed = {"id": identifier, "kind": item["kind"], "x": x, "z": z}
            for key in ("w", "d", "h"):
                parsed[key] = number(item.get(key), 0.35, 12, "物件长宽高须在 0.35–12 米之间")
            parsed["yaw"] = number(item.get("yaw"), -360, 360, "旋转角度无效")
            if "footprint" in item:
                parsed["footprint"] = [number(v, 0.35, 12, "占地尺寸须在 0.35–12 米之间")
                                       for v in shape(item["footprint"], 2)]
            if item["kind"] == "model":
                asset = item.get("asset")
                if not isinstance(asset, str) or not 0 < len(asset) <= 80:
                    raise ValueError("模型编号无效")
                parsed["asset"] = asset
            rectangle = placement_rectangle(parsed)
            if not inside(rectangle[:2], BUILDING_BOUNDS) or not inside(rectangle[2:], BUILDING_BOUNDS):
                raise ValueError("占地超出楼板，请移动或缩小物件")
            clean.append(parsed)
            rectangles.append(rectangle)
        direction = 1 - 2 * index
        gate_in, gate_out = stair.landing(index, direction), stair.landing(index, -direction)
        if min(dist(entrance, exit_point), dist(entrance, gate_in), dist(exit_point, gate_out)) < 1.2:
            raise ValueError("请为出入口与楼梯平台保留至少 1.2 米的间距")
        to_stair = FloorPlan(entrance, gate_in, [*rectangles, stair.exit_buffer(index)], bounds=BUILDING_BOUNDS)
        from_stair = FloorPlan(gate_out, exit_point, rectangles, bounds=BUILDING_BOUNDS)
        if not (to_stair.is_free(entrance) and to_stair.is_free(gate_in)
                and from_stair.is_free(exit_point) and from_stair.is_free(gate_out)):
            raise ValueError("出入口或楼梯平台被墙面、楼梯开口或物件占用")
        if not to_stair.line or not from_stair.line:
            raise ValueError(f"{index + 1} 楼的入口、楼梯或出口之间没有可行路线")
        floors.append({"entrance": list(entrance), "exit": list(exit_point), "objects": clean})
        plans.append((to_stair, from_stair))
    return {"floors": floors, "stair": stair_spec}, stair, plans


def has_space(point, positions):
    offsets = positions - point
    squared = np.einsum("ij,ij->i", offsets, offsets)
    return not np.any(squared < MIN_GAP ** 2)


class BuildingSimulation:
    def __init__(self, model, default_layout):
        self.floors = [PedestrianState(model), PedestrianState(model)]
        self.passage = PedestrianState(model)
        self.scene, self.stair, self.plans = default_layout
        self.reset()

    def reset(self):
        for state in (*self.floors, self.passage):
            state.clear_people()
        self.direction = {}
        self.credit = [1.0, 1.0]
        self.spawned = self.exited = self.tick = 0
        self.crossed = [0, 0]
        self.step_ms = None

    def set_scene(self, raw, replacing=False):
        if raw == self.scene:
            return ""
        try:
            scene, stair, plans = parse_building(raw)
            if not replacing:
                self.check_live_edit(scene, plans)
        except ValueError as error:
            return str(error)
        self.scene, self.stair, self.plans = scene, stair, plans
        return ""

    def check_live_edit(self, scene, plans):
        before, after = self.scene["stair"], scene["stair"]
        if len(self.passage.ids) and any(before[key] != after[key] for key in ("lower", "upper", "width")):
            raise ValueError("楼梯上还有行人，清空楼梯后可以移动端点或修改宽度")
        for floor, state in enumerate(self.floors):
            to_stair, from_stair = plans[floor]
            for identifier, point in zip(state.ids, state.positions.tolist()):
                plan = to_stair if self.direction[identifier] == 1 - 2 * floor else from_stair
                if not plan.is_free(point):
                    raise ValueError(f"{floor + 1} 楼的新占地覆盖了行人，请等行人走开或换个位置")

    def admit(self, floor, rate):
        self.credit[floor] = min(1.0, self.credit[floor] + rate * DT)
        state = self.floors[floor]
        incoming, _ = self.plans[floor]
        if rate == 0 or self.credit[floor] < 1 or len(self.direction) >= MAX_PEOPLE:
            return
        if not incoming.line or not self.plans[1 - floor][1].line:
            return
        direction = 1 - 2 * floor
        # Meter arrivals so the landing retains room to discharge the opposite flow.
        approach_capacity = 7 if self.stair.width < 1.6 else 9
        if sum(self.direction[identifier] == direction for identifier in state.ids) >= approach_capacity:
            return
        start = np.asarray(incoming.entrance)
        forward = np.asarray(incoming.line[1]) - start
        forward /= np.linalg.norm(forward)
        side = np.array([-forward[1], forward[0]])
        offsets = (0.0, -0.52, 0.52, -1.0, 1.0)
        for attempt in range(len(offsets)):
            point = start + side * offsets[(self.spawned + attempt) % len(offsets)]
            if incoming.first_node(point) is not None and incoming.is_free(point) and has_space(point, state.positions):
                self.spawned += 1
                self.direction[self.spawned] = direction
                speed = 1.15 + ((self.spawned - 1) % 7) * 0.072
                state.add(self.spawned, point, forward * speed * 0.68, speed)
                self.credit[floor] -= 1
                return

    def advance_floor(self, floor):
        state = self.floors[floor]
        if not len(state.ids):
            return
        to_stair, from_stair = self.plans[floor]
        plans = [to_stair if self.direction[identifier] == 1 - 2 * floor else from_stair for identifier in state.ids]
        points = state.positions.tolist()
        # Admit one pedestrian into the landing at a time, leaving the adjoining exit lane open.
        boarding = [index for index, plan in enumerate(plans)
                    if plan is to_stair and dist(points[index], to_stair.exit) < BOARDING_RADIUS]
        leader = min(boarding, key=lambda index: dist(points[index], to_stair.exit), default=None)
        goals = [plan.waypoint(point) for plan, point in zip(plans, points)]
        proposed = state.propose(goals)
        updated = state.positions.copy()
        for index, (point, goal, plan) in enumerate(zip(points, goals, plans)):
            length = dist(point, goal)
            if length < 1e-6:
                continue
            distance_to_gate = dist(point, plan.exit)
            delta = (np.asarray(goal, dtype=np.float32) - state.positions[index]) / length
            if length < 0.9 and goal == plan.exit:
                proposed[index] = state.positions[index] + delta * min(length, 0.9 * DT)
            candidate = proposed[index]
            queueing = plan is to_stair and leader is not None and index != leader
            offsets = updated - state.positions[index]
            nearby = np.einsum("ij,ij->i", offsets, offsets) < (MIN_GAP + 2.15 * DT + .01) ** 2
            nearby[index] = False
            neighbours = updated[nearby]
            if (has_space(candidate, neighbours) and self.can_walk(plan, point, candidate, queueing)
                    and (dist(point, candidate) > .005 or distance_to_gate < .11)):
                updated[index] = candidate
                if leader is None and plan is to_stair and dist(candidate, plan.exit) < BOARDING_RADIUS:
                    leader = index
                continue
            # A short sideways step resolves opposing arrivals without allowing overlap.
            if distance_to_gate <= .11:
                continue
            side = np.array([-delta[1], delta[0]], dtype=np.float32)
            for along, across in AVOID_TURNS:
                direction = delta * along + side * across
                candidate = state.positions[index] + direction * min(length, 0.76 * DT)
                if has_space(candidate, neighbours) and self.can_walk(plan, point, candidate, queueing):
                    updated[index] = candidate
                    if leader is None and plan is to_stair and dist(candidate, plan.exit) < BOARDING_RADIUS:
                        leader = index
                    break
        state.advance(updated)
        leaving = [self.direction[identifier] != 1 - 2 * floor and dist(point, from_stair.exit) <= EXIT_RADIUS
                   and from_stair.can_move(point, from_stair.exit)
                   for identifier, point in zip(state.ids, state.positions)]
        for identifier, arrived in zip(state.ids, leaving):
            if arrived:
                del self.direction[identifier]
                self.exited += 1
        state.keep(~np.asarray(leaving))

    @staticmethod
    def can_walk(plan, start, finish, queueing):
        if queueing and dist(finish, plan.exit) < min(BOARDING_RADIUS, dist(start, plan.exit)):
            return False
        return plan.can_move(start, finish)

    def advance_stair(self):
        state = self.passage
        if not len(state.ids):
            return
        directions = np.array([self.direction[identifier] for identifier in state.ids])
        targets = np.column_stack((np.where(directions == 1, self.stair.length + 0.5, -0.5),
                                   state.positions[:, 1]))
        limits = np.where(directions == 1, self.stair.up_speed, self.stair.down_speed).astype(np.float32)
        proposed = state.propose(targets, limits[:, None], np.minimum(state.speeds, limits))
        updated = state.positions.copy()
        for direction in (1, -1):
            indices = np.flatnonzero(directions == direction)
            progress = state.positions[indices, 0] * direction
            leader = self.stair.length if direction == 1 else 0.0
            for index in indices[np.argsort(-progress, kind="stable")]:
                previous = state.positions[index, 0] * direction
                next_progress = min(leader, max(previous, direction * proposed[index, 0]))
                updated[index, 0] = next_progress * direction
                leader = next_progress - MIN_GAP
        state.advance(updated)

    def handoff(self):
        stair, state = self.stair, self.passage
        keep = np.ones(len(state.ids), dtype=bool)
        for i, identifier in enumerate(state.ids):
            direction = self.direction[identifier]
            floor = int(direction == 1)
            end = stair.length if floor == 1 else 0.0
            if abs(float(state.positions[i, 0]) - end) > 1e-5:
                continue
            point = np.array(stair.landing(floor, direction), dtype=np.float32)
            target = self.floors[floor]
            route = self.plans[floor][1]
            if route.first_node(point) is None or not has_space(point, target.positions):
                continue
            velocity = stair.axis * direction * min(float(state.speeds[i]), stair.up_speed if direction == 1 else stair.down_speed)
            target.add(identifier, point, velocity, state.speeds[i])
            keep[i] = False
            self.crossed[1 - floor] += 1
        state.keep(keep)
        for floor, source in enumerate(self.floors):
            direction = 1 - 2 * floor
            gate = stair.landing(floor, direction)
            entry = np.array([stair.length if floor else 0.0, stair.lane(direction)], dtype=np.float32)
            keep = np.ones(len(source.ids), dtype=bool)
            for i, identifier in enumerate(source.ids):
                if self.direction[identifier] != direction or dist(source.positions[i], gate) > TRANSFER_RADIUS:
                    continue
                if not has_space(entry, state.positions):
                    break
                limit = stair.up_speed if direction == 1 else stair.down_speed
                speed = float(np.linalg.norm(source.velocities[i]))
                state.add(identifier, entry, [direction * min(speed, limit), 0.0], source.speeds[i])
                keep[i] = False
                break
            source.keep(keep)

    def step(self, rates):
        for floor, rate in enumerate(rates):
            self.admit(floor, rate)
            self.advance_floor(floor)
        self.advance_stair()
        self.handoff()
        self.tick += 1

    def frame(self, request):
        rates = shape(request.get("rates", DEFAULT_RATES), 2)
        for rate in rates:
            number(rate, 0, 6, "入场流量须在 0–6 人/秒之间")
        wants_reset = request.get("reset") is True
        warning = self.set_scene(request["scene"], replacing=wants_reset) if "scene" in request else ""
        did_reset = wants_reset and not warning
        if did_reset:
            self.reset()
        if request.get("running") is True and not wants_reset:
            started = perf_counter()
            self.step(rates)
            self.step_ms = round((perf_counter() - started) * 1000, 2)
        people, waiting = [], []
        for floor, state in enumerate(self.floors):
            height = FLOOR_HEIGHT * floor
            gate = self.stair.landing(floor, 1 - 2 * floor)
            queue = 0
            for identifier, (x, z), velocity in zip(state.ids.tolist(), state.positions.tolist(), state.velocities):
                direction = self.direction[identifier]
                people.append([identifier, round(x, 4), height, round(z, 4), floor, direction])
                if direction == 1 - 2 * floor and dist((x, z), gate) < 3.0 and np.linalg.norm(velocity) < 0.27:
                    queue += 1
            waiting.append(queue)
        for identifier, (progress, lateral) in zip(self.passage.ids.tolist(), self.passage.positions.tolist()):
            (x, z), y = self.stair.point(progress, lateral)
            people.append([identifier, round(float(x), 4), round(y, 4), round(float(z), 4), 2,
                           self.direction[identifier]])
        packet = {
            "i": self.tick, "p": people, "spawned": self.spawned, "exited": self.exited,
            "counts": [len(state.ids) for state in (*self.floors, self.passage)], "reset": did_reset,
            "crossed": self.crossed.copy(), "waiting": waiting, "warning": warning, "ms": self.step_ms,
        }
        if "scene" in request or request.get("scene_meta") is True:
            packet["scene"] = self.scene
            packet["routes"] = [[plan.line for plan in pair] for pair in self.plans]
            packet["opening"] = self.stair.opening
        return packet
