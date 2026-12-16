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
    placement_version: str | None = None
    opening_rects: tuple = ()
    bank_rects: tuple = ()
    replay_grid_only_banks: bool = False


def initial_agents(raster, people, *, id_prefix="person"):
    from packages.solver.population import place_initial_agents
    return place_initial_agents(raster, people, id_prefix=id_prefix)
