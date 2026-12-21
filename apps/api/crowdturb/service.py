"""Application service for the double-floor workbench."""

from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from threading import BoundedSemaphore, Event, RLock
from time import monotonic

from jsonschema import Draft7Validator

from .building_workbench import BUILDING_VERSION
from .floorplans import MAX_IMAGE_BYTES, PARSER_VERSION, inspect_image, parse_orthogonal_lines
from .ifc_preview import IfcPreviewError, preview_ifc
from .run_archive import ArchiveError, check_candidate, filename, view_entry, write_archive
from .run_context import execution_context
from .store import Store, database_lease
from .workbench import _run_workbench_worker, initial_building, run_live_layout, run_preview
from packages.solver.resources import ResourceBudgetExceeded, execution_resources

LOGGER = logging.getLogger(__name__)
_diagnostics_slot = BoundedSemaphore(1)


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


def _archived_layout_options(record, artifacts):
    """Find local saved comparisons whose candidate contains its original native layout."""
    if record.get("status") != "succeeded" or record.get("source") != "stddn" or record.get("reconstruction"):
        return {}
    views = artifacts["views"]
    if "baseline" not in views:
        return {}
    return {row["candidate_id"]: row for row in (record.get("comparison") or {}).get("candidates", ())
            if row["candidate_id"] != "baseline" and row.get("metrics") is not None
            and row["status"] in ("improved", "unchanged", "tradeoff", "worsened")
            and views.get(row["candidate_id"], {}).get("layout")}


def _summary(record: dict) -> dict:
    """Elapsed time is derived at read time. Never update a stored run on polling."""
    summary = {"status": "succeeded", "error": None, **record}
    start = record.get("started_at") or record.get("created_at")
    end = utc_now() if summary["status"] in ("queued", "running") else record.get("updated_at")
    try:
        elapsed = datetime.fromisoformat(end) - datetime.fromisoformat(start)
        summary["elapsed_s"] = round(max(0.0, elapsed.total_seconds()), 3)
    except (TypeError, ValueError):
        pass  # Historical imports may lack timestamps.
    return summary


