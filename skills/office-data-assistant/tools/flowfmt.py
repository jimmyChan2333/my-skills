# -*- coding: utf-8 -*-
"""
flowfmt — 流程分析用的多格式读写工具库（零第三方依赖优先，可选增强）

供各流程的 analyze.py 通过 ctx["fmt"] 使用：
  fmt.read_docx(path)   读取 Word：段落文本 + 表格（标准库裸解析 OOXML）
  fmt.read_html(path)   读取 HTML：正文文本 + 表格（标准库 html.parser）
  fmt.read_md(path)     读取 Markdown 文本 + 管道表格
  fmt.read_csv(path)    读取 CSV（自动试 utf-8-sig / gbk）
  fmt.write_docx(path, ...)  生成 Word 报告：优先 python-docx（若安装），否则标准库生成最小 OOXML（Word/WPS 可打开）
  fmt.write_html(path, ...)  生成 HTML 报告（纯模板，浏览器直接打开）
  fmt.write_md(path, title, sections)  生成 Markdown 报告
  fmt.parse_rules(path) 把规则文档（md/docx/html/txt）解析成条目列表 [{"raw": ...}]

数据约定：表格统一表示为行列表 rows = [[单元格, ...], ...]（第一行视为表头）。
"""
import html as _html
import io
import json
import os
import re
import zipfile
from datetime import datetime
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


# --------------------------------------------------------------- 读取：Word

def read_docx(path):
    """读取 .docx（zip + XML 标准库解析）。返回 {paragraphs, tables, text}。"""
    path = str(path)
    with zipfile.ZipFile(path) as z:
        xml = z.read("word/document.xml")
    root = ET.fromstring(xml)
    body = root.find(f"{{{W_NS}}}body")
    paragraphs, tables = [], []

    def para_text(p):
        return "".join(t.text or "" for t in p.iter(f"{{{W_NS}}}t")).strip()

    def walk(node):
        for child in node:
            tag = child.tag
            if tag == f"{{{W_NS}}}p":
                t = para_text(child)
                if t:
                    paragraphs.append(t)
            elif tag == f"{{{W_NS}}}tbl":
                rows = []
                for tr in child.findall(f"{{{W_NS}}}tr"):
                    cells = []
                    for tc in tr.findall(f"{{{W_NS}}}tc"):
                        cells.append(" ".join(para_text(p) for p in tc.iter(f"{{{W_NS}}}p")).strip())
                    rows.append(cells)
                if rows:
                    tables.append(rows)
            else:
                walk(child)

    walk(body if body is not None else root)
    text = "\n".join(paragraphs)
    return {"paragraphs": paragraphs, "tables": tables, "text": text}


# --------------------------------------------------------------- 读取：HTML

