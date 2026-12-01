# -*- coding: utf-8 -*-
"""
run_capture.py — 固化流程执行器：按工作空间 capture.json 的步骤编排复现执行

步骤类型（action）:
  goto / click / extract / save   浏览器步骤（惰性启动：首个需要页面的步骤才启动浏览器）
  analyze                         分析步骤：调用工作空间 analyze.py 中的函数
                                  script = "analyze.py:函数名"，函数签名 fn(ctx) -> dict|list|str|None
                                  ctx 字段：workspace / output_dir / date / downloads / extracts /
                                  analyses / get_page() / fmt
                                  返回 dict|list 时写入 runs/analysis-<日期>-step<no>.json

wait 字段（兼容两种格式）:
  字符串: "load" / "domcontentloaded" / "networkidle" / "url包含 X"
  结构化: {"type": "wait_until"|"url_contains"|"none", "value": ...}   ← 新流程建议用这种

规则（与 SKILL.md 一致）:
- 定位步骤按 locate 链依次尝试: selector → fallbacks → xpath（Playwright 选择器引擎语法）
- action=click 且 expect_download=true 时捕获下载事件，文件落地 output/<今天>/，重名追加时间戳永不覆盖
- 失败即停: 定位全部失败、成功判定未满足或分析函数抛异常 → 报告卡在哪一步 + 退出码 1
- 纯分析流程（无浏览器步骤）不需要 Playwright 环境

用法:
  python run_capture.py <flow ID 或工作空间绝对路径> [--headless true|false]
"""
import argparse
import datetime
import importlib.util
import json
import os
import pathlib
import re
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

# 工作区根 = 本脚本所在 tools/ 的上一级（可移植：随文件夹搬走自动适应）；FLOWCTL_ROOT 可覆盖
ROOT = pathlib.Path(os.environ.get("FLOWCTL_ROOT") or pathlib.Path(__file__).resolve().parent.parent)
WF_DIR = ROOT / "workflows"
VALID_WAITS = ("load", "domcontentloaded", "networkidle", "commit")

# 超时常量集中管理（毫秒/秒，视用途）
TIMEOUTS = {
    "goto": 60_000,            # 页面加载
    "locate_main": 20_000,     # 主选择器定位
    "locate_fallback_min": 3_000,   # fallback 定位每级下限（预算递减）
    "click": 30_000,           # 点击动作
    "download": 300_000,       # 等待下载完成
    "url_wait": 20,            # URL 条件轮询（秒）
    "http": 60_000,            # http 步骤请求超时
}
DEFAULT_EXTRACT_LIMIT = 2000  # extract 文本截断默认值（可被 policy.extract_limit / step.extract_limit 覆盖）

sys.path.insert(0, str(ROOT / "tools"))
import flowfmt as _fmt  # noqa: E402  多格式读写工具库（docx/html/md/csv 与报告生成）


def find_workspace(arg):
    p = pathlib.Path(arg)
    if p.is_absolute() and p.exists():
        return p
    for d in sorted(WF_DIR.iterdir()):
        if d.is_dir() and d.name.startswith(arg + "-"):
            return d
    raise SystemExit(f"找不到工作空间: {arg}")


def locate_chain(step):
    loc = step.get("locate") or {}
    chain = []
    if loc.get("selector"):
        chain.append(("selector", loc["selector"]))
    for f in loc.get("fallbacks") or []:
        chain.append(("fallback", f))
    if loc.get("xpath"):
        chain.append(("xpath", loc["xpath"]))
    return chain


def try_locate(page, step, timeout_ms):
    """按链依次尝试定位，返回 (kind, expr, locator)；全失败返回 None。
    超时预算递减：主选择器用足 timeout_ms，fallback 每级减半（下限 3s），避免整链失败耗时过长。"""
    chain = locate_chain(step)
    for i, (kind, expr) in enumerate(chain):
        budget = max(3000, int(timeout_ms / (2 ** i))) if i > 0 else timeout_ms
        try:
            loc = page.locator(expr)
            if loc.count() == 0:
                continue
            first = loc.first
            first.wait_for(state="visible", timeout=budget)
            return kind, expr, first
        except Exception:
            continue
    return None


def _sanitize_filename(name):
    """清洗远程提供的下载文件名：去路径成分与 Windows 非法字符，防目录逃逸。"""
    name = os.path.basename(str(name).replace("\\", "/")).strip()
    name = re.sub(r'[\\/:*?"<>|\r\n]', "_", name).strip(". ")
    return name or "download.bin"


