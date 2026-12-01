/**
 * 模板画像：从类别模板 docx 提取「结构 + 应有要素」，用于审核时比对方案是否符合模板要求。
 *
 * 提取内容（只取结构与文字，不取表格数据）：
 *   - 章节树：一级章（第N章 xxx）与二级节（N.M xxx）
 *   - 前置要素：目录、项目编号、标题、文档属性、文档变更历史、本地修改变更说明等（按关键词）
 *   - 表格清单：题注 + 表头列名（仅判「有没有这张表」，不比对数据）
 *   - 附件：附件章节标题
 *   - 内嵌 Excel 基准：模板内嵌工作簿的锚点文件名 + Sheet 名 + 表头（模板未嵌入时为空数组，审核跳过）
 *
 * 比对输出 BUILTIN_TPL_*：
 *   SECTION_MISSING / SECTION_ORDER / FRONT_MISSING / TABLE_MISSING / ATTACH_MISSING
 *   以及内嵌附件比对：ATTACH_WORKBOOK_MISSING / _WORKBOOK_EXTRA / _SHEET_MISSING / _SHEET_EXTRA / _HEADER_MISMATCH
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseDocx } from "./parse/docx.js";
import { extractEmbeddedStructures } from "./audit/attachments.js";
import { getFileBuffer } from "./parse/safe_zip.js";

/** 前置要素关键词（模板出现即视为方案应具备；同义项只保留规范名） */
const FRONT_KEYS = [
  "项目编号",
  "文档属性",
  "文档变更历史清单",
  "本地修改变更说明",
  "目录",
];
/** 同义归并：命中任一别名即视作该要素存在 */
const FRONT_ALIASES = {
  文档变更历史清单: ["文档变更历史", "变更历史清单", "修订记录"],
};

function norm(t) {
  return String(t || "")
    .replace(/\s+/g, "")
    .replace(/^[（(]?[一二三四五六七八九十百零\d]+[）)]?[、.．:：\s]*/, "")
    .replace(/^第?[一二三四五六七八九十百零\d]+[章节部分篇][、.．:：\s]*/, "")
    .replace(/[「」『』【】（）()：:，,。.·\-—_]/g, "")
    .toLowerCase();
}

/** Markdown 表格块 → 二维数组（与 rules_extract 的解析口径一致） */
function tableRows(text) {
  const rows = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("|")) continue;
    const cells = line
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, "|").trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows;
}

/**
 * @param {object} parsed parseDocx 结果
 * @param {{ category?: string, source?: string }} meta
 */