class _HTMLTextExtractor(HTMLParser):
    """提取正文文本与 <table> 结构。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.chunks = []
        self.tables = []
        self._in_table = 0
        self._row = None
        self._cell = None
        self._skip = 0  # script/style 跳过

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip += 1
        elif tag == "table":
            self._in_table += 1
            if self._in_table == 1:
                self.tables.append([])
        elif tag == "tr" and self._in_table:
            self._row = []
        elif tag in ("td", "th") and self._in_table and self._row is not None:
            self._cell = []

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self._skip:
            self._skip -= 1
        elif tag == "table" and self._in_table:
            self._in_table -= 1
        elif tag == "tr" and self._in_table and self._row is not None:
            if self._row:
                self.tables[-1].append(self._row)
            self._row = None
        elif tag in ("td", "th") and self._cell is not None:
            self._row.append(" ".join("".join(self._cell).split()))
            self._cell = None

    def handle_data(self, data):
        if self._skip:
            return
        if self._cell is not None:
            self._cell.append(data)
        else:
            t = " ".join(data.split())
            if t:
                self.chunks.append(t)


def read_html(path):
    """读取 .html。返回 {title, text, tables}。"""
    path = str(path)
    raw = _read_text_auto(path)
    ex = _HTMLTextExtractor()
    ex.feed(raw)
    title_m = re.search(r"<title[^>]*>(.*?)</title>", raw, re.S | re.I)
    title = _html.unescape(title_m.group(1)).strip() if title_m else ""
    return {
        "title": title,
        "text": "\n".join(ex.chunks),
        "tables": ex.tables,
    }


# --------------------------------------------------------------- 读取：MD / TXT / CSV

def _read_text_auto(path):
    """自动尝试 utf-8-sig / gbk 读文本。"""
    for enc in ("utf-8-sig", "gbk", "utf-16"):
        try:
            with io.open(path, "r", encoding=enc) as f:
                return f.read()
        except (UnicodeDecodeError, UnicodeError):
            continue
    with io.open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def read_md(path):
    """读取 Markdown：文本 + 管道表格。返回 {text, tables}。"""
    text = _read_text_auto(path)
    tables, cur = [], []
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("|") and s.endswith("|"):
            cells = [c.strip() for c in s.strip("|").split("|")]
            if all(re.fullmatch(r":?-{2,}:?", c) for c in cells):  # 分隔行跳过
                continue
            cur.append(cells)
        else:
            if cur:
                tables.append(cur)
                cur = []
    if cur:
        tables.append(cur)
    return {"text": text, "tables": tables}


def read_txt(path):
    return {"text": _read_text_auto(path)}


def read_csv(path):
    """读取 CSV，返回 rows=[[...], ...]。自动尝试编码。"""
    import csv as _csv
    raw = _read_text_auto(path)
    rows = list(_csv.reader(io.StringIO(raw)))
    return [r for r in rows if any(c.strip() for c in r)]


# --------------------------------------------------------------- 写出：Word

def _esc(s):
    return _html.escape(str(s), quote=False)


def _docx_paragraph(text, bold=False, size_half_pt=None, heading=False):
    rpr = "<w:rPr>"
    if heading or bold:
        rpr += "<w:b/>"
    if size_half_pt:
        rpr += f'<w:sz w:val="{size_half_pt}"/>'
    rpr += "</w:rPr>"
    return (f'<w:p><w:r>{rpr}<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p>')


def _docx_table(rows):
    """rows = [[...], ...]，首行加粗作为表头。"""
    def tc(text, bold=False):
        rpr = "<w:rPr><w:b/></w:rPr>" if bold else "<w:rPr/>"
        return (f'<w:tc><w:tcPr/><w:p><w:r>{rpr}'
                f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p></w:tc>')
    trs = []
    for i, row in enumerate(rows):
        tcs = "".join(tc(c, bold=(i == 0)) for c in row)
        trs.append(f"<w:tr>{tcs}</w:tr>")
    grid = "".join(f'<w:gridCol w:w="2800"/>' for _ in (rows[0] if rows else [1]))
    return (f'<w:tbl><w:tblPr><w:tblBorders>'
            f'<w:top w:val="single" w:sz="4" w:color="auto"/>'
            f'<w:left w:val="single" w:sz="4" w:color="auto"/>'
            f'<w:bottom w:val="single" w:sz="4" w:color="auto"/>'
            f'<w:right w:val="single" w:sz="4" w:color="auto"/>'
            f'<w:insideH w:val="single" w:sz="4" w:color="auto"/>'
            f'<w:insideV w:val="single" w:sz="4" w:color="auto"/>'
            f'</w:tblBorders></w:tblPr><w:tblGrid>{grid}</w:tblGrid>'
            + "".join(trs) + "</w:tbl>")


def write_docx(path, title=None, paragraphs=None, tables=None, summary=None):
    """
    生成 Word 报告。优先 python-docx（若安装），否则标准库生成最小 OOXML（Word/WPS 可打开）。
    paragraphs: [str] 正文段落；summary: 结论段（加粗）。
    tables: 自适应两种形态——
      [rows, rows, ...]  多张表（rows = [[cell,...], ...]，首行表头）
      [cell, cell, ...]  一张表（元素直接是单元格标量）
      例：tables=[["h1","h2"],["a","b"]] 会生成一张两行表。
    """
    path = str(path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    paragraphs = paragraphs or []
    tables = tables or []
    # 形态自适应：tables[0][0] 仍是列表 → 多表；否则整体视为一张表
    if tables and isinstance(tables[0], list) and tables[0] and isinstance(tables[0][0], (list, tuple)):
        all_tables = tables
    elif tables:
        all_tables = [tables]
    else:
        all_tables = []
    try:
        from docx import Document  # 可选增强
        doc = Document()
        if title:
            doc.add_heading(title, level=0)
        if summary:
            p = doc.add_paragraph()
            r = p.add_run(summary)
            r.bold = True
        for t in paragraphs:
            doc.add_paragraph(t)
        for rows in all_tables:
            t = doc.add_table(rows=len(rows), cols=len(rows[0]) if rows else 1)
            t.style = "Table Grid"
            for i, row in enumerate(rows):
                for j, cell in enumerate(row):
                    t.cell(i, j).text = str(cell)
        doc.save(path)
        return {"engine": "python-docx", "path": path}
    except ImportError:
        pass

    # 标准库裸 OOXML（最小可打开结构）
    body = []
    if title:
        body.append(_docx_paragraph(title, bold=True, size_half_pt=36, heading=True))
    if summary:
        body.append(_docx_paragraph(summary, bold=True))
    for t in paragraphs:
        body.append(_docx_paragraph(t))
    for rows in all_tables:
        body.append(_docx_table(rows))
        body.append(_docx_paragraph(""))
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:document xmlns:w="{W_NS}"><w:body>' + "".join(body) +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
        '</w:body></w:document>'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '</Relationships>'
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", doc_xml)
    return {"engine": "stdlib-ooxml", "path": path}


# --------------------------------------------------------------- 写出：HTML / MD

_HTML_TMPL = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
body {{ font-family: "Microsoft YaHei", sans-serif; margin: 40px auto; max-width: 900px; color: #222; line-height: 1.7; }}
h1 {{ border-bottom: 2px solid #2b6cb0; padding-bottom: 8px; }}
h2 {{ color: #2b6cb0; margin-top: 28px; }}
table {{ border-collapse: collapse; width: 100%; margin: 12px 0; }}
th, td {{ border: 1px solid #cbd5e0; padding: 6px 10px; text-align: left; }}
th {{ background: #edf2f7; }}
.summary {{ background: #fffbea; border-left: 4px solid #d69e2e; padding: 10px 14px; }}
.meta {{ color: #718096; font-size: 0.9em; }}
</style>
</head>
<body>
<h1>{title}</h1>
<p class="meta">生成时间：{ts}　流程：{flow}</p>
{body}
</body>
</html>
"""


