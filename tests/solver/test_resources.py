"""Execution budgets do not masquerade as model population/time restrictions."""
from copy import deepcopy
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

from packages.solver.resources import check_population_workspace, check_output_budget, check_analysis_workspace, ResourceBudgetExceeded
from packages.solver.trajectory import TrajectorySolver


class StationaryModel:
    model_sha256 = "a" * 64

    def predict(self, state, history, goals, speeds):
        return np.zeros((len(state), 2), dtype=np.float32)


def request(people=1, horizon=300):
    return SimpleNamespace(horizon_s=horizon, initial_agents=[
        {"agent_id": str(i), "position_m": [i + .5, .5], "velocity_mps": [0., 0.]} for i in range(people)],
        grid={"nx": people + 1, "ny": 1, "dx": 1., "dy": 1., "origin": [0., 0.]},
        walkable=[[True] * (people + 1)], exit_cells={"E1": [(people, 0)]}, exit_ids=("E1",), connections={},
        scene={"params": {"walk_speed": 1.3}}, result_id="test", scene_id="test", revision=1, input_hash="b" * 64, seed=0)


class ResourceTests(unittest.TestCase):
    def test_long_observation_with_remaining_people_is_a_complete_trace(self):
        # A forced blocked-step fixture tests observation semantics, not model accuracy.
        with patch("packages.solver.trajectory.CrowdMotion._accepted_step", side_effect=lambda route, start, *args, **kwargs: start):
            trace = TrajectorySolver(StationaryModel())(request())
        self.assertEqual(trace["frames"][-1]["time_s"], 300)
        self.assertEqual(len(trace["frames"][-1]["agents"]), 1)
        self.assertEqual(trace["exit_events"], [])
        self.assertEqual(len(trace["frames"]), 751)

    def test_above_old_population_limit_reaches_real_motion(self):
        req = request(121, .08)
        trace = TrajectorySolver(StationaryModel())(req)
        self.assertEqual(len(trace["frames"][0]["agents"]), 121)
        self.assertEqual(trace["frames"][-1]["time_s"], .08)

    def test_resource_budget_is_configurable_and_keeps_input(self):
        req = request(4, .4)
        before = deepcopy(req.__dict__)
        with patch.dict(os.environ, {"CROWDTURB_PAIR_WORKSPACE_MB": ".0001"}):
            with self.assertRaisesRegex(ResourceBudgetExceeded, "工作空间.*预算"):
                TrajectorySolver(StationaryModel())(req)
        self.assertEqual(req.__dict__, before)
        with patch.dict(os.environ, {"CROWDTURB_MAX_AGENT_RECORDS": "1"}):
            with self.assertRaisesRegex(ResourceBudgetExceeded, "存储预算"):
                check_output_budget(2, 1)
        with patch.dict(os.environ, {"CROWDTURB_ANALYSIS_WORKSPACE_MB": ".0001"}):
            with self.assertRaisesRegex(ResourceBudgetExceeded, "网格与保存帧数"):
                check_analysis_workspace(100, 100)
        check_population_workspace(501)

    def test_invalid_time_and_elapsed_budget_do_not_become_success(self):
        for horizon in (0, -1, float("nan"), float("inf")):
            with self.subTest(horizon=horizon), self.assertRaisesRegex(ValueError, "观察时长"):
                TrajectorySolver(StationaryModel())(request(horizon=horizon))
        with patch("packages.solver.trajectory.monotonic", side_effect=[0, 2]), patch.dict(os.environ, {"CROWDTURB_RUN_TIMEOUT_S": "1"}):
            with self.assertRaisesRegex(ResourceBudgetExceeded, "实际耗时预算"):
                TrajectorySolver(StationaryModel())(request())


if __name__ == "__main__":
    unittest.main()