export function buildTemplateProfile(parsed, meta = {}) {
  const nodes = parsed.nodes || [];
  const chapters = [];
  const sections = [];
  const tables = [];
  const frontKeys = new Set();
  let lastCaption = "";
  let inFront = true;

  for (const node of nodes) {
    const text = String(node.text || "").trim();
    // 前置要素归一化匹配：容忍题注加空格（「目 录」「文 档 属 性」）与标点装饰
    const frontHit = (t) => {
      const nt = norm(t);
      return FRONT_KEYS.some((k) =>
        [k, ...(FRONT_ALIASES[k] || [])].map(norm).some((x) => x && nt.includes(x)),
      );
    };
    if (node.node_type === "heading" && node.heading_kind === "chapter") {
      inFront = false;
      chapters.push({ title: text, key: norm(text) });
      lastCaption = "";
      continue;
    }
    if (node.node_type === "heading" && node.heading_kind === "subsection") {
      sections.push({ title: text, key: norm(text) });
      lastCaption = "";
      continue;
    }
    if (node.node_type === "figure" && node.heading_kind === "table_caption") {
      lastCaption = text;
      continue;
    }
    if (node.node_type === "table") {
      const rows = tableRows(text);
      if (!rows.length) continue;
      tables.push({
        caption: lastCaption || "",
        headers: rows[0].map((h) => String(h || "").trim()),
        key: rows[0].map(norm).join("|"),
        inFront,
      });
      // 表格文本也参与前置要素识别（属性表/变更历史常只存在于表内或表头行）
      if (inFront && frontHit(text)) {
        for (const k of FRONT_KEYS) {
          const names = [k, ...(FRONT_ALIASES[k] || [])].map(norm);
          if (names.some((x) => x && norm(text).includes(x))) frontKeys.add(k);
        }
      }
      lastCaption = "";
      continue;
    }
    if (inFront && frontHit(text)) {
      for (const k of FRONT_KEYS) {
        const names = [k, ...(FRONT_ALIASES[k] || [])].map(norm);
        if (names.some((x) => x && norm(text).includes(x))) frontKeys.add(k);
      }
    }
  }

  const attachmentTitles = sections
    .map((s) => s.title)
    .concat(chapters.map((c) => c.title))
    .filter((t) => /^附件|附录/.test(t));

  return {
    category: meta.category || "",
    source: meta.source || "",
    sourceSha1: meta.sourceSha1 || "",
    version: meta.version || "",
    status: meta.status || "provisional",
    generatedAt: new Date().toISOString(),
    title: parsed.title || "",
    // 目录识别：解析器结构性证据（TOC 域/目录样式/目录内容控件）优先，归一化文本兜底
    hasToc:
      parsed.toc_detected === true ||
      norm(String(parsed.markdown || "").slice(0, 8000)).includes("目录"),
    cover: {
      hasProjectNo: /项目编号|项目编码|文件编号/.test(String(parsed.markdown || "").slice(0, 4000)),
    },
    frontKeys: [...frontKeys],
    chapters,
    sections,
    tables,
    attachmentTitles,
    // 内嵌 Excel 基准：模板嵌入才提取；空数组 = 模板无内嵌 Excel，审核不做附件结构比对
    attachments: Array.isArray(meta.attachments) ? meta.attachments : [],
    counts: {
      chapters: chapters.length,
      sections: sections.length,
      tables: tables.length,
    },
  };
}

export function renderTemplateProfileMd(profile) {
  const lines = [
    `# 模板画像 · ${profile.category || "未分类"}`,
    "",
    `> 来源模板：\`${profile.source}\` · 生成时间：${new Date().toLocaleString("zh-CN")}`,
    "> 用途：审核时比对方案是否具备模板要求的章节、前置要素与表格（**只比结构与表头，不取表格数据**）。",
    "",
    `- 一级章节：**${profile.counts.chapters}** 个`,
    `- 二级章节：**${profile.counts.sections}** 个`,
    `- 表格：**${profile.counts.tables}** 张`,
    `- 前置要素：${profile.frontKeys.length ? profile.frontKeys.join("、") : "（未识别）"}`,
    `- 目录：${profile.hasToc ? "有" : "无"} · 项目编号：${profile.cover.hasProjectNo ? "有" : "无"}`,
    "",
    "## 章节结构",
    "",
    ...profile.chapters.map((c, i) => {
      const subs = profile.sections.filter((s) => s.title.includes(`${i + 1}.`));
      return [
        `- ${c.title}`,
        ...subs.map((s) => `  - ${s.title}`),
      ].join("\n");
    }),
    "",
    "## 应有表格（表头）",
    "",
    "| # | 题注 | 表头 |",
    "|---|------|------|",
    ...profile.tables.map(
      (t, i) => `| ${i + 1} | ${t.caption || "（无题注）"} | ${t.headers.join(" / ")} |`,
    ),
    "",
    "## 附件",
    "",
    profile.attachmentTitles.length
      ? profile.attachmentTitles.map((t) => `- ${t}`).join("\n")
      : "（模板未含附件章节）",
    "",
    "## 内嵌 Excel 基准（审核时比对 Sheet 名与表头）",
    "",
    ...(profile.attachments || []).length
      ? profile.attachments.flatMap((a) => [
          `- **${a.anchor || a.file}**（${(a.sheets || []).length} 张 Sheet）`,
          ...(a.sheets || []).map(
            (s) => `  - ${s.name}：${(s.headers || []).join(" / ") || "（无表头）"}`,
          ),
        ])
      : ["（模板未嵌入 Excel → 审核时不做附件表结构比对）"],
    "",
  ];
  return lines.join("\n");
}

