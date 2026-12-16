"""Small HTTP boundary around the double-floor workbench service."""

from __future__ import annotations

import argparse
import gzip
import json
import shutil
import sys
from tempfile import SpooledTemporaryFile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from .floorplans import MAX_IMAGE_BYTES
from .ifc_preview import MAX_IFC_BYTES
from .live_workbench import LiveWorkbench
from .service import ApiError, AppService
from .store import DatabaseInUse
from .team_assets import B_FILES, embedded_policy

WEB_ROOT = Path(__file__).resolve().parents[2] / "web"

MAX_BODY_BYTES = 2 * 1024 * 1024
# Each floor can carry A's compressed preview in base64.
MAX_BUILDING_BODY_BYTES = 4 * 1024 * 1024
STATIC_FILES = {
    "/scene-preview.html": ("scene-preview.html", "text/html; charset=utf-8"),
    "/scene-preview.js": ("scene-preview.js", "text/javascript; charset=utf-8"),
    "/scene-preview.css": ("scene-preview.css", "text/css; charset=utf-8"),
    "/prototype/lib/three.module.js": ("prototype/lib/three.module.js", "text/javascript; charset=utf-8"),
    "/prototype/lib/OrbitControls.js": ("prototype/lib/OrbitControls.js", "text/javascript; charset=utf-8"),
    "/scene-config/scenes/floorplan_review_demo.json": (
        "scene-config/scenes/floorplan_review_demo.json", "application/json; charset=utf-8",
    ),
    "/": ("landing.html", "text/html; charset=utf-8"),
    "/index.html": ("landing.html", "text/html; charset=utf-8"),
    "/landing": ("landing.html", "text/html; charset=utf-8"),
    "/landing.html": ("landing.html", "text/html; charset=utf-8"),
    "/landing.css": ("landing.css", "text/css; charset=utf-8"),
    "/landing.js": ("landing.js", "text/javascript; charset=utf-8"),
    "/lib/three.module.js": ("prototype/lib/three.module.js", "text/javascript; charset=utf-8"),
    "/workbench": ("workbench.html", "text/html; charset=utf-8"),
    "/workbench.html": ("workbench.html", "text/html; charset=utf-8"),
    "/workbench.js": ("workbench.js", "text/javascript; charset=utf-8"),
    "/workbench-floorplans.js": ("workbench-floorplans.js", "text/javascript; charset=utf-8"),
    "/workbench-files.js": ("workbench-files.js", "text/javascript; charset=utf-8"),
    "/workbench-optimization.js": ("workbench-optimization.js", "text/javascript; charset=utf-8"),
    "/workbench-entry.js": ("workbench-entry.js", "text/javascript; charset=utf-8"),
    "/workbench-city.js": ("workbench-city.js", "text/javascript; charset=utf-8"),
    "/workbench-sound.js": ("workbench-sound.js", "text/javascript; charset=utf-8"),
    "/workbench-api.js": ("workbench-api.js", "text/javascript; charset=utf-8"),
    "/trajectory-timing.js": ("trajectory-timing.js", "text/javascript; charset=utf-8"),
    "/workbench-building.js": ("workbench-building.js", "text/javascript; charset=utf-8"),
    "/workbench-live.js": ("workbench-live.js", "text/javascript; charset=utf-8"),
    "/workbench.css": ("workbench.css", "text/css; charset=utf-8"),
    "/editor-bridge.js": ("editor-bridge.js", "text/javascript; charset=utf-8"),
}


def _reject_nonfinite(value: str) -> None:
    raise ValueError(f"Non-finite JSON number: {value}")


