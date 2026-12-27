# -*- coding: utf-8 -*-
"""core.py —— AuroraRun 内核

职责：
  1. 维护一个常驻后台 asyncio 事件循环，把同步 Flask 线程与异步 sdk 焊在一起
  2. 管理登录会话（token / uuid / device_name）并落盘复用
  3. 维护日志环，供前端增量拉取
  4. 管理跑步任务的生命周期与进度
"""
from __future__ import annotations

import asyncio
import base64
import json
import math
import pathlib
import shutil
import sys
import threading
import time
from collections import deque
from typing import Any, Callable

ROOT = pathlib.Path(__file__).resolve().parent

# 打包成 exe 后 ROOT 会指向 _MEIPASS 临时目录，可写数据必须落在 exe 同级
if getattr(sys, "frozen", False):
    APP_DIR = pathlib.Path(sys.executable).resolve().parent
else:
    APP_DIR = ROOT

# ══════════════════════════════════════════════════════════════
#  骨架版说明
#
#  对外公开的这份代码不含协议内核。原版在这里会按候选路径查找内核目录、
#  把目录插进 sys.path，然后 import sdk / services / upstream；本版用
#  kernel_stub 顶替这三个名字，所有内核调用统一抛 NotImplementedError。
#
#  接回自己的内核时，把下面这段放回原位即可：
#
#      _CANDIDATES = [
#          pathlib.Path(r"你的内核目录"),
#          ROOT / "moli_core",
#          ROOT.parent / "moli",
#          ROOT / "moli",
#      ]
#      MOLI_DIR = next((p for p in _CANDIDATES if (p / "sdk.py").is_file()), None)
#      if MOLI_DIR is None:
#          raise SystemExit("找不到协议内核目录（sdk.py）")
#      if str(MOLI_DIR) not in sys.path:
#          sys.path.insert(0, str(MOLI_DIR))
#      import sdk
#      import services as moli_services
#      import upstream as moli_upstream
#      AppError = sdk.AppError
# ══════════════════════════════════════════════════════════════

import kernel_stub as sdk  # noqa: E402
import kernel_stub as moli_services  # noqa: E402
import kernel_stub as moli_upstream  # noqa: E402

AppError = sdk.AppError

# 骨架版没有真实内核目录。保留一个可创建的实体路径：tracks_dir() 会在这里
# mkdir，写成 None 会让轨迹页直接 TypeError。接回真内核时它会被上面的查找覆盖。
MOLI_DIR = APP_DIR / "moli_core"


# ────────────────────────────── 异步桥 ──────────────────────────────

class _Bridge:
    """把协程提交到常驻后台事件循环，供同步代码调用。"""

    def __init__(self) -> None:
        self.loop = asyncio.new_event_loop()
        self._t = threading.Thread(target=self._serve, name="aurora-loop", daemon=True)
        self._t.start()

    def _serve(self) -> None:
        asyncio.set_event_loop(self.loop)
        self.loop.run_forever()

    def call(self, coro, timeout: float = 600) -> Any:
        return asyncio.run_coroutine_threadsafe(coro, self.loop).result(timeout)

    def spawn(self, coro) -> asyncio.Future:
        return asyncio.run_coroutine_threadsafe(coro, self.loop)


BRIDGE = _Bridge()


# ────────────────────────────── 日志环 ──────────────────────────────

class LogRing:
    """线程安全的增量日志环，前端用 since id 轮询。"""

    def __init__(self, size: int = 1000) -> None:
        self._buf: deque = deque(maxlen=size)
        self._seq = 0
        self._lock = threading.Lock()

    def push(self, level: str, text: str) -> None:
        with self._lock:
            self._seq += 1
            self._buf.append({
                "id": self._seq,
                "t": time.strftime("%H:%M:%S"),
                "level": level,
                "text": str(text),
            })

    def since(self, last_id: int) -> list[dict]:
        with self._lock:
            return [e for e in self._buf if e["id"] > last_id]

    def tail(self, n: int = 200) -> list[dict]:
        with self._lock:
            return list(self._buf)[-n:]

    def clear(self) -> None:
        with self._lock:
            self._buf.clear()
            self._seq = 0


LOG = LogRing()


# ────────────────────────────── 会话 ──────────────────────────────

