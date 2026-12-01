/**
 * 阶段 A：整篇结构算法预检（不切语义小段，不调 LLM）。
 * rule_id 一律 BUILTIN_STRUCT_*，不占用业务 STRUCT_001… 号段。
 * 说明见 rules/内置规则说明.md
 */
import { buildStructureTree } from "../parse/docx.js";

function locationFromPath(sectionPath, fallback = "全文结构") {
  if (Array.isArray(sectionPath) && sectionPath.length) {
    return sectionPath.join(" > ");
  }
  return fallback;
}

function pushIssue(issues, partial) {
  issues.push({
    sentence_id: partial.sentence_id || "",
    dimension: "结构格式性",
    // 内置算法不在规则收集表：不写严重度
    severity: "",
    original: partial.original || "",
    suggestion: partial.suggestion || "",
    reason: `[内置算法] ${partial.reason || ""}`.trim(),
    rule_id: partial.rule_id || "",
    rule_title: partial.rule_title || "",
    chunk_id: "",
    section_path: partial.section_path || [],
    location: locationFromPath(partial.section_path, partial.location || "全文结构"),
    source: "builtin",
  });
}

/**
 * @param {object} parsed parseDocx / 文本解析结果
 * @param {object} [opts]
 * @param {number} [opts.longDocChars=8000] 超过则要求有章节划分
 */
export function auditDocumentStructure(parsed, opts = {}) {
  const longDocChars = opts.longDocChars ?? 8000;
  const issues = [];
  const nodes = parsed?.nodes || [];
  const markdown = parsed?.markdown || "";
  const tree = buildStructureTree(parsed || { nodes: [] });

  const headings = nodes.filter((n) => n.node_type === "heading");
  const chapters = headings.filter((h) => h.heading_kind === "chapter");
  const subsections = headings.filter((h) => h.heading_kind === "subsection");
  const figures = nodes.filter(
    (n) =>
      n.node_type === "figure" ||
      n.heading_kind === "table_caption" ||
      /^(图|表)\s*\d+/.test(String(n.text || "").trim()),
  );
  const tables = nodes.filter((n) => n.node_type === "table");

  if (markdown.length >= longDocChars && chapters.length === 0 && subsections.length === 0) {
    pushIssue(issues, {
      rule_id: "BUILTIN_STRUCT_LONG_DOC",
      rule_title: "长文应有清晰章节划分（内置）",
      location: "全文",
      original: `（全文约 ${markdown.length} 字，未识别到章/节标题）`,
      reason: "篇幅较长但未识别到清晰章节/小节标题，不利于审阅与定位。",
      suggestion: "按统一体例增加章、节标题（如「第X章」「X.X」或「一、」「（一）」）。",
    });
  }

  const styles = new Set();
  for (const h of headings) {
    const t = String(h.text || "").trim();
    if (/^第[一二三四五六七八九十百零\d]+章/.test(t) || /^第\d+章/.test(t))
      styles.add("第X章");
    else if (/^[一二三四五六七八九十]+[、．.]/.test(t)) styles.add("一、");
    else if (/^\d+(\.\d+)+/.test(t)) styles.add("1.1");
    else if (/^（[一二三四五六七八九十]+）/.test(t)) styles.add("（一）");
  }
  if (styles.size >= 3) {
    pushIssue(issues, {
      rule_id: "BUILTIN_STRUCT_HEADING_MIX",
      rule_title: "标题体例宜统一（内置）",
      location: "全文标题",
      original: `检测到混用体例：${[...styles].join("、")}`,
      reason: "同一稿件中标题编号体例混用过多，级次不统一。",
      suggestion: "选定一种标题体例全文统一，并理顺级次。",
      section_path: ["全文标题"],
    });
  }

  if (subsections.length > 0 && chapters.length === 0 && markdown.length >= 3000) {
    pushIssue(issues, {
      rule_id: "BUILTIN_STRUCT_SKIP_LEVEL",
      rule_title: "标题层级疑似跳级（内置）",
      location: "全文结构",
      original: `识别到 ${subsections.length} 个小节标题，但无章级标题`,
      reason: "存在小节而无章级标题，层级可能跳级或不完整。",
      suggestion: "补全章级标题，或确认当前小节体例是否应为最高级并统一。",
    });
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.node_type !== "table") continue;
    const prev = nodes[i - 1];
    const prevText = String(prev?.text || "").trim();
    const hasCaption =
      prev &&
      (prev.heading_kind === "table_caption" ||
        /^表\s*\d+/.test(prevText) ||
        /表\s*\d+/.test(prevText.slice(0, 20)));
    if (!hasCaption) {
      pushIssue(issues, {
        rule_id: "BUILTIN_STRUCT_TABLE_CAPTION",
        rule_title: "表格宜有序号与题注（内置）",
        location: locationFromPath(
          prev?.section_key ? [prev.section_key] : [],
          "表格附近",
        ),
        section_path: prev?.section_key ? [String(prev.section_key)] : [],
        original: prevText
          ? `表前文本：${prevText.slice(0, 40)}`
          : "（表格前无题注文本）",
        reason: "表格前未识别到「表N …」形式的题注。",
        suggestion: "在表上方增加题注，如「表1 标题」。",
      });
    }
  }

  const bodyMentionsFigure = /如图\s*\d+|见图\s*\d+|见表\s*\d+|如表\s*\d+/.test(
    markdown,
  );
  if (bodyMentionsFigure && figures.length === 0 && tables.length === 0) {
    pushIssue(issues, {
      rule_id: "BUILTIN_STRUCT_FIGURE_REF",
      rule_title: "图表引用宜有对应题注（内置）",
      location: "全文",
      original: "正文出现「如图/见表」类引用，但未识别到图表题注",
      reason: "正文引用了图表编号，但文中缺少对应题注，读者无法对照。",
      suggestion: "为图、表补充序号与题注，并与正文引用编号一致。",
    });
  }

  if (/\n{5,}/.test(markdown) || /(^\s*\n){4,}/m.test(markdown)) {
    pushIssue(issues, {
      rule_id: "BUILTIN_STRUCT_BLANK_STACK",
      rule_title: "避免异常空白堆叠（内置）",
      location: "全文",
      original: "（检测到连续多段空白）",
      reason: "正文存在异常连续空段，影响阅读与版面。",
      suggestion: "删除多余空段，仅保留正常段落间距。",
    });
  }

  return {
    tree,
    heading_count: headings.length,
    chapter_count: chapters.length,
    subsection_count: subsections.length,
    issues,
  };
}
