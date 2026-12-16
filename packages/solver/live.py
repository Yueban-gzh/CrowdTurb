"""Incremental STDDN motion, arrivals and cross-floor transfers."""

from itertools import cycle, islice
import random

import numpy as np

from .trajectory import CrowdMotion, DT, MAX_PEOPLE, Navigation


DEFAULT_RATES = (1.0, 0.8)
MAX_RATE = 6


class LiveLayout:
    def __init__(self, definition):
        self.definition = definition
        self.bundle = definition["bundle"]
        grid = self.bundle["grid"]
        self.radius = min(0.16, grid["dx"] * 0.3, grid["dy"] * 0.3)
        self.speed = definition["speed"]
        self.dy = grid["dy"]
        building = self.bundle.get("building")
        levels = building["floors"] if building else [{"row": 0, "rows": grid["ny"]}]
        self.sections = [(item["row"], item["row"] + item["rows"]) for item in levels]
        self.stair = building["stair"] if building else None
        if self.stair:
            start = self.stair["row"]
            self.sections.append((start, start + self.stair["rows"]))

        self.routes = {}
        self.routes_by_floor = {0: [], 1: []}
        self.destinations = {item["id"]: item for item in definition["destinations"]}
        connections = [(tuple(a), tuple(b)) for a, b in definition["connections"]]
        for identifier, destination in self.destinations.items():
            allowed = self.bundle["walkable"]
            lanes = set(definition["route_lanes"][destination["floor"]])
            if self.stair:
                allowed = allowed.copy()
                for y in definition["stair_rows"]:
                    allowed[y] = [free and x in lanes for x, free in enumerate(allowed[y])]
            route = Navigation(allowed, grid, {identifier: [destination["cell"]]},
                               {a: b for a, b in connections if a[0] in lanes}, definition.get("opening_rects", ()))
            route.destination = destination
            route.is_exit = destination["kind"] == "exit"
            if not route.is_exit:
                # A waypoint route stops at the destination instead of emitting an exit event.
                route.exits = {}
            self.routes[identifier] = route
            self.routes_by_floor.setdefault(destination["floor"], []).append(identifier)
        self.sources = []
        for floor, cells in enumerate(definition["openings"]):
            route_id = self.routes_by_floor[floor][0]
            route = self.routes[route_id]
            self.sources.append([route.center(tuple(cell)) for cell in cells if tuple(cell) in route.next_cell])

    def pick_route(self, floor, rng, exclude=None):
        same_floor = [key for key in self.routes_by_floor.get(floor, []) if key != exclude]
        # Upper-floor people may go down to the external exit; lower-floor people stay downstairs.
        other_floors = [key for key, item in self.destinations.items()
                        if floor == 1 and item["floor"] == 0 and item["kind"] == "exit" and key != exclude]
        candidates = same_floor
        if other_floors and rng.random() < 0.2:
            candidates = same_floor + other_floors
        if not candidates:
            candidates = [key for key in self.routes if key != exclude] or list(self.routes)
        return rng.choice(candidates)

    def pick_exit(self, floor, rng, exclude=None):
        exits = [key for key, item in self.destinations.items()
                 if item["kind"] == "exit" and key != exclude]
        return rng.choice(exits) if exits else self.pick_route(floor, rng, exclude)

    def zone(self, position):
        row = position[1] / self.dy
        return next((zone for zone, (start, end) in enumerate(self.sections) if start <= row < end), None)

    def normalize_rates(self, values):
        if not isinstance(values, list) or len(values) != len(self.sources):
            raise ValueError("请为每个楼层提供一项入场流量。")
        if any(type(rate) not in (int, float) or not 0 <= rate <= MAX_RATE for rate in values):
            raise ValueError("入场流量须在 0 至 6 人/秒之间。")
        if any(rate and not source for rate, source in zip(values, self.sources)):
            raise ValueError("设置流量的楼层需要可通往出口的人群区域。")
        return [float(rate) for rate in values]


