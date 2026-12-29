# -*- coding: utf-8 -*-
"""业务计算层：单价解析、查重、五张报表的汇总口径。

口径（与客户现有表格保持一致，并在界面上写明）
----------------------------------------------
1. 出勤：一天最多记 1 天（√=1，半=0.5，×=0）。
   同一人同一天在多个项目都记了考勤 → 个人口径封顶 1 天，
   项目口径按各项目原始记录占比分摊，保证「项目成本合计 = 个人应发合计」。
2. 加班：同一人同一天合计封顶 8 小时，超出部分预警并截断。
3. 单价：按考勤当天的生效单价计算（rates 表按 eff_from 分段），
   所以年中调价、年中才补录单价都不会算错。
4. 应发 = 出勤天数 × 日单价 + 加班小时 × 小时单价
   实发 = 应发 + 垫款 − 借支
"""

import calendar
import datetime

from . import db

MAX_DAY = 1.0
MAX_OT = 8.0


def money(x):
    return round((x or 0) + 0.0, 2)


def code_sort_key(code):
    s = str(code or "").strip()
    if s.isdigit():
        return (0, int(s), s)
    return (1, 0, s)


# ---------------------------------------------------------------- 单价
def load_rates(year=None):
    """返回 {worker_id: [(eff_from, day_rate, hour_rate), ...]}（按日期升序）。

    不按年份过滤：单价常在年底才补录，若补录时生效日填成今天（晚于考勤年份），
    仍需让 rate_on 取到最早一条单价，避免历史考勤被算成 0 元、误报「缺单价」。
    """
    rows = db.query(
        "SELECT worker_id, eff_from, day_rate, hour_rate FROM rates "
        "ORDER BY worker_id, eff_from, id"
    )
    out = {}
    for r in rows:
        out.setdefault(r["worker_id"], []).append(
            (r["eff_from"], r["day_rate"], r["hour_rate"])
        )
    return out


def rate_on(rate_list, date_str):
    """取某天生效的单价；该天之前没有记录则取最早一条（避免漏录导致算成 0）。"""
    if not rate_list:
        return (0.0, 0.0)
    cur = rate_list[0]
    for item in rate_list:
        if item[0] <= date_str:
            cur = item
        else:
            break
    return (cur[1], cur[2])


# ---------------------------------------------------------------- 考勤读取
def month_range(year, month):
    last = calendar.monthrange(year, month)[1]
    return ("%04d-%02d-01" % (year, month), "%04d-%02d-%02d" % (year, month, last), last)


def get_attendance(year, month=None, project_id=None):
    """读取考勤明细（原始记录，未做封顶）。"""
    if month:
        d1, d2, _ = month_range(year, month)
    else:
        d1, d2 = ("%04d-01-01" % year, "%04d-12-31" % year)
    sql = (
        "SELECT a.id, a.project_id, a.worker_id, a.work_date, a.days, a.ot_hours, a.note,"
        "       p.name AS project_name, p.code AS project_code,"
        "       w.name AS worker_name, w.code AS worker_code "
        "FROM attendance a "
        "JOIN projects p ON p.id=a.project_id "
        "JOIN workers  w ON w.id=a.worker_id "
        "WHERE a.work_date BETWEEN ? AND ?"
    )
    params = [d1, d2]
    if project_id:
        sql += " AND a.project_id=?"
        params.append(project_id)
    sql += " ORDER BY a.work_date, a.project_id, a.worker_id"
    return db.query(sql, params)


def get_area_settlements(year, month=None, project_id=None):
    """读取按面积结算明细（原始记录，金额 = 面积 × 单价）。"""
    if month:
        d1, d2, _ = month_range(year, month)
    else:
        d1, d2 = ("%04d-01-01" % year, "%04d-12-31" % year)
    sql = (
        "SELECT s.id, s.project_id, s.worker_id, s.work_date, s.area, s.unit_price, "
        "       s.amount, s.content, s.note, p.name AS project_name, p.code AS project_code,"
        "       w.name AS worker_name, w.code AS worker_code "
        "FROM area_settlements s "
        "JOIN projects p ON p.id=s.project_id "
        "JOIN workers  w ON w.id=s.worker_id "
        "WHERE s.work_date BETWEEN ? AND ?"
    )
    params = [d1, d2]
    if project_id:
        sql += " AND s.project_id=?"
        params.append(project_id)
    sql += " ORDER BY s.work_date, s.project_id, s.worker_id, s.id"
    return db.query(sql, params)