function planHeadings(parsed) {
  return (parsed?.nodes || [])
    .filter((n) => n.node_type === "heading")
    .map((n) => ({ text: n.text, key: norm(n.text), kind: n.heading_kind }));
}

function planTables(parsed) {
  const out = [];
  let lastCaption = "";
  for (const n of parsed?.nodes || []) {
    if (n.node_type === "figure" && n.heading_kind === "table_caption") {
      lastCaption = n.text;
      continue;
    }
    if (n.node_type === "table") {
      const rows = tableRows(n.text);
      if (rows.length) out.push({ caption: lastCaption, headers: rows[0].map(norm) });
      lastCaption = "";
    }
  }
  return out;
}

/**
 * 方案 ↔ 模板画像 比对
 * @returns {{ issues: object[], stats: object }}
 */
export function comparePlanToTemplate(parsed, profile, profileName, planAttachments = []) {
  const issues = [];
  const heads = planHeadings(parsed);
  const headKeys = heads.map((h) => h.key).filter(Boolean);
  // 章级匹配只看一级标题，避免二级小节（如「5.1 测评方法」）误顶替整章
  const chapterHeads = heads.filter((h) => h.kind === "chapter");
  const chapterKeys = (chapterHeads.length ? chapterHeads : heads)
    .map((h) => h.key)
    .filter(Boolean);
  const fullText = norm((parsed?.nodes || []).map((n) => n.text || "").join(" "));
  const mk = (partial) => ({
    sentence_id: "",
    dimension: "方案完整性",
    severity: "",
    location: "方案结构",
    section_path: ["方案结构"],
    source: "builtin-template",
    ...partial,
  });

  // 1) 缺章
  const missing = profile.chapters.filter(
    (c) => !chapterKeys.some((h) => h.includes(c.key) || c.key.includes(h)),
  );
  for (const c of missing) {
    issues.push(
      mk({
        rule_id: "BUILTIN_TPL_SECTION_MISSING",
        rule_title: `模板要求的章节缺失（${profileName}）`,
        // 严重度不擅自标注：现网规则未定义严重度，报告/标注一律以规则与审查人员
        // 显式给出的 severity 为准（normalizeIssue 回填也只认规则定义）。
        original: `缺少章节：${c.title}`,
        reason: `[模板比对 · ${profileName}] 模板含「${c.title}」，方案未检测到对应章节标题。`,
        suggestion: `按模板补充「${c.title}」章；若确不适用，请在该位置说明不适用的理由。`,
        location: `方案结构 · ${c.title}`,
      }),
    );
  }

  // 2) 章顺序（仅在全部存在时判定）
  if (!missing.length && profile.chapters.length > 1) {
    const seq = profile.chapters.map((c) =>
      chapterKeys.findIndex((h) => h.includes(c.key) || c.key.includes(h)),
    );
    const sorted = [...seq].sort((a, b) => a - b);
    if (seq.join(",") !== sorted.join(",")) {
      issues.push(
        mk({
          rule_id: "BUILTIN_TPL_SECTION_ORDER",
          rule_title: `章节顺序与模板不一致（${profileName}）`,
          original: `章序：${profile.chapters.map((c) => c.title).join(" → ")}`,
          reason: `[模板比对 · ${profileName}] 方案章序与模板不一致，评审时易被判为结构不符。`,
          suggestion: "按模板顺序调整章节；确需调整的，在方案编制说明中写明理由。",
        }),
      );
    }
  }

  // 3) 前置要素（只在前部节点内判定，避免正文偶现「目录」等词导致漏报）
  const frontHead = norm(heads.slice(0, 40).map((h) => h.text).join(" "));
  const frontText = norm(
    (parsed?.nodes || []).slice(0, 80).map((n) => n.text || "").join(" "),
  );
  const frontPool = `${frontHead}${frontText}`;
  for (const k of profile.frontKeys || []) {
    if (k === "目录" && profile.hasToc) continue; // 目录由下段单独判定
    const names = [k, ...(FRONT_ALIASES[k] || [])].map(norm);
    if (!names.some((x) => x && frontPool.includes(x))) {
      issues.push(
        mk({
          rule_id: "BUILTIN_TPL_FRONT_MISSING",
          rule_title: `模板要求的前置要素缺失（${profileName}）`,
          original: `缺少：${k}`,
          reason: `[模板比对 · ${profileName}] 模板在文首包含「${k}」，方案前部未检测到。`,
          suggestion: `在封面/文首补充「${k}」；表格类要素需给出对应表格。`,
          location: `封面前置要素 · ${k}`,
        }),
      );
    }
  }
  if (profile.hasToc && !frontPool.includes(norm("目录"))) {
    issues.push(
      mk({
        rule_id: "BUILTIN_TPL_FRONT_MISSING",
        rule_title: `模板要求的前置要素缺失（${profileName}）`,
        original: "缺少：目录",
        reason: `[模板比对 · ${profileName}] 模板含目录，方案未检测到目录。`,
        suggestion: "在正文前插入目录（Word 域自动生成），并更新页码。",
        location: "封面前置要素 · 目录",
      }),
    );
  }

  // 4) 应有表格（按表头签名匹配，不看数据）
  const plans = planTables(parsed);
  const hit = new Set();
  const missTables = [];
  for (const t of profile.tables || []) {
    const sig = (t.headers || []).map(norm).filter(Boolean);
    const matched = plans.findIndex((p, idx) => {
      if (hit.has(idx)) return false;
      const ph = p.headers.filter(Boolean);
      if (!sig.length || !ph.length) return false;
      const shared = sig.filter((h) => ph.some((x) => x.includes(h) || h.includes(x))).length;
      // 表头至少重合 2 列；仅当双方都是两列表（如「项目/内容」）时允许 1 列重合
      const twoCol = sig.length <= 2 && ph.length <= 2;
      return shared >= 2 || (twoCol && shared >= 1);
    });
    if (matched >= 0) hit.add(matched);
    else missTables.push(t);
  }
  for (const t of missTables) {
    issues.push(
      mk({
        rule_id: "BUILTIN_TPL_TABLE_MISSING",
        rule_title: `模板要求的表格缺失（${profileName}）`,
        original: `${t.caption || "（无题注）"}：${t.headers.join(" / ")}`,
        reason: `[模板比对 · ${profileName}] 模板含该表（表头：${t.headers.join(" / ")}），方案未检测到同表头表格。`,
        suggestion: "按模板补齐该表，并在正文中以「表N」题注引用。",
        location: `方案表格 · ${t.caption || t.headers[0] || "未命名"}`,
      }),
    );
  }

  // 5) 附件章节
  if ((profile.attachmentTitles || []).length && !/附件|附录/.test(fullText)) {
    issues.push(
      mk({
        rule_id: "BUILTIN_TPL_ATTACH_MISSING",
        rule_title: `模板要求的附件章节缺失（${profileName}）`,
        original: "缺少：附件章",
        reason: `[模板比对 · ${profileName}] 模板含附件章节（${profile.attachmentTitles.join("、")}），方案未检测到。`,
        suggestion: "增设附件章，按模板列明附件清单与内容。",
        location: "方案结构 · 附件",
      }),
    );
  }

  // 6) 内嵌 Excel 附件结构比对（模板含内嵌基准时启用；模板未嵌入 → 跳过，不比对）
  const tplAtts = profile.attachments || [];
  if (tplAtts.length) {
    const planEmbedded = (planAttachments || []).filter(
      (a) => a.source === "docx内嵌" && !a.error,
    );
    const used = new Set();
    const sheetHeaders = (rows) => {
      const first = (rows || []).find((r) =>
        (r || []).some((c) => String(c || "").trim()),
      );
      return (first || []).map((c) => String(c || "").trim()).filter(Boolean);
    };
    // 三级匹配：① 锚点文件名 → ② 附件编号 → ③ Sheet 名重合度 → ④ 文档序号兜底
    const matchPlan = (t) => {
      const take = (pred) => {
        const i = planEmbedded.findIndex((p) => !used.has(planEmbedded.indexOf(p)) && pred(p));
        if (i >= 0) {
          used.add(i);
          return { p: planEmbedded[i], i };
        }
        return { p: null, i: -1 };
      };
      const tAnchor = norm(t.anchor || "");
      if (tAnchor) {
        const r = take((p) => norm(p.anchor || "").includes(tAnchor));
        if (r.p) return { ...r, how: "文件名" };
      }
      const noM = /附件(\d+)/.exec(t.anchor || "");
      if (noM) {
        const re = new RegExp(`附件${noM[1]}(?!\\d)`);
        const r = take((p) => re.test(String(p.anchor || "")));
        if (r.p) return { ...r, how: "附件编号" };
      }
      const tNames = new Set((t.sheets || []).map((s) => norm(s.name)).filter(Boolean));
      if (tNames.size) {
        let best = { i: -1, score: 0 };
        planEmbedded.forEach((p, i) => {
          if (used.has(i)) return;
          const pNames = (p.sheets || []).map((s) => norm(s.name)).filter(Boolean);
          if (!pNames.length) return;
          const shared = pNames.filter((n) => tNames.has(n)).length;
          const score = shared / Math.max(1, Math.min(tNames.size, pNames.length));
          if (score > best.score) best = { i, score };
        });
        if (best.score >= 0.5) {
          used.add(best.i);
          return { p: planEmbedded[best.i], i: best.i, how: "Sheet名" };
        }
      }
      const r = take((p) => p.index === t.index);
      if (r.p) return { ...r, how: "文档序号" };
      return { p: null, i: -1, how: "" };
    };

    for (const t of tplAtts) {
      const { p: hit, how } = matchPlan(t);
      if (!hit) {
        issues.push(
          mk({
            rule_id: "BUILTIN_TPL_ATTACH_WORKBOOK_MISSING",
            rule_title: `模板要求的内嵌附件缺失（${profileName}）`,
            original: t.anchor || t.file,
            reason: `[模板比对 · ${profileName}] 模板要求内嵌附件「${t.anchor || t.file}」（${(t.sheets || []).length} 张 Sheet），方案中未找到对应工作簿。`,
            suggestion: "按模板嵌入对应 Excel 附件（文件名与 Sheet 结构保持一致）。",
            location: `方案附件 · ${t.anchor || t.file}`,
          }),
        );
        continue;
      }
      const label = `附件${hit.index}〈${hit.file}〉`;
      const matchNote = how === "文档序号" ? "（按文档序号匹配，建议核对文件名是否与模板一致）" : "";
      const pSheets = hit.sheets || [];
      const usedSheets = new Set();
      for (const ts of t.sheets || []) {
        const tn = norm(ts.name);
        const pi = pSheets.findIndex(
          (ps) =>
            !usedSheets.has(ps.name) &&
            (norm(ps.name) === tn ||
              norm(ps.name).includes(tn) ||
              tn.includes(norm(ps.name))),
        );
        if (pi < 0) {
          issues.push(
            mk({
              rule_id: "BUILTIN_TPL_ATTACH_SHEET_MISSING",
              rule_title: `模板要求的附件 Sheet 缺失（${profileName}）`,
              original: `${label} 缺 Sheet「${ts.name}」`,
              reason: `[模板比对 · ${profileName}] 模板要求该附件含 Sheet「${ts.name}」（表头：${(ts.headers || []).join(" / ") || "—"}），方案工作簿中未找到。${matchNote}`,
              suggestion: "在该附件工作簿中补建对应 Sheet，并按模板设置表头。",
              location: `${label} · Sheet「${ts.name}」`,
            }),
          );
          continue;
        }
        usedSheets.add(pSheets[pi].name);
        const th = (ts.headers || []).filter(Boolean);
        const ph = sheetHeaders(pSheets[pi].rows);
        if (th.length && ph.length) {
          const shared = th.filter((h) => ph.some((x) => x.includes(h) || h.includes(x))).length;
          const twoCol = th.length <= 2 && ph.length <= 2;
          if (shared < 2 && !(twoCol && shared >= 1)) {
            issues.push(
              mk({
                rule_id: "BUILTIN_TPL_ATTACH_HEADER_MISMATCH",
                rule_title: `附件 Sheet 表头与模板不一致（${profileName}）`,
                original: `实际表头：${ph.join(" / ")}`,
                reason: `[模板比对 · ${profileName}] Sheet「${ts.name}」表头不一致。模板：${th.join(" / ")}；方案：${ph.join(" / ")}。${matchNote}`,
                suggestion: "按模板调整该 Sheet 表头（列名与顺序保持一致）。",
                location: `${label} · Sheet「${ts.name}」`,
              }),
            );
          }
        }
      }
      const extraSheets = pSheets.filter(
        (ps) =>
          !usedSheets.has(ps.name) &&
          (ps.rows || []).some((r) => (r || []).some((c) => String(c || "").trim())),
      );
      if (extraSheets.length) {
        issues.push(
          mk({
            rule_id: "BUILTIN_TPL_ATTACH_SHEET_EXTRA",
            rule_title: `附件含模板之外的 Sheet（${profileName}）`,
            original: `多出 Sheet：${extraSheets.map((s) => s.name).join("、")}`,
            reason: `[模板比对 · ${profileName}] 方案工作簿含模板没有的 Sheet：${extraSheets.map((s) => `「${s.name}」`).join("、")}。${matchNote}`,
            suggestion: "确认是否需要；不在模板范围内的 Sheet 应删除或在编制说明中解释。",
            location: label,
          }),
        );
      }
    }
    const extraBooks = planEmbedded.filter((p, i) => !used.has(i));
    if (extraBooks.length) {
      issues.push(
        mk({
          rule_id: "BUILTIN_TPL_ATTACH_WORKBOOK_EXTRA",
          rule_title: `方案含模板之外的内嵌附件（${profileName}）`,
          original: `多出附件：${extraBooks.map((p) => p.anchor || p.file).join("、")}`,
          reason: `[模板比对 · ${profileName}] 方案内嵌了模板没有的 Excel 附件：${extraBooks.map((p) => `「${p.anchor || p.file}」`).join("、")}。`,
          suggestion: "确认是否为模板要求的附件；多余附件应删除或在编制说明中解释。",
          location: "方案附件",
        }),
      );
    }
  }

  return {
    issues,
    stats: {
      chapters: profile.chapters.length,
      chaptersMissing: missing.length,
      frontMissing: issues.filter((i) => i.rule_id === "BUILTIN_TPL_FRONT_MISSING").length,
      tables: (profile.tables || []).length,
      tablesMissing: missTables.length,
      attachBooks: tplAtts.length,
      attachIssues: issues.filter((i) => /_ATTACH_(WORKBOOK|SHEET|HEADER)/.test(i.rule_id)).length,
    },
  };
}

