# -*- coding: utf-8 -*-
"""main.py —— AuroraRun 启动入口

拉起本地 Flask 服务，再套一层系统 WebView2 窗口（Edge Chromium），
这样界面是真正的 HTML/CSS，渲染质量远高于 Tk / Qt 手绘控件，
而运行内存只有几 MB，不吃显卡。
"""
from __future__ import annotations

import os
import pathlib
import socket
import sys
import threading
import time

ROOT = pathlib.Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import webview  # noqa: E402

import core  # noqa: E402
import server  # noqa: E402


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


PORT = _free_port()


def _serve() -> None:
    server.run("127.0.0.1", PORT)


def _wait_ready(timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", PORT), timeout=0.25):
                return True
        except OSError:
            time.sleep(0.08)
    return False


def main() -> None:
    threading.Thread(target=_serve, name="aurora-http", daemon=True).start()

    if not _wait_ready():
        core.LOG.push("err", f"本地服务未在 {PORT} 端口就绪")

    core.seed_presets()
    core.seed_track_base()
    core.sync_tracks()
    core.LOG.push("ok", f"AuroraRun 内核就绪 · 协议目录 {core.MOLI_DIR}")

    webview.create_window(
        "AuroraRun · 云运动极光台",
        f"http://127.0.0.1:{PORT}/",
        width=1420,
        height=880,
        min_size=(1160, 720),
        background_color="#070B14",
        text_select=False,
    )
    try:
        webview.start(
            gui="edgechromium",
            debug=os.environ.get("AURORA_DEBUG") == "1",
            private_mode=False,
        )
    finally:
        core.shutdown()


if __name__ == "__main__":
    main()
