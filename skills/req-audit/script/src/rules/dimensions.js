/**
 * 维度与前缀配置（req-audit 唯一事实源）。
 * 业务前缀 → 审核维度；内置算法前缀 → 归入维度。
 * 业务域：req（需求文档，八维）；REPORT_DIMENSIONS 保留供统计兼容。
 * 修改维度/前缀/号段只改本文件，其余模块统一引用。
 */

/** 测评域报告维度（中文 · 固定顺序） */
export const REPORT_DIMENSIONS = [
  "方案完整性",
  "依据合规性",
  "指标体系合理性",
  "可执行性",
  "一致性勾稽",
  "语言文字",
];

/** 需求文档域报告维度（中文 · 固定顺序；与测评域共用「一致性勾稽」） */
export const REQ_REPORT_DIMENSIONS = [
  "文档完整性",
  "目标与价值",
  "功能与流程",
  "异常与边界",
  "数据与埋点",
  "可执行性与验收",
  "一致性勾稽",
  "语言文字与反模式",
];

/** 业务规则 ID 前缀 → 维度（测评域） */
export const PREFIX_DIMENSIONS = {
  SKEL: "方案完整性",
  STD: "依据合规性",
  IND: "指标体系合理性",
  EXEC: "可执行性",
  CHK: "一致性勾稽",
  LANG: "语言文字",
};

/** 业务规则 ID 前缀 → 维度（需求文档域） */
export const REQ_PREFIX_DIMENSIONS = {
  SKEL: "文档完整性",
  GOAL: "目标与价值",
  FUNC: "功能与流程",
  EDGE: "异常与边界",
  DATA: "数据与埋点",
  EXEC: "可执行性与验收",
  CHK: "一致性勾稽",
  LANG: "语言文字与反模式",
};

/** 业务规则 ID 前缀全集（两域并集；GOAL/FUNC/EDGE/DATA 为需求文档域新增） */
export const BUSINESS_PREFIXES = [
  ...new Set([
    ...Object.keys(PREFIX_DIMENSIONS),
    ...Object.keys(REQ_PREFIX_DIMENSIONS),
  ]),
];

/** 业务 ID 校验（如 SKEL_001 / GOAL_301） */
export const VALID_ID_RE = new RegExp(
  `^(${BUSINESS_PREFIXES.join("|")})_(\\d+)$`,
);

/** 业务 ID 宽匹配（load_rules / apply / 索引用） */
export const BUSINESS_ID_SOURCE_RE = `${BUSINESS_PREFIXES.join("_\\w+|")}_\\w+`;

/** 未知业务前缀的兜底维度 */
export const DEFAULT_DIMENSION = "依据合规性";

/**
 * 类别档案名 → rules 子目录英文 slug（rules/<slug>/，避免中文路径 bug）。
 * 未映射的类别回退用档案名本身。
 */
export const PROFILE_RULES_SLUGS = {
  需求文档: "req",
  Agent需求文档: "req-agent",
};

/** 需求文档域 slug 集合（维度名 / 骨架比对口径按此判定） */
export const REQ_DOMAIN_SLUGS = new Set(["req", "req-agent"]);

/** slug → 业务域（req / ceping） */
export function domainFromSlug(slug) {
  return REQ_DOMAIN_SLUGS.has(String(slug || "")) ? "req" : "ceping";
}

/** 由规则文件路径判定业务域：路径中出现 req / req-agent 目录段即为需求文档域 */
export function domainFromPath(filePath) {
  const norm = String(filePath || "").replace(/\\/g, "/").toLowerCase();
  return /(^|\/)(req|req-agent)($|\/)/.test(norm) ? "req" : "ceping";
}

/** 前缀 → 维度（按域取名）；共享前缀 SKEL/EXEC/CHK/LANG 在两域各有维度名 */
export function dimensionForPrefix(prefix, domain = "ceping") {
  const p = String(prefix || "").toUpperCase();
  if (domain === "req") return REQ_PREFIX_DIMENSIONS[p] || "一致性勾稽";
  return PREFIX_DIMENSIONS[p] || DEFAULT_DIMENSION;
}

export function profileRulesSlug(name) {
  return PROFILE_RULES_SLUGS[name] || name;
}

