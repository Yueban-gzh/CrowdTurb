"""Offline measurement study on immutable real trajectories; never calls C.

The threshold grid diagnoses the existing cell quantization. It is not a set of
approved safety limits. Existing product eligibility and ranking are unchanged.
"""
import argparse
from copy import deepcopy
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
import platform
import sys
from time import perf_counter

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/analysis"))
from crowdturb_analysis.core import validate_trajectory
from crowdturb_analysis.density import aggregate, estimator_config
from crowdturb_analysis.comparison import comparability_errors

THRESHOLDS = [1.5, 2.5, 3.0, 4.0, 5.5, 6.0]
CONFIGS = {"cell": estimator_config(), **{
    f"gaussian-{h:g}": estimator_config("gaussian_visible", h) for h in (0.6, 1.2, 1.8)}}
TOLERANCE = 1e-9


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def digest(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def write(path, value):
    path.write_bytes(encoded(value))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sources():
    paths = [Path(__file__), *(ROOT / "packages/analysis/crowdturb_analysis").glob("*.py")]
    return {p.relative_to(ROOT).as_posix(): sha(p) for p in sorted(paths)}


def timing(trace):
    n = len(trace["frames"][0]["agents"])
    exits = sorted(e["time_s"] for e in trace["exit_events"])
    def quantile(fraction):
        k = math.ceil(n * fraction)
        return exits[k - 1] if k and len(exits) >= k else None
    return {"initial_people": n, "remaining_people": len(trace["frames"][-1]["agents"]),
            "completion_s": max(exits) if n and len(exits) == n else None,
            "t90_s": quantile(.9), "t95_s": quantile(.95)}


def regions(geometry, mask):
    result = {}
    for i, floor in enumerate(geometry["building"]["floors"]):
        value = np.zeros_like(mask)
        value[floor["row"]:floor["row"] + floor["rows"]] = mask[floor["row"]:floor["row"] + floor["rows"]]
        result[f"floor-{i + 1}"] = value
    stair = geometry["building"]["stair"]
    value = np.zeros_like(mask)
    value[stair["row"]:stair["row"] + stair["rows"]] = mask[stair["row"]:stair["row"] + stair["rows"]]
    result["stair"] = value
    coverage = np.sum(list(result.values()), axis=0)
    if not np.array_equal(coverage, mask.astype(int)):
        raise ValueError("Spatial partitions must cover every walkable cell exactly once")
    return result


def summarize(volume, times, area, partitions, threshold):
    dt = np.diff(times)
    active = volume > threshold
    cell_count = active.sum(axis=(1, 2))
    integral = float(np.dot(cell_count[:-1] * area, dt))
    parts = {name: float(np.dot(active[:-1, mask].sum(axis=1) * area, dt))
             for name, mask in partitions.items()}
    if not math.isclose(sum(parts.values()), integral, rel_tol=0, abs_tol=TOLERANCE):
        raise ValueError("Spatial congestion contributions do not add to the total")
    starts = active[0].sum() + np.count_nonzero(active[1:] & ~active[:-1])
    return {"congestion_area_time": integral, "region_contributions": parts,
            "hotspot_intervals": int(starts), "peak_density": float(volume.max())}


def compare_case(case, measurements, traces, config, threshold):
    """Research reproduction of the existing two-objective rule, with its tolerance."""
    baseline = case["views"]["baseline"]
    base = measurements[baseline][config][str(threshold)]["congestion_area_time"]
    rows, eligible = [], []
    for plan in case["candidates"]:
        cid = plan["candidate_id"]
        row = {"candidate_id": cid, "status": plan["status"], "rank": None,
               "congestion_area_time": None, "delta": None, "timing_tradeoff": None}
        if cid in case["views"] and plan["metrics"] is not None:
            candidate = case["views"][cid]
            value = measurements[candidate][config][str(threshold)]["congestion_area_time"]
            delta = value - base
            dn = traces[candidate]["timing"]["remaining_people"] - traces[baseline]["timing"]["remaining_people"]
            better, worse = any(d < -TOLERANCE for d in (dn, delta)), any(d > TOLERANCE for d in (dn, delta))
            status = "tradeoff" if better and worse else "worsened" if worse else "improved" if better else "unchanged"
            ta, tb = traces[baseline]["timing"]["completion_s"], traces[candidate]["timing"]["completion_s"]
            row.update(status=status, congestion_area_time=value, delta=delta,
                       timing_tradeoff=bool((tb - ta) * delta < 0) if ta is not None and tb is not None else None)
            if status == "improved":
                eligible.append((traces[candidate]["timing"]["remaining_people"], value, cid))
        rows.append(row)
    eligible.sort()
    for index, (_, _, cid) in enumerate(eligible, 1):
        next(r for r in rows if r["candidate_id"] == cid)["rank"] = index
    return {"baseline_congestion_area_time": base, "candidates": rows,
            "existing_rule_recommendation": eligible[0][2] if eligible else "baseline"}


def collect(directory):
    original = json.loads((directory / "summary.json").read_bytes())
    if original["status"] != "complete" or original["protocol"]["scene_template"] != "mall":
        raise ValueError("Expected a complete mall experiment archive")
    traces, cases = {}, []
    for case in original["cases"]:
        run = case["runs"][0]
        path = directory / run["artifact"]
        raw = gzip.decompress(path.read_bytes())
        if hashlib.sha256(raw).hexdigest() != run["artifact_sha256"]:
            raise ValueError("Source preview digest mismatch")
        preview = json.loads(raw)
        selected = {"id": case["id"], "parameter": case["parameter"], "views": {},
                    "candidates": preview["comparison"]["candidates"],
                    "original_recommendation": preview["comparison"]["recommendation"],
                    "archive": str(path), "archive_sha256": sha(path)}
        base = preview["views"]["baseline"]["trajectory"]
        for name, view in preview["views"].items():
            trace = view["trajectory"]
            validate_trajectory(trace)
            if trace["source"] != "stddn" or comparability_errors(base, trace):
                raise ValueError("Expected mutually comparable real trajectories")
            key = digest(trace)
            if key in traces and traces[key]["geometry"] != view["scene"]:
                raise ValueError("Identical trace has conflicting geometry metadata")
            traces[key] = {"trace": trace, "geometry": view["scene"], "timing": timing(trace)}
            selected["views"][name] = key
        cases.append(selected)
    return traces, cases


def run(directory, output):
    traces, cases = collect(directory)
    output.mkdir(parents=True, exist_ok=False)
    source = sources()
    manifest = {"format": "crowdturb-d-offline-sensitivity-1", "status": "running",
                "started_at": datetime.now(timezone.utc).isoformat(), "source_sha256": source,
                "archive_summary_sha256": sha(directory / "summary.json"),
                "protocol": {"thresholds": THRESHOLDS, "configs": CONFIGS, "absolute_tolerance": TOLERANCE,
                             "new_solver_calls": 0, "density_grid_changed": False,
                             "threshold_scope": "diagnostic_only_not_approved_safety_limits",
                             "ranking_scope": "research_reproduction_of_existing_rule_not_product_update"},
                "environment": {"python": platform.python_version(), "numpy": np.__version__},
                "cases": cases, "traces": {}, "measurements": {}, "comparisons": []}
    write(output / "summary.json", manifest)
    for index, (key, item) in enumerate(traces.items(), 1):
        trace, geometry = item["trace"], item["geometry"]
        tracefile = key + ".json.gz"
        (output / tracefile).write_bytes(gzip.compress(encoded(trace), mtime=0))
        grid = trace["grid"]
        mask = np.asarray(trace["walkable"], dtype=bool)
        partition = regions(geometry, mask)
        times = np.array([f["time_s"] for f in trace["frames"]])
        counts = np.array([len(f["agents"]) for f in trace["frames"]])
        manifest["traces"][key] = {"artifact": tracefile, "timing": item["timing"],
                                   "geometry": geometry["building"], "arrays": {}}
        manifest["measurements"][key] = {}
        for config_name, config in CONFIGS.items():
            start = perf_counter()
            print(f"START trace {index}/{len(traces)} {key[:10]} {config_name}", flush=True)
            volume = np.stack([aggregate(f["agents"], grid, mask, config)[0] for f in trace["frames"]])
            error = float(np.max(np.abs(volume.sum(axis=(1, 2)) * grid["dx"] * grid["dy"] - counts)))
            if not np.isfinite(volume).all() or np.any(volume < 0) or np.any(volume[:, ~mask]) or error > TOLERANCE:
                raise ValueError("Density must be finite, mass preserving and zero outside walkable cells")
            values = {str(t): summarize(volume, times, grid["dx"] * grid["dy"], partition, t) for t in THRESHOLDS}
            arrayfile = key + "-" + config_name + ".npz"
            np.savez_compressed(output / arrayfile, density=volume, times=times)
            manifest["traces"][key]["arrays"][config_name] = {
                "artifact": arrayfile, "sha256": sha(output / arrayfile), "max_mass_error_people": error,
                "elapsed_s": perf_counter() - start}
            manifest["measurements"][key][config_name] = values
            write(output / "summary.json", manifest)
            print(f"DONE {config_name}: mass_error={error:g}; {perf_counter() - start:.2f}s", flush=True)
    for case in cases:
        for config in CONFIGS:
            for threshold in THRESHOLDS:
                result = compare_case(case, manifest["measurements"], manifest["traces"], config, threshold)
                if config == "cell" and threshold == 1.5:
                    if result["existing_rule_recommendation"] != case["original_recommendation"]:
                        raise ValueError("Research rule does not reproduce the archived product recommendation")
                    for row, original_row in zip(result["candidates"], case["candidates"]):
                        if row["status"] != original_row["status"]:
                            raise ValueError("Research states differ from archived product states")
                        if original_row["metrics"] is not None and not math.isclose(
                                row["congestion_area_time"], original_row["metrics"]["congestion_area_time"]["value"], abs_tol=TOLERANCE, rel_tol=0):
                            raise ValueError("Original congestion metric was not reproduced")
                manifest["comparisons"].append({"case_id": case["id"], "config": config, "threshold": threshold, **result})
    if sources() != source:
        raise ValueError("Analysis source changed during study")
    manifest.update(status="complete", finished_at=datetime.now(timezone.utc).isoformat())
    write(output / "summary.json", manifest)
    print(f"PASS: {len(traces)} unique trajectories; {len(traces)*len(CONFIGS)*len(THRESHOLDS)} measurement combinations", flush=True)


def verify(directory):
    data = json.loads((directory / "summary.json").read_bytes())
    if data["status"] != "complete" or data["protocol"]["new_solver_calls"] != 0:
        raise ValueError("Study incomplete or not offline")
    measurements = {}
    for key, item in data["traces"].items():
        trace = json.loads(gzip.decompress((directory / item["artifact"]).read_bytes()))
        if digest(trace) != key or timing(trace) != item["timing"]:
            raise ValueError("Trace or event timing changed")
        validate_trajectory(trace)
        grid = trace["grid"]
        mask = np.asarray(trace["walkable"], dtype=bool)
        partition = regions({"building": item["geometry"]}, mask)
        measurements[key] = {}
        for name, record in item["arrays"].items():
            path = directory / record["artifact"]
            if sha(path) != record["sha256"]:
                raise ValueError("Density archive digest mismatch")
            with np.load(path) as saved:
                volume, times = saved["density"], saved["times"]
            counts = np.array([len(f["agents"]) for f in trace["frames"]])
            if not np.isfinite(volume).all() or np.any(volume[:, ~mask]) or not np.allclose(
                    volume.sum(axis=(1, 2)) * grid["dx"] * grid["dy"], counts, rtol=0, atol=TOLERANCE):
                raise ValueError("Archived density invalid")
            for i in sorted({0, len(times)//2, len(times)-1}):
                actual = aggregate(trace["frames"][i]["agents"], grid, mask, CONFIGS[name])[0]
                if not np.array_equal(actual, volume[i]):
                    raise ValueError("Sampled density does not reproduce from original agents")
            measurements[key][name] = {str(t): summarize(volume, times, grid["dx"] * grid["dy"], partition, t) for t in THRESHOLDS}
    if measurements != data["measurements"]:
        raise ValueError("Saved metrics do not match archived density")
    for row in data["comparisons"]:
        case = next(c for c in data["cases"] if c["id"] == row["case_id"])
        expected = compare_case(case, measurements, data["traces"], row["config"], row["threshold"])
        if any(row[k] != value for k, value in expected.items()):
            raise ValueError("Saved research comparison differs")
    print("PASS: all saved metrics, partitions and comparisons rebuilt; three frames per density configuration independently reaggregated", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--out-dir", type=Path)
    parser.add_argument("--verify", type=Path)
    args = parser.parse_args()
    if args.verify:
        verify(args.verify.resolve())
    elif args.archive and args.out_dir:
        run(args.archive.resolve(), args.out_dir.resolve())
    else:
        parser.error("Use --archive and a new --out-dir, or --verify")
