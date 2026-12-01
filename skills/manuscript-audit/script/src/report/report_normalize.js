/**
 * 审核报告数据归一：固定维度白名单；统计仅由 issues[] 重算。
 * 工作稿 / 终稿渲染前应调用 normalizeReport。
 */

/** 报告维度（中文 · 固定顺序） */
export const REPORT_DIMENSIONS = [
  "结构格式性",
  "制度合规性",
  "数据准确性",
  "语言文字",
  "表达规范性",
];

const DIM_SET = new Set(REPORT_DIMENSIONS);

const ALIAS = [
  [/结构|格式|layout/i, "结构格式性"],
  [/合规|安全/i, "制度合规性"],
  [/数据|勾稽|矛盾|logic/i, "数据准确性"],
  [/文字|通顺|错别|语言|lang/i, "语言文字"],
  [/表达|style|术语|文风/i, "表达规范性"],
];

export function normalizeDimension(raw) {
  const t = String(raw || "").trim();
  if (DIM_SET.has(t)) return t;
  for (const [re, dim] of ALIAS) {
    if (re.test(t)) return dim;
  }
  if (t === "compliance" || t === "合规安全性") return "制度合规性";
  if (t === "structure") return "结构格式性";
  if (t === "language") return "语言文字";
  if (t === "style" || t === "表达专业性") return "表达规范性";
  if (t === "data") return "数据准确性";
  // 未知 → 表达规范性（避免统计表出现自由维度名）
  return t ? "表达规范性" : "表达规范性";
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
 * 从 issues 重算统计：issue_stats 只含「有问题」的维度（固定顺序）
 */
export function rebuildIssueStats(issues) {
  const counts = Object.fromEntries(REPORT_DIMENSIONS.map((d) => [d, 0]));
  const bySeverity = { 严重: 0, 一般: 0, 未标注: 0 };
  for (const issue of issues || []) {
    const dim = normalizeDimension(issue.dimension);
    if (counts[dim] != null) counts[dim] += 1;
    const sev = normalizeSeverity(issue.severity);
    if (sev) bySeverity[sev] += 1;
    else bySeverity["未标注"] += 1;
  }
  const issue_stats = {};
  for (const dim of REPORT_DIMENSIONS) {
    if (counts[dim] > 0) issue_stats[dim] = counts[dim];
  }
  return {
    issue_count: (issues || []).length,
    issue_stats,
    severity_stats: bySeverity,
  };
}

/**
 * 归一化整份报告数据（写盘 / 渲染前调用）。
 * 幂等：进程内对同一对象重复调用直接返回（Symbol 标记不被 JSON.stringify
 * 持久化，落盘重读后仍会按最新 rulesById 重归一）。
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
