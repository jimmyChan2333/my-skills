import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { decodeXmlText } from "../_shared/xml_text.js";
import { loadZipSafe, readZipText } from "./safe_zip.js";
const CHAPTER_RE = /^第[一二三四五六七八九十百\d]+章\s*.+/;
/** 单数字章节标题：需求文档常用「1 概述」「2、背景」体例（列表项通常带句读或更长） */
const CHAPTER_NUM_RE = /^([1-9]\d?)[\s、．.]\s*(\S{2,30})$/;
const SUBSECTION_RE = /^(\d+\.\d+)\s*.+/;
const FIGURE_RE = /^(?:【)?图\s*\d+[:：]/;
const TABLE_CAPTION_RE = /^(?:【)?表\s*\d+[:：]/;
/** 目录样式 pStyle（toc1-9 / 目录1-9；TOCHeading 因不带数字结尾不会命中） */
const TOC_STYLE_RE = /^(?:toc|目录)\d*$/i;
/** 附录章标题：「附录A …」「附录C」等，识别为章级标题（结构勾稽按附录口径排除） */
const APPENDIX_RE = /^附录\s*[A-Za-zＡ-Ｚ]?/;
const PERIOD_RE = /(\d{4}\s*年\s*(?:上|下)?半年|\d{4}\s*年\s*第[一二三四五六七八九十\d]+季度|\d{4}\s*年)/;
function parseAttrs(s) {
  const attrs = {};
  const re = /([:\w]+)\s*=\s*"([^"]*)"/g;
  let m;
  while (m = re.exec(s)) {
    attrs[m[1]] = m[2];
    const bare = m[1].includes(":") ? m[1].split(":")[1] : m[1];
    if (!(bare in attrs)) attrs[bare] = m[2];
  }
  return attrs;
}
function parseXmlTree(xml) {
  const cleaned = xml.replace(/<\?xml[^?]*\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  const stack = [{ tag: "#root", attrs: {}, children: [] }];
  const tokenRe = /<\/?([:\w]+)([^>]*)\/?>|([^<]+)/g;
  let m;
  while (m = tokenRe.exec(cleaned)) {
    if (m[3] !== void 0) {
      const text = m[3];
      if (text.trim()) stack[stack.length - 1].children.push(text);
      continue;
    }
    const tag = m[1];
    const attrsRaw = m[2] || "";
    const full = m[0];
    if (full.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = { tag, attrs: parseAttrs(attrsRaw), children: [] };
    stack[stack.length - 1].children.push(el);
    if (!full.endsWith("/>")) {
      stack.push(el);
    }
  }
  return stack[0];
}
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
        if (typeof c === "string") parts.push(decodeXmlText(c));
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

/** Word Title/标题 样式（区别于「标题 1」层级样式） */
function isTitleStyle(style) {
  return /^(title|文档标题|标题)$/i.test(String(style || "").trim());
}

/** 章节/编号标题形态：这些段落即使含「方案/报告/研究」也不是文档标题 */
function isSectionHeadingShape(text) {
  return (
    CHAPTER_RE.test(text) ||
    SUBSECTION_RE.test(text) ||
    /^[一二三四五六七八九十百零]+[、.．]/.test(text) ||
    /^\d+[、.．]\s*\S/.test(text)
  );
}

/**
 * 文档标题探测（收窄）：只看 body 顶层前 12 个段落，Title/标题样式优先；
 * 启发式命中须跳过章节标题形态（如「第三章 研究方法」）。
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
      (text.includes("方案") || text.includes("报告") || text.includes("研究")) &&
      !isSectionHeadingShape(text)
    ) {
      return text;
    }
  }
  return fallbackTitle;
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
  const nm = text.match(CHAPTER_NUM_RE);
  if (nm && !/[。；，！？:：]$/.test(text)) {
    // 数字编号体例单独标记，供调用方做列表形态甄别（numPr / 加粗大字号）
    return [1, `n_${nm[1]}`, "chapter_num"];
  }
  if (FIGURE_RE.test(text)) return [0, "", "figure"];
  if (TABLE_CAPTION_RE.test(text)) return [0, "", "table_caption"];
  return [0, "", "other"];
}
/** 段落是否带 Word 自动编号（w:numPr）：带编号标记的「数字开头」段落是列表项而非标题 */
function paragraphNumPr(p) {
  const walk = (el) => {
    if (typeof el === "string") return false;
    if (tagName(el.tag) === "numPr") return true;
    for (const c of el.children) {
      if (walk(c)) return true;
    }
    return false;
  };
  return walk(p);
}
/** 首个带格式 run 的观感（b/sz）：标题通常黑体加粗 ≥ 四号（sz≥28），正文列表为常规字号 */
function paragraphRunLook(p) {
  const found = { bold: false, sz: 0 };
  const walk = (el) => {
    if (typeof el === "string" || found.sz) return;
    if (tagName(el.tag) === "r") {
      for (const c of el.children) {
        if (typeof c === "string") continue;
        if (tagName(c.tag) === "rPr") {
          for (const rc of c.children) {
            if (typeof rc === "string") continue;
            const rn = tagName(rc.tag);
            if (rn === "b") {
              const v = String(rc.attrs["w:val"] ?? rc.attrs["val"] ?? "1");
              if (v !== "false" && v !== "0") found.bold = true;
            }
            if (rn === "sz") {
              const v = parseInt(rc.attrs["w:val"] || rc.attrs["val"], 10);
              if (v) found.sz = v;
            }
          }
          return;
        }
      }
      return;
    }
    for (const c of el.children) walk(c);
  };
  walk(p);
  return found;
}
/** 段落内复杂域事件序列（fldChar begin/end + instrText），供 TOC 域区间跟踪 */
function fieldEvents(p) {
  const events = [];
  const walk = (el) => {
    if (typeof el === "string") return;
    const name = tagName(el.tag);
    if (name === "fldChar") {
      events.push({ t: el.attrs["w:fldCharType"] || el.attrs["fldCharType"] || "" });
      return;
    }
    if (name === "instrText") {
      events.push({ t: "instr", text: el.children.filter((c) => typeof c === "string").join("") });
      return;
    }
    for (const c of el.children) walk(c);
  };
  walk(p);
  return events;
}
/** TOC 域指令识别：仅匹配 TOC 开头（避免 HYPERLINK \l "_Toc…" 交叉引用误判） */
function isTocInstr(s) {
  return /^\s*TOC[\s\\]/.test(String(s || ""));
}
/** sdt 内容控件是否为目录部件（Word 2013+ 把 TOC 包在 docPartGallery 里） */
function sdtIsTocGallery(el) {
  const walk = (e) => {
    if (typeof e === "string") return false;
    if (tagName(e.tag) === "docPartGallery") {
      return /table of contents/i.test(String(e.attrs["w:val"] || e.attrs["val"] || ""));
    }
    for (const c of e.children) {
      if (walk(c)) return true;
    }
    return false;
  };
  return walk(el);
}
/** 取 sdt 内容（sdtContent 直接子块）；目录类 sdt 不走此函数 */
function sdtContentBlocks(el) {
  const out = [];
  const walk = (e) => {
    if (typeof e === "string") return;
    if (tagName(e.tag) === "sdtContent") {
      out.push(...e.children.filter((c) => typeof c !== "string"));
      return;
    }
    for (const c of e.children) walk(c);
  };
  walk(el);
  return out;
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
  const zip = await loadZipSafe(abs);
  const docXml = await readZipText(zip, "word/document.xml");
  if (!docXml) throw new Error(`\u65E0\u6CD5\u8BFB\u53D6 word/document.xml: ${abs}`);
  const root = parseXmlTree(docXml);
  const body = findBody(root);
  if (!body) throw new Error("document.xml \u4E2D\u672A\u627E\u5230 w:body");
  const nodes = [];
  const mdLines = [];
  let tableIdx = 0;
  // 文档标题探测（收窄）：只看 body 顶层前 12 段；Title/标题样式优先；
  // 启发式（含「方案/报告/研究」且 <80 字）跳过章节/编号标题形态，
  // 避免「第三章 研究方法」被误判为文档标题。兜底回退文件名。
  const fallbackTitle = path.basename(abs, path.extname(abs));
  const title = detectDocTitle(body, fallbackTitle);
  let currentSectionKey = "front";
  let tocSeen = false; // 结构性目录证据：TOC 域 / 目录内容控件 / 目录样式条目
  const fieldStack = []; // 复杂域栈（fldChar begin/end 配对，元素为域指令文本）
  const pushPara = (text) => {
    nodes.push({ node_type: "paragraph", text, section_key: currentSectionKey });
    mdLines.push(text);
  };
  const processBlock = (block) => {
    const name = tagName(block.tag);
    if (name === "sdt") {
      // Word 2013+ 目录部件：识别为目录并整体跳过；其余内容控件照常解析
      if (sdtIsTocGallery(block)) {
        tocSeen = true;
        return;
      }
      for (const b of sdtContentBlocks(block)) {
        if (typeof b !== "string") processBlock(b);
      }
      return;
    }
    if (name === "p") {
      // 域状态推进：TOC 域的 begin/instrText/end 分散在条目段与空段，空段也必须推进
      for (const ev of fieldEvents(block)) {
        if (ev.t === "begin") fieldStack.push("");
        else if (ev.t === "instr") {
          if (fieldStack.length) fieldStack[fieldStack.length - 1] += ev.text;
        } else if (ev.t === "end") {
          const instr = fieldStack.pop() || "";
          if (isTocInstr(instr)) tocSeen = true;
        }
      }
      const text = paragraphText(block);
      // 目录条目：TOC 域结果区间内，或 pStyle 为目录样式 → 永不判为章/节
      if (fieldStack.some(isTocInstr) || TOC_STYLE_RE.test(paragraphStyle(block))) {
        tocSeen = true;
        if (text) pushPara(text);
        return;
      }
      if (!text) return;
      if (APPENDIX_RE.test(text) && text.length <= 40 && !/[。；，！？]/.test(text)) {
        currentSectionKey = `appendix_${(text.match(/[A-Za-zＡ-Ｚ]/) || ["x"])[0]}_${nodes.length}`;
        nodes.push({
          node_type: "heading",
          text,
          level: 1,
          section_key: currentSectionKey,
          heading_kind: "chapter",
        });
        mdLines.push(`# ${text}`);
        return;
      }
      const styleLevel = headingLevelFromStyle(paragraphStyle(block));
      const [clsLevel, clsKey, kind] = classifyHeading(text);
      if (FIGURE_RE.test(text)) {
        nodes.push({
          node_type: "figure",
          text,
          section_key: currentSectionKey
        });
        mdLines.push(text);
        return;
      }
      // 正文编号列表防误判：数字编号体例需为非列表（无 numPr）且具标题观感（加粗 ≥ 四号）
      if (kind === "chapter_num") {
        const look = paragraphRunLook(block);
        if (paragraphNumPr(block) || !(look.bold && look.sz >= 28)) {
          pushPara(text);
          return;
        }
      }
      if (kind === "chapter" || kind === "chapter_num" || styleLevel === 1 && clsLevel === 0) {
        currentSectionKey = clsKey || `ch_${nodes.length}`;
        nodes.push({
          node_type: "heading",
          text,
          level: 1,
          section_key: currentSectionKey,
          heading_kind: "chapter"
        });
        mdLines.push(`# ${text}`);
        return;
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
        return;
      }
      if (TABLE_CAPTION_RE.test(text)) {
        nodes.push({
          node_type: "figure",
          text,
          section_key: currentSectionKey,
          heading_kind: "table_caption"
        });
        mdLines.push(text);
        return;
      }
      pushPara(text);
      return;
    }
    if (name === "tbl") {
      tableIdx += 1;
      const md = tableToMarkdown(block, tableIdx);
      nodes.push({
        node_type: "table",
        text: md,
        section_key: currentSectionKey
      });
      mdLines.push(md);
    }
  };
  for (const block of body.children) {
    if (typeof block !== "string") processBlock(block);
  }
  return {
    title,
    report_period: extractReportPeriod(title, nodes),
    subject: extractSubject(title),
    markdown: mdLines.join("\n\n"),
    nodes,
    toc_detected: tocSeen,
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