# ---------------------------------------------------------------- 查重
def check_conflicts(year, month=None):
    """返回冲突列表：同一人同一天跨项目重复 / 加班超 8 小时 / 单价缺失。"""
    rows = get_attendance(year, month)
    by_key = {}
    for r in rows:
        by_key.setdefault((r["worker_id"], r["work_date"]), []).append(r)

    dup, ot_over = [], []
    for (wid, d), items in by_key.items():
        total_days = sum(i["days"] for i in items)
        total_ot = sum(i["ot_hours"] for i in items)
        if len(items) > 1 and total_days > MAX_DAY:
            dup.append({
                "worker_id": wid,
                "worker_name": items[0]["worker_name"],
                "worker_code": items[0]["worker_code"],
                "date": d,
                "total_days": money(total_days),
                "projects": [
                    {"project_id": i["project_id"], "project_name": i["project_name"],
                     "project_code": i["project_code"], "days": i["days"],
                     "ot_hours": i["ot_hours"]}
                    for i in items
                ],
            })
        if total_ot > MAX_OT:
            ot_over.append({
                "worker_id": wid,
                "worker_name": items[0]["worker_name"],
                "worker_code": items[0]["worker_code"],
                "date": d,
                "total_ot": money(total_ot),
                "projects": [
                    {"project_id": i["project_id"], "project_name": i["project_name"],
                     "project_code": i["project_code"], "days": i["days"],
                     "ot_hours": i["ot_hours"]}
                    for i in items
                ],
            })

    rates = load_rates(year)
    missing = []
    seen = set()
    for r in rows:
        wid = r["worker_id"]
        if wid in seen:
            continue
        seen.add(wid)
        if wid not in rates:
            missing.append({"worker_id": wid, "worker_name": r["worker_name"],
                            "worker_code": r["worker_code"]})

    dup.sort(key=lambda x: (x["date"], x["worker_name"]))
    ot_over.sort(key=lambda x: (x["date"], x["worker_name"]))
    return {"duplicate_days": dup, "overtime_over": ot_over, "missing_rate": missing}


