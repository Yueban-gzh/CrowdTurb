"""Manage isolated, client-clocked live workbench sessions."""

from collections import OrderedDict
from dataclasses import dataclass, field
import logging
from threading import Lock
from time import monotonic
from uuid import uuid4

from .service import ApiError
from .workbench import run_live_layout


LOGGER = logging.getLogger(__name__)
SESSION_TTL = 1800
MAX_SESSIONS = 8


@dataclass
class LiveSession:
    identifier: str
    crowd: object
    dt: float
    capacity: int
    seed: int
    lock: Lock = field(default_factory=Lock)
    version: int = 1
    layout_version: int = 1
    running: bool = True
    last_step: float = 0

    def snapshot(self, *, include_layout=False):
        payload = {"schema_version": "1.0.0", "live_id": self.identifier, "source": "stddn",
                   "model_sha256": self.crowd.model.model_sha256, "version": self.version,
                   "layout_version": self.layout_version, "seed": self.seed,
                   "dt": self.dt, "capacity": self.capacity, "running": self.running,
                   "rates": self.crowd.rates, "frame": self.crowd.frame()}
        if include_layout:
            layout = self.crowd.layout
            bundle = {**layout.bundle, "scene_revision": self.layout_version}
            payload.update(layout=bundle, scene=layout.definition["scene"], threshold=layout.definition["threshold"])
        return payload


class LiveWorkbench:
    def __init__(self, team_root, model_path):
        self.team_root = team_root
        self.model_path = model_path
        self._model = None
        self._model_lock = Lock()
        self._lock = Lock()
        self._sessions = OrderedDict()

    def _layout(self, scene):
        if self.team_root is None or self.model_path is None:
            raise ApiError(503, "live_not_configured", "实时仿真需要工作台团队组件和 STDDN 权重。")
        if not isinstance(scene, dict):
            raise ApiError(400, "invalid_live_scene", "请提供工作台布局。")
        try:
            return run_live_layout(self.team_root, scene)
        except TimeoutError as error:
            raise ApiError(504, "live_layout_timeout", "布局校验超时，请缩小场景后重试。") from error
        except ValueError as error:
            raise ApiError(422, "invalid_live_scene", str(error)) from error

    def _load_model(self):
        with self._model_lock:
            if self._model is None:
                try:
                    from packages.solver.stddn import StddnModel

                    self._model = StddnModel(self.model_path)
                except Exception as error:
                    raise ApiError(503, "live_model_unavailable", f"STDDN 模型无法加载：{error}") from error
            return self._model

    def start(self, payload):
        definition = self._layout(payload.get("scene"))
        model = self._load_model()
        from packages.solver.live import DT, MAX_PEOPLE, LiveCrowd

        seed = uuid4().int & 0xFFFFFFFF
        try:
            crowd = LiveCrowd(model, definition, rates=payload.get("rates"), seed=seed)
        except ValueError as error:
            raise ApiError(422, "invalid_live_scene", str(error)) from error
        identifier = uuid4().hex
        session = LiveSession(identifier, crowd, DT, MAX_PEOPLE, seed)
        with self._lock:
            self._prune(monotonic())
            self._sessions[identifier] = session, monotonic()
            if len(self._sessions) > MAX_SESSIONS:
                self._sessions.popitem(last=False)
        return session.snapshot(include_layout=True)

    def _prune(self, now):
        while self._sessions and now - next(iter(self._sessions.values()))[1] > SESSION_TTL:
            self._sessions.popitem(last=False)

    def _session(self, identifier):
        with self._lock:
            now = monotonic()
            self._prune(now)
            record = self._sessions.get(identifier)
            if record is None:
                raise ApiError(404, "live_session_expired", "实时会话已结束，请从当前布局重新开始。")
            session, _ = record
            self._sessions[identifier] = session, now
            self._sessions.move_to_end(identifier)
            return session

    def current(self, identifier):
        session = self._session(identifier)
        with session.lock:
            return session.snapshot(include_layout=True)

    def advance(self, identifier, payload):
        version, step = payload.get("version"), payload.get("step")
        if type(version) is not int or type(step) is not int:
            raise ApiError(400, "invalid_live_tick", "实时请求缺少版本或帧号。")
        session = self._session(identifier)
        with session.lock:
            now = monotonic()
            if (session.running and session.version == version and session.crowd.tick == step
                    and now - session.last_step >= session.dt * 0.92):
                try:
                    session.crowd.advance()
                except Exception as error:
                    session.running = False
                    LOGGER.exception("Live crowd advance failed at simulation step %s", step)
                    raise ApiError(500, "live_inference_failed", str(error)) from error
                session.last_step = now
            return session.snapshot()

    def controls(self, identifier, payload):
        for key in ("running", "reset"):
            if key in payload and type(payload[key]) is not bool:
                raise ApiError(400, "invalid_live_control", f"{key} 必须为布尔值。")
        session = self._session(identifier)
        with session.lock:
            try:
                if "rates" in payload:
                    session.crowd.set_rates(payload["rates"])
                if payload.get("reset"):
                    session.crowd.reset()
                    session.version += 1
                    session.last_step = 0
                if "running" in payload:
                    session.running = payload["running"]
            except ValueError as error:
                raise ApiError(422, "invalid_live_control", str(error)) from error
            return session.snapshot()

    def replace_layout(self, identifier, payload):
        session = self._session(identifier)
        definition = self._layout(payload.get("scene"))
        with session.lock:
            if payload.get("version") != session.version:
                raise ApiError(409, "stale_live_layout", "实时布局已更新，请重试。")
            try:
                session.crowd.replace_layout(definition)
            except ValueError as error:
                raise ApiError(422, "live_layout_conflict", str(error)) from error
            session.version += 1
            session.layout_version += 1
            return session.snapshot(include_layout=True)
