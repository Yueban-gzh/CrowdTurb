"""Application service for the double-floor workbench."""

from __future__ import annotations

import logging
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from .building_workbench import BUILDING_VERSION
from .store import Store
from .workbench import initial_building, run_preview, _run_workbench_worker

LOGGER = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _is_workbench(record: dict) -> bool:
    return record.get("kind") in (None, "workbench")


class AppService:
    def __init__(
        self,
        database_path: str | Path,
        *,
        team_fixtures: Path | None = None,
        model_path: Path | None = None,
    ) -> None:
        self.store = Store(database_path)
        self.team_fixtures = team_fixtures
        self.model_path = model_path
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="crowdturb-run")
        self._recover_interrupted_runs()

    def close(self) -> None:
        self.executor.shutdown(wait=True, cancel_futures=False)

    def health(self) -> dict:
        return {
            "status": "ok",
            "service": "crowdturb-workbench",
            "source": "stddn",
            "model_configured": self.model_path is not None,
        }

    def get_workbench_scene(self) -> dict:
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        return initial_building(self.team_fixtures)

    def validate_scene(self, scene):
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_scene", "请提供完整双层场景。")
        try:
            return _run_workbench_worker(self.team_fixtures, scene, ["--validate-scene"])
        except (ValueError, TimeoutError) as error:
            raise ApiError(422, "invalid_scene", str(error)) from error

    def create_preview(self, scene: dict, optimization=None) -> dict:
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if self.model_path is None:
            raise ApiError(503, "model_not_configured", "双层评估需要本地 STDDN ONNX 权重。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_scene", "缺少双层场景。")
        if scene.get("version") != BUILDING_VERSION:
            raise ApiError(400, "unsupported_scene", "工作台只支持双层场景。")
        meta = scene.get("meta") if isinstance(scene.get("meta"), dict) else {}
        now = utc_now()
        record = {
            "run_id": f"preview-{uuid.uuid4().hex}",
            "kind": "workbench",
            "source": "stddn",
            "created_at": now,
            "updated_at": now,
            "status": "queued",
            "error": None,
            "scene_name": meta.get("name") or "未命名双层布局",
            "scene_revision": meta.get("revision"),
            "scene_version": scene.get("version"),
            "views": [],
            "optimization": optimization,
        }
        self.store.save_run(record, {"scene": scene, "views": {}})
        self.executor.submit(self._run_preview, record, scene)
        return record

    def _run_preview(self, queued: dict, scene: dict) -> None:
        record = {**queued, "status": "running", "updated_at": utc_now()}
        self.store.update_run(record)
        try:
            preview = run_preview(self.team_fixtures, scene, self.model_path, queued.get("optimization"))
            baseline = preview["views"]["baseline"]["trajectory"]
            completed = {
                **record,
                "status": "succeeded",
                "updated_at": utc_now(),
                "source": baseline["source"],
                "model_sha256": baseline["model_sha256"],
                "scene_id": baseline["scene_id"],
                "scene_name": preview["scene"]["meta"]["name"],
                "baseline_stair_width_m": preview["scene"]["stair"]["width_m"],
                "scene_revision": baseline["scene_revision"],
                "input_hash": baseline["input_hash"],
                "views": list(preview["views"]),
                "comparison": preview["comparison"],
                "problems": preview["problems"],
            }
            self.store.update_run(completed, {"scene": preview["scene"], "views": preview["views"]})
        except ValueError as error:
            self._fail_preview(record, "preview_failed", str(error))
        except TimeoutError:
            self._fail_preview(record, "preview_timeout", "评估超时，请缩小场景或候选范围后重试。")
        except Exception:
            LOGGER.exception("Unexpected layout assessment error")
            self._fail_preview(record, "internal_error", "评估执行异常。")

    def _fail_preview(self, record: dict, code: str, message: str) -> None:
        self.store.update_run({
            **record, "status": "failed", "updated_at": utc_now(),
            "error": {"code": code, "message": message},
        })

    def list_previews(self) -> list[dict]:
        return [
            {"status": "succeeded", "error": None, **run}
            for run in self.store.list_runs()
            if _is_workbench(run) and run.get("scene_version") == BUILDING_VERSION
        ]

    def get_preview(self, run_id: str) -> tuple[dict, dict]:
        run = self.store.get_run(run_id)
        if run is None or not _is_workbench(run[0]):
            raise ApiError(404, "preview_not_found", "未找到预演记录。")
        record, artifacts = run
        if artifacts.get("scene", {}).get("version") != BUILDING_VERSION:
            raise ApiError(410, "legacy_run_removed", "该运行来自已移除的单层流程，请重新评估双层布局。")
        summary = {"status": "succeeded", "error": None, **record}
        summary.setdefault("baseline_stair_width_m", artifacts["scene"].get("stair", {}).get("width_m"))
        return summary, artifacts

    def _recover_interrupted_runs(self) -> None:
        for record in self.store.list_runs():
            if _is_workbench(record) and record.get("status") in ("queued", "running"):
                self._fail_preview(record, "task_interrupted", "服务在评估完成前重启，请重新提交。")