# ---------------------------------------------------------------- 核心汇总
def build_year(year):
    """一次性算好全年所有口径，供五张报表共用。

    返回 dict：
      records   —— 逐条考勤（已含封顶后的个人/项目分摊与金额）
      person_day  —— {(worker_id, date): {...}} 个人日汇总（已封顶）
      month_person —— {(worker_id, month): {...}}
      month_project —— {(project_id, month): {...}}
      project_worker —— {(project_id, worker_id): {...}}
    """
    rows = get_attendance(year)
    area_rows = get_area_settlements(year)
    rates = load_rates(year)

    grouped = {}
    for r in rows:
        grouped.setdefault((r["worker_id"], r["work_date"]), []).append(r)

    records = []
    person_day = {}

    for (wid, d), items in grouped.items():
        raw_days = sum(i["days"] for i in items)
        raw_ot = sum(i["ot_hours"] for i in items)
        eff_days = min(raw_days, MAX_DAY)
        eff_ot = min(raw_ot, MAX_OT)
        day_rate, hour_rate = rate_on(rates.get(wid), d)

        day_warn = raw_days > MAX_DAY
        ot_warn = raw_ot > MAX_OT

        # 项目分摊：按原始占比把封顶后的量分给各项目
        for i in items:
            share_d = (i["days"] / raw_days * eff_days) if raw_days > 0 else 0.0
            share_o = (i["ot_hours"] / raw_ot * eff_ot) if raw_ot > 0 else 0.0
            cost = share_d * day_rate + share_o * hour_rate
            records.append({
                "project_id": i["project_id"],
                "project_name": i["project_name"],
                "project_code": i["project_code"],
                "worker_id": wid,
                "worker_name": i["worker_name"],
                "worker_code": i["worker_code"],
                "date": d,
                "month": int(d[5:7]),
                "raw_days": i["days"],
                "raw_ot": i["ot_hours"],
                "days": share_d,
                "ot_hours": share_o,
                "day_rate": day_rate,
                "hour_rate": hour_rate,
                # 注意：这里不四舍五入，汇总时再取整，避免分摊产生分级误差
                "cost": cost,
                "kind": "att",
                "area": 0.0, "area_amount": 0.0, "unit_price": 0.0,
                "day_warn": day_warn,
                "ot_warn": ot_warn,
                "note": i["note"],
            })

        person_day[(wid, d)] = {
            "worker_id": wid,
            "worker_name": items[0]["worker_name"],
            "worker_code": items[0]["worker_code"],
            "date": d,
            "month": int(d[5:7]),
            "raw_days": raw_days,
            "raw_ot": raw_ot,
            "days": eff_days,
            "ot_hours": eff_ot,
            "day_rate": day_rate,
            "hour_rate": hour_rate,
            "day_wage": eff_days * day_rate,
            "ot_wage": eff_ot * hour_rate,
            "cost": eff_days * day_rate + eff_ot * hour_rate,
            "day_warn": day_warn,
            "ot_warn": ot_warn,
            "projects": [i["project_name"] for i in items],
        }

    month_person, month_project, project_worker = {}, {}, {}
    for pd in person_day.values():
        k = (pd["worker_id"], pd["month"])
        m = month_person.setdefault(k, {
            "worker_id": pd["worker_id"], "worker_name": pd["worker_name"],
            "worker_code": pd["worker_code"], "month": pd["month"],
            "days": 0.0, "ot_hours": 0.0, "day_wage": 0.0, "ot_wage": 0.0,
            "cost": 0.0, "area": 0.0, "area_amount": 0.0, "payable": 0.0,
            "warn": False,
        })
        m["days"] += pd["days"]
        m["ot_hours"] += pd["ot_hours"]
        m["day_wage"] += pd["day_wage"]
        m["ot_wage"] += pd["ot_wage"]
        m["cost"] += pd["cost"]
        m["warn"] = m["warn"] or pd["day_warn"] or pd["ot_warn"]

    for r in records:
        k = (r["project_id"], r["month"])
        m = month_project.setdefault(k, {
            "project_id": r["project_id"], "project_name": r["project_name"],
            "project_code": r["project_code"], "month": r["month"],
            "days": 0.0, "ot_hours": 0.0, "cost": 0.0,
            "area": 0.0, "area_amount": 0.0,
        })
        m["days"] += r["days"]
        m["ot_hours"] += r["ot_hours"]
        m["cost"] += r["cost"]
        m["area"] += r["area"]
        m["area_amount"] += r["area_amount"]

        k2 = (r["project_id"], r["worker_id"])
        m2 = project_worker.setdefault(k2, {
            "project_id": r["project_id"], "project_name": r["project_name"],
            "project_code": r["project_code"],
            "worker_id": r["worker_id"], "worker_name": r["worker_name"],
            "worker_code": r["worker_code"],
            "days": 0.0, "ot_hours": 0.0, "cost": 0.0,
            "area": 0.0, "area_amount": 0.0,
            "by_month": {i: {"days": 0.0, "ot_hours": 0.0,
                             "area": 0.0, "area_amount": 0.0} for i in range(1, 13)},
        })
        m2["days"] += r["days"]
        m2["ot_hours"] += r["ot_hours"]
        m2["cost"] += r["cost"]
        m2["area"] += r["area"]
        m2["area_amount"] += r["area_amount"]
        bm = m2["by_month"][r["month"]]
        bm["days"] += r["days"]
        bm["ot_hours"] += r["ot_hours"]
        bm["area"] += r["area"]
        bm["area_amount"] += r["area_amount"]

    # 按面积结算并入应发、项目成本与各月汇总（不占用出勤天数/加班小时）
    for a in area_rows:
        mth = int(a["work_date"][5:7])
        amt = money(a["amount"])
        ar = money(a["area"])
        records.append({
            "project_id": a["project_id"], "project_name": a["project_name"],
            "project_code": a["project_code"],
            "worker_id": a["worker_id"], "worker_name": a["worker_name"],
            "worker_code": a["worker_code"],
            "date": a["work_date"], "month": mth,
            "raw_days": 0.0, "raw_ot": 0.0, "days": 0.0, "ot_hours": 0.0,
            "day_rate": 0.0, "hour_rate": 0.0,
            "cost": amt, "kind": "area",
            "area": ar, "area_amount": amt, "unit_price": a["unit_price"],
            "day_warn": False, "ot_warn": False, "content": a["content"], "note": a["note"],
        })
        k = (a["worker_id"], mth)
        m = month_person.setdefault(k, {
            "worker_id": a["worker_id"], "worker_name": a["worker_name"],
            "worker_code": a["worker_code"], "month": mth,
            "days": 0.0, "ot_hours": 0.0, "day_wage": 0.0, "ot_wage": 0.0,
            "cost": 0.0, "area": 0.0, "area_amount": 0.0, "payable": 0.0,
            "warn": False,
        })
        m["area"] += ar
        m["area_amount"] += amt

        k1 = (a["project_id"], mth)
        mp = month_project.setdefault(k1, {
            "project_id": a["project_id"], "project_name": a["project_name"],
            "project_code": a["project_code"], "month": mth,
            "days": 0.0, "ot_hours": 0.0, "cost": 0.0,
            "area": 0.0, "area_amount": 0.0,
        })
        mp["area"] += ar
        mp["area_amount"] += amt

        k2 = (a["project_id"], a["worker_id"])
        m2 = project_worker.setdefault(k2, {
            "project_id": a["project_id"], "project_name": a["project_name"],
            "project_code": a["project_code"],
            "worker_id": a["worker_id"], "worker_name": a["worker_name"],
            "worker_code": a["worker_code"],
            "days": 0.0, "ot_hours": 0.0, "cost": 0.0,
            "area": 0.0, "area_amount": 0.0,
            "by_month": {i: {"days": 0.0, "ot_hours": 0.0,
                             "area": 0.0, "area_amount": 0.0} for i in range(1, 13)},
        })
        m2["area"] += ar
        m2["area_amount"] += amt
        bm = m2["by_month"][mth]
        bm["area"] += ar
        bm["area_amount"] += amt

    for m in month_person.values():
        m["days"], m["ot_hours"] = money(m["days"]), money(m["ot_hours"])
        m["day_wage"], m["ot_wage"], m["cost"] = (
            money(m["day_wage"]), money(m["ot_wage"]), money(m["cost"]))
        m["area"], m["area_amount"] = money(m["area"]), money(m["area_amount"])
        m["payable"] = money(m["cost"] + m["area_amount"])
    for m in month_project.values():
        m["days"], m["ot_hours"], m["cost"] = (
            money(m["days"]), money(m["ot_hours"]), money(m["cost"]))
        m["area"], m["area_amount"] = money(m["area"]), money(m["area_amount"])
    for m in project_worker.values():
        m["days"], m["ot_hours"], m["cost"] = (
            money(m["days"]), money(m["ot_hours"]), money(m["cost"]))
        m["area"], m["area_amount"] = money(m["area"]), money(m["area_amount"])
        for bm in m["by_month"].values():
            bm["days"], bm["ot_hours"] = money(bm["days"]), money(bm["ot_hours"])
            bm["area"], bm["area_amount"] = money(bm["area"]), money(bm["area_amount"])

    return {
        "records": records,
        "person_day": person_day,
        "month_person": month_person,
        "month_project": month_project,
        "project_worker": project_worker,
        "rates": rates,
        "area_rows": area_rows,
    }