def save_download(dl, ws):
    fname = _sanitize_filename(dl.suggested_filename or "download.bin")
    dest_dir = ws / "output" / datetime.date.today().isoformat()
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / fname
    if dest.exists():  # 重名追加时间戳，永不覆盖
        dest = dest_dir / f"{dest.stem}-{time.strftime('%H%M%S')}{dest.suffix}"
    dl.save_as(str(dest))
    return dest


_analyze_cache = {}


def load_analyze(ws, fname):
    """按文件路径加载分析脚本模块（进程内缓存，多步骤共用同一模块）。
    安全：fname 必须解析到工作空间内的 .py 文件，防止 capture.json 被篡改后加载任意脚本。"""
    mod_path = (ws / fname).resolve()
    ws_root = ws.resolve()
    if mod_path.parent != ws_root or mod_path.suffix != ".py":
        raise RuntimeError(f"分析脚本路径非法（必须位于工作空间根且为 .py）: {fname}")
    key = str(mod_path)
    if not mod_path.exists():
        raise RuntimeError(f"分析脚本不存在: {fname}（应位于工作空间根）")
    if key not in _analyze_cache:
        spec = importlib.util.spec_from_file_location(f"flow_analyze_{len(_analyze_cache)}", key)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _analyze_cache[key] = mod
    return _analyze_cache[key]


def summarize_result(result):
    if result is None:
        return "（无返回）"
    if isinstance(result, (dict, list)):
        s = json.dumps(result, ensure_ascii=False)
    else:
        s = str(result)
    return s[:500]


def parse_wait(step):
    """解析 wait 字段，兼容两种格式：
    旧（字符串）: "load" / "domcontentloaded" / "url包含 X"
    新（结构化）: {"type": "wait_until"|"url_contains"|"none", "value": ...}
    统一返回 {"type": ..., "value": ...}。"""
    w = step.get("wait")
    if isinstance(w, dict):
        return {"type": w.get("type") or "none", "value": w.get("value")}
    if w in VALID_WAITS:
        return {"type": "wait_until", "value": w}
    if isinstance(w, str) and w.startswith("url包含"):
        return {"type": "url_contains", "value": w.replace("url包含", "").strip()}
    return {"type": "wait_until", "value": "load"}


def extract_limit_for(runner, step):
    """extract 截断长度：步骤级 extract_limit > 全局 policy.extract_limit > 默认 2000。"""
    if step.get("extract_limit"):
        return int(step["extract_limit"])
    policy = getattr(runner, "policy", {}) or {}
    return int(policy.get("extract_limit") or DEFAULT_EXTRACT_LIMIT)


class Runner:
    """执行上下文：惰性启动浏览器；累积 downloads / extracts 供分析步骤使用。"""

    def __init__(self, ws, headless, cap=None):
        self.ws = ws
        self.headless = headless
        self.cap = cap or {}
        self.policy = self.cap.get("policy") or {}
        self._pw = self._browser = self._ctx = self._page = None
        self.today = datetime.date.today().isoformat()
        self.downloads = []   # [{file, size, step_no}]
        self.extracts = {}    # {"步骤no": 提取文本}
        self.analyses = {}    # {"步骤no": 分析函数返回值}
        self.responses = {}   # {"步骤no": http 步骤响应（已解析 JSON）}

    def page(self):
        if self._page is None:
            from playwright.sync_api import sync_playwright
            self._pw = sync_playwright().start()
            self._browser = self._pw.chromium.launch(headless=self.headless)
            self._ctx = self._browser.new_context(
                accept_downloads=True, viewport={"width": 1366, "height": 900})
            self._page = self._ctx.new_page()
        return self._page

    def ctx(self):
        return {
            "workspace": self.ws,
            "output_dir": self.ws / "output" / self.today,
            "date": self.today,
            "downloads": self.downloads,
            "extracts": self.extracts,
            "analyses": self.analyses,   # {"步骤no": 分析结果}，供后续分析步骤引用
            "responses": self.responses, # {"步骤no": http 步骤响应 JSON}，供分析步骤使用
            "get_page": self.page,   # 分析函数需要操作页面时调用 ctx["get_page"]()
            "fmt": _fmt,   # 多格式读写工具库（docx/html/md/csv 读取与 HTML/Word/MD 报告生成）
        }

    def close(self):
        for closer in (lambda: self._ctx.close(), lambda: self._browser.close(),
                       lambda: self._pw.stop()):
            try:
                closer()
            except Exception:
                pass


