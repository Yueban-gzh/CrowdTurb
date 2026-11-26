"""Incremental STDDN motion, arrivals and cross-floor transfers."""

from itertools import cycle, islice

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
        connections = [(tuple(a), tuple(b)) for a, b in definition["connections"]]
        for destination, exits in enumerate(definition["routes"]):
            allowed = self.bundle["walkable"]
            lanes = set(definition["route_lanes"][destination])
            if self.stair:
                allowed = allowed.copy()
                for y in definition["stair_rows"]:
                    allowed[y] = [free and x in lanes for x, free in enumerate(allowed[y])]
            self.routes[destination] = Navigation(allowed, grid,
                                                  {item["exit_id"]: item["cells"] for item in exits},
                                                  {a: b for a, b in connections if a[0] in lanes})
        self.sources = []
        for floor, cells in enumerate(definition["openings"]):
            route_id = 1 - floor if self.stair else 0
            route = self.routes[route_id]
            self.sources.append([route.center(tuple(cell)) for cell in cells if tuple(cell) in route.next_cell])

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
    def __init__(self, model, definition, rates=None):
        self.model = model
        self.layout = LiveLayout(definition)
        if rates is None:
            rates = [rate if source else 0 for rate, source in zip(DEFAULT_RATES, self.layout.sources)]
        self.rates = self.layout.normalize_rates(rates)
        self.reset()

    def reset(self):
        layout = self.layout
        agents = layout.definition["agents"]
        if len(agents) > MAX_PEOPLE:
            raise ValueError(f"实时仿真最多支持 {MAX_PEOPLE} 名同时在场的行人。")
        motion = CrowdMotion(self.model, layout.routes, layout.radius)
        for agent in agents:
            route = layout.routes[agent["route"]]
            if route.cell(agent["position_m"]) not in route.next_cell:
                raise ValueError("人群区域与目标出口不连通，请检查楼梯与布局。")
            motion.admit(agent["agent_id"], agent["position_m"], agent["velocity_mps"], agent["route"], layout.speed)
        self.motion = motion
        self.tick = 0
        self.entered = len(agents)
        self.exited = 0
        self.crossings = [0] * len(self.rates)
        self.credit = [0.0] * len(self.rates)
        self.next_source = [0] * len(self.rates)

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
            if layout.zone(point) != zone or route.cell(point) not in route.next_cell:
                raise ValueError("新布局覆盖了行人或切断了行人的通行路径。")
            offsets.append(offset)
        self.motion.state[:, 1] += offsets
        self.motion.history[:, :, 1] += np.asarray(offsets)[:, None]
        self.motion.routes = layout.routes
        self.motion.radius = layout.radius
        self.motion.speeds[:] = layout.speed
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
                    self.entered += 1
                    route_id = 1 - floor if layout.stair else 0
                    self.motion.admit(f"live-{self.entered}", point, (0, 0), route_id, layout.speed)
                    self.credit[floor] -= 1
                    break
            self.next_source[floor] = start + 1

    def advance(self):
        time = round((self.tick + 1) * DT, 8)
        exits, transfers = self.motion.advance(DT, time)
        self.tick += 1
        self.exited += len(exits)
        for start, destination in transfers:
            floor = self.layout.zone(destination)
            if self.layout.zone(start) == 2 and floor in (0, 1):
                self.crossings[floor] += 1
        self._admit()

    def frame(self):
        frame = self.motion.frame(round(self.tick * DT, 8))
        counts = [0] * len(self.layout.sections)
        for agent in frame["agents"]:
            zone = self.layout.zone(agent["position_m"])
            if zone is not None:
                counts[zone] += 1
        return {**frame, "step": self.tick, "entered": self.entered, "exited": self.exited,
                "counts": counts, "crossed": self.crossings.copy()}
