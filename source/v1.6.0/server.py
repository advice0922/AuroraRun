# -*- coding: utf-8 -*-
"""server.py —— AuroraRun 的 HTTP 层

全部响应统一为 {"ok": bool, ...}，异常统一转成 {"ok": false, "error": "中文原因"}。
"""
from __future__ import annotations

import pathlib
import traceback

from flask import Flask, jsonify, request, send_from_directory

import core

ROOT = pathlib.Path(__file__).resolve().parent
UI_DIR = ROOT / "ui"

app = Flask(__name__, static_folder=None)
app.config["JSON_AS_ASCII"] = False

def _ok(**kw):
    return jsonify({"ok": True, **kw})


def _err(msg: str, **kw):
    return jsonify({"ok": False, "error": str(msg), **kw})


def _guard(fn):
    """把异常收敛成 JSON，不把 traceback 抛给前端。"""
    def _wrap(*a, **kw):
        try:
            return fn(*a, **kw)
        except core.AppError as e:
            core.LOG.push("err", str(getattr(e, "detail", e)))
            return _err(getattr(e, "detail", e))
        except ValueError as e:
            return _err(e)
        except Exception as e:  # noqa: BLE001
            core.LOG.push("err", f"{type(e).__name__}: {e}")
            return _err(f"{type(e).__name__}: {e}")
    _wrap.__name__ = fn.__name__
    return _wrap


# ────────────────────────── 静态页 ──────────────────────────

@app.get("/")
def index():
    return send_from_directory(UI_DIR, "index.html")


@app.get("/ui/<path:name>")
def ui_file(name: str):
    return send_from_directory(UI_DIR, name)


@app.get("/favicon.ico")
def favicon():
    return ("", 204)


# ────────────────────────── 会话 ──────────────────────────

@app.get("/api/session")
@_guard
def api_session():
    return _ok(
        loggedIn=core.SESSION.ready,
        profile=core.SESSION.profile,
        moliDir=str(core.MOLI_DIR),
    )


@app.post("/api/login")
@_guard
def api_login():
    d = request.get_json(silent=True) or {}
    user = (d.get("user") or "").strip()
    pwd = d.get("password") or ""
    school = str(d.get("schoolCode") or "216").strip()
    fresh = bool(d.get("freshDevice"))
    if not user or not pwd:
        raise ValueError("学号和密码都要填")
    prof = core.SESSION.login(user, pwd, school, fresh_device=fresh)
    return _ok(profile=prof)


@app.post("/api/logout")
@_guard
def api_logout():
    core.SESSION.logout()
    return _ok()


# ────────────────────────── 学校 ──────────────────────────

@app.get("/api/schools")
@_guard
def api_schools():
    return _ok(schools=core.fetch_schools())


# ────────────────────────── 平台分支（android / ios） ──────────────────────────

@app.get("/api/platform")
@_guard
def api_platform_get():
    u = core.moli_upstream
    models = u.IOS_DEVICE_MODELS if u.PLATFORM_MODE == "ios" else u.DEVICE_MODELS
    return _ok(platform=u.PLATFORM_MODE, models=list(models), version=u.VERSION)


@app.post("/api/platform")
@_guard
def api_platform_set():
    u = core.moli_upstream
    d = request.get_json(silent=True) or {}
    r = u.set_platform(str(d.get("platform") or "").strip().lower())
    if r["previous"] != r["platform"]:
        core.LOG.push("warn", f"[platform] {r['previous']} → {r['platform']}")
    models = u.IOS_DEVICE_MODELS if r["platform"] == "ios" else u.DEVICE_MODELS
    return _ok(platform=r["platform"], previous=r["previous"], models=list(models))


# ────────────────────────── 跑步 ──────────────────────────