def _html_body(sections):
    """sections: [{"heading": str|None, "text": str|None, "table_rows": rows|None, "summary": bool}]"""
    parts = []
    for sec in sections:
        if sec.get("heading"):
            parts.append(f"<h2>{_esc(sec['heading'])}</h2>")
        if sec.get("summary"):
            parts.append(f'<div class="summary">{_esc(sec["summary"])}</div>')
        if sec.get("text"):
            for line in str(sec["text"]).splitlines():
                if line.strip():
                    parts.append(f"<p>{_esc(line)}</p>")
        if sec.get("table_rows"):
            rows = sec["table_rows"]
            parts.append("<table>")
            for i, row in enumerate(rows):
                tag = "th" if i == 0 else "td"
                parts.append("<tr>" + "".join(f"<{tag}>{_esc(c)}</{tag}>" for c in row) + "</tr>")
            parts.append("</table>")
    return "\n".join(parts)


def write_html(path, title, sections, flow_name=""):
    """生成 HTML 报告（浏览器直接打开）。"""
    path = str(path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    html = _HTML_TMPL.format(
        title=_esc(title), ts=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        flow=_esc(flow_name), body=_html_body(sections))
    with io.open(path, "w", encoding="utf-8") as f:
        f.write(html)
    return {"path": path}


def write_md(path, title, sections):
    """生成 Markdown 报告。"""
    path = str(path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    lines = [f"# {title}", ""]
    for sec in sections:
        if sec.get("heading"):
            lines += [f"## {sec['heading']}", ""]
        if sec.get("summary"):
            lines += [f"> **{sec['summary']}**", ""]
        if sec.get("text"):
            lines += [str(sec["text"]), ""]
        if sec.get("table_rows"):
            rows = sec["table_rows"]
            if rows:
                lines.append("| " + " | ".join(str(c) for c in rows[0]) + " |")
                lines.append("|" + "---|" * len(rows[0]))
                for row in rows[1:]:
                    lines.append("| " + " | ".join(str(c) for c in row) + " |")
                lines.append("")
    with io.open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return {"path": path}


# --------------------------------------------------------------- 规则解析

def parse_rules(path):
    """
    把规则文档解析成条目列表 [{"raw": 行文本}]。
    支持 .md（列表行/表格行/普通行）、.txt、.docx（段落+表格单元格）、.html（文本行）。
    跳过空行与明显标题装饰；由分析函数自行做进一步的结构化。
    """
    path = str(path)
    ext = os.path.splitext(path)[1].lower()
    lines = []
    if ext == ".docx":
        d = read_docx(path)
        for p in d["paragraphs"]:
            lines.append(p)
        for tb in d["tables"]:
            for row in tb:
                lines.append(" ｜ ".join(row))
    elif ext in (".html", ".htm"):
        d = read_html(path)
        lines = d["text"].splitlines()
    elif ext == ".csv":
        for row in read_csv(path):
            lines.append(" ｜ ".join(row))
    else:  # .md / .txt
        lines = _read_text_auto(path).splitlines()

    rules = []
    for ln in lines:
        if ln.strip().startswith("#"):  # 跳过标题行（md/txt 标题不作为规则条目）
            continue
        s = ln.strip().lstrip("#").strip()
        if not s:
            continue
        s = s.lstrip("-*•").strip()
        s = re.sub(r"^\d+[.、)）]\s*", "", s)  # 去列表序号
        if not s or s.startswith(("---", "===", "![")):
            continue
        rules.append({"raw": s})
    return rules


# --------------------------------------------------------------- 读取：Excel

def read_xlsx(path, sheet=None):
    """
    读取 .xlsx（zip + XML 标准库解析，零依赖）。
    支持 sharedStrings 与 inlineStr 两种文本存储；数字自动转 int/float；
    日期单元格返回原始序列值（如需换算请用 datetime(1899,12,30)+timedelta(days=值)）。
    返回 {sheets: {表名: rows}, text: 第一个表的文本, tables: [rows, ...]}。
    sheet 参数可指定工作表名（默认取第一个）。
    """
    path = str(path)
    NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        shared = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in sroot.findall(f"{{{NS_MAIN}}}si"):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{NS_MAIN}}}t")))
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {r.get("Id"): r.get("Target") for r in rels}
        sheets = {}
        for sh in wb.find(f"{{{NS_MAIN}}}sheets"):
            name = sh.get("name") or f"sheet{len(sheets) + 1}"
            target = rel_map.get(sh.get(f"{{{NS_REL}}}id"), "")
            if not target:
                continue
            fp = target.lstrip("/") if target.startswith("/") else "xl/" + target
            if fp not in names:  # 部分生成器用 xl/ 前缀的绝对路径变体
                fp = fp.replace("xl/xl/", "xl/")
            if fp not in names:
                continue
            sroot = ET.fromstring(z.read(fp))
            rows = []
            for row in sroot.iter(f"{{{NS_MAIN}}}row"):
                cells = []
                for c in row.findall(f"{{{NS_MAIN}}}c"):
                    t = c.get("t")
                    v = c.find(f"{{{NS_MAIN}}}v")
                    if t == "inlineStr":
                        is_el = c.find(f"{{{NS_MAIN}}}is")
                        val = "".join(x.text or "" for x in is_el.iter(f"{{{NS_MAIN}}}t")) if is_el is not None else ""
                    elif v is None or v.text is None:
                        val = ""
                    elif t == "s":
                        idx = int(v.text)
                        val = shared[idx] if idx < len(shared) else ""
                    else:
                        num = v.text
                        try:
                            val = float(num) if ("." in num or "e" in num.lower()) else int(num)
                        except ValueError:
                            val = num
                    cells.append(val)
                if any(str(c).strip() for c in cells):
                    rows.append(cells)
            sheets[name] = rows
    chosen = sheets.get(sheet) if sheet else (next(iter(sheets.values())) if sheets else [])
    if sheet and sheet in sheets and chosen is None:
        chosen = []
    text = "\n".join(" ｜ ".join(str(c) for c in row) for row in (chosen or []))
    return {"sheets": sheets, "text": text, "tables": [chosen] if chosen else []}


def read_pdf(path):
    """读取 PDF 文本（按页）。依赖 pypdf（可选安装：pip install pypdf）。"""
    try:
        from pypdf import PdfReader
    except ImportError:
        raise RuntimeError("读取 PDF 需要安装 pypdf：pip install pypdf（当前环境未安装）")
    reader = PdfReader(str(path))
    pages = [(page.extract_text() or "") for page in reader.pages]
    return {"pages": pages, "text": "\n\n".join(pages), "page_count": len(pages)}


def read_json(path):
    with io.open(str(path), "r", encoding="utf-8") as f:
        return json.load(f)


def write_json(path, obj):
    path = str(path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with io.open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    return {"path": path}
