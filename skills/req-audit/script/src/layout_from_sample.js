/**
 * 排版样例 Word（.docx）→ 可编辑「排版规则收集表」xlsx → 再经 layout_from_excel 出 ruleset JSON（template-extract --with-layout）。
 * 生成物仅供核对；要调整排版请改模板 docx 后重跑。
 */
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { parseDocxLayout, formatAlignLabel } from "./parse/docx_layout.js";

const ROLE_LABEL = {
  title: "文档标题",
  body: "正文",
  heading1: "标题1",
  heading2: "标题2",
  heading3: "标题3",
  abstract: "摘要",
  keywords: "关键词",
  footnote: "脚注",
  references: "参考文献",
  figure_caption: "图题",
  table_caption: "表题",
  table_header: "表头",
  table_text: "表内文字",
  header: "页眉",
  footer: "页脚",
  figure_image: "图片",
};

const HEADERS = [
  "模板/栏目名",
  "角色",
  "中文字体",
  "西文字体",
  "字号磅",
  "加粗",
  "对齐",
  "行距类型",
  "行距值",
  "段前磅",
  "段后磅",
  "首行缩进字符",
  "悬挂缩进字符",
  "字符间距磅",
  "字体颜色",
  "斜体",
  "下划线",
  "与下段同页",
  "另起页",
  "孤行控制",
  "上边距cm",
  "下边距cm",
  "左边距cm",
  "右边距cm",
  "方向",
  "纸张",
  "分栏数",
  "页码起始",
  "奇偶页不同",
  "首页不同",
  "三线表",
  "表头加粗",
  "表头居中",
  "重复表头",
  "最大宽度cm",
  "页眉文本",
  "页码",
  "页码位置",
  "页码对齐",
  "表头行数",
  "表题编号",
  "图题编号",
  "备注",
];

function round(n, d = 2) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const p = 10 ** d;
  return Math.round(Number(n) * p) / p;
}

function mode(values) {
  const counts = new Map();
  for (const v of values) {
    if (v == null || v === "") continue;
    const k = String(v);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null;
  let n = 0;
  for (const [k, c] of counts) {
    if (c > n) {
      best = k;
      n = c;
    }
  }
  return best;
}

function median(nums) {
  const a = nums
    .filter((x) => x != null && x !== "")
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x))
    .sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** 布尔多数票；无有效值时返回 null */
function majority(values) {
  const list = (values || []).filter((v) => v === true || v === false);
  if (!list.length) return null;
  return list.filter(Boolean).length >= list.length / 2;
}

/**
 * 从样例段落聚合各角色版式
 * @param {{ page?: object, paragraphs?: object[] }} layout
 */
export function aggregateLayoutRoles(layout) {
  const byRole = {
    title: [],
    body: [],
    heading1: [],
    heading2: [],
    heading3: [],
    abstract: [],
    keywords: [],
    footnote: [],
    references: [],
    figure_caption: [],
    table_caption: [],
    table_header: [],
    table_text: [],
    header: [],
    footer: [],
    figure_image: [],
  };
  for (const p of layout.paragraphs || []) {
    const role = p.role;
    if (!byRole[role]) continue;
    byRole[role].push(p.effective || {});
  }

  const roles = {};
  for (const [key, list] of Object.entries(byRole)) {
    if (!list.length) continue;
    const fonts = mode(list.map((e) => e.fontEastAsia));
    const fontsAscii = mode(list.map((e) => e.fontAscii));
    const sizePt = round(median(list.map((e) => e.sizePt)), 1);
    const boldVals = list.map((e) => e.bold).filter((b) => b === true || b === false);
    const bold =
      boldVals.length === 0
        ? null
        : boldVals.filter(Boolean).length >= boldVals.length / 2;
    const align = mode(list.map((e) => e.align));
    const lineTypes = list
      .map((e) => e.lineSpacing?.type)
      .filter(Boolean);
    const lineType = mode(lineTypes) || "exact";
    const lineVals = list
      .map((e) => {
        const ls = e.lineSpacing;
        if (!ls) return null;
        if (ls.type === "auto") return ls.multiple;
        return ls.pt;
      })
      .filter((x) => x != null);
    const lineVal = round(median(lineVals), 2);
    const spaceBeforePt = round(median(list.map((e) => e.spaceBeforePt)), 1);
    const spaceAfterPt = round(median(list.map((e) => e.spaceAfterPt)), 1);
    const firstLineChars = round(median(list.map((e) => e.firstLineChars)), 2);
    const hangingChars = round(median(list.map((e) => e.hangingChars)), 2);
    const charSpacingPt = round(median(list.map((e) => e.charSpacingPt)), 1);
    const color = mode(list.map((e) => e.color));
    const italic = majority(list.map((e) => e.italic));
    const underline = majority(list.map((e) => e.underline));
    const keepNext = majority(list.map((e) => e.keepNext));
    const pageBreakBefore = majority(list.map((e) => e.pageBreakBefore));
    const widowControl = majority(list.map((e) => e.widowControl));
    const maxWidthCm = round(median(list.map((e) => e.imageWidthCm)), 2);

    roles[key] = {
      label: ROLE_LABEL[key] || key,
      fontEastAsia: fonts,
      fontAscii: fontsAscii,
      sizePt,
      bold,
      align,
      lineType,
      lineVal,
      spaceBeforePt,
      spaceAfterPt,
      firstLineChars,
      hangingChars,
      charSpacingPt,
      color,
      italic,
      underline,
      keepNext,
      pageBreakBefore,
      widowControl,
      maxWidthCm,
      sampleCount: list.length,
    };
  }

  const page = layout.page || {};
  return {
    page: {
      paper: page.paper || null,
      orientation: page.orientation || null,
      columns: page.columns ?? null,
      pageNumberStart: page.pageNumberStart ?? null,
      evenAndOddHeaders: page.evenAndOddHeaders ?? null,
      firstPageDifferent: page.firstPageDifferent ?? null,
      marginCm: page.marginCm
        ? {
            top: round(page.marginCm.top, 2),
            bottom: round(page.marginCm.bottom, 2),
            left: round(page.marginCm.left, 2),
            right: round(page.marginCm.right, 2),
          }
        : null,
    },
    roles,
  };
}