# ---------------------------------------------------------------- 借支 / 垫款
def funds_year(year, table):
    assert table in ("advances", "expenses")
    return db.query(
        "SELECT f.id, f.worker_id, f.pay_date, f.amount, f.method, f.handler, f.note,"
        "       w.name AS worker_name, w.code AS worker_code "
        "FROM %s f JOIN workers w ON w.id=f.worker_id "
        "WHERE f.pay_date BETWEEN ? AND ? ORDER BY f.pay_date, f.id" % table,
        ("%04d-01-01" % year, "%04d-12-31" % year),
    )


def funds_by_worker(year):
    adv = funds_year(year, "advances")
    exp = funds_year(year, "expenses")
    out = {}
    for r in adv:
        out.setdefault(r["worker_id"], {"advance": 0.0, "expense": 0.0,
                                        "advance_items": [], "expense_items": []})
        out[r["worker_id"]]["advance"] += r["amount"]
        out[r["worker_id"]]["advance_items"].append(r)
    for r in exp:
        out.setdefault(r["worker_id"], {"advance": 0.0, "expense": 0.0,
                                        "advance_items": [], "expense_items": []})
        out[r["worker_id"]]["expense"] += r["amount"]
        out[r["worker_id"]]["expense_items"].append(r)
    for v in out.values():
        v["advance"] = money(v["advance"])
        v["expense"] = money(v["expense"])
    return out


# ---------------------------------------------------------------- 报表 1：月度出勤
def report_month(year, month):
    """按月统计每个劳务人员的出勤情况（个人口径，跨项目已合并封顶）。"""
    agg = build_year(year)
    _, _, last = month_range(year, month)
    workers = db.query(
        "SELECT id, code, name, job, dept FROM workers WHERE active=1 ORDER BY code"
    )

    grid = {}
    for (wid, d), pd in agg["person_day"].items():
        if pd["month"] != month:
            continue
        day = int(d[8:10])
        grid.setdefault(wid, {})[day] = {
            "days": pd["days"], "raw_days": pd["raw_days"],
            "ot": pd["ot_hours"], "raw_ot": pd["raw_ot"],
            "warn": pd["day_warn"] or pd["ot_warn"],
            "projects": pd["projects"], "rate": pd["day_rate"],
        }

    rows = []
    for w in workers:
        cells = grid.get(w["id"])
        if not cells:
            continue
        mp = agg["month_person"].get((w["id"], month), {})
        rows.append({
            "worker_id": w["id"], "worker_code": w["code"], "worker_name": w["name"],
            "job": w["job"], "dept": w["dept"],
            "cells": cells,
            "days": money(mp.get("days", 0)),
            "ot_hours": money(mp.get("ot_hours", 0)),
            "cost": money(mp.get("cost", 0)),
            "warn": bool(mp.get("warn")),
        })
    rows.sort(key=lambda r: (code_sort_key(r["worker_code"]), r["worker_name"]))
    return {"year": year, "month": month, "days_in_month": last, "rows": rows}


