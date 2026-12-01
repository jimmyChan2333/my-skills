import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CACHE_ROOT, safeStem } from "./context.js";

/* ───────────── issues-add：语义问题 JSONL → 报告数据.json ───────────── */

export function shortJsonError(err) {
  const msg = String(err?.message || err).split("\n")[0];
  return msg.length > 160 ? `${msg.slice(0, 160)}…` : msg;
}

/**
 * 全角引号结构修复（历史事故升级版）：
 * LLM 输出 JSONL 时偶发把「结构引号」写成全角（“”„‟）。旧的全局替换
 * t.replace(/[“”]/g,'"') 会把「值内容里复制原文的中文引号」也换成 ASCII "，
 * 造成字符串提前闭合 → 二次 parse 失败。本函数逐字符扫描，靠 inString 状态
 * 与「后继 token」前瞻，只把结构位的全角引号转 ASCII：
 *   · 结构位（串外）的全角/ASCII 双引号 → 字符串开始，写 ASCII "
 *   · 串内引号：其后为空/,/}/]/: → 结构结束，写 ASCII "；
 *     其后为空白+引号/结构符的逗号 → 结构结束；
 *     其余（后面还是普通文字，即原文里的引号）→ 值内容：中文引号原样保留，
 *     ASCII " 转义为 \"。
 * 仅当标准 JSON.parse 失败且该行含全角引号时调用；调用方仍保留全局替换兜底。
 */