def _wait_url_contains(page, expect):
    """轮询等待 URL 包含指定片段（TIMEOUTS.url_wait 秒），未满足抛错。"""
    deadline = time.time() + TIMEOUTS["url_wait"]
    while expect not in page.url and time.time() < deadline:
        page.wait_for_timeout(300)
    if expect not in page.url:
        raise RuntimeError(f"等待条件未满足: URL 应包含「{expect}」（当前 {page.url}）")


def prompt_manual(step, err):
    """人工介入：提示用户在可见浏览器中手动操作，回车后追加一次尝试。
    仅在交互终端（TTY）等待；管道/脚本环境直接返回 False 按失败处理。"""
    print(f"⚠ 步骤{step.get('no')}「{step.get('title')}」自动执行失败：{str(err)[:200]}", flush=True)
    if not sys.stdin or not sys.stdin.isatty():
        print("  （当前为非交互环境，无法等待人工介入；请在真实终端执行本流程，或去掉 manual_on）", flush=True)
        return False
    print("  此步骤开启了人工介入（manual_on）：请在打开的浏览器窗口中手动完成相应操作，", flush=True)
    print("  完成后回到此处按回车，将自动重试一次。", flush=True)
    try:
        input()
        return True
    except EOFError:
        print("  （输入流关闭，无法等待人工介入，按失败处理）", flush=True)
        return False


def run_step(runner, step):
    """单步执行外壳：重试循环（retries/retry_interval，网络类步骤）+ 人工介入通道（manual_on）。"""
    no, title, action = step.get("no"), step.get("title"), step["action"]
    res = {"no": no, "title": title, "action": action, "ok": False}
    t0 = time.time()
    max_attempts = 1
    if action in ("goto", "click", "extract", "http"):   # 网络类步骤可配置自动重试
        max_attempts = max(1, int(step.get("retries") or 0) + 1)
    attempt = 0
    manual_used = False
    while True:
        try:
            _run_action(runner, step, res)
            res["ok"] = True
            break
        except Exception as e:
            attempt += 1
            if attempt < max_attempts:
                interval = float(step.get("retry_interval") or 5)
                print(f"  ↻ 步骤{no} 第 {attempt} 次尝试失败（{str(e)[:120]}），{interval}s 后重试…", flush=True)
                time.sleep(interval)
                continue
            # 重试耗尽 → 人工介入通道（仅浏览器步骤且开启 manual_on，且未用过）
            if step.get("manual_on") and action in ("goto", "click", "extract") and not manual_used:
                if prompt_manual(step, e):
                    manual_used = True
                    continue
            res["error"] = str(e)[:600]
            break
    res["ms"] = int((time.time() - t0) * 1000)
    return res


