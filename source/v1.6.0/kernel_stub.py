# -*- coding: utf-8 -*-
"""kernel_stub.py —— 协议内核占位

本仓库不包含协议实现。这里只保留 AuroraRun 调用内核时会用到的入口，
统一抛 NotImplementedError，方便看清调用形态、自行替换成真实内核。

core.py 里按三种模块名导入它：
    import kernel_stub as sdk            设备 / 登录 / 学校 / 关停 / 提交上报
    import kernel_stub as moli_services  学校地址解析
    import kernel_stub as moli_upstream  学生信息拉取
"""
from __future__ import annotations

from typing import Any


class AppError(Exception):
    """内核业务异常，服务层会把 detail 原样转给前端。"""

    def __init__(self, detail: str = "") -> None:
        super().__init__(detail)
        self.detail = detail


def _missing(*_a: Any, **_kw: Any):
    raise NotImplementedError(
        "协议内核未包含在本仓库中，请替换 kernel_stub 为你的实现"
    )


# ────────────────────────── sdk ──────────────────────────

def devices() -> dict:
    """生成一台设备身份，需含 uuid 与 device_name 两个键。"""
    _missing()


async def login(user: str, password: str, school_code: str,
                uuid: str, device_name: str) -> Any:
    """登录，返回带 user / real_name / run_areas 属性的客户端对象。"""
    _missing()


async def schools() -> list:
    """学校列表。"""
    _missing()


async def close() -> None:
    """关闭内核持有的连接。"""
    _missing()


def submit_run(distance: float, area: str = "", face_path: str = "",
               pace: Any = None, cadence: Any = None) -> dict:
    """提交一次上报，需返回含 task_id 的字典。

    distance 为目标米数，area 为跑区名，face_path 为人脸图本地路径，
    pace 为 (慢, 快) 配速区间，cadence 为 (低, 高) 步频区间。
    轨迹怎么生成、请求怎么拼，都在内核里，本仓库不体现。
    """
    _missing()


class services:  # noqa: N801  仅作命名空间
    @staticmethod
    async def api_get_task(task_id: str) -> dict:
        """查询上报任务状态，需返回含 status 与 result 的字典。"""
        _missing()


class Client:
    @staticmethod
    def from_session_file(path: Any) -> Any:
        """从落盘的会话文件恢复客户端。"""
        _missing()


# ────────────────────── moli_services ──────────────────────

async def resolve_school_url(school_code: str) -> str:
    """把学校代码解析成上报接口的根地址。"""
    _missing()


# ────────────────────── moli_upstream ──────────────────────

async def get_student_info(url: str, uuid: str, device_name: str,
                           token: str) -> dict:
    """拉取学生信息，登录后用于补齐姓名与跑区。"""
    _missing()
