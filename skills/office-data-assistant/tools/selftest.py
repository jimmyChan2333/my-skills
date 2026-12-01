# -*- coding: utf-8 -*-
"""
selftest.py — 办公协助助手综合自测套件

用法:
  python tools/selftest.py                # 沙盒回归：元数据层 + 执行层(http/重试/manual) + 格式层（无浏览器依赖）
  python tools/selftest.py --with-browser # 附加真实浏览器链路（flowctl run WF-003，需网络与 Playwright）

覆盖矩阵:
  元数据层: init → snapshot(v1/v2) → switch → 候选修改+discard → backup --keep 裁剪 → runlog → doctor → 安全参数校验
  执行层:   http 步骤成功+归档 → 404 自动重试耗尽失败 → manual_on 非交互按失败处理 → last_run 写入
  格式层:   read_xlsx / write_docx+read_docx / write_html+read_html / write_md / read_csv / parse_rules / read_pdf 降级
"""
import http.server
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import zipfile

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(os.environ.get("FLOWCTL_ROOT") or pathlib.Path(__file__).resolve().parent.parent)
FLOWCTL = ROOT / "tools" / "flowctl.js"
sys.path.insert(0, str(ROOT / "tools"))

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), str(detail)[:120]))
    print(("PASS  " if ok else "FAIL  ") + name + (f"  | {str(detail)[:120]}" if detail else ""), flush=True)


def node(*args, expect=None):
    r = subprocess.run(["node", str(FLOWCTL), *args], capture_output=True, text=True,
                       encoding="utf-8", timeout=180, env={**os.environ})
    if expect is not None and r.returncode != expect:
        return r, False
    return r, r.returncode == 0


