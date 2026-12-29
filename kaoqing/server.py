# -*- coding: utf-8 -*-
"""HTTP 服务：零依赖（只用标准库），本地运行，浏览器打开即用。"""

import base64
import binascii
import datetime
import hmac
import json
import math
import os
import re
import shutil
import threading
import time
import traceback
import webbrowser
import socketserver
from html import escape as html_escape
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs, quote

try:
    # Python 3.7+ 自带多线程版；3.6 没有，下面补一个等价的
    from http.server import ThreadingHTTPServer
except ImportError:
    class ThreadingHTTPServer(socketserver.ThreadingMixIn, HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

# 可选访问口令（部署到公网时用环境变量开启，如 KAOQING_AUTH=user:pass；本地不设置则不启用）
# 开启后使用自带的登录页 + Cookie 会话（微信内置浏览器也能正常弹出输入框），不依赖浏览器 Basic Auth 弹窗。
AUTH_RAW = os.environ.get("KAOQING_AUTH", "")

SESSION_TTL = 7 * 86400          # 登录有效期 7 天
SESSIONS = {}                    # 会话令牌 -> 过期时间戳（仅存内存，服务重启后需重新登录）
_SESS_LOCK = threading.Lock()


def _new_session():
    tok = binascii.hexlify(os.urandom(24)).decode("ascii")
    now = time.time()
    with _SESS_LOCK:
        for k in [k for k, v in SESSIONS.items() if v < now]:
            SESSIONS.pop(k, None)
        SESSIONS[tok] = now + SESSION_TTL
    return tok


def _session_ok(tok):
    if not tok:
        return False
    now = time.time()
    with _SESS_LOCK:
        exp = SESSIONS.get(tok)
        if exp is None:
            return False
        if exp < now:
            SESSIONS.pop(tok, None)
            return False
        return True


def _drop_session(tok):
    if tok:
        with _SESS_LOCK:
            SESSIONS.pop(tok, None)


LOGIN_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no">
<title>登录 · 工地考勤系统</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{min-height:100%}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Helvetica Neue",Arial,sans-serif;
  background:linear-gradient(160deg,#1b3a6b 0%,#1f6feb 55%,#3d8bfd 100%);
  display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px 18px;
  -webkit-tap-highlight-color:transparent}
.card{width:100%;max-width:380px;background:#fff;border-radius:18px;padding:34px 26px 26px;
  box-shadow:0 18px 50px rgba(10,30,70,.28)}
.logo{width:56px;height:56px;margin:0 auto 14px;border-radius:16px;background:#eaf2ff;display:flex;align-items:center;justify-content:center;font-size:30px}
h1{font-size:21px;text-align:center;color:#18263c;letter-spacing:1px;font-weight:600}
.sub{text-align:center;color:#8a97ab;font-size:13px;margin:6px 0 26px}
label{display:block;font-size:14px;color:#45536b;margin-bottom:16px}
input[type=text],input[type=password]{display:block;width:100%;margin-top:7px;padding:13px 14px;font-size:16px;
  border:1px solid #d4dbe7;border-radius:10px;background:#f8fafc;color:#18263c;outline:none;
  -webkit-appearance:none;transition:border-color .15s,background .15s}
input:focus{border-color:#1f6feb;background:#fff;box-shadow:0 0 0 3px rgba(31,111,235,.12)}
.err{background:#fdecec;color:#c0392b;border:1px solid #f5c2c0;border-radius:9px;padding:10px 12px;font-size:14px;margin-bottom:16px;text-align:center}
button{display:block;width:100%;margin-top:6px;padding:14px;font-size:17px;font-weight:600;color:#fff;letter-spacing:4px;
  background:linear-gradient(180deg,#2b7bf3,#1a62d6);border:0;border-radius:10px;cursor:pointer;box-shadow:0 6px 16px rgba(31,111,235,.32)}
button:active{transform:translateY(1px);opacity:.92}
.foot{text-align:center;color:#a3aec0;font-size:12px;margin-top:22px}
@media (max-width:360px){.card{padding:28px 20px 22px}}
</style>
</head>
<body>
<div class="card">
  <div class="logo">&#127959;&#65039;</div>
  <h1>工地考勤系统</h1>
  <div class="sub">考勤 · 借支 · 工资管理</div>
  <form method="post" action="/login" autocomplete="off">
    <input type="hidden" name="next" value="{{NEXT}}">
    <label>账号<input type="text" name="username" value="{{USER}}" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="请输入账号" required></label>
    <label>密码<input type="password" name="password" autocomplete="current-password" placeholder="请输入密码" required></label>
    {{ERROR}}
    <button type="submit">登 录</button>
  </form>
  <div class="foot">请使用管理员提供的账号登录</div>
</div>
</body>
</html>"""

from . import db, reports, importer
from .pinyin import first_letters

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def today():
    return datetime.date.today().isoformat()


def this_year():
    return datetime.date.today().year


# ------------------------------------------------------------------ 工具
class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.msg = msg
        self.code = code


def need(data, key):
    v = data.get(key)
    if v is None or (isinstance(v, str) and not v.strip()):
        raise ApiError("缺少字段：%s" % key)
    return v


def to_float(v, default=0.0, field="数值", max_abs=1e9):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(f):
        raise ApiError("%s应为有限数值：%s" % (field, v))
    if abs(f) > max_abs:
        raise ApiError("%s超出允许范围：%s" % (field, v))
    return f


def need_param(params, key):
    vals = params.get(key)
    if not vals or not str(vals[0]).strip():
        raise ApiError("缺少参数：%s" % key)
    return vals[0]


def _reject_json_constant(s):
    raise ApiError("请求数据包含非法数值：%s" % s)


def to_int(v, field="参数"):
    try:
        return int(v)
    except (TypeError, ValueError):
        raise ApiError("%s应为整数：%s" % (field, v))


def check_year(v):
    y = to_int(v, "年度")
    if y < 1900 or y > 2100:
        raise ApiError("年度超出有效范围：%s" % v)
    return y


def check_month(v):
    m = to_int(v, "月份")
    if m < 1 or m > 12:
        raise ApiError("月份应为 1-12：%s" % v)
    return m


def check_exists(table, ident, label):
    """校验外键目标存在，避免 SQLite 约束异常导致连接事务残留。"""
    if not db.query_one("SELECT id FROM %s WHERE id=?" % table, (ident,)):
        raise ApiError("%s不存在：%s" % (label, ident))


def check_date(s, field="日期"):
    s = (s or "").strip()
    if not DATE_RE.match(s):
        raise ApiError("%s格式应为 YYYY-MM-DD" % field)
    try:
        # strptime 在 Python 3.6 也能用（fromisoformat 要 3.7+）
        datetime.datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        raise ApiError("%s不是有效日期：%s" % (field, s))
    return s


def next_code(table, prefix=""):
    """生成下一个可用编号（数字递增）。"""
    rows = db.query("SELECT code FROM %s" % table)
    mx = 0
    for r in rows:
        m = re.match(r"^\s*(\d+)\s*$", r["code"] or "")
        if m:
            mx = max(mx, int(m.group(1)))
    return str(mx + 1)


# ------------------------------------------------------------------ 业务处理
def h_meta(params):
    year = check_year(params.get("year", [this_year()])[0])
    projects = db.query("SELECT * FROM projects")
    projects.sort(key=lambda p: (reports.code_sort_key(p["code"]), p["name"]))
    workers = db.query(
        "SELECT id, code, name, job, dept, phone, idcard, bank_no, bank_name, "
        "note, active, pinyin FROM workers"
    )
    workers.sort(key=lambda w: (reports.code_sort_key(w["code"]), w["name"]))
    rates = db.query(
        "SELECT * FROM rates ORDER BY worker_id, eff_from DESC"
    )
    by_worker = {}
    for r in rates:
        by_worker.setdefault(r["worker_id"], []).append(r)
    for w in workers:
        w["rates"] = by_worker.get(w["id"], [])
        cur = w["rates"][0] if w["rates"] else None
        w["day_rate"] = cur["day_rate"] if cur else 0
        w["hour_rate"] = cur["hour_rate"] if cur else 0
        w["eff_from"] = cur["eff_from"] if cur else ""
    y = this_year()
    # 年份下拉：所有有数据的年份 + 当前年 + 下一年（提前开放，方便录入新年度）
    years = sorted(set([r["y"] for r in db.query(
        "SELECT DISTINCT substr(work_date,1,4) AS y FROM attendance "
        "UNION SELECT DISTINCT substr(pay_date,1,4) AS y FROM advances "
        "UNION SELECT DISTINCT substr(pay_date,1,4) AS y FROM expenses") if r["y"]]
        + [str(y), str(y + 1)]), reverse=True)
    depts = [r["dept"] for r in db.query(
        "SELECT DISTINCT dept FROM workers WHERE dept<>'' ORDER BY dept")]
    attended_ids = [r["worker_id"] for r in db.query(
        "SELECT DISTINCT worker_id FROM attendance WHERE work_date BETWEEN ? AND ?",
        ("%04d-01-01" % year, "%04d-12-31" % year))]
    # 借支记录里的经办人往往就是班组长 / 包工头，给批量分组当线索用（仅提示，不自动写入）
    handler_hints = db.query(
        "SELECT handler, COUNT(*) AS n, ROUND(SUM(amount), 2) AS total "
        "FROM advances WHERE handler<>'' GROUP BY handler ORDER BY total DESC LIMIT 20")
    # 默认打开当前自然年；年份下拉里始终多开放一年（当前年+1）
    default_year = y
    lm = db.query_one("SELECT MAX(work_date) AS d FROM attendance WHERE work_date LIKE ?",
                      ("%d-%%" % default_year,))
    default_month = int(lm["d"][5:7]) if lm and lm["d"] else datetime.date.today().month
    # 切换年份时建议停留的月份：该年最后有考勤的月份；无考勤则当年用本月、其他年用 1 月
    ly = db.query_one("SELECT MAX(work_date) AS d FROM attendance WHERE work_date LIKE ?",
                      ("%d-%%" % year,))
    year_last_month = int(ly["d"][5:7]) if ly and ly["d"] else (
        datetime.date.today().month if year == y else 1)
    return {"year": year, "projects": projects, "workers": workers,
            "years": years, "depts": depts, "default_year": default_year,
            "server_year": y, "default_month": default_month,
            "year_last_month": year_last_month,
            "handler_hints": handler_hints,
            "attended_worker_ids": attended_ids}


def h_overview(params):
    return reports.overview(check_year(params.get("year", [this_year()])[0]))


def h_conflicts(params):
    year = check_year(params.get("year", [this_year()])[0])
    month = params.get("month", [None])[0]
    return reports.check_conflicts(year, check_month(month) if month else None)


# ---- 项目
def h_project_save(data):
    pid = to_int(data["id"], "项目ID") if data.get("id") else None
    code = str(need(data, "code")).strip()
    name = str(need(data, "name")).strip()
    note = data.get("note", "") or ""
    if pid:
        dup = db.query_one("SELECT id FROM projects WHERE code=? AND id<>?", (code, pid))
        if dup:
            raise ApiError("项目编号 %s 已存在" % code)
        db.execute("UPDATE projects SET code=?,name=?,note=? WHERE id=?",
                   (code, name, note, pid))
        db.log("project.update", "%s %s" % (code, name))
        return {"id": pid}
    if db.query_one("SELECT id FROM projects WHERE code=?", (code,)):
        raise ApiError("项目编号 %s 已存在" % code)
    nid = db.execute("INSERT INTO projects(code,name,note) VALUES(?,?,?)",
                     (code, name, note))
    db.log("project.create", "%s %s" % (code, name))
    return {"id": nid}


def h_project_delete(data):
    pid = to_int(need(data, "id"), "项目ID")
    n = db.query_one("SELECT COUNT(*) c FROM attendance WHERE project_id=?", (pid,))["c"]
    if n and not data.get("force"):
        raise ApiError("该项目已有 %d 条考勤记录，确认删除请勾选「连同考勤一起删除」" % n)
    db.execute("DELETE FROM attendance WHERE project_id=?", (pid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.log("project.delete", str(pid))
    return {"ok": True}


# ---- 员工
def h_worker_save(data):
    wid = to_int(data["id"], "员工ID") if data.get("id") else None
    code = str(need(data, "code")).strip()
    name = str(need(data, "name")).strip()
    fields = {
        "job": data.get("job", "") or "",
        "dept": data.get("dept", "") or "",
        "phone": data.get("phone", "") or "",
        "idcard": data.get("idcard", "") or "",
        "bank_no": data.get("bank_no", "") or "",
        "bank_name": data.get("bank_name", "") or "",
        "note": data.get("note", "") or "",
    }
    py = first_letters(name)
    # 先校验单价参数，避免员工档案已更新、单价却因非法日期/负数而失败
    rate_input = None
    if "day_rate" in data or "hour_rate" in data:
        day_rate = to_float(data.get("day_rate"), field="日单价", max_abs=1e7)
        hour_rate = to_float(data.get("hour_rate"), field="小时单价", max_abs=1e7)
        if day_rate < 0 or hour_rate < 0:
            raise ApiError("单价不能为负数")
        eff = check_date(data.get("eff_from") or today(), "生效日期")
        rate_input = (day_rate, hour_rate, eff)
    if wid:
        dup = db.query_one("SELECT id FROM workers WHERE code=? AND id<>?", (code, wid))
        if dup:
            raise ApiError("员工编号 %s 已存在" % code)
        db.execute(
            "UPDATE workers SET code=?,name=?,pinyin=?,job=?,dept=?,phone=?,idcard=?,"
            "bank_no=?,bank_name=?,note=? WHERE id=?",
            (code, name, py, fields["job"], fields["dept"], fields["phone"],
             fields["idcard"], fields["bank_no"], fields["bank_name"],
             fields["note"], wid))
    else:
        if db.query_one("SELECT id FROM workers WHERE code=?", (code,)):
            raise ApiError("员工编号 %s 已存在" % code)
        wid = db.execute(
            "INSERT INTO workers(code,name,pinyin,job,dept,phone,idcard,bank_no,"
            "bank_name,note) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (code, name, py, fields["job"], fields["dept"], fields["phone"],
             fields["idcard"], fields["bank_no"], fields["bank_name"], fields["note"]))

    # 单价：有变动就写一条新的生效记录（历史单价保留，不影响已算过的月份）
    if rate_input:
        day_rate, hour_rate, eff = rate_input
        last = db.query_one(
            "SELECT * FROM rates WHERE worker_id=? ORDER BY eff_from DESC, id DESC LIMIT 1",
            (wid,))
        if last and abs(last["day_rate"] - day_rate) < 1e-9 \
                and abs(last["hour_rate"] - hour_rate) < 1e-9:
            pass
        else:
            if last and last["eff_from"] == eff:
                db.execute("UPDATE rates SET day_rate=?,hour_rate=? WHERE id=?",
                           (day_rate, hour_rate, last["id"]))
            else:
                db.execute(
                    "INSERT INTO rates(worker_id,eff_from,day_rate,hour_rate,note) "
                    "VALUES(?,?,?,?,?)",
                    (wid, eff, day_rate, hour_rate, data.get("rate_note", "") or ""))
    db.log("worker.save", "%s %s" % (code, name))
    return {"id": wid}


def h_worker_delete(data):
    wid = to_int(need(data, "id"), "员工ID")
    n = db.query_one("SELECT COUNT(*) c FROM attendance WHERE worker_id=?", (wid,))["c"]
    if n and not data.get("force"):
        raise ApiError("该员工已有 %d 条考勤记录，确认删除请勾选「连同考勤一起删除」" % n)
    db.execute("DELETE FROM attendance WHERE worker_id=?", (wid,))
    db.execute("DELETE FROM advances WHERE worker_id=?", (wid,))
    db.execute("DELETE FROM expenses WHERE worker_id=?", (wid,))
    db.execute("DELETE FROM rates WHERE worker_id=?", (wid,))
    db.execute("DELETE FROM workers WHERE id=?", (wid,))
    db.log("worker.delete", str(wid))
    return {"ok": True}


def h_worker_batch_dept(data):
    """批量设置「项目部 / 班组」——报表 5 按班组拉人的基础。

    dept 传空字符串表示清除这些人的分组。
    """
    ids = data.get("ids") or []
    if not isinstance(ids, list) or not ids:
        raise ApiError("请先勾选要分组的员工")
    ids = [to_int(i, "员工ID") for i in ids]
    dept = str(data.get("dept", "") or "").strip()
    db.execute(
        "UPDATE workers SET dept=? WHERE id IN (%s)" % ",".join("?" * len(ids)),
        [dept] + ids)
    db.log("worker.batch_dept", "%d 人 → %s" % (len(ids), dept or "(清除分组)"))
    return {"ok": True, "count": len(ids), "dept": dept}


def h_worker_rates(params):
    wid = to_int(need_param(params, "worker_id"), "员工ID")
    return db.query("SELECT * FROM rates WHERE worker_id=? ORDER BY eff_from DESC, id DESC",
                    (wid,))


def h_rate_delete(data):
    db.execute("DELETE FROM rates WHERE id=?", (to_int(need(data, "id"), "单价ID"),))
    return {"ok": True}


# ---- 考勤
def h_attendance_get(params):
    """某项目某月的考勤网格：每个员工 1..31 天的 days / ot_hours。

    默认只显示本月在本项目有考勤的员工（避免混入几十条空行）；
    传 show_all=1 时一并显示本月在其他项目有考勤的员工，方便横向对比。
    """
    year = check_year(params.get("year", [this_year()])[0])
    month = check_month(params.get("month", [1])[0])
    project_id = to_int(need_param(params, "project_id"), "项目ID")
    show_all = params.get("show_all", ["0"])[0] == "1"
    d1, d2, last = reports.month_range(year, month)

    rows = db.query(
        "SELECT worker_id, work_date, days, ot_hours, note FROM attendance "
        "WHERE project_id=? AND work_date BETWEEN ? AND ?",
        (project_id, d1, d2))

    # 默认只显示本项目本月有考勤的人；show_all=1 时包含其他项目本月人员
    wid_set = {r["worker_id"] for r in rows}
    if show_all:
        rows2 = db.query(
            "SELECT DISTINCT worker_id FROM attendance WHERE work_date BETWEEN ? AND ?",
            (d1, d2))
        wid_set |= {r["worker_id"] for r in rows2}

    workers = {}
    if wid_set:
        q = "SELECT id,code,name,job,dept FROM workers WHERE id IN (%s)" % \
            ",".join("?" * len(wid_set))
        for w in db.query(q, tuple(wid_set)):
            workers[w["id"]] = w

    grid = {}
    for r in rows:
        day = int(r["work_date"][8:10])
        grid.setdefault(r["worker_id"], {})[day] = {
            "days": r["days"], "ot": r["ot_hours"], "note": r["note"]}

    # 全部员工本月在其他项目的合计，用于实时查重（包含新添加的人员）
    other = {}
    for r in db.query(
            "SELECT a.worker_id, a.work_date, a.days, a.ot_hours "
            "FROM attendance a "
            "WHERE a.project_id<>? AND a.work_date BETWEEN ? AND ?",
            (project_id, d1, d2)):
        day = int(r["work_date"][8:10])
        o = other.setdefault(r["worker_id"], {}).setdefault(day, {"days": 0.0, "ot": 0.0})
        o["days"] += r["days"]
        o["ot"] += r["ot_hours"]

    # 上月该项目有考勤的人数（用于「引入上月人员」按钮）
    py, pm = (year - 1, 12) if month == 1 else (year, month - 1)
    pd1, pd2, _ = reports.month_range(py, pm)
    prev_wids = [r["worker_id"] for r in db.query(
        "SELECT DISTINCT worker_id FROM attendance "
        "WHERE project_id=? AND work_date BETWEEN ? AND ?",
        (project_id, pd1, pd2))]

    out = []
    for wid, w in workers.items():
        cells = grid.get(wid, {})
        ocells = other.get(wid, {})
        out.append({
            "worker_id": wid, "worker_code": w["code"], "worker_name": w["name"],
            "job": w["job"], "dept": w["dept"],
            "cells": {str(k): v for k, v in cells.items()},
            "other": {str(k): v for k, v in ocells.items()},
            "days": round(sum(c["days"] for c in cells.values()), 2),
            "ot": round(sum(c["ot"] for c in cells.values()), 2),
        })
    out.sort(key=lambda r: (reports.code_sort_key(r["worker_code"]), r["worker_name"]))
    other_all = {str(wid): {str(d): v for d, v in dm.items()} for wid, dm in other.items()}
    # 红点格悬浮说明：带具体项目名和数值，便于一眼看出为什么异常
    conf = reports.check_conflicts(year, month)
    tips = {}
    for item in conf["duplicate_days"]:
        key = "%d|%s" % (item["worker_id"], item["date"])
        detail = " + ".join("%s %s天" % (p["project_name"], "%g" % p["days"])
                           for p in item["projects"])
        tips.setdefault(key, []).append(
            "跨项目出勤合计 %s 天 > 1 天（%s）" % ("%g" % item["total_days"], detail))
    for item in conf["overtime_over"]:
        key = "%d|%s" % (item["worker_id"], item["date"])
        detail = " + ".join("%s %sh" % (p["project_name"], "%g" % p["ot_hours"])
                           for p in item["projects"])
        tips.setdefault(key, []).append(
            "当日加班合计 %s 小时 > 8 小时（%s）" % ("%g" % item["total_ot"], detail))
    conflict_tips = {
        k: "⚠ 异常原因：\n" + "\n".join(v) +
           "\n汇总按封顶计算（出勤 1 天 / 加班 8 小时），成本按比例分摊。"
        for k, v in tips.items()
    }
    return {"year": year, "month": month, "project_id": project_id,
            "days_in_month": last, "rows": out, "other_all": other_all,
            "prev_worker_ids": prev_wids, "conflict_tips": conflict_tips}


def h_attendance_save(data):
    """保存一批考勤单元格。cells: [{worker_id, day, days, ot}]，days=0 且 ot=0 视为清除。

    返回保存后的冲突提示（跨项目重复 / 加班超 8 小时）。
    """
    project_id = to_int(need(data, "project_id"), "项目ID")
    year = check_year(need(data, "year"))
    month = check_month(need(data, "month"))
    _, _, last = reports.month_range(year, month)
    cells = data.get("cells") or []
    if not cells:
        raise ApiError("没有要保存的内容")

    check_exists("projects", project_id, "项目")
    wids = sorted({to_int(c.get("worker_id", 0), "员工ID") for c in cells})
    if wids:
        found = {r["id"] for r in db.query(
            "SELECT id FROM workers WHERE id IN (%s)" % ",".join("?" * len(wids)),
            tuple(wids))}
        missing = [w for w in wids if w not in found]
        if missing:
            raise ApiError("员工不存在：" + "、".join(map(str, missing)))

    ops = []
    for c in cells:
        day = to_int(c.get("day", 0), "日期")
        if day < 1 or day > last:
            raise ApiError("%d 月没有 %d 号" % (month, day))
        wid = to_int(c.get("worker_id", 0), "员工ID")
        days = to_float(c.get("days"), field="出勤天数", max_abs=1)
        ot = to_float(c.get("ot"), field="加班小时", max_abs=24)
        if days not in (0.0, 0.5, 1.0):
            raise ApiError("出勤天数只能是 0、0.5 或 1")
        if ot < 0:
            raise ApiError("加班小时不能为负数")
        date = "%04d-%02d-%02d" % (year, month, day)
        if days == 0 and ot == 0:
            ops.append(("del", wid, date, None, None))
        else:
            ops.append(("set", wid, date, days, ot))

    # 批量写入必须整体成功或整体回滚，否则残留事务会锁住整个数据库
    conn = db.get_conn()
    try:
        for kind, wid, date, days, ot in ops:
            if kind == "del":
                conn.execute(
                    "DELETE FROM attendance WHERE project_id=? AND worker_id=? AND work_date=?",
                    (project_id, wid, date))
            else:
                conn.execute(
                    "INSERT INTO attendance(project_id,worker_id,work_date,days,ot_hours) "
                    "VALUES(?,?,?,?,?) "
                    "ON CONFLICT(project_id,worker_id,work_date) DO UPDATE SET "
                    "days=excluded.days, ot_hours=excluded.ot_hours",
                    (project_id, wid, date, days, ot))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    db.log("attendance.save", "p%s %d-%02d %d cells" % (project_id, year, month, len(ops)))

    # 只检查受影响的员工
    wids = sorted({o[1] for o in ops})
    conf = reports.check_conflicts(year, month)
    wset = set(wids)
    return {
        "ok": True, "saved": len(ops),
        "warnings": {
            "duplicate_days": [x for x in conf["duplicate_days"] if x["worker_id"] in wset],
            "overtime_over": [x for x in conf["overtime_over"] if x["worker_id"] in wset],
        },
    }


def h_attendance_clear_row(data):
    """清空某员工某月在某项目的全部考勤。"""
    project_id = to_int(need(data, "project_id"), "项目ID")
    wid = to_int(need(data, "worker_id"), "员工ID")
    year = check_year(need(data, "year"))
    month = check_month(need(data, "month"))
    d1, d2, _ = reports.month_range(year, month)
    db.execute(
        "DELETE FROM attendance WHERE project_id=? AND worker_id=? "
        "AND work_date BETWEEN ? AND ?", (project_id, wid, d1, d2))
    db.log("attendance.clear", "p%s w%s %d-%02d" % (project_id, wid, year, month))
    return {"ok": True}


# ---- 借支 / 垫款
def _funds_list(table, params):
    year = check_year(params.get("year", [this_year()])[0])
    month = params.get("month", [None])[0]
    wid = params.get("worker_id", [None])[0]
    d1, d2 = "%04d-01-01" % year, "%04d-12-31" % year
    if month:
        d1, d2, _ = reports.month_range(year, check_month(month))
    sql = ("SELECT f.id,f.worker_id,f.pay_date,f.amount,f.method,f.handler,f.note,"
           "w.name AS worker_name,w.code AS worker_code "
           "FROM %s f JOIN workers w ON w.id=f.worker_id WHERE f.pay_date BETWEEN ? AND ?" % table)
    args = [d1, d2]
    if wid:
        sql += " AND f.worker_id=?"
        args.append(to_int(wid, "员工ID"))
    sql += " ORDER BY f.pay_date DESC, f.id DESC"
    rows = db.query(sql, args)
    return {"rows": rows, "total": reports.money(sum(r["amount"] for r in rows))}


def _funds_save(table, data):
    fid = data.get("id")
    wid = to_int(need(data, "worker_id"), "员工ID")
    date = check_date(need(data, "pay_date"), "日期")
    amount = to_float(need(data, "amount"), field="金额", max_abs=1e9)
    if amount <= 0:
        raise ApiError("金额必须大于 0")
    check_exists("workers", wid, "员工")
    method = data.get("method", "") or ""
    handler = data.get("handler", "") or ""
    note = data.get("note", "") or ""
    if fid:
        db.execute(
            "UPDATE %s SET worker_id=?,pay_date=?,amount=?,method=?,handler=?,note=? "
            "WHERE id=?" % table, (wid, date, amount, method, handler, note,
                                  to_int(fid, "记录ID")))
    else:
        fid = db.execute(
            "INSERT INTO %s(worker_id,pay_date,amount,method,handler,note) "
            "VALUES(?,?,?,?,?,?)" % table, (wid, date, amount, method, handler, note))
    db.log("%s.save" % table, "w%s %s %s" % (wid, date, amount))
    return {"id": fid}


def _funds_delete(table, data):
    db.execute("DELETE FROM %s WHERE id=?" % table, (to_int(need(data, "id"), "记录ID"),))
    return {"ok": True}


def _batch_ids(data, field="ids"):
    raw = data.get(field)
    if not isinstance(raw, list):
        raise ApiError("请选择要操作的记录")
    ids = sorted({to_int(x, "记录ID") for x in raw})
    if not ids or len(ids) > 5000:
        raise ApiError("一次最多操作 5000 条记录")
    return ids


def _funds_batch_delete(table, data):
    ids = _batch_ids(data)
    conn = db.get_conn()
    try:
        conn.executemany("DELETE FROM %s WHERE id=?" % table, [(i,) for i in ids])
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"ok": True, "deleted": len(ids)}


def _funds_batch_update(table, data):
    ids = _batch_ids(data)
    f = data.get("fields") or {}
    if not isinstance(f, dict):
        raise ApiError("修改内容格式不对")
    sets, args = [], []
    if "pay_date" in f and f["pay_date"] not in (None, ""):
        sets.append("pay_date=?"); args.append(check_date(f["pay_date"], "日期"))
    if "amount" in f and f["amount"] not in (None, ""):
        a = to_float(f["amount"], field="金额", max_abs=1e9)
        if a <= 0:
            raise ApiError("金额必须大于 0")
        sets.append("amount=?"); args.append(round(a, 2))
    for k in ("method", "handler", "note"):
        if k in f and f[k] is not None:
            sets.append("%s=?" % k); args.append(str(f[k])[:200])
    if not sets:
        raise ApiError("请至少填写一项要修改的内容")
    conn = db.get_conn()
    try:
        for i in ids:
            conn.execute("UPDATE %s SET %s WHERE id=?" % (table, ",".join(sets)), args + [i])
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"ok": True, "updated": len(ids)}


def h_attendance_batch(data):
    """考勤批量操作：clear_rows（清空选中人员本月）、clear_cells（按日期格清除）、set_range（批量改状态/加班）。"""
    action = data.get("action")
    project_id = to_int(need(data, "project_id"), "项目ID")
    year = check_year(need(data, "year"))
    month = check_month(need(data, "month"))
    _, _, last = reports.month_range(year, month)
    check_exists("projects", project_id, "项目")
    wids = _batch_ids(data, "worker_ids")
    conn = db.get_conn()
    try:
        if action == "clear_rows":
            for wid in wids:
                conn.execute("DELETE FROM attendance WHERE project_id=? AND worker_id=? "
                             "AND work_date BETWEEN ? AND ?",
                             (project_id, wid, "%04d-%02d-01" % (year, month),
                              "%04d-%02d-%02d" % (year, month, last)))
            n = len(wids)
        elif action in ("clear_cells", "set_range"):
            days_list = data.get("days_list")
            if not isinstance(days_list, list):
                raise ApiError("请选择日期")
            ds = sorted({to_int(d, "日期") for d in days_list})
            if not ds or any(d < 1 or d > last for d in ds):
                raise ApiError("日期超出本月范围")
            dates = ["%04d-%02d-%02d" % (year, month, d) for d in ds]
            if action == "clear_cells":
                for wid in wids:
                    for date in dates:
                        conn.execute("DELETE FROM attendance WHERE project_id=? AND worker_id=? AND work_date=?",
                                     (project_id, wid, date))
                n = len(wids) * len(dates)
            else:
                days_raw = data.get("days")
                days = None if days_raw is None or days_raw == "" else to_float(days_raw, field="出勤天数", max_abs=1)
                if days is not None and days not in (0.0, 0.5, 1.0):
                    raise ApiError("出勤天数只能是 0、0.5 或 1")
                ot_raw = data.get("ot")
                ot = None if ot_raw is None or ot_raw == "" else to_float(ot_raw, field="加班小时", max_abs=24)
                if ot is not None and ot < 0:
                    raise ApiError("加班小时不能为负数")
                if days is None and ot is None:
                    raise ApiError("请选择要修改的出勤状态或加班小时")
                n = 0
                for wid in wids:
                    check_exists("workers", wid, "员工")
                    for date in dates:
                        old = conn.execute(
                            "SELECT days,ot_hours FROM attendance WHERE project_id=? AND worker_id=? AND work_date=?",
                            (project_id, wid, date)).fetchone()
                        nd = days if days is not None else (old["days"] if old else 0.0)
                        no = ot if ot is not None else (old["ot_hours"] if old else 0.0)
                        if nd == 0 and no == 0:
                            conn.execute("DELETE FROM attendance WHERE project_id=? AND worker_id=? AND work_date=?",
                                         (project_id, wid, date))
                        elif old:
                            conn.execute(
                                "UPDATE attendance SET days=?, ot_hours=? "
                                "WHERE project_id=? AND worker_id=? AND work_date=?",
                                (nd, no, project_id, wid, date))
                        else:
                            conn.execute(
                                "INSERT INTO attendance(project_id,worker_id,work_date,days,ot_hours) "
                                "VALUES(?,?,?,?,?)", (project_id, wid, date, nd, no))
                        n += 1
        else:
            raise ApiError("不支持的操作：" + str(action))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"ok": True, "count": n}


# ---- 按面积结算
def h_area_list(params):
    year = check_year(params.get("year", [this_year()])[0])
    month = params.get("month", [None])[0]
    project_id = params.get("project_id", [None])[0]
    worker_id = params.get("worker_id", [None])[0]
    d1, d2 = "%04d-01-01" % year, "%04d-12-31" % year
    if month:
        d1, d2, _ = reports.month_range(year, check_month(month))
    sql = ("SELECT s.id,s.project_id,s.worker_id,s.work_date,s.area,s.unit_price,s.amount,"
           "s.content,s.note,p.name AS project_name,p.code AS project_code,"
           "w.name AS worker_name,w.code AS worker_code "
           "FROM area_settlements s JOIN projects p ON p.id=s.project_id "
           "JOIN workers w ON w.id=s.worker_id WHERE s.work_date BETWEEN ? AND ?")
    args = [d1, d2]
    if project_id:
        sql += " AND s.project_id=?"; args.append(to_int(project_id, "项目ID"))
    if worker_id:
        sql += " AND s.worker_id=?"; args.append(to_int(worker_id, "员工ID"))
    sql += " ORDER BY s.work_date DESC, s.id DESC"
    rows = db.query(sql, args)
    return {"year": year, "rows": rows, "total": round(sum(r["amount"] for r in rows), 2),
            "area": round(sum(r["area"] for r in rows), 2), "count": len(rows)}


def h_area_save(data):
    rid = data.get("id")
    pid = to_int(need(data, "project_id"), "项目ID")
    wid = to_int(need(data, "worker_id"), "员工ID")
    date = check_date(need(data, "work_date"), "日期")
    area = to_float(need(data, "area"), field="面积", max_abs=1e7)
    price = to_float(need(data, "unit_price"), field="单价", max_abs=1e7)
    if area < 0 or price < 0:
        raise ApiError("面积和单价不能为负数")
    check_exists("projects", pid, "项目")
    check_exists("workers", wid, "员工")
    amount = round(area * price, 2)
    content = str(data.get("content") or "")[:200]
    note = str(data.get("note") or "")[:200]
    if rid:
        db.execute("UPDATE area_settlements SET project_id=?,worker_id=?,work_date=?,area=?,"
                   "unit_price=?,amount=?,content=?,note=? WHERE id=?",
                   (pid, wid, date, area, price, amount, content, note, to_int(rid, "记录ID")))
    else:
        rid = db.execute("INSERT INTO area_settlements"
                         "(project_id,worker_id,work_date,area,unit_price,amount,content,note) "
                         "VALUES(?,?,?,?,?,?,?,?)", (pid, wid, date, area, price, amount, content, note))
    return {"ok": True, "id": rid, "amount": amount}


def _area_delete_ids(ids):
    conn = db.get_conn()
    try:
        conn.executemany("DELETE FROM area_settlements WHERE id=?", [(i,) for i in ids])
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"ok": True, "deleted": len(ids)}


def h_area_batch_update(data):
    ids = _batch_ids(data)
    f = data.get("fields") or {}
    if not isinstance(f, dict):
        raise ApiError("修改内容格式不对")
    sets, args = [], []
    if "work_date" in f and f["work_date"] not in (None, ""):
        sets.append("work_date=?"); args.append(check_date(f["work_date"], "日期"))
    if "project_id" in f and f["project_id"] not in (None, ""):
        pid = to_int(f["project_id"], "项目ID"); check_exists("projects", pid, "项目")
        sets.append("project_id=?"); args.append(pid)
    if "worker_id" in f and f["worker_id"] not in (None, ""):
        wid = to_int(f["worker_id"], "员工ID"); check_exists("workers", wid, "员工")
        sets.append("worker_id=?"); args.append(wid)
    if "area" in f and f["area"] not in (None, ""):
        a = to_float(f["area"], field="面积", max_abs=1e7)
        if a < 0: raise ApiError("面积不能为负数")
        sets.append("area=?"); args.append(a)
    if "unit_price" in f and f["unit_price"] not in (None, ""):
        p = to_float(f["unit_price"], field="单价", max_abs=1e7)
        if p < 0: raise ApiError("单价不能为负数")
        sets.append("unit_price=?"); args.append(p)
    if "content" in f and f["content"] is not None:
        sets.append("content=?"); args.append(str(f["content"])[:200])
    if "note" in f and f["note"] is not None:
        sets.append("note=?"); args.append(str(f["note"])[:200])
    if not sets:
        raise ApiError("请至少填写一项要修改的内容")
    conn = db.get_conn()
    try:
        for i in ids:
            old = conn.execute("SELECT area,unit_price FROM area_settlements WHERE id=?", (i,)).fetchone()
            if not old:
                continue
            area = to_float(f["area"], field="面积", max_abs=1e7) if "area" in f and f["area"] not in (None, "") else old["area"]
            price = to_float(f["unit_price"], field="单价", max_abs=1e7) if "unit_price" in f and f["unit_price"] not in (None, "") else old["unit_price"]
            conn.execute("UPDATE area_settlements SET %s,amount=? WHERE id=?" % ",".join(sets),
                         args + [round(area * price, 2), i])
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"ok": True, "updated": len(ids)}


# ---- 模板与导入
TEMPLATE_NAMES = {
    "attendance": "考勤导入模板.xlsx",
    "attendance_wide": "考勤宽表模板.xlsx",
    "advances": "借支导入模板.xlsx",
    "expenses": "垫款导入模板.xlsx",
    "area": "面积结算导入模板.xlsx",
}


def h_template(kind):
    if kind not in TEMPLATE_NAMES:
        raise ApiError("模板类型不存在", 404)
    import tempfile
    path = os.path.join(tempfile.gettempdir(), "kq_tpl_%d_%s.xlsx" % (os.getpid(), kind))
    try:
        importer.write_template(kind, path)
        with open(path, "rb") as f:
            body = f.read()
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    fname = TEMPLATE_NAMES[kind]
    return body, fname


def h_import(kind, data):
    if kind not in TEMPLATE_NAMES:
        raise ApiError("模板类型不存在", 404)
    filename = os.path.basename(str(data.get("filename") or ""))
    raw_b64 = data.get("data") or ""
    if not isinstance(raw_b64, str) or len(raw_b64) > 8 * 1024 * 1024:
        raise ApiError("文件过大或格式不对（最大 5MB）")
    try:
        raw = base64.b64decode(raw_b64, validate=True)
    except Exception:
        raise ApiError("文件内容解码失败，请重新选择文件")
    if len(raw) > 5 * 1024 * 1024:
        raise ApiError("文件不能超过 5MB")
    clear = bool(data.get("clear"))
    try:
        if kind == "attendance":
            return importer.import_attendance(raw, filename, clear_month=clear,
                                              default_month=data.get("month") or None)
        if kind in ("advances", "expenses"):
            return importer.import_funds(raw, filename, kind, clear_month=clear)
        return importer.import_area(raw, filename, clear_year=clear,
                                    default_month=data.get("month") or None)
    except ApiError:
        raise
    except ValueError as e:
        raise ApiError(str(e))
    except Exception:
        traceback.print_exc()
        raise ApiError("导入失败，请检查文件格式与表头是否和模板一致")


# ---- 报表
def h_report_month(params):
    return reports.report_month(check_year(params.get("year", [this_year()])[0]),
                                check_month(params.get("month", [1])[0]))


def h_report_project(params):
    return reports.report_project(check_year(params.get("year", [this_year()])[0]),
                                  to_int(need_param(params, "project_id"), "项目ID"))


def h_report_person(params):
    r = reports.report_person(check_year(params.get("year", [this_year()])[0]),
                              to_int(need_param(params, "worker_id"), "员工ID"))
    if not r:
        raise ApiError("员工不存在", 404)
    return r


def h_report_cost(params):
    return reports.report_project_cost(check_year(params.get("year", [this_year()])[0]))


def h_report_payroll(params):
    return reports.report_annual_payroll(
        check_year(params.get("year", [this_year()])[0]),
        params.get("dept", [None])[0] or None,
        to_int(params["project_id"][0], "项目ID") if params.get("project_id", [None])[0] else None)


def h_report_monthly_payroll(params):
    return reports.report_monthly_payroll(
        check_year(params.get("year", [this_year()])[0]),
        check_month(params.get("month", [1])[0]),
        params.get("dept", [None])[0] or None,
        to_int(params["project_id"][0], "项目ID")
        if params.get("project_id", [None])[0] else None)


# ---- 备份（使用 SQLite 在线备份 API，确保 WAL 中的最新修改完整写入备份）
def _sqlite_backup(src_conn, dst_path):
    import sqlite3
    if hasattr(src_conn, "backup"):
        dst_conn = sqlite3.connect(dst_path)
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
        return
    # Python 3.6 没有 Connection.backup：先落盘 WAL，再整文件复制（单机单进程足够安全）
    src_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    src_conn.commit()
    shutil.copy2(db.DB_PATH, dst_path)


def _unique_backup_path(out_dir, prefix, stamp):
    """同一秒内多次备份/恢复时不覆盖已有文件。"""
    i = 0
    while True:
        path = os.path.join(out_dir, "%s%s%s.db" % (prefix, stamp, "" if i == 0 else "_%d" % i))
        if not os.path.exists(path):
            return path
        i += 1


def h_backup(params):
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    out_dir = os.path.join(db.DATA_DIR, "backup")
    os.makedirs(out_dir, exist_ok=True)
    dst = _unique_backup_path(out_dir, "kaoqing_", stamp)
    conn = db.get_conn()
    conn.commit()
    _sqlite_backup(conn, dst)
    return {"path": dst, "name": os.path.basename(dst)}


def h_backup_list(params):
    out_dir = os.path.join(db.DATA_DIR, "backup")
    if not os.path.isdir(out_dir):
        return {"rows": []}
    rows = []
    for f in sorted(os.listdir(out_dir), reverse=True):
        if f.endswith(".db"):
            p = os.path.join(out_dir, f)
            rows.append({"name": f, "size": os.path.getsize(p),
                         "kind": "auto" if f.startswith("before_restore_") else "manual",
                         "mtime": datetime.datetime.fromtimestamp(
                             os.path.getmtime(p)).strftime("%Y-%m-%d %H:%M:%S")})
    return {"rows": rows}


def h_backup_delete(data):
    name = os.path.basename(str(need(data, "name")))
    target = os.path.join(db.DATA_DIR, "backup", name)
    if not os.path.isfile(target):
        raise ApiError("备份文件不存在")
    os.remove(target)
    return {"ok": True}


def h_restore(data):
    name = os.path.basename(str(need(data, "name")))
    src = os.path.join(db.DATA_DIR, "backup", name)
    if not os.path.isfile(src):
        raise ApiError("备份文件不存在")
    # 先把当前库用在线备份另存一份，防止误恢复
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    out_dir = os.path.join(db.DATA_DIR, "backup")
    os.makedirs(out_dir, exist_ok=True)
    safe = _unique_backup_path(out_dir, "before_restore_", stamp)
    conn = db.get_conn()
    conn.commit()
    _sqlite_backup(conn, safe)
    # 必须先关闭所有线程的连接，否则 Windows 下其他线程持有旧文件/WAL 会导致覆盖失败或读到旧数据
    db.close_all()
    # 清理旧的 WAL/SHM 文件，避免恢复后读到旧日志
    for suf in ("-wal", "-shm"):
        p = db.DB_PATH + suf
        if os.path.exists(p):
            try:
                os.remove(p)
            except OSError:
                pass
    shutil.copy2(src, db.DB_PATH)
    db.init_db()
    return {"ok": True, "safety": os.path.basename(safe)}


# ------------------------------------------------------------------ 路由
ROUTES_GET = {
    "/api/meta": h_meta,
    "/api/overview": h_overview,
    "/api/conflicts": h_conflicts,
    "/api/attendance": h_attendance_get,
    "/api/worker_rates": h_worker_rates,
    "/api/advances": lambda p: _funds_list("advances", p),
    "/api/expenses": lambda p: _funds_list("expenses", p),
    "/api/report/month": h_report_month,
    "/api/report/project": h_report_project,
    "/api/report/person": h_report_person,
    "/api/report/cost": h_report_cost,
    "/api/report/payroll": h_report_payroll,
    "/api/report/monthly_payroll": h_report_monthly_payroll,
    "/api/backup/list": h_backup_list,
    "/api/area_settlements": h_area_list,
}

ROUTES_POST = {
    "/api/project/save": h_project_save,
    "/api/project/delete": h_project_delete,
    "/api/worker/save": h_worker_save,
    "/api/worker/delete": h_worker_delete,
    "/api/worker/batch_dept": h_worker_batch_dept,
    "/api/rate/delete": h_rate_delete,
    "/api/attendance/save": h_attendance_save,
    "/api/attendance/clear_row": h_attendance_clear_row,
    "/api/advances/save": lambda d: _funds_save("advances", d),
    "/api/advances/delete": lambda d: _funds_delete("advances", d),
    "/api/expenses/save": lambda d: _funds_save("expenses", d),
    "/api/expenses/delete": lambda d: _funds_delete("expenses", d),
    "/api/backup": lambda d: h_backup(d),
    "/api/backup/delete": h_backup_delete,
    "/api/restore": h_restore,
    "/api/attendance/batch": h_attendance_batch,
    "/api/advances/batch_delete": lambda d: _funds_batch_delete("advances", d),
    "/api/advances/batch_update": lambda d: _funds_batch_update("advances", d),
    "/api/expenses/batch_delete": lambda d: _funds_batch_delete("expenses", d),
    "/api/expenses/batch_update": lambda d: _funds_batch_update("expenses", d),
    "/api/area_settlements/save": h_area_save,
    "/api/area_settlements/delete": lambda d: _area_delete_ids(_batch_ids(d, "ids") if "ids" in d else [to_int(need(d, "id"), "记录ID")]),
    "/api/area_settlements/batch_delete": lambda d: _area_delete_ids(_batch_ids(d)),
    "/api/area_settlements/batch_update": h_area_batch_update,
    "/api/import/attendance": lambda d: h_import("attendance", d),
    "/api/import/advances": lambda d: h_import("advances", d),
    "/api/import/expenses": lambda d: h_import("expenses", d),
    "/api/import/area": lambda d: h_import("area", d),
}


class Handler(BaseHTTPRequestHandler):
    server_version = "KaoqingLocal/1.0"

    def log_message(self, fmt, *args):
        if os.environ.get("KAOQING_DEBUG"):
            BaseHTTPRequestHandler.log_message(self, fmt, *args)

    def finish(self):
        # 每个 HTTP 请求结束后释放本线程的 SQLite 连接，避免请求线程不断累积
        # 造成 "Too many open files"（nginx 502）。
        try:
            db.close_thread()
        finally:
            try:
                BaseHTTPRequestHandler.finish(self)
            except Exception:
                pass

    # ---- 可选访问口令（登录页 + Cookie 会话；启动时设置了 KAOQING_AUTH 才启用）
    def _cookie_sid(self):
        raw = self.headers.get("Cookie", "") or ""
        if not raw:
            return ""
        c = SimpleCookie()
        try:
            c.load(raw)
        except Exception:
            return ""
        m = c.get("kq_sid")
        return m.value if m else ""

    def _basic_ok(self):
        """兼容 curl -u 等命令行调用；不发送 WWW-Authenticate，因此浏览器不会弹系统口令框。"""
        hdr = self.headers.get("Authorization", "") or ""
        if hdr[:6].lower() != "basic ":
            return False
        try:
            raw = base64.b64decode(hdr[6:].strip()).decode("utf-8")
            user, sep, pwd = raw.partition(":")
            if not sep:
                return False
            exp_user, _, exp_pwd = AUTH_RAW.partition(":")
            return (hmac.compare_digest(user.encode("utf-8"), exp_user.encode("utf-8"))
                    and hmac.compare_digest(pwd.encode("utf-8"), exp_pwd.encode("utf-8")))
        except Exception:
            return False

    def _authed(self):
        if not AUTH_RAW:
            return True
        return _session_ok(self._cookie_sid()) or self._basic_ok()

    @staticmethod
    def _safe_next(v):
        v = (v or "").strip()
        if not v.startswith("/") or v.startswith("//") or "\\" in v or "\r" in v or "\n" in v:
            return "/"
        return v

    def _send_login(self, error="", nxt="/", user=""):
        err = ('<div class="err">%s</div>' % html_escape(error)) if error else ""
        html = (LOGIN_TEMPLATE
                .replace("{{NEXT}}", html_escape(nxt, quote=True))
                .replace("{{USER}}", html_escape(user, quote=True))
                .replace("{{ERROR}}", err))
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, loc, cookie=None, clear_cookie=False):
        self.send_response(302)
        self.send_header("Location", loc)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if clear_cookie:
            self.send_header("Set-Cookie", "kq_sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _handle_login(self):
        exp_user, _, exp_pwd = AUTH_RAW.partition(":")
        try:
            n = to_int(self.headers.get("Content-Length") or 0, "Content-Length")
        except ApiError:
            return self._send_json({"error": "请求数据格式错误"}, 400)
        if n < 0 or n > 10000:
            return self._send_json({"error": "请求数据过大"}, 400)
        raw = self.rfile.read(n) if n else b""
        ctype = (self.headers.get("Content-Type") or "").lower()
        is_json = "application/json" in ctype
        nxt = "/"
        if is_json:
            try:
                d = json.loads(raw.decode("utf-8") or "{}")
            except Exception:
                return self._send_json({"error": "请求数据格式错误"}, 400)
            if not isinstance(d, dict):
                return self._send_json({"error": "请求数据格式错误"}, 400)
            user = str(d.get("username") or "").strip()
            pwd = str(d.get("password") or "")
            nxt = self._safe_next(str(d.get("next") or "/"))
        else:
            q = parse_qs(raw.decode("utf-8", "replace"), keep_blank_values=True)
            user = ((q.get("username") or [""])[0]).strip()
            pwd = (q.get("password") or [""])[0]
            nxt = self._safe_next((q.get("next") or ["/"])[0])
        ok = (hmac.compare_digest(user.encode("utf-8"), exp_user.encode("utf-8"))
              and hmac.compare_digest(pwd.encode("utf-8"), exp_pwd.encode("utf-8")))
        if ok:
            tok = _new_session()
            cookie = "kq_sid=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax" % (tok, SESSION_TTL)
            if is_json:
                return self._send_json({"ok": True}, extra_headers=[("Set-Cookie", cookie)])
            return self._redirect(nxt, cookie=cookie)
        time.sleep(0.6)   # 减缓暴力猜测
        if is_json:
            return self._send_json({"error": "账号或密码不正确"}, 401)
        return self._send_login("账号或密码不正确，请重新输入", nxt, user)

    # ---- 输出
    def _send_json(self, obj, code=200, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False, default=str, allow_nan=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or []):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_download(self, body, filename):
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Disposition",
                         "attachment; filename=\"template.xlsx\"; filename*=UTF-8''%s" % quote(filename))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path):
        if not os.path.isfile(path):
            self._send_json({"error": "not found"}, 404)
            return
        with open(path, "rb") as f:
            body = f.read()
        ext = os.path.splitext(path)[1].lower()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    # ---- 分发
    def do_GET(self):
        u = urlparse(self.path)
        p = u.path
        if p == "/login":
            if AUTH_RAW and self._authed():
                return self._redirect("/")
            qs = parse_qs(u.query)
            return self._send_login("", self._safe_next((qs.get("next") or ["/"])[0]))
        if p == "/logout":
            _drop_session(self._cookie_sid())
            return self._redirect("/login", clear_cookie=True)
        if AUTH_RAW and not self._authed():
            if p.startswith("/api/"):
                return self._send_json({"error": "登录已过期，请刷新页面并重新登录"}, 401)
            if p in ("/", "", "/index.html"):
                return self._redirect("/login")
            return self._send_json({"error": "未登录"}, 401)
        if p == "/api/backup/download":
            qs = parse_qs(u.query)
            name = os.path.basename((qs.get("name") or [""])[0])
            target = os.path.join(db.DATA_DIR, "backup", name)
            if not name or not name.endswith(".db") or not os.path.isfile(target):
                return self._send_json({"error": "备份文件不存在"}, 404)
            with open(target, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if p.startswith("/api/template/"):
            try:
                body, fname = h_template(p[len("/api/template/"):])
                return self._send_download(body, fname)
            except ApiError as e:
                return self._send_json({"error": e.msg}, e.code)
        if p.startswith("/api/"):
            fn = ROUTES_GET.get(p)
            if not fn:
                return self._send_json({"error": "接口不存在：%s" % p}, 404)
            try:
                return self._send_json(fn(parse_qs(u.query)))
            except ApiError as e:
                return self._send_json({"error": e.msg}, e.code)
            except Exception:
                traceback.print_exc()
                return self._send_json({"error": "服务器内部错误，详见控制台"}, 500)
        if p == "/" or p == "":
            p = "/index.html"
        rel = os.path.normpath(p.lstrip("/"))
        if rel.startswith(".."):
            return self._send_json({"error": "forbidden"}, 403)
        self._send_file(os.path.join(STATIC_DIR, rel))

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/login":
            return self._handle_login()
        if u.path == "/logout":
            _drop_session(self._cookie_sid())
            return self._redirect("/login", clear_cookie=True)
        if AUTH_RAW and not self._authed():
            return self._send_json({"error": "登录已过期，请刷新页面并重新登录"}, 401)
        fn = ROUTES_POST.get(u.path)
        if not fn:
            return self._send_json({"error": "接口不存在：%s" % u.path}, 404)
        try:
            n = to_int(self.headers.get("Content-Length") or 0, "Content-Length")
            if n < 0:
                raise ApiError("Content-Length 不能为负数")
            raw = self.rfile.read(n) if n else b"{}"
            data = json.loads(raw.decode("utf-8") or "{}",
                              parse_constant=_reject_json_constant)
            return self._send_json(fn(data))
        except ApiError as e:
            return self._send_json({"error": e.msg}, e.code)
        except json.JSONDecodeError:
            return self._send_json({"error": "请求数据格式错误"}, 400)
        except Exception:
            traceback.print_exc()
            return self._send_json({"error": "服务器内部错误，详见控制台"}, 500)


def serve(port=None, open_browser=True, host=None):
    db.init_db()
    port = port or int(os.environ.get("KAOQING_PORT", "8765"))
    # 默认只监听本机（本地使用）；放到服务器上由 nginx 转发时用 KAOQING_HOST=127.0.0.1
    host = host or os.environ.get("KAOQING_HOST", "127.0.0.1")
    for attempt in range(20):
        try:
            httpd = ThreadingHTTPServer((host, port), Handler)
            break
        except OSError:
            port += 1
    else:
        raise SystemExit("找不到可用端口")
    url = "http://127.0.0.1:%d/" % port
    print("=" * 56)
    print("  工地考勤 · 借支 · 工资管理系统  已启动")
    print("  打开浏览器访问： %s" % url)
    print("  数据文件： %s" % db.DB_PATH)
    print("  关闭本窗口即退出程序")
    print("=" * 56)
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")
    finally:
        httpd.server_close()
