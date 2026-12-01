/**
 * 从 rules/ 中 BUILTIN_* 条目的「关键词」做确定性预检。
 * 词表维护：rules/内置预检.md（不占用业务号段）。
 *
 * P5：lintBuiltinKeywords 按句调用，把「rules 过滤 + new RegExp」提到
 * WeakMap 预编译缓存（同一 rules 数组引用只编译一次），命中逻辑复用预编译正则。
 * 注意：复用的 g 正则每次扫描前必须重置 lastIndex。
 */

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const compiledCache = new WeakMap();

function getCompiled(rules) {
  let compiled = compiledCache.get(rules);
  if (compiled) return compiled;
  compiled = [];
  for (const rule of rules || []) {
    if (!rule || !String(rule.id || "").toUpperCase().startsWith("BUILTIN_")) continue;
    // 长句算法不走关键词
    if (rule.id === "BUILTIN_LANG_LONG_SENTENCE") continue;
    // 结构算法不在此
    if (String(rule.id).startsWith("BUILTIN_STRUCT_")) continue;
    if (!Array.isArray(rule.keywords)) continue;
    for (const kw of rule.keywords) {
      const raw = String(kw || "").trim();
      if (!raw || raw.length < 1) continue;
      try {
        compiled.push({ rule, raw, re: new RegExp(escapeRe(raw), "g") });
      } catch {
        continue;
      }
    }
  }
  compiledCache.set(rules, compiled);
  return compiled;
}

/**
 * @param {string} text
 * @param {{ id: string, category?: string, keywords?: string[], content?: string }[]} rules
 */
export function lintBuiltinKeywords(text, rules) {
  const issues = [];
  const body = String(text || "");
  if (!body) return issues;

  for (const { rule, raw, re } of getCompiled(rules)) {
    re.lastIndex = 0; // 复用 g 正则：每次扫描前重置
    let m;
    while ((m = re.exec(body))) {
      issues.push({
        type: "builtin-keyword",
        rule_id: rule.id,
        rule_title: rule.title || rule.id,
        original: m[0],
        suggestion: "对照内置预检说明或业务规则改写",
        reason: `[内置预检] 命中关键词「${raw}」（${rule.id}）`,
        index: m.index,
        category: rule.category || "",
      });
      if (issues.length > 200) return issues;
    }
  }
  return issues;
}
