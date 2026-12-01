/**
 * 审核报告数据归一：固定维度白名单；统计仅由 issues[] 重算。
 * 工作稿 / 终稿渲染前应调用 normalizeReport。
 */

import { REPORT_DIMENSIONS, REQ_REPORT_DIMENSIONS } from "../rules/dimensions.js";

/** 维度白名单（精确命中原样返回，不做别名改写） */
const DIM_SET = new Set([...REPORT_DIMENSIONS, ...REQ_REPORT_DIMENSIONS]);
/** 统计/展示顺序：测评域在前，需求文档域在后（去重） */
const ALL_DIMENSIONS = [
  ...REPORT_DIMENSIONS,
  ...REQ_REPORT_DIMENSIONS.filter((d) => !REPORT_DIMENSIONS.includes(d)),
];

const ALIAS = [
  [/完整|骨架|结构|格式|缺失|章节/i, "方案完整性"],
  [/合规|依据|标准|引用/i, "依据合规性"],
  [/指标|评分|权重|分值|打分/i, "指标体系合理性"],
  [/可执行|可行|实施|进度|人员|资源|工具|环境/i, "可执行性"],
  [/勾稽|一致|矛盾|数据|合计|logic|crosscheck/i, "一致性勾稽"],
  [/文字|通顺|错别|语言|lang/i, "语言文字"],
];

export function normalizeDimension(raw) {
  const t = String(raw || "").trim();
  if (DIM_SET.has(t)) return t;
  for (const [re, dim] of ALIAS) {
    if (re.test(t)) return dim;
  }
  if (t === "compliance" || t === "合规安全性") return "依据合规性";
  if (t === "structure" || t === "skeleton") return "方案完整性";
  if (t === "language") return "语言文字";
  if (t === "indicator" || t === "scoring") return "指标体系合理性";
  if (t === "executability") return "可执行性";
  if (t === "data" || t === "crosscheck") return "一致性勾稽";
  // 未知 → 兜底维度（避免统计表出现自由维度名）
  return t ? "依据合规性" : "依据合规性";
}

/** 仅接受规则入库的「严重|一般」 */
export function normalizeSeverity(raw) {
  const t = String(raw || "").trim();
  return t === "严重" || t === "一般" ? t : "";
}

/**
 * 规范化单条 issue（展示字段：原文/问题/规则/建议；维度白名单）
 * @param {object} issue
 * @param {Record<string, { severity?: string, title?: string, content?: string }>} [rulesById]
 */
export function normalizeIssue(issue, rulesById = {}) {
  const dimension = normalizeDimension(issue?.dimension);
  let severity = normalizeSeverity(issue?.severity);
  const rule_id = issue?.rule_id ? String(issue.rule_id).trim() : "";
  const live = rule_id ? rulesById[rule_id] || rulesById[rule_id.toUpperCase()] : null;
  if (!severity && live) {
    severity = normalizeSeverity(live.severity);
  }
  const rule_title =
    (live?.title && String(live.title).trim()) ||
    (issue?.rule_title ? String(issue.rule_title).trim() : "");
  // 条文正文（去掉关键词/严重度行后的说明，如 language.md 中 LANG_005 的描述句）
  let rule_detail =
    (live?.content && String(live.content).trim()) ||
    (issue?.rule_detail ? String(issue.rule_detail).trim() : "");
  if (rule_detail === rule_title || rule_detail === `${rule_id} ${rule_title}`.trim()) {
    rule_detail = "";
  }
  return {
    ...issue,
    dimension,
    severity,
    original: issue?.original != null ? String(issue.original) : "",
    reason: issue?.reason != null ? String(issue.reason) : "",
    rule_id,
    rule_title,
    rule_detail,
    suggestion: issue?.suggestion != null ? String(issue.suggestion) : "",
    sentence_id: issue?.sentence_id ? String(issue.sentence_id) : "",
    location: issue?.location != null ? String(issue.location) : "",
  };
}

/** 规则 ID → 展示行：ID + 标题 */
export function formatRuleLabel(issue) {
  const id = issue?.rule_id || "（通用）";
  const title = issue?.rule_title ? String(issue.rule_title).trim() : "";
  return title ? `${id} ${title}` : id;
}

/**
 * 需求文档域结论三态（程序启发式，最终以评审会为准）：
 * - 存在未解决严重问题 → 不通过
 * - 无未解决问题 → 通过
 * - 仅一般问题 → 有条件通过
 * 非需求文档域返回 null。
 */