class Session:
    def __init__(self) -> None:
        self.client: Any = None
        self.profile: dict = {}
        self._lock = threading.Lock()

    @property
    def ready(self) -> bool:
        return self.client is not None

    # ---- 设备身份持久化：同一账号固定复用同一台「手机」 ----
    @property
    def _device_file(self) -> pathlib.Path:
        return APP_DIR / "data" / "device.json"

    def _load_device(self, user: str, school_code: str) -> dict:
        p = self._device_file
        if not p.is_file():
            return {}
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return {}
        rec = data.get(f"{school_code}:{user}") or {}
        if isinstance(rec, dict) and rec.get("uuid") and rec.get("device_name"):
            return rec
        return {}

    def _save_device(self, user: str, school_code: str, dev: dict) -> None:
        p = self._device_file
        p.parent.mkdir(parents=True, exist_ok=True)
        data: dict = {}
        if p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                data = {}
        data[f"{school_code}:{user}"] = dev
        p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---- 登录 ----
    def login(self, user: str, password: str, school_code: str,
              fresh_device: bool = False) -> dict:
        with self._lock:
            LOG.push("info", f"连接学校 {school_code} · 账号 {user}")
            dev = {} if fresh_device else self._load_device(user, school_code)
            if dev:
                LOG.push("dim", f"复用设备身份 {dev['device_name']}")
            else:
                dev = sdk.devices()
                LOG.push("dim", f"生成设备身份 {dev['device_name']} · uuid {dev['uuid'][:12]}…")

            try:
                c = BRIDGE.call(
                    sdk.login(user=user, password=password, school_code=school_code,
                              uuid=dev["uuid"], device_name=dev["device_name"]),
                    timeout=120,
                )
            except AppError as e:
                LOG.push("err", f"登录被拒：{getattr(e, 'detail', e)}")
                raise

            self.client = c
            self._save_device(user, school_code, dev)

            areas = list(c.run_areas or [])
            self.profile = {
                "user": c.user,
                "realName": c.real_name or c.user,
                "school": c.school or "",
                "schoolCode": c.school_code,
                "runAreas": areas,
                "uuid": dev["uuid"],
                "deviceName": dev["device_name"],
                "tokenTail": (c.token or "")[-8:],
            }
            try:
                c.save_session(APP_DIR / "data" / "session.json")
            except Exception as e:
                LOG.push("warn", f"会话落盘跳过：{e}")

            LOG.push("ok", f"登录成功 · {self.profile['realName']} · {self.profile['school']} · 跑区 {len(areas)} 个")
            return self.profile

    def restore(self) -> bool:
        """启动时用 data/session.json 免密恢复登录态，失败则静默返回 False。"""
        with self._lock:
            if self.client is not None:
                return True
            p = APP_DIR / "data" / "session.json"
            if not p.is_file():
                return False
            try:
                c = sdk.Client.from_session_file(p)
                if not c.token:
                    return False
            except Exception as e:
                LOG.push("warn", f"会话恢复跳过：{e}")
                return False

            self.client = c
            areas = list(c.run_areas or [])
            self.profile = {
                "user": c.user,
                "realName": c.real_name or c.user,
                "school": c.school or "",
                "schoolCode": c.school_code,
                "runAreas": areas,
                "uuid": c.uuid,
                "deviceName": c.device_name,
                "tokenTail": (c.token or "")[-8:],
            }
            LOG.push("ok", f"会话已恢复 · {self.profile['realName']} · {self.profile['school']} · 跑区 {len(areas)} 个")
            return True

    def logout(self) -> None:
        with self._lock:
            self.client = None
            self.profile = {}
            LOG.push("dim", "已退出登录")


SESSION = Session()


# ────────────────────────────── 任务管理 ──────────────────────────────

class Job:
    """一次跑步任务的进度载体。"""

    def __init__(self, job_id: str, distance: float, ra_name: str) -> None:
        self.id = job_id
        self.distance = distance
        self.ra_name = ra_name
        self.state = "queued"          # queued | running | done | failed
        self.progress = 0.0            # 0-100
        self.stage = "排队中"
        self.started = time.time()
        self.finished: float | None = None
        self.result: Any = None
        self.error: str = ""
        self.attempt = 0               # 当前第几次尝试（从 1 起）
        self.max_attempts = 1          # 允许的总尝试次数
        self.attempts: list[dict] = [] # 每次尝试的结局，便于事后核对

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "distance": self.distance,
            "raName": self.ra_name,
            "state": self.state,
            "progress": round(self.progress, 1),
            "stage": self.stage,
            "elapsed": round((self.finished or time.time()) - self.started, 1),
            "result": self.result,
            "error": self.error,
            "attempt": self.attempt,
            "maxAttempts": self.max_attempts,
            "attempts": self.attempts,
        }


class JobStore:
    def __init__(self) -> None:
        self._items: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._seq = 0

    def new(self, distance: float, ra_name: str) -> Job:
        with self._lock:
            self._seq += 1
            jid = f"J{self._seq:04d}"
            job = Job(jid, distance, ra_name)
            self._items[jid] = job
            return job

    def get(self, jid: str) -> Job | None:
        return self._items.get(jid)

    def latest(self) -> Job | None:
        if not self._items:
            return None
        return max(self._items.values(), key=lambda j: j.started)

    def all(self) -> list[Job]:
        return sorted(self._items.values(), key=lambda j: j.started, reverse=True)


