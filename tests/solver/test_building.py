import os
import unittest
from copy import deepcopy
from pathlib import Path

import numpy as np

from packages.solver.building import DEFAULT_BUILDING, FLOOR_HEIGHT, BuildingSimulation, parse_building
from packages.solver.stddn import StddnModel


class StraightLineModel:
    def predict(self, state, history, goals, speeds):
        delta = np.asarray(goals, dtype=np.float32) - state[:, :2]
        distance = np.linalg.norm(delta, axis=1, keepdims=True)
        target_velocity = delta / np.maximum(distance, 1e-6) * speeds[:, None]
        return (target_velocity - state[:, 2:4]) / 0.5


class BuildingTests(unittest.TestCase):
    def test_pause_live_edit_and_reset_keep_the_expected_state(self):
        simulation = BuildingSimulation(StraightLineModel(), parse_building(DEFAULT_BUILDING))
        started = simulation.frame({"running": True, "rates": [1, 1]})
        self.assertEqual(started["counts"], [1, 1, 0])
        self.assertEqual(simulation.frame({})["i"], 1)

        obstructed = deepcopy(DEFAULT_BUILDING)
        person = started["p"][0]
        obstructed["floors"][0]["objects"].append({
            "id": "inside-floor", "kind": "block", "x": person[1] + 0.45, "z": person[3],
            "w": 0.6, "d": 0.6, "h": 1, "yaw": 0,
        })
        self.assertTrue(simulation.frame({"scene": obstructed})["warning"])
        updated = deepcopy(DEFAULT_BUILDING)
        updated["stair"]["up_speed"] = 1.1
        changed = simulation.frame({"scene": updated})
        self.assertEqual(changed["p"], started["p"])
        self.assertEqual(changed["scene"]["stair"]["up_speed"], 1.1)

        reset = simulation.frame({"reset": True, "scene_meta": True})
        self.assertEqual(reset["i"], 0)
        self.assertEqual(reset["counts"], [0, 0, 0])
        self.assertEqual(reset["scene"], changed["scene"])

    def test_invalid_stair_is_rejected_before_replacing_layout(self):
        simulation = BuildingSimulation(StraightLineModel(), parse_building(DEFAULT_BUILDING))
        scene = deepcopy(DEFAULT_BUILDING)
        scene["stair"]["upper"][1] += 2
        result = simulation.frame({"scene": scene, "running": True, "reset": True})
        self.assertTrue(result["warning"])
        self.assertFalse(result["reset"])
        self.assertEqual(result["i"], 0)
        self.assertEqual(result["scene"], DEFAULT_BUILDING)

    def assert_bidirectional_trip(self, model):
        simulation = BuildingSimulation(model, parse_building(DEFAULT_BUILDING))
        frame = simulation.frame({"running": True, "rates": [1, 1]})
        seen_on_stairs = set()
        for _ in range(1100):
            frame = simulation.frame({"running": True, "rates": [0, 0]})
            self.assertEqual(frame["spawned"] - frame["exited"], sum(frame["counts"]))
            self.assertEqual(len({person[0] for person in frame["p"]}), sum(frame["counts"]))
            seen_on_stairs.update(person[5] for person in frame["p"]
                                  if person[4] == 2 and 0 < person[2] < FLOOR_HEIGHT)
            if frame["exited"] == 2:
                break
        self.assertEqual(seen_on_stairs, {-1, 1})
        self.assertEqual(frame["crossed"], [1, 1])
        self.assertEqual(frame["exited"], 2)

    def test_both_floors_board_the_stair_and_exit_on_the_other_floor(self):
        self.assert_bidirectional_trip(StraightLineModel())

    @unittest.skipUnless(os.environ.get("CROWDTURB_STDDN_MODEL"), "requires an external STDDN model")
    def test_real_stddn_crosses_the_building_in_both_directions(self):
        self.assert_bidirectional_trip(StddnModel(Path(os.environ["CROWDTURB_STDDN_MODEL"])))
