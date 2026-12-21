"""Re-run the shifted Building 910 regression from the pinned standard Studio archive."""
import argparse
import json
from pathlib import Path
import sys
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.workbench import run_preview
from tools.issue22_matrix import digest, variant
from tools.issue22_report import summarize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    args = parser.parse_args()
    evidence = json.loads((ROOT / "docs/evidence/2026-12-21-E-stall-recovery.json").read_bytes())
    expected = evidence["runs"]["shifted-base"]
    if digest(args.archive) != evidence["package_sha256"]:
        parser.error("Expected the frozen standard V6/V11 Studio ZIP, not the raw Issue 22 bundle.")
    if digest(args.model) != expected["model_sha256"]:
        parser.error("ONNX weights do not match the regression record.")
    with ZipFile(args.archive) as archive:
        scene = variant({"baseline": json.loads(archive.read("views/baseline/scene.json"))}, "shifted", "base")
    view = run_preview(ROOT, scene, args.model, baseline_only=True)["views"]["baseline"]
    banks = [dict(x=x, y=10.5, w=.4, h=6) for x in (5.5, 7.1)]
    result = summarize(view["trajectory"], banks, scene["floors"][0]["params"]["jam_density"],
                       analysis=view["analysis"])
    keys = ("input_hash", "initial_state_hash", "behavior_hash", "model_sha256", "simulation_settings",
            "initial", "exited", "remaining", "stationary", "bank_hits", "spacing_hits", "frames",
            "completion_s", "congestion_m2s")
    print(json.dumps({key: result[key] for key in keys}, indent=2))
    differences = [key for key in keys if result[key] != expected[key]]
    if differences:
        raise SystemExit("Review differences against the frozen run: " + ", ".join(differences))


if __name__ == "__main__":
    main()
