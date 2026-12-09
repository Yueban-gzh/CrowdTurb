"""Shared simulation input and initial-agent sampling for the double-floor workbench."""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class SimulationInput:
    result_id: str
    scene_id: str
    revision: int
    input_hash: str
    scene: dict
    grid: dict
    walkable: list
    exit_ids: tuple
    exit_cells: dict
    initial_agents: list
    seed: int
    horizon_s: float
    step_s: float
    variant: int = 0
    connections: dict = field(default_factory=dict)


def initial_agents(raster, people, *, id_prefix="person"):
    if not 0 <= people <= 500:
        raise ValueError("楼层初始人员须为 0 至 500 人。")
    if not people:
        return []
    density = raster["rho0"]
    total = float(density.sum())
    if total <= 0:
        raise ValueError("初始人群没有可用的栅格单元。")
    agents = []
    cumulative = 0.0
    resolution = float(raster["res"])
    for iy, row in enumerate(density):
        for ix, value in enumerate(row):
            cumulative += float(value)
            while len(agents) < people and (len(agents) + 0.5) * total / people <= cumulative:
                seat = len(agents)
                # Deterministic sub-cell jitter breaks the row-by-row grid that
                # made the initial crowd look like a formation on parade.
                jx = (((seat * 0.61803398875) % 1.0) - 0.5) * 0.4 * resolution
                jy = (((seat * 0.41421356237) % 1.0) - 0.5) * 0.4 * resolution
                agents.append({
                    "agent_id": f"{id_prefix}-{seat:04d}",
                    "position_m": [(ix + 0.5) * resolution + jx, (iy + 0.5) * resolution + jy],
                    "velocity_mps": [0.0, 0.0],
                })
    if len(agents) != people:
        raise ValueError("无法从初始密度生成指定人数。")
    return agents
