# -*- coding: utf-8 -*-
"""模板下载与 Excel/CSV 导入（零第三方依赖）。

支持四类模板：考勤录入、借支、垫款、按面积结算。
模板统一为 .xlsx（也兼容导入 .csv），第一张表为数据区，另有「填写示例」「填写说明」。
"""

import calendar
import datetime
import os
import re

from . import db, xlsx

DAY_COLS = ["%d日" % d for d in range(1, 32)]
OT_COLS = ["加班%d日" % d for d in range(1, 32)]
# 默认考勤模板：极简长表（一人一天一行，只填 4 列），小白也能直接填
ATT_SIMPLE_HEAD = ["日期", "项目", "姓名", "出勤", "加班小时", "备注"]
ATT_WIDE_HEAD = ["年份", "月份", "项目编号", "员工编号", "姓名"] + DAY_COLS + OT_COLS + ["备注"]
ATT_HEAD = ATT_SIMPLE_HEAD
FUND_HEAD = ["日期", "员工编号", "姓名", "金额", "方式", "经办人", "备注"]
# 贴近客户原始表头：项目/名称/内容/面积/单价/总价/备注，日期与备注选填
AREA_HEAD = ["项目", "名称", "内容", "面积", "单价", "总价(自动)", "日期(选填)", "备注"]
MAX_ROWS = 20000


def _demo_names():
    projs = db.query("SELECT name FROM projects ORDER BY id LIMIT 2")
    wrks = db.query("SELECT name FROM workers ORDER BY id LIMIT 2")
    pn = [p["name"] for p in projs] or ["1 · 生物基地", "2 · 二号项目"]
    wn = [w["name"] for w in wrks] or ["龚友超", "陈汉章"]
    return pn, wn