JOBS = JobStore()


def _stage_writer(job: Job) -> Callable[[str, float], None]:
    def _set(stage: str, pct: float) -> None:
        job.stage = stage
        job.progress = max(job.progress, min(pct, 99.0))
        LOG.push("run", f"[{job.id}] {stage}")
    return _set


def _ledger_push(rec: dict) -> None:
    """每次跑完（无论成败）往 data/ledger.jsonl 追加一行，供预检与报表使用。"""
    try:
        p = data_dir() / "ledger.jsonl"
        with p.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception:  # noqa: BLE001
        pass


def _jpg_b64(path: str) -> str | None:
    """和内核 _read_jpg_base64 同一套做法：原样读字节转 base64。"""
    try:
        p = pathlib.Path(path)
        if not p.is_file():
            return None
        return base64.b64encode(p.read_bytes()).decode()
    except Exception:  # noqa: BLE001
        return None


def start_run(distance: float, ra_name: str = "", face_path: str = "",
              pace: tuple[float, float] | None = None,
              cadence: tuple[float, float] | None = None,
              max_attempts: int = 3) -> Job:
    """提交一次跑步，立即返回 Job；实际执行在后台线程里。

    失败会按 max_attempts 自动重试：每轮换一个跑区，
    三次都不过才判 failed。
    """
    if not SESSION.ready:
        raise RuntimeError("尚未登录")

    area = ra_name or (SESSION.profile["runAreas"][0] if SESSION.profile.get("runAreas") else "")
    job = JOBS.new(distance, area)
    job.max_attempts = max(1, int(max_attempts or 1))
    setter = _stage_writer(job)

    def _areas() -> list[str]:
        return [a for a in (SESSION.profile.get("runAreas") or []) if a]

    def _worker() -> None:
        job.state = "running"
        job.progress = 3.0
        tries = job.max_attempts
        last_err = ""
        areas = _areas()

        for n in range(1, tries + 1):
            job.attempt = n
            # 第 n 次换跑区（有多个跑区时轮着来），避免反复走同一条轨迹
            use_area = area if n == 1 else (
                areas[(n - 1) % len(areas)] if len(areas) > 1 else area)
            pace_try = pace

            if n > 1:
                wait = (5.0, 15.0, 30.0)[min(n - 2, 2)]
                job.stage = f"第 {n} 次尝试 · {wait:.0f} 秒后再提交"
                LOG.push("warn", f"[{job.id}] 上一轮失败（{last_err}），{wait:.0f} 秒后第 {n} 次")
                time.sleep(wait)
                job.state = "running"
                job.progress = 8.0

            job.progress = 8.0
            setter(f"生成 {distance} 米体素轨迹", 8)
            t0 = time.time()
            try:
                setter("提交上报任务", 18)
                resp = BRIDGE.call(
                    sdk.submit_run(float(distance), use_area, face_path,
                                   pace_try, cadence),
                    timeout=180)
                task_id = (resp or {}).get("task_id")
                if not task_id:
                    raise RuntimeError(f"上游未返回 task_id：{resp!r}")
                LOG.push("dim", f"[{job.id}] task_id = {task_id} · 跑区 {use_area or '默认'}")

                job.progress = 25.0
                deadline = time.time() + 1800
                ticks = 0
                while True:
                    task = BRIDGE.call(sdk.services.api_get_task(task_id), timeout=60)
                    status = task.get("status")
                    ticks += 1

                    # 上游没有百分比，用爬升式估值让进度条保持呼吸感
                    if job.progress < 92:
                        job.progress = min(92.0, job.progress + 3.5)
                    job.stage = f"上报中 · 第 {ticks} 次心跳 · {status}"

                    if status == "done":
                        job.result = task.get("result")
                        job.progress = 100.0
                        job.stage = "上报完成"
                        job.state = "done"
                        job.error = ""
                        job.attempts.append({
                            "n": n, "area": use_area, "pace": pace_try,
                            "state": "done",
                            "cost": round(time.time() - t0, 1),
                        })
                        _ledger_push({
                            "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                            "job": job.id, "n": n, "distance": distance,
                            "area": use_area, "pace": pace_try,
                            "cadence": cadence, "state": "done",
                        })
                        LOG.push("ok", f"[{job.id}] 跑步上报成功 · {distance} 米 · {use_area or '默认跑区'}")
                        job.finished = time.time()
                        return
                    if status == "failed":
                        raise RuntimeError(f"上游返回失败：{task.get('result')}")
                    if time.time() > deadline:
                        raise TimeoutError("等待上游完成超时（30 分钟）")
                    time.sleep(5)

            except AppError as e:
                last_err = str(getattr(e, "detail", e))
            except Exception as e:  # noqa: BLE001
                last_err = f"{type(e).__name__}: {e}"

            job.attempts.append({
                "n": n, "area": use_area, "pace": pace_try,
                "state": "failed", "err": last_err,
                "cost": round(time.time() - t0, 1),
            })
            _ledger_push({
                "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                "job": job.id, "n": n, "distance": distance,
                "area": use_area, "pace": pace_try,
                "cadence": cadence,
                "state": "failed", "err": last_err,
            })
            LOG.push("err", f"[{job.id}] 第 {n}/{tries} 次失败：{last_err}")

        job.state = "failed"
        job.error = f"{tries} 次尝试均失败，最后一次：{last_err}"
        job.stage = "全部重试未通过"
        job.finished = time.time()

    threading.Thread(target=_worker, name=f"job-{job.id}", daemon=True).start()
    return job


