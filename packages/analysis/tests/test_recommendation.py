"""Hand-calculated comparisons for the shared backend recommendation."""

import json
from pathlib import Path
import unittest

from packages.analysis.crowdturb_analysis.recommendation import recommend


def metrics(remaining, congestion):
    return {"remaining_at_end": {"value": remaining}, "congestion_area_time": {"value": congestion}}


def example(remaining, completion, congestion):
    # Use ten initial agents. Earlier events share a timestamp for these small hand checks.
    return metrics(remaining, congestion), {"trajectory": {
        "population_mode": "fixed_closed",
        "frames": [{"agents": [None] * 10}, {"agents": [None] * remaining}],
        "exit_events": [{"time_s": completion if completion is not None else 1}] * (10 - remaining),
    }}


def assess(**plans):
    measured = {key: example(*plan) for key, plan in plans.items()}
    return recommend({key: view for key, (_, view) in measured.items()}, measured["baseline"][0], [
        {"candidate_id": key, "metrics": metric} for key, (metric, _) in measured.items() if key != "baseline"
    ] + [{"candidate_id": "unrun", "metrics": None}])


class BuildingRecommendationTests(unittest.TestCase):
    def test_fastest_and_recommended_can_differ(self):
        expected = Path(__file__).resolve().parents[3] / "examples/building-recommendation.mock.json"
        result = assess(baseline=(0, 50, 100), S0001=(0, 50.5, 70), S0002=(0, 45, 110))
        self.assertEqual(result, json.loads(expected.read_bytes()))

    def test_retains_tradeoffs_and_time_ties_between_candidates(self):
        result = assess(baseline=(0, 90, 100), balanced=(0, 80, 70), quick=(0, 75, 90),
                        tied=(0, 76, 90), dominated=(0, 85, 75))
        self.assertEqual(result["preferred"], ["balanced", "quick", "tied"])
        self.assertEqual(result["fastest"], ["quick", "tied"])
        self.assertEqual(result["lowest_congestion"], ["balanced"])

    def test_short_window_does_not_invent_completion_times(self):
        result = assess(baseline=(8, None, 30), fewer=(3, None, 22), quickest=(0, 40, 45))
        self.assertEqual(result["preferred"], ["fewer"])
        self.assertEqual(result["outcomes"]["quickest"], "tradeoff")
        self.assertEqual(result["fewest_remaining"], ["quickest"])
        self.assertEqual(result["completion_s"], {"baseline": None, "fewer": None, "quickest": 40})

    def test_one_second_is_inclusive(self):
        result = assess(baseline=(0, 50, 100), exact=(0, 51, 70), slower=(0, 51.01, 60))
        self.assertEqual(result["outcomes"], {"exact": "improved", "slower": "tradeoff"})
        self.assertEqual(result["preferred"], ["exact"])