/** 写出模板画像（JSON + 人读 md）；文件名统一英文 */
export function writeTemplateProfile(dir, profile, mdText) {
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, "template_profile.json");
  const mdPath = path.join(dir, "template_profile.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify(profile, null, 2)}\n`, "utf-8");
  fs.writeFileSync(mdPath, mdText, "utf-8");
  return { jsonPath, mdPath };
}

/**
 * 派生「表结构规则」md：模板每张表一条规则（表头/列数/位置），供报告引用依据与人工核对。
 * 判定仍由算法 BUILTIN_TPL_TABLE_MISSING 执行；模板改版后重跑 template-extract 整文件覆盖，勿手工编辑。
 */
export function renderTableRuleMd(profile) {
  const tables = profile.tables || [];
  const lines = [];
  lines.push(`# 表结构规则 · ${profile.category || "（未分类）"}（派生 · 只读）`);
  lines.push("");
  lines.push(
    `> 来源模板：\`${profile.source || ""}\` · 版本：${profile.version || "（未标注）"} · 指纹：${(profile.sourceSha1 || "").slice(0, 12)} · 状态：${profile.status || "provisional"}`,
  );
  lines.push("> 生成：`template-extract` 自动派生；**模板改版后重跑覆盖本文件，勿手工编辑**。");
  lines.push(
    "> 判定：由算法 `BUILTIN_TPL_TABLE_MISSING` 执行（表头模糊匹配：重合 ≥2 列；双方均 ≤2 列时允许 1 列）。语义审勿重复报「表格缺失」。",
  );
  lines.push("");
  if (!tables.length) {
    lines.push("（模板未提取到表格）");
    return `${lines.join("\n")}\n`;
  }
  tables.forEach((t, i) => {
    const id = `TPL_TBL_${String(i + 1).padStart(2, "0")}`;
    const headers = (t.headers || []).map((h) => String(h || "").trim());
    const name = t.caption || `表头首列「${headers[0] || "未命名"}」`;
    lines.push(`### ${id} ${name}`);
    lines.push("");
    lines.push(`- 位置：${t.inFront ? "前置（正文前）" : "正文"}`);
    lines.push(`- 列数：${headers.length}`);
    lines.push(`- 表头：${headers.join(" / ") || "（空）"}`);
    lines.push("");
  });
  return `${lines.join("\n")}\n`;
}

