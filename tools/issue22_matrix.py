"""Run Building 910 as independent STDDN experiments. No Studio writes or history reuse."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
from time import monotonic
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.crowdturb.run_context import execution_context
from apps.api.crowdturb.workbench import run_preview
from tools.issue22_archive import read_package
from tools.issue22_scenarios import SMALL_CASES, scenario

DISTRIBUTIONS = {"original": 0, "shifted": 1.2}
CASES = ("base", "p1", "e1", "both")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def worker_hash():
    """Distinguish solver inputs from unrelated changes to Studio/API routes."""
    files = [ROOT / "apps/api/crowdturb" / name for name in
             ("building_workbench.py", "workbench.py", "simulation_input.py")]
    for folder, pattern in (
        ("packages/solver", "*.py"), ("packages/analysis/crowdturb_analysis", "*.py"),
        ("apps/web/scene-config/python", "*.py"), ("apps/web/scene-config/schema", "*.json"),
        ("contracts", "*.json"),
    ):
        files.extend((ROOT / folder).glob(pattern))
    hashes = {path.relative_to(ROOT).as_posix(): digest(path) for path in files}
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()


def read_original(path):
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        scenes, traces = read_package(archive, manifest)
    expected = deepcopy(scenes["baseline"])
    p1, = expected["floors"][0]["geometry"]["passages"]
    if (p1["id"], p1["width"], p1["envelope_width"]) != ("P1", 1.2, 2):
        raise ValueError("专项包原布局 P1 尺寸不符")
    p1["width"] = 2
    expected["meta"].update(name=scenes["V0001"]["meta"]["name"], revision=11)
    if expected != scenes["V0001"]:
        raise ValueError("V11 含 P1 净宽以外的输入变化，不能用作单变量对照")
    return manifest, scenes, traces


def variant(scenes, distribution, case):
    if case not in CASES:
        raise ValueError("未知方案")
    scene = deepcopy(scenes["V0001" if case in ("p1", "both") else "baseline"])
    floor = scene["floors"][0]
    exit1, = floor["exits"]
    zone, = floor["crowd"]["zones"]
    if (exit1["id"], exit1["width"], zone["id"], zone["count"]) != ("E1", 2, "Z1", 300):
        raise ValueError("Building 910 专项包的 E1 或 Z1 不符")
    if case in ("e1", "both"):
        # D's 2026-12-10 E1 experiment used 3 m. The package supplies mask deltas only.
        exit1["width"] = 3
    for point in zone["polygon"]:
        point[0] += DISTRIBUTIONS[distribution]
    return scene


def run_matrix(package, out, model, jobs):
    _, scenes, _ = read_original(package)
    package_hash, model_hash = digest(package), digest(model)
    worker = worker_hash()
    out.mkdir(parents=True, exist_ok=False)

    def run(pair):
        distribution, case = pair
        name = f"{distribution}-{case}"
        record = execution_context(name, datetime.now(timezone.utc).isoformat(), ROOT)
        record.update(distribution=distribution, case=case, package_sha256=package_hash,
                      worker_sha256=worker, model_sha256=model_hash, jobs=jobs)
        print(f"开始 {name}", flush=True)
        start = monotonic()
        try:
            # Independent layout evaluations. A changed initial population invalidates
            # a comparison and is caught in the separate report step.
            layout = scenario(case) if distribution == "small" else variant(scenes, distribution, case)
            preview = run_preview(ROOT, layout, model, baseline_only=True)
            record["worker_elapsed_s"] = round(monotonic() - start, 3)
            if worker_hash() != worker or preview["views"]["baseline"]["trajectory"]["model_sha256"] != model_hash:
                raise ValueError("实验期间求解相关代码或权重发生变化，请用固定版本重新运行。")
            target = out / f"{name}.json.gz"
            with gzip.open(target, "xt", encoding="utf-8", compresslevel=3) as stream:
                json.dump(preview, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            record["result_sha256"] = digest(target)
            trace = preview["views"]["baseline"]["trajectory"]
            print(name, record["worker_elapsed_s"], "s", len(trace["exit_events"]), "人离场", flush=True)
        except (ValueError, RuntimeError, OSError, TimeoutError) as exc:
            record["error"] = str(exc)
            print(f"{name} 失败，{exc}", file=sys.stderr, flush=True)
        (out / f"{name}.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return "error" not in record

    pairs = [(d, c) for d in DISTRIBUTIONS for c in CASES] + [("small", c) for c in SMALL_CASES]
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        ok = list(pool.map(run, pairs))
    return all(ok)


def main():
    parser = argparse.ArgumentParser(description="独立重跑 Building 910 两组起点和四个布局。另用 issue22_report.py 核验。")
    parser.add_argument("package", type=Path, help="原始专项 JSON ZIP")
    parser.add_argument("--out", type=Path, required=True, help="新建结果目录，不覆盖已有结果")
    parser.add_argument("--model", type=Path, default=os.environ.get(
        "CROWDTURB_ONNX_MODEL", ROOT / "data/models/eth-hotel-joint.onnx"))
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=1, help="并行进程数，默认串行")
    args = parser.parse_args()
    return 0 if run_matrix(args.package, args.out, args.model, args.jobs) else 1


if __name__ == "__main__":
    raise SystemExit(main())
