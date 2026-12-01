/**
 * 排版规则：Excel 收集表 → ruleset JSON（审查人员只维护表，一键生成）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadExcelJS } from "./_shared/lazy_exceljs.js";
import { parseAlignLabel } from "./parse/docx_layout.js";
import { assertFileSafe } from "./_shared/docx_source.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LAYOUT_DIR = path.resolve(__dirname, "..", "..", "layout");

const HEADER_ALIASES = {
  template: ["模板/栏目名", "模板", "栏目名", "栏目", "名称"],
  role: ["角色"],
  font: ["中文字体", "字体"],
  fontAscii: ["西文字体", "英文字体", "西文"],
  sizePt: ["字号磅", "字号"],
  bold: ["加粗"],
  align: ["对齐", "对齐方式"],
  lineType: ["行距类型"],
  lineVal: ["行距值"],
  spaceBefore: ["段前磅", "段前"],
  spaceAfter: ["段后磅", "段后"],
  firstLine: ["首行缩进字符", "首行缩进"],
  hanging: ["悬挂缩进字符", "悬挂缩进"],
  charSpacing: ["字符间距磅", "字符间距"],
  color: ["字体颜色", "颜色"],
  italic: ["斜体"],
  underline: ["下划线"],
  keepNext: ["与下段同页", "同页"],
  pageBreakBefore: ["另起页", "段前分页"],
  widowControl: ["孤行控制", "孤行"],
  marginTop: ["上边距cm", "上边距"],
  marginBottom: ["下边距cm", "下边距"],
  marginLeft: ["左边距cm", "左边距"],
  marginRight: ["右边距cm", "右边距"],
  orientation: ["方向", "纸张方向"],
  paper: ["纸张"],
  columns: ["分栏数", "分栏"],
  pageNumberStart: ["页码起始", "起始页码"],
  evenAndOdd: ["奇偶页不同"],
  firstPage: ["首页不同"],
  threeLine: ["三线表"],
  headerBold: ["表头加粗"],
  headerCenter: ["表头居中"],
  repeatHeader: ["重复表头"],
  maxWidth: ["最大宽度cm", "最大宽度"],
  note: ["备注"],
};

const ROLE_MAP = {
  页面: "page",
  页: "page",
  page: "page",
  文档标题: "title",
  大标题: "title",
  标题: "title",
  title: "title",
  doc_title: "title",
  正文: "body",
  body: "body",
  标题1: "heading1",
  标题一: "heading1",
  heading1: "heading1",
  h1: "heading1",
  标题2: "heading2",
  标题二: "heading2",
  heading2: "heading2",
  h2: "heading2",
  标题3: "heading3",
  标题三: "heading3",
  heading3: "heading3",
  h3: "heading3",
  摘要: "abstract",
  abstract: "abstract",
  关键词: "keywords",
  keywords: "keywords",
  脚注: "footnote",
  footnote: "footnote",
  参考文献: "references",
  references: "references",
  图片: "figure_image",
  插图: "figure_image",
  figure_image: "figure_image",
  figureimage: "figure_image",
  表格: "table",
  table: "table",
  图题: "figure_caption",
  图注: "figure_caption",
  figure_caption: "figure_caption",
  figurecaption: "figure_caption",
  表题: "table_caption",
  表注: "table_caption",
  table_caption: "table_caption",
  tablecaption: "table_caption",
  表头: "table_header",
  表格表头: "table_header",
  table_header: "table_header",
  tableheader: "table_header",
  表内文字: "table_text",
  表格文字: "table_text",
  table_text: "table_text",
  tabletext: "table_text",
  页眉: "header",
  header: "header",
  页脚: "footer",
  页码: "footer",
  footer: "footer",
};

function cellText(v) {
  if (v == null || v === "") return "";
  if (typeof v === "object") {
    if (v.text) return String(v.text).trim();
    if (v.result != null) return String(v.result).trim();
    if (Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text || "").join("").trim();
    }
  }
  return String(v).trim();
}

function normHeader(h) {
  return cellText(h).replace(/\s+/g, "").toLowerCase();
}

function mapHeaders(row) {
  const fieldToCol = {};
  for (let i = 0; i < row.length; i++) {
    const raw = normHeader(row[i]);
    if (!raw) continue;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.some((a) => normHeader(a) === raw)) {
        if (fieldToCol[field] == null) fieldToCol[field] = i;
      }
    }
  }
  return fieldToCol;
}

function numOrNull(s) {
  if (s === "" || s == null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseBold(s) {
  const t = cellText(s);
  if (!t) return null;
  if (/^(是|true|1|yes|y|加粗)$/i.test(t)) return true;
  if (/^(否|false|0|no|n|不加粗)$/i.test(t)) return false;
  return null;
}

function parseFonts(s) {
  const t = cellText(s);
  if (!t) return null;
  const parts = t
    .split(/[/／,，;；|]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return parts.length ? parts : null;
}

function parseOrientation(s) {
  const t = cellText(s).toLowerCase();
  if (!t) return "";
  if (/横向|landscape/.test(t)) return "landscape";
  if (/纵向|portrait/.test(t)) return "portrait";
  return "";
}

function normalizeColor(s) {
  const t = cellText(s).replace(/^#/, "").toLowerCase();
  if (!t) return "";
  if (/^(自动|auto)$/.test(t)) return "auto";
  return t;
}

function slugId(name) {
  const s = String(name || "default")
    .replace(/[^\w\u4e00-\u9fff\-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "default";
}

function isDefaultTemplate(name) {
  return /^(默认|默认初稿|default)$/i.test(String(name || "").trim());
}

function rulesetFileName(template) {
  if (isDefaultTemplate(template)) return "ruleset.default.json";
  return `ruleset.${slugId(template)}.json`;
}

/**
 * @param {{ input: string, outPath?: string, status?: string, version?: string }} opts
 */
