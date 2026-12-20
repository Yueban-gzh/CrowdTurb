"""Single-batch recommendations from comparable fixed-population results."""

from dataclasses import dataclass
from math import inf


LEGACY_COMPARISON = "crowdturb-building-comparison-1"
BUILDING_COMPARISON = "crowdturb-building-comparison-2"
COMPLETION_MARGIN_S = 1.0
EPS = 1e-9


def completion_times(views):
    """Read explicit exits; omit an inconsistent trace instead of treating it as unfinished."""
    times = {}
    for key, view in views.items():
        trace = view["trajectory"]
        frames, events = trace.get("frames"), trace.get("exit_events")
        if trace.get("population_mode") != "fixed_closed" or not frames or not isinstance(events, list):
            continue
        initial = len(frames[0]["agents"])
        if len(events) + len(frames[-1]["agents"]) == initial:
            times[key] = max(event["time_s"] for event in events) if events and len(events) == initial else None
    return times


@dataclass(frozen=True)
class Objectives:
    remaining: int
    congestion: float
    completion: float | None

    def differences(self, other):
        time = (self.completion - other.completion
                if self.completion is not None and other.completion is not None else 0)
        return self.remaining - other.remaining, self.congestion - other.congestion, time


def leaders(plans, metric, margin):
    values = {key: getattr(plan, metric) for key, plan in plans.items()}
    best = min((value for value in values.values() if value is not None), default=inf)
    limit = best + margin + EPS
    if not any((inf if value is None else value) > limit for value in values.values()):
        return []
    return [key for key, value in values.items() if value is not None and value <= limit]


def outcome(plan, baseline):
    remaining, congestion, time = plan.differences(baseline)
    better = remaining < 0 or congestion < -EPS or time < -COMPLETION_MARGIN_S - EPS
    worse = remaining > 0 or congestion > EPS or time > COMPLETION_MARGIN_S + EPS
    return "tradeoff" if better and worse else "worsened" if worse else "improved" if better else "unchanged"


def dominates(plan, other):
    remaining, congestion, time = plan.differences(other)
    # Keep both alternatives when one gives up any time for a gain elsewhere.
    return (remaining <= 0 and congestion <= EPS and time <= EPS
            and (remaining < 0 or congestion < -EPS or time < -COMPLETION_MARGIN_S - EPS))


def recommend(views, baseline_metrics, candidates):
    times = completion_times(views)
    measured = {"baseline": baseline_metrics, **{row["candidate_id"]: row["metrics"]
                                                for row in candidates if row.get("metrics") is not None}}
    if not measured.keys() <= times.keys():
        raise ValueError("比较记录缺少有效的人员离场事件。")
    plans = {key: Objectives(metrics["remaining_at_end"]["value"], metrics["congestion_area_time"]["value"],
                             times[key]) for key, metrics in measured.items()}
    outcomes = {key: outcome(plan, plans["baseline"]) for key, plan in plans.items() if key != "baseline"}
    qualified = {key: plans[key] for key, state in outcomes.items() if state == "improved"}
    # A stable key order matters when the archive is written with sorted JSON keys.
    preferred = sorted(key for key, plan in qualified.items()
                       if not any(dominates(other, plan) for rival, other in qualified.items() if rival != key))
    return {
        "time_margin_s": COMPLETION_MARGIN_S,
        "completion_s": {key: plan.completion for key, plan in plans.items()},
        "outcomes": outcomes,
        "preferred": preferred,
        "fewest_remaining": sorted(leaders(plans, "remaining", 0)),
        "fastest": sorted(leaders(plans, "completion", COMPLETION_MARGIN_S)),
        "lowest_congestion": sorted(leaders(plans, "congestion", 0)),
    }


def upgrade_comparison(comparison, views):
    """Use today's rule in a fresh export of a saved v1 run, without modifying the source."""
    recommendation = recommend(views, comparison["baseline_metrics"], comparison["candidates"])
    rows = []
    for original in comparison["candidates"]:
        row = {key: value for key, value in original.items() if key != "rank"}
        if row.get("metrics") is not None:
            row["status"] = recommendation["outcomes"][row["candidate_id"]]
        rows.append(row)
    return {**comparison, "format": BUILDING_COMPARISON, "recommendation": recommendation, "candidates": rows}
