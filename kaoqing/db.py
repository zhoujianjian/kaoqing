# -*- coding: utf-8 -*-
"""SQLite 存储层：建表、连接、通用 CRUD。

设计要点
--------
* 一个 SQLite 文件 = 全部数据，放在 data/kaoqing.db，备份就是拷走这个文件。
* 考勤按「天」存（不是按月存 31 列），所以同一人同一天在几个项目出现都能记录，
  查重和汇总都靠 SQL 完成，数据量再大也不卡。
* 金额统一用「分」以外的浮点，汇总时四舍五入到 2 位，避免浮点毛刺。
"""

import os
import sqlite3
import threading

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "kaoqing.db")

_local = threading.local()
_conns = set()
_conns_lock = threading.Lock()

SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

-- 项目（工地）
CREATE TABLE IF NOT EXISTS projects (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    code      TEXT NOT NULL UNIQUE,      -- 项目编号，如 1 / 2 / A01
    name      TEXT NOT NULL,             -- 项目名称
    note      TEXT DEFAULT '',
    active    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 劳务人员
CREATE TABLE IF NOT EXISTS workers (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    code      TEXT NOT NULL UNIQUE,      -- 员工编号
    name      TEXT NOT NULL,             -- 姓名
    pinyin    TEXT DEFAULT '',           -- 姓名拼音首字母，用于「打一个字母就搜到人」
    job       TEXT DEFAULT '',           -- 工种
    dept      TEXT DEFAULT '',           -- 项目部 / 班组
    phone     TEXT DEFAULT '',
    idcard    TEXT DEFAULT '',
    bank_no   TEXT DEFAULT '',           -- 银行卡号
    bank_name TEXT DEFAULT '',           -- 开户行
    note      TEXT DEFAULT '',
    active    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_workers_name ON workers(name);

-- 单价（按生效日期分段，解决「年中才知道单价」「调价」的问题）
CREATE TABLE IF NOT EXISTS rates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_id   INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    eff_from    TEXT NOT NULL,           -- 生效日 YYYY-MM-DD
    day_rate    REAL NOT NULL DEFAULT 0, -- 日工资单价
    hour_rate   REAL NOT NULL DEFAULT 0, -- 小时单价（加班）
    note        TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_rates_worker ON rates(worker_id, eff_from);

-- 考勤明细：一人一天一项目一行
-- days: 1=出勤 0.5=半天 0=旷工/不计
CREATE TABLE IF NOT EXISTS attendance (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    worker_id  INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    work_date  TEXT NOT NULL,            -- YYYY-MM-DD
    days       REAL NOT NULL DEFAULT 0,
    ot_hours   REAL NOT NULL DEFAULT 0,  -- 当日加班小时
    note       TEXT DEFAULT '',
    UNIQUE(project_id, worker_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(work_date);
CREATE INDEX IF NOT EXISTS idx_att_worker_date ON attendance(worker_id, work_date);
CREATE INDEX IF NOT EXISTS idx_att_project_date ON attendance(project_id, work_date);

-- 借支（平时发的生活费，年底从工资里扣）
CREATE TABLE IF NOT EXISTS advances (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    pay_date  TEXT NOT NULL,             -- YYYY-MM-DD
    amount    REAL NOT NULL DEFAULT 0,
    method    TEXT DEFAULT '',           -- 现金 / 微信 / 支付宝 / 银行
    handler   TEXT DEFAULT '',           -- 经办人
    note      TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_adv_worker ON advances(worker_id, pay_date);

-- 垫款（劳务个人先垫付的耗材款，报销时加回工资）
CREATE TABLE IF NOT EXISTS expenses (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    pay_date  TEXT NOT NULL,
    amount    REAL NOT NULL DEFAULT 0,
    method    TEXT DEFAULT '',
    handler   TEXT DEFAULT '',
    note      TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_exp_worker ON expenses(worker_id, pay_date);

-- 按面积结算（与点工考勤并列，金额 = 面积 × 面积单价，计入应发与项目成本）
CREATE TABLE IF NOT EXISTS area_settlements (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    worker_id  INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    work_date  TEXT NOT NULL,             -- YYYY-MM-DD（决定归属月份/年份）
    area       REAL NOT NULL DEFAULT 0,   -- 完成面积（㎡）
    unit_price REAL NOT NULL DEFAULT 0,   -- 面积单价（元/㎡）
    amount     REAL NOT NULL DEFAULT 0,   -- 面积 × 单价
    content    TEXT DEFAULT '',           -- 结算内容（如：外墙抹灰 / 2号楼贴砖）
    note       TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_area_date ON area_settlements(work_date);
CREATE INDEX IF NOT EXISTS idx_area_worker ON area_settlements(worker_id, work_date);
CREATE INDEX IF NOT EXISTS idx_area_project ON area_settlements(project_id, work_date);

-- 单据流水（记录是谁在什么时候改了什么，出错可追溯）
CREATE TABLE IF NOT EXISTS audit_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT DEFAULT (datetime('now','localtime')),
    action    TEXT NOT NULL,
    detail    TEXT DEFAULT ''
);

-- 系统设置
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT DEFAULT ''
);
"""


def get_conn():
    """线程内复用连接。http.server 是多线程的。"""
    conn = getattr(_local, "conn", None)
    if conn is not None:
        # 若已被 close_all()（恢复备份）关闭，必须为本线程重建连接
        with _conns_lock:
            alive = conn in _conns
        if not alive:
            _local.conn = None
            conn = None
    if conn is None:
        os.makedirs(DATA_DIR, exist_ok=True)
        # check_same_thread=False：连接仍只由所属线程使用，但允许 close_all()
        # 在恢复备份时安全关闭其他线程创建的连接，避免 ProgrammingError 被吞掉
        conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
        with _conns_lock:
            _conns.add(conn)
    return conn


def close_thread():
    """关闭当前请求线程的数据库连接（避免多线程 HTTP 服务耗尽文件描述符）。"""
    conn = getattr(_local, "conn", None)
    if conn is None:
        return
    _local.conn = None
    with _conns_lock:
        _conns.discard(conn)
    try:
        conn.rollback()
    except Exception:
        pass
    try:
        conn.close()
    except Exception:
        pass


def close_all():
    """关闭所有线程的数据库连接（恢复备份前必须调用，避免旧连接/旧 WAL 干扰）。"""
    global _conns
    with _conns_lock:
        conns = list(_conns)
        _conns.clear()
    for conn in conns:
        try:
            conn.rollback()
        except Exception:
            pass
        try:
            conn.close()
        except Exception:
            pass
    _local.conn = None


def init_db():
    conn = get_conn()
    conn.executescript(SCHEMA)
    # 老库升级：补充后加的字段（幂等）
    cols = set(r["name"] for r in conn.execute("PRAGMA table_info(area_settlements)").fetchall())
    if "content" not in cols:
        conn.execute("ALTER TABLE area_settlements ADD COLUMN content TEXT DEFAULT ''")
    conn.commit()
    return conn


def rows_to_dicts(rows):
    return [dict(r) for r in rows]


def query(sql, params=()):
    return rows_to_dicts(get_conn().execute(sql, params).fetchall())


def query_one(sql, params=()):
    r = get_conn().execute(sql, params).fetchone()
    return dict(r) if r else None


def execute(sql, params=()):
    conn = get_conn()
    try:
        cur = conn.execute(sql, params)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return cur.lastrowid


def executemany(sql, seq):
    conn = get_conn()
    try:
        conn.executemany(sql, seq)
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def get_setting(key, default=""):
    r = query_one("SELECT value FROM settings WHERE key=?", (key,))
    return r["value"] if r else default


def set_setting(key, value):
    execute(
        "INSERT INTO settings(key,value) VALUES(?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)),
    )


def log(action, detail=""):
    try:
        execute("INSERT INTO audit_log(action,detail) VALUES(?,?)", (action, detail))
    except Exception:
        pass