class LiveCrowd:
    def __init__(self, model, definition, rates=None, seed=0):
        self.model = model
        self.seed = seed
        self.random = random.Random(seed)
        self.layout = LiveLayout(definition)
        if rates is None:
            rates = [rate if source else 0 for rate, source in zip(DEFAULT_RATES, self.layout.sources)]
        self.rates = self.layout.normalize_rates(rates)
        self.reset()

    def reset(self):
        self.random = random.Random(self.seed)
        layout = self.layout
        agents = layout.definition["agents"]
        if len(agents) > MAX_PEOPLE:
            raise ValueError(f"实时仿真最多支持 {MAX_PEOPLE} 名同时在场的行人。")
        motion = CrowdMotion(self.model, layout.routes, layout.radius)
        for agent in agents:
            floor = agent.get("floor", 0)
            route_id = layout.pick_route(floor, self.random)
            route = layout.routes[route_id]
            if route.cell(agent["position_m"]) not in route.next_cell:
                raise ValueError("人群区域与目标目的地不连通，请检查楼梯与布局。")
            motion.admit(agent["agent_id"], agent["position_m"], agent["velocity_mps"], route_id,
                         self._desired_speed())
        self.motion = motion
        self.tick = 0
        self.entered = len(agents)
        self.exited = 0
        self.crossings = [0] * len(self.rates)
        self.credit = [0.0] * len(self.rates)
        self.next_source = [0] * len(self.rates)
        self.visits = {}

    def _desired_speed(self):
        # Real crowds are not a single-speed column: keep a stable personal
        # speed per admission so walkers overtake, fall behind and spread out.
        return self.layout.speed * self.random.uniform(0.86, 1.18)

    def set_rates(self, values):
        self.rates = self.layout.normalize_rates(values)
        for floor, rate in enumerate(self.rates):
            if rate == 0:
                self.credit[floor] = 0

    def replace_layout(self, definition):
        layout = LiveLayout(definition)
        old = self.layout
        if len(layout.sources) != len(old.sources):
            raise ValueError("切换楼层数量需要开始一次新仿真。")
        layout.normalize_rates(self.rates)
        if len(layout.definition["agents"]) > MAX_PEOPLE:
            raise ValueError(f"实时仿真最多支持 {MAX_PEOPLE} 名同时在场的行人。")
        for agent in layout.definition["agents"]:
            route = layout.routes[agent["route"]]
            if route.cell(agent["position_m"]) not in route.next_cell:
                raise ValueError("新布局的人群区域与目标出口不连通。")
        offsets = []
        for position, route_id in zip(self.motion.state[:, :2], self.motion.route_ids):
            zone = old.zone(position)
            if zone is None:
                raise ValueError("当前行人位置无法映射到新楼层。")
            if zone == 2 and (old.dy != layout.dy or any(old.stair[key] != layout.stair[key]
                               for key in ("x_m", "lower_y_m", "upper_y_m", "width_m", "left_m", "right_m"))):
                raise ValueError("楼梯上还有行人，清空楼梯后可移动端点或调整宽度。")
            offset = layout.sections[zone][0] * layout.dy - old.sections[zone][0] * old.dy
            point = (position[0], position[1] + offset)
            route = layout.routes[route_id]
            if (layout.zone(point) != zone or route.cell(point) not in route.next_cell
                    or not route.clear_of_openings(point)):
                raise ValueError("新布局覆盖了行人或切断了行人的通行路径。")
            offsets.append(offset)
        self.motion.state[:, 1] += offsets
        self.motion.history[:, :, 1] += np.asarray(offsets)[:, None]
        self.motion.routes = layout.routes
        self.motion.radius = layout.radius
        if old.speed > 0:
            self.motion.speeds[:] = np.clip(self.motion.speeds / old.speed * layout.speed, 0.5, 1.8)
        else:
            self.motion.speeds[:] = layout.speed
        for index, (position, route_id) in enumerate(zip(self.motion.state[:, :2], self.motion.route_ids)):
            if route_id in layout.routes:
                continue
            floor = layout.zone(position)
            self.motion.route_ids[index] = layout.pick_route(floor if floor is not None else 0, self.random)
        self.layout = layout
        self.next_source = [0] * len(self.rates)

    def _admit(self):
        layout = self.layout
        for floor, rate in enumerate(self.rates):
            self.credit[floor] = min(1.0, self.credit[floor] + DT * rate)
            if not rate or self.credit[floor] < 1 or len(self.motion.ids) >= MAX_PEOPLE:
                continue
            cells = layout.sources[floor]
            start = self.next_source[floor] % len(cells)
            for point in islice(cycle(cells), start, start + len(cells)):
                distances = np.linalg.norm(self.motion.state[:, :2] - point, axis=1)
                if np.all(distances >= layout.radius * 2):
                    route_id = layout.pick_route(floor, self.random)
                    spawn = np.asarray(point, dtype=np.float32) + np.array(
                        [self.random.uniform(-0.18, 0.18), self.random.uniform(-0.18, 0.18)],
                        dtype=np.float32)
                    route = layout.routes[route_id]
                    if route.opening_rects:
                        if route.cell(point) not in route.next_cell:
                            continue
                        if not route.permits(point, spawn):
                            spawn = point
                    self.entered += 1
                    self.motion.admit(f"live-{self.entered}", spawn, (0, 0), route_id,
                                      self._desired_speed())
                    self.credit[floor] -= 1
                    break
            self.next_source[floor] = start + 1

    def _retarget(self):
        if not self.motion.ids:
            return
        for index, route_id in enumerate(list(self.motion.route_ids)):
            route = self.layout.routes.get(route_id)
            if route is None or route.is_exit:
                continue
            destination = route.destination
            point = self.motion.state[index, :2]
            center = route.center(tuple(destination["cell"]))
            if (route.cell(point) == tuple(destination["cell"])
                    or np.linalg.norm(point - center) <= max(route.dx, route.dy) * 1.8):
                floor = self.layout.zone(point)
                if floor not in (0, 1):
                    floor = destination["floor"]
                agent_id = self.motion.ids[index]
                visits = self.visits.get(agent_id, 0) + 1
                self.visits[agent_id] = visits
                self.motion.route_ids[index] = (
                    self.layout.pick_exit(floor, self.random, exclude=route_id) if visits >= 2
                    else self.layout.pick_route(floor, self.random, exclude=route_id)
                )

    def advance(self):
        time = round((self.tick + 1) * DT, 8)
        exits, transfers = self.motion.advance(DT, time)
        self.tick += 1
        self.exited += len(exits)
        for start, destination in transfers:
            floor = self.layout.zone(destination)
            if self.layout.zone(start) == 2 and floor in (0, 1):
                self.crossings[floor] += 1
        self._retarget()
        self._admit()

    def frame(self):
        frame = self.motion.frame(round(self.tick * DT, 8))
        for agent, route_id in zip(frame["agents"], self.motion.route_ids):
            destination = self.layout.destinations.get(route_id)
            if destination:
                agent["destination"] = destination["label"]
        counts = [0] * len(self.layout.sections)
        for agent in frame["agents"]:
            zone = self.layout.zone(agent["position_m"])
            if zone is not None:
                counts[zone] += 1
        return {**frame, "step": self.tick, "entered": self.entered, "exited": self.exited,
                "counts": counts, "crossed": self.crossings.copy()}