# ────────────────────────────── 登录态探活 ──────────────────────────────

_PROBE_CACHE: dict = {"at": 0.0, "state": "ok", "msg": "", "name": "", "school": ""}
_PROBE_TTL = 60.0


def probe_session(force: bool = False) -> dict:
    """只读探活：/login/getStudentInfo 返回 code 200 且带学号，才算登录态仍然有效。

    state = ok / expired / nologin / unknown
    网络故障只算 unknown，不能当成过期，否则会把好 token 判死。
    """
    if not SESSION.ready:
        return {"state": "nologin", "msg": "尚未登录", "name": "", "school": ""}
    now = time.time()
    if not force and _PROBE_CACHE["at"] and (now - _PROBE_CACHE["at"]) < _PROBE_TTL:
        return dict(_PROBE_CACHE)
    c = SESSION.client
    state, msg, name, school = "unknown", "", "", ""
    try:
        url = BRIDGE.call(moli_services.resolve_school_url(c.school_code), timeout=30)
        info = BRIDGE.call(
            moli_upstream.get_student_info(url, c.uuid, c.device_name, c.token), timeout=30)
        if info and info.get("studentId"):
            state = "ok"
            name = info.get("realName") or ""
            school = info.get("school") or ""
        else:
            state, msg = "expired", "登录已过期，请重新登录"
    except Exception as e:  # noqa: BLE001
        msg = f"探活请求失败：{e}"
    _PROBE_CACHE.update({"at": now, "state": state, "msg": msg, "name": name, "school": school})
    return dict(_PROBE_CACHE)


# ────────────────────────────── 数据读取 ──────────────────────────────

def fetch_schools() -> list[dict]:
    LOG.push("dim", "拉取学校列表 …")
    try:
        lst = BRIDGE.call(sdk.schools(), timeout=90)
        LOG.push("ok", f"学校列表 {len(lst)} 所")
        return lst
    except Exception as e:
        LOG.push("err", f"学校列表失败：{e}")
        raise


_RECORDS_STATE: dict = {"stale": False, "at": ""}


def _snapshot_path() -> pathlib.Path:
    return data_dir() / "records_snapshot.json"


def _write_records_snapshot(data: Any) -> None:
    try:
        p = _snapshot_path()
        payload = {"_at": time.strftime("%Y-%m-%d %H:%M:%S"), "data": data}
        p.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        LOG.push("warn", f"记录快照写入跳过：{e}")


def _read_records_snapshot() -> dict | None:
    """读上次成功拉到的记录快照，返回 (data) 或 None。"""
    p = _snapshot_path()
    if not p.is_file():
        return None
    try:
        payload = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(payload, dict) or "data" not in payload:
        return None
    return payload


def fetch_records() -> dict:
    if not SESSION.ready:
        raise ValueError("尚未登录")
    p = probe_session()
    if p["state"] == "expired":
        LOG.push("warn", "登录态已被上游拒收，记录页无数据（不是成绩丢失）")
        raise ValueError("登录已过期，请重新登录后再查看记录")
    try:
        data = BRIDGE.call(SESSION.client.records(), timeout=120)
    except Exception as e:  # noqa: BLE001
        snap = _read_records_snapshot()
        if snap is not None:
            _RECORDS_STATE.update({"stale": True, "at": str(snap.get("_at", ""))})
            LOG.push("warn", f"云端记录拉取失败，回落到本地快照（{snap.get('_at','')}）：{e}")
            return snap["data"]
        raise
    _write_records_snapshot(data)
    _RECORDS_STATE.update({"stale": False, "at": ""})
    return data


def fetch_sport() -> dict:
    if not SESSION.ready:
        raise RuntimeError("尚未登录")
    return BRIDGE.call(SESSION.client.sport_info(), timeout=120)


