"""Validate the remaining STDDN trajectory, field, analysis and comparison fixtures."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def load_json(path: Path) -> dict:
    def reject_constant(value: str) -> None:
        raise ValueError(f"Non-finite JSON number: {value}")

    def unique_keys(pairs: list) -> dict:
        result = {}
        for key, value in pairs:
            require(key not in result, f"Duplicate JSON key: {key}")
            result[key] = value
        return result

    return json.loads(
        path.read_text(encoding="utf-8"),
        parse_constant=reject_constant,
        object_pairs_hook=unique_keys,
    )


def check_document_links() -> int:
    paths = list(ROOT.glob("*.md"))
    for directory in ("docs", "apps", "packages", "contracts", "examples", ".github"):
        for parent, directories, files in os.walk(ROOT / directory):
            # Installed packages and build output are not repository-authored
            # documentation. Their published READMEs can omit relative targets.
            directories[:] = [name for name in directories if name not in {
                "node_modules", "dist", "build", ".next", ".venv", "__pycache__",
            }]
            paths.extend(Path(parent) / name for name in files if name.endswith(".md"))
    count = 0
    for path in paths:
        for target in re.findall(r"(?<!!)\[[^\]]+\]\(([^)]+)\)", path.read_text(encoding="utf-8")):
            target = target.strip("<>")
            if re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", target) or target.startswith("#"):
                continue
            local = unquote(target.split("#", 1)[0])
            require((path.parent / local).exists(), f"Broken link in {path.relative_to(ROOT)}: {target}")
            count += 1
    return count


def check_traceability() -> int:
    trace = load_json(ROOT / "docs/traceability.json")
    expected = {f"REQ-{n:02d}" for n in range(1, 8)} | {f"NFR-{n:02d}" for n in range(1, 5)}
    ids = [item["requirement_id"] for item in trace["items"]]
    require(len(ids) == len(set(ids)) and set(ids) == expected, "Missing or duplicate requirements")
    definitions = (ROOT / "docs/verification.md").read_text(encoding="utf-8")
    requirements = (ROOT / "docs/requirements.md").read_text(encoding="utf-8")
    for item in trace["items"]:
        require(item["requirement_id"] in requirements, "Requirement not defined")
        require(bool(item["verification_ids"]), "Missing verification plan")
        require(item["status"] in ("planned", "in_progress", "verified"), "Unknown requirement status")
        for case in item["verification_ids"]:
            require(f"### {case} " in definitions, f"Undefined verification: {case}")
        for evidence in item["evidence"]:
            require((ROOT / evidence).is_file(), f"Missing evidence: {evidence}")
        if item["status"] == "verified":
            require(bool(item["evidence"]), "Verified requirement must reference evidence")
    return len(ids)


def check_sources() -> int:
    manifest = load_json(ROOT / "docs/references/manifest.json")
    for entry in manifest["documents"]:
        original = ROOT / "docs/references" / entry["file"]
        require(original.is_file(), f"Missing source: {original.name}")
        require(hashlib.sha256(original.read_bytes()).hexdigest() == entry["sha256"], f"Source changed: {original.name}")
        require((ROOT / "docs/references" / entry["text_extract"]).is_file(), "Missing text extract")
    return len(manifest["documents"])


def main() -> int:
    sys.path.insert(0, str(ROOT / "packages/analysis"))
    from crowdturb_analysis.core import analyze, check_schema, validate_trajectory
    from crowdturb_analysis.demo import build_demo
    from crowdturb_analysis.candidates import SCENE_LIB
    from scene_io import load_scene

    trajectory = load_json(ROOT / "examples/trajectory.mock.json")
    analysis = load_json(ROOT / "examples/analysis.mock.json")
    derived = load_json(ROOT / "examples/field-from-trajectory.mock.json")
    validate_trajectory(trajectory)
    expected_field, expected_analysis = analyze(trajectory, analysis["threshold"]["value"], analysis["threshold"]["basis"])
    require(analysis == expected_analysis and derived == expected_field, "Generated trajectory fixtures are stale")
    check_schema(derived, "derived-field")
    check_schema(analysis, "analysis")
    from jsonschema import Draft202012Validator
    archive_schema = load_json(ROOT / "contracts/run-archive.schema.json")
    Draft202012Validator.check_schema(archive_schema)
    Draft202012Validator(archive_schema).validate(load_json(ROOT / "examples/run-archive.manifest.json"))
    recommendation_schema = load_json(ROOT / "contracts/building-recommendation.schema.json")
    Draft202012Validator.check_schema(recommendation_schema)
    Draft202012Validator(recommendation_schema).validate(load_json(ROOT / "examples/building-recommendation.mock.json"))
    preview = load_json(ROOT / "examples/initial-population.preview.json")
    Draft202012Validator(load_json(ROOT / "contracts/initial-population.schema.json")).validate(preview)
    require([floor["floor_index"] for floor in preview["floors"]] == [0, 1], "Preview floor indices must be ordered")
    require(preview["count"] == sum(len(floor["agents"]) for floor in preview["floors"]), "Preview population must match its agents")

    comparison = load_json(ROOT / "examples/comparison.mock.json")
    check_schema(comparison, "comparison")
    expected_demo = build_demo(load_scene(SCENE_LIB.parent / "scenes/passage_optimization_example.json"))
    require(comparison == expected_demo["comparison"], "Mock comparison is stale")

    print("PASS: trajectory, derived-field, analysis, comparison, initial population and archive contracts")
    print("PASS: mock aggregation and comparison regenerated; no simulator called")
    print(f"PASS: {check_document_links()} local document links")
    print(f"PASS: {check_traceability()} requirement trace entries (not product acceptance)")
    print(f"PASS: {check_sources()} original document checksums")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError, OSError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
