/**
 * 规则收集表「归纳提炼规则」拆条提示：程序浅解析编号/分点，供 AI 提炼与 rules-check 告警。
 */

const DIM_HINTS = [
  {
    prefix: "SKEL",
    label: "完整性",
    re: /章节|骨架|要素|缺失|目录|标题|图表|题注|空段|遗漏/,
  },
  {
    prefix: "STD",
    label: "依据合规",
    re: /标准|依据|国标|GB|ISO|引用|版本|现行|有效期|规范要求/,
  },
  {
    prefix: "IND",
    label: "指标体系",
    re: /指标|评分|权重|分值|细则|量化|口径|满分|及格/,
  },
  {
    prefix: "EXEC",
    label: "可执行性",
    re: /进度|人员|工具|环境|方法|资源|风险|安排|实施|保障|措施/,
  },
  {
    prefix: "CHK",
    label: "勾稽",
    re: /合计|总计|勾稽|一致|对应|矛盾|编号|连续|附件|口径不一/,
  },
  {
    prefix: "LANG",
    label: "语言文字",
    re: /标点|错别字|通顺|残句|字词|的地得|口语|网络用语/,
  },
];

/**
 * 仅抽取「1. / 2、」类编号要点
 * @param {string} text
 * @returns {string[]}
 */
export function extractNumberedPoints(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const numbered = [];
  // 允许紧跟在冒号/分号/空白后：如「客观：1.开篇…；2.标点…」
  const numRe =
    /(?:^|[:：;；。\n\s])(\d+)[\.．、\)）]\s*([^0-9][^;；]*?)(?=(?:[:：;；。\n\s]\d+[\.．、\)）])|$)/g;
  let m;
  const blob = raw.replace(/\n+/g, "；");
  while ((m = numRe.exec(` ${blob}`)) !== null) {
    const point = m[2].replace(/^[:：]\s*/, "").trim();
    if (point.length >= 2) numbered.push(point);
  }
  return numbered;
}

/**
 * 从归纳文本抽出要点列表（编号优先，否则按分号弱切——仅用于原料提示）
 * @param {string} text
 * @returns {string[]}
 */
export function extractRulePoints(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];

  const numbered = extractNumberedPoints(raw);
  if (numbered.length >= 2) return numbered;

  // 无可靠编号时：按中文分号切，保留较长片段（原料侧提示用）
  const bySemi = raw
    .split(/[;；]/)
    .map((s) => s.replace(/^\d+[\.．、\)）]\s*/, "").trim())
    .filter((s) => s.length >= 6);
  if (bySemi.length >= 2) return bySemi;

  return raw ? [raw] : [];
}

/**
 * @param {string} point
 * @returns {string[]} 建议前缀列表
 */
export function suggestPrefixesForPoint(point) {
  const hits = [];
  for (const d of DIM_HINTS) {
    if (d.re.test(point)) hits.push(d.prefix);
  }
  return hits.length ? hits : ["STD"];
}

/**
 * @param {string} text 归纳提炼规则全文
 */
export function analyzeSplitHint(text) {
  const points = extractRulePoints(text);
  const pointHints = points.map((p, i) => ({
    index: i + 1,
    text: p,
    suggestPrefixes: suggestPrefixesForPoint(p),
  }));
  const needsSplit = points.length >= 2;
  const prefixSet = new Set();
  for (const ph of pointHints) {
    for (const p of ph.suggestPrefixes) prefixSet.add(p);
  }
  return {
    pointCount: points.length,
    needsSplit,
    points: pointHints,
    suggestMinRules: needsSplit ? points.length : 1,
    suggestPrefixes: [...prefixSet],
  };
}

/**
 * 待审单条正文是否仍像「未拆的多要点」
 * 仅认编号列表（避免中文分号正常行文误报）
 * @param {string} body
 */
export function suspectUnsplitBody(body) {
  const t = String(body || "");
  const numbered = extractNumberedPoints(t);
  if (numbered.length >= 2) {
    return {
      suspect: true,
      reason: `正文仍含 ${numbered.length} 个编号要点，宜拆成多条规则`,
      analysis: analyzeSplitHint(t),
    };
  }
  // 单条内同时命中多个维度关键词（且篇幅够长）
  const dimHits = DIM_HINTS.filter((d) => d.re.test(t)).map((d) => d.prefix);
  if (dimHits.length >= 3 && t.length >= 80) {
    return {
      suspect: true,
      reason: `单条同时触及多维度（${dimHits.join("/")}），宜按维度拆条`,
      analysis: { ...analyzeSplitHint(t), suggestPrefixes: dimHits },
    };
  }
  return { suspect: false, reason: null, analysis: analyzeSplitHint(t) };
}

/**
 * @param {{ 序号?: string, 栏目?: string, 归纳提炼规则?: string }[]} rows
 */
export function renderSplitHintsMarkdown(rows, sourceName) {
  const lines = [
    "# 拆条提示（程序生成 · 供 AI 提炼必读）",
    "",
    `> 来源：\`${sourceName || ""}\``,
    "> **硬约束**：下列「建议至少拆 N 条」的条目，禁止收成一条 `### ID`；不同维度换前缀。",
    "",
  ];

  let any = false;
  for (const row of rows || []) {
    const rule = row.归纳提炼规则 || "";
    if (!rule.trim()) continue;
    const h = analyzeSplitHint(rule);
    const title = row.序号 ? `条目 ${row.序号}` : "条目";
    lines.push(`## ${title}${row.栏目 ? ` · ${row.栏目}` : ""}`, "");
    lines.push(`- 要点数：**${h.pointCount}**`);
    lines.push(
      `- 建议至少拆：**${h.suggestMinRules}** 条${h.needsSplit ? "（必须拆）" : ""}`,
    );
    if (h.suggestPrefixes.length) {
      lines.push(`- 建议涉及前缀：${h.suggestPrefixes.map((p) => `\`${p}_*\``).join("、")}`);
    }
    if (h.points.length) {
      lines.push("", "| # | 要点摘要 | 建议前缀 |");
      lines.push("|---|----------|----------|");
      for (const p of h.points) {
        const abs = p.text.length > 60 ? `${p.text.slice(0, 60)}…` : p.text;
        lines.push(
          `| ${p.index} | ${abs.replace(/\|/g, "\\|")} | ${p.suggestPrefixes.join("/")} |`,
        );
      }
    }
    lines.push("");
    if (h.needsSplit) any = true;
  }

  if (!any) {
    lines.push("（本批未检测到明显多要点条目；仍须按维度拆分复合表述。）", "");
  }
  return lines.join("\n");
}