def fetch_detail(record_id: str, table_name: str = "") -> dict:
    if not SESSION.ready:
        raise RuntimeError("尚未登录")
    return BRIDGE.call(SESSION.client.record_detail(record_id, table_name), timeout=120)


# ────────────────────────────── 合规预检 ──────────────────────────────

_RUN_MIN_PACE = 3.0     # min/km，再快就不像人跑的
_RUN_MAX_PACE = 10.0    # min/km，再慢一般不算跑步
_RUN_OPEN_HOUR = 5.5
_RUN_CLOSE_HOUR = 22.5
_DAILY_MAX_DEFAULT = 2


def today_run_count() -> int:
    """数今天成功提交了几次，数的是本地台账，不看云端。"""
    p = data_dir() / "ledger.jsonl"
    if not p.is_file():
        return 0
    today = time.strftime("%Y-%m-%d")
    n = 0
    try:
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            if str(rec.get("ts", "")).startswith(today) and rec.get("state") == "done":
                n += 1
    except Exception:  # noqa: BLE001
        return 0
    return n


def precheck_run(distance: float, pace: tuple[float, float] | None = None,
                 cadence: tuple[float, float] | None = None,
                 daily_max: int = _DAILY_MAX_DEFAULT) -> dict:
    """开跑前过一遍通用合理性校验。

    level = ok / warn / block；block 级问题不给跑，warn 级只提示。
    """
    issues: list[dict] = []

    if not 100 <= distance <= 20000:
        issues.append({"level": "block", "text": f"距离 {distance} 米超出 100 ~ 20000 米"})
    elif distance < 1000:
        issues.append({"level": "warn", "text": f"单次 {distance:g} 米偏短，多数学校要求 1 公里以上"})

    if pace:
        lo, hi = float(pace[0]), float(pace[1])
        if hi < lo:
            issues.append({"level": "block", "text": f"配速下限 {lo} 大于上限 {hi}"})
        elif not (_RUN_MIN_PACE <= lo and hi <= _RUN_MAX_PACE):
            issues.append({"level": "warn",
                           "text": f"配速 {lo:g} ~ {hi:g} min/km 超出 {_RUN_MIN_PACE} ~ {_RUN_MAX_PACE} 常规区间"})

    if cadence:
        clo, chi = float(cadence[0]), float(cadence[1])
        if chi < clo:
            issues.append({"level": "block", "text": f"步频下限 {clo} 大于上限 {chi}"})
        elif not (100 <= clo and chi <= 220):
            issues.append({"level": "warn", "text": f"步频 {clo:g} ~ {chi:g} 超出 100 ~ 220 常规区间"})

    lt = time.localtime()
    hour = lt.tm_hour + lt.tm_min / 60.0
    if not (_RUN_OPEN_HOUR <= hour <= _RUN_CLOSE_HOUR):
        issues.append({"level": "warn",
                       "text": f"当前 {hour:.1f} 点不在常规活动时段 {_RUN_OPEN_HOUR:g} ~ {_RUN_CLOSE_HOUR:g} 点"})

    n = today_run_count()
    if n >= daily_max:
        issues.append({"level": "warn", "text": f"今日台账已记 {n} 次成功，达到自设上限 {daily_max} 次"})

    level = "block" if any(i["level"] == "block" for i in issues) else ("warn" if issues else "ok")
    return {"level": level, "issues": issues, "todayRuns": n, "dailyMax": daily_max}


def stats_summary() -> dict:
    """从本地台账出学期报表：次数、里程、按月分布、成功率、连续天数。

    只统计 state=done 的记录；失败尝试单独计数，用来观察重试是否奏效。
    """
    p = data_dir() / "ledger.jsonl"
    rows: list[dict] = []
    if p.is_file():
        try:
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rows.append(json.loads(line))
                except Exception:  # noqa: BLE001
                    continue
        except Exception:  # noqa: BLE001
            rows = []

    done = [r for r in rows if r.get("state") == "done"]
    failed = [r for r in rows if r.get("state") == "failed"]

    total_km = round(sum(float(r.get("distance") or 0) for r in done) / 1000.0, 2)

    by_month: dict[str, dict] = {}
    for r in done:
        m = str(r.get("ts", ""))[:7] or "未知"
        cell = by_month.setdefault(m, {"count": 0, "km": 0.0})
        cell["count"] += 1
        cell["km"] = round(cell["km"] + float(r.get("distance") or 0) / 1000.0, 2)

    # 连续跑步天数（按成功记录的自然日）
    days = sorted({str(r.get("ts", ""))[:10] for r in done if r.get("ts")})
    streak, best = 0, 0
    prev = None
    for d in days:
        if prev is not None:
            try:
                gap = (time.mktime(time.strptime(d, "%Y-%m-%d")) -
                       time.mktime(time.strptime(prev, "%Y-%m-%d"))) / 86400
            except Exception:  # noqa: BLE001
                gap = 99
            streak = streak + 1 if abs(gap - 1) < 0.01 else 1
        else:
            streak = 1
        best = max(best, streak)
        prev = d

    tries = len(done) + len(failed)
    retry_used = len([r for r in done if int(r.get("n") or 1) > 1])

    return {
        "runs": len(done),
        "totalKm": total_km,
        "avgKm": round(total_km / len(done), 2) if done else 0.0,
        "byMonth": dict(sorted(by_month.items())),
        "attempts": tries,
        "failedAttempts": len(failed),
        "successRate": round(len(done) / tries * 100, 1) if tries else 0.0,
        "retrySaved": retry_used,
        "streakBest": best,
        "todayRuns": today_run_count(),
        "dailyMax": _DAILY_MAX_DEFAULT,
    }