def make_handler(service: AppService, static_root: Path, viewer_root: Path | None = None):
    live = LiveWorkbench(service.team_fixtures, service.model_path)
    analyze_field = None
    if service.team_fixtures is not None:
        from .workbench import set_team_paths

        set_team_paths(service.team_fixtures)
        try:
            from crowdturb_analysis.core import analyze as analyze_field
        except ImportError:
            pass

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self) -> None:  # noqa: N802
            self._dispatch("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._dispatch("POST")

        def _dispatch(self, method: str) -> None:
            try:
                url = urlsplit(self.path)
                path = url.path
                if method == "GET" and path.startswith(("/editor/", "/viewer/")):
                    self._team_asset(path)
                    return
                if path in STATIC_FILES and method == "GET":
                    self._static(path)
                    return
                if path == "/favicon.ico" and method == "GET":
                    self._send_bytes(HTTPStatus.NO_CONTENT, b"", "image/x-icon")
                    return
                if not path.startswith("/api/"):
                    raise ApiError(404, "not_found", "请求的页面或接口不存在。")
                parts = path.strip("/").split("/")
                if (method == "GET" and len(parts) == 5 and parts[:3] == ["api", "workbench", "runs"]
                        and parts[4] == "archive"):
                    # Finish validation and compression before sending any successful response.
                    with SpooledTemporaryFile(max_size=4 * 1024 * 1024) as archive:
                        name = service.export_preview(unquote(parts[3]), archive)
                        size = archive.seek(0, 2)
                        archive.seek(0)
                        self._headers(HTTPStatus.OK, size, "application/zip", attachment=name)
                        shutil.copyfileobj(archive, self.wfile, length=128 * 1024)
                    return
                if method == "POST" and path == "/api/workbench/archives/inspect":
                    from .archive_review import inspect_archive

                    try:
                        raw = self._read_body(32 * 1024 * 1024, "归档 ZIP 不得超过 32 MiB。")
                    except ApiError:
                        self.close_connection = True
                        raise
                    self._json(HTTPStatus.OK, inspect_archive(raw))
                    return
                if method == "POST" and path == "/api/workbench/ifc/preview":
                    try:
                        original = self._read_body(MAX_IFC_BYTES, "IFC 文件须不超过 32 MiB。")
                    except ApiError:
                        self.close_connection = True
                        raise
                    self._json(HTTPStatus.OK, service.preview_ifc(original))
                    return
                floorplans = "/api/workbench/floorplans"
                if path == floorplans and method == "POST":
                    query = parse_qs(url.query)
                    image = service.upload_floorplan(
                        query.get("floor", [""])[0], query.get("filename", [""])[0],
                        self._read_body(MAX_IMAGE_BYTES, "平面图须不超过 8 MiB。"),
                    )
                    self._json(HTTPStatus.CREATED, {"image": image})
                    return
                if path == floorplans and method == "GET":
                    query = parse_qs(url.query)
                    if "sha256" in query:
                        floor = query.get("floor", [""])[0]
                        digest = query["sha256"][0]
                        filename = query.get("filename", [""])[0]
                        if floor not in ("0", "1") or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest) or not filename:
                            raise ApiError(400, "invalid_floorplan_lookup", "图纸来源信息不完整。")
                        image = service.store.find_floorplan(int(floor), digest, filename)
                        self._json(HTTPStatus.OK, {"images": [image] if image else []})
                    else:
                        self._json(HTTPStatus.OK, {"images": service.store.latest_floorplans()})
                    return
                if method == "GET" and path.startswith(floorplans + "/") and path.endswith("/original"):
                    image_id = path[len(floorplans) + 1:-len("/original")]
                    image, original = service.get_floorplan(image_id)
                    self._send_bytes(HTTPStatus.OK, original, image["media_type"])
                    return
                building_request = path.rstrip("/") in {
                    "/api/workbench/scene/confirmed", "/api/workbench/scene/validate",
                    "/api/workbench/runs", "/api/workbench/live",
                } or (path.startswith("/api/workbench/live/") and path.endswith("/layout"))
                payload = self._json_body(building_request) if method == "POST" else None
                data, status = self._api(method, path, payload)
                self._json(status, data)
            except ApiError as exc:
                self._json(exc.status, {"error": {"code": exc.code, "message": exc.message}})
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:  # pragma: no cover - final HTTP boundary
                print(f"Unhandled HTTP error: {type(exc).__name__}: {exc}", file=sys.stderr)
                self._json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": {"code": "internal_error", "message": "服务内部错误。"}},
                )

        def _api(self, method: str, path: str, payload: dict | None) -> tuple[dict, int]:
            parts = [unquote(part) for part in path.split("/") if part]

            if method == "GET" and parts == ["api", "health"]:
                return service.health(), HTTPStatus.OK

            if parts == ["api", "workbench", "scene"] and method == "GET":
                return {"building": service.get_workbench_scene(), "source": "stddn"}, HTTPStatus.OK

            if parts == ["api", "workbench", "scene", "confirmed"]:
                if method == "POST":
                    return {"building": service.confirm_building(payload.get("scene"))}, HTTPStatus.CREATED
                return {"building": service.store.latest_confirmed_building()}, HTTPStatus.OK

            if method == "GET" and parts[:4] == ["api", "workbench", "scene", "confirmed"] and len(parts) == 5:
                revision = parts[4]
                if not revision.isascii() or not revision.isdecimal() or len(revision) > 19:
                    raise ApiError(404, "building_not_found", "未找到该双层场景版本。")
                return {"building": service.get_confirmed_building(int(revision))}, HTTPStatus.OK

            if len(parts) == 5 and parts[:3] == ["api", "workbench", "floorplans"] and parts[4] == "draft":
                if method == "POST":
                    service.save_floorplan_draft(parts[3], payload)
                    return {"source": "imported"}, HTTPStatus.CREATED
                draft = service.store.get_floorplan_draft(parts[3])
                if draft is None:
                    raise ApiError(404, "draft_not_found", "这张原图没有已保存的识别草稿。")
                return {"source": "imported", "draft": draft}, HTTPStatus.OK

            if len(parts) == 5 and parts[:3] == ["api", "workbench", "floorplans"] and parts[4] == "parse":
                if method == "POST":
                    return {"job": service.start_floorplan_parse(parts[3])}, HTTPStatus.ACCEPTED
                return {"job": service.store.get_floorplan_parse(parts[3])}, HTTPStatus.OK
            if parts == ["api", "workbench", "scene", "validate"] and method == "POST":
                return service.validate_scene(payload.get("scene")), HTTPStatus.OK

            if parts == ["api", "workbench", "runs"]:
                if method == "POST":
                    return {"run": service.create_preview(payload.get("scene"), payload.get("optimization"),
                                                          baseline_only=payload.get("baseline_only", False))}, HTTPStatus.ACCEPTED
                return {"runs": service.list_previews()}, HTTPStatus.OK

            if method == "POST" and len(parts) == 5 and parts[:3] == ["api", "workbench", "runs"]:
                if parts[4] == "compare":
                    return {"run": service.compare_preview(parts[3], payload)}, HTTPStatus.ACCEPTED
                if parts[4] in ("cancel", "retry") and payload:
                    raise ApiError(400, "unexpected_fields", "取消与重试只接受空对象，不能更换任务参数。")
                if parts[4] == "cancel":
                    return {"run": service.cancel_preview(parts[3])}, HTTPStatus.OK
                if parts[4] == "retry":
                    return {"run": service.retry_preview(parts[3])}, HTTPStatus.ACCEPTED

            if (method == "POST" and len(parts) == 7 and parts[:3] == ["api", "workbench", "runs"]
                    and parts[4] == "views" and parts[6] == "apply"):
                return {"building": service.apply_candidate(parts[3], parts[5])}, HTTPStatus.CREATED

            if parts[:3] == ["api", "workbench", "live"]:
                if method == "POST" and len(parts) == 3:
                    return live.start(payload), HTTPStatus.CREATED
                if method == "GET" and len(parts) == 4:
                    return live.current(parts[3]), HTTPStatus.OK
                if method == "POST" and len(parts) == 5:
                    actions = {"step": live.advance, "controls": live.controls, "layout": live.replace_layout}
                    if parts[4] in actions:
                        return actions[parts[4]](parts[3], payload), HTTPStatus.OK

            if parts[:3] == ["api", "workbench", "runs"] and method == "GET" and len(parts) >= 4:
                record, artifacts = service.get_preview(parts[3])
                if len(parts) == 4:
                    return {"run": record, "scene": artifacts["scene"], "source": "stddn"}, HTTPStatus.OK
                if len(parts) in (6, 7) and parts[4] == "views":
                    if record["status"] != "succeeded":
                        raise ApiError(409, "preview_unavailable", "这次评估还没有可播放的结果。")
                    view = artifacts["views"].get(parts[5], {})
                    if view and len(parts) == 6:
                        prefix = f"/api/workbench/runs/{parts[3]}/views/{parts[5]}"
                        manifest = {
                            "schema_version": "1.0.0",
                            "run_id": record["run_id"],
                            "view": parts[5],
                            "source": record["source"],
                            "input_hash": view["trajectory"]["input_hash"],
                            "scene_id": view["trajectory"]["scene_id"],
                            "scene_revision": view["trajectory"]["scene_revision"],
                            "model_sha256": view["trajectory"]["model_sha256"],
                            "artifacts": {name: f"{prefix}/{name}" for name in view},
                        }
                        if analyze_field is not None:
                            manifest["artifacts"]["field"] = f"{prefix}/field"
                            manifest["aggregation"] = {"method": "cell", "field_loading": "on_demand"}
                        return manifest, HTTPStatus.OK
                    if analyze_field is not None and view and len(parts) == 7 and parts[6] == "field":
                        from packages.solver.resources import check_analysis_workspace, ResourceBudgetExceeded
                        grid = view["trajectory"]["grid"]
                        try:
                            check_analysis_workspace(grid["nx"] * grid["ny"], len(view["trajectory"]["frames"]), include_field=True)
                        except ResourceBudgetExceeded as error:
                            raise ApiError(413, "resource_budget_exceeded", str(error)) from error
                        threshold = view["analysis"]["threshold"]
                        field, _ = analyze_field(view["trajectory"], threshold["value"], threshold["basis"])
                        return field, HTTPStatus.OK
                    if len(parts) == 7 and parts[6] in view:
                        return view[parts[6]], HTTPStatus.OK
                raise ApiError(404, "preview_artifact_not_found", "未找到该预演产物。")

            if method not in ("GET", "POST"):
                raise ApiError(405, "method_not_allowed", "不支持该 HTTP 方法。")
            raise ApiError(404, "not_found", "请求的接口不存在。")

        def _read_body(self, limit: int, size_error: str) -> bytes:
            length_text = self.headers.get("Content-Length", "0")
            try:
                length = int(length_text)
            except ValueError as exc:
                raise ApiError(400, "invalid_content_length", "Content-Length 无效。") from exc
            if length < 0 or length > limit:
                raise ApiError(413, "request_too_large", size_error)
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise ApiError(400, "incomplete_body", "请求体接收不完整。")
            return raw

        def _json_body(self, building_request: bool = False) -> dict:
            limit = MAX_BUILDING_BODY_BYTES if building_request else MAX_BODY_BYTES
            raw = self._read_body(limit, f"请求体超过 {limit // (1024 * 1024)} MiB 限制。")
            try:
                payload = json.loads(raw.decode("utf-8"), parse_constant=_reject_nonfinite)
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                raise ApiError(400, "invalid_json", f"请求体不是有效 JSON：{exc}") from exc
            if not isinstance(payload, dict):
                raise ApiError(400, "invalid_request", "请求体必须是 JSON 对象。")
            return payload

        def _static(self, path: str) -> None:
            filename, content_type = STATIC_FILES[path]
            file_path = static_root / filename
            try:
                content = file_path.read_bytes()
            except OSError as exc:
                raise ApiError(500, "static_asset_missing", f"缺少页面资源 {filename}。") from exc
            policy = embedded_policy(content.decode("utf-8")) if path == "/scene-preview.html" else None
            self._send_bytes(HTTPStatus.OK, content, content_type, policy=policy)

        def _team_asset(self, path: str) -> None:
            policy = None
            try:
                if path == "/editor/index.html" and service.team_fixtures:
                    source = service.team_fixtures / "apps/web/scene-config/editor/editor.html"
                    html = source.read_text(encoding="utf-8").replace(
                        "</body>", '<script src="/editor-bridge.js"></script></body>', 1
                    )
                    content_type = "text/html; charset=utf-8"
                    content = html.encode("utf-8")
                    policy = embedded_policy(html)
                elif path == "/editor/floorplan-core.js" and service.team_fixtures:
                    source = service.team_fixtures / "apps/web/scene-config/editor/floorplan-core.js"
                    content_type = "text/javascript; charset=utf-8"
                    content = source.read_bytes()
                elif viewer_root and path.startswith("/viewer/") and path[8:] in B_FILES:
                    name = path[8:]
                    source = viewer_root / "apps/web/prototype" / name
                    content_type = B_FILES[name]
                    content = source.read_bytes()
                    if name == "index.html":
                        policy = embedded_policy(content.decode("utf-8"))
                else:
                    raise ApiError(404, "team_asset_not_found", "未配置团队模块资源。")
            except (OSError, ValueError) as error:
                raise ApiError(503, "team_asset_unavailable", str(error)) from error
            self._send_bytes(HTTPStatus.OK, content, content_type, policy=policy)

        def _json(self, status: int, payload: dict) -> None:
            content = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            encoding = None
            if len(content) >= 64 * 1024:
                for entry in self.headers.get("Accept-Encoding", "").split(","):
                    name, _, parameter = entry.strip().partition(";")
                    if name.casefold() != "gzip":
                        continue
                    try:
                        quality = float(parameter.strip().removeprefix("q=")) if parameter else 1
                    except ValueError:
                        continue
                    if 0 < quality <= 1:
                        content = gzip.compress(content, compresslevel=3, mtime=0)
                        encoding = "gzip"
                        break
            self._send_bytes(status, content, "application/json; charset=utf-8", encoding=encoding)

        def _send_bytes(self, status: int, content: bytes, content_type: str, *, policy=None, encoding=None) -> None:
            self._headers(status, len(content), content_type, policy=policy, encoding=encoding)
            if content:
                self.wfile.write(content)

        def _headers(self, status, size, content_type, *, policy=None, encoding=None, attachment=None):
            self.send_response(int(status))
            self.send_header("Content-Type", content_type)
            if attachment:
                self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
            if encoding is not None:
                self.send_header("Content-Encoding", encoding)
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "SAMEORIGIN" if policy else "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                policy or "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            )
            self.send_header("Connection", "close")
            self.close_connection = True
            self.end_headers()

        def log_message(self, format: str, *args) -> None:
            print(f"{self.address_string()} - {format % args}")

        def log_request(self, code="-", size="-") -> None:
            if str(code) != "200" or not self.path.startswith("/api/workbench/live/") or not self.path.endswith("/step"):
                super().log_request(code, size)

    return Handler


