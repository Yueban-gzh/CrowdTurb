"""Initial placement checks: no silent person loss, overlap, or wall placement."""
import math
import unittest
import numpy as np

from packages.solver.population import agent_radius, place_initial_agents, validate_initial_agents


class InitialPopulationTests(unittest.TestCase):
    def test_one_cell_can_hold_several_separated_points_without_arbitrary_cell_minimum(self):
        raster = {"rho0": np.array([[4.0]]), "res": 1.0, "walkable": [[True]]}
        agents = place_initial_agents(raster, 4)
        self.assertEqual(len(agents), 4)
        self.assertEqual(agents, place_initial_agents(raster, 4))
        self.assertGreaterEqual(min(math.dist(a["position_m"], b["position_m"]) for i, a in enumerate(agents) for b in agents[i+1:]), .32 - 1e-7)

    def test_dense_cell_fails_without_dropping_or_overlapping_people(self):
        with self.assertRaisesRegex(ValueError, "无法.*20.*不会自动减人"):
            place_initial_agents({"rho0": [[20.0]], "res": 1.0, "walkable": [[True]]}, 20)

    def test_blocked_cells_and_continuous_geometry_are_respected(self):
        raster = {"rho0": [[1, 1], [1, 1]], "res": 1.0, "walkable": [[True, False], [True, True]],
                  "point_permitted": lambda p, r: p[0] < .8}
        agents = place_initial_agents(raster, 4)
        self.assertTrue(all(a["position_m"][0] < .8 for a in agents))
        grid = {"dx": 1, "dy": 1, "origin": [0, 0]}
        validate_initial_agents(agents, raster["walkable"], grid)
        with self.assertRaisesRegex(ValueError, "间距不足"):
            validate_initial_agents([agents[0], {**agents[0], "agent_id": "overlap"}], raster["walkable"], grid)

    def test_frozen_person_cannot_be_covered_or_disconnected(self):
        grid = {"dx": 1, "dy": 1, "origin": [0, 0]}
        person = {"agent_id": "F1-0", "position_m": [.5, .5], "velocity_mps": [0, 0]}
        with self.assertRaisesRegex(ValueError, "障碍或边界冲突"):
            validate_initial_agents([person], [[False]], grid)
        with self.assertRaisesRegex(ValueError, "无法到达"):
            validate_initial_agents([person], [[True]], grid, reachable={})

    def test_invalid_population_does_not_become_fractional_agents(self):
        for people in [True, 1.5, -1]:
            with self.subTest(people=people), self.assertRaises(ValueError):
                place_initial_agents({"rho0": [[1]], "res": 1}, people)


if __name__ == "__main__":
    unittest.main()