def probe_protocol() -> dict:
    """只读探一次上游，判断当前版本是否还对得上。

    报错里带版本 / 不支持 / 升级字样，或者汇总结构为空，都判 suspect。
    """
    if not SESSION.ready:
        return {"state": "nologin", "verdict": "unknown", "msg": "尚未登录"}
    try:
        sport = BRIDGE.call(SESSION.client.sport_info(), timeout=30)
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        low = msg.lower()
        hint = any(k in msg for k in ("版本", "不支持", "升级", "更新")) or \
               any(k in low for k in ("version", "unsupported", "upgrade", "not support"))
        return {"state": "error", "verdict": "suspect" if hint else "unknown", "msg": msg}
    if not isinstance(sport, dict) or not sport:
        return {"state": "empty", "verdict": "suspect", "msg": "汇总接口返回空结构"}
    return {"state": "ok", "verdict": "ok", "msg": "",
            "keys": sorted(list(sport.keys()))[:12]}


def faces_dir() -> pathlib.Path:
    p = APP_DIR / "data" / "faces"
    p.mkdir(parents=True, exist_ok=True)
    return p


# ────────────────────────────── 轨迹底座 / 地图配置 ──────────────────────────────

def data_dir() -> pathlib.Path:
    p = APP_DIR / "data"
    p.mkdir(parents=True, exist_ok=True)
    return p


def current_school_code() -> str:
    prof = SESSION.profile or {}
    for k in ("schoolCode", "school_code", "school"):
        v = prof.get(k)
        if v:
            s = str(v).strip()
            if s.isdigit():
                return s
    return "216"


def tracks_dir(code: str = "") -> pathlib.Path:
    code = (str(code) or "").strip() or current_school_code()
    if not code.isdigit():
        raise ValueError("学校代码必须是纯数字")
    # 必须落在协议内核的 data/tracks/<school_code> 下，track_gen 默认就读这里
    p = pathlib.Path(MOLI_DIR) / "data" / "tracks" / code
    p.mkdir(parents=True, exist_ok=True)
    return p


def _safe_ra(ra_name: str) -> str:
    name = (ra_name or "").strip()
    if not name:
        raise ValueError("跑区名称不能为空")
    for ch in '/\\:*?"<>|':
        name = name.replace(ch, "")
    if not name:
        raise ValueError("跑区名称不合法")
    return name


def tracks_store_dir(code: str = "") -> pathlib.Path:
    """可持久化的底座目录。exe 打包后内核目录在临时区，写这里才不会丢。"""
    code = (str(code) or "").strip() or current_school_code()
    if not code.isdigit():
        raise ValueError("学校代码必须是纯数字")
    p = data_dir() / "tracks" / code
    p.mkdir(parents=True, exist_ok=True)
    return p


def _pick_base(d: pathlib.Path, name: str):
    if name and (d / f"{name}.json").is_file():
        return d / f"{name}.json"
    files = sorted(d.glob("*.json"))
    return files[0] if files else None


def load_track_base(ra_name: str = "", code: str = "") -> dict:
    """读回本校本跑区底座：先看持久目录，再看内核内置种子。"""
    name = _safe_ra(ra_name) if (ra_name or "").strip() else ""
    for d in (tracks_store_dir(code), tracks_dir(code)):
        path = _pick_base(d, name)
        if path is None:
            continue
        try:
            pts = json.loads(path.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"底座文件解析失败：{e}")
        if not isinstance(pts, list):
            raise ValueError("底座文件格式不对，应为 [[lon,lat], ...]")
        return {"points": pts, "file": path.name, "exists": True, "dir": str(path.parent)}
    return {"points": [], "file": "", "exists": False, "dir": str(tracks_store_dir(code))}


