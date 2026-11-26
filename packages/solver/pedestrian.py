"""Floor routing and pedestrian state used by the STDDN building simulator."""

from heapq import heappop, heappush
from math import dist, inf, isfinite

import numpy as np

from .stddn import HISTORY_STEPS


DT = 0.08
RADIUS = 0.22
EXIT_RADIUS = 0.69
MAX_PEOPLE = 160


def inside(point, rectangle):
    x, y = point
    x0, y0, x1, y1 = rectangle
    return x0 <= x <= x1 and y0 <= y <= y1


def expand(rectangle, padding):
    x0, y0, x1, y1 = rectangle
    return x0 - padding, y0 - padding, x1 + padding, y1 + padding


def hits_rectangle(start, finish, rectangle):
    """Intersect the closed movement segment with a rectangle using two slabs."""
    enter, leave = 0.0, 1.0
    for axis in (0, 1):
        origin = start[axis]
        direction = finish[axis] - origin
        lower, upper = rectangle[axis], rectangle[axis + 2]
        if abs(direction) < 1e-10:
            if origin < lower or origin > upper:
                return False
            continue
        near = (lower - origin) / direction
        far = (upper - origin) / direction
        enter = max(enter, min(near, far))
        leave = min(leave, max(near, far))
        if enter > leave:
            return False
    return True


class FloorPlan:
    def __init__(self, entrance, exit_point, obstacles, bounds):
        self.entrance = entrance
        self.exit = exit_point
        self.walkable = expand(bounds, -RADIUS)
        self.solid = tuple(expand(rect, RADIUS) for rect in obstacles)
        self.nodes = [self.exit]
        for rectangle in obstacles:
            x0, y0, x1, y1 = expand(rectangle, RADIUS + 0.27)
            for point in ((x0, y0), (x0, y1), (x1, y0), (x1, y1)):
                if self.is_free(point):
                    self.nodes.append(point)
        self.distance, self.next_node = self.routes_to_exit()
        self.line = self.route_from(entrance)

    def is_free(self, point):
        return inside(point, self.walkable) and not any(inside(point, rect) for rect in self.solid)

    def can_move(self, start, finish):
        return inside(finish, self.walkable) and not any(hits_rectangle(start, finish, rect) for rect in self.solid)

    def routes_to_exit(self):
        lengths = [inf] * len(self.nodes)
        next_node = [None] * len(self.nodes)
        lengths[0] = 0.0
        queue = [(0.0, 0)]
        while queue:
            length, current = heappop(queue)
            if length != lengths[current]:
                continue
            for index, point in enumerate(self.nodes[1:], 1):
                candidate = length + dist(self.nodes[current], point)
                if candidate < lengths[index] and self.can_move(self.nodes[current], point):
                    lengths[index] = candidate
                    next_node[index] = current
                    heappush(queue, (candidate, index))
        return lengths, next_node

    def first_node(self, position):
        if self.can_move(position, self.exit):
            return 0
        best_index, best_length = None, inf
        for index, point in enumerate(self.nodes[1:], 1):
            length = dist(position, point) + self.distance[index]
            if length < best_length and self.can_move(position, point):
                best_index, best_length = index, length
        return best_index

    def route_from(self, position):
        node = self.first_node(position)
        route = [position] if node is not None else []
        while node is not None:
            route.append(self.nodes[node])
            node = self.next_node[node]
        return route

    def waypoint(self, position):
        index = self.first_node(position)
        if index is None:
            return position
        following = self.next_node[index]
        if following is not None and dist(position, self.nodes[index]) < 0.48:
            if self.can_move(position, self.nodes[following]):
                return self.nodes[following]
        return self.nodes[index]

def shape(value, size):
    if not isinstance(value, (list, tuple)) or len(value) != size:
        raise ValueError("数值数组的长度无效")
    if not all(type(axis) is int or (type(axis) is float and isfinite(axis)) for axis in value):
        raise ValueError("数值数组必须包含有限数值")
    return tuple(value)


class PedestrianState:
    def __init__(self, model):
        self.model = model
        self.clear_people()

    def clear_people(self):
        self.positions = np.empty((0, 2), dtype=np.float32)
        self.velocities = np.empty_like(self.positions)
        self.accelerations = np.empty_like(self.positions)
        self.speeds = np.empty(0, dtype=np.float32)
        self.history = np.empty((0, HISTORY_STEPS, 6), dtype=np.float32)
        self.ids = np.empty(0, dtype=np.int64)

    def add(self, identifier, position, velocity, desired_speed):
        pos = np.array([position], dtype=np.float32)
        vel = np.array([velocity], dtype=np.float32)
        acceleration = np.zeros_like(pos)
        initial = np.concatenate((pos, vel, acceleration), axis=-1)
        self.positions = np.concatenate((self.positions, pos))
        self.velocities = np.concatenate((self.velocities, vel))
        self.accelerations = np.concatenate((self.accelerations, acceleration))
        self.speeds = np.concatenate((self.speeds, np.array([desired_speed], dtype=np.float32)))
        self.history = np.concatenate((self.history, np.repeat(initial[:, None], HISTORY_STEPS, axis=1)))
        self.ids = np.concatenate((self.ids, [identifier]))

    def propose(self, goals, speed_limit=2.15, desired_speeds=None):
        state = np.concatenate((self.positions, self.velocities, self.accelerations), axis=-1)
        speeds = self.speeds if desired_speeds is None else desired_speeds
        change = self.model.predict(state, self.history, goals, speeds).clip(-3.0, 3.0)
        velocity = self.velocities + change * DT
        speed = np.linalg.norm(velocity, axis=-1, keepdims=True)
        velocity *= np.minimum(speed_limit / np.maximum(speed, 1e-6), 1.0)
        return self.positions + velocity * DT

    def keep(self, keep):
        self.positions = self.positions[keep]
        self.velocities = self.velocities[keep]
        self.accelerations = self.accelerations[keep]
        self.history = self.history[keep]
        self.ids, self.speeds = self.ids[keep], self.speeds[keep]

    def advance(self, updated):
        updated = np.asarray(updated, dtype=np.float32)
        actual_velocity = (updated - self.positions) / DT
        self.accelerations = ((actual_velocity - self.velocities) / DT).clip(-3.0, 3.0)
        self.velocities = actual_velocity
        self.positions = updated
        state = np.concatenate((self.positions, self.velocities, self.accelerations), axis=-1)
        self.history = np.concatenate((self.history[:, 1:], state[:, None]), axis=1)