def _template_sheets(kind):
    if kind == "attendance":
        data_name = "考勤导入"
        head = ATT_SIMPLE_HEAD
        pn, wn = _demo_names()
        ym = datetime.date.today().strftime("%Y-%m")
        sample = [
            [ym + "-01", pn[0], wn[0], "√", "", "示例行，导入时会跳过"],
            [ym + "-01", pn[0], wn[1] if len(wn) > 1 else wn[0], "半", 2, "示例行，导入时会跳过"],
            [ym + "-02", pn[0], wn[0], "√", "", "示例行，导入时会跳过"],
        ]
        notes = [
            ["考勤导入模板（最简单：一人一天填一行，只填 4 列）"],
            [""],
            ["【最简单填法】"],
            ["1) 只填第一张表「考勤导入」：日期、项目、姓名、出勤；加班小时有才填，备注可留空。"],
            ["2) 日期可写 2026-12-01、12/1，或只写日号 1；没写年月时按导入弹窗选的「归属月份」自动补。"],
            ["3) 项目填项目名称（不用编号），姓名填员工姓名（不用编号）；重名时改填编号即可。"],
            ["4) 出勤填 √ 或 1 = 全天；半 或 0.5 = 半天；不出勤的行直接不写，或填 0 / 休。"],
            ["5) 加班小时填数字（如 2），没加班留空；同一天加班合计超过 8 小时会预警并封顶。"],
            ["6) 填好后到「考勤录入」点「导入 Excel」，选文件点「开始导入」就完成了。"],
            [""],
            ["【常见问题】"],
            ["7) 同一人同一项目同一天只记一条；同一天跨项目会预警，个人工资仍按每天最多 1 天封顶。"],
            ["8) 默认「补充/覆盖」；如需整月替换，勾选页面上的「先清空」。"],
            ["9) 支持 .xlsx 或 .csv；「填写示例」里带「示例行」字样的行导入时自动跳过，可删可留。"],
            ["10) 想用「一人一行、1日~31日横着填」的老办法？点考勤页「宽表模板」下载。"],
        ]
    elif kind == "attendance_wide":
        data_name = "考勤导入(宽表)"
        head = ATT_WIDE_HEAD
        pn, wn = _demo_names()
        sample = [[2026, 12, "1", "27", wn[0]] + [""] * 31
                  + [2 if d == 1 else "" for d in range(1, 32)] + ["示例行，导入时会跳过"]]
        sample[0][5] = "√"      # 1日全天
        sample[0][6] = "半"      # 2日半天
        notes = [
            ["考勤宽表模板（一人一行、按 1日~31日 横着填）"],
            [""],
            ["1) 只填写第一张表「考勤导入(宽表)」，「填写示例」里的内容不会导入。"],
            ["2) 年份、月份、项目编号、员工编号（或姓名）必填；编号可在「项目」「员工与单价」里查。"],
            ["3) 出勤列：√ 或 1 = 全天；半 或 0.5 = 半天；留空或 0 = 不出勤。"],
            ["4) 加班1日~加班31日：填当天加班小时数，留空或 0 = 无加班；同一天合计超过 8 小时会预警并封顶。"],
            ["5) 同一个人在同一个项目同一天只会存一条记录；同一天跨多个项目会预警，个人工资仍按每天最多 1 天封顶。"],
            ["6) 导入时默认「补充/覆盖有填写的格子」，不会清空模板里留空的日期；如需整月替换，勾选页面上的「先清空」。"],
            ["7) 支持直接上传本模板 .xlsx，也支持按同样表头另存的 .csv（UTF-8 或 GBK）。"],
            ["8) 推荐用极简模板（一人一天一行，只填 4 列），更不容易填错。"],
        ]
    elif kind in ("advances", "expenses"):
        label = "借支" if kind == "advances" else "垫款"
        data_name = label + "导入"
        head = FUND_HEAD
        sample = [["2026-12-05", "27", "龚友超", 1000, "银行", "郭林春", "示例行，导入时会跳过"],
                  ["2026/12/06", "68", "陈汉章", 500, "微信", "郭林春", "示例行，导入时会跳过"]]
        notes = [
            [label + "导入模板"],
            [""],
            ["1) 只填写第一张表「" + data_name + "」，「填写示例」里的内容不会导入。"],
            ["2) 日期必填（如 2026-12-05 或 2026/12/5），员工编号或姓名必填，金额必填且大于 0。"],
            ["3) 「方式」可填 现金 / 微信 / 支付宝 / 银行 / 报销；经办人、备注可留空。"],
            ["4) " + ("借支" if kind == "advances" else "垫款") + "按日期归属到对应月份，月度工资表自动按当月扣减/加回。"],
            ["5) 默认追加导入；如需替换当月原有记录，勾选页面上的「先清空当月」。"],
            ["6) 支持上传 .xlsx 或按同样表头另存的 .csv。"],
        ]
    elif kind == "area":
        data_name = "面积导入"
        head = AREA_HEAD
        projs = db.query("SELECT id, code, name FROM projects ORDER BY id LIMIT 2")
        wrks = db.query("SELECT id, code, name FROM workers ORDER BY id LIMIT 2")
        sample = []
        demo_content = ["外墙抹灰", "屋面防水"]
        demo_area = [120.5, 80]
        demo_price = [35, 40]
        for i in range(min(2, len(projs), len(wrks))):
            sample.append([projs[i]["name"], wrks[i]["name"], demo_content[i],
                           demo_area[i], demo_price[i], "", "", "示例行，导入时会跳过"])
        if not sample:
            sample = [["1 · 生物基地", "龚友超", "外墙抹灰", 120.5, 35, "", "", "示例行，导入时会跳过"]]
        notes = [
            ["按面积结算导入模板（只填 5 列，别的最多不用管）"],
            [""],
            ["【最简单填法】"],
            ["1) 只填第一张表「面积导入」的前 5 列：项目、名称、内容、面积、单价。"],
            ["2) 「项目」填项目名称或编号；「名称」填员工姓名或编号（可到「员工与单价」里查）。"],
            ["3) 「内容」写做的什么活（如 外墙抹灰、2号楼贴砖），方便核对；「备注」可留空。"],
            ["4) 「总价(自动)」不用填，系统按 面积 × 单价 自动算；「日期(选填)」不填就归到导入时选的月份。"],
            ["5) 填好后到「按面积结算」页面点「导入 Excel」，选文件点「开始导入」就完成了。"],
            [""],
            ["【客户原表可直接用】"],
            ["6) 原来的表（项目/名称/内容/面积/单价/总价/备注）不用改列名，直接上传即可，系统自动识别，总价按 面积×单价 重算。"],
            ["7) 面积工资自动并入当月应发、月度工资表、年度工资表与项目劳务成本，按面积结算的人不用录点工考勤。"],
            ["8) 「填写示例」里带「示例行」字样的行导入时自动跳过，可删可留。"],
            ["9) 支持 .xlsx 或 .csv；默认追加导入，勾选「先清空」可替换原有全部面积记录。"],
        ]
    else:
        raise ValueError("未知模板类型")
    return [
        {"name": data_name, "rows": [head]},
        {"name": "填写示例", "rows": [head] + sample},
        {"name": "填写说明", "rows": notes},
    ]


