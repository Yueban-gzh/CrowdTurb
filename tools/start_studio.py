"""Start the independent ArchFlow frontend and an isolated existing API service.

Uses a separate SQLite file; an optional source database is copied with SQLite's
online backup API, never overwritten. No simulation model or API is reimplemented.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
STUDIO = ROOT / "apps/web/studio"


def available(port: int) -> bool:
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8873)
    parser.add_argument("--api-port", type=int, default=8775)
    parser.add_argument("--api-url", help="Connect to an already running API instead of starting one")
    parser.add_argument("--db", type=Path, default=ROOT / "data/studio-review.sqlite3")
    parser.add_argument("--seed-db", type=Path, help="Copy saved runs into a new isolated DB; ignored if target exists")
    parser.add_argument("--onnx-model", type=Path, default=ROOT / "data/models/eth-hotel-joint.onnx")
    args = parser.parse_args()
    node = shutil.which("node")
    vite = STUDIO / "node_modules/vite/bin/vite.js"
    if not node or not vite.is_file():
        parser.error("需要 Node.js，并先在 apps/web/studio 执行 npm ci。")
    if not available(args.port):
        parser.error(f"前端端口 {args.port} 已被占用；请先停止已有实例或选择另一个端口。")
    children: list[subprocess.Popen] = []
    log = None
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    api_url = args.api_url or f"http://127.0.0.1:{args.api_port}"
    try:
        if not args.api_url:
            if not available(args.api_port):
                parser.error(f"API 端口 {args.api_port} 已被占用；连接已有服务请显式使用 --api-url。")
            if not args.onnx_model.is_file():
                parser.error("找不到本地 ONNX，请指定 --onnx-model。")
            target = args.db.resolve()
            if args.seed_db and args.seed_db.resolve() == target:
                parser.error("评审数据库必须与源数据库不同。")
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                if args.seed_db:
                    if not args.seed_db.is_file():
                        parser.error("指定的源数据库不存在。")
                    with sqlite3.connect(args.seed_db.resolve().as_uri() + "?mode=ro", uri=True) as source:
                        with sqlite3.connect(target) as destination:
                            source.backup(destination)
            output = ROOT / "output"
            output.mkdir(exist_ok=True)
            log = (output / "studio-service.log").open("a", encoding="utf-8")
            child = subprocess.Popen([
                sys.executable, "-m", "apps.api.crowdturb", "--port", str(args.api_port),
                "--db", str(target), "--team-fixtures", str(ROOT),
                "--onnx-model", str(args.onnx_model.resolve()),
            ], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, creationflags=flags)
            children.append(child)
            for _ in range(100):
                if child.poll() is not None:
                    raise RuntimeError("API 启动失败，请查看 output/studio-service.log。")
                try:
                    with urlopen(api_url + "/api/health", timeout=1) as response:
                        if response.status == 200:
                            break
                except (URLError, TimeoutError):
                    time.sleep(0.2)
            else:
                raise RuntimeError("API 未就绪，请查看 output/studio-service.log。")
        env = {**os.environ, "CROWDTURB_STUDIO_API": api_url}
        frontend = subprocess.Popen([node, str(vite), "--host", "127.0.0.1", "--port", str(args.port), "--strictPort"],
                                    cwd=STUDIO, env=env, creationflags=flags)
        children.append(frontend)
        print(f"ArchFlow Studio: http://127.0.0.1:{args.port}/", flush=True)
        print("使用独立本地工作区；原工作台入口与源记录保留。Ctrl+C 停止本次启动的服务。", flush=True)
        return frontend.wait()
    except KeyboardInterrupt:
        return 130
    except (OSError, RuntimeError) as error:
        print(f"启动失败：{error}", file=sys.stderr)
        return 1
    finally:
        for child in reversed(children):
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
        if log:
            log.close()


if __name__ == "__main__":
    raise SystemExit(main())
