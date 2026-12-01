/**
 * 方案预处理 + 非模型审查内核：
 * 阶段A 整篇结构 → 阶段B 内置语言文字/合规词表 → 产出切块供 Cursor Skill 中的大模型续审。
 * script 不连接任何外部/本地 LLM API。
 */
import fs from "node:fs";
import path from "node:path";
import { DocumentAuditor } from "./chunker.js";
import {
  dedupeIssues,
  mergeRulesById,
  sha256_16,
} from "./issue_ops.js";
import { parseDocx } from "../parse/docx.js";
import {
  REQ_REPORT_DIMENSIONS,
  REPORT_DIMENSIONS,
} from "../rules/dimensions.js";
import { loadRulesFromMarkdown } from "../rules/load_rules.js";
import { lintBuiltinKeywords } from "../rules/builtin_keywords.js";
import { auditDocumentStructure } from "../rules/structure.js";
import { buildChunkPromptText } from "./chunk_prompt.js";
import { getFileBuffer } from "../parse/safe_zip.js";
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

// 维度排序（共享维度取先出现者），仅影响展示顺序
const DIM_RANK = Object.fromEntries(
  [
    ...REPORT_DIMENSIONS,
    ...REQ_REPORT_DIMENSIONS.filter((d) => !REPORT_DIMENSIONS.includes(d)),
  ].map((d, i) => [d, i]),
);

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
 * 内置预检：关键词（来自 rules/req/builtin-precheck.md）+ 过长句算法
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
              dimension: hit.category || "语言文字",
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
 * @param {string} options.input 方案路径
 * @param {string} options.rulesDir rules 目录
 * @param {object[]} [options.extraRules] profile 分类规则（与 rulesDir 合并）
 * @param {number} [options.chunkLimit]
 * @param {number} [options.chunkOffset]
 */
export async function runUnifiedAudit(options) {
  const {
    input,
    rulesDir,
    extraRules = [],
    chunkLimit = 0,
    chunkOffset = 0,
  } = options;

  const rules = mergeRulesById(loadRulesFromMarkdown(rulesDir), extraRules);
  const auditor = new DocumentAuditor([]);
  const ext = path.extname(input).toLowerCase();
  let parsed;
  let records;
  let chunks;
  let coverage;
  if (ext === ".docx") {
    ({ parsed, records, chunks, coverage } =
      await auditor.prepareChunksFromDocx(input));
  } else {
    const text = fs.readFileSync(input, "utf-8");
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
  const docHash = sha256_16(
    ext === ".docx"
      ? getFileBuffer(input) // 复用 safe_zip 缓存（audit 流程已 loadZipSafe，零额外 IO）
      : Buffer.from(fs.readFileSync(input, "utf-8"), "utf-8"),
  );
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
    `切块完成：${coverage.unit_mode} 模式，共 ${chunkRecords.length} 块，平均 ${coverage.avg_unit_chars} 字；本次导出 ${selected.length} 块供 Agent 续审`,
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
// 兼容既有导入路径：去重/规则合并已移至 issue_ops.js（轻量模块），此处仅再导出
export { dedupeIssues, mergeRulesById };