/** 读取模板画像（档案里没有则 null） */
export function loadTemplateProfile(profileDir) {
  // 英文名优先；兼容旧中文文件名
  const candidates = ["template_profile.json", "模板画像.json"];
  const p = candidates
    .map((n) => path.join(profileDir, n))
    .find((f) => fs.existsSync(f));
  if (!p) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

/** 供 CLI：从模板 docx 生成画像（带 sha1 指纹与版本，便于模板定版后重提）；含内嵌 Excel 基准 */
export async function templateProfileFromDocx(input, meta) {
  const abs = path.resolve(input);
  const parsed = await parseDocx(abs);
  const sourceSha1 = crypto
    .createHash("sha1")
    .update(getFileBuffer(abs))
    .digest("hex");
  // 模板内嵌 Excel → 结构基准（锚点 + Sheet 名 + 表头）；无内嵌时为空数组
  let attachments = [];
  try {
    attachments = await extractEmbeddedStructures(abs);
  } catch {
    attachments = [];
  }
  return buildTemplateProfile(parsed, { ...meta, source: input, sourceSha1, attachments });
}

/** 新旧画像差异（模板改版后用于提示需重提哪些内容） */
export function diffTemplateProfiles(oldP, newP) {
  if (!oldP) return null;
  const keySet = (arr, pick) => new Set((arr || []).map(pick));
  const diffSet = (a, b) => {
    const added = [...b].filter((x) => !a.has(x));
    const removed = [...a].filter((x) => !b.has(x));
    return { added, removed };
  };
  const ch = diffSet(
    keySet(oldP.chapters, (c) => c.title),
    keySet(newP.chapters, (c) => c.title),
  );
  const tb = diffSet(
    keySet(oldP.tables, (t) => `${t.caption || ""}|${t.headers.join("/")}`),
    keySet(newP.tables, (t) => `${t.caption || ""}|${t.headers.join("/")}`),
  );
  const fr = diffSet(new Set(oldP.frontKeys || []), new Set(newP.frontKeys || []));
  return {
    // 旧画像无指纹（升级前生成）时视为「首次记录」，不算模板变化
    shaChanged: Boolean(oldP.sourceSha1) && oldP.sourceSha1 !== newP.sourceSha1,
    firstFingerprint: !oldP.sourceSha1,
    chaptersAdded: ch.added,
    chaptersRemoved: ch.removed,
    tablesAdded: tb.added,
    tablesRemoved: tb.removed,
    frontAdded: fr.added,
    frontRemoved: fr.removed,
    sectionsDelta: (newP.counts?.sections || 0) - (oldP.counts?.sections || 0),
  };
}
