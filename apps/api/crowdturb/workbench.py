"""Run A and D for the double-floor workbench and adapt their output to B."""

import json
import math
import subprocess
import sys
import tempfile
from concurrent.futures import CancelledError
from pathlib import Path
from time import monotonic

from jsonschema import ValidationError

from .building_workbench import BUILDING_VERSION, build_building_preview, default_building
from .live_layout import prepare_live_layout
from .simulation_input import SimulationInput, initial_agents
from packages.solver.resources import ResourceBudgetExceeded


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def initial_building(team_root: Path) -> dict:
    floor = _read_json(team_root / "apps/web/scene-config/scenes/mall_demo.json")
    floor["params"]["T"] = 66
    floor["meta"]["name"] = "楼层模板"
    floor["meta"]["notes"] = "中庭商场双层工作台的楼层输入；合成演示场景，不作为实测疏散结论。"
    return default_building(floor)


def run_preview(team_root: Path, scene: dict, model_path: Path, optimization=None, *, on_progress=None,
                baseline_only=False, saved_baseline=None, candidate=None, cancel_event=None) -> dict:
    from packages.solver.resources import runtime_budget_s
    return _run_workbench_worker(team_root, {"scene": scene, "optimization": optimization,
                                            "baseline_only": baseline_only, "saved_baseline": saved_baseline,
                                            "candidate": candidate},
                                 [str(model_path.resolve())], timeout=runtime_budget_s(), on_progress=on_progress,
                                 cancel_event=cancel_event)


def run_live_layout(team_root: Path, scene: dict) -> dict:
    return _run_workbench_worker(team_root, scene, ["--live-layout"])


def _run_workbench_worker(team_root, scene, options, timeout=35, *, on_progress=None, cancel_event=None):
    command = [sys.executable, "-m", "apps.api.crowdturb.workbench", str(team_root.resolve()), *options]
    try:
        payload = json.dumps(scene, allow_nan=False)
        if on_progress is None and cancel_event is None:
            result = subprocess.run(
                command, input=payload, capture_output=True, encoding="utf-8", timeout=timeout, check=False,
            )
        else:
            result = _run_reporting_worker(command, payload, timeout, on_progress, cancel_event)
    except subprocess.TimeoutExpired as error:
        raise TimeoutError("预演超时。") from error
    if result.returncode == 86:
        raise ResourceBudgetExceeded(result.stdout.strip())
    if result.returncode:
        raise ValueError(result.stdout.strip() or "A/D 模块执行失败，请检查依赖与模块版本。")
    return json.loads(result.stdout)


def _run_reporting_worker(command, payload, timeout, on_progress, cancel_event=None):
    if cancel_event is not None and cancel_event.is_set():
        raise CancelledError
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "progress.jsonl"
        path.touch()
        command = [*command, str(path)]
        deadline = monotonic() + timeout
        with path.open("rb") as events, subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8",
        ) as process:
            try:
                while True:
                    if cancel_event is not None and cancel_event.is_set():
                        raise CancelledError
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise subprocess.TimeoutExpired(command, timeout)
                    try:
                        output, stderr = process.communicate(payload, timeout=min(0.25, remaining))
                    except subprocess.TimeoutExpired:
                        payload = None
                    else:
                        _read_progress(events, on_progress)
                        return subprocess.CompletedProcess(command, process.returncode, output, stderr)
                    _read_progress(events, on_progress)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate()


def _read_progress(events, on_progress):
    while True:
        position = events.tell()
        line = events.readline()
        if not line.endswith(b"\n"):
            events.seek(position)
            return
        if on_progress is not None:
            on_progress(json.loads(line))


def set_team_paths(team_root):
    paths = [
        str(team_root / "apps/web/scene-config/python"),
        str(Path(__file__).resolve().parents[3] / "packages/analysis"),
    ]
    # Repeated archive inspections run in the same server process.
    if sys.path[:2] != paths:
        sys.path[:] = paths + [entry for entry in sys.path if entry not in paths]


def load_layout(raw):
    import tempfile

    from scene_io import load_scene, rasterize, initial_position_clear

    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "scene.json"
        path.write_text(json.dumps(raw, allow_nan=False), encoding="utf-8")
        layout = load_scene(path)
    for key in ("walk_speed", "T", "dt", "jam_density"):
        if type(layout["params"].get(key)) in (int, float):
            layout["params"][key] = float(layout["params"][key])

    length, height = layout["geometry"]["size"]
    resolution = layout["geometry"]["resolution"]
    if (length / resolution) * (height / resolution) > 12000:
        raise ValueError("评估最多支持 12000 个网格单元，请缩小场景或增大分辨率。")
    raster = rasterize(layout)
    raster["point_permitted"] = lambda point, radius: initial_position_clear(layout, point, radius)
    return layout, raster


def build_preview(team_root: Path, scene: dict, simulate, optimization=None, **options) -> dict:
    set_team_paths(team_root)
    if scene.get("version") != BUILDING_VERSION:
        raise ValueError("工作台只支持双层场景。")
    return build_building_preview(scene, load_layout, simulate, optimization, **options)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        scene = request.get("scene", request)
        team_root = Path(sys.argv[1])
        if sys.argv[2:] in (["--validate-scene"], ["--validate-saved-candidate"]):
            from .building_workbench import preview_initial_population
            set_team_paths(team_root)
            recorded_start = request["recorded_start"] if sys.argv[2] == "--validate-saved-candidate" else None
            preview = preview_initial_population(scene, load_layout, recorded_start=recorded_start)
        elif sys.argv[2:] == ["--live-layout"]:
            set_team_paths(team_root)
            preview = prepare_live_layout(scene, load_layout)
        else:
            if len(sys.argv) <= 2:
                raise ValueError("双层评估需要本地 ONNX 权重。")
            from packages.solver.stddn import StddnModel
            from packages.solver.trajectory import TrajectorySolver

            reporter = None
            if len(sys.argv) > 3:
                def reporter(progress):
                    with Path(sys.argv[3]).open("a", encoding="utf-8") as stream:
                        stream.write(json.dumps(progress, ensure_ascii=False, allow_nan=False) + "\n")

            model = StddnModel(Path(sys.argv[2]))
            saved_baseline = request.get("saved_baseline")
            if saved_baseline and saved_baseline["trajectory"]["model_sha256"] != model.model_sha256:
                raise ValueError("计算模型与原结果不同，请用当前模型重新运行原方案。")
            preview = build_preview(team_root, scene, TrajectorySolver(model), request.get("optimization"),
                                    on_progress=reporter, baseline_only=request.get("baseline_only", False),
                                    saved_baseline=saved_baseline, candidate=request.get("candidate"))
        print(json.dumps(preview, ensure_ascii=False, allow_nan=False))
    except ResourceBudgetExceeded as error:
        print(str(error))
        raise SystemExit(86)
    except (ImportError, OSError, ValueError, ValidationError, RuntimeError, KeyError, TypeError) as error:
        print(str(error))
        raise SystemExit(1)
