import path from "node:path";
import { parseXmlTree } from "../_shared/xml_util.js";
import { getDocxZip, readZipText, assertFileSafe } from "../_shared/docx_source.js";
const CHAPTER_RE = /^第[一二三四五六七八九十百\d]+章\s*.+/;
const SUBSECTION_RE = /^(\d+\.\d+)\s*.+/;
const FIGURE_RE = /^(?:【)?图\s*\d+[:：]/;
const TABLE_CAPTION_RE = /^(?:【)?表\s*\d+[:：]/;
const PERIOD_RE = /(\d{4}\s*年\s*(?:上|下)?半年|\d{4}\s*年\s*第[一二三四五六七八九十\d]+季度|\d{4}\s*年)/;
function tagName(tag) {
  return tag.includes(":") ? tag.split(":")[1] : tag;
}
function findBody(root) {
  const walk = (el) => {
    if (tagName(el.tag) === "body") return el;
    for (const c of el.children) {
      if (typeof c === "string") continue;
      const found = walk(c);
      if (found) return found;
    }
    return null;
  };
  return walk(root);
}
function paragraphText(p) {
  const parts = [];
  const walk = (el) => {
    if (typeof el === "string") return;
    const name = tagName(el.tag);
    if (name === "tab") {
      parts.push("	");
      return;
    }
    if (name === "br" || name === "cr") {
      parts.push("\n");
      return;
    }
    if (name === "t") {
      for (const c of el.children) {
        if (typeof c === "string") parts.push(c);
      }
      return;
    }
    for (const c of el.children) walk(c);
  };
  walk(p);
  return parts.join("").replace(/\s+/g, " ").trim();
}
function paragraphStyle(p) {
  const walk = (el) => {
    if (tagName(el.tag) === "pStyle") {
      return el.attrs["w:val"] || el.attrs["val"] || "";
    }
    for (const c of el.children) {
      if (typeof c === "string") continue;
      const s = walk(c);
      if (s) return s;
    }
    return "";
  };
  return walk(p);
}
function headingLevelFromStyle(style) {
  const lower = (style || "").toLowerCase();
  for (let lvl = 1; lvl <= 4; lvl++) {
    if (lower.includes(`heading${lvl}`) || lower.includes(`heading ${lvl}`) || style.includes(`\u6807\u9898 ${lvl}`) || style.includes(`\u6807\u9898${lvl}`)) {
      return lvl;
    }
  }
  return 0;
}
function classifyHeading(text) {
  text = text.trim();
  const m = text.match(SUBSECTION_RE);
  if (m) return [2, m[1], "subsection"];
  if (CHAPTER_RE.test(text)) {
    const chap = text.match(/第([一二三四五六七八九十百\d]+)章/);
    const key = chap ? chap[1] : text.slice(0, 8);
    return [1, `ch_${key}`, "chapter"];
  }
  if (FIGURE_RE.test(text)) return [0, "", "figure"];
  if (TABLE_CAPTION_RE.test(text)) return [0, "", "table_caption"];
  return [0, "", "other"];
}
function extractReportPeriod(title, nodes) {
  const m = title.match(PERIOD_RE);
  if (m) return m[1].replace(/\s+/g, "");
  for (const node of nodes.slice(0, 30)) {
    const nm = node.text.match(PERIOD_RE);
    if (nm) return nm[1].replace(/\s+/g, "");
  }
  return "";
}
function extractSubject(title) {
  const cleaned = String(title || "").replace(/\.(docx|md|txt)$/i, "").trim();
  return cleaned || "未识别";
}

/** Word Title/标题 样式（中文版常显示为「标题」，区别于「标题 1」层级） */
function isTitleStyle(style) {
  return /^(title|文档标题|标题)$/i.test(String(style || "").trim());
}

/** 章节/编号标题形态：这些段落即使含「报告/研究」也不是文档标题（如「第三章 研究方法」） */
function isSectionHeadingShape(text) {
  return (
    CHAPTER_RE.test(text) ||
    SUBSECTION_RE.test(text) ||
    /^[一二三四五六七八九十百零]+[、.．]/.test(text) ||
    /^\d+[、.．]\s*\S/.test(text)
  );
}

/**
 * 文档标题探测：只看 body 顶层前 12 个段落，Title/标题样式优先；
 * 启发式（含「报告/研究」且 <80 字）跳过章节标题形态，
 * 避免「第三章 研究方法」被误判为文档标题。兜底回退文件名。
 */