# ---------------------------------------------------------------- 报表 2：项目年度出勤
def report_project(year, project_id):
    """某个项目全年出勤明细：每个劳务人员 1-12 月的工数与加班。"""
    agg = build_year(year)
    rows = []
    for (pid, wid), v in agg["project_worker"].items():
        if pid != project_id:
            continue
        rows.append({
            "worker_id": wid, "worker_code": v["worker_code"],
            "worker_name": v["worker_name"],
            "days": v["days"], "ot_hours": v["ot_hours"], "cost": v["cost"],
            "area": v["area"], "area_amount": v["area_amount"],
            "payable": money(v["cost"] + v["area_amount"]),
            "by_month": v["by_month"],
        })
    rows.sort(key=lambda r: -r["days"])
    proj = db.query_one("SELECT * FROM projects WHERE id=?", (project_id,))

    # 合计与月度分布都从原始记录累加后统一取整，避免分级误差
    t_days = t_ot = t_cost = t_area = 0.0
    by_month = {m: {"days": 0.0, "ot_hours": 0.0, "cost": 0.0,
                    "area": 0.0, "area_amount": 0.0} for m in range(1, 13)}
    for r in agg["records"]:
        if r["project_id"] != project_id:
            continue
        t_days += r["days"]
        t_ot += r["ot_hours"]
        t_cost += r["cost"]
        t_area += r["area"]
        by_month[r["month"]]["days"] += r["days"]
        by_month[r["month"]]["ot_hours"] += r["ot_hours"]
        by_month[r["month"]]["cost"] += r["cost"]
        by_month[r["month"]]["area"] += r["area"]
        by_month[r["month"]]["area_amount"] += r["area_amount"]
    for v in by_month.values():
        v["days"], v["ot_hours"], v["cost"] = (
            money(v["days"]), money(v["ot_hours"]), money(v["cost"]))
        v["area"], v["area_amount"] = money(v["area"]), money(v["area_amount"])
    total = {"days": money(t_days), "ot_hours": money(t_ot), "cost": money(t_cost),
             "area": money(t_area), "area_amount": money(sum(
                 v["area_amount"] for v in by_month.values())),
             "people": len(rows)}
    return {"year": year, "project": proj, "rows": rows,
            "total": total, "by_month": by_month}


# ---------------------------------------------------------------- 报表 3：个人出勤与工资
def report_person(year, worker_id):
    """某个劳务人员全年的出勤、加班、应发、借支、垫款、实发，以及借支垫款明细。"""
    agg = build_year(year)
    w = db.query_one("SELECT * FROM workers WHERE id=?", (worker_id,))
    if not w:
        return None
    funds = funds_by_worker(year).get(worker_id, {
        "advance": 0.0, "expense": 0.0, "advance_items": [], "expense_items": []})

    months = []
    tot_days = tot_ot = tot_cost = tot_area = 0.0
    for m in range(1, 13):
        mp = agg["month_person"].get((worker_id, m))
        if mp:
            months.append({"month": m, "days": money(mp["days"]),
                           "ot_hours": money(mp["ot_hours"]),
                           "cost": money(mp["cost"]),
                           "area": money(mp["area"]),
                           "area_amount": money(mp["area_amount"]),
                           "payable": money(mp["payable"]),
                           "warn": bool(mp["warn"])})
            tot_days += mp["days"]
            tot_ot += mp["ot_hours"]
            tot_cost += mp["cost"]
            tot_area += mp["area_amount"]
        else:
            months.append({"month": m, "days": 0.0, "ot_hours": 0.0,
                           "cost": 0.0, "area": 0.0, "area_amount": 0.0,
                           "payable": 0.0, "warn": False})

    # 该员工参与的项目
    projs = {}
    for r in agg["records"]:
        if r["worker_id"] != worker_id:
            continue
        p = projs.setdefault(r["project_id"], {
            "project_id": r["project_id"], "project_name": r["project_name"],
            "project_code": r["project_code"], "days": 0.0, "ot_hours": 0.0,
            "cost": 0.0, "area": 0.0, "area_amount": 0.0})
        p["days"] += r["days"]
        p["ot_hours"] += r["ot_hours"]
        p["cost"] += r["cost"]
        p["area"] += r["area"]
        p["area_amount"] += r["area_amount"]
    proj_list = sorted(projs.values(), key=lambda x: -x["cost"])
    for p in proj_list:
        p["days"], p["ot_hours"], p["cost"] = (
            money(p["days"]), money(p["ot_hours"]), money(p["cost"]))
        p["area"], p["area_amount"] = money(p["area"]), money(p["area_amount"])

    area_rows = [a for a in agg["area_rows"] if a["worker_id"] == worker_id]

    # 日明细（用于工人核对）
    day_rows = []
    for (wid, d), pd in agg["person_day"].items():
        if wid != worker_id:
            continue
        day_rows.append({
            "date": d, "days": money(pd["days"]), "raw_days": money(pd["raw_days"]),
            "ot_hours": money(pd["ot_hours"]), "raw_ot": money(pd["raw_ot"]),
            "day_rate": pd["day_rate"], "hour_rate": pd["hour_rate"],
            "cost": money(pd["cost"]), "projects": pd["projects"],
            "warn": pd["day_warn"] or pd["ot_warn"],
        })
    day_rows.sort(key=lambda x: x["date"])

    payable = money(tot_cost + tot_area)
    actual = money(payable + funds["expense"] - funds["advance"])
    return {
        "year": year, "worker": w, "months": months,
        "total_days": money(tot_days), "total_ot": money(tot_ot),
        "day_wage": money(tot_cost),
        "area": money(sum(a["area"] for a in area_rows)),
        "area_amount": money(tot_area),
        "payable": payable,
        "advance": funds["advance"], "expense": funds["expense"],
        "actual": actual,
        "advance_items": funds["advance_items"],
        "expense_items": funds["expense_items"],
        "projects": proj_list, "days_detail": day_rows,
        "area_rows": area_rows,
    }