def _run_action(runner, step, res):
    """动作主体：按 action 类型执行，异常向上抛出由 run_step 的重试/人工通道处理。"""
    no, action = step.get("no"), step["action"]
    ws = runner.ws
    if action == "goto":
        page = runner.page()
        pw = parse_wait(step)
        wait_until = pw["value"] if pw["type"] == "wait_until" and pw["value"] in VALID_WAITS else "load"
        page.goto(step["url"], wait_until=wait_until, timeout=TIMEOUTS["goto"])
        res["url"] = page.url
        if locate_chain(step):
            hit = try_locate(page, step, TIMEOUTS["locate_main"])
            if not hit:
                raise RuntimeError("成功判定失败：页面未出现预期元素")
            res["located"] = f"{hit[0]}:{hit[1]}"
        if pw["type"] == "url_contains":
            _wait_url_contains(page, pw["value"])
        res["url"] = page.url

    elif action == "click":
        page = runner.page()
        hit = try_locate(page, step, TIMEOUTS["locate_main"])
        if not hit:
            raise RuntimeError("全部定位失败: " + json.dumps(locate_chain(step), ensure_ascii=False))
        kind, expr, loc = hit
        res["located"] = f"{kind}:{expr}"
        if step.get("expect_download"):
            with page.expect_download(timeout=TIMEOUTS["download"]) as dl_info:
                loc.click(timeout=TIMEOUTS["click"])
            dest = save_download(dl_info.value, ws)
            size = dest.stat().st_size
            runner.downloads.append({"file": str(dest), "size": size, "step_no": no})
            res["download"] = {"file": str(dest), "size": size}
            if size <= 0:
                raise RuntimeError("下载文件大小为 0")
        else:
            loc.click(timeout=TIMEOUTS["click"])
        pw = parse_wait(step)
        if pw["type"] == "url_contains":
            _wait_url_contains(page, pw["value"])
        res["url"] = page.url

    elif action == "extract":
        page = runner.page()
        hit = try_locate(page, step, TIMEOUTS["locate_main"])
        if not hit:
            raise RuntimeError("全部定位失败")
        res["located"] = f"{hit[0]}:{hit[1]}"
        limit = extract_limit_for(runner, step)
        text = hit[2].inner_text()[:limit]
        runner.extracts[str(no)] = text
        res["text"] = text

    elif action == "analyze":
        spec = step.get("script") or ""
        if ":" not in spec:
            raise RuntimeError("analyze 步骤缺 script 字段（格式: analyze.py:函数名）")
        fname, func_name = spec.split(":", 1)
        fn = getattr(load_analyze(ws, fname), func_name, None)
        if fn is None:
            raise RuntimeError(f"{fname} 中找不到函数 {func_name}")
        result = fn(runner.ctx())
        runner.analyses[str(no)] = result
        res["analyze"] = summarize_result(result)
        if isinstance(result, (dict, list)):
            out_dir = ws / "runs"
            out_dir.mkdir(exist_ok=True)
            out = out_dir / f"analysis-{runner.today}-step{no}.json"
            out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            res["analysis_file"] = str(out)

    elif action == "http":
        import urllib.request
        method = (step.get("method") or "GET").upper()
        url = step["url"]
        headers = dict(step.get("headers") or {})
        body = step.get("body")
        data = None
        if isinstance(body, (dict, list)):
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers.setdefault("Content-Type", "application/json")
        elif body:
            data = str(body).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=TIMEOUTS["http"] / 1000) as resp:
            status = getattr(resp, "status", None) or resp.getcode()
            raw = resp.read().decode("utf-8", errors="replace")
        res["http_status"] = status
        parsed = None
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = None
        if parsed is not None:
            runner.responses[str(no)] = parsed
        save_as = step.get("save_json")
        if save_as and parsed is not None:
            dest = ws / "output" / runner.today / _sanitize_filename(save_as)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
            res["saved"] = str(dest)
            if dest.stat().st_size <= 0:
                raise RuntimeError("HTTP 响应归档文件为空")
        if not (200 <= status < 300):
            raise RuntimeError(f"HTTP {status}（非 2xx）")

    elif action == "save":
        pass  # 本地归档校验由 expect_download / http 的 save_json 阶段完成

    else:
        raise RuntimeError(f"未知 action: {action}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("target")
    ap.add_argument("--headless", default="true")
    a = ap.parse_args()

    ws = find_workspace(a.target)
    cap = json.loads((ws / "capture.json").read_text(encoding="utf-8"))
    headless = a.headless.lower() != "false"
    # 人工介入步骤需要可见浏览器（无头模式下用户无法手动操作）
    if headless and any(s.get("manual_on") for s in cap.get("steps", [])):
        headless = False
        print("ℹ 本流程包含人工介入步骤（manual_on），已自动切换为可见浏览器模式", flush=True)
    runner = Runner(ws, headless, cap)

    results = []
    try:
        for step in cap.get("steps", []):
            r = run_step(runner, step)
            results.append(r)
            mark = "OK " if r["ok"] else "FAIL"
            line = f"[{mark}] 步骤{r['no']} {r['title']} ({r['ms']}ms)"
            if r.get("located"):
                line += f"  定位={r['located']}"
            if r.get("download"):
                line += f"  下载={r['download']['file']} ({r['download']['size']} B)"
            if r.get("analyze"):
                line += f"  分析={r['analyze']}"
            if r.get("analysis_file"):
                line += f"  → {r['analysis_file']}"
            if not r["ok"]:
                line += f"  错误: {r.get('error')}"
            print(line, flush=True)
            if not r["ok"]:
                print(f"失败即停：卡在步骤 {r['no']}「{r['title']}」，错误已记录到 runs/latest.json", flush=True)
                break
    finally:
        runner.close()

    runs_dir = ws / "runs"
    runs_dir.mkdir(exist_ok=True)
    (runs_dir / "latest.json").write_text(
        json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    all_ok = bool(results) and all(r["ok"] for r in results)
    print("RESULT:", "ALL_OK" if all_ok else "FAILED")
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
