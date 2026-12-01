/**
 * 稿件预处理 + 非模型审查内核：
 * 阶段A 整篇结构 → 阶段B 内置语言文字/表达 → 产出切块供 Cursor Skill 中的大模型续审。
 * script 不连接任何外部/本地 LLM API。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DocumentAuditor } from "./chunker.js";
import { parseDocx } from "../parse/docx.js";
import { loadRulesFromMarkdown } from "../rules/load_rules.js";
import { lintBuiltinKeywords } from "../rules/builtin_keywords.js";
import { lintLanguageLongSentence } from "../rules/language.js";
import { auditDocumentStructure } from "../rules/structure.js";
import { buildChunkPromptText } from "./chunk_prompt.js";
import { readZipBuffer } from "../_shared/docx_source.js";
import {
  normalizeDimension,
  normalizeSeverity,
  normalizeIssue,
  rebuildIssueStats,
} from "../report/report_normalize.js";

const SEVERITY_RANK = {
  严重: 0,
  一般: 1,
};

const DIM_RANK = {
  结构格式性: 0,
  制度合规性: 1,
  数据准确性: 2,
  语言文字: 3,
  表达规范性: 4,
};

function normalizeOriginal(text) {
  return String(text || "")
    .replace(/\s+/g, "")
    .replace(/[“”"'`]/g, "")
    .trim();
}

// 统一 SHA-256：仅用于去重键与缓存产物指纹（doc_hash/unit_hash/rule_version 不跨版本比较），
// SHA-1 无现实风险，但 sha256 成本相同且消除对弃用算法的依赖。截断长度保持 16 不变。
function sha256_16(data) {
  return crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
}

function originalHash(text) {
  return sha256_16(normalizeOriginal(text));
}

function issueKey(issue) {
  const original = issue.original || "";
  // 排版问题常无 sentence_id 与原文（如页边距左/右各一条）。
  // 仅按规则+原文生成键会把这类同规则问题误判为重复，故无原文时用位置与原因兜底。
  const fallback = original
    ? ""
    : JSON.stringify([issue.location || "", issue.reason || ""]);
  return [
    issue.rule_id || "",
    issue.sentence_id || "",
    originalHash(original),
    originalHash(fallback),
  ].join("|");
}

function isBuiltinRuleId(id) {
  return String(id || "").startsWith("BUILTIN_");
}

function isBusinessRuleId(id) {
  return /^(STRUCT|LANG|STYLE|RULE)_\d+$/i.test(String(id || ""));
}

function originalsOverlap(a, b) {
  const x = String(a || "").trim();
  const y = String(b || "").trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.includes(y) || y.includes(x)) return true;
  return x.slice(0, 40) === y.slice(0, 40);
}

/**
 * 去重：优先保留业务 ID；同 rule_id+原文重叠跨切块合并；同句上 BUILTIN 让位于业务。
 */
export function dedupeIssues(issues) {
  const sorted = [...(issues || [])].sort((a, b) => {
    const ap = isBusinessRuleId(a.rule_id) ? 0 : isBuiltinRuleId(a.rule_id) ? 2 : 1;
    const bp = isBusinessRuleId(b.rule_id) ? 0 : isBuiltinRuleId(b.rule_id) ? 2 : 1;
    if (ap !== bp) return ap - bp;
    return 0;
  });

  const out = [];
  // 索引替代 out.find() 全量扫描：key 每条只算一次，判重从 O(n²) 降到近 O(n)
  const byKey = new Map();
  const byRule = new Map();
  const bySentence = new Map();

  const index = (item, key, rid, sid) => {
    if (!byKey.has(key)) byKey.set(key, item);
    if (rid) {
      let group = byRule.get(rid);
      if (!group) byRule.set(rid, (group = []));
      group.push(item);
    }
    if (sid) {
      let group = bySentence.get(sid);
      if (!group) bySentence.set(sid, (group = []));
      group.push(item);
    }
  };

  for (const item of sorted) {
    const key = issueKey(item);
    const rid = String(item.rule_id || "");
    const sid = item.sentence_id || "";
    const original = item.original || "";

    // 排版问题以位置区分、自身不判重，但仍进入索引供后续条目按原语义比对
    if (/^LAYOUT_/.test(rid)) {
      out.push(item);
      index(item, key, rid, sid);
      continue;
    }

    // ① 完全同键
    let dup = byKey.has(key);
    // ② 跨切块：同规则 + 原文重叠
    if (!dup && rid) {
      const group = byRule.get(rid);
      if (group) {
        for (const x of group) {
          if (originalsOverlap(x.original, original)) {
            dup = true;
            break;
          }
        }
      }
    }
    // ③ 同句：业务规则优先 / 原文重叠
    if (!dup && sid) {
      const group = bySentence.get(sid);
      if (group) {
        for (const x of group) {
          if (isBusinessRuleId(x.rule_id) && isBuiltinRuleId(rid)) {
            if (originalsOverlap(x.original, original) || !original || !x.original) {
              dup = true;
              break;
            }
          } else if (originalsOverlap(x.original, original)) {
            dup = true;
            break;
          }
        }
      }
    }
    if (dup) continue;
    out.push(item);
    index(item, key, rid, sid);
  }
  return out;
}

