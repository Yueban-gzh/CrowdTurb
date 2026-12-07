"""Run A and D for the double-floor workbench and adapt their output to B."""

import json
import math
import subprocess
import sys
from pathlib import Path

from jsonschema import ValidationError

from .building_workbench import BUILDING_VERSION, build_building_preview, default_building
from .live_layout import prepare_live_layout
from .simulation_input import SimulationInput, initial_agents


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def initial_building(team_root: Path) -> dict:
    floor = _read_json(team_root / "apps/web/scene-config/scenes/passage_optimization_example.json")
    floor["meta"]["name"] = "楼层模板"
    floor["meta"]["notes"] = "双层工作台的楼层输入；单层产品流程已移除。"
    floor["crowd"]["zones"][0]["count"] = 2
    return default_building(floor)


def run_preview(team_root: Path, scene: dict, model_path: Path, optimization=None) -> dict:
    return _run_workbench_worker(team_root, {"scene": scene, "optimization": optimization},
                                 [str(model_path.resolve())], timeout=90)


def run_live_layout(team_root: Path, scene: dict) -> dict:
    return _run_workbench_worker(team_root, scene, ["--live-layout"])


def _run_workbench_worker(team_root, scene, options, timeout=35):
    command = [sys.executable, "-m", "apps.api.crowdturb.workbench", str(team_root.resolve()), *options]
    try:
        result = subprocess.run(
            command,
            input=json.dumps(scene, allow_nan=False),
            capture_output=True,
            encoding="utf-8",
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise TimeoutError("预演超时。") from error
    if result.returncode:
        raise ValueError(result.stdout.strip() or "A/D 模块执行失败，请检查依赖与模块版本。")
    return json.loads(result.stdout)


def set_team_paths(team_root):
    sys.path[:0] = [
        str(team_root / "apps/web/scene-config/python"),
        str(team_root / "packages/analysis"),
    ]


def load_layout(raw):
    import tempfile

    from scene_io import load_scene, rasterize, validate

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
    problems = validate(layout, raster)
    errors = [problem["msg"] for problem in problems if problem["level"] == "error"]
    if errors:
        raise ValueError("场景校验失败：" + "；".join(errors))
    return layout, raster, problems


def build_preview(team_root: Path, scene: dict, simulate, optimization=None) -> dict:
    set_team_paths(team_root)
    if scene.get("version") != BUILDING_VERSION:
        raise ValueError("工作台只支持双层场景。")
    return build_building_preview(scene, load_layout, simulate, optimization)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        scene = request.get("scene", request)
        team_root = Path(sys.argv[1])
        if sys.argv[2:] == ["--validate-scene"]:
            from .building_workbench import prepare_building
            set_team_paths(team_root)
            preview = {"scene": prepare_building(scene, load_layout)[0]}
        elif sys.argv[2:] == ["--live-layout"]:
            set_team_paths(team_root)
            preview = prepare_live_layout(scene, load_layout)
        else:
            if len(sys.argv) <= 2:
                raise ValueError("双层评估需要本地 ONNX 权重。")
            from packages.solver.stddn import StddnModel
            from packages.solver.trajectory import TrajectorySolver

            preview = build_preview(team_root, scene, TrajectorySolver(StddnModel(Path(sys.argv[2]))),
                                    request.get("optimization"))
        print(json.dumps(preview, ensure_ascii=False, allow_nan=False))
    except (ImportError, OSError, ValueError, ValidationError, RuntimeError, KeyError, TypeError) as error:
        print(str(error))
        raise SystemExit(1)
