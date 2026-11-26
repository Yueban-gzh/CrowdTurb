import os
import unittest
from pathlib import Path

import numpy as np

from packages.solver.stddn import HISTORY_STEPS, StddnModel, step_inputs


def inputs(state):
    history = np.repeat(state[:, None], HISTORY_STEPS, axis=1)
    target = state[:, :2] + [10, 0]
    return state, history, target, np.full(len(state), 1.3)


class StepInputsTests(unittest.TestCase):
    def test_selects_nearest_visible_neighbors_in_stable_order(self):
        state = np.zeros((10, 6))
        state[0, 2] = 1
        state[1:, :2] = [[3, 0], [1, 0], [2, 0], [-1, 0], [4.1, 0], [1, 0], [4, 0], [3.5, 0], [3.8, 0]]
        batch = step_inputs(*inputs(state))
        np.testing.assert_array_equal(batch["neighbor_index"][0, 0], [2, 6, 3, 1, 8, 9])
        self.assertTrue(batch["neighbor_mask"][0, 0].all())
        self.assertFalse(batch["neighbor_mask"][0, 1:].any())

    def test_ignores_self_and_pads_small_groups(self):
        state = np.array([[0, 0, 1, 0, 0, 0], [4, 0, 1, 0, 0, 0]])
        batch = step_inputs(*inputs(state))
        np.testing.assert_array_equal(batch["neighbor_index"][0, 0], [1, 0, 0, 0, 0, 0])
        np.testing.assert_array_equal(batch["neighbor_mask"][0, 0], [True, False, False, False, False, False])
        self.assertFalse(batch["neighbor_mask"][0, 1].any())
        self.assertEqual(batch["history"].shape, (1, 2, 8, 6))
        self.assertEqual(batch["desired_speed"].shape, (1, 2, 1))
        self.assertEqual(batch["state"].dtype, np.float32)
        self.assertEqual(batch["neighbor_index"].dtype, np.int64)
        self.assertEqual(batch["neighbor_mask"].dtype, np.bool_)

    def test_rejects_wrong_shapes_and_nonfinite_values(self):
        state, history, target, speed = inputs(np.zeros((2, 6)))
        with self.assertRaisesRegex(ValueError, "shape"):
            step_inputs(state, history[:, :-1], target, speed)
        target[0, 0] = np.nan
        with self.assertRaisesRegex(ValueError, "finite"):
            step_inputs(state, history, target, speed)


@unittest.skipUnless(os.environ.get("CROWDTURB_STDDN_MODEL"), "requires an external STDDN model")
class StddnModelTests(unittest.TestCase):
    def test_real_model_handles_empty_and_varying_population_in_one_session(self):
        model = StddnModel(Path(os.environ["CROWDTURB_STDDN_MODEL"]))
        for count in (0, 1, 3, 8):
            with self.subTest(count=count):
                state = np.zeros((count, 6))
                state[:, 0] = np.arange(count) * 0.75
                state[:, 2] = 1
                output = model.predict(*inputs(state))
                self.assertEqual(output.shape, (count, 2))
                self.assertTrue(np.isfinite(output).all())
                if count:
                    self.assertTrue(np.any(output != 0))