function emptyRow() {
  return Object.fromEntries(HEADERS.map((h) => [h, ""]));
}

/** 表格级规则聚合（三线表 / 表头 / 跨页重复 / 表头行数） */
export function aggregateTableRules(tables) {
  const list = tables || [];
  if (!list.length) return null;
  return {
    threeLine: majority(list.map((t) => t.threeLine)),
    headerBold: majority(list.map((t) => t.headerBold)),
    headerCenter: majority(list.map((t) => t.headerCenter)),
    repeatHeader: majority(list.map((t) => t.repeatHeader)),
    headerRows: round(median(list.map((t) => t.headerRows)), 0),
    sampleCount: list.length,
  };
}

/** 题注编号格式：取该角色题注中出现最多的形态（表N-M / 表N / 图N-M / 图N） */
export function aggregateCaptions(layout) {
  const summarize = (role, prefix) => {
    const texts = (layout.paragraphs || [])
      .filter((p) => p.role === role && p.text && !p.text.includes("（图片）"))
      .map((p) => String(p.text).trim());
    if (!texts.length) return null;
    const numbered = texts.filter((t) =>
      new RegExp(`^${prefix}\\s*\\d+`).test(t),
    );
    if (!numbered.length) return { count: texts.length, format: null, sample: texts[0] };
    const sub = numbered.filter((t) =>
      new RegExp(`^${prefix}\\s*\\d+\\s*[-—－.．]\\s*\\d+`).test(t),
    ).length;
    return {
      count: texts.length,
      numbered: numbered.length,
      format: sub >= numbered.length / 2 ? `${prefix}N-M` : `${prefix}N`,
      sample: numbered[0],
    };
  };
  const table = summarize("table_caption", "表");
  const figure = summarize("figure_caption", "图");
  if (!table && !figure) return null;
  return { table: table || undefined, figure: figure || undefined };
}

/**
 * @param {{
 *   input: string,
 *   outExcel: string,
 *   templateName?: string,
 * }} opts
 */