@app.post("/api/run")
@_guard
def api_run():
    if not core.SESSION.ready:
        raise ValueError("请先登录")
    d = request.get_json(silent=True) or {}
    distance = round(float(d.get("distance") or 1200), 1)
    if not 100 <= distance <= 20000:
        raise ValueError("距离需在 100 ~ 20000 米之间")
    ra_name = (d.get("raName") or "").strip()

    face = (d.get("face") or "").strip()
    face_path = ""
    if face:
        p = core.faces_dir() / face
        if p.is_file():
            face_path = str(p)

    pace = d.get("pace")
    pace_t = None
    if isinstance(pace, list) and len(pace) == 2:
        lo, hi = float(pace[0]), float(pace[1])
        if lo > 0 and hi >= lo:
            pace_t = (lo, hi)

    cad = d.get("cadence")
    cad_t = None
    if isinstance(cad, list) and len(cad) == 2:
        lo, hi = float(cad[0]), float(cad[1])
        if lo > 0 and hi >= lo:
            cad_t = (lo, hi)

    chk = core.precheck_run(distance, pace_t, cad_t)
    if chk["level"] == "block":
        bad = "；".join(i["text"] for i in chk["issues"] if i["level"] == "block")
        return jsonify({"ok": False, "error": f"预检未通过：{bad}", "precheck": chk}), 409

    tries = 3
    try:
        tries = max(1, min(5, int(d.get("attempts") or 3)))
    except Exception:  # noqa: BLE001
        tries = 3

    job = core.start_run(distance, ra_name, face_path, pace_t, cad_t, max_attempts=tries)
    return _ok(job=job.to_dict(), precheck=chk)


@app.get("/api/run/precheck")
@_guard
def api_run_precheck():
    """开跑前单独问一次预检结果，前端可以在拖滑条时就提示。"""
    q = request.args
    distance = round(float(q.get("distance") or 1200), 1)
    pace_t = None
    if q.get("paceLo") and q.get("paceHi"):
        pace_t = (float(q["paceLo"]), float(q["paceHi"]))
    cad_t = None
    if q.get("cadLo") and q.get("cadHi"):
        cad_t = (float(q["cadLo"]), float(q["cadHi"]))
    return _ok(precheck=core.precheck_run(distance, pace_t, cad_t))


@app.get("/api/protocol")
@_guard
def api_protocol():
    """只读探协议：返回 ok / suspect / unknown，suspect 时界面该挂横幅。"""
    return _ok(probe=core.probe_protocol())


@app.get("/api/job/<jid>")
@_guard
def api_job(jid: str):
    job = core.JOBS.get(jid)
    if job is None:
        raise ValueError("任务不存在")
    return _ok(job=job.to_dict())


@app.get("/api/jobs")
@_guard
def api_jobs():
    return _ok(jobs=[j.to_dict() for j in core.JOBS.all()[:20]])


# ────────────────────────── 轨迹底座 ──────────────────────────

@app.get("/api/track/base")
@_guard
def api_track_base():
    ra = (request.args.get("ra") or "").strip()
    code = (request.args.get("code") or "").strip()
    return _ok(**core.load_track_base(ra, code), schoolCode=core.current_school_code())


@app.post("/api/track/base")
@_guard
def api_track_base_save():
    d = request.get_json(silent=True) or {}
    ra = (d.get("ra") or "").strip()
    if not ra:
        raise ValueError("先选一个跑区")
    pts = d.get("points") or []
    code = str(d.get("code") or "").strip()
    return _ok(**core.save_track_base(ra, pts, code))


@app.get("/api/track/dir")
@_guard
def api_track_dir():
    return _ok(dir=str(core.tracks_dir()), schoolCode=core.current_school_code())


@app.get("/api/track/list")
@_guard
def api_track_list():
    code = (request.args.get("code") or "").strip()
    return _ok(**core.list_track_files(code), schoolCode=core.current_school_code())


@app.post("/api/track/pick")
@_guard
def api_track_pick():
    d = request.get_json(silent=True) or {}
    item_id = (d.get("id") or "").strip()
    if not item_id:
        raise ValueError("缺少条目 id")
    return _ok(**core.read_track_item(item_id, str(d.get("code") or "").strip()))