export async function buildLayoutRulesetFromExcel(opts) {
  const abs = path.resolve(opts.input);
  if (!fs.existsSync(abs)) throw new Error(`找不到文件：${path.basename(opts.input)}`);
  assertFileSafe(abs);

  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  // S2：统一入口收口 + 行数上限（与 rules_extract 同口径）
  await wb.xlsx.load(fs.readFileSync(abs));
  if (wb.worksheets.length > 64) {
    throw new Error(`工作表数量超上限（${wb.worksheets.length} > 64），拒绝解析：${abs}`);
  }
  for (const ws of wb.worksheets) {
    if (ws.rowCount > 50000) {
      throw new Error(`工作表「${ws.name}」行数超上限（${ws.rowCount} > 50000），拒绝解析：${abs}`);
    }
  }

  /** @type {Map<string, { page: object, roles: object, notes: string[] }>} */
  const byTemplate = new Map();

  for (const sheet of wb.worksheets) {
    const rawRows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rawRows.push(row.values.slice(1).map(cellText));
    });
    if (rawRows.length < 2) continue;
    const cols = mapHeaders(rawRows[0]);
    if (cols.role == null) continue;

    const get = (cells, f) => {
      const i = cols[f];
      return i == null ? "" : cells[i] ?? "";
    };

    for (const cells of rawRows.slice(1)) {
      const template = get(cells, "template") || "默认";
      const roleRaw = get(cells, "role");
      if (!roleRaw) continue;
      const roleKey = ROLE_MAP[roleRaw] || ROLE_MAP[roleRaw.toLowerCase()];
      if (!roleKey) {
        throw new Error(
          `无法识别角色「${roleRaw}」（支持：页面/文档标题/正文/标题1-3/摘要/关键词/脚注/参考文献/图题/表题/表头/表内文字/图片/表格/页眉/页脚）`,
        );
      }

      if (!byTemplate.has(template)) {
        byTemplate.set(template, { page: {}, roles: {}, notes: [] });
      }
      const pack = byTemplate.get(template);
      const note = get(cells, "note");
      if (note) pack.notes.push(`${roleRaw}: ${note}`);

      if (roleKey === "page") {
        const paper = get(cells, "paper");
        if (paper) pack.page.paper = paper;
        const orientation = parseOrientation(get(cells, "orientation"));
        if (orientation) pack.page.orientation = orientation;
        const columns = numOrNull(get(cells, "columns"));
        if (columns != null) pack.page.columns = Math.round(columns);
        const pageNumberStart = numOrNull(get(cells, "pageNumberStart"));
        if (pageNumberStart != null) {
          pack.page.pageNumberStart = Math.round(pageNumberStart);
        }
        const evenAndOdd = parseBold(get(cells, "evenAndOdd"));
        if (evenAndOdd != null) pack.page.evenAndOddHeaders = evenAndOdd;
        const firstPage = parseBold(get(cells, "firstPage"));
        if (firstPage != null) pack.page.firstPageDifferent = firstPage;
        const marginCm = {};
        const top = numOrNull(get(cells, "marginTop"));
        const bottom = numOrNull(get(cells, "marginBottom"));
        const left = numOrNull(get(cells, "marginLeft"));
        const right = numOrNull(get(cells, "marginRight"));
        if (top != null) marginCm.top = top;
        if (bottom != null) marginCm.bottom = bottom;
        if (left != null) marginCm.left = left;
        if (right != null) marginCm.right = right;
        if (Object.keys(marginCm).length) pack.page.marginCm = marginCm;
        continue;
      }

      if (roleKey === "table") {
        const table = pack.table || {};
        const threeLine = parseBold(get(cells, "threeLine"));
        if (threeLine != null) table.threeLine = threeLine;
        const headerBold = parseBold(get(cells, "headerBold"));
        if (headerBold != null) table.headerBold = headerBold;
        const headerCenter = parseBold(get(cells, "headerCenter"));
        if (headerCenter != null) table.headerCenter = headerCenter;
        const repeatHeader = parseBold(get(cells, "repeatHeader"));
        if (repeatHeader != null) table.repeatHeader = repeatHeader;
        pack.table = table;
        continue;
      }

      const role = pack.roles[roleKey] || { label: roleRaw };
      role.label = roleRaw;
      const fonts = parseFonts(get(cells, "font"));
      if (fonts) role.fontEastAsia = fonts;
      const fontsAscii = parseFonts(get(cells, "fontAscii"));
      if (fontsAscii) role.fontAscii = fontsAscii;
      const sizePt = numOrNull(get(cells, "sizePt"));
      if (sizePt != null) role.sizePt = sizePt;
      const bold = parseBold(get(cells, "bold"));
      if (bold != null) role.bold = bold;
      const align = parseAlignLabel(get(cells, "align"));
      if (align) role.align = align;
      const lineType = cellText(get(cells, "lineType")) || "exact";
      const lineVal = numOrNull(get(cells, "lineVal"));
      if (lineVal != null) {
        if (/^(auto|multiple|多倍|倍)$/i.test(lineType)) {
          role.lineSpacing = { type: "auto", multiple: lineVal };
        } else {
          role.lineSpacing = { type: "exact", pt: lineVal };
        }
      }
      const sb = numOrNull(get(cells, "spaceBefore"));
      const sa = numOrNull(get(cells, "spaceAfter"));
      if (sb != null) role.spaceBeforePt = sb;
      if (sa != null) role.spaceAfterPt = sa;
      const fl = numOrNull(get(cells, "firstLine"));
      if (fl != null) role.firstLineChars = fl;
      const hanging = numOrNull(get(cells, "hanging"));
      if (hanging != null) role.hangingChars = hanging;
      const charSpacing = numOrNull(get(cells, "charSpacing"));
      if (charSpacing != null) role.charSpacingPt = charSpacing;
      const color = normalizeColor(get(cells, "color"));
      if (color) role.color = color;
      const italic = parseBold(get(cells, "italic"));
      if (italic != null) role.italic = italic;
      const underline = parseBold(get(cells, "underline"));
      if (underline != null) role.underline = underline;
      const keepNext = parseBold(get(cells, "keepNext"));
      if (keepNext != null) role.keepNext = keepNext;
      const pageBreakBefore = parseBold(get(cells, "pageBreakBefore"));
      if (pageBreakBefore != null) role.pageBreakBefore = pageBreakBefore;
      const widowControl = parseBold(get(cells, "widowControl"));
      if (widowControl != null) role.widowControl = widowControl;
      const maxWidth = numOrNull(get(cells, "maxWidth"));
      if (maxWidth != null) role.maxWidthCm = maxWidth;
      pack.roles[roleKey] = role;
    }
  }

  if (!byTemplate.size) {
    throw new Error("表中未解析到有效行（请确认表头含「角色」列）");
  }

  const status = opts.status || "draft";
  const version = opts.version || "0.1.0";
  const written = [];

  const singleOut =
    opts.outPath &&
    byTemplate.size === 1 &&
    String(opts.outPath).toLowerCase().endsWith(".json");

  for (const [template, pack] of byTemplate) {
    const id = isDefaultTemplate(template) ? "default" : slugId(template);
    const ruleset = {
      id,
      name: `${template}（由 Excel 生成）`,
      version,
      status,
      note: pack.notes.length
        ? pack.notes.join("；")
        : `来源：${path.basename(abs)} · 模板「${template}」`,
      source_excel: path.basename(abs),
      tolerance: {
        sizePt: 0.5,
        spacingPt: 0.5,
        marginCm: 0.05,
      },
      page: pack.page,
      roles: pack.roles,
      table: pack.table && Object.keys(pack.table).length ? pack.table : {},
    };

    let outAbs;
    if (singleOut) {
      outAbs = path.resolve(opts.outPath);
    } else if (opts.outPath) {
      const base = path.resolve(opts.outPath);
      const dir = base.toLowerCase().endsWith(".json")
        ? path.dirname(base)
        : base;
      fs.mkdirSync(dir, { recursive: true });
      outAbs = path.join(dir, rulesetFileName(template));
    } else {
      outAbs = path.join(DEFAULT_LAYOUT_DIR, rulesetFileName(template));
    }

    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, `${JSON.stringify(ruleset, null, 2)}\n`, "utf-8");
    written.push({ template, path: outAbs, id: ruleset.id });
  }

  return { written, source: abs };
}