# ---------------------------------------------------------------- 报表 4：项目劳务成本
def report_project_cost(year):
    """所有项目的年度劳务成本汇总（给工程部经理看的大表）。"""
    agg = build_year(year)
    projs = db.query("SELECT * FROM projects ORDER BY code")

    # 直接从原始记录累加，最后统一取整，避免逐行取整累积出分级误差
    acc = {}
    for r in agg["records"]:
        a = acc.setdefault(r["project_id"], {
            "days": 0.0, "ot": 0.0, "cost": 0.0, "area": 0.0,
            "area_amount": 0.0, "people": set(),
            "by_month": {m: {"days": 0.0, "cost": 0.0} for m in range(1, 13)}})
        a["days"] += r["days"]
        a["ot"] += r["ot_hours"]
        a["cost"] += r["cost"]
        a["area"] += r["area"]
        a["area_amount"] += r["area_amount"]
        a["people"].add(r["worker_id"])
        a["by_month"][r["month"]]["days"] += r["days"]
        a["by_month"][r["month"]]["cost"] += r["cost"]

    out = []
    for p in projs:
        a = acc.get(p["id"])
        if not a:
            continue
        by_month = {m: {"days": money(v["days"]), "cost": money(v["cost"])}
                    for m, v in a["by_month"].items()}
        out.append({
            "project_id": p["id"], "project_code": p["code"],
            "project_name": p["name"], "people": len(a["people"]),
            "days": money(a["days"]), "ot_hours": money(a["ot"]),
            "area": money(a["area"]), "area_amount": money(a["area_amount"]),
            "cost": money(a["cost"]), "by_month": by_month,
        })
    out.sort(key=lambda r: -r["cost"])
    total = {
        "days": money(sum(a["days"] for a in acc.values())),
        "ot_hours": money(sum(a["ot"] for a in acc.values())),
        "area": money(sum(a["area"] for a in acc.values())),
        "area_amount": money(sum(a["area_amount"] for a in acc.values())),
        "cost": money(sum(a["cost"] for a in acc.values())),
        "people": len({w for a in acc.values() for w in a["people"]}),
        "projects": len(out),
    }
    return {"year": year, "rows": out, "total": total}


