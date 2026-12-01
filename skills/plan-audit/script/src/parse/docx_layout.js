/**
 * Word(.docx) 版式读取（排版扫描用）。
 * 有效值：段落直接格式优先，否则取样式定义。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { loadZipSafe, readZipText } from "./safe_zip.js";

/** 页眉/页脚 part 数量上限，防恶意 docx 塞入海量部件 */
const MAX_HEADER_FOOTER_PARTS = 40;

function parseAttrs(s) {
  const attrs = {};
  const re = /([:\w]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) {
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
  while ((m = tokenRe.exec(cleaned))) {
    if (m[3] !== undefined) {
      const text = m[3];
      if (text.trim()) stack[stack.length - 1].children.push(text);
      continue;
    }
    const tag = m[1];
    const full = m[0];
    if (full.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = { tag, attrs: parseAttrs(m[2] || ""), children: [] };
    stack[stack.length - 1].children.push(el);
    if (!full.endsWith("/>")) stack.push(el);
  }
  return stack[0];
}

function tagName(tag) {
  return tag.includes(":") ? tag.split(":")[1] : tag;
}

/** 结果缓存：同一节点反复查同一标签（readPPr/readRPr/effectiveFor）时避免重复全量递归 */
const findFirstCache = new WeakMap();
function findFirst(el, name) {
  if (!el || typeof el === "string") return null;
  let byName = findFirstCache.get(el);
  if (!byName) {
    byName = new Map();
    findFirstCache.set(el, byName);
  }
  if (byName.has(name)) return byName.get(name);
  let found = null;
  if (tagName(el.tag) === name) {
    found = el;
  } else {
    for (const c of el.children || []) {
      const f = findFirst(c, name);
      if (f) {
        found = f;
        break;
      }
    }
  }
  byName.set(name, found);
  return found;
}

function findAll(el, name, out = []) {
  if (!el || typeof el === "string") return out;
  if (tagName(el.tag) === name) out.push(el);
  for (const c of el.children || []) findAll(c, name, out);
  return out;
}

function twipToPt(twips) {
  const n = Number(twips);
  if (!Number.isFinite(n)) return null;
  return n / 20;
}

function twipToCm(twips) {
  const n = Number(twips);
  if (!Number.isFinite(n)) return null;
  return (n / 1440) * 2.54;
}

function halfPointToPt(sz) {
  const n = Number(sz);
  if (!Number.isFinite(n)) return null;
  return n / 2;
}

function paragraphText(p) {
  const parts = [];
  const walk = (el) => {
    if (typeof el === "string") return;
    const name = tagName(el.tag);
    if (name === "t") {
      for (const c of el.children) if (typeof c === "string") parts.push(c);
      return;
    }
    for (const c of el.children || []) walk(c);
  };
  walk(p);
  return parts.join("").replace(/\s+/g, " ").trim();
}

/** 主题字体引用（如 minorEastAsia / majorHAnsi）→ 实际字体名 */
function themeFont(theme, key, kind) {
  if (!theme || !key) return null;
  const k = String(key).toLowerCase();
  const major = k.includes("major");
  const minor = k.includes("minor");
  if (!major && !minor) return null;
  if (kind === "ea") return major ? theme.majorEa : theme.minorEa;
  return major ? theme.majorLatin : theme.minorLatin;
}

/**
 * 解析 word/theme/theme1.xml 的主题字体（西文取 latin，中文取 ea；
 * ea 为空时回退到 Hans 脚本字体）。
 */
function readThemeFonts(root) {
  if (!root) return null;
  const pick = (node) => {
    if (!node) return { latin: null, ea: null };
    const latin = findFirst(node, "latin");
    const ea = findFirst(node, "ea");
    const hans = findAll(node, "font").find(
      (f) => f.attrs.script === "Hans",
    );
    return {
      latin: latin?.attrs.typeface || null,
      ea: ea?.attrs.typeface || hans?.attrs.typeface || null,
    };
  };
  const minor = pick(findFirst(root, "minorFont"));
  const major = pick(findFirst(root, "majorFont"));
  return {
    minorLatin: minor.latin,
    minorEa: minor.ea,
    majorLatin: major.latin,
    majorEa: major.ea,
  };
}

/** 对齐：Word 的 w:jc 取值 → 统一口径 */
const ALIGN_MAP = {
  left: "left",
  start: "left",
  center: "center",
  right: "right",
  end: "right",
  both: "justify",
  justify: "justify",
  distribute: "distribute",
};

export const ALIGN_LABELS = {
  left: "左对齐",
  center: "居中",
  right: "右对齐",
  justify: "两端对齐",
  distribute: "分散对齐",
};

export function normalizeAlign(raw) {
  return ALIGN_MAP[String(raw || "").trim().toLowerCase()] || "";
}

export function formatAlignLabel(value) {
  return ALIGN_LABELS[value] || "";
}

/** Excel/人工填写 → 统一口径 */
export function parseAlignLabel(raw) {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return "";
  if (["left", "start", "左对齐", "左"].includes(t)) return "left";
  if (["center", "centre", "居中", "中心"].includes(t)) return "center";
  if (["right", "end", "右对齐", "右"].includes(t)) return "right";
  if (["justify", "both", "两端对齐", "两端"].includes(t)) return "justify";
  if (["distribute", "分散对齐", "分散"].includes(t)) return "distribute";
  return "";
}

function readRPr(rPr, theme = null) {
  if (!rPr) return {};
  const out = {};
  const fonts = findFirst(rPr, "rFonts");
  if (fonts) {
    const a = fonts.attrs;
    const eaTheme = a.eastAsiaTheme || a["w:eastAsiaTheme"];
    const asciiTheme = a.asciiTheme || a["w:asciiTheme"];
    // 字体只取本层级显式声明或主题引用；未声明留给样式链/docDefaults 解析
    // （空值在比对侧跳过）。禁止回退：ascii 管西文、hAnsi 管「其他非中文」字符，
    // 把 ascii/hAnsi 回退当 中文字体/西文字体 会造成批量误报
    // （实证：run 未声明任何字体时被误报「中文字体=Times New Roman」「西文=宋体」）。
    out.fontEastAsia =
      a.eastAsia || a["w:eastAsia"] || themeFont(theme, eaTheme, "ea") || null;
    out.fontAscii =
      a.ascii || a["w:ascii"] || themeFont(theme, asciiTheme, "latin") || null;
  }
  const sz = findFirst(rPr, "sz");
  if (sz) out.sizePt = halfPointToPt(sz.attrs.val || sz.attrs["w:val"]);
  const b = findFirst(rPr, "b");
  if (b) {
    const v = b.attrs.val ?? b.attrs["w:val"];
    out.bold = v == null || v === "true" || v === "1" || v === "on";
  }
  const spacing = findFirst(rPr, "spacing");
  if (spacing) {
    const v = spacing.attrs.val ?? spacing.attrs["w:val"];
    out.charSpacingPt = twipToPt(v);
  }
  const color = findFirst(rPr, "color");
  if (color) {
    const v = String(color.attrs.val ?? color.attrs["w:val"] ?? "").trim();
    if (v) out.color = v.toLowerCase();
  }
  const italic = findFirst(rPr, "i");
  if (italic) {
    const v = italic.attrs.val ?? italic.attrs["w:val"];
    out.italic = v == null || v === "true" || v === "1" || v === "on";
  }
  const underline = findFirst(rPr, "u");
  if (underline) {
    const v = String(underline.attrs.val ?? underline.attrs["w:val"] ?? "single");
    out.underline = v !== "none" && v !== "0" && v !== "false";
  }
  return out;
}

function readPPr(pPr, theme = null) {
  if (!pPr) return {};
  const out = {};
  const pStyle = findFirst(pPr, "pStyle");
  if (pStyle) out.styleId = pStyle.attrs.val || pStyle.attrs["w:val"] || "";
  const outline = findFirst(pPr, "outlineLvl");
  if (outline) {
    const lvl = Number(outline.attrs.val || outline.attrs["w:val"]);
    if (Number.isFinite(lvl)) out.outlineLvl = lvl;
  }
  const jc = findFirst(pPr, "jc");
  if (jc) {
    const align = normalizeAlign(jc.attrs.val || jc.attrs["w:val"]);
    if (align) out.align = align;
  }
  for (const key of ["keepNext", "pageBreakBefore"]) {
    const el = findFirst(pPr, key);
    if (el) {
      const v = el.attrs.val ?? el.attrs["w:val"];
      out[key] = v == null || v === "true" || v === "1" || v === "on";
    }
  }
  const widow = findFirst(pPr, "widowControl");
  if (widow) {
    const v = String(widow.attrs.val ?? widow.attrs["w:val"] ?? "1");
    out.widowControl = v !== "0" && v !== "false" && v !== "off";
  }
  const spacing = findFirst(pPr, "spacing");
  if (spacing) {
    const before = spacing.attrs.before || spacing.attrs["w:before"];
    const after = spacing.attrs.after || spacing.attrs["w:after"];
    const line = spacing.attrs.line || spacing.attrs["w:line"];
    const lineRule = spacing.attrs.lineRule || spacing.attrs["w:lineRule"] || "auto";
    if (before != null) out.spaceBeforePt = twipToPt(before);
    if (after != null) out.spaceAfterPt = twipToPt(after);
    if (line != null) {
      const ln = Number(line);
      if (lineRule === "auto") {
        out.lineSpacing = { type: "auto", multiple: ln / 240 };
      } else {
        out.lineSpacing = { type: "exact", pt: twipToPt(ln) };
      }
    }
  }
  const ind = findFirst(pPr, "ind");
  if (ind) {
    const first = ind.attrs.firstLine || ind.attrs["w:firstLine"];
    const firstChars = ind.attrs.firstLineChars || ind.attrs["w:firstLineChars"];
    if (firstChars != null) out.firstLineChars = Number(firstChars) / 100;
    else if (first != null) {
      // twips → 约按小四/宋体估字符：字号未知时用 12pt ≈ 1字符宽，粗算
      out.firstLineTwip = Number(first);
    }
    const hangingChars = ind.attrs.hangingChars || ind.attrs["w:hangingChars"];
    const hanging = ind.attrs.hanging || ind.attrs["w:hanging"];
    if (hangingChars != null) out.hangingChars = Number(hangingChars) / 100;
    else if (hanging != null) out.hangingTwip = Number(hanging);
  }
  const rPr = findFirst(pPr, "rPr");
  if (rPr) out.run = readRPr(rPr, theme);
  return out;
}

function mergeFmt(base, over) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(over || {})) {
    if (v == null) continue;
    if (k === "run" || k === "lineSpacing") {
      out[k] = { ...(out[k] || {}), ...v };
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadStylesMap(stylesRoot, theme = null) {
  const map = {};
  for (const st of findAll(stylesRoot, "style")) {
    const id = st.attrs.styleId || st.attrs["w:styleId"];
    if (!id) continue;
    const type = st.attrs.type || st.attrs["w:type"] || "";
    const nameEl = findFirst(st, "name");
    const name = nameEl
      ? nameEl.attrs.val || nameEl.attrs["w:val"] || id
      : id;
    const pPr = findFirst(st, "pPr");
    const rPr = findFirst(st, "rPr");
    map[id] = {
      id,
      type,
      name,
      fmt: mergeFmt(readPPr(pPr, theme), { run: readRPr(rPr, theme) }),
    };
  }
  return map;
}

/** styles.xml 的 docDefaults：段落默认行距/缩进 + 默认字体字号 */
function readDocDefaults(stylesRoot, theme = null) {
  const defaults = {};
  const rPrDefault = findFirst(stylesRoot, "rPrDefault");
  if (rPrDefault) {
    const rPr = findFirst(rPrDefault, "rPr");
    if (rPr) defaults.run = readRPr(rPr, theme);
  }
  const pPrDefault = findFirst(stylesRoot, "pPrDefault");
  if (pPrDefault) {
    const pPr = findFirst(pPrDefault, "pPr");
    if (pPr) Object.assign(defaults, readPPr(pPr, theme));
  }
  return defaults;
}

function inferRole(styleMeta, pFmt, text) {
  // 文档标题（Word 的 Title 样式，中文版常显示为「标题」）独立成 role，勿并入标题1
  const styleName = String(styleMeta?.name || "").trim();
  if (/^(title|文档标题|标题)$/i.test(styleName)) return "title";
  if (pFmt.outlineLvl != null && pFmt.outlineLvl >= 0 && pFmt.outlineLvl <= 2) {
    return `heading${pFmt.outlineLvl + 1}`;
  }
  const name = `${styleMeta?.name || ""} ${styleMeta?.id || ""}`.toLowerCase();
  if (/heading\s*1|标题\s*1/.test(name) && !/subtitle/.test(name)) return "heading1";
  if (/heading\s*2|标题\s*2/.test(name)) return "heading2";
  if (/heading\s*3|标题\s*3/.test(name)) return "heading3";
  // 图表题注：短文本且以「图N」「表N」开头
  const caption = String(text || "").trim();
  if (caption.length <= 80) {
    if (/^(?:【)?图\s*[0-9一二三四五六七八九十]+[：:.．\-—\s]/.test(caption)) {
      return "figure_caption";
    }
    if (/^(?:【)?表\s*[0-9一二三四五六七八九十]+[：:.．\-—\s]/.test(caption)) {
      return "table_caption";
    }
  }
  if (/^第[一二三四五六七八九十百\d]+章/.test(text || "")) return "heading1";
  if (/^\d+\.\d+(\.\d+)?\s+\S/.test(text || "")) return "heading2";
  return "body";
}

/* ── 目录条目识别（逻辑对齐 docx.js：域区间 + 目录样式）────────────────
 * 目录条目文本常以「第N章」开头，会被 inferRole 误判为标题1，混入采样/比对
 * 造成规则集字段污染（实证：模板 TOC1 条目段后 5 磅把标题1 段后中位数从
 * 12 拉低到 8.5）。命中者 role 一律覆盖为 "toc"：
 * - layout_from_sample 的 aggregateLayoutRoles 白名单无 "toc" → 采样自动忽略
 * - layout_check 按规则集 roles 驱动 → 比对自动忽略
 */

/** 目录样式：pStyle val（TOC1 / 目录1）或样式名（toc 1 / 目录 1，中文 Word 常用数字 styleId） */
const TOC_STYLE_RE = /^(?:toc|目录)\s*\d*$/i;
function isTocStyle(styleId, styleMeta) {
  if (TOC_STYLE_RE.test(String(styleId || ""))) return true;
  return TOC_STYLE_RE.test(String(styleMeta?.name || ""));
}

/** 段落内复杂域事件（fldChar begin/end + instrText），对齐 docx.js fieldEvents */
function fieldEventsOf(el) {
  const events = [];
  const walk = (e) => {
    if (typeof e === "string") return;
    const name = tagName(e.tag);
    if (name === "fldChar") {
      events.push({ t: e.attrs["w:fldCharType"] || e.attrs.fldCharType || "" });
      return;
    }
    if (name === "instrText") {
      events.push({ t: "instr", text: e.children.filter((c) => typeof c === "string").join("") });
      return;
    }
    for (const c of e.children) walk(c);
  };
  walk(el);
  return events;
}

/** TOC 域指令识别：仅匹配 TOC 开头（避免 HYPERLINK \l "_Toc…" 交叉引用误判），对齐 docx.js */
function isTocInstr(s) {
  return /^\s*TOC[\s\\]/.test(String(s || ""));
}

function flattenEffective(fmt) {
  const run = fmt.run || {};
  let firstLineChars = fmt.firstLineChars;
  if (firstLineChars == null && fmt.firstLineTwip != null && run.sizePt) {
    // 粗算：1 字符宽 ≈ sizePt 磅（CJK 约等于字号）
    firstLineChars = twipToPt(fmt.firstLineTwip) / run.sizePt;
  }
  let hangingChars = fmt.hangingChars;
  if (hangingChars == null && fmt.hangingTwip != null && run.sizePt) {
    hangingChars = twipToPt(fmt.hangingTwip) / run.sizePt;
  }
  return {
    fontEastAsia: run.fontEastAsia || null,
    fontAscii: run.fontAscii || null,
    sizePt: run.sizePt ?? null,
    bold: run.bold ?? null,
    italic: run.italic ?? false,
    underline: run.underline ?? false,
    color: run.color || null,
    charSpacingPt: run.charSpacingPt ?? null,
    align: fmt.align || null,
    lineSpacing: fmt.lineSpacing || null,
    spaceBeforePt: fmt.spaceBeforePt ?? null,
    spaceAfterPt: fmt.spaceAfterPt ?? null,
    firstLineChars: firstLineChars ?? null,
    hangingChars: hangingChars ?? null,
    keepNext: fmt.keepNext ?? false,
    pageBreakBefore: fmt.pageBreakBefore ?? false,
    widowControl: fmt.widowControl ?? true,
    imageWidthCm: fmt.imageWidthCm ?? null,
  };
}

function readSectionProps(body) {
  const sect = findFirst(body, "sectPr") || findAll(body, "sectPr").pop();
  if (!sect) return {};
  const pgMar = findFirst(sect, "pgMar");
  const pgSz = findFirst(sect, "pgSz");
  const page = {};
  if (pgMar) {
    page.marginCm = {
      top: twipToCm(pgMar.attrs.top || pgMar.attrs["w:top"]),
      bottom: twipToCm(pgMar.attrs.bottom || pgMar.attrs["w:bottom"]),
      left: twipToCm(pgMar.attrs.left || pgMar.attrs["w:left"]),
      right: twipToCm(pgMar.attrs.right || pgMar.attrs["w:right"]),
    };
  }
  if (pgSz) {
    const w = Number(pgSz.attrs.w || pgSz.attrs["w:w"]);
    const h = Number(pgSz.attrs.h || pgSz.attrs["w:h"]);
    if (Number.isFinite(w) && Number.isFinite(h)) {
      page.orientation = w > h ? "landscape" : "portrait";
      // A4 ≈ 11906 x 16838 twips（横竖两种方向都按 A4 识别）
      const shortSide = Math.min(w, h);
      const longSide = Math.max(w, h);
      if (Math.abs(shortSide - 11906) < 50 && Math.abs(longSide - 16838) < 50) {
        page.paper = "A4";
      } else {
        page.paper = `custom:${w}x${h}`;
      }
    }
  }
  const cols = findFirst(sect, "cols");
  const num = cols
    ? Number(cols.attrs.num || cols.attrs["w:num"] || 1)
    : 1;
  page.columns = Number.isFinite(num) && num > 0 ? num : 1;
  const pgNum = findFirst(sect, "pgNumType");
  if (pgNum) {
    const start = Number(pgNum.attrs.start || pgNum.attrs["w:start"]);
    if (Number.isFinite(start)) page.pageNumberStart = start;
  }
  page.firstPageDifferent = Boolean(findFirst(sect, "titlePg"));
  return page;
}

/** 表格级版式：三线表、表头重复、表头加粗/居中 */
function readTableMeta(tbl, stylesMap, theme, docDefaults) {
  const borders = findFirst(tbl, "tblBorders");
  const borderVal = (name) => {
    if (!borders) return null;
    const el = findFirst(borders, name);
    if (!el) return null;
    return String(el.attrs.val ?? el.attrs["w:val"] ?? "");
  };
  const isLine = (v) => v != null && v !== "" && v !== "nil" && v !== "none";
  const threeLine =
    isLine(borderVal("top")) &&
    isLine(borderVal("bottom")) &&
    !isLine(borderVal("left")) &&
    !isLine(borderVal("right")) &&
    !isLine(borderVal("insideV"));

  const rows = findAll(tbl, "tr");
  const firstRow = rows[0] || null;
  // 表头行数：优先数标记了「重复标题行」(tblHeader) 的行；未标记时按 1 行
  let markedHeaderRows = 0;
  for (const tr of rows) {
    const trPr = findFirst(tr, "trPr");
    if (trPr && findFirst(trPr, "tblHeader")) markedHeaderRows += 1;
  }
  const headerRows = markedHeaderRows > 0 ? markedHeaderRows : (rows.length ? 1 : 0);
  const repeatHeader = markedHeaderRows > 0;

  let headerBold = null;
  let headerCenter = null;
  const firstCell = firstRow ? findAll(firstRow, "tc")[0] : null;
  if (firstCell) {
    const p = findFirst(firstCell, "p");
    if (p) {
      const direct = readPPr(findFirst(p, "pPr"), theme);
      const styleMeta = direct.styleId ? stylesMap[direct.styleId] : null;
      const firstR = findFirst(p, "r");
      const runDirect = firstR ? readRPr(findFirst(firstR, "rPr"), theme) : {};
      const baseFmt = mergeFmt(docDefaults, styleMeta?.fmt || {});
      const merged = mergeFmt(
        baseFmt,
        mergeFmt(direct, { run: mergeFmt(baseFmt.run, runDirect) }),
      );
      const eff = flattenEffective(merged);
      headerBold = eff.bold ?? false;
      headerCenter = eff.align === "center";
    }
  }
  return { threeLine, repeatHeader, headerRows, headerBold, headerCenter };
}

/** 段落中是否含 PAGE 域（页码） */
function paragraphHasPageField(p) {
  let hit = false;
  const textOf = (el) =>
    (el.children || []).filter((c) => typeof c === "string").join("");
  const walk = (el) => {
    if (hit || typeof el === "string") return;
    const name = tagName(el.tag);
    if (name === "instrText" || name === "instr") {
      if (/\bPAGE\b/i.test(textOf(el))) hit = true;
    } else if (name === "fldSimple") {
      const instr = String(el.attrs?.["w:instr"] ?? el.attrs?.instr ?? "");
      if (/\bPAGE\b/i.test(instr)) hit = true;
    }
    for (const c of el.children || []) walk(c);
  };
  walk(p);
  return hit;
}

/**
 * @param {string} filePath
 */
export async function parseDocxLayout(filePath) {
  const abs = path.resolve(String(filePath));
  const ext = path.extname(abs).toLowerCase();
  if (ext === ".doc") {
    throw new Error(
      "暂不直接支持 .doc（二进制 Word）。请另存为 .docx 后再扫描，或后续增加转换步骤。",
    );
  }
  if (ext !== ".docx") {
    throw new Error(`排版扫描一期支持 Word 的 .docx；收到: ${ext || "（无扩展名）"}`);
  }

  const zip = await loadZipSafe(abs);
  const docXml = await readZipText(zip, "word/document.xml");
  if (!docXml) throw new Error(`无法读取 word/document.xml: ${abs}`);
  const stylesXml = await readZipText(zip, "word/styles.xml");
  const themeXml = await readZipText(zip, "word/theme/theme1.xml");

  const docRoot = parseXmlTree(docXml);
  const body = findFirst(docRoot, "body");
  if (!body) throw new Error("document.xml 中未找到 w:body");

  const theme = themeXml ? readThemeFonts(parseXmlTree(themeXml)) : null;
  const stylesRoot = stylesXml ? parseXmlTree(stylesXml) : null;
  const stylesMap = stylesRoot ? loadStylesMap(stylesRoot, theme) : {};
  const docDefaults = stylesRoot ? readDocDefaults(stylesRoot, theme) : {};
  const page = readSectionProps(body);

  const paragraphs = [];
  const tables = [];
  let index = 0;
  /** 摘要 / 参考文献 区域状态 */
  let zone = "";
  /** 复杂域栈（fldChar begin/end 配对，元素为域指令文本），跨段落推进 */
  const fieldStack = [];
  /** 页眉/页脚：文本、页码域与对齐 */
  const headerFooter = {
    header: { present: false, text: null, align: null, pageNumber: false, pageNumberAlign: null },
    footer: { present: false, text: null, align: null, pageNumber: false, pageNumberAlign: null },
  };

  /** 段落最终生效格式（直接格式 + 样式 + 文档默认值） */
  const effectiveFor = (p) => {
    const pPr = findFirst(p, "pPr");
    const direct = readPPr(pPr, theme);
    const firstR = findFirst(p, "r");
    const runDirect = firstR ? readRPr(findFirst(firstR, "rPr"), theme) : {};
    const styleMeta = direct.styleId ? stylesMap[direct.styleId] : null;
    const baseFmt = mergeFmt(docDefaults, styleMeta?.fmt || {});
    const merged = mergeFmt(
      baseFmt,
      mergeFmt(direct, { run: mergeFmt(baseFmt.run, runDirect) }),
    );
    return flattenEffective(merged);
  };

  /** 读取单个 w:p；roleOverride 用于表格/页眉页脚等强制角色 */
  const addParagraph = (p, roleOverride = null) => {
    index += 1;
    const text = paragraphText(p);
    // 图片段落可能无文字：取第一个 drawing 的宽度（EMU → cm）
    const extent = findFirst(p, "extent");
    let imageWidthCm = null;
    if (extent) {
      const cx = Number(extent.attrs.cx ?? extent.attrs["cx"]);
      if (Number.isFinite(cx) && cx > 0) imageWidthCm = cx / 360000;
    }
    if (!text && imageWidthCm == null) return;

    const pPr = findFirst(p, "pPr");
    const direct = readPPr(pPr, theme);
    const styleMeta = direct.styleId ? stylesMap[direct.styleId] : null;
    const effective = effectiveFor(p);
    if (imageWidthCm != null) effective.imageWidthCm = imageWidthCm;

    let role = roleOverride || inferRole(styleMeta, effective, text || "");
    if (!roleOverride) {
      // 目录条目：TOC 域结果区间内，或目录样式（pStyle/样式名）→ 覆盖为 "toc"，
      // 不参与标题/正文类采样与比对（见模块级注释）
      if (fieldStack.some(isTocInstr) || isTocStyle(direct.styleId, styleMeta)) {
        role = "toc";
      } else {
        const t = (text || "").trim();
        if (/^关键词[：:]/.test(t)) {
          role = "keywords";
          zone = "";
        } else if (/^摘\s*要[：:]/.test(t)) {
          role = "abstract";
          zone = "abstract";
        } else if (role === "heading1" || role === "heading2" || role === "heading3") {
          if (/^摘\s*要$/.test(t)) zone = "abstract";
          else if (/^参考文献|^references$/i.test(t)) zone = "references";
          else zone = "";
        } else if (imageWidthCm != null && !text) {
          role = "figure_image";
        } else if (role === "body") {
          if (zone === "abstract") role = "abstract";
          else if (zone === "references") role = "references";
        }
      }
    }
    paragraphs.push({
      index,
      role,
      text: (text || "（图片）").slice(0, 80),
      styleId: direct.styleId || "",
      styleName: styleMeta?.name || "",
      effective,
      part:
        roleOverride === "header" || roleOverride === "footer"
          ? roleOverride
          : "body",
    });
  };

  for (const child of body.children || []) {
    if (typeof child === "string") continue;
    const name = tagName(child.tag);
    if (name === "p") {
      // 域状态推进：TOC 域的 begin/instrText/end 分散在条目段与空段，空段也必须推进
      // （对齐 docx.js；sdt 包裹的自动目录现状整块跳过、不产出段落，无需处理）
      for (const ev of fieldEventsOf(child)) {
        if (ev.t === "begin") fieldStack.push("");
        else if (ev.t === "instr") {
          if (fieldStack.length) fieldStack[fieldStack.length - 1] += ev.text;
        } else if (ev.t === "end") {
          fieldStack.pop();
        }
      }
      addParagraph(child);
      continue;
    }
    if (name !== "tbl") continue;
    const tableMeta = readTableMeta(child, stylesMap, theme, docDefaults);
    tables.push(tableMeta);
    // 表头行（默认首行；多行表头按 tblHeader 标记数）用「表头」角色，其余用「表内文字」
    const headerRows = Math.max(1, Number(tableMeta.headerRows) || 1);
    let rowIndex = 0;
    for (const tr of child.children || []) {
      if (typeof tr === "string" || tagName(tr.tag) !== "tr") continue;
      const rowRole = rowIndex < headerRows ? "table_header" : "table_text";
      rowIndex += 1;
      for (const tc of tr.children || []) {
        if (typeof tc === "string" || tagName(tc.tag) !== "tc") continue;
        for (const cell of tc.children || []) {
          if (typeof cell === "string" || tagName(cell.tag) !== "p") continue;
          addParagraph(cell, rowRole);
        }
      }
    }
  }

  // 页眉/页脚 part（header1.xml、footer1.xml …）
  const hfFiles = Object.keys(zip.files || {})
    .filter((f) => /^word\/(header|footer)[0-9]*\.xml$/i.test(f))
    .sort()
    .slice(0, MAX_HEADER_FOOTER_PARTS);
  for (const file of hfFiles) {
    const xml = await readZipText(zip, file);
    if (!xml) continue;
    const role = /header/i.test(path.basename(file)) ? "header" : "footer";
    const slot = headerFooter[role];
    const walk = (el) => {
      if (typeof el === "string") return;
      if (tagName(el.tag) === "p") {
        slot.present = true;
        const text = (paragraphText(el) || "").trim();
        const eff = effectiveFor(el);
        if (text && !slot.text) {
          slot.text = text.slice(0, 80);
          slot.align = eff.align || null;
        }
        if (paragraphHasPageField(el)) {
          slot.pageNumber = true;
          slot.pageNumberAlign = eff.align || null;
        }
        addParagraph(el, role);
        return;
      }
      for (const c of el.children || []) walk(c);
    };
    walk(parseXmlTree(xml));
  }

  // 脚注 part
  const footnotesXml = await readZipText(zip, "word/footnotes.xml");
  if (footnotesXml) {
    const walk = (el) => {
      if (typeof el === "string") return;
      if (tagName(el.tag) === "p") {
        addParagraph(el, "footnote");
        return;
      }
      for (const c of el.children || []) walk(c);
    };
    walk(parseXmlTree(footnotesXml));
  }

  // 奇偶页不同（settings.xml）
  const settingsXml = await readZipText(zip, "word/settings.xml");
  if (settingsXml) {
    page.evenAndOddHeaders = Boolean(
      findFirst(parseXmlTree(settingsXml), "evenAndOddHeaders"),
    );
  }

  return {
    source_path: abs,
    format: "docx",
    page,
    headerFooter,
    paragraph_count: paragraphs.length,
    paragraphs,
    tables,
  };
}
