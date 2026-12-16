"""Deterministic initial placement and checks shared by previews and rollouts.

Distances are the existing motion model's numerical footprint, not measured
human dimensions or a building capacity standard. No person is dropped.
"""
import math

import numpy as np
from .resources import check_population_workspace

PLACEMENT_VERSION = "weighted-lattice-1"
ZONED_PLACEMENT_VERSION = "weighted-lattice-2"


def placement_version(rasters):
    """Only floors with multiple zones need the revised allocation policy."""
    if any(len(raster.get("zone_counts", ())) > 1 for raster in rasters):
        return ZONED_PLACEMENT_VERSION
    return PLACEMENT_VERSION


def agent_radius(dx, dy):
    return min(0.16, dx * 0.3, dy * 0.3)


def footprint_clear(position, walkable, grid, radius):
    """Circle against blocked raster cells, including the outside of the grid."""
    x, y = position
    dx, dy = grid["dx"], grid["dy"]
    ox, oy = grid["origin"]
    ny, nx = len(walkable), len(walkable[0])
    if not all(math.isfinite(v) for v in position):
        return False
    if x - radius < ox - 1e-9 or y - radius < oy - 1e-9 or x + radius > ox + nx * dx + 1e-9 or y + radius > oy + ny * dy + 1e-9:
        return False
    for iy in range(max(0, math.floor((y - radius - oy) / dy)), min(ny, math.floor((y + radius - oy) / dy) + 1)):
        for ix in range(max(0, math.floor((x - radius - ox) / dx)), min(nx, math.floor((x + radius - ox) / dx) + 1)):
            if walkable[iy][ix]:
                continue
            gap_x = max(ox + ix * dx - x, 0, x - (ox + (ix + 1) * dx))
            gap_y = max(oy + iy * dy - y, 0, y - (oy + (iy + 1) * dy))
            if gap_x * gap_x + gap_y * gap_y < radius * radius - 1e-10:
                return False
    return True


def validate_initial_agents(agents, walkable, grid, *, support=None, reachable=None):
    radius = agent_radius(grid["dx"], grid["dy"])
    identifiers, positions = set(), []
    for agent in agents:
        identifier, p = agent["agent_id"], agent["position_m"]
        if identifier in identifiers:
            raise ValueError("初始人员编号重复。")
        identifiers.add(identifier)
        if not footprint_clear(p, walkable, grid, radius):
            raise ValueError(f"初始人员 {identifier} 的位置 {p} 与障碍或边界冲突，请调整分布区域或设施。")
        cell = (math.floor((p[0] - grid["origin"][0]) / grid["dx"]), math.floor((p[1] - grid["origin"][1]) / grid["dy"]))
        if support is not None and support[cell[1]][cell[0]] <= 0:
            raise ValueError(f"候选覆盖初始人员 {identifier} 或改变其初始分布范围；比较时不会重新分布人员。")
        if reachable is not None and cell not in reachable:
            raise ValueError(f"初始人员 {identifier} 无法到达楼梯或一楼出口，请调整通路或分布区域。")
        if any(math.dist(p, other) < 2 * radius - 1e-7 for other in positions):
            raise ValueError(f"初始人员 {identifier} 与其他人员间距不足当前模型要求 {2 * radius:.3f} 米，请扩大分布区域或主动调整人数。")
        positions.append(p)


def _placement_groups(raster, people, walkable, buckets):
    """Reserve each independent zone's count. Overlapping zones share density."""
    counts = raster.get("zone_counts", ())
    if len(counts) < 2:
        yield "", people, buckets
        return
    masks = raster["zone_masks"]
    if len(counts) != len(masks) or sum(counts) != people:
        raise ValueError("初始人群区掩码、分区人数与楼层人数不一致。")

    # A's zone_id holds only the last label. Merge connected supports, even
    # when a later zone bridges two previously independent groups (ADR 0004).
    labels = np.full(walkable.shape, -1, dtype=int)
    groups = {}
    for index, mask in enumerate(masks):
        support = np.asarray(mask, dtype=bool) & walkable
        members = [index]
        for previous in np.unique(labels[support]):
            if previous >= 0:
                members.extend(groups.pop(previous))
                labels[labels == previous] = index
        labels[support] = index
        groups[index] = members

    grouped = {index: {} for index in groups}
    inside = raster.get("point_in_zone")
    for (ix, iy), points in buckets.items():
        index = labels[iy, ix]
        if index < 0:
            continue
        if inside:
            # A lattice point near a boundary can lie in a different polygon
            # than its cell centre. It cannot fill an unrelated zone's quota.
            owners = [i for i in groups[index] if masks[i][iy][ix]]
            points = [p for p in points if any(inside(i, p) for i in owners)]
        if points:
            grouped[index][ix, iy] = points
    for index, members in groups.items():
        numbers = "、".join(str(i + 1) for i in sorted(members))
        yield f"人群区（序号 {numbers}）的", sum(counts[i] for i in members), grouped[index]


