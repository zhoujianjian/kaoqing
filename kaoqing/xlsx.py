# -*- coding: utf-8 -*-
"""零第三方依赖的 .xlsx 读写（兼容 .csv）。

仅使用 Python 标准库 zipfile + xml.etree，写入的是 Excel 可直接打开的
OOXML（内联字符串），读取支持 sharedStrings / inlineStr / 数值 / 日期文本。
模板下载与导入都走这里，服务器上不需要安装 openpyxl。
"""

import csv
import io
import re
import zipfile
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape as xml_escape

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
NS_CT = "http://schemas.openxmlformats.org/package/2006/content-types"

CELL_REF = re.compile(r"^([A-Z]+)(\d+)$")


def _col_to_idx(letters):
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def _idx_to_col(idx):
    s = ""
    idx += 1
    while idx:
        idx, r = divmod(idx - 1, 26)
        s = chr(65 + r) + s
    return s


def _cell_xml(ref, val):
    if val is None or val == "":
        return ""
    if isinstance(val, bool):
        return '<c r="%s" t="b"><v>%d</v></c>' % (ref, 1 if val else 0)
    if isinstance(val, (int, float)):
        if isinstance(val, float) and (val != val or val in (float("inf"), float("-inf"))):
            return ""
        return '<c r="%s"><v>%s</v></c>' % (ref, val)
    s = str(val)
    # 防止 Excel 把以 = + - @ 开头的文本当公式执行
    return ('<c r="%s" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>'
            % (ref, xml_escape(s)))


def write_xlsx(path, sheets):
    """写 xlsx。sheets = [{'name': '考勤导入', 'rows': [[...], ...]}, ...]。"""
    if not sheets:
        sheets = [{"name": "Sheet1", "rows": []}]
    ct = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<Types xmlns="%s">' % NS_CT,
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
          '<Default Extension="xml" ContentType="application/xml"/>',
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>']
    wb = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<workbook xmlns="%s" xmlns:r="%s"><sheets>' % (NS_MAIN, NS_REL)]
    rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="%s">' % NS_PKG]
    sheet_xml = {}

    for i, sh in enumerate(sheets, 1):
        name = str(sh.get("name") or ("Sheet%d" % i)).replace("[", "").replace("]", "")[:31]
        ct.append('<Override PartName="/xl/worksheets/sheet%d.xml" '
                  'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' % i)
        wb.append('<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (xml_escape(name), i, i))
        rels.append('<Relationship Id="rId%d" Type="%s/worksheet" Target="worksheets/sheet%d.xml"/>'
                    % (i, NS_REL, i))
        parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                 '<worksheet xmlns="%s"><sheetData>' % NS_MAIN]
        for r_idx, row in enumerate(sh.get("rows") or [], 1):
            cells = "".join(_cell_xml("%s%d" % (_idx_to_col(c_idx), r_idx), v)
                            for c_idx, v in enumerate(row or []))
            if cells:
                parts.append('<row r="%d">%s</row>' % (r_idx, cells))
        parts.append("</sheetData></worksheet>")
        sheet_xml["xl/worksheets/sheet%d.xml" % i] = "".join(parts).encode("utf-8")

    rels.append('<Relationship Id="rId%d" Type="%s/styles" Target="styles.xml"/>'
                % (len(sheets) + 1, NS_REL))
    ct.append("</Types>")
    wb.append("</sheets></workbook>")
    rels.append("</Relationships>")

    styles = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
              '<styleSheet xmlns="%s">'
              '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
              '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>'
              '<borders count="1"><border/></borders>'
              '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
              '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
              '</styleSheet>' % NS_MAIN).encode("utf-8")

    root_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="%s">'
                 '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/>'
                 '</Relationships>' % (NS_PKG, NS_REL)).encode("utf-8")

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "".join(ct).encode("utf-8"))
        z.writestr("_rels/.rels", root_rels)
        z.writestr("xl/workbook.xml", "".join(wb).encode("utf-8"))
        z.writestr("xl/_rels/workbook.xml.rels", "".join(rels).encode("utf-8"))
        z.writestr("xl/styles.xml", styles)
        for name, data in sheet_xml.items():
            z.writestr(name, data)


def _shared_strings(z):
    if "xl/sharedStrings.xml" not in z.namelist():
        return []
    root = ET.fromstring(z.read("xl/sharedStrings.xml"))
    out = []
    for si in root.findall("{%s}si" % NS_MAIN):
        out.append("".join(t.text or "" for t in si.iter("{%s}t" % NS_MAIN)))
    return out


def _parse_sheet(data, shared):
    root = ET.fromstring(data)
    rows = []
    for row in root.iter("{%s}row" % NS_MAIN):
        r_num = int(row.get("r") or (len(rows) + 1))
        while len(rows) < r_num:
            rows.append([])
        cells = rows[r_num - 1]
        for c in row.findall("{%s}c" % NS_MAIN):
            ref = c.get("r") or ""
            m = CELL_REF.match(ref)
            c_idx = _col_to_idx(m.group(1)) if m else len(cells)
            while len(cells) <= c_idx:
                cells.append(None)
            t = c.get("t") or ""
            if t == "inlineStr":
                is_el = c.find("{%s}is" % NS_MAIN)
                val = "".join(x.text or "" for x in is_el.iter("{%s}t" % NS_MAIN)) if is_el is not None else ""
            else:
                v = c.find("{%s}v" % NS_MAIN)
                val = v.text if (v is not None and v.text is not None) else ""
                if t == "s":
                    try:
                        val = shared[int(val)]
                    except (ValueError, IndexError):
                        val = ""
                elif t == "b":
                    val = (val == "1")
                elif t not in ("str", "e") and val != "":
                    try:
                        f = float(val)
                        val = int(f) if f.is_integer() else f
                    except ValueError:
                        pass
            cells[c_idx] = val
    while rows and all(x is None or x == "" for x in rows[-1]):
        rows.pop()
    return rows


def read_xlsx(source):
    """返回 {sheet_name: rows}，source 可为路径、bytes 或文件对象。"""
    if isinstance(source, (bytes, bytearray)):
        source = io.BytesIO(source)
    with zipfile.ZipFile(source, "r") as z:
        shared = _shared_strings(z)
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target_map = {r.get("Id"): r.get("Target") for r in rels.findall("{%s}Relationship" % NS_PKG)}
        out = {}
        for sh in wb.iter("{%s}sheet" % NS_MAIN):
            name = sh.get("name") or "Sheet"
            rid = sh.get("{%s}id" % NS_REL)
            target = target_map.get(rid, "")
            if target.startswith("/"):
                part = target.lstrip("/")
            else:
                part = "xl/" + target.replace("../", "")
            if part in z.namelist():
                out[name] = _parse_sheet(z.read(part), shared)
    return out


def read_csv_bytes(raw):
    """按 UTF-8 BOM / UTF-8 / GBK 依次尝试解析 CSV，返回二维列表。"""
    for enc in ("utf-8-sig", "utf-8", "gbk"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ValueError("CSV 编码无法识别，请用 UTF-8 或 GBK 保存")
    return [list(r) for r in csv.reader(io.StringIO(text))]