class ApiServer:
    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8000,
        database_path: str | Path = "data/workbench.sqlite3",
        static_root: Path = WEB_ROOT,
        team_fixtures: Path | None = None,
        viewer_root: Path | None = None,
        model_path: Path | None = None,
    ) -> None:
        if model_path is None or not Path(model_path).is_file():
            raise ValueError("双层工作台需要本地 STDDN ONNX 权重。")
        self.service = AppService(database_path, team_fixtures=team_fixtures, model_path=model_path)
        try:
            self.httpd = ThreadingHTTPServer((host, port), make_handler(self.service, static_root, viewer_root))
        except BaseException:
            self.service.close()
            raise
        self.httpd.daemon_threads = True

    @property
    def host(self) -> str:
        return str(self.httpd.server_address[0])

    @property
    def port(self) -> int:
        return int(self.httpd.server_address[1])

    @property
    def url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def serve_forever(self) -> None:
        self.httpd.serve_forever(poll_interval=0.25)

    def close(self) -> None:
        self.httpd.server_close()
        self.service.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="CrowdTurb double-floor workbench")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--db", default="data/workbench.sqlite3")
    parser.add_argument("--team-fixtures", type=Path, help="Repository root containing A scenes and D analysis.")
    parser.add_argument("--viewer-root", type=Path, help="B checkout root containing apps/web/prototype/.")
    parser.add_argument("--onnx-model", "--stddn-model", dest="stddn_model", type=Path, required=True,
                        help="Path to the workbench STDDN ONNX model.")
    args = parser.parse_args()

    if not args.stddn_model.is_file():
        parser.error(f"STDDN 权重文件不存在：{args.stddn_model}")

    try:
        server = ApiServer(
            host=args.host,
            port=args.port,
            database_path=args.db,
            team_fixtures=args.team_fixtures,
            viewer_root=args.viewer_root,
            model_path=args.stddn_model,
        )
    except DatabaseInUse as exc:
        parser.exit(73, f"启动失败：{exc}\n")
    print(f"CrowdTurb workbench: {server.url}")
    print(f"Entry: open {server.url} and choose Enter Workbench; direct /workbench visits return here.")
    print(f"SQLite: {Path(args.db).resolve()}")
    print("Workbench source: STDDN ONNX")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping CrowdTurb workbench.")
    finally:
        server.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
