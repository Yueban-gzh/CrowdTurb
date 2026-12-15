"""Execution facts collected when a job starts, never inferred during export."""
from __future__ import annotations

import hashlib
import importlib.metadata
import os
from pathlib import Path
import platform
import subprocess

from packages.solver.resources import execution_resources

ROOT = Path(__file__).resolve().parents[3]


def _revision():
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--verify", "HEAD"], cwd=ROOT, timeout=2,
            stderr=subprocess.DEVNULL, text=True,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return None


def _source_digest(team_root):
    # Include local changes even when the checked-out commit is unchanged.
    digest = hashlib.sha256()
    for root, folder, pattern in (
        (ROOT, "apps/api/crowdturb", "*.py"), (ROOT, "packages/solver", "*.py"),
        (ROOT, "packages/analysis/crowdturb_analysis", "*.py"), (ROOT, "contracts", "*.json"),
        (team_root, "apps/web/scene-config/python", "*.py"),
        (team_root, "apps/web/scene-config/schema", "*.json"),
    ):
        paths = sorted((root / folder).glob(pattern))
        if not paths:
            return None
        for path in paths:
            digest.update(path.relative_to(root).as_posix().encode("utf-8") + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def execution_context(run_id, started_at, team_root):
    packages = {}
    for name in ("numpy", "onnxruntime", "jsonschema"):
        try:
            packages[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            packages[name] = None
    try:
        code_hash = _source_digest(team_root)
    except OSError:
        code_hash = None
    return {
        "run_id": run_id, "started_at": started_at, "git_commit": _revision(), "source_sha256": code_hash,
        "python": platform.python_version(), "packages": packages, "system": platform.system(),
        "release": platform.release(), "architecture": platform.machine(), "logical_cpus": os.cpu_count(),
        "resources": execution_resources(),
    }