# ---------------------------------------------------------------- 报表 5：年度应发工资
def report_annual_payroll(year, dept=None, project_id=None):
    """年度应发个人劳务工资表（项目经理 / 包工头结算用，可按项目部或项目筛选）。"""
    agg = build_year(year)
    funds = funds_by_worker(year)
    workers = db.query("SELECT * FROM workers ORDER BY code")

    allowed = None
    if project_id:
        allowed = {wid for (pid, wid) in agg["project_worker"].keys() if pid == project_id}

    rows = []
    for w in workers:
        if dept == "__none__":
            if (w["dept"] or "").strip():
                continue
        elif dept and (w["dept"] or "") != dept:
            continue
        if allowed is not None and w["id"] not in allowed:
            continue
        days = ot = day_wage = ot_wage = cost = area = area_amount = 0.0
        rate_set = set()
        for m in range(1, 13):
            mp = agg["month_person"].get((w["id"], m))
            if mp:
                days += mp["days"]
                ot += mp["ot_hours"]
                day_wage += mp["day_wage"]
                ot_wage += mp["ot_wage"]
                cost += mp["cost"]
                area += mp["area"]
                area_amount += mp["area_amount"]
        for (wid2, _), pd in agg["person_day"].items():
            if wid2 == w["id"]:
                rate_set.add((pd["day_rate"], pd["hour_rate"]))
        f = funds.get(w["id"], {"advance": 0.0, "expense": 0.0})
        if days == 0 and ot == 0 and area_amount == 0 and f["advance"] == 0 and f["expense"] == 0:
            continue
        rate_list = agg["rates"].get(w["id"])
        day_rate, hour_rate = rate_on(rate_list, "%04d-12-31" % year)
        payable = money(cost + area_amount)
        actual = money(payable + f["expense"] - f["advance"])
        rows.append({
            "worker_id": w["id"], "worker_code": w["code"], "worker_name": w["name"],
            "job": w["job"], "dept": w["dept"], "phone": w["phone"],
            "idcard": w["idcard"], "bank_no": w["bank_no"], "bank_name": w["bank_name"],
            "day_rate": day_rate, "hour_rate": hour_rate,
            "rate_changed": len(rate_set) > 1,
            "days": money(days), "ot_hours": money(ot),
            "day_wage": money(day_wage),
            "ot_wage": money(ot_wage),
            "area": money(area), "area_amount": money(area_amount),
            "payable": payable,
            "advance": f["advance"], "expense": f["expense"],
            "actual": actual,
            "note": w["note"],
        })
    rows.sort(key=lambda r: (r["dept"] or "\uffff", code_sort_key(r["worker_code"]), r["worker_name"]))
    total = {
        "people": len(rows),
        "days": money(sum(r["days"] for r in rows)),
        "ot_hours": money(sum(r["ot_hours"] for r in rows)),
        "area": money(sum(r["area"] for r in rows)),
        "area_amount": money(sum(r["area_amount"] for r in rows)),
        "payable": money(sum(r["payable"] for r in rows)),
        "advance": money(sum(r["advance"] for r in rows)),
        "expense": money(sum(r["expense"] for r in rows)),
        "actual": money(sum(r["actual"] for r in rows)),
    }
    return {"year": year, "rows": rows, "total": total}