export async function writeLayoutExcelFromSample(opts) {
  const abs = path.resolve(opts.input);
  if (!fs.existsSync(abs)) throw new Error(`找不到排版样例: ${abs}`);
  if (path.extname(abs).toLowerCase() !== ".docx") {
    throw new Error(`排版样例须为 .docx：${abs}`);
  }

  const layout = await parseDocxLayout(abs);
  const agg = aggregateLayoutRoles(layout);
  if (!Object.keys(agg.roles).length && !agg.page.marginCm && !agg.page.paper) {
    throw new Error("样例中未读到可用版式（请确认含正文/标题样式与页面设置）");
  }

  const template = opts.templateName || "默认";
  const rows = [];

  const pageRow = emptyRow();
  pageRow["模板/栏目名"] = template;
  pageRow["角色"] = "页面";
  if (agg.page.paper) pageRow["纸张"] = agg.page.paper;
  if (agg.page.orientation) {
    pageRow["方向"] = agg.page.orientation === "landscape" ? "横向" : "纵向";
  }
  if (agg.page.marginCm) {
    pageRow["上边距cm"] = agg.page.marginCm.top ?? "";
    pageRow["下边距cm"] = agg.page.marginCm.bottom ?? "";
    pageRow["左边距cm"] = agg.page.marginCm.left ?? "";
    pageRow["右边距cm"] = agg.page.marginCm.right ?? "";
  }
  if (agg.page.columns != null) pageRow["分栏数"] = agg.page.columns;
  if (agg.page.pageNumberStart != null) {
    pageRow["页码起始"] = agg.page.pageNumberStart;
  }
  if (agg.page.evenAndOddHeaders != null) {
    pageRow["奇偶页不同"] = agg.page.evenAndOddHeaders ? "是" : "否";
  }
  if (agg.page.firstPageDifferent != null) {
    pageRow["首页不同"] = agg.page.firstPageDifferent ? "是" : "否";
  }
  pageRow["备注"] = `由样例 ${path.basename(abs)} 自动提取`;
  rows.push(pageRow);

  for (const key of [
    "title",
    "body",
    "heading1",
    "heading2",
    "heading3",
    "abstract",
    "keywords",
    "footnote",
    "references",
    "figure_caption",
    "table_caption",
    "table_header",
    "table_text",
    "figure_image",
    "header",
    "footer",
  ]) {
    const r = agg.roles[key];
    if (!r) continue;
    const row = emptyRow();
    row["模板/栏目名"] = template;
    row["角色"] = r.label;
    if (r.fontEastAsia) row["中文字体"] = r.fontEastAsia;
    if (r.fontAscii) row["西文字体"] = r.fontAscii;
    if (r.sizePt != null) row["字号磅"] = r.sizePt;
    if (r.bold != null) row["加粗"] = r.bold ? "是" : "否";
    if (r.align) row["对齐"] = formatAlignLabel(r.align);
    if (r.lineVal != null) {
      row["行距类型"] = r.lineType === "auto" ? "多倍" : "固定";
      row["行距值"] = r.lineVal;
    }
    if (r.spaceBeforePt != null) row["段前磅"] = r.spaceBeforePt;
    if (r.spaceAfterPt != null) row["段后磅"] = r.spaceAfterPt;
    if (r.firstLineChars != null) row["首行缩进字符"] = r.firstLineChars;
    if (r.hangingChars != null) row["悬挂缩进字符"] = r.hangingChars;
    if (r.charSpacingPt != null) row["字符间距磅"] = r.charSpacingPt;
    if (r.color) row["字体颜色"] = r.color;
    if (r.italic != null) row["斜体"] = r.italic ? "是" : "否";
    if (r.underline != null) row["下划线"] = r.underline ? "是" : "否";
    if (r.keepNext != null) row["与下段同页"] = r.keepNext ? "是" : "否";
    if (r.pageBreakBefore != null) row["另起页"] = r.pageBreakBefore ? "是" : "否";
    if (r.widowControl != null) row["孤行控制"] = r.widowControl ? "是" : "否";
    if (r.maxWidthCm != null) row["最大宽度cm"] = r.maxWidthCm;
    if (key === "header" && layout.headerFooter?.header?.text) {
      row["页眉文本"] = layout.headerFooter.header.text;
    }
    const pnRole = layout.headerFooter?.footer?.pageNumber
      ? "footer"
      : layout.headerFooter?.header?.pageNumber
        ? "header"
        : null;
    if (key === pnRole) {
      row["页码"] = "是";
      row["页码位置"] = pnRole === "footer" ? "页脚" : "页眉";
      const pnAlign = layout.headerFooter[pnRole].pageNumberAlign;
      if (pnAlign) row["页码对齐"] = formatAlignLabel(pnAlign);
    }
    row["备注"] = `样例聚合 ${r.sampleCount} 段`;
    rows.push(row);
  }

  const tableAgg = aggregateTableRules(layout.tables);
  const captionAgg = aggregateCaptions(layout);
  if (tableAgg) {
    const row = emptyRow();
    row["模板/栏目名"] = template;
    row["角色"] = "表格";
    if (tableAgg.threeLine != null) row["三线表"] = tableAgg.threeLine ? "是" : "否";
    if (tableAgg.headerBold != null) row["表头加粗"] = tableAgg.headerBold ? "是" : "否";
    if (tableAgg.headerCenter != null) {
      row["表头居中"] = tableAgg.headerCenter ? "是" : "否";
    }
    if (tableAgg.repeatHeader != null) {
      row["重复表头"] = tableAgg.repeatHeader ? "是" : "否";
    }
    if (tableAgg.headerRows != null) row["表头行数"] = tableAgg.headerRows;
    row["备注"] = `样例聚合 ${tableAgg.sampleCount} 个表格`;
    rows.push(row);
  }

  if (captionAgg) {
    const row = emptyRow();
    row["模板/栏目名"] = template;
    row["角色"] = "题注";
    if (captionAgg.table) {
      row["表题编号"] = captionAgg.table.format || "无";
    }
    if (captionAgg.figure) {
      row["图题编号"] = captionAgg.figure.format || "无";
    }
    row["备注"] = "由样例题注段落归纳编号格式";
    rows.push(row);
  }

  const outAbs = path.resolve(opts.outExcel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  const wb = new ExcelJS.Workbook();
  wb.creator = "需求文档智能审查助手（req-audit）";
  const ws = wb.addWorksheet("排版规则");
  ws.addRow(HEADERS);
  for (const row of rows) {
    ws.addRow(HEADERS.map((h) => row[h]));
  }
  ws.getRow(1).font = { bold: true };
  await wb.xlsx.writeFile(outAbs);

  return {
    sourceSample: abs,
    outExcel: outAbs,
    template,
    roleKeys: Object.keys(agg.roles),
    page: agg.page,
    paragraph_count: layout.paragraph_count,
  };
}