def selftest():
    import datetime
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="selftest-"))
    os.environ["FLOWCTL_ROOT"] = str(tmp)
    (tmp / "workflows").mkdir(parents=True)
    print(f"沙盒：{tmp}\n", flush=True)

    # ================= 元数据层 =================
    r, ok = node("init", "自测流程")
    check("init 创建草稿工作空间", ok and "WF-001" in r.stdout)

    ws = tmp / "workflows" / "WF-001-自测流程"
    cap = {"flow_id": "WF-001", "name": "自测流程", "policy": {"priority": ["css"]}, "steps": []}
    (ws / "capture.json").write_text(json.dumps(cap, ensure_ascii=False), encoding="utf-8")
    r, ok = node("snapshot", "WF-001", "-m", "首版", "--solidify")
    check("snapshot v1 固化", ok and "第1版" in r.stdout)

    (ws / "flow.md").write_text((ws / "flow.md").read_text(encoding="utf-8") + "\n<!-- v2 修改 -->\n", encoding="utf-8")
    r, ok = node("snapshot", "WF-001", "-m", "第二版")
    check("snapshot v2（候选确认后固化）", ok and "第2版" in r.stdout)

    r, ok = node("switch", "WF-001", "v1")
    r2 = node("show", "WF-001")[0]
    check("switch 切换到 v1 生效", ok and "第1版" in r.stdout and "当前生效" in r2.stdout and "← 当前生效" in r2.stdout)
    node("switch", "WF-001", "v2")

    (ws / "flow.md").write_text("<!-- 候选修改：将被否决 -->", encoding="utf-8")
    r, ok = node("restore", "WF-001", "v2", "--discard")
    r2, _ = node("doctor")
    meta = json.loads((ws / "meta.json").read_text(encoding="utf-8"))
    check("restore --discard 丢弃候选修改且不进版本链", ok and len(meta["versions"]) == 2
          and "丢弃" in r.stdout)

    node("backup", "WF-001", "--label", "a")
    node("backup", "WF-001", "--label", "b")
    r, ok = node("backup", "WF-001", "--keep", "1", "--label", "c")
    n_backups = len(json.loads((tmp / "workflows" / "registry.json").read_text(encoding="utf-8"))["flows"]["WF-001"]["backups"])
    check("backup --keep 裁剪至 1 份", ok and n_backups == 1, f"当前 {n_backups} 份")

    r, ok = node("runlog", "WF-001", "--ok", "--note", "自测")
    check("runlog 台账追加", ok and "runs.md" in r.stdout or "已记录" in r.stdout)

    r, ok = node("restore", "WF-001", "../../evil")
    check("安全：路径遍历版本参数被拒绝", r.returncode != 0 and "格式非法" in r.stderr)
    r, ok = node("restore", "WF-001", "C:/Windows")
    check("安全：绝对路径版本参数被拒绝", r.returncode != 0)

    r, ok = node("doctor")
    check("doctor 一致性全过（警告不算失败）", r.returncode == 0 and "✗ 发现" not in r.stdout)

    # ================= 执行层（http / 重试 / manual 非交互）=================
    port = 8767

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/data.json":
                body = json.dumps({"city": "广州", "price": 32503}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_error(404)

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    # 流程 A：http 成功 + manual 非交互（失败即停于 manual 步骤）
    node("init", "HTTP自测")
    ws2 = next(d for d in (tmp / "workflows").iterdir() if d.name.endswith("HTTP自测"))
    fid2 = ws2.name[:6]
    cap2 = {"flow_id": "WF-001", "name": "HTTP自测", "policy": {"priority": ["css"]}, "steps": [
        {"no": 1, "title": "GET 成功", "action": "http", "method": "GET",
         "url": f"http://127.0.0.1:{port}/data.json", "save_json": "接口数据.json"},
        {"no": 2, "title": "manual 非交互", "action": "extract", "manual_on": True,
         "locate": {"selector": "css=#nonexistent"}},
    ]}
    (ws2 / "capture.json").write_text(json.dumps(cap2, ensure_ascii=False), encoding="utf-8")
    node("snapshot", fid2, "-m", "自测", "--solidify")

    # 非交互环境（stdin 管道）下 manual 步骤按失败处理
    run = subprocess.run(["node", str(FLOWCTL), "run", fid2], capture_output=True,
                         text=True, encoding="utf-8", timeout=300, env={**os.environ},
                         stdin=subprocess.DEVNULL)
    out = run.stdout + run.stderr
    check("http 步骤成功且响应归档", (ws2 / "output" / datetime.date.today().isoformat() / "接口数据.json").exists())
    check("manual_on 非交互按失败处理（不挂起）", "无法等待人工介入" in out and "卡在步骤 2" in out)
    reg2 = json.loads((tmp / "workflows" / "registry.json").read_text(encoding="utf-8"))
    check("last_run 写入总表", reg2["flows"][fid2].get("last_run", {}).get("ok") is False)
    check("失败自动记台账", "❌ 失败" in (ws2 / "runs.md").read_text(encoding="utf-8"))

    # 流程 B：404 自动重试耗尽（失败即停于重试步骤）
    node("init", "重试自测")
    ws3 = next(d for d in (tmp / "workflows").iterdir() if d.name.endswith("重试自测"))
    fid3 = ws3.name[:6]
    cap3 = {"flow_id": "WF-002", "name": "重试自测", "policy": {"priority": ["css"]}, "steps": [
        {"no": 1, "title": "GET 404 重试耗尽", "action": "http", "method": "GET",
         "url": f"http://127.0.0.1:{port}/missing", "retries": 1, "retry_interval": 1},
    ]}
    (ws3 / "capture.json").write_text(json.dumps(cap3, ensure_ascii=False), encoding="utf-8")
    node("snapshot", fid3, "-m", "自测", "--solidify")
    run = subprocess.run(["node", str(FLOWCTL), "run", fid3], capture_output=True,
                         text=True, encoding="utf-8", timeout=300, env={**os.environ},
                         stdin=subprocess.DEVNULL)
    out = run.stdout + run.stderr
    check("重试配置生效（404 自动重试一次后失败）", "第 1 次尝试失败" in out and "卡在步骤 1" in out)

    # ================= 格式层 =================
    import flowfmt
    d = tmp / "fmttest"
    d.mkdir(parents=True, exist_ok=True)

    # xlsx（手写最小结构）
    CT = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
    RELS = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
    WB = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
    WBRELS = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
              '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
              '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>')
    SST = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
           '<si><t>名称</t></si><si><t>广州</t></si></sst>')
    SHEET = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
             '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>32503</v></c></row>'
             '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>29.9</v></c></row>'
             '<row r="3"><c r="A3" t="inlineStr"><is><t>深圳</t></is></c><c r="B3"><v>70.2</v></c></row>'
             '</sheetData></worksheet>')
    xlsx = d / "t.xlsx"
    with zipfile.ZipFile(xlsx, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CT)
        z.writestr("_rels/.rels", RELS)
        z.writestr("xl/workbook.xml", WB)
        z.writestr("xl/_rels/workbook.xml.rels", WBRELS)
        z.writestr("xl/sharedStrings.xml", SST)
        z.writestr("xl/worksheets/sheet1.xml", SHEET)
    r = flowfmt.read_xlsx(xlsx)
    check("read_xlsx 零依赖解析（sharedStrings/数字/inlineStr）",
          r["tables"][0][0] == ["名称", 32503] and r["tables"][0][2] == ["深圳", 70.2])

    # docx 写+读
    docx_path = d / "t.docx"
    flowfmt.write_docx(docx_path, title="测试报告", summary="摘要结论", paragraphs=["第一段"], tables=[["h1", "h2"], ["a", "b"]])
    r = flowfmt.read_docx(docx_path)
    check("write_docx → read_docx 闭环（段落+表格）",
          "测试报告" in "\n".join(r["paragraphs"]) and r["tables"] and r["tables"][0][0] == ["h1", "h2"])

    # html 写+读
    html_path = d / "t.html"
    flowfmt.write_html(html_path, "HTML 报告", [{"heading": "小节", "summary": "要点", "table_rows": [["列1", "列2"], ["v1", "v2"]]}])
    r = flowfmt.read_html(html_path)
    check("write_html → read_html 闭环（文本+表格）", "要点" in r["text"] and r["tables"] and r["tables"][0][1] == ["v1", "v2"])

    # md 写+读
    md_path = d / "t.md"
    flowfmt.write_md(md_path, "MD 报告", [{"heading": "小节", "text": "内容", "table_rows": [["a", "b"], ["1", "2"]]}])
    r = flowfmt.read_md(md_path)
    check("write_md → read_md 闭环（含管道表格）", "MD 报告" in r["text"] and r["tables"][0] == [["a", "b"], ["1", "2"]])

    # csv 读
    csv_path = d / "t.csv"
    csv_path.write_text("名,值\n甲,1\n乙,2\n", encoding="utf-8")
    r = flowfmt.read_csv(csv_path)
    check("read_csv（utf-8）", r == [["名", "值"], ["甲", "1"], ["乙", "2"]])

    # 规则解析
    rules_path = d / "rules.md"
    rules_path.write_text("# 规则\n1. 环比降超 5% 预警\n2. 销售额低于 50 万未达标\n", encoding="utf-8")
    r = flowfmt.parse_rules(rules_path)
    check("parse_rules 条目解析（去序号/标题）", len(r) == 2 and "预警" in r[0]["raw"])

    # pdf 降级路径（未装 pypdf 时给出清晰指引）
    try:
        flowfmt.read_pdf(d / "t.pdf")
        pdf_ok = True  # 环境装了 pypdf 也算通过（能读即能力存在）
    except RuntimeError as e:
        pdf_ok = "pip install pypdf" in str(e)
    except Exception:
        pdf_ok = False
    check("read_pdf 缺依赖时给出安装指引（降级路径）", pdf_ok)

    srv.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)


def browser_test():
    r = subprocess.run(["node", str(FLOWCTL), "run", "WF-003"], capture_output=True,
                       text=True, encoding="utf-8", timeout=600,
                       env={**os.environ}, stdin=subprocess.DEVNULL)
    check("浏览器链路：flowctl run WF-003 全流程", r.returncode == 0 and "RESULT: ALL_OK" in r.stdout and "✅ 全部成功" in r.stdout)


def main():
    print(f"=== 办公协助助手 自测套件（{ROOT}）===\n")
    selftest()
    if "--with-browser" in sys.argv:
        print("\n=== 附加：真实浏览器链路 ===")
        browser_test()
    fails = [n for n, ok, _ in results if not ok]
    print(f"\n========== 测试汇总：{len(results) - len(fails)}/{len(results)} 通过 ==========")
    if fails:
        for n in fails:
            print(f"  ✗ {n}")
        sys.exit(1)
    print("ALL_TESTS_PASSED")


if __name__ == "__main__":
    main()