/** slug → 档案名（规则卡标签显示用） */
export function profileNameFromSlug(slug) {
  const hit = Object.entries(PROFILE_RULES_SLUGS).find(([, v]) => v === slug);
  return hit ? hit[0] : slug;
}

/**
 * 规则归属（通用 / 需求文档 / Agent需求文档）：目录 + 号段。
 * 号段：需求文档 301-399、Agent需求文档 401-499。
 * 通用（general）仅保留定义供内部逻辑引用；req-audit 不再携带测评域规则库。
 */
export const RULESETS = {
  general: { key: "general", label: "通用规则", dirName: "general", min: 1, max: 99 },
  req: { key: "req", label: "需求文档", dirName: "req", min: 301, max: 399 },
  reqAgent: { key: "reqAgent", label: "Agent需求文档", dirName: "req-agent", min: 401, max: 499 },
};

/** 别名 → 规则归属 key（接受中文类别名） */
const RULESET_ALIASES = {
  general: "general",
  通用: "general",
  req: "req",
  需求文档: "req",
  需求: "req",
  prd: "req",
  "req-agent": "reqAgent",
  reqagent: "reqAgent",
  agent需求文档: "reqAgent",
  agentprd: "reqAgent",
};

/** 解析 --ruleset 取值；无效返回 null（调用方报错）。缺省 = 需求文档 */
export function resolveRuleset(name) {
  const key = String(name || "").trim();
  if (!key) return "req";
  return RULESET_ALIASES[key] || RULESET_ALIASES[key.toLowerCase()] || null;
}

/** 规则归属的现网目录（rulesRoot + 子目录） */
export function rulesetDir(rulesRoot, key) {
  const cfg = RULESETS[key] || RULESETS.general;
  return cfg.dirName ? `${rulesRoot}/${cfg.dirName}` : rulesRoot;
}

/** 由 ID 数字段判定归属；不在任何号段返回 null */
export function rulesetOfId(id) {
  const m = String(id || "").match(/^[A-Za-z]+_(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  for (const cfg of Object.values(RULESETS)) {
    if (n >= cfg.min && n <= cfg.max) return cfg.key;
  }
  return null;
}

/** ID 是否落在指定归属的号段内 */
export function idInRuleset(id, key) {
  const cfg = RULESETS[key] || RULESETS.general;
  const m = String(id || "").match(/^[A-Za-z]+_(\d+)$/);
  if (!m) return false;
  const n = Number(m[1]);
  return n >= cfg.min && n <= cfg.max;
}

/** BUILTIN 算法 ID → 维度（按域取名；BUILTIN_STRUCT_/BUILTIN_SKEL_ 归完整性维度） */
export function builtinCategoryFromId(id, domain = "ceping") {
  const s = String(id || "").toUpperCase();
  if (s.startsWith("BUILTIN_")) {
    const integrity = domain === "req" ? "文档完整性" : "方案完整性";
    if (s.startsWith("BUILTIN_STRUCT_") || s.startsWith("BUILTIN_SKEL_"))
      return integrity;
    if (s.startsWith("BUILTIN_STD_")) return "依据合规性";
    if (s.startsWith("BUILTIN_IND_")) return "指标体系合理性";
    if (s.startsWith("BUILTIN_EXEC_"))
      return domain === "req" ? "可执行性与验收" : "可执行性";
    if (s.startsWith("BUILTIN_CHK_")) return "一致性勾稽";
    if (s.startsWith("BUILTIN_LANG_"))
      return domain === "req" ? "语言文字与反模式" : "语言文字";
    return DEFAULT_DIMENSION;
  }
  return dimensionForPrefix(s.split("_")[0], domain);
}

/** 报告维度全序（测评在前、需求文档在后；统计/排序统一引用） */
export const ALL_DIMENSIONS = [
  ...REPORT_DIMENSIONS,
  ...REQ_REPORT_DIMENSIONS.filter((d) => !REPORT_DIMENSIONS.includes(d)),
];

/** 需求文档域运行时：测评域通用问题的维度口径映射（结构/骨架/附件/排版问题） */
const REQ_DIM_REMAP = {
  方案完整性: "文档完整性",
  可执行性: "可执行性与验收",
  语言文字: "语言文字与反模式",
};

export function remapDimensionForDomain(dim, domain) {
  if (domain !== "req") return dim;
  return REQ_DIM_REMAP[dim] || dim;
}