def write_template(kind, path):
    xlsx.write_xlsx(path, _template_sheets(kind))


def _norm(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def _number(v, default=None):
    s = _norm(v).replace(",", "").replace("，", "").replace("㎡", "").replace("元", "")
    if not s:
        return default
    try:
        return float(s)
    except ValueError:
        return None


def _parse_date(v, year=None, month=None):
    """把 Excel 单元格解析为 YYYY-MM-DD。"""
    if isinstance(v, (datetime.datetime, datetime.date)):
        return v.strftime("%Y-%m-%d")
    s = _norm(v)
    if not s:
        return None
    # Excel 日期序列号（1900 日期系统）
    n = _number(s)
    if n is not None and 20000 <= n <= 90000:
        try:
            d = datetime.date(1899, 12, 30) + datetime.timedelta(days=int(n))
            return d.strftime("%Y-%m-%d")
        except (ValueError, OverflowError):
            pass
    s = s.replace("年", "-").replace("月", "-").replace("日", "").replace("/", "-").replace(".", "-")
    parts = [p for p in s.split("-") if p != ""]
    try:
        if len(parts) == 3:
            y, m, d = int(parts[0]), int(parts[1]), int(parts[2])
        elif len(parts) == 2 and year and month:
            y, m, d = year, int(parts[0]), int(parts[1])
        elif len(parts) == 1 and year and month:
            y, m, d = year, month, int(parts[0])
        else:
            return None
        if y < 2000 or y > 2100 or m < 1 or m > 12 or d < 1 or d > 31:
            return None
        datetime.date(y, m, d)
        return "%04d-%02d-%02d" % (y, m, d)
    except ValueError:
        return None


def _parse_day_mark(v):
    s = _norm(v).replace(" ", "")
    if not s or s in ("0", "0.0", "—", "-", "×", "x", "X", "休", "休息", "没来", "缺勤", "无"):
        return 0.0
    if s in ("√", "✓", "✔", "1", "1.0", "全天", "全", "满", "是", "上班", "出勤", "有", "Y", "y"):
        return 1.0
    if s in ("半", "半天", "0.5", "½", "半天班"):
        return 0.5
    n = _number(s)
    if n in (0.0, 0.5, 1.0):
        return n
    return None


def _load_sheet(raw, filename):
    ext = os.path.splitext(filename or "")[1].lower()
    if ext == ".csv":
        rows = xlsx.read_csv_bytes(raw)
        if not rows:
            raise ValueError("CSV 文件是空的")
        return rows[0], rows[1:]
    if ext != ".xlsx":
        raise ValueError("只能上传 .xlsx 或 .csv 文件")
    sheets = xlsx.read_xlsx(raw)
    if not sheets:
        raise ValueError("Excel 里没有工作表")
    first = list(sheets.values())[0]
    if not first:
        raise ValueError("第一张工作表是空的")
    return first[0], first[1:]


def _index(header):
    return {_norm(h): i for i, h in enumerate(header) if _norm(h)}


def _first_idx(idx, *names):
    for n in names:
        if n in idx:
            return idx[n]
    return None


def _base_head(s):
    """去掉括号说明和空格，用于表头模糊匹配（如 面积(㎡) → 面积）。"""
    s = _norm(s)
    s = re.sub(r"[（(][^）)]*[）)]", "", s)
    return s.replace(" ", "").replace("*", "").replace("＊", "")


def _alias_idx(idx, *names):
    """先精确匹配，再按去掉括号说明后的基础名匹配，兼容各种表头写法。"""
    got = _first_idx(idx, *names)
    if got is not None:
        return got
    base = {}
    for k, v in idx.items():
        base.setdefault(_base_head(k), v)
    for n in names:
        bn = _base_head(n)
        if bn in base:
            return base[bn]
    return None


def _cell(row, idx):
    return row[idx] if (idx is not None and idx < len(row)) else None


def _lookups():
    projs = db.query("SELECT id, code, name FROM projects")
    wrks = db.query("SELECT id, code, name FROM workers")
    pmap, wmap = {}, {}
    for p in projs:
        for key in (_norm(p["code"]), _norm(p["name"])):
            if key:
                pmap.setdefault(key, []).append(p["id"])
    for w in wrks:
        for key in (_norm(w["code"]), _norm(w["name"])):
            if key:
                wmap.setdefault(key, []).append(w["id"])
    return projs, wrks, pmap, wmap


def _pick(pmap, key, label, rows=None):
    ids = pmap.get(_norm(key)) or []
    if len(ids) == 1:
        return ids[0], None
    if not ids:
        return None, "找不到%s「%s」" % (label, _norm(key))
    return None, "%s「%s」不唯一，请改填编号" % (label, _norm(key))


def _skip_example(row, head):
    """示例行备注里带「示例行」字样，跳过。"""
    note_idx = _alias_idx(head, "备注", "说明")
    return bool(note_idx is not None and "示例" in _norm(_cell(row, note_idx)))


def import_attendance(raw, filename, clear_month=False, default_month=None):
    """导入考勤。

    自动识别两种格式：
      * 极简长表（默认模板）：日期、项目、姓名、出勤、加班小时、备注 —— 一人一天一行
      * 宽表（老模板）：年份、月份、项目编号、员工编号、姓名、1日~31日、加班1日~加班31日
    default_month（YYYY-MM）用于给没写年月的长表补年份和月份。
    """
    head, rows = _load_sheet(raw, filename)
    idx = _index(head)
    projs, wrks, pmap, wmap = _lookups()
    day_idx = _alias_idx(idx, "出勤", "出勤天数", "天数")
    ot_idx = _alias_idx(idx, "加班小时", "加班", "加班时数")
    date_idx = _alias_idx(idx, "日期")
    long_mode = date_idx is not None and (day_idx is not None or ot_idx is not None)
    def_y, def_m = 0, 0
    if default_month:
        try:
            parts = [int(x) for x in str(default_month).split("-")]
            if len(parts) >= 2:
                def_y, def_m = parts[0], parts[1]
        except ValueError:
            pass
    conn = db.get_conn()
    result = {"added": 0, "updated": 0, "skipped": 0, "errors": []}
    ops = {}
    cleared = set()

    def err(rno, msg):
        if len(result["errors"]) < 50:
            result["errors"].append("第%d行：%s" % (rno, msg))
        result["skipped"] += 1

    for r_idx, row in enumerate(rows, 2):
        if not any(_norm(c) for c in row) or _skip_example(row, idx):
            continue
        if long_mode:
            y = int(_number(_cell(row, _alias_idx(idx, "年份"))) or def_y or 0)
            m = int(_number(_cell(row, _alias_idx(idx, "月份"))) or def_m or 0)
            date = _parse_date(_cell(row, date_idx), y or None, m or None)
            if not date:
                err(r_idx, "日期格式不对（可写 2026-12-01、12/1 或只写日号 1）"); continue
            pid, e = _pick(pmap, _cell(row, _alias_idx(idx, "项目编号", "项目")), "项目")
            if e:
                err(r_idx, e); continue
            wid, e = _pick(wmap, _cell(row, _alias_idx(idx, "员工编号", "姓名", "名称")), "人员")
            if e:
                err(r_idx, e); continue
            days = _parse_day_mark(_cell(row, day_idx)) if day_idx is not None else 0.0
            if days is None:
                err(r_idx, "出勤格式不对（填 √ / 半 / 1 / 0.5）"); continue
            ot = _number(_cell(row, ot_idx), 0.0) if ot_idx is not None else 0.0
            if ot is None or ot < 0 or ot > 24:
                err(r_idx, "加班小时应在 0~24 之间"); continue
            if days == 0 and ot == 0:
                result["skipped"] += 1; continue
            cleared.add((pid, int(date[:4]), int(date[5:7])))
            ops[(pid, wid, date)] = (days, ot)
            continue

        # 宽表：一行 = 项目 + 人员 + 1~31 日出勤 + 1~31 日加班
        y = int(_number(_cell(row, _alias_idx(idx, "年份"))) or 0)
        m = int(_number(_cell(row, _alias_idx(idx, "月份"))) or 0)
        if y < 2000 or y > 2100 or m < 1 or m > 12:
            err(r_idx, "年份/月份不对"); continue
        pid, e = _pick(pmap, _cell(row, _alias_idx(idx, "项目编号", "项目")), "项目")
        if e:
            err(r_idx, e); continue
        wid, e = _pick(wmap, _cell(row, _alias_idx(idx, "员工编号", "姓名", "名称")), "人员")
        if e:
            err(r_idx, e); continue
        cleared.add((pid, y, m))
        for d in range(1, 32):
            di = idx.get("%d日" % d)
            oi = idx.get("加班%d日" % d)
            days = _parse_day_mark(_cell(row, di)) if di is not None else 0.0
            ot = _number(_cell(row, oi), 0.0) if oi is not None else 0.0
            if days is None:
                err(r_idx, "%d日出勤格式不对（填 √ / 半 / 1 / 0.5）" % d); continue
            if ot is None or ot < 0 or ot > 24:
                err(r_idx, "%d日加班小时应在 0~24 之间" % d); continue
            if days == 0 and ot == 0:
                continue
            if d > calendar.monthrange(y, m)[1]:
                continue
            date = "%04d-%02d-%02d" % (y, m, d)
            ops[(pid, wid, date)] = (days, ot)

    try:
        if clear_month:
            for (pid, y, m) in cleared:
                conn.execute("DELETE FROM attendance WHERE project_id=? AND work_date LIKE ?",
                             (pid, "%04d-%02d-%%" % (y, m)))
        for (pid, wid, date), (days, ot) in ops.items():
            exists = conn.execute(
                "SELECT 1 FROM attendance WHERE project_id=? AND worker_id=? AND work_date=?",
                (pid, wid, date)).fetchone()
            if exists:
                conn.execute("UPDATE attendance SET days=?, ot_hours=? "
                             "WHERE project_id=? AND worker_id=? AND work_date=?",
                             (days, ot, pid, wid, date))
                result["updated"] += 1
            else:
                conn.execute("INSERT INTO attendance(project_id,worker_id,work_date,days,ot_hours) "
                             "VALUES(?,?,?,?,?)", (pid, wid, date, days, ot))
                result["added"] += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    result["total"] = result["added"] + result["updated"]
    return result


def import_funds(raw, filename, kind, clear_month=False):
    assert kind in ("advances", "expenses")
    head, rows = _load_sheet(raw, filename)
    idx = _index(head)
    _, _, _, wmap = _lookups()
    conn = db.get_conn()
    result = {"added": 0, "updated": 0, "skipped": 0, "errors": []}
    cleared = set()

    def err(rno, msg):
        if len(result["errors"]) < 50:
            result["errors"].append("第%d行：%s" % (rno, msg))
        result["skipped"] += 1

    for r_idx, row in enumerate(rows, 2):
        if not any(_norm(c) for c in row) or _skip_example(row, idx):
            continue
        date = _parse_date(_cell(row, idx.get("日期")))
        if not date:
            err(r_idx, "日期格式不对"); continue
        wid, e = _pick(wmap, _cell(row, _first_idx(idx, "员工编号", "姓名")), "人员")
        if e:
            err(r_idx, e); continue
        amount = _number(_cell(row, idx.get("金额")))
        if amount is None or amount <= 0 or amount > 1e9:
            err(r_idx, "金额应大于 0"); continue
        method = _norm(_cell(row, _first_idx(idx, "方式", "借款方式", "垫款方式")))
        handler = _norm(_cell(row, idx.get("经办人")))
        note = _norm(_cell(row, idx.get("备注")))
        cleared.add(date[:7])
        conn.execute("INSERT INTO %s(worker_id,pay_date,amount,method,handler,note) "
                     "VALUES(?,?,?,?,?,?)" % kind,
                     (wid, date, round(amount, 2), method, handler, note))
        result["added"] += 1
    try:
        if clear_month:
            for ym in cleared:
                conn.execute("DELETE FROM %s WHERE pay_date LIKE ?" % kind, (ym + "-%%",))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    result["total"] = result["added"]
    return result


def import_area(raw, filename, clear_year=False, default_month=None):
    """导入面积结算。

    同时兼容客户原表表头（项目/名称/内容/面积/单价/总价/备注）与系统模板表头
    （日期/项目编号/员工编号/姓名/面积(㎡)/单价(元/㎡)/金额(自动)/备注）。
    没填日期时按 default_month（YYYY-MM）归属到该月 1 日。
    """
    head, rows = _load_sheet(raw, filename)
    idx = _index(head)
    _, _, pmap, wmap = _lookups()
    conn = db.get_conn()
    result = {"added": 0, "updated": 0, "skipped": 0, "recalced": 0, "errors": []}

    if default_month:
        if isinstance(default_month, (tuple, list)) and len(default_month) >= 2:
            dy, dm = int(default_month[0]), int(default_month[1])
        else:
            parts = str(default_month).split("-")
            dy, dm = int(parts[0]), int(parts[1])
    else:
        today = datetime.date.today()
        dy, dm = today.year, today.month
    fallback_date = "%04d-%02d-01" % (dy, dm)

    i_proj = _alias_idx(idx, "项目编号", "项目名称", "项目")
    i_name = _alias_idx(idx, "员工编号", "员工姓名", "姓名", "名称", "人员")
    i_content = _alias_idx(idx, "内容", "结算内容", "工作内容", "分项", "部位")
    i_area = _alias_idx(idx, "面积", "工程量")
    i_price = _alias_idx(idx, "单价")
    i_total = _alias_idx(idx, "总价", "金额", "面积工资")
    i_date = _alias_idx(idx, "日期", "结算日期", "工作日期")
    i_note = _alias_idx(idx, "备注", "说明")

    if i_proj is None or i_name is None or i_area is None or i_price is None:
        raise ValueError("表头缺少必要列：项目、名称、面积、单价（可直接下载模板对照填写）")

    def err(rno, msg):
        if len(result["errors"]) < 50:
            result["errors"].append("第%d行：%s" % (rno, msg))
        result["skipped"] += 1

    if clear_year:
        conn.execute("DELETE FROM area_settlements")
    for r_idx, row in enumerate(rows, 2):
        if not any(_norm(c) for c in row) or _skip_example(row, idx):
            continue
        raw_date = _cell(row, i_date)
        if raw_date is not None and _norm(raw_date):
            date = _parse_date(raw_date, dy, dm)
            if not date:
                err(r_idx, "日期格式不对"); continue
        else:
            date = fallback_date
        pid, e = _pick(pmap, _cell(row, i_proj), "项目")
        if e:
            err(r_idx, e); continue
        wid, e = _pick(wmap, _cell(row, i_name), "人员")
        if e:
            err(r_idx, e); continue
        area = _number(_cell(row, i_area))
        price = _number(_cell(row, i_price))
        if area is None or area < 0 or area > 1e7:
            err(r_idx, "面积不对"); continue
        if price is None or price < 0 or price > 1e7:
            err(r_idx, "单价不对"); continue
        amount = round(area * price, 2)
        if i_total is not None:
            given = _number(_cell(row, i_total))
            if given is not None and abs(given - amount) > 0.01:
                result["recalced"] += 1
        content = _norm(_cell(row, i_content))[:200]
        note = _norm(_cell(row, i_note))[:200]
        conn.execute("INSERT INTO area_settlements"
                     "(project_id,worker_id,work_date,area,unit_price,amount,content,note) "
                     "VALUES(?,?,?,?,?,?,?,?)", (pid, wid, date, area, price, amount, content, note))
        result["added"] += 1
    conn.commit()
    result["total"] = result["added"]
    return result
