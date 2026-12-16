"""Start the independent ArchFlow frontend and an isolated existing API service.

Uses a separate SQLite file; an optional source database is copied with SQLite's
online backup API, never overwritten. No simulation model or API is reimplemented.
"""
from __future__ import annotations

import argparse
import importlib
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


def check_runtime(node: str, model: Path | None, *, load_model: bool) -> None:
    if sys.version_info < (3, 11):
        raise RuntimeError("请使用 Python 3.11 或 3.12。")
    version = subprocess.check_output([node, "--version"], timeout=10, text=True).strip()
    major = int(version.lstrip("v").split(".")[0])
    if major not in (18, 20) and major < 22:
        raise RuntimeError(f"Node.js {version} 不满足 Vite 要求，推荐使用 Node.js 22。")
    if model:
        if not model.is_file():
            raise RuntimeError("未找到 STDDN 模型。请放入 data/models/eth-hotel-joint.onnx 或用 --onnx-model 指定。")
        for name in ("jsonschema", "PIL.Image", "numpy", "onnxruntime"):
            try:
                importlib.import_module(name)
            except (ImportError, OSError) as error:
                raise RuntimeError(f"无法加载 {name}，请在当前环境安装 requirements-stddn.txt。") from error
        if load_model:
            from packages.solver.stddn import StddnModel
            try:
                loaded = StddnModel(model)
            except Exception as error:
                raise RuntimeError("无法加载 STDDN 模型，请检查权重文件和 ONNX Runtime。") from error
            print(f"STDDN SHA-256 {loaded.model_sha256}")
    print(f"Python {sys.version.split()[0]} · Node.js {version} · Vite")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8873)
    parser.add_argument("--api-port", type=int, default=8775)
    parser.add_argument("--api-url", help="Connect to an already running API instead of starting one")
    parser.add_argument("--db", type=Path, default=ROOT / "data/studio-review.sqlite3")
    parser.add_argument("--seed-db", type=Path, help="Copy saved runs into a new isolated DB; ignored if target exists")
    parser.add_argument("--onnx-model", type=Path, default=ROOT / "data/models/eth-hotel-joint.onnx")
    parser.add_argument("--check", action="store_true", help="核对运行环境、模型加载及端口，不启动服务或创建数据库")
    parser.add_argument("--open-browser", action="store_true", help="就绪后打开本地 Studio")
    args = parser.parse_args()
    if not all(1 <= p <= 65535 for p in (args.port, args.api_port)):
        parser.error("端口必须在 1 至 65535 之间。")
    if not args.api_url and args.port == args.api_port:
        parser.error("前端与 API 需要不同端口。")
    node = shutil.which("node")
    vite = STUDIO / "node_modules/vite/bin/vite.js"
    if not node or not vite.is_file():
        parser.error("需要 Node.js，并先在 apps/web/studio 执行 npm ci。")
    if not available(args.port):
        parser.error(f"前端端口 {args.port} 已被占用；请先停止已有实例或选择另一个端口。")
    if not args.api_url and not available(args.api_port):
        parser.error(f"API 端口 {args.api_port} 已被占用；连接已有服务请显式使用 --api-url。")
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    try:
        check_runtime(node, None if args.api_url else args.onnx_model, load_model=args.check)
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"环境检查失败，{error}\n")
    if args.check:
        print("本地依赖与端口检查通过。" + ("外部 API 需另行确认。" if args.api_url else "模型已成功加载。"))
        return 0
    children: list[subprocess.Popen] = []
    log = None
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    api_url = args.api_url or f"http://127.0.0.1:{args.api_port}"
    try:
        if not args.api_url:
            target = args.db.resolve()
            if args.seed_db and args.seed_db.resolve() == target:
                parser.error("评审数据库必须与源数据库不同。")
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                if args.seed_db:
                    if not args.seed_db.is_file():
                        parser.error("指定的源数据库不存在。")
                    from tools.workbench_backup import snapshot
                    try:
                        snapshot(args.seed_db, target, checksum=False)
                    except (sqlite3.Error, ValueError) as error:
                        raise RuntimeError(f"无法复制评审数据库，{error}") from error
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
                    if child.returncode == 73:
                        raise RuntimeError("此数据库已由另一工作台使用。请先停止该服务，或用 --db 指定独立数据库。")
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
        address = f"http://127.0.0.1:{args.port}/"
        for _ in range(100):
            if frontend.poll() is not None:
                raise RuntimeError("Studio 前端退出，请检查 Node.js、前端依赖和端口。")
            try:
                with urlopen(address, timeout=1) as response:
                    if response.status == 200:
                        break
            except (URLError, TimeoutError):
                time.sleep(0.15)
        else:
            raise RuntimeError("Studio 前端未就绪。")
        print(f"ArchFlow Studio: {address}", flush=True)
        if args.open_browser:
            import webbrowser
            webbrowser.open(address)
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