export function sortIssues(issues) {
  return [...issues].sort((a, b) => {
    const sa = SEVERITY_RANK[a.severity] ?? 9;
    const sb = SEVERITY_RANK[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    const da = DIM_RANK[a.dimension] ?? 9;
    const db = DIM_RANK[b.dimension] ?? 9;
    if (da !== db) return da - db;
    const ia = Number(String(a.sentence_id || "S0").replace(/\D/g, "")) || 0;
    const ib = Number(String(b.sentence_id || "S0").replace(/\D/g, "")) || 0;
    return ia - ib;
  });
}

/* ───────────── 排版问题聚合（REQ-02）───────────── */

export function isLayoutIssue(issue) {
  return String(issue?.rule_id || "").startsWith("LAYOUT_");
}

/** 从位置串提取角色：`第1段 · 文档标题 · 「…」` → `文档标题`；`页面设置` 原样返回 */
export function extractLayoutRole(location) {
  const s = String(location || "").trim();
  if (!s) return "（未知角色）";
  if (!s.startsWith("第")) return s;
  const parts = s.split(" · ");
  return parts[1] || s;
}

/**
 * 排版问题按「角色 → 规则」聚合，供报告渲染（不合并 issues 本身，总数不变）。
 * @returns {Array<{role: string, rule_id: string, rule_label: string, count: number, sample_location: string, issues: object[]}>}
 */
export function groupLayoutIssues(issues) {
  const groups = new Map();
  for (const issue of issues || []) {
    if (!isLayoutIssue(issue)) continue;
    const role = extractLayoutRole(issue.location);
    const rid = String(issue.rule_id || "");
    const key = `${role}|${rid}`;
    if (!groups.has(key)) {
      groups.set(key, {
        role,
        rule_id: rid,
        rule_label: [rid, issue.rule_title].filter(Boolean).join(" "),
        count: 0,
        sample_location: issue.location || "",
        issues: [],
      });
    }
    const g = groups.get(key);
    g.count += 1;
    g.issues.push(issue);
  }
  return [...groups.values()].sort(
    (a, b) => b.count - a.count || a.role.localeCompare(b.role, "zh") || a.rule_id.localeCompare(b.rule_id),
  );
}

function buildLocation(issue) {
  const section = (issue.section_path || []).filter(Boolean).join(" > ");
  const parts = [];
  if (section) parts.push(section);
  else if (issue.location) parts.push(issue.location);
  else parts.push("（章节未识别，请用原文在 Word 中搜索）");
  if (issue.sentence_id) parts.push(`句子 ${issue.sentence_id}`);
  return parts.join(" · ");
}

/**
 * @param {object} issue
 * @param {Record<string, { severity?: string }>} [rulesById]
 */
function enrichIssue(issue, rulesById = {}) {
  const base = normalizeIssue(issue, rulesById);
  const location = base.location || buildLocation(base);
  return { ...base, location };
}

export { normalizeSeverity, normalizeDimension };

/**
 * 不再由引擎给出「通过/打回」类初步结论（缺审查人员严重度时无法判定）。
 * 保留字段供兼容；报告模板不展示「初步结论」。
 */
export function decideVerdict(issues) {
  const n = (issues || []).length;
  return {
    verdict: "",
    verdict_code: n ? "issues" : "none",
    summary: "",
  };
}

/**
 * 内置预检：关键词（来自 内置预检.md）+ 过长句算法
 * @param {object[]} chunks
 * @param {object[]} rules loadRulesFromMarkdown 结果
 */
export function collectBuiltinStyleIssues(chunks, rules = []) {
  const rulesById = Object.fromEntries(
    (rules || []).map((r) => [r.id, r]),
  );
  const issues = [];
  for (const chunk of chunks) {
    for (const sent of chunk.auditable_sentences || []) {
      const text = sent.text || "";
      for (const hit of lintBuiltinKeywords(text, rules)) {
        issues.push(
          enrichIssue(
            {
              sentence_id: sent.id || "",
              dimension: hit.category || "表达规范性",
              severity: "",
              original: hit.original,
              suggestion: hit.suggestion,
              reason: hit.reason,
              rule_id: hit.rule_id,
              rule_title: hit.rule_title,
              chunk_id: chunk.chunk_id,
              section_path: chunk.section_path || [],
              source: "builtin",
            },
            rulesById,
          ),
        );
      }
      for (const hit of lintLanguageLongSentence(text)) {
        issues.push(
          enrichIssue(
            {
              sentence_id: sent.id || "",
              dimension: "语言文字",
              severity: "",
              original: hit.original,
              suggestion: hit.suggestion,
              reason: hit.reason,
              rule_id: hit.rule_id,
              rule_title: hit.rule_title,
              chunk_id: chunk.chunk_id,
              section_path: chunk.section_path || [],
              source: "builtin",
            },
            rulesById,
          ),
        );
      }
    }
  }
  return issues;
}

/** 供 Cursor Skill 中的大模型逐块续审的文本包 */
export function buildAgentChunkPack(selected) {
  return selected.map((chunk, idx) => ({
    index: idx + 1,
    chunk_id: chunk.chunk_id,
    unit_mode: chunk.unit_mode || "unknown",
    unit_hash: sha256_16(
      JSON.stringify(
        (chunk.auditable_sentences || []).map((s) => [s.id, s.text]),
      ),
    ),
    section_path: chunk.section_path || [],
    section_boundaries: chunk.section_boundaries || [],
    auditable_sentence_ids: (chunk.auditable_sentences || []).map((s) => s.id),
    char_count: chunk.char_count || chunk.auditable_chars || 0,
    context_chars: chunk.context_chars || 0,
    context_truncated: Boolean(chunk.context_truncated),
    prompt_truncated: Boolean(chunk.prompt_truncated),
    parallel_safe: chunk.parallel_safe !== false,
    prompt_text: buildChunkPromptText(chunk),
  }));
}

/**
 * @param {object} options
 * @param {string} options.input 稿件路径
 * @param {string} options.rulesDir rules 目录
 * @param {number} [options.chunkLimit]
 * @param {number} [options.chunkOffset]
 */
export async function runUnifiedAudit(options) {
  const {
    input,
    rulesDir,
    chunkLimit = 0,
    chunkOffset = 0,
  } = options;

  const rules = loadRulesFromMarkdown(rulesDir);
  const auditor = new DocumentAuditor([]);
  const ext = path.extname(input).toLowerCase();
  let parsed;
  let records;
  let chunks;
  let coverage;
  let rawBuf = null; // md/txt 输入：一次读盘，切块文本与 docHash 共用
  if (ext === ".docx") {
    ({ parsed, records, chunks, coverage } =
      await auditor.prepareChunksFromDocx(input));
  } else {
    rawBuf = fs.readFileSync(input);
    const text = rawBuf.toString("utf-8");
    const title = path.basename(input, ext);
    ({ parsed, records, chunks, coverage } = auditor.prepareChunksFromText(
      text,
      title,
    ));
    parsed.source_path = path.resolve(input);
  }

  const recordMap = Object.fromEntries(records.map((r) => [r.global_id, r]));
  const chunkRecords = chunks.map((ch) =>
    auditor.serializeChunkDebug(ch, recordMap),
  );
  const docHash = sha256_16(ext === ".docx" ? readZipBuffer(input).buf : rawBuf);
  const ruleVersion = sha256_16(
    rules.map((r) => `${r.id}:${r.content}`).join("\n"),
  );

  const rulesById = Object.fromEntries(rules.map((r) => [r.id, r]));

  console.info("阶段A：整篇结构/格式审查（不调模型）");
  const structureResult = auditDocumentStructure(parsed);
  let issues = structureResult.issues.map((i) => enrichIssue(i, rulesById));

  const start = Math.max(0, chunkOffset || 0);
  let selected = chunkRecords.slice(start);
  if (chunkLimit > 0) selected = selected.slice(0, chunkLimit);

  console.info("阶段B：内置预检（BUILTIN_* 关键词 + 算法；不调模型）");
  issues.push(...collectBuiltinStyleIssues(selected, rules));

  console.info(
    `切块完成：${coverage.unit_mode} 模式，共 ${chunkRecords.length} 块，平均 ${coverage.avg_unit_chars} 字；本次导出 ${selected.length} 块供 Cursor Skill 大模型续审`,
  );
  console.info("script 不连接大模型；语义审查请在 Skill 中完成。");

  const merged = sortIssues(
    dedupeIssues(issues).map((i) => enrichIssue(i, rulesById)),
  );
  const stats = rebuildIssueStats(merged);
  const verdict = decideVerdict(merged);
  const agentChunks = buildAgentChunkPack(selected);

  return {
    timestamp: new Date().toISOString(),
    stage: "audit",
    mode: "script-prepare+builtin",
    note: "语义审查由 Cursor Skill + 审核员本机/内网大模型完成；本报告仅为脚本预检（结构+内置规则）+ 切块投喂包。",
    source_file: path.resolve(input),
    document_title: parsed.title,
    report_period: parsed.report_period,
    subject: parsed.subject,
    rule_count: rules.length,
    doc_hash: docHash,
    rule_version: ruleVersion,
    total_chunks: chunkRecords.length,
    chunks_audited: selected.length,
    coverage,
    structure: {
      chapter_count: structureResult.chapter_count,
      subsection_count: structureResult.subsection_count,
      heading_count: structureResult.heading_count,
    },
    ...stats,
    verdict: verdict.verdict,
    verdict_code: verdict.verdict_code,
    verdict_summary: verdict.summary,
    issues: merged,
    agent_chunks: agentChunks,
    _debug: {
      parsed,
      records,
      chunkRecords,
      selected,
      rules,
      structureTree: structureResult.tree,
    },
  };
}

export { parseDocx };
