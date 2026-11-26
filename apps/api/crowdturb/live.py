"""Session boundary for the interactive two-floor STDDN simulation."""

from collections import OrderedDict
from secrets import token_urlsafe
from threading import Lock
from time import monotonic

from .service import ApiError


SESSION_TTL_SECONDS = 1800
MAX_SESSIONS = 16


class LiveSimulationService:
    def __init__(self, model):
        from packages.solver.building import (
            BUILDING_BOUNDS, DEFAULT_BUILDING, DEFAULT_RATES, DT, FLOOR_HEIGHT, MAX_PEOPLE,
            BuildingSimulation, parse_building,
        )

        self._model = model
        self._simulation_type = BuildingSimulation
        self._layout = parse_building(DEFAULT_BUILDING)
        self._sessions = OrderedDict()
        self._lock = Lock()
        scene, stair, plans = self._layout
        self._source = {"schema_version": "1.0.0", "source": "stddn", "model_sha256": model.model_sha256}
        self._meta = {
            **self._source,
            "runtime": "ONNX Runtime", "device": "CPU", "dt": DT,
            "bounds": BUILDING_BOUNDS, "height": FLOOR_HEIGHT, "capacity": MAX_PEOPLE,
            "rates": DEFAULT_RATES, "scene": scene, "opening": stair.opening,
            "routes": [[plan.line for plan in pair] for pair in plans],
        }

    def meta(self):
        return self._meta

    def frame(self, command):
        for key in ("running", "reset"):
            if key in command and type(command[key]) is not bool:
                raise ApiError(400, "invalid_simulation_command", f"{key} 必须是布尔值。")
        token = command.get("session")
        if token is not None and (not isinstance(token, str) or len(token) != 22):
            raise ApiError(400, "invalid_simulation_session", "仿真会话编号无效。")

        with self._lock:
            now = monotonic()
            while self._sessions and now - next(iter(self._sessions.values()))[1] > SESSION_TTL_SECONDS:
                self._sessions.popitem(last=False)
            if token is None:
                token = token_urlsafe(16)
                simulator = self._simulation_type(self._model, self._layout)
                command = {**command, "scene_meta": True}
            elif token in self._sessions:
                simulator, _ = self._sessions[token]
            else:
                raise ApiError(409, "simulation_session_expired", "仿真会话已失效，请重新开始这次模拟。")

            try:
                frame = simulator.frame(command)
            except ValueError as error:
                raise ApiError(400, "invalid_simulation_command", str(error)) from error
            except Exception:
                self._sessions.pop(token, None)
                raise

            self._sessions[token] = simulator, monotonic()
            self._sessions.move_to_end(token)
            if len(self._sessions) > MAX_SESSIONS:
                self._sessions.popitem(last=False)

        return {**frame, **self._source, "session": token}