def _morton_order(cell):
    """Interleave column/row bits so nearby cells form two-dimensional blocks."""
    x, y = cell
    order = 0
    for bit in range(max(x, y).bit_length()):
        order |= ((x >> bit) & 1) << (2 * bit)
        order |= ((y >> bit) & 1) << (2 * bit + 1)
    return order


def _weighted_points(label, people, buckets, density, *, stratify):
    available = sum(map(len, buckets.values()))
    if available < people:
        raise ValueError(f"{label}初始人员分布区无法按当前摆放方法放置 {people} 人：已找到 {available} 个满足间距和边界要求的位置。请扩大或移动区域、移动设施，或主动调整人数；不会自动减人。这不是建筑容量判定。")
    weights = {cell: float(density[cell[1], cell[0]]) for cell in buckets}
    if stratify and people <= len(buckets) and len(set(weights.values())) == 1:
        # Equal-weight cells would otherwise fill one corner of every sparse
        # zone. Take the midpoint of each equal share of the ordered support.
        cells = sorted(buckets, key=_morton_order)
        for i in range(people):
            candidates = buckets[cells[(2 * i + 1) * len(cells) // (2 * people)]]
            yield candidates[len(candidates) // 2]
        return
    counts = dict.fromkeys(buckets, 0)
    total_weight = sum(weights.values())
    for i in range(people):
        # Largest deficit balances cells by density. Stable tie-breaking and
        # lattice positions mean preview and run receive byte-identical starts.
        cell = max((c for c in buckets if counts[c] < len(buckets[c])),
                   key=lambda c: ((i + 1) * weights[c] / total_weight - counts[c], -c[1], -c[0]))
        candidates = buckets[cell]
        offset = (len(candidates) // 2 + counts[cell]) % len(candidates)
        counts[cell] += 1
        yield candidates[offset]


def place_initial_agents(raster, people, *, id_prefix="person"):
    if type(people) is not int or people < 0:
        raise ValueError("楼层初始人员须为非负整数。")
    check_population_workspace(people)
    if not people:
        return []
    density = np.asarray(raster["rho0"], dtype=float)
    if density.ndim != 2 or not np.isfinite(density).all() or (density < 0).any() or density.sum() <= 0:
        raise ValueError("初始人员分布区没有可用的栅格单元。")
    res = float(raster["res"])
    ny, nx = density.shape
    grid = {"dx": res, "dy": res, "origin": [0, 0]}
    walkable = np.asarray(raster.get("walkable", np.ones_like(density, dtype=bool)), dtype=bool)
    permitted = raster.get("point_permitted", lambda p, r: True)
    radius = agent_radius(res, res)
    # A single global triangular lattice guarantees pairwise separation even
    # across adjacent cells. Per-cell weights preserve the input density bias.
    diameter = radius * 2 + 1e-6
    row_height = diameter * math.sqrt(3) / 2
    buckets = {}
    row = 0
    y = radius + row_height * 0.137
    while y <= ny * res - radius + 1e-9:
        x = radius + diameter * (0.173 + (row % 2) / 2)
        while x <= nx * res - radius + 1e-9:
            ix, iy = int(x / res), int(y / res)
            if density[iy, ix] > 0 and walkable[iy, ix] and footprint_clear([x, y], walkable, grid, radius) and permitted([x, y], radius):
                buckets.setdefault((ix, iy), []).append([x, y])
            x += diameter
        row += 1
        y += row_height
    agents = []
    stratify = placement_version([raster]) == ZONED_PLACEMENT_VERSION
    for label, count, cells in _placement_groups(raster, people, walkable, buckets):
        for position in _weighted_points(label, count, cells, density, stratify=stratify):
            agents.append({"agent_id": f"{id_prefix}-{len(agents):04d}", "position_m": position, "velocity_mps": [0.0, 0.0]})
    validate_initial_agents(agents, walkable, grid, support=density)
    return agents
