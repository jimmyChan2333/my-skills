/**
 * 维度与前缀配置（plan-audit 唯一事实源）。
 * 业务前缀 → 审核维度；内置算法前缀 → 归入维度。
 * 修改维度/前缀只改本文件，其余模块统一引用。
 */

/** 报告维度（中文 · 固定顺序） */
export const REPORT_DIMENSIONS = [
  "方案完整性",
  "依据合规性",
  "指标体系合理性",
  "可执行性",
  "一致性勾稽",
  "语言文字",
];

/** 业务规则 ID 前缀 → 维度 */
export const PREFIX_DIMENSIONS = {
  SKEL: "方案完整性",
  STD: "依据合规性",
  IND: "指标体系合理性",
  EXEC: "可执行性",
  CHK: "一致性勾稽",
  LANG: "语言文字",
};

export const BUSINESS_PREFIXES = Object.keys(PREFIX_DIMENSIONS);

/** 业务 ID 校验（如 SKEL_001） */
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
  服务类: "service",
  物品软件类: "software",
};

export function profileRulesSlug(name) {
  return PROFILE_RULES_SLUGS[name] || name;
}

/** slug → 档案名（规则卡标签显示用） */
export function profileNameFromSlug(slug) {
  const hit = Object.entries(PROFILE_RULES_SLUGS).find(([, v]) => v === slug);
  return hit ? hit[0] : slug;
}

/**
 * 规则归属（通用 / 服务类 / 物品软件类）：目录 + 号段。
 * 号段：通用 001-099、服务类 101-199、物品软件类 201-299。
 */
export const RULESETS = {
  general: { key: "general", label: "通用规则", dirName: "general", min: 1, max: 99 },
  service: { key: "service", label: "服务类", dirName: "service", min: 101, max: 199 },
  software: { key: "software", label: "物品软件类", dirName: "software", min: 201, max: 299 },
};

/** 别名 → 规则归属 key（接受中文类别名） */
const RULESET_ALIASES = {
  general: "general",
  通用: "general",
  通用规则: "general",
  公共服务: "general",
  service: "service",
  服务类: "service",
  服务: "service",
  software: "software",
  物品软件类: "software",
  软件类: "software",
};

/** 解析 --ruleset 取值；无效返回 null（调用方报错） */
export function resolveRuleset(name) {
  const key = String(name || "").trim();
  if (!key) return "general";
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

/** BUILTIN 算法 ID → 维度（BUILTIN_STRUCT_/BUILTIN_SKEL_ 同归方案完整性） */
export function builtinCategoryFromId(id) {
  const s = String(id || "").toUpperCase();
  if (s.startsWith("BUILTIN_")) {
    if (s.startsWith("BUILTIN_STRUCT_") || s.startsWith("BUILTIN_SKEL_"))
      return "方案完整性";
    if (s.startsWith("BUILTIN_STD_")) return "依据合规性";
    if (s.startsWith("BUILTIN_IND_")) return "指标体系合理性";
    if (s.startsWith("BUILTIN_EXEC_")) return "可执行性";
    if (s.startsWith("BUILTIN_CHK_")) return "一致性勾稽";
    if (s.startsWith("BUILTIN_LANG_")) return "语言文字";
    return DEFAULT_DIMENSION;
  }
  for (const [prefix, dim] of Object.entries(PREFIX_DIMENSIONS)) {
    if (s.startsWith(`${prefix}_`)) return dim;
  }
  return DEFAULT_DIMENSION;
}