export function repairFullwidthStringQuotes(t) {
  const FULL_DOUBLE = /[“”„‟]/;
  const STRUCT_NEXT = /["“”„‟{}\[\]]/;
  let out = "";
  let i = 0;
  let inString = false;
  const n = t.length;
  while (i < n) {
    const ch = t[i];
    if (!inString) {
      if (ch === '"' || FULL_DOUBLE.test(ch)) {
        out += '"';
        inString = true;
      } else {
        out += ch;
      }
      i += 1;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      if (i + 1 < n) {
        out += t[i + 1];
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === '"' || FULL_DOUBLE.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(t[j])) j += 1;
      const next = j < n ? t[j] : "";
      let isStructEnd = false;
      if (next === "" || next === "}" || next === "]" || next === ":") {
        isStructEnd = true;
      } else if (next === ",") {
        let k = j + 1;
        while (k < n && /\s/.test(t[k])) k += 1;
        const after = k < n ? t[k] : "";
        isStructEnd = STRUCT_NEXT.test(after);
      }
      if (isStructEnd) {
        out += '"';
        inString = false;
      } else if (ch === '"') {
        out += '\\"'; // 值内 ASCII 双引号必须转义
      } else {
        out += ch; // 值内中文引号原样保留（合法 UTF-8）
      }
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 逐行解析语义问题 JSONL。校验失败只记行号与原因，绝不回显整行/文件内容，
 * 避免把大文件读进 Agent 上下文（历史事故：中文引号当 JSON 分界符 + 全文读入 → 模型调用失败）。
 *
 * S9 加固：文件 20MB 上限；issue 字段白名单 + 逐字段 2000 字符截断；
 * 单文件条数上限。未知字段剔除（防止任意字段进入 xlsx/docx/批注渲染链）。
 */
export const ISSUE_FIELD_WHITELIST = [
  "dimension",
  "severity",
  "location",
  "original",
  "reason",
  "suggestion",
  "rule_id",
  "rule_title",
  "rule_detail",
  "sentence_id",
  "chunk_id",
  "section_path",
  "file",
  "sheet",
  "row",
];
export const ISSUE_FIELD_MAX = 2000;
export const ISSUES_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const ISSUES_MAX_ENTRIES = 5000;

export function sanitizeIssue(obj, at, warnings) {
  const out = {};
  for (const key of ISSUE_FIELD_WHITELIST) {
    if (obj[key] == null) continue;
    let v = key === "section_path" && Array.isArray(obj[key])
      ? obj[key].map((x) => String(x).slice(0, ISSUE_FIELD_MAX))
      : String(obj[key]);
    if (v.length > ISSUE_FIELD_MAX) {
      warnings.push(`${at}：字段 ${key} 超长（${v.length} > ${ISSUE_FIELD_MAX}），已截断`);
      v = v.slice(0, ISSUE_FIELD_MAX);
    }
    out[key] = v;
  }
  const dropped = Object.keys(obj).filter((k) => !ISSUE_FIELD_WHITELIST.includes(k));
  if (dropped.length) {
    warnings.push(`${at}：未知字段已忽略（${dropped.join("、")}）`);
  }
  return out;
}

export function parseIssuesJsonl(filePath) {
  const st = fs.statSync(filePath);
  if (st.size > ISSUES_FILE_MAX_BYTES) {
    throw new Error(
      `JSONL 过大（${(st.size / 1048576).toFixed(1)}MB > ${ISSUES_FILE_MAX_BYTES / 1048576}MB），拒绝解析：${path.basename(filePath)}`,
    );
  }
  const text = fs.readFileSync(filePath, "utf-8");
  const name = path.basename(filePath);
  const entries = [];
  const errors = [];
  const warnings = [];
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const t = lines[idx].trim();
    if (!t) continue;
    const at = `${name} 第 ${idx + 1} 行`;
    let obj;
    try {
      obj = JSON.parse(t);
    } catch (err) {
      // 容错：LLM 输出 JSONL 时结构引号偶发全角。标准解析失败后依次尝试
      // ① 状态机修复（只转结构引号，值内中文引号原样保留）② 全局替换兜底。
      // 仅当某候选能成功 parse 才采用，并 warn 提醒上游。
      const hasCjkQuote = /[“”„‟‘’]/.test(t);
      if (hasCjkQuote) {
        let fixed = null;
        let how = "";
        try {
          const candidate = repairFullwidthStringQuotes(t);
          JSON.parse(candidate);
          fixed = candidate;
          how = "结构引号全角→半角（值内中文引号已保留）";
        } catch {
          try {
            const candidate = t.replace(/[“”„‟]/g, '"').replace(/[‘’]/g, "'");
            JSON.parse(candidate);
            fixed = candidate;
            how = "全角引号全局替换（兜底；请人工复核值内引号）";
          } catch {
            // 两个候选都失败，落到下方统一报错
          }
        }
        if (fixed != null) {
          obj = JSON.parse(fixed);
          warnings.push(
            `${at}：${how}，已解析成功——请检查上游生成格式，JSON 结构引号必须用 ASCII "，内容里的中文引号原样保留、无需转义`,
          );
        } else {
          errors.push(
            `${at}：JSON 解析失败（${shortJsonError(err)}）；该行含中文引号且自动修复仍失败——结构引号必须用 ASCII \"，逗号/冒号须半角，值内 ASCII \" 须转义为 \\"`,
          );
          continue;
        }
      } else {
        errors.push(`${at}：JSON 解析失败（${shortJsonError(err)}）`);
        continue;
      }
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      errors.push(`${at}：须为 JSON 对象（每行一条 issue，不要包数组）`);
      continue;
    }
    if (obj.kind === "assumption") {
      const text = String(obj.text ?? obj.original ?? obj.reason ?? "").trim();
      if (!text) {
        errors.push(`${at}：assumption 缺 text`);
        continue;
      }
      entries.push({ kind: "assumption", text, source: String(obj.source || "").trim() });
      continue;
    }
    if (!String(obj.rule_id ?? "").trim()) {
      errors.push(`${at}：缺少 rule_id`);
      continue;
    }
    const original = obj.original != null ? String(obj.original).trim() : "";
    const reason = obj.reason != null ? String(obj.reason).trim() : "";
    if (!original && !reason) {
      errors.push(`${at}：original 与 reason 至少填一项`);
      continue;
    }
    if (!String(obj.dimension ?? "").trim()) {
      warnings.push(`${at}：缺 dimension（report 会按规则前缀归维）`);
    }
    entries.push(sanitizeIssue(obj, at, warnings));
    if (entries.length > ISSUES_MAX_ENTRIES) {
      errors.push(`条目超过上限 ${ISSUES_MAX_ENTRIES}，本文件其后内容不再解析`);
      break;
    }
  }
  return { entries, errors, warnings };
}

export function resolveIssuesCacheDir(opts) {
  if (opts.cacheDir) return path.resolve(opts.cacheDir);
  if (opts.stem) return path.join(DEFAULT_CACHE_ROOT, safeStem(opts.stem));
  return null;
}

export function migrateIssueStatuses(issues) {
  for (const it of issues || []) {
    if (!it.status) it.status = "open";
    if (!it.review_round) it.review_round = 1;
    if (!it.last_seen_sentence_id) it.last_seen_sentence_id = it.sentence_id || "";
    if (it.due_date == null) it.due_date = "";
    if (it.waive_reason == null) it.waive_reason = "";
  }
}