def seed_track_base() -> int:
    """首次运行把内置跑道底座释放到 data/tracks，同名不覆盖。"""
    try:
        seed = None
        for cand in (ROOT / "track_seed", ROOT / "packaging" / "track_seed"):
            if cand.is_dir():
                seed = cand
                break
        if seed is None:
            return 0
        n = 0
        for f in seed.rglob("*.json"):
            t = data_dir() / "tracks" / f.relative_to(seed)
            if t.exists():
                continue
            t.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, t)
            n += 1
        if n:
            LOG.push("ok", f"内置跑道底座已释放 · {n} 条")
        return n
    except Exception as exc:  # noqa: BLE001
        LOG.push("warn", f"释放跑道底座失败：{exc}")
        return 0


def sync_tracks() -> int:
    """把持久目录里的底座注入内核目录，好让 track_gen 按老路径读到。"""
    if not getattr(sys, "frozen", False):
        return 0
    src = data_dir() / "tracks"
    dst_root = pathlib.Path(MOLI_DIR) / "data" / "tracks"
    n = 0
    try:
        for f in src.rglob("*.json"):
            t = dst_root / f.relative_to(src)
            t.parent.mkdir(parents=True, exist_ok=True)
            if not t.exists() or f.stat().st_mtime > t.stat().st_mtime:
                shutil.copy2(f, t)
                n += 1
    except Exception as exc:  # noqa: BLE001
        LOG.push("warn", f"底座同步失败：{exc}")
        return 0
    if n:
        LOG.push("ok", f"轨迹底座已同步到内核 · {n} 个文件")
    return n


def save_track_base(ra_name: str, points: list, code: str = "") -> dict:
    """把绘制后的底座写回 data/tracks/<school_code>/<ra_name>.json。"""
    name = _safe_ra(ra_name)
    if not isinstance(points, list) or len(points) < 3:
        raise ValueError("至少要有 3 个点才能存成底座")
    clean = []
    for p in points:
        if not isinstance(p, (list, tuple)) or len(p) < 2:
            continue
        lon, lat = float(p[0]), float(p[1])
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError(f"坐标越界：{lon},{lat}")
        clean.append([round(lon, 8), round(lat, 8)])
    if len(clean) < 3:
        raise ValueError("有效点不足 3 个")
    if clean[0] != clean[-1]:
        clean.append(clean[0])
    d = tracks_store_dir(code)
    path = d / f"{name}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(clean, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)
    sync_tracks()
    LOG.push("ok", f"轨迹底座已保存 · {path.name} · {len(clean)} 点")
    return {"file": path.name, "dir": str(d), "points": len(clean),
            "bytes": path.stat().st_size, "path": str(path)}


def presets_dir() -> pathlib.Path:
    """本地预设轨迹库，与学校底座分开存。"""
    p = data_dir() / "presets"
    p.mkdir(parents=True, exist_ok=True)
    return p


def seed_presets() -> int:
    """首次运行时把内置的跑道预设释放到 data/presets；已有同名文件一律不覆盖。"""
    try:
        seed = ROOT / "presets_seed"
        if not seed.is_dir():
            return 0
        dst = presets_dir()
        n = 0
        for f in seed.glob("*.json"):
            t = dst / f.name
            if t.exists():
                continue
            shutil.copy2(f, t)
            n += 1
        if n:
            LOG.push("ok", f"内置轨迹预设已释放 · {n} 条 · {dst}")
        return n
    except Exception as exc:
        LOG.push("warn", f"释放内置预设失败：{exc}")
        return 0


def _haversine(a, b) -> float:
    R = 6378137.0
    p1, p2 = math.radians(a[1]), math.radians(b[1])
    dp = p2 - p1
    dl = math.radians(b[0] - a[0])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def _clean_points(raw) -> list:
    out = []
    for p in raw if isinstance(raw, list) else []:
        if isinstance(p, (list, tuple)) and len(p) >= 2:
            try:
                lon, lat = float(p[0]), float(p[1])
            except Exception:  # noqa: BLE001
                continue
            if -180 <= lon <= 180 and -90 <= lat <= 90:
                out.append((lon, lat))
    return out


def _track_meta(path: pathlib.Path, src: str) -> dict | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    pts = _clean_points(raw)
    if len(pts) < 3:
        return None
    meters = 0.0
    for i in range(1, len(pts)):
        meters += _haversine(pts[i - 1], pts[i])
    if pts[0] != pts[-1]:
        meters += _haversine(pts[-1], pts[0])
    st = path.stat()
    return {"id": f"{src}:{path.name}", "name": path.stem, "ra": path.stem,
            "points": len(pts), "meters": round(meters, 1),
            "mtime": int(st.st_mtime), "src": src, "size": st.st_size}


