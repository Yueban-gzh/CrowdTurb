import json
from pathlib import Path
import unittest

from jsonschema import Draft202012Validator

from packages.analysis.crowdturb_analysis.diagnostics import crowd_diagnostics, nearby_cells


class CrowdDiagnosticsTests(unittest.TestCase):
    def test_queue_uses_shared_gate_and_clips_at_exit_and_horizon(self):
        layout = {"floors": [{"geometry": {}}, {"geometry": {}}]}
        scene = {"grid": {"origin": [0, 0], "dx": 1, "dy": 1}, "walkable": [[True] * 6] * 2,
                 "building": {"floors": [{"row": 0, "rows": 2}, {"row": 4, "rows": 2}],
                              "stair": {"row": 3, "rows": 1, "left_m": 5, "right_m": 6, "lower_y_m": 0.5, "upper_y_m": 0.5}},
                 "exits": [{"exit_id": "E", "cells": [[0, 0]]}]}
        agents = [{"agent_id": name, "position_m": [x, 0.5], "velocity_mps": [0, 0]}
                  for name, x in (("A", 0.4), ("B", 0.8), ("alone", 3.8))]
        trace = {"input_hash": "1" * 64, "exit_events": [{"agent_id": "A", "time_s": 2.5}],
                 "frames": [{"time_s": t, "agents": agents if t < 3 else agents[1:]} for t in range(4)]}
        result = crowd_diagnostics(trace, scene, layout)
        schema = Path(__file__).resolve().parents[3] / "contracts/crowd-diagnostics.schema.json"
        Draft202012Validator(json.loads(schema.read_text(encoding="utf-8"))).validate(result)
        people = {row["agent_id"]: row for row in result["people"]}
        self.assertEqual(people["A"]["waiting_s"], 2.5)
        self.assertFalse(people["A"]["wait_at_end"])
        self.assertEqual(people["B"]["waiting_s"], 2.5)
        self.assertFalse(people["B"]["wait_at_end"])
        self.assertEqual(people["alone"]["slow_s"], 0)
        gate = next(region for region in result["regions"] if region["area"] == "出口 E")
        self.assertEqual((gate["visitors"], gate["peak_queue"], gate["waiting_s"]), (2, 2, 5))
        self.assertAlmostEqual(gate["mean_density"], 5.5 / (3 * gate["area_m2"]))
        trace["frames"][-1]["agents"] = agents
        trace["exit_events"] = []
        observed = crowd_diagnostics(trace, scene, layout)["people"][0]
        self.assertEqual(observed["waiting_s"], 3)
        self.assertTrue(observed["wait_at_end"])

    def test_gate_region_cannot_cross_blocked_cells(self):
        cells = {(0, 0), (0, 1), (1, 1), (2, 1), (2, 0)}
        self.assertEqual(nearby_cells({(0, 0)}, cells, 1, 1), {(0, 0): 0, (0, 1): 1, (1, 1): 2})
