"""Package validated, already-computed records for the isolated UI sketch.

No solver is imported or invoked. Positions are rounded only for display.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/analysis"))
from crowdturb_analysis.core import validate_trajectory
from run_metric_sensitivity import timing


def row_runs(row):
    runs, start = [], None
    for x, value in enumerate([*row, False]):
        if value and start is None:
            start = x
        elif not value and start is not None:
            runs.append([start, x - start])
            start = None
    return runs


def build(archive, sensitivity, out):
    raw = gzip.decompress(archive.read_bytes())
    preview = json.loads(raw)
    study = json.loads((sensitivity / "summary.json").read_bytes())
    if study["status"] != "complete":
        raise ValueError("Sensitivity study is not complete")
    result = {"meta": {"source": "saved_real_stddn_example_not_new_simulation",
                       "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                       "preview_sha256": hashlib.sha256(raw).hexdigest(),
                       "sensitivity_sha256": hashlib.sha256((sensitivity / "summary.json").read_bytes()).hexdigest(),
                       "scene": "双层商场示例", "population": 72, "horizon_s": 60},
              "views": {}, "plans": preview["comparison"]["candidates"],
              "sensitivity": [r for r in study["comparisons"] if r["case_id"] == "p072-stair"]}
    for name in ("baseline", "S0002"):
        view = preview["views"][name]
        trace, geometry = view["trajectory"], view["scene"]
        validate_trajectory(trace)
        if trace["source"] != "stddn" or timing(trace)["initial_people"] != 72:
            raise ValueError("Preview expects the real 72-person example")
        result["views"][name] = {
            "timing": timing(trace), "grid": trace["grid"], "building": geometry["building"],
            "rows": [row_runs(row) for row in trace["walkable"]], "exits": geometry["exits"],
            "frames": [{"time": f["time_s"], "people": [[round(a["position_m"][0], 4), round(a["position_m"][1], 4)]
                                                           for a in f["agents"]]} for f in trace["frames"]],
            "exit_times": sorted(e["time_s"] for e in trace["exit_events"]),
        }
    out.mkdir(parents=True, exist_ok=True)
    (out / "data.js").write_text("window.CROWD_EXAMPLE = " + json.dumps(result, ensure_ascii=False,
                                        separators=(",", ":"), allow_nan=False) + ";\n", encoding="utf-8")
    print("PASS: isolated preview data packaged from validated real archives; no solver called")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--sensitivity", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "apps/web/flow-preview")
    args = parser.parse_args()
    build(args.archive, args.sensitivity, args.out_dir)
