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
    def test_float32_centre_stays_on_free_side_of_passage_boundary(self):
        grid = {"dx": .6, "dy": .6, "origin": [0, 0]}
        nav = Navigation([[True] * 12 for _ in range(4)], grid, {"E": [(8, 3)]}, {},
                         [(5.5, 0, 5.7, 2.1)])
        point = np.array([5.82835, 1.5964], dtype=np.float32)
        self.assertGreaterEqual(float(nav.center((9, 2))[0]), 5.7)
        self.assertIn(nav.cell(point), nav.next_cell)
        self.assertTrue(nav.permits(point, nav.goal(point)))
        self.assertFalse(nav.permits(point, np.array([5.69999, 1.6])))

    def test_bank_corner_lookahead_stays_visible_from_off_centre_position(self):
        grid = {"dx": .6, "dy": .6, "origin": [0, 0]}
        nav = Navigation([[True] * 15 for _ in range(30)], grid, {"E": [(0, 27)]}, {},
                         [(7.1, 10.5, 7.5, 16.5)])
        # Both ends are free but the long, shallow segment cuts through the bank.
        point = np.array([7.88, 16.27], dtype=np.float32)
        self.assertFalse(nav.permits(point, nav.center((5, 27))))
        aim = nav.goal(point)
        self.assertTrue(nav.permits(point, aim))
        self.assertLess(aim[0], point[0])

        # A clear bend should lead past the turn, without aiming back into the queue.
        nav = Navigation([[True] * 3 for _ in range(3)], grid, {"E": [(0, 0)]}, {},
                         [(1.6, 1.6, 1.7, 1.7)])
        point = nav.center((1, 1))
        np.testing.assert_array_equal(nav.goal(point, .3), nav.center((0, 0)))

    def test_walkers_recover_on_both_inside_edges_of_subcell_banks(self):
        grid = {"dx": .6, "dy": .6, "origin": [0, 0]}
        walkable = [[True] * 9 for _ in range(10)]
        banks = [(0.9, 1.2, 1.15, 4.8), (3.65, 1.2, 3.9, 4.8)]
        nav = Navigation(walkable, grid, {"E": [(4, 0)]}, {}, banks)
        legacy = Navigation(walkable, grid, {"E": [(4, 0)]}, {}, banks, recover_blocked_center=False)
        for x, target_x in ((1.1502, 1.5), (3.6498, 3.3)):
            with self.subTest(x=x):
                start = np.array([x, 3.3], dtype=np.float32)
                cell = nav.cell(start)
                center = nav.center(cell)
                self.assertFalse(nav.permits(start, center))
                self.assertFalse(nav.permits(start, nav.center(nav.next_cell[cell])))
                np.testing.assert_array_equal(legacy.goal(start), center)
                goal = nav.goal(start)
                np.testing.assert_allclose(goal, [target_x, 3.3])
                self.assertTrue(nav.permits(start, goal))
                motion = CrowdMotion(ZeroModel(), {0: nav}, radius=0.16)
                motion.admit("walker", start, [0, 0], 0, 1.2)
                motion.advance(.08, .08)
                end = motion.state[0, :2]
                self.assertTrue(nav.permits(start, end))
                self.assertLess(abs(end[0] - target_x), abs(start[0] - target_x))

    def test_blocked_or_out_of_grid_destination_never_seeds_a_route(self):
        for target in ((1, 0), (-1, 0), (0, 1)):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, "E1.*不可通行"):
                Navigation([[True, False]], {"dx": .5, "dy": .5, "origin": [0, 0]},
                           {"E1": [(0, 0), target]}, {})

    def test_subcell_hole_rejects_crossing_but_allows_a_tangent_and_detour(self):
        grid = {"dx": 1, "dy": 1, "origin": [0, 0]}
        nav = Navigation([[True] * 3 for _ in range(2)], grid, {"E": [(2, 0)]}, {},
                         [(1.02, 0, 1.04, .75)])
        self.assertEqual(nav.next_cell[0, 0], (0, 1))
        self.assertFalse(nav.permits(np.array([.99, .5]), np.array([1.06, .5])))
        self.assertFalse(nav.permits(np.array([1.06, .5]), np.array([.99, .5])))
        self.assertFalse(nav.permits(np.array([.99, .5]), np.array([1.03, .5])))
        self.assertTrue(nav.permits(np.array([.99, .75]), np.array([1.06, .75])))
        with self.assertRaisesRegex(ValueError, "开洞"):
            CrowdMotion(ZeroModel(), {0: nav}, .15).admit("invalid", [1.03, .5], [0, 0], 0, 1.2)

    def test_floor_transfer_does_not_interpolate_through_unrelated_space(self):
        grid = {"dx": 1, "dy": 1, "origin": [0, 0]}
        connections = {(0, 0): (0, 2), (0, 2): (0, 0)}
        nav = Navigation([[True], [False], [True]], grid, {"E": [(0, 0)]}, connections, [(0, 1, 1, 2)])
        self.assertEqual(nav.next_cell[0, 2], (0, 0))
        np.testing.assert_allclose(nav.transition(np.array([.5, 2.5])), [.5, .5])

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
    def test_910_corner_recovery_waits_and_respects_neighbors(self):
        # Four positions from the shifted Building 910 queue, in metres.
        grid = {"dx": .6, "dy": .6, "origin": [0, 0]}
        route = Navigation([[True] * 15 for _ in range(30)], grid, {"E": [(0, 27)]}, {},
                           [(5.5, 10.5, 5.9, 16.5), (7.1, 10.5, 7.5, 16.5)])
        start = np.array([6.3751893, 16.640572], dtype=np.float32)
        neighbors = np.array([[6.364623, 16.286936], [6.102900, 16.471268],
                              [6.620457, 16.847971]], dtype=np.float32)
        goal = np.array([1.5, 16.727], dtype=np.float32)
        results = []
        for _ in range(2):
            motion = CrowdMotion(ZeroModel(), {0: route}, .16, recovery_seed=0)
            args = (route, start, goal, .0983, neighbors)
            np.testing.assert_array_equal(motion._accepted_step(route, start, start, goal, .0983, neighbors), start)
            for time in (28., 29.4):
                np.testing.assert_array_equal(motion._recover("F1-0232", time, *args), start)
            end = motion._recover("F1-0232", 31.1, *args)
            self.assertGreater(np.linalg.norm(end - start), .001)
            self.assertTrue(route.permits(start, end))
            self.assertGreaterEqual(np.linalg.norm(neighbors - end, axis=1).min(), .32)
            results.append(end)
        np.testing.assert_array_equal(*results)

    def test_recovery_cannot_force_a_step_through_a_closed_queue(self):
        route = straight_corridor()
        motion = CrowdMotion(ZeroModel(), {0: route}, .16, recovery_seed=7)
        start = np.array([1.2, 1.5], dtype=np.float32)
        neighbors = start + np.array([[.32, 0], [-.32, 0], [0, .32], [0, -.32]], dtype=np.float32)
        for time in (0., 4., 8.):
            end = motion._recover("A", time, route, start, start + [1., 0.], .096, neighbors)
            np.testing.assert_array_equal(end, start)

    def test_advance_only_retries_a_continuously_blocked_fixed_agent(self):
        class BlockNormalSteps(CrowdMotion):
            def _accepted_step(self, route, start, proposed, goal, step_limit, neighbors, **kwargs):
                if "rotations" not in kwargs:
                    return start
                return super()._accepted_step(route, start, proposed, goal, step_limit, neighbors, **kwargs)

        for seed in (None, 0):
            with self.subTest(seed=seed):
                motion = BlockNormalSteps(ZeroModel(), {0: straight_corridor()}, .16, recovery_seed=seed)
                motion.admit("agent", [1.2, 1.5], [0, 0], 0, 1.2)
                start = motion.state[0, :2].copy()
                moved_at = None
                for tick in range(1, 42):
                    motion.advance(.08, tick * .08)
                    if not np.array_equal(motion.state[0, :2], start):
                        moved_at = (tick - 1) * .08
                        break
                if seed is None:
                    self.assertIsNone(moved_at)
                else:
                    self.assertIsNotNone(moved_at)
                    self.assertTrue(1.5 <= moved_at <= 3.08)
                self.assertEqual(motion.blocked_since, {})

    def test_blocked_timer_resets_after_normal_motion(self):
        route = straight_corridor()
        motion = CrowdMotion(ZeroModel(), {0: route}, .16, recovery_seed=0)
        motion.admit("A", [1.2, 1.5], [0, 0], 0, 1.2)
        motion.blocked_since["A"] = 0
        motion.advance(.08, 4.)
        self.assertNotIn("A", motion.blocked_since)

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
