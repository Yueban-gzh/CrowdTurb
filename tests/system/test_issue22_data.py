"""Check the original Issue #22 JSON export in memory, without ONNX or a service.

Set CROWDTURB_ISSUE22_ZIP to building-910-issue-22-json.zip and run
python -m unittest discover -s tests/system -p test_issue22_data.py -v
"""

from collections import Counter
from copy import deepcopy
import json
import math
import os
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps/web/scene-config/python"))
from passages import passage_banks
from scene_io import rasterize
from packages.analysis.crowdturb_analysis import analyze
from packages.analysis.crowdturb_analysis.comparison import comparability_errors
from packages.analysis.crowdturb_analysis.stationary import stationary_tail
from packages.solver.population import agent_radius


def samples(trace):
    grid = trace["grid"]
    ox, oy = grid["origin"]
    for frame in trace["frames"]:
        for agent in frame["agents"]:
            x, y = agent["position_m"]
            cell = math.floor((x - ox) / grid["dx"]), math.floor((y - oy) / grid["dy"])
            yield frame["time_s"], agent["agent_id"], x, y, cell


@unittest.skipUnless(os.environ.get("CROWDTURB_ISSUE22_ZIP"), "set CROWDTURB_ISSUE22_ZIP to the original JSON export")
class Issue22DataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with ZipFile(os.environ["CROWDTURB_ISSUE22_ZIP"]) as archive:
            cls.base = json.loads(archive.read("baseline-V6.building.json"))
            cls.wide = json.loads(archive.read("p1-candidate-V11.building.json"))
            cls.before = json.loads(archive.read("baseline-V6.trajectory.json"))
            cls.after = json.loads(archive.read("p1-candidate-V11.trajectory.json"))
            cls.recorded_hits = json.loads(archive.read("baseline-V6.p1-bank-hits.json"))
            cls.recorded_tail = json.loads(archive.read("baseline-V6.tail-66-100s.json"))

    def test_only_p1_width_changes_and_nine_cells_open(self):
        self.assertEqual((self.base["meta"]["revision"], self.wide["meta"]["revision"]), (6, 11))
        expected = deepcopy(self.base)
        expected["meta"].update(name=self.wide["meta"]["name"], revision=11)
        floor = expected["floors"][0]
        p1, = floor["geometry"]["passages"]
        self.assertEqual((p1["id"], p1["width"], p1["envelope_width"], p1["length"]), ("P1", 1.2, 2, 6))
        p1["width"] = 2
        self.assertEqual(passage_banks(p1), [])
        self.assertTrue(expected == self.wide, "Other layout or crowd changes in V11")
        exit1, = floor["exits"]
        self.assertEqual((exit1["id"], exit1["side"], exit1["offset"], exit1["width"]), ("E1", "W", 15, 2))

        for scene, trace, count in ((self.base, self.before, 3766), (self.wide, self.after, 3775)):
            lower = rasterize(scene["floors"][0])["walkable"]
            self.assertEqual(lower.sum(), count)
            np.testing.assert_array_equal(lower, trace["walkable"][:len(lower)])
        delta = np.array(self.after["walkable"], dtype=int) - np.array(self.before["walkable"], dtype=int)
        changed = {(int(x), int(y)): int(delta[y, x]) for y, x in np.argwhere(delta)}
        self.assertEqual(changed, {(9, y): 1 for y in range(18, 27)})
        users = {aid for _, aid, _, _, cell in samples(self.after) if cell in changed}
        remaining = {a["agent_id"] for a in self.before["frames"][-1]["agents"]}
        self.assertEqual((len(users), len(users & remaining)), (198, 128))

    def test_fixed_population_and_reconstructed_metrics(self):
        self.assertEqual(comparability_errors(self.before, self.after), [])
        self.assertTrue(self.before["frames"][0] == self.after["frames"][0])
        self.assertNotEqual(self.before["input_hash"], self.after["input_hash"])
        threshold = self.base["floors"][0]["params"]["jam_density"]
        self.assertEqual(threshold, 1.5)
        for trace, exited, left, last_exit, congestion in (
            (self.before, 108, 192, 65.68, 4103.568), (self.after, 300, 0, 75.2, 3101.76)
        ):
            with self.subTest(view=trace["result_id"]):
                self.assertEqual(trace["source"], "stddn")
                self.assertEqual(len(trace["frames"][0]["agents"]), 300)
                self.assertEqual((len(trace["frames"]), trace["frames"][-1]["time_s"]), (251, 100))
                self.assertEqual({e["exit_id"] for e in trace["exit_events"]}, {"E1"})
                self.assertAlmostEqual(max(e["time_s"] for e in trace["exit_events"]), last_exit)
                _, analysis = analyze(trace, threshold, "楼层和楼梯的格子密度，阈值取自一楼场景参数", include_field=False)
                metrics = analysis["metrics"]
                self.assertEqual(metrics["remaining_at_end"]["value"], left)
                self.assertEqual(metrics["exited_people"]["value"], exited)
                self.assertAlmostEqual(metrics["congestion_area_time"]["value"], congestion, delta=1e-9)

    def test_saved_centres_inside_solid_banks_do_not_identify_the_stalled_group(self):
        banks = passage_banks(self.base["floors"][0]["geometry"]["passages"][0])
        hits = []
        # The historical report uses strict interior point tests, not body footprints or interpolated steps.
        for time, aid, x, y, cell in samples(self.before):
            for i, bank in enumerate(banks):
                if bank["x"] < x < bank["x"] + bank["w"] and bank["y"] < y < bank["y"] + bank["h"]:
                    hits.append({"time_s": time, "agent_id": aid, "position_m": [x, y],
                                 "bank_index": i, "cell_ix_iy": list(cell)})
        ids = {h["agent_id"] for h in hits}
        self.assertEqual((len(ids), len(hits)), (63, 125))
        self.assertEqual(Counter(h["bank_index"] for h in hits), {0: 48, 1: 77})
        # Characterize the original defect. These centres intersect the continuous banks
        # even though A's cell-centre mask permits every sampled location in C's trace.
        by_cell = Counter(tuple(h["cell_ix_iy"]) for h in hits)
        self.assertEqual(by_cell, {(9, 27): 48, (11, 27): 13, (12, 27): 51, (11, 26): 5, (12, 26): 8})
        self.assertTrue(all(self.before["walkable"][iy][ix] for ix, iy in by_cell))
        self.assertEqual((hits[0]["time_s"], hits[-1]["time_s"]), (14, 59.2))
        self.assertTrue(hits == self.recorded_hits["hits"], "Exported bank hits differ from the trajectory")
        self.assertTrue(ids <= {e["agent_id"] for e in self.before["exit_events"]})
        self.assertTrue(ids.isdisjoint(a["agent_id"] for a in self.before["frames"][-1]["agents"]))

    def test_last_86_frames_and_stationary_people(self):
        frames = [f for f in self.before["frames"] if 66 <= f["time_s"] <= 100]
        self.assertEqual(len(frames), 86)
        self.assertTrue(frames == self.recorded_tail["frames"], "Tail excerpt differs from full trajectory")
        self.assertEqual(self.recorded_tail["exit_events_in_period"], [])
        self.assertTrue(all(f["agents"] == frames[0]["agents"] for f in frames))
        self.assertTrue(all(a["velocity_mps"] == [0, 0] for a in frames[0]["agents"]))
        baseline = stationary_tail(self.before, min_duration_s=20)
        self.assertEqual((baseline["remaining"], baseline["stationary"], len(baseline["cells"])), (192, 192, 83))
        self.assertAlmostEqual(min(p["observed_duration_s"] for p in baseline["people"]), 60.8)
        self.assertAlmostEqual(baseline["longest_observed_duration_s"], 99.2)
        self.assertEqual(stationary_tail(self.after, min_duration_s=20)["stationary"], 0)

    def test_sampled_pair_spacing(self):
        # C's numerical spacing, with float32 tolerance. No inference between saved frames.
        for trace in (self.before, self.after):
            spacing = 2 * agent_radius(trace["grid"]["dx"], trace["grid"]["dy"])
            for frame in trace["frames"]:
                if len(frame["agents"]) < 2:
                    continue
                points = np.array([a["position_m"] for a in frame["agents"]])
                i, j = np.triu_indices(len(points), k=1)
                distances = np.linalg.norm(points[i] - points[j], axis=1)
                self.assertGreaterEqual(distances.min(), spacing - 1e-6, (trace["result_id"], frame["time_s"]))
