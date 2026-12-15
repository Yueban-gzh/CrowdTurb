"""Application service for the double-floor workbench."""

from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from time import monotonic

from jsonschema import Draft7Validator

from .building_workbench import BUILDING_VERSION
from .floorplans import MAX_IMAGE_BYTES, PARSER_VERSION, inspect_image, parse_orthogonal_lines
from .ifc_preview import IfcPreviewError, preview_ifc
from .run_archive import ArchiveError, filename, write_archive
from .run_context import execution_context
from .store import Store
from .workbench import _run_workbench_worker, initial_building, run_live_layout, run_preview
from packages.solver.resources import ResourceBudgetExceeded, execution_resources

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
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="crowdturb-run")
        self._recover_interrupted_runs()
        self.store.interrupt_floorplan_parses(utc_now())

    def close(self) -> None:
        self.executor.shutdown(wait=True, cancel_futures=False)

    def health(self) -> dict:
        return {
            "status": "ok",
            "service": "crowdturb-workbench",
            "source": "stddn",
            "model_configured": self.model_path is not None,
            "execution_resources": execution_resources(),
        }

    def get_workbench_scene(self) -> dict:
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        return initial_building(self.team_fixtures)

    def preview_ifc(self, original: bytes) -> dict:
        try:
            return preview_ifc(original)
        except IfcPreviewError as error:
            raise ApiError(error.status, error.code, str(error)) from error

    def upload_floorplan(self, floor: str, filename: str, original: bytes) -> dict:
        if floor not in ("0", "1"):
            raise ApiError(400, "invalid_floor", "请选择一楼或二楼。")
        if not filename or len(filename) > 255 or any(ord(char) < 32 or char in "/\\" for char in filename):
            raise ApiError(400, "invalid_filename", "平面图文件名无效。")
        if len(original) > MAX_IMAGE_BYTES:
            raise ApiError(413, "request_too_large", "平面图须不超过 8 MiB。")
        try:
            media_type, width, height = inspect_image(original)
        except ValueError as error:
            raise ApiError(422, "invalid_floorplan", str(error)) from error
        image_id = uuid.uuid4().hex
        metadata = {
            "image_id": image_id,
            "floor_index": int(floor),
            "file_name": filename,
            "media_type": media_type,
            "width_px": width,
            "height_px": height,
            "size_bytes": len(original),
            "image_sha256": sha256(original).hexdigest(),
            "uploaded_at": utc_now(),
            "original_url": f"/api/workbench/floorplans/{image_id}/original",
        }
        self.store.save_floorplan(metadata, original)
        return metadata

    def get_floorplan(self, image_id: str) -> tuple[dict, bytes]:
        image = self.store.get_floorplan(image_id)
        if image is None:
            raise ApiError(404, "floorplan_not_found", "未找到该楼层原图。")
        return image

    def _floorplan_draft_validator(self):
        if self.team_fixtures is None:
            raise ApiError(503, "draft_contract_unavailable", "未配置 A 编辑器的识别草稿契约。")
        path = self.team_fixtures / "apps/web/scene-config/schema/floorplan_draft.schema.json"
        try:
            schema = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise ApiError(503, "draft_contract_unavailable", "当前 A 编辑器缺少可用的识别草稿契约。") from error
        return Draft7Validator(schema)

    def save_floorplan_draft(self, image_id: str, draft: dict) -> None:
        image, _ = self.get_floorplan(image_id)
        problem = next(self._floorplan_draft_validator().iter_errors(draft), None)
        if problem is not None:
            raise ApiError(422, "invalid_draft", f"草稿不符合 A 契约：{problem.message[:220]}")
        source = draft["source"]
        if (source["image_name"] != image["file_name"]
                or source["image_width_px"] != image["width_px"]
                or source["image_height_px"] != image["height_px"]
                or source.get("image_sha256", image["image_sha256"]).lower() != image["image_sha256"]):
            raise ApiError(422, "draft_image_mismatch", "草稿对应的原图与所选楼层原图不一致。")
        ids = [item["id"] for item in draft["objects"]]
        if len(ids) != len(set(ids)):
            raise ApiError(422, "invalid_draft", "草稿中的对象 ID 必须唯一。")
        draft = {**draft, "source": {**source, "image_sha256": image["image_sha256"]}}
        self.store.save_floorplan_draft(image_id, draft)

    def start_floorplan_parse(self, image_id: str) -> dict:
        image, original = self.get_floorplan(image_id)
        validator = self._floorplan_draft_validator()
        now = utc_now()
        job = {
            "job_id": uuid.uuid4().hex, "image_id": image_id, "source": PARSER_VERSION,
            "status": "queued", "created_at": now, "updated_at": now,
        }
        if not self.store.enqueue_floorplan_parse(job):
            return self.store.get_floorplan_parse(image_id)
        self.executor.submit(self._parse_floorplan, job, image, original, validator)
        return job

    def _parse_floorplan(self, job: dict, image: dict, original: bytes, validator) -> None:
        job = {**job, "status": "running", "updated_at": utc_now()}
        if not self.store.update_floorplan_parse(job, "queued"):
            return
        try:
            draft = parse_orthogonal_lines(original, image)
            validator.validate(draft)
            job.update(status="succeeded", draft=draft)
        except ValueError as error:
            job.update(status="failed", error=str(error))
        except Exception:
            LOGGER.exception("Floorplan parser failed")
            job.update(status="failed", error="解析失败，请尝试另一张图纸或手工绘制。")
        job["updated_at"] = utc_now()
        self.store.update_floorplan_parse(job, "running")

    def confirm_building(self, scene: dict, *, source_run=None, source_candidate=None, saved_sources=None) -> dict:
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if not isinstance(scene, dict) or scene.get("version") != BUILDING_VERSION:
            raise ApiError(400, "invalid_scene", "请提供完整双层场景。")
        floors = scene.get("floors")
        if not isinstance(floors, list) or len(floors) != 2:
            raise ApiError(422, "invalid_scene", "双层场景需包含一楼和二楼。")
        for floor in floors:
            meta = floor.get("meta") if isinstance(floor, dict) else None
            if not isinstance(meta, dict):
                raise ApiError(422, "invalid_scene", "楼层缺少有效的场景信息。")
            plan = meta.get("floorplan")
            if plan is not None and (not isinstance(plan, dict) or not plan.get("calibration")):
                raise ApiError(422, "unconfirmed_scale", "请先完成楼层平面图的比例尺标定。")
        normalized = self.validate_scene(scene)["scene"]
        meta = scene.get("meta")
        if isinstance(meta, dict) and isinstance(meta.get("name"), str) and meta["name"].strip():
            normalized["meta"]["name"] = meta["name"]
        normalized["floorplan_sources"] = self._floorplan_sources(scene) if saved_sources is None else saved_sources
        if source_run is not None:
            normalized["applied_from"] = {"run_id": source_run, "candidate_id": source_candidate}
        return self.store.save_confirmed_building(normalized)

    def apply_candidate(self, run_id: str, candidate_id: str) -> dict:
        record, artifacts = self.get_preview(run_id)
        scene = artifacts.get("editable_scenes", {}).get(candidate_id)
        if record["status"] != "succeeded" or scene is None:
            raise ApiError(409, "candidate_unavailable", "此方案没有可以应用的已评估场景。")
        base_revision = record.get("candidate_revision") or record.get("confirmed_scene_revision")
        original = self.store.get_confirmed_building(base_revision) if base_revision else None
        return self.confirm_building(
            scene, source_run=run_id, source_candidate=candidate_id,
            saved_sources=original.get("floorplan_sources", []) if original else None,
        )

    def _floorplan_sources(self, scene: dict) -> list[dict]:
        hashes = scene.get("floorplan_hashes")
        if not isinstance(hashes, list) or len(hashes) != 2:
            return []
        sources = []
        for index, (floor, digest) in enumerate(zip(scene["floors"], hashes)):
            plan = floor["meta"].get("floorplan")
            if not isinstance(digest, str) or len(digest) != 64 or not isinstance(plan, dict):
                continue
            image = self.store.find_floorplan(index, digest, plan.get("file_name"))
            if image is None or any(image[key] != plan.get(key) for key in ("width_px", "height_px", "size_bytes")):
                continue
            imported = self.store.get_floorplan_draft(image["image_id"])
            job = self.store.get_floorplan_parse(image["image_id"])
            if job and job["status"] != "succeeded":
                job = None
            sources.append({"image": image, "available_drafts": {"imported": imported, "detected": job}})
        return sources

    def get_confirmed_building(self, revision: int) -> dict:
        if not 1 <= revision <= 2**63 - 1:
            raise ApiError(404, "building_not_found", "未找到该双层场景版本。")
        building = self.store.get_confirmed_building(revision)
        if building is None:
            raise ApiError(404, "building_not_found", "未找到该双层场景版本。")
        return building

    def validate_scene(self, scene):
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_scene", "请提供完整双层场景。")
        try:
            return _run_workbench_worker(self.team_fixtures, scene, ["--validate-scene"])
        except ResourceBudgetExceeded as error:
            raise ApiError(422, "resource_budget_exceeded", str(error)) from error
        except TimeoutError as error:
            raise ApiError(503, "validation_timeout", "本次布局和起点检查达到实际耗时预算，尚未取得完整检查结果；草稿保留，不能据此认定布局无效。") from error
        except ValueError as error:
            raise ApiError(422, "invalid_scene", str(error)) from error

    def compare_preview(self, run_id: str, request: dict) -> dict:
        record, artifacts = self.get_preview(run_id)
        if record["status"] != "succeeded" or record["source"] != "stddn" or "baseline" not in artifacts["views"]:
            raise ApiError(409, "baseline_unavailable", "请使用已经完成的真实运行结果发起方案对比。")
        optimization = request.get("optimization")
        revision = request.get("candidate_revision")
        candidate = None
        if "candidate_revision" in request:
            if type(revision) is not int or "optimization" in request:
                raise ApiError(400, "invalid_comparison", "请选择一个已保存的布局版本。")
            candidate = self.get_confirmed_building(revision)
            for old, new in zip(artifacts["scene"]["floors"], candidate["floors"]):
                if old["crowd"] != new["crowd"] or old["params"] != new["params"]:
                    raise ApiError(422, "different_run_conditions", "所选版本的人群设置或运行参数与原方案不同。请从原布局复制并仅修改建筑。")
        elif not isinstance(optimization, dict) or not isinstance(optimization.get("parameter"), dict):
            raise ApiError(400, "comparison_parameter_required", "请选择要调整的构件参数。")
        origin = artifacts.get("baseline_execution") if record.get("baseline_run_id") else artifacts.get("execution")
        return self.create_preview(artifacts["scene"], optimization, source=record, baseline_execution=origin,
                                   saved_baseline=artifacts["views"]["baseline"], candidate=candidate)

    def create_preview(self, scene: dict, optimization=None, *, baseline_only=False, source=None,
                       saved_baseline=None, candidate=None, baseline_execution=None) -> dict:
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if self.model_path is None:
            raise ApiError(503, "model_not_configured", "双层评估需要本地 STDDN ONNX 权重。")
        if type(baseline_only) is not bool or baseline_only and optimization is not None:
            raise ApiError(400, "invalid_run_mode", "单次运行请求不能同时指定对比参数。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_scene", "缺少双层场景。")
        if scene.get("version") != BUILDING_VERSION:
            raise ApiError(400, "unsupported_scene", "工作台只支持双层场景。")
        # The same preflight as the UI must succeed before a task is stored.
        # The worker regenerates identical starts; the browser never supplies them.
        if source is None:
            scene = self.validate_scene(scene)["scene"]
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
        if baseline_only:
            record["baseline_only"] = True
        if source is not None:
            record["baseline_run_id"] = source["run_id"]
        if candidate is not None:
            record["candidate_revision"] = candidate["meta"]["revision"]
        revision = meta.get("revision")
        if type(revision) is int and 1 <= revision <= 2**63 - 1:
            confirmed = self.store.get_confirmed_building(revision)
            if confirmed and all(confirmed[key] == scene.get(key) for key in ("floors", "stair")):
                record["confirmed_scene_revision"] = revision
                record["floorplan_images"] = [item["image"] for item in confirmed.get("floorplan_sources", [])]
        try:
            self.store.save_run(record, {"scene": scene, "views": {}})
        except sqlite3.Error as exc:
            raise ApiError(503, "run_storage_unavailable", "无法保存运行输入，任务未提交。请检查数据库和磁盘空间。") from exc
        self.executor.submit(self._run_preview, record, scene, saved_baseline, candidate, baseline_execution)
        return record

    def _run_preview(self, queued: dict, scene: dict, saved_baseline=None, candidate=None, baseline_execution=None) -> None:
        record = {**queued, "status": "running", "updated_at": utc_now(), "progress": {"stage": "preparing"}}

        def save_progress(progress):
            record.update(progress=progress, updated_at=utc_now())
            self.store.update_run(record)

        try:
            self.store.update_run(record)
            context = execution_context(record["run_id"], record["updated_at"], self.team_fixtures)
            options = {}
            if queued.get("baseline_only"):
                options["baseline_only"] = True
            if saved_baseline is not None:
                options["saved_baseline"] = saved_baseline
            if candidate is not None:
                options["candidate"] = candidate
            started = monotonic()
            preview = run_preview(self.team_fixtures, scene, self.model_path, queued.get("optimization"),
                                  on_progress=save_progress, **options)
            context["worker_elapsed_s"] = round(monotonic() - started, 6)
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
                "applicable_candidates": list(preview["editable_scenes"]),
                "comparison": preview["comparison"],
                "problems": preview["problems"],
            }
            self.store.update_run(completed, {
                "scene": preview["scene"], "views": preview["views"], "editable_scenes": preview["editable_scenes"],
                "execution": context, "baseline_execution": baseline_execution,
            })
        except sqlite3.Error:
            try:
                self._fail_preview(record, "run_storage_unavailable", "无法保存运行状态或结果，请检查数据库和磁盘空间。")
            except sqlite3.Error:
                LOGGER.exception("Could not persist failure of run %s", record["run_id"])
        except ResourceBudgetExceeded as error:
            self._fail_preview(record, "resource_budget_exceeded", str(error))
        except ValueError as error:
            self._fail_preview(record, "preview_failed", str(error))
        except TimeoutError:
            self._fail_preview(record, "preview_timeout", "本次计算达到实际耗时预算，尚未完成规定观察时段。输入场景与人数保留；可调整计算预算后重试。这不同于观察结束仍有人员未离场。")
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

    def export_preview(self, run_id, target):
        try:
            record, artifacts = self.get_preview(run_id)
            if record["status"] != "succeeded" or record.get("source") != "stddn":
                raise ApiError(409, "archive_unavailable", "只能导出已完成的 STDDN 运行。")
            name = filename(run_id)
            write_archive(target, run_id, record, artifacts)
            return name
        except ArchiveError as exc:
            raise ApiError(422, "invalid_archive", str(exc)) from exc
        except (json.JSONDecodeError, KeyError, TypeError, AttributeError) as exc:
            raise ApiError(422, "invalid_archive", "归档记录损坏，无法导出。") from exc
        except (sqlite3.Error, OSError) as exc:
            raise ApiError(503, "archive_io_error", "暂时无法读取或打包运行记录，请检查磁盘空间后重试。") from exc

    def _recover_interrupted_runs(self) -> None:
        for record in self.store.list_runs():
            if _is_workbench(record) and record.get("status") in ("queued", "running"):
                self._fail_preview(record, "task_interrupted", "服务在评估完成前重启，请重新提交。")
