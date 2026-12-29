# -*- coding: utf-8 -*-
"""把客户现有的两份 Excel 迁移进本系统（一次性工具，需要 openpyxl）。

用法：
    python tools/import_excel.py <工地考勤表.xlsx> <工地考勤借支工资管理系统.xlsx>

说明：
* 考勤来源 = 「工地考勤表」的 1月~12月 工作表（原始勾选记录）。
* 员工 / 单价 / 借支 / 垫款 来源 = 「工资管理系统」。
* 已存在的同编号员工、同编号项目不会重复导入；重复运行是安全的（考勤会被覆盖更新）。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl  # noqa: E402

from kaoqing import db  # noqa: E402
from kaoqing.pinyin import first_letters  # noqa: E402

DAY_MARK = {"√": 1.0, "半": 0.5, "×": 0.0, "": 0.0, None: 0.0}

FORCE_YEAR = None


def cell(ws, r, c):
    v = ws.cell(row=r, column=c).value
    return v


def clean(v):
    if v is None:
        return ""
    s = str(v).strip()
    return "" if s in ("　", " ", "None") else s


def num(v, d=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return d


def main(att_path, pay_path):
    db.init_db()
    conn = db.get_conn()

    wb_pay = openpyxl.load_workbook(pay_path, data_only=True)
    wb_att = openpyxl.load_workbook(att_path, data_only=True)

    # ---------------- 员工 + 单价 ----------------
    ws = wb_pay["员工信息表"]
    workers = {}
    for r in range(3, ws.max_row + 1):
        name = clean(cell(ws, r, 2))
        if not name:
            continue
        code = clean(cell(ws, r, 1)) or name
        row = {
            "code": code, "name": name,
            "job": clean(cell(ws, r, 3)), "dept": clean(cell(ws, r, 4)),
            "phone": clean(cell(ws, r, 7)), "idcard": clean(cell(ws, r, 8)),
            "bank_no": clean(cell(ws, r, 9)), "bank_name": clean(cell(ws, r, 10)),
            "note": clean(cell(ws, r, 11)),
            "day_rate": num(cell(ws, r, 5)), "hour_rate": num(cell(ws, r, 6)),
        }
        workers[name] = row

    name2id = {}
    for name, w in workers.items():
        ex = db.query_one("SELECT id FROM workers WHERE code=?", (w["code"],))
        if ex:
            wid = ex["id"]
            conn.execute(
                "UPDATE workers SET name=?,pinyin=?,job=?,dept=?,phone=?,idcard=?,"
                "bank_no=?,bank_name=?,note=? WHERE id=?",
                (w["name"], first_letters(w["name"]), w["job"], w["dept"], w["phone"],
                 w["idcard"], w["bank_no"], w["bank_name"], w["note"], wid))
        else:
            wid = conn.execute(
                "INSERT INTO workers(code,name,pinyin,job,dept,phone,idcard,bank_no,"
                "bank_name,note) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (w["code"], w["name"], first_letters(w["name"]), w["job"], w["dept"],
                 w["phone"], w["idcard"], w["bank_no"], w["bank_name"], w["note"])).lastrowid
        name2id[name] = wid
        if w["day_rate"] or w["hour_rate"]:
            last = db.query_one(
                "SELECT * FROM rates WHERE worker_id=? ORDER BY eff_from DESC, id DESC LIMIT 1",
                (wid,))
            if not last:
                conn.execute(
                    "INSERT INTO rates(worker_id,eff_from,day_rate,hour_rate,note) "
                    "VALUES(?,?,?,?,?)",
                    (wid, "2000-01-01", w["day_rate"], w["hour_rate"], "从旧表格导入"))
    conn.commit()
    print("员工：%d 人" % len(name2id))

    # ---------------- 项目 ----------------
    ws = wb_att["工地项目表"]
    proj_name2id = {}
    for r in range(3, ws.max_row + 1):
        name = clean(cell(ws, r, 2))
        if not name:
            continue
        code = clean(cell(ws, r, 1)) or name
        ex = db.query_one("SELECT id FROM projects WHERE code=?", (code,))
        if ex:
            pid = ex["id"]
            conn.execute("UPDATE projects SET name=? WHERE id=?", (name, pid))
        else:
            pid = conn.execute(
                "INSERT INTO projects(code,name,note) VALUES(?,?,'')",
                (code, name)).lastrowid
        proj_name2id[name] = pid
    conn.commit()
    print("项目：%d 个" % len(proj_name2id))

    # ---------------- 考勤 ----------------
    # 先扫一遍各月工作表的年份单元格：客户复制工作表时经常忘记改年份，
    # 这里统计众数，个别不一致的月份打印出来提醒，默认按众数修正（可用 --year 强制指定）
    years = {}
    for m in range(1, 13):
        sname = "%d月" % m
        if sname not in wb_att.sheetnames:
            continue
        y = int(num(cell(wb_att[sname], 1, 8), 0))
        if y:
            years.setdefault(y, []).append(m)
    if years:
        main_year = max(years.items(), key=lambda kv: len(kv[1]))[0]
        odd = {y: ms for y, ms in years.items() if y != main_year}
        if odd:
            print("注意：以下月份的年份单元格与其它月份不一致（多为复制工作表漏改）")
            for y, ms in sorted(odd.items()):
                print("  %d 年：%s 月" % (y, "、".join(str(x) for x in ms)))
            print("  已按 %d 年统一修正" % main_year)
        if FORCE_YEAR:
            main_year = FORCE_YEAR
            print("  按参数强制使用 %d 年" % main_year)
    else:
        main_year = FORCE_YEAR or 2025

    stat = {"cells": 0, "rows": 0, "new_worker": 0, "new_project": 0}
    for m in range(1, 13):
        sname = "%d月" % m
        if sname not in wb_att.sheetnames:
            continue
        ws = wb_att[sname]
        year = main_year
        month = int(num(cell(ws, 1, 12), 0)) or m
        for r in range(5, ws.max_row + 1):
            pname = clean(cell(ws, r, 2))
            wname = clean(cell(ws, r, 4))
            if not pname or not wname:
                continue
            pid = proj_name2id.get(pname)
            if pid is None:
                pid = conn.execute(
                    "INSERT INTO projects(code,name,note) VALUES(?,?,'')",
                    (pname, pname)).lastrowid
                proj_name2id[pname] = pid
                stat["new_project"] += 1
            wid = name2id.get(wname)
            if wid is None:
                wid = conn.execute(
                    "INSERT INTO workers(code,name,pinyin,note) VALUES(?,?,?,?)",
                    (wname, wname, first_letters(wname), "考勤中出现，旧表无档案")).lastrowid
                name2id[wname] = wid
                stat["new_worker"] += 1

            for d in range(1, 32):
                mark = cell(ws, r, 6 + d)          # G..AK
                ot = cell(ws, r, 38 + d)           # AM..BQ
                days = DAY_MARK.get(clean(mark), 0.0) if mark is not None else 0.0
                otv = num(ot, 0.0)
                if days == 0 and otv == 0:
                    continue
                date = "%04d-%02d-%02d" % (year, month, d)
                try:
                    conn.execute(
                        "INSERT INTO attendance(project_id,worker_id,work_date,days,ot_hours)"
                        " VALUES(?,?,?,?,?) ON CONFLICT(project_id,worker_id,work_date) "
                        "DO UPDATE SET days=excluded.days, ot_hours=excluded.ot_hours",
                        (pid, wid, date, days, otv))
                    stat["cells"] += 1
                except Exception:
                    pass
            stat["rows"] += 1
        conn.commit()
    print("考勤：%d 行 / %d 条日记录" % (stat["rows"], stat["cells"]))
    if stat["new_worker"]:
        print("  新增无档案人员 %d 人（已自动建档，请补录单价）" % stat["new_worker"])
    if stat["new_project"]:
        print("  新增项目 %d 个" % stat["new_project"])

    # ---------------- 借支 / 垫款 ----------------
    year_pay = None
    if "1月" in wb_pay.sheetnames:
        year_pay = int(num(cell(wb_pay["1月"], 1, 5), 0)) or None
    year_pay = year_pay or 2025

    for sheet, table, label in (("借支明细表", "advances", "借支"),
                                ("福利明细表", "expenses", "垫款")):
        if sheet not in wb_pay.sheetnames:
            continue
        ws = wb_pay[sheet]
        n = 0
        conn.execute("DELETE FROM %s" % table)
        for r in range(3, ws.max_row + 1):
            name = clean(cell(ws, r, 4))
            amount = num(cell(ws, r, 6), 0)
            if not name or amount <= 0:
                continue
            wid = name2id.get(name)
            if wid is None:
                wid = conn.execute(
                    "INSERT INTO workers(code,name,pinyin,note) VALUES(?,?,?,?)",
                    (name, name, first_letters(name), "从%s导入" % label)).lastrowid
                name2id[name] = wid
            mm = int(num(cell(ws, r, 2), 0)) or 1
            dd = int(num(cell(ws, r, 3), 0)) or 1
            date = "%04d-%02d-%02d" % (year_pay, mm, dd)
            conn.execute(
                "INSERT INTO %s(worker_id,pay_date,amount,method,handler,note) "
                "VALUES(?,?,?,?,?,?)" % table,
                (wid, date, amount, clean(cell(ws, r, 5)), clean(cell(ws, r, 7)),
                 clean(cell(ws, r, 8))))
            n += 1
        conn.commit()
        print("%s：%d 笔" % (label, n))

    db.log("import", "%s | %s" % (os.path.basename(att_path), os.path.basename(pay_path)))
    print("\n导入完成，数据库：%s" % db.DB_PATH)


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--year")]
    for a in sys.argv[1:]:
        if a.startswith("--year="):
            FORCE_YEAR = int(a.split("=", 1)[1])
    if len(args) < 2:
        print(__doc__)
        raise SystemExit(1)
    main(args[0], args[1])