function detectDocTitle(body, fallbackTitle) {
  const topParas = [];
  for (const child of body.children) {
    if (typeof child === "string") continue;
    if (tagName(child.tag) !== "p") continue;
    const t = paragraphText(child);
    if (!t) continue;
    topParas.push({ text: t, style: paragraphStyle(child) });
    if (topParas.length >= 12) break;
  }
  for (const { text, style } of topParas) {
    if (text.length < 80 && isTitleStyle(style)) return text;
  }
  for (const { text } of topParas) {
    if (
      text.length < 80 &&
      (text.includes("报告") || text.includes("研究")) &&
      !isSectionHeadingShape(text)
    ) {
      return text;
    }
  }
  return fallbackTitle;
}
function tableToMarkdown(tbl, index) {
  const rows = [];
  for (const child of tbl.children) {
    if (typeof child === "string") continue;
    if (tagName(child.tag) !== "tr") continue;
    const cells = [];
    for (const cell of child.children) {
      if (typeof cell === "string") continue;
      if (tagName(cell.tag) !== "tc") continue;
      const texts = [];
      const collect = (el) => {
        if (typeof el === "string") return;
        if (tagName(el.tag) === "p") {
          const t = paragraphText(el);
          if (t) texts.push(t);
        }
        for (const c of el.children) collect(c);
      };
      collect(cell);
      cells.push(texts.join(" ").replace(/\n/g, " "));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return `\u3010\u8868${index}\u3011\uFF08\u7A7A\u8868\uFF09`;
  if (rows.length === 1) return `\u3010\u8868${index}\u3011${rows[0].join(" | ")}`;
  const header = rows[0];
  const sep = header.map(() => "---");
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`)
  ];
  return `\u3010\u8868${index}\u3011
${lines.join("\n")}`;
}
async function parseDocx(filePath) {
  const abs = path.resolve(String(filePath));
  assertFileSafe(abs);
  const zip = await getDocxZip(abs);
  const docXml = await readZipText(zip, "word/document.xml", { required: true });
  if (!docXml) throw new Error(`\u65E0\u6CD5\u8BFB\u53D6 word/document.xml: ${abs}`);
  const root = parseXmlTree(docXml);
  const body = findBody(root);
  if (!body) throw new Error("document.xml \u4E2D\u672A\u627E\u5230 w:body");
  const nodes = [];
  const mdLines = [];
  let tableIdx = 0;
  const fallbackTitle = path.basename(abs, path.extname(abs));
  const title = detectDocTitle(body, fallbackTitle);
  let currentSectionKey = "front";
  for (const block of body.children) {
    if (typeof block === "string") continue;
    const name = tagName(block.tag);
    if (name === "p") {
      const text = paragraphText(block);
      if (!text) continue;
      const styleLevel = headingLevelFromStyle(paragraphStyle(block));
      const [clsLevel, clsKey, kind] = classifyHeading(text);
      if (FIGURE_RE.test(text)) {
        nodes.push({
          node_type: "figure",
          text,
          section_key: currentSectionKey
        });
        mdLines.push(text);
        continue;
      }
      if (kind === "chapter" || styleLevel === 1 && clsLevel === 0) {
        currentSectionKey = clsKey || `ch_${nodes.length}`;
        nodes.push({
          node_type: "heading",
          text,
          level: 1,
          section_key: currentSectionKey,
          heading_kind: "chapter"
        });
        mdLines.push(`# ${text}`);
        continue;
      }
      if (kind === "subsection" || styleLevel >= 2 && SUBSECTION_RE.test(text)) {
        const m = text.match(SUBSECTION_RE);
        currentSectionKey = clsKey || m?.[1] || text.slice(0, 12);
        nodes.push({
          node_type: "heading",
          text,
          level: 2,
          section_key: currentSectionKey,
          heading_kind: "subsection"
        });
        mdLines.push(`## ${text}`);
        continue;
      }
      if (TABLE_CAPTION_RE.test(text)) {
        nodes.push({
          node_type: "figure",
          text,
          section_key: currentSectionKey,
          heading_kind: "table_caption"
        });
        mdLines.push(text);
        continue;
      }
      nodes.push({
        node_type: "paragraph",
        text,
        section_key: currentSectionKey
      });
      mdLines.push(text);
    } else if (name === "tbl") {
      tableIdx += 1;
      const md = tableToMarkdown(block, tableIdx);
      nodes.push({
        node_type: "table",
        text: md,
        section_key: currentSectionKey
      });
      mdLines.push(md);
    }
  }
  return {
    title,
    report_period: extractReportPeriod(title, nodes),
    subject: extractSubject(title),
    markdown: mdLines.join("\n\n"),
    nodes,
    source_path: abs
  };
}
function buildStructureTree(parsed) {
  const tree = [];
  let current = null;
  for (const node of parsed.nodes) {
    if (node.node_type === "heading" && node.heading_kind === "chapter") {
      current = {
        chapter: node.text,
        section_key: node.section_key || "",
        subsections: []
      };
      tree.push(current);
    } else if (node.node_type === "heading" && node.heading_kind === "subsection") {
      const entry = {
        title: node.text,
        section_key: node.section_key || ""
      };
      if (current) current.subsections.push(entry);
      else
        tree.push({
          chapter: "(\u65E0\u7AE0\u6807\u9898)",
          subsections: [entry]
        });
    }
  }
  return tree;
}
export {
  CHAPTER_RE,
  FIGURE_RE,
  PERIOD_RE,
  SUBSECTION_RE,
  TABLE_CAPTION_RE,
  buildStructureTree,
  extractReportPeriod,
  extractSubject,
  parseDocx
};
