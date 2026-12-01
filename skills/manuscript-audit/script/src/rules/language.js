/**
 * 语言文字：仅保留无法用关键词表达的算法预检。
 * 词表类见 rules/内置预检.md（BUILTIN_LANG_*）。
 * ID 不占用业务 LANG_001… 号段。
 */

/**
 * 单句过长粗检
 * @param {string} text
 */
export function lintLanguageLongSentence(text) {
  const issues = [];
  const parts = String(text || "").split(/(?<=[。！？])/);
  let offset = 0;
  for (const part of parts) {
    const t = part.trim();
    if (t.length >= 120) {
      issues.push({
        type: "language",
        rule_id: "BUILTIN_LANG_LONG_SENTENCE",
        rule_title: "单句不宜过长难读（内置）",
        original: `${t.slice(0, 60)}…`,
        suggestion: "拆成若干短句或分点表述",
        reason: `[内置算法] 单句约 ${t.length} 字，过长难读。`,
        index: offset,
      });
    }
    offset += part.length;
  }
  return issues;
}