/**
 * 写出极短预览说明（供步骤①核对，避免整份 JSON 贴进对话）
 * @param {string} outDir
 * @param {{ written: { template: string, path: string, id: string }[], source: string }} buildResult
 * @param {string} [sourceExcel]
 * @param {{ samplePath?: string|null, fromSample?: boolean }} [meta]
 */
export function writeLayoutPreviewSummary(
  outDir,
  buildResult,
  sourceExcel,
  meta = {},
) {
  const dir = path.resolve(outDir);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    "# 排版预览说明（待确认 · 未写入现网）",
    "",
    `> 收集表：\`${path.basename(sourceExcel || buildResult.source || "")}\``,
  ];
  if (meta.fromSample && meta.samplePath) {
    lines.push(
      `> 由样例生成：\`${path.basename(meta.samplePath)}\` → 上表（可改表后再跑「排版规则入库」且跳过样例）`,
    );
  }
  lines.push(
    "> 核对无误后说「**确认入库**」再晋升到 `layout/`（包根）。",
    "",
  );

  for (const w of buildResult.written || []) {
    let paper = "—";
    let margin = "—";
    let bodySize = "—";
    let bodyFont = "—";
    try {
      const rs = JSON.parse(fs.readFileSync(w.path, "utf-8"));
      paper = rs.page?.paper || "—";
      const m = rs.page?.marginCm;
      if (m) {
        margin = `上${m.top ?? "?"} 下${m.bottom ?? "?"} 左${m.left ?? "?"} 右${m.right ?? "?"}`;
      }
      const body = rs.roles?.body;
      if (body?.sizePt != null) bodySize = String(body.sizePt);
      if (body?.fontEastAsia?.length) bodyFont = body.fontEastAsia.join("/");
      lines.push(`## ${w.template}（\`${path.basename(w.path)}\`）`, "");
      lines.push(`- 状态：\`${rs.status || "?"}\` · id：\`${rs.id || w.id}\``);
      lines.push(`- 纸张：${paper}`);
      lines.push(`- 页边距 cm：${margin}`);
      lines.push(`- 正文字号：${bodySize} · 字体：${bodyFont}`);
      lines.push("");
    } catch (err) {
      lines.push(`## ${w.template}`, "", `- 文件：\`${w.path}\``, `- 读取失败：${err.message}`, "");
    }
  }

  const out = path.join(dir, "排版预览说明.md");
  fs.writeFileSync(out, lines.join("\n"), "utf-8");
  return out;
}