@app.post("/api/track/add")
@_guard
def api_track_add():
    d = request.get_json(silent=True) or {}
    return _ok(**core.add_track_preset((d.get("name") or "").strip(), d.get("points") or []))


# ────────────────────────── 地图 / 学校定位 ──────────────────────────

@app.get("/api/map/config")
@_guard
def api_map_config():
    return _ok(**core.map_config())


@app.post("/api/map/config")
@_guard
def api_map_config_set():
    d = request.get_json(silent=True) or {}
    return _ok(**core.set_map_config(str(d.get("key") or ""), str(d.get("security") or "")))


@app.get("/api/geo/schools")
@_guard
def api_geo_list():
    return _ok(schools=core.load_school_geo(), schoolCode=core.current_school_code())


@app.post("/api/geo/schools")
@_guard
def api_geo_save():
    d = request.get_json(silent=True) or {}
    return _ok(**core.save_school_geo(d.get("items") or d))


# ────────────────────────── 记录 ──────────────────────────

@app.get("/api/session/probe")
@_guard
def api_session_probe():
    """只读探活：登录态是否仍被上游接受。"""
    return _ok(**core.probe_session(force=bool(request.args.get("force"))))

@app.get("/api/records")
@_guard
def api_records():
    data = core.fetch_records()
    st = core._RECORDS_STATE
    return _ok(data=data, stale=bool(st.get("stale")), snapshotAt=st.get("at", ""))


@app.get("/api/stats")
@_guard
def api_stats():
    """本地台账报表：次数、里程、按月、成功率、连续天数。"""
    return _ok(stats=core.stats_summary())


@app.get("/api/sport")
@_guard
def api_sport():
    return _ok(data=core.fetch_sport())


@app.get("/api/detail")
@_guard
def api_detail():
    rid = (request.args.get("id") or "").strip()
    table = (request.args.get("table") or "").strip()
    if not rid:
        raise ValueError("缺少记录 id")
    return _ok(data=core.fetch_detail(rid, table))


# ────────────────────────── 人脸素材 ──────────────────────────

@app.get("/api/faces")
@_guard
def api_faces():
    return _ok(faces=core.list_faces(), dir=str(core.faces_dir()))


@app.post("/api/faces")
@_guard
def api_face_upload():
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("没有收到文件")
    name = pathlib.Path(f.filename).name
    if pathlib.Path(name).suffix.lower() not in {".jpg", ".jpeg", ".png"}:
        raise ValueError("只收 jpg / png")
    dst = core.faces_dir() / name
    f.save(str(dst))
    core.LOG.push("ok", f"人脸素材已入库：{name}")
    return _ok(name=name, faces=core.list_faces())


@app.get("/api/face-thumb/<name>")
def api_face_thumb(name: str):
    from flask import send_file
    p = core.faces_dir() / pathlib.Path(name).name
    if not p.is_file():
        return ("", 404)
    return send_file(str(p), mimetype="image/jpeg", max_age=30)


@app.delete("/api/faces/<name>")
@_guard
def api_face_delete(name: str):
    p = core.faces_dir() / pathlib.Path(name).name
    if p.is_file():
        p.unlink()
        core.LOG.push("dim", f"已移除人脸素材 {name}")
    return _ok(faces=core.list_faces())


# ────────────────────────── 日志 ──────────────────────────

@app.get("/api/logs")
@_guard
def api_logs():
    since = int(request.args.get("since") or 0)
    if since <= 0:
        return _ok(logs=core.LOG.tail(300))
    return _ok(logs=core.LOG.since(since))


@app.post("/api/logs/clear")
@_guard
def api_logs_clear():
    core.LOG.clear()
    return _ok()


# ────────────────────────── 杂项 ──────────────────────────

@app.get("/api/ping")
def api_ping():
    return _ok(pong=True)


def run(host: str = "127.0.0.1", port: int = 8731) -> None:
    try:
        core.SESSION.restore()
    except Exception:
        pass
    app.run(host=host, port=port, debug=False, threaded=True, use_reloader=False)