export function computeReqVerdict(report) {
  const slug = String(report?.profile?.slug || "");
  if (!slug.startsWith("req")) return null;
  const active = (report?.issues || []).filter((it) =>
    ["open", "persist", "pending_fix"].includes(String(it.status || "open")),
  );
  const severeN = active.filter((it) => it.severity === "严重").length;
  if (severeN > 0) {
    return { code: "fail", text: `不通过（存在 ${severeN} 条未解决严重问题）` };
  }
  if (active.length === 0) {
    return { code: "pass", text: "通过（未发现未解决问题）" };
  }
  const withDue = active.filter((it) => it.due_date);
  return {
    code: "conditional",
    text: `有条件通过（${active.length} 条一般问题待补齐${withDue.length ? `，其中 ${withDue.length} 条已带期限` : "，建议逐条给出补齐期限"}）`,
  };
}

/**
 * 从 issues 重算统计：issue_stats 只含「有问题」的维度（固定顺序）
 */
export function rebuildIssueStats(issues) {
  const counts = Object.fromEntries(ALL_DIMENSIONS.map((d) => [d, 0]));
  const bySeverity = { 严重: 0, 一般: 0, 未标注: 0 };
  for (const issue of issues || []) {
    const dim = normalizeDimension(issue.dimension);
    if (counts[dim] != null) counts[dim] += 1;
    const sev = normalizeSeverity(issue.severity);
    if (sev) bySeverity[sev] += 1;
    else bySeverity["未标注"] += 1;
  }
  const issue_stats = {};
  for (const dim of ALL_DIMENSIONS) {
    if (counts[dim] > 0) issue_stats[dim] = counts[dim];
  }
  return {
    issue_count: (issues || []).length,
    issue_stats,
    severity_stats: bySeverity,
  };
}

/**
 * WP2 pending_fix 分组摘要（纯函数）：把 status=pending_fix 的问题分三组计数，
 * 判据取 reaudit / proposal-apply 实际写入的字段（见 commands/revision.js、audit/proposal.js）：
 *  - A 原句已改/删：pending_note 含「原句已修改/删除」（reaudit）或「修订应用」（提案应用改到原句）；
 *  - B 同块句子位置漂移：last_seen_sentence_id 与 sentence_id 不一致（问题锚点移动）；
 *  - C 复审新发现：其余 pending_fix（兜底桶，保证 A+B+C=总数守恒）。
 * 每组保留 1 条示例（rule_id（句子ID））。
 */
export function summarizePendingFixes(issues) {
  const out = { changed: 0, drifted: 0, newfind: 0, total: 0, samples: {} };
  for (const it of issues || []) {
    if (String(it?.status || "") !== "pending_fix") continue;
    out.total += 1;
    const note = String(it.pending_note || "");
    let g = "newfind";
    if (/原句已修改\/删除|修订应用/.test(note)) g = "changed";
    else if (it.last_seen_sentence_id && it.sentence_id && it.last_seen_sentence_id !== it.sentence_id)
      g = "drifted";
    out[g] += 1;
    if (!out.samples[g]) {
      out.samples[g] = `${it.rule_id || "—"}（${it.sentence_id || it.last_seen_sentence_id || "无句号"}）`;
    }
  }
  return out;
}

/** 分组摘要单行文案：A 原句已改 x · B 块内漂移 y · C 新发现 z（示例：…） */
export function formatPendingGroupsLine(pg) {
  const sample = pg.samples?.changed || pg.samples?.drifted || pg.samples?.newfind || "";
  return (
    `A 原句已改 ${pg.changed} · B 块内漂移 ${pg.drifted} · C 新发现 ${pg.newfind}（共 ${pg.total}）` +
    (sample ? `（示例：${sample}）` : "")
  );
}

/**
 * 归一化整份报告数据（写盘 / 渲染前调用）。
 * 幂等（P7）：进程内对同一对象重复调用直接返回——report 链路原本最多归一 6 轮，
 * 每轮对全量 issues 做 spread 复制 + 维度正则。Symbol 标记不被 JSON.stringify
 * 持久化，落盘重读后仍会按最新 rulesById 重归一。
 */
const NORMALIZED_KEY = Symbol("reportNormalized");

export function normalizeReport(report, rulesById = {}) {
  if (report && report[NORMALIZED_KEY]) return report;
  const issues = (report.issues || []).map((i) =>
    normalizeIssue(i, rulesById),
  );
  const stats = rebuildIssueStats(issues);
  return {
    ...report,
    issues,
    ...stats,
    [NORMALIZED_KEY]: true,
  };
}
