# -*- coding: utf-8 -*-
"""kernel_stub.py —— 协议内核占位

本仓库不包含协议实现。这里只保留 AuroraRun 调用内核时会用到的入口，
统一抛 NotImplementedError，方便看清调用形态、自行替换成真实内核。
"""
from __future__ import annotations

from typing import Any


class AppError(Exception):
    def __init__(self, detail: str = "") -> None:
        super().__init__(detail)
        self.detail = detail


def _missing(*_a: Any, **_kw: Any):
    raise NotImplementedError(
        "协议内核未包含在本仓库中，请替换 kernel_stub 为你的实现"
    )


def devices() -> dict:
    """返回一台虚拟设备身份，需含 uuid 与 device_name 两个键。"""
    _missing()


async def login(user: str, password: str, school_code: str,
                uuid: str, device_name: str) -> Any:
    """登录，返回带 user / real_name / run_areas 属性的客户端对象。"""
    _missing()


async def schools() -> list:
    _missing()


async def close() -> None:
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