class AppService:
    def __init__(
        self,
        database_path: str | Path,
        *,
        team_fixtures: Path | None = None,
        model_path: Path | None = None,
    ) -> None:
        self.team_fixtures = team_fixtures
        self.model_path = model_path
        self._jobs_lock = RLock()
        self._jobs: dict[str, tuple[Event, Future]] = {}
        self._retrying: set[str] = set()
        self._closing = False
        self._lease = database_lease(database_path)
        try:
            self.store = Store(database_path)
            self._recover_interrupted_runs()
            self.store.interrupt_floorplan_parses(utc_now())
            self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="crowdturb-run")
        except BaseException:
            self._lease.close()
            raise

    def close(self) -> None:
        with self._jobs_lock:
            self._closing = True
        self.executor.shutdown(wait=True, cancel_futures=False)
        self._lease.close()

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

    def confirm_building(self, scene: dict, *, source_run=None, source_candidate=None, saved_sources=None,
                         recorded_start=None) -> dict:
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
        validated = (self.validate_scene(scene) if recorded_start is None
                     else self.validate_scene(scene, recorded_start=recorded_start))
        normalized = validated["scene"]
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
        if record["status"] != "succeeded":
            raise ApiError(409, "candidate_unavailable", "此方案没有可以应用的已评估场景。")
        rows = (record.get("comparison") or {}).get("candidates", ())
        row = next((row for row in rows if row["candidate_id"] == candidate_id), {})
        recorded_start = None
        if scene is None:
            if candidate_id not in _archived_layout_options(record, artifacts):
                raise ApiError(409, "candidate_unavailable", "此记录没有可保存的修改布局。")
            from packages.analysis.crowdturb_analysis.comparison import comparability_errors

            view = artifacts["views"][candidate_id]
            scene, trace = view["layout"], view["trajectory"]
            try:
                check_candidate(scene, row)
                view_entry(candidate_id, view, scene)
                if (row["metrics"] != view["analysis"]["metrics"]
                        or comparability_errors(artifacts["views"]["baseline"]["trajectory"], trace)):
                    raise ValueError("修改方案的指标或计算条件与原记录不一致。")
            except (ValueError, KeyError, TypeError, IndexError) as exc:
                raise ApiError(422, "candidate_not_verified", f"保存前无法核对修改方案：{exc}") from exc
            recorded_start = {"input_hash": trace["input_hash"], "agents": trace["frames"][0]["agents"]}
        # A historical version number can be from a different database. Resolve
        # archived floorplan sources by their own hashes in confirm_building.
        base_revision = None
        if recorded_start is None:
            base_revision = row.get("candidate_revision") or record.get("confirmed_scene_revision")
        original = self.store.get_confirmed_building(base_revision) if base_revision else None
        return self.confirm_building(
            scene, source_run=run_id, source_candidate=candidate_id,
            saved_sources=original.get("floorplan_sources", []) if original else None,
            recorded_start=recorded_start,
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

    def validate_scene(self, scene, *, recorded_start=None):
        if self.team_fixtures is None:
            raise ApiError(503, "team_modules_unavailable", "请配置团队模块目录。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_scene", "请提供完整双层场景。")
        try:
            if recorded_start is None:
                return _run_workbench_worker(self.team_fixtures, scene, ["--validate-scene"])
            return _run_workbench_worker(self.team_fixtures, {"scene": scene, "recorded_start": recorded_start},
                                         ["--validate-saved-candidate"])
        except ResourceBudgetExceeded as error:
            raise ApiError(422, "resource_budget_exceeded", str(error)) from error
        except TimeoutError as error:
            raise ApiError(503, "validation_timeout", "本次布局和起点检查达到实际耗时预算，尚未取得完整检查结果；草稿保留，不能据此认定布局无效。") from error
        except ValueError as error:
            raise ApiError(422, "invalid_scene", str(error)) from error

    def compare_preview(self, run_id: str, request: dict, *, retry_of=None) -> dict:
        record, artifacts = self.get_preview(run_id)
        if record["status"] != "succeeded" or record["source"] != "stddn" or "baseline" not in artifacts["views"]:
            raise ApiError(409, "baseline_unavailable", "请使用已经完成的真实运行结果发起方案对比。")
        optimization = request.get("optimization")
        revision = request.get("candidate_revision")
        candidate = None
        if "candidate_revision" in request or "candidate_revisions" in request:
            batch = "candidate_revisions" in request
            revisions = request["candidate_revisions"] if batch else [revision]
            if ("optimization" in request or batch and "candidate_revision" in request
                    or not isinstance(revisions, list) or not (2 if batch else 1) <= len(revisions) <= 6
                    or any(type(value) is not int or not 1 <= value <= 2**63 - 1 for value in revisions)
                    or len(set(revisions)) != len(revisions)):
                raise ApiError(400, "invalid_comparison", "请选择 1 至 6 个不同的已保存布局版本。")
            layouts = [self.get_confirmed_building(value) for value in revisions]
            for layout in layouts:
                for old, new in zip(artifacts["scene"]["floors"], layout["floors"]):
                    if old["crowd"] != new["crowd"] or old["params"] != new["params"]:
                        if batch:
                            new.update(crowd=old["crowd"], params=old["params"])
                            continue
                        revision = layout["meta"]["revision"]
                        raise ApiError(422, "different_run_conditions", f"V{revision} 的人群设置或运行参数与原方案不同。请从原布局复制并仅修改建筑。")
            candidate = layouts if batch else layouts[0]
        elif not isinstance(optimization, dict) or not ("combination" in optimization
                                                          or isinstance(optimization.get("parameter"), dict)):
            raise ApiError(400, "comparison_parameter_required", "请选择要调整的构件参数。")
        origin = artifacts.get("baseline_execution") if record.get("baseline_run_id") else artifacts.get("execution")
        return self.create_preview(artifacts["scene"], optimization, source=record, baseline_execution=origin,
                                   saved_baseline=artifacts["views"]["baseline"], candidate=candidate, retry_of=retry_of)

    def create_preview(self, scene: dict, optimization=None, *, baseline_only=False, source=None,
                       saved_baseline=None, candidate=None, baseline_execution=None, retry_of=None) -> dict:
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
        if retry_of:
            record["retry_of"] = retry_of
        if source is not None:
            record["baseline_run_id"] = source["run_id"]
        if isinstance(candidate, list):
            record["candidate_revisions"] = [layout["meta"]["revision"] for layout in candidate]
        elif candidate is not None:
            record["candidate_revision"] = candidate["meta"]["revision"]
        revision = meta.get("revision")
        if type(revision) is int and 1 <= revision <= 2**63 - 1:
            confirmed = self.store.get_confirmed_building(revision)
            if confirmed and all(confirmed[key] == scene.get(key) for key in ("floors", "stair")):
                record["confirmed_scene_revision"] = revision
                record["floorplan_images"] = [item["image"] for item in confirmed.get("floorplan_sources", [])]
        run_id = record["run_id"]
        cancelled = Event()

        def release_job(_future):
            with self._jobs_lock:
                self._jobs.pop(run_id, None)
                self._retrying.discard(retry_of)

        with self._jobs_lock:
            if self._closing:
                raise ApiError(503, "service_stopping", "服务正在停止，请重启后提交。")
            try:
                self.store.save_run(record, {"scene": scene, "views": {}})
            except sqlite3.Error as exc:
                raise ApiError(503, "run_storage_unavailable", "无法保存运行输入，任务未提交。请检查数据库和磁盘空间。") from exc
            future = self.executor.submit(self._run_preview, record, scene, saved_baseline, candidate,
                                          baseline_execution, cancelled)
            self._jobs[run_id] = (cancelled, future)
            future.add_done_callback(release_job)
        return record

    def cancel_preview(self, run_id: str) -> dict:
        with self._jobs_lock:
            record, _ = self.get_preview(run_id)
            if (record.get("error") or {}).get("code") == "task_cancelled":
                return record
            if record["status"] not in ("queued", "running") or run_id not in self._jobs:
                raise ApiError(409, "run_not_active", "只能取消此服务中正在排队或计算的任务。")
            cancelled, future = self._jobs[run_id]
            record.pop("elapsed_s", None)
            try:
                self._fail_preview(record, "task_cancelled", "已取消本次计算，原始输入已保留。")
            except sqlite3.Error as exc:
                raise ApiError(503, "run_storage_unavailable", "取消状态未能保存，任务仍在执行。") from exc
            # Cancel a queued future immediately. A running subprocess checks the
            # event on every poll, even when there are no new progress messages.
            cancelled.set()
            future.cancel()
            return self.get_preview(run_id)[0]

    def retry_preview(self, run_id: str) -> dict:
        record, artifacts = self.get_preview(run_id)
        if record["status"] != "failed" or record.get("source") != "stddn":
            raise ApiError(409, "retry_unavailable", "只能重试失败或已取消的 STDDN 任务。")
        with self._jobs_lock:
            if run_id in self._retrying:
                raise ApiError(409, "retry_active", "已有重试任务在排队或计算，请查看运行记录。")
            self._retrying.add(run_id)
        try:
            source = record.get("baseline_run_id")
            if source:
                # Reapply the same preconditions as a new comparison. Never
                # substitute the latest layout for an unavailable revision.
                request = {key: record[key] for key in ("candidate_revision", "candidate_revisions") if key in record}
                if not request:
                    request = {"optimization": record.get("optimization")}
                try:
                    return self.compare_preview(source, request, retry_of=run_id)
                except ApiError as exc:
                    if exc.status not in (400, 404, 409, 410):
                        raise
                    raise ApiError(409, "retry_unavailable", "原基准、候选版本或对比参数不可用，请重新选择方案。") from exc
            if "candidate_revision" in record or ("optimization" not in record and not record.get("baseline_only")):
                raise ApiError(409, "retry_unavailable", "旧记录缺少运行方式或来源，请检查原始输入后重新提交。")
            return self.create_preview(artifacts["scene"], record.get("optimization"),
                                       baseline_only=record.get("baseline_only", False), retry_of=run_id)
        except BaseException:
            with self._jobs_lock:
                self._retrying.discard(run_id)
            raise

    def _save_preview(self, record: dict, artifacts=None) -> None:
        # Serialize final publication with cancellation. A late progress update,
        # failure or successful subprocess exit cannot overwrite an accepted cancel.
        with self._jobs_lock:
            job = self._jobs.get(record["run_id"])
            if not job or not job[0].is_set():
                self.store.update_run(record, artifacts)

    def _run_preview(self, queued: dict, scene: dict, saved_baseline=None, candidate=None,
                     baseline_execution=None, cancelled=None) -> None:
        now = utc_now()
        record = {**queued, "status": "running", "started_at": now, "updated_at": now,
                  "progress": {"stage": "preparing"}}

        def save_progress(progress):
            record.update(progress=progress, updated_at=utc_now())
            self._save_preview(record)

        try:
            self._save_preview(record)
            if cancelled is not None and cancelled.is_set():
                return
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
                                  on_progress=save_progress, cancel_event=cancelled, **options)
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
            self._save_preview(completed, {
                "scene": preview["scene"], "views": preview["views"], "editable_scenes": preview["editable_scenes"],
                "execution": context, "baseline_execution": baseline_execution,
            })
        except CancelledError:
            return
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
        self._save_preview({
            **record, "status": "failed", "updated_at": utc_now(),
            "error": {"code": code, "message": message},
        })

    def list_previews(self) -> list[dict]:
        return [
            _summary(run)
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
        summary = _summary(record)
        summary.setdefault("baseline_stair_width_m", artifacts["scene"].get("stair", {}).get("width_m"))
        archived = _archived_layout_options(record, artifacts)
        if archived:
            summary["applicable_candidates"] = list(dict.fromkeys([*summary.get("applicable_candidates", ()), *archived]))
        return summary, artifacts

    def export_preview(self, run_id, target):
        try:
            record, artifacts = self.get_preview(run_id)
            if record["status"] != "succeeded" or record.get("source") != "stddn":
                raise ApiError(409, "archive_unavailable", "只能导出已完成的 STDDN 运行。")
            name = filename(run_id)
            write_archive(target, run_id, record, artifacts, current_recommendation=True)
            return name
        except ArchiveError as exc:
            raise ApiError(422, "invalid_archive", str(exc)) from exc
        except (json.JSONDecodeError, KeyError, TypeError, AttributeError) as exc:
            raise ApiError(422, "invalid_archive", "归档记录损坏，无法导出。") from exc
        except (sqlite3.Error, OSError) as exc:
            raise ApiError(503, "archive_io_error", "暂时无法读取或打包运行记录，请检查磁盘空间后重试。") from exc

    @staticmethod
    def preview_exit_times(artifacts):
        """Summarize saved exit events without transferring every view's frames."""
        from packages.analysis.crowdturb_analysis.recommendation import completion_times

        return completion_times(artifacts["views"])

    @staticmethod
    def preview_recommendation(comparison, artifacts):
        from packages.analysis.crowdturb_analysis.recommendation import BUILDING_COMPARISON, recommend

        if comparison["format"] == BUILDING_COMPARISON:
            return comparison["recommendation"]
        try:
            return recommend(artifacts["views"], comparison["baseline_metrics"], comparison["candidates"])
        except (ValueError, TypeError, KeyError) as error:
            raise ApiError(422, "recommendation_unavailable", "保存记录缺少有效的方案指标或离场事件。") from error

    @staticmethod
    def preview_diagnostics(artifacts, view_key, view):
        from packages.analysis.crowdturb_analysis.diagnostics import crowd_diagnostics

        layout = view.get("layout") or (artifacts["scene"] if view_key == "baseline"
                                        else artifacts.get("editable_scenes", {}).get(view_key))
        if not layout or view["trajectory"]["source"] != "stddn":
            raise ApiError(422, "diagnostics_unavailable", "这条记录缺少与轨迹对应的原生布局，无法做区域诊断。")
        if not _diagnostics_slot.acquire(blocking=False):
            raise ApiError(409, "diagnostics_busy", "正在分析另一条记录，请稍后重试。")
        try:
            return crowd_diagnostics(view["trajectory"], view["scene"], layout)
        finally:
            _diagnostics_slot.release()

    def _recover_interrupted_runs(self) -> None:
        for record in self.store.list_runs():
            if _is_workbench(record) and record.get("status") in ("queued", "running"):
                self._fail_preview(record, "task_interrupted", "服务在评估完成前重启，请重新提交。")