def list_track_files(code: str = "") -> dict:
    """列出可导入的轨迹：本校底座 + 本地预设，按时间倒序。"""
    items = []
    d = tracks_dir(code)
    for f in sorted(d.glob("*.json")):
        m = _track_meta(f, "base")
        if m:
            items.append(m)
    pd = presets_dir()
    for f in sorted(pd.glob("*.json")):
        m = _track_meta(f, "preset")
        if m:
            items.append(m)
    items.sort(key=lambda x: x["mtime"], reverse=True)
    return {"items": items, "total": len(items), "dir": str(d), "presetDir": str(pd)}


def read_track_item(item_id: str, code: str = "") -> dict:
    """按 id（base:文件名 / preset:文件名）读出轨迹点。"""
    src, _, fname = (item_id or "").partition(":")
    fname = pathlib.PurePosixPath((fname or "").replace("\\", "/")).name
    if not src or not fname:
        raise ValueError("条目 id 不合法")
    base = presets_dir() if src == "preset" else tracks_dir(code)
    p = base / fname
    if not p.is_file():
        raise ValueError("轨迹文件不存在")
    pts = _clean_points(json.loads(p.read_text(encoding="utf-8")))
    if len(pts) < 3:
        raise ValueError("轨迹点不足 3 个")
    meta = _track_meta(p, src) or {}
    return {"points": [[round(x, 8), round(y, 8)] for x, y in pts],
            "file": p.name, "src": src, "pointCount": len(pts),
            "meters": meta.get("meters", 0)}


def add_track_preset(name: str, points: list) -> dict:
    """把外部导入的轨迹存进本地预设库，重名自动加序号。"""
    clean = _clean_points(points)
    if len(clean) < 3:
        raise ValueError("至少 3 个有效点")
    if clean[0] != clean[-1]:
        clean.append(clean[0])
    base = _safe_ra(name or "预设轨迹")
    pd = presets_dir()
    path = pd / f"{base}.json"
    n = 1
    while path.exists():
        n += 1
        path = pd / f"{base}({n}).json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([[round(x, 8), round(y, 8)] for x, y in clean], ensure_ascii=False),
                   encoding="utf-8")
    tmp.replace(path)
    LOG.push("ok", f"预设轨迹已入库 · {path.name} · {len(clean)} 点")
    meta = _track_meta(path, "preset") or {}
    return {"item": meta, "total": len(list(pd.glob('*.json'))), "path": str(path)}


def _geo_file() -> pathlib.Path:
    return data_dir() / "school_geo.json"

def load_school_geo() -> dict:
    p = _geo_file()
    if not p.is_file():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8")) or {}
    except Exception:  # noqa: BLE001
        return {}


def save_school_geo(items: dict) -> dict:
    """items: {code: {name, lng, lat}}，与已有库合并。"""
    if not isinstance(items, dict):
        raise ValueError("参数格式不对")
    lib = load_school_geo()
    n = 0
    for code, v in items.items():
        c = str(code).strip()
        if not c.isdigit() or not isinstance(v, dict):
            continue
        lng, lat = v.get("lng"), v.get("lat")
        if lng is None or lat is None:
            continue
        lng, lat = float(lng), float(lat)
        if not (-180 <= lng <= 180 and -90 <= lat <= 90):
            continue
        lib[c] = {"name": str(v.get("name") or lib.get(c, {}).get("name") or ""),
                  "lng": round(lng, 6), "lat": round(lat, 6),
                  "src": str(v.get("src") or "amap")}
        n += 1
    tmp = _geo_file().with_suffix(".tmp")
    tmp.write_text(json.dumps(lib, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(_geo_file())
    LOG.push("ok", f"学校定位库已更新 {n} 条，累计 {len(lib)} 条")
    return {"total": len(lib), "updated": n}


def _map_file() -> pathlib.Path:
    return data_dir() / "map.json"


def map_config() -> dict:
    p = _map_file()
    if not p.is_file():
        return {"key": "", "security": ""}
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {"key": "", "security": ""}
    return {"key": str(d.get("key") or ""), "security": str(d.get("security") or "")}


def set_map_config(key: str, security: str = "") -> dict:
    d = {"key": (key or "").strip(), "security": (security or "").strip()}
    tmp = _map_file().with_suffix(".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    tmp.replace(_map_file())
    LOG.push("dim", "高德 Key 已保存（仅存本机）" if d["key"] else "高德 Key 已清空")
    return d


def list_faces() -> list[dict]:
    p = faces_dir()
    out = []
    for f in sorted(p.glob("*")):
        if f.suffix.lower() in {".jpg", ".jpeg", ".png"}:
            out.append({"name": f.name, "size": f.stat().st_size})
    return out


def shutdown() -> None:
    try:
        BRIDGE.call(sdk.close(), timeout=10)
    except Exception:
        pass
