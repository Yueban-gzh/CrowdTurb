"""Regression checks for lane spreading in the C motion layer."""

import unittest

import numpy as np

from apps.api.crowdturb.simulation_input import initial_agents
from packages.solver.trajectory import CrowdMotion, Navigation


class ZeroModel:
    def predict(self, state, history, target, desired_speed):
        return np.zeros((len(state), 2), dtype=np.float32)


def straight_corridor():
    walkable = [[True] * 12 for _ in range(5)]
    grid = {"nx": 12, "ny": 5, "dx": 0.6, "dy": 0.6, "origin": [0.0, 0.0]}
    exits = {"E1": [(11, 2)]}
    return Navigation(walkable, grid, exits, {})


class NavigationTests(unittest.TestCase):
    def test_lane_offset_moves_goal_sideways_in_open_corridor(self):
        route = straight_corridor()
        position = np.array([1.2, 1.5], dtype=np.float32)
        left = route.goal(position, lane_offset=-0.5)
        right = route.goal(position, lane_offset=0.5)
        self.assertGreater(abs(float(left[1] - right[1])), 0.4)

    def test_lane_offset_falls_back_to_centre_in_single_cell_corridor(self):
        walkable = [[False, True, False] for _ in range(8)]
        grid = {"nx": 3, "ny": 8, "dx": 0.6, "dy": 0.6, "origin": [0.0, 0.0]}
        route = Navigation(walkable, grid, {"E1": [(1, 7)]}, {})
        position = np.array([0.9, 1.5], dtype=np.float32)
        goal = route.goal(position, lane_offset=0.9)
        self.assertAlmostEqual(float(goal[0]), 0.9, places=4)


class CrowdMotionTests(unittest.TestCase):
    def test_walkers_with_opposite_lane_preferences_do_not_collapse_to_one_line(self):
        route = straight_corridor()
        motion = CrowdMotion(ZeroModel(), {0: route}, radius=0.16)
        motion.admit("left", [1.2, 2.1], [0, 0], 0, 1.2)
        motion.admit("right", [1.2, 0.9], [0, 0], 0, 1.2)
        motion.lane_offsets = np.array([-0.5, 0.5], dtype=np.float32)
        for step in range(1, 11):
            motion.advance(0.08, step * 0.08)
        positions = motion.state[:, :2]
        self.assertGreater(abs(float(positions[0, 1] - positions[1, 1])), 0.3)


class InitialAgentTests(unittest.TestCase):
    def test_initial_positions_are_deterministic_and_off_cell_centres(self):
        raster = {
            "res": 0.6,
            "rho0": np.ones((4, 4), dtype=np.float32),
        }
        first = initial_agents(raster, 8, id_prefix="F1")
        second = initial_agents(raster, 8, id_prefix="F1")
        self.assertEqual(first, second)
        self.assertTrue(any(
            abs((agent["position_m"][0] / 0.6) % 1 - 0.5) > 1e-6
            or abs((agent["position_m"][1] / 0.6) % 1 - 0.5) > 1e-6
            for agent in first
        ))


if __name__ == "__main__":
    unittest.main()