# ---------------------------------------------------------------- 报表 6：月度应发工资（每月单独结清）
def report_monthly_payroll(year, month, dept=None, project_id=None):
    """月度工资发放表（每月单独结清，发当月工资时用）：

    当月实发 = 当月应发 + 当月垫款 − 当月借支
    当月应发 = 当月出勤 × 当天生效日单价 + 当月加班 × 当天生效小时单价
    借支 / 垫款按发生日期（pay_date）归入当月，不跨月累计；
    同一天跨项目重复仍按个人封顶（1 天 / 8 小时），与年度工资表口径一致。
    """
    agg = build_year(year)
    day1, day2, last = month_range(year, month)

    def month_funds(table):
        rows = db.query(
            "SELECT f.id, f.worker_id, f.pay_date, f.amount, f.method, f.handler, f.note "
            "FROM %s f WHERE f.pay_date BETWEEN ? AND ? ORDER BY f.pay_date, f.id" % table,
            (day1, day2))
        out = {}
        for r in rows:
            out.setdefault(r["worker_id"], []).append(r)
        return out

    adv_map = month_funds("advances")
    exp_map = month_funds("expenses")

    allowed = None
    if project_id:
        allowed = {r["worker_id"] for r in agg["records"]
                   if r["project_id"] == project_id and r["month"] == month}

    area_map = {}
    for a in agg["area_rows"]:
        if int(a["work_date"][5:7]) == month:
            area_map.setdefault(a["worker_id"], []).append(a)

    # 当月每人实际用到的单价（判断是否月中调价 / 展示哪个单价）
    rates_used = {}
    for (wid, d), pd in agg["person_day"].items():
        if pd["month"] == month:
            rates_used.setdefault(wid, set()).add((pd["day_rate"], pd["hour_rate"]))

    def item_dict(x):
        return {"pay_date": x["pay_date"], "amount": x["amount"], "method": x["method"],
                "handler": x["handler"], "note": x["note"]}

    workers = db.query("SELECT * FROM workers ORDER BY code")
    rows = []
    for w in workers:
        if dept == "__none__":
            if (w["dept"] or "").strip():
                continue
        elif dept and (w["dept"] or "") != dept:
            continue
        if allowed is not None and w["id"] not in allowed:
            continue
        mp = agg["month_person"].get((w["id"], month))
        aitems = adv_map.get(w["id"], [])
        eitems = exp_map.get(w["id"], [])
        area_items = area_map.get(w["id"], [])
        if not mp and not aitems and not eitems and not area_items:
            continue
        used = rates_used.get(w["id"]) or set()
        if len(used) == 1:
            day_rate, hour_rate = next(iter(used))
        else:
            # 月中调过价：显示月末生效单价，金额已按各天生效单价分段累计
            day_rate, hour_rate = rate_on(agg["rates"].get(w["id"]), day2)
        area = money(sum(x["area"] for x in area_items))
        area_amount = money(sum(x["amount"] for x in area_items))
        payable = money((mp["cost"] if mp else 0.0) + area_amount)
        advance = money(sum(x["amount"] for x in aitems))
        expense = money(sum(x["amount"] for x in eitems))
        rows.append({
            "worker_id": w["id"], "worker_code": w["code"], "worker_name": w["name"],
            "job": w["job"], "dept": w["dept"], "phone": w["phone"],
            "idcard": w["idcard"], "bank_no": w["bank_no"], "bank_name": w["bank_name"],
            "day_rate": day_rate, "hour_rate": hour_rate,
            "rate_changed": len(used) > 1,
            "days": money(mp["days"]) if mp else 0.0,
            "ot_hours": money(mp["ot_hours"]) if mp else 0.0,
            "day_wage": money(mp["day_wage"]) if mp else 0.0,
            "ot_wage": money(mp["ot_wage"]) if mp else 0.0,
            "area": area, "area_amount": area_amount,
            "area_items": [{"work_date": x["work_date"], "project_name": x["project_name"],
                            "content": x["content"], "area": x["area"], "unit_price": x["unit_price"],
                            "amount": x["amount"], "note": x["note"]} for x in area_items],
            "payable": payable,
            "advance": advance, "expense": expense,
            "actual": money(payable + expense - advance),
            "warn": bool(mp["warn"]) if mp else False,
            "advance_items": [item_dict(x) for x in aitems],
            "expense_items": [item_dict(x) for x in eitems],
            "note": w["note"],
        })
    rows.sort(key=lambda r: (r["dept"] or "\uffff",
                             code_sort_key(r["worker_code"]), r["worker_name"]))
    total = {
        "people": len(rows),
        "days": money(sum(r["days"] for r in rows)),
        "ot_hours": money(sum(r["ot_hours"] for r in rows)),
        "day_wage": money(sum(r["day_wage"] for r in rows)),
        "ot_wage": money(sum(r["ot_wage"] for r in rows)),
        "area": money(sum(r["area"] for r in rows)),
        "area_amount": money(sum(r["area_amount"] for r in rows)),
        "payable": money(sum(r["payable"] for r in rows)),
        "advance": money(sum(r["advance"] for r in rows)),
        "expense": money(sum(r["expense"] for r in rows)),
        "actual": money(sum(r["actual"] for r in rows)),
    }
    # 本年哪些月份登记过借支/垫款（用于提示「本月没有扣款记录」是不是漏登）
    fund_months = sorted({int(r["m"]) for r in db.query(
        "SELECT DISTINCT substr(pay_date,6,2) AS m FROM advances WHERE pay_date BETWEEN ? AND ? "
        "UNION SELECT DISTINCT substr(pay_date,6,2) AS m FROM expenses WHERE pay_date BETWEEN ? AND ?",
        ("%04d-01-01" % year, "%04d-12-31" % year,
         "%04d-01-01" % year, "%04d-12-31" % year))})

    return {"year": year, "month": month, "days_in_month": last,
            "rows": rows, "total": total, "fund_months": fund_months}


# ---------------------------------------------------------------- 首页概览
def overview(year):
    agg = build_year(year)
    funds = funds_by_worker(year)
    conf = check_conflicts(year)
    # 与年度工资表同一口径：都走 month_person，保证两个总数完全对得上
    total_cost = money(sum(v["payable"] for v in agg["month_person"].values()))
    return {
        "year": year,
        "projects": len({pid for (pid, _) in agg["project_worker"].keys()}),
        "workers": len({wid for (_, wid) in agg["project_worker"].keys()}),
        "days": money(sum(v["days"] for v in agg["person_day"].values())),
        "ot_hours": money(sum(v["ot_hours"] for v in agg["person_day"].values())),
        "area": money(sum(v["area"] for v in agg["month_person"].values())),
        "area_amount": money(sum(v["area_amount"] for v in agg["month_person"].values())),
        "cost": total_cost,
        "advance": money(sum(v["advance"] for v in funds.values())),
        "expense": money(sum(v["expense"] for v in funds.values())),
        "dup_count": len(conf["duplicate_days"]),
        "ot_over_count": len(conf["overtime_over"]),
        "missing_rate": len(conf["missing_rate"]),
        "by_month": _month_totals(agg),
    }


def _month_totals(agg):
    out = {m: {"days": 0.0, "cost": 0.0} for m in range(1, 13)}
    for mp in agg["month_person"].values():
        out[mp["month"]]["days"] += mp["days"]
        out[mp["month"]]["cost"] += mp["payable"]
    for v in out.values():
        v["days"], v["cost"] = money(v["days"]), money(v["cost"])
    return out
