/**
 * 排版扫描：加载 ruleset + 读取 Word 实测 → 对比 → 报告
 */
import fs from "node:fs";
import path from "node:path";
import { parseDocxLayout, formatAlignLabel } from "./parse/docx_layout.js";
import { rebuildIssueStats } from "./report/report_normalize.js";

const ROLE_LABELS = {
  page: "页面",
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
  figure_image: "图片",
  header: "页眉",
  footer: "页脚",
};

const LAYOUT_RULE_TITLES = {
  PAGE_PAPER: "页面设置：纸张大小",
  PAGE_ORIENTATION: "页面设置：纸张方向",
  PAGE_COLUMNS: "页面设置：分栏",
  PAGE_NUMBER_START: "页面设置：页码起始",
  PAGE_ODD_EVEN: "页面设置：奇偶页不同",
  PAGE_FIRST_PAGE: "页面设置：首页不同",
  PAGE_MARGIN: "页面设置：页边距",
  FONT: "字体：中文字体",
  FONT_ASCII: "字体：西文字体",
  SIZE: "字体：字号",
  BOLD: "字体：加粗",
  ALIGN: "段落：对齐方式",
  SPACE_BEFORE: "段落：段前间距",
  SPACE_AFTER: "段落：段后间距",
  LINE_SPACING: "段落：行距",
  INDENT: "段落：首行缩进",
  HANGING_INDENT: "段落：悬挂缩进",
  CHAR_SPACING: "字体：字符间距",
  COLOR: "字体：字体颜色",
  ITALIC: "字体：斜体",
  UNDERLINE: "字体：下划线",
  KEEP_NEXT: "段落：与下段同页",
  PAGE_BREAK: "段落：段前分页",
  WIDOW_CONTROL: "段落：孤行控制",
  IMAGE_WIDTH: "图片：宽度",
  TABLE_THREE_LINE: "表格：三线表",
  TABLE_HEADER_BOLD: "表格：表头加粗",
  TABLE_HEADER_CENTER: "表格：表头居中",
  TABLE_REPEAT_HEADER: "表格：重复表头",
  TABLE_HEADER_ROWS: "表格：表头行数",
  HEADER_MISSING: "页眉：缺失",
  PAGE_NUMBER_MISSING: "页码：缺失",
  PAGE_NUMBER_ALIGN: "页码：对齐位置",
  CAPTION_TABLE_FORMAT: "题注：表题编号格式",
  CAPTION_FIGURE_FORMAT: "题注：图题编号格式",
};

const LAYOUT_FIX_TIPS = {
  PAGE_PAPER: "布局 → 纸张大小 → 选择模板要求的纸张（通常为 A4）。",
  PAGE_ORIENTATION: "布局 → 纸张方向 → 选择纵向或横向。",
  PAGE_COLUMNS: "布局 → 栏 → 选择「一栏」。",
  PAGE_NUMBER_START: "插入 → 页码 → 设置页码格式 → 起始页码改为模板值。",
  PAGE_ODD_EVEN: "布局 → 页面设置 → 版式 → 勾选「奇偶页不同」。",
  PAGE_FIRST_PAGE: "布局 → 页面设置 → 版式 → 勾选「首页不同」。",
  PAGE_MARGIN: "布局 → 页边距 → 自定义边距 → 按模板填写上/下/左/右数值。",
  FONT: "开始 → 字体 → 中文字体改为模板要求；建议右键对应样式（如「正文」「标题 1」）→ 修改 → 字体，统一生效。",
  FONT_ASCII: "开始 → 字体 → 西文字体改为模板要求；建议修改对应样式统一生效。",
  SIZE: "开始 → 字号改为模板要求；建议通过对应样式统一修改。",
  BOLD: "开始 → 字体 → 按模板勾选/取消「加粗」；建议通过对应样式统一修改。",
  ALIGN: "开始 → 段落 → 对齐方式改为模板要求（居中/两端对齐等）。",
  SPACE_BEFORE: "开始 → 段落 → 段前间距改为模板值。",
  SPACE_AFTER: "开始 → 段落 → 段后间距改为模板值。",
  LINE_SPACING: "开始 → 段落 → 行距 → 选择「固定值」并填写模板值；建议修改「正文」等样式。",
  INDENT: "开始 → 段落 → 特殊格式 → 首行缩进改为模板字符数。",
  HANGING_INDENT: "开始 → 段落 → 特殊格式 → 悬挂缩进改为模板字符数。",
  CHAR_SPACING: "开始 → 字体 → 高级 → 字符间距改为模板值。",
  COLOR: "开始 → 字体 → 字体颜色改为模板颜色。",
  ITALIC: "开始 → 字体 → 取消或勾选「斜体」。",
  UNDERLINE: "开始 → 字体 → 取消或勾选「下划线」。",
  KEEP_NEXT: "开始 → 段落 → 换行与分页 → 勾选「与下段同页」。",
  PAGE_BREAK: "开始 → 段落 → 换行与分页 → 勾选「段前分页」。",
  WIDOW_CONTROL: "开始 → 段落 → 换行与分页 → 勾选「孤行控制」。",
  IMAGE_WIDTH: "选中图片 → 图片格式 → 大小 → 将宽度调整为模板上限以内。",
  TABLE_THREE_LINE: "选中表格 → 表格设计 → 边框 → 仅保留上下框线与表头下框线，取消竖线。",
  TABLE_HEADER_BOLD: "选中表头行 → 开始 → 加粗；建议通过「表头」样式统一。",
  TABLE_HEADER_CENTER: "选中表头行 → 开始 → 居中对齐。",
  TABLE_REPEAT_HEADER: "选中表头行 → 表格布局 → 数据 → 勾选「重复标题行」。",
  TABLE_HEADER_ROWS: "按模板调整表头行数（合并/拆分表头行，使首行结构一致）。",
  HEADER_MISSING: "插入 → 页眉 → 按模板添加页眉内容（通常为项目名称/编号）。",
  PAGE_NUMBER_MISSING: "插入 → 页码 → 选择模板要求的页码位置。",
  PAGE_NUMBER_ALIGN: "双击页脚页码段落 → 开始 → 段落对齐方式改为模板要求（居中/右对齐）。",
  CAPTION_TABLE_FORMAT: "按模板统一表题编号（如「表1-1」「表1」），插入题注时选择对应编号格式。",
  CAPTION_FIGURE_FORMAT: "按模板统一图题编号（如「图1-1」「图1」），插入题注时选择对应编号格式。",
};

function layoutFixTip(code) {
  return LAYOUT_FIX_TIPS[code] || "按版式模板调整对应 Word 设置。";
}

/** 题注编号格式 → 正则。外部 ruleset 字段须先过白名单，防 ReDoS */
const CAPTION_FORMAT_RE = /^[\u4e00-\u9fa5A-Za-z0-9NM\s\-—－.．/／]{1,32}$/;
function captionRegex(format) {
  if (!format) return null;
  const s = String(format);
  if (!CAPTION_FORMAT_RE.test(s)) return null;
  const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 连续 N/M 合并为单个有界量词，避免生成 \d+\d+ 这类灾难性回溯片段
  return new RegExp(`^\\s*${escaped.replace(/[NM]+/g, "\\d{1,6}")}`);
}

const TABLE_CHECKS = [
  ["threeLine", "TABLE_THREE_LINE", "三线表"],
  ["headerBold", "TABLE_HEADER_BOLD", "表头加粗"],
  ["headerCenter", "TABLE_HEADER_CENTER", "表头居中"],
  ["repeatHeader", "TABLE_REPEAT_HEADER", "重复表头"],
];

function normColor(v) {
  return String(v || "").trim().replace(/^#/, "").toLowerCase();
}

/** 外部 ruleset 结构校验：类型不符即拒绝，避免 join/toFixed 在未校验值上抛错 */
function validateRuleset(raw, abs) {
  const bad = (field, expect) => {
    throw new Error(`规则集字段 ${field} 须为${expect}：${abs}`);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("根节点", "对象");
  if (!raw.roles || typeof raw.roles !== "object" || Array.isArray(raw.roles)) {
    bad("roles", "对象");
  }
  const strArr = (v, field) => {
    if (v != null && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) {
      bad(field, "字符串数组");
    }
  };
  const num = (v, field) => {
    if (v != null && (typeof v !== "number" || !Number.isFinite(v))) bad(field, "有限数字");
  };
  const obj = (v, field) => {
    if (v != null && (!v || typeof v !== "object" || Array.isArray(v))) bad(field, "对象");
  };
  for (const [role, rule] of Object.entries(raw.roles)) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) bad(`roles.${role}`, "对象");
    strArr(rule.fontEastAsia, `roles.${role}.fontEastAsia`);
    strArr(rule.fontAscii, `roles.${role}.fontAscii`);
    for (const k of ["sizePt", "spaceBeforePt", "spaceAfterPt", "firstLineChars"]) {
      num(rule[k], `roles.${role}.${k}`);
    }
    obj(rule.lineSpacing, `roles.${role}.lineSpacing`);
  }
  obj(raw.page, "page");
  obj(raw.page?.marginCm, "page.marginCm");
  for (const side of ["top", "bottom", "left", "right"]) {
    num(raw.page?.marginCm?.[side], `page.marginCm.${side}`);
  }
  num(raw.page?.columns, "page.columns");
  obj(raw.tolerance, "tolerance");
  for (const k of ["sizePt", "spacingPt", "marginCm"]) num(raw.tolerance?.[k], `tolerance.${k}`);
  obj(raw.table, "table");
  obj(raw.caption, "caption");
  for (const [k, v] of Object.entries(raw.caption || {})) {
    if (v?.format != null && typeof v.format !== "string") bad(`caption.${k}.format`, "字符串");
  }
  return raw;
}

function loadRuleset(rulesetPath) {
  const abs = path.resolve(rulesetPath);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(abs, "utf-8"));
  } catch (err) {
    throw new Error(`规则集 JSON 解析失败：${abs}（${err.message}）`);
  }
  return { abs, data: validateRuleset(raw, abs) };
}

/**
 * 排版检查开关（实验性功能）：
 * CLI 单次覆盖（--layout / --skip-layout，互斥）> 配置文件 layoutCheck.enabled > 默认关闭。
 */
export const LAYOUT_DEFAULT_ENABLED = false;

export function resolveLayoutEnabled({
  flagOn = false,
  flagOff = false,
  configEnabled = null,
} = {}) {
  if (flagOn && flagOff) {
    throw new Error("--layout 与 --skip-layout 互斥，请只传其一");
  }
  if (flagOn) return true;
  if (flagOff) return false;
  return typeof configEnabled === "boolean"
    ? configEnabled
    : LAYOUT_DEFAULT_ENABLED;
}

/** 功能关闭时写入报告的 layout 块（字段与启用态一致，便于渲染统一处理） */
export function layoutDisabledBlock() {
  return {
    enabled: false,
    ruleset_id: null,
    ruleset_status: null,
    ruleset_inactive: null,
    issue_count: 0,
    note: "排版检查未启用（实验性功能，默认关闭）；本次未比对版式",
  };
}

/** page/roles 皆空 → 本期未启用排版标准（占位规则集） */
export function isLayoutRulesetInactive(ruleset) {
  const page = ruleset?.page || {};
  const roles = ruleset?.roles || {};
  const margin = page.marginCm || {};
  const pageEmpty =
    !page.paper &&
    !page.orientation &&
    !Object.keys(margin).some((k) => margin[k] != null && margin[k] !== "");
  const rolesEmpty = Object.keys(roles).length === 0;
  const tableEmpty = Object.keys(ruleset?.table || {}).length === 0;
  const extrasEmpty =
    !ruleset?.header?.present &&
    !ruleset?.pageNumber?.required &&
    !Object.values(ruleset?.caption || {}).some((v) => v && v.format);
  return pageEmpty && rolesEmpty && tableEmpty && extrasEmpty;
}

function near(a, b, tol) {
  if (a == null || b == null) return true; // 缺测值不报该项
  return Math.abs(Number(a) - Number(b)) <= tol;
}

function fontOk(actual, allowed) {
  if (!allowed || !allowed.length) return true;
  if (!actual) return false;
  const a = String(actual).toLowerCase();
  return allowed.some((x) => a.includes(String(x).toLowerCase()) || String(x).toLowerCase().includes(a));
}

function describeSpacing(s) {
  if (!s) return "未设置";
  if (s.type === "auto" || s.type === "multiple") {
    return s.multiple != null ? `${s.multiple} 倍` : "多倍行距";
  }
  if (s.type === "exact" || s.type === "atLeast") {
    return s.pt != null ? `固定值 ${s.pt} 磅` : "固定值";
  }
  return s.type;
}

function compareLineSpacing(actual, expect, tolPt) {
  if (!expect) return null;
  if (!actual) {
    return { ok: false, detail: `当前未设置行距，模板要求${describeSpacing(expect)}。` };
  }
  if (expect.type === "exact") {
    if (actual.type !== "exact" && actual.type !== "atLeast") {
      return {
        ok: false,
        detail: `行距实际为 ${describeSpacing(actual)}，模板要求固定值 ${expect.pt} 磅。`,
      };
    }
    const ok = near(actual.pt, expect.pt, tolPt);
    return {
      ok,
      detail: ok ? null : `行距实际为 ${actual.pt} 磅，模板要求固定值 ${expect.pt} 磅。`,
    };
  }
  if (expect.type === "auto" || expect.type === "multiple") {
    const ok = actual.multiple != null && near(actual.multiple, expect.multiple ?? expect.pt, 0.05);
    return {
      ok,
      detail: ok ? null : `行距实际为 ${describeSpacing(actual)}，模板要求 ${expect.multiple ?? expect.pt} 倍。`,
    };
  }
  return null;
}

/**
 * @param {{ input: string, rulesetPath: string, outDir?: string, sampleLimit?: number }} opts
 */
export async function runLayoutCheck(opts) {
  const { abs: rulesetAbs, data: ruleset } = loadRuleset(opts.rulesetPath);
  const tol = ruleset.tolerance || { sizePt: 0.5, spacingPt: 0.5, marginCm: 0.05 };
  const layout = await parseDocxLayout(opts.input);

  const issues = [];
  const sampleLimit = opts.sampleLimit ?? 8;

  // 页面
  if (ruleset.page?.paper && layout.page?.paper && ruleset.page.paper !== layout.page.paper) {
    issues.push({
      code: "PAGE_PAPER",
      role: "page",
      message: `纸张大小实际为「${layout.page.paper}」，模板要求「${ruleset.page.paper}」。`,
      location: "页面设置",
    });
  }
  if (
    ruleset.page?.orientation &&
    layout.page?.orientation &&
    ruleset.page.orientation !== layout.page.orientation
  ) {
    const exp = ruleset.page.orientation === "landscape" ? "横向" : "纵向";
    const act = layout.page.orientation === "landscape" ? "横向" : "纵向";
    issues.push({
      code: "PAGE_ORIENTATION",
      role: "page",
      message: `页面方向实际为「${act}」，模板要求「${exp}」。`,
      location: "页面设置",
    });
  }
  if (
    ruleset.page?.columns != null &&
    layout.page?.columns != null &&
    Number(ruleset.page.columns) !== Number(layout.page.columns)
  ) {
    issues.push({
      code: "PAGE_COLUMNS",
      role: "page",
      message: `页面实际为 ${layout.page.columns} 栏，模板要求 ${ruleset.page.columns} 栏。`,
      location: "页面设置",
    });
  }
  if (
    ruleset.page?.pageNumberStart != null &&
    layout.page?.pageNumberStart != null &&
    Number(ruleset.page.pageNumberStart) !== Number(layout.page.pageNumberStart)
  ) {
    issues.push({
      code: "PAGE_NUMBER_START",
      role: "page",
      message: `页码起始实际为 ${layout.page.pageNumberStart}，模板要求从 ${ruleset.page.pageNumberStart} 开始。`,
      location: "页面设置",
    });
  }
  for (const [key, code, label] of [
    ["evenAndOddHeaders", "PAGE_ODD_EVEN", "奇偶页不同"],
    ["firstPageDifferent", "PAGE_FIRST_PAGE", "首页不同"],
  ]) {
    const exp = ruleset.page?.[key];
    const act = layout.page?.[key];
    if (exp != null && act != null && Boolean(exp) !== Boolean(act)) {
      issues.push({
        code,
        role: "page",
        message: exp
          ? `未启用「${label}」，模板要求启用。`
          : `已启用「${label}」，模板要求不启用。`,
        location: "页面设置",
      });
    }
  }
  const SIDE_CN = { top: "上", bottom: "下", left: "左", right: "右" };
  if (ruleset.page?.marginCm && layout.page?.marginCm) {
    for (const side of ["top", "bottom", "left", "right"]) {
      const exp = ruleset.page.marginCm[side];
      const act = layout.page.marginCm[side];
      if (exp == null || act == null) continue;
      if (!near(act, exp, tol.marginCm ?? 0.05)) {
        issues.push({
          code: "PAGE_MARGIN",
          role: "page",
          message: `页边距${SIDE_CN[side]}实际为 ${Number(act).toFixed(2)} cm，模板要求 ${exp} cm。`,
          location: "页面设置",
        });
      }
    }
  }

  // 页眉 / 页码（模板要求时）
  const hf = layout.headerFooter || {};
  if (ruleset.header?.present && (!hf.header?.present || !hf.header?.text)) {
    issues.push({
      code: "HEADER_MISSING",
      role: "page",
      message: ruleset.header.text
        ? `方案缺少页眉（模板页眉为「${ruleset.header.text}」）。`
        : "方案缺少页眉，模板要求设置页眉。",
      location: "页面设置",
    });
  }
  if (ruleset.pageNumber?.required) {
    const found = hf.header?.pageNumber
      ? { align: hf.header.pageNumberAlign, in: "header" }
      : hf.footer?.pageNumber
        ? { align: hf.footer.pageNumberAlign, in: "footer" }
        : null;
    if (!found) {
      const where = ruleset.pageNumber.in === "header" ? "页眉" : "页脚";
      issues.push({
        code: "PAGE_NUMBER_MISSING",
        role: "page",
        message: `方案${where}缺少页码，模板要求插入页码。`,
        location: "页面设置",
      });
    } else if (
      ruleset.pageNumber.align &&
      found.align &&
      ruleset.pageNumber.align !== found.align
    ) {
      issues.push({
        code: "PAGE_NUMBER_ALIGN",
        role: "page",
        message: `页码实际为${formatAlignLabel(found.align) || found.align}，模板要求${formatAlignLabel(ruleset.pageNumber.align) || ruleset.pageNumber.align}。`,
        location: "页面设置",
      });
    }
  }

  // 段落：按角色抽样对比（同角色最多报 sampleLimit 条，避免爆炸）
  const roleCounts = {};
  for (const p of layout.paragraphs) {
    const roleRule = ruleset.roles[p.role];
    if (!roleRule) continue;
    roleCounts[p.role] = (roleCounts[p.role] || 0) + 1;
    // 抽样按「已报问题的段落数」计：单段可同时命中十余项检查，按 issue 数计会漏报后续段落
    if ((roleCounts[`${p.role}_paras`] || 0) >= sampleLimit) continue;

    const eff = p.effective;
    const roleLabel = ROLE_LABELS[p.role] || p.role;
    const loc = `第${p.index}段 · ${roleLabel} · 「${p.text}」`;

    let paraReported = false;
    const bump = () => {
      roleCounts[`${p.role}_issues`] = (roleCounts[`${p.role}_issues`] || 0) + 1;
      if (!paraReported) {
        paraReported = true;
        roleCounts[`${p.role}_paras`] = (roleCounts[`${p.role}_paras`] || 0) + 1;
      }
    };

    if (roleRule.fontEastAsia?.length && !fontOk(eff.fontEastAsia, roleRule.fontEastAsia)) {
      issues.push({
        code: "FONT",
        role: p.role,
        message: `中文字体实际为「${eff.fontEastAsia || "未识别"}」，模板要求「${roleRule.fontEastAsia.join("/")}」。`,
        location: loc,
      });
      bump();
    }
    if (roleRule.fontAscii?.length && !fontOk(eff.fontAscii, roleRule.fontAscii)) {
      issues.push({
        code: "FONT_ASCII",
        role: p.role,
        message: `西文字体实际为「${eff.fontAscii || "未识别"}」，模板要求「${roleRule.fontAscii.join("/")}」。`,
        location: loc,
      });
      bump();
    }
    if (roleRule.sizePt != null && eff.sizePt != null && !near(eff.sizePt, roleRule.sizePt, tol.sizePt)) {
      issues.push({
        code: "SIZE",
        role: p.role,
        message: `字号实际为 ${eff.sizePt} 磅，模板要求 ${roleRule.sizePt} 磅。`,
        location: loc,
      });
      bump();
    }
    if (roleRule.bold != null && eff.bold != null && Boolean(eff.bold) !== Boolean(roleRule.bold)) {
      issues.push({
        code: "BOLD",
        role: p.role,
        message: `当前${eff.bold ? "已加粗" : "未加粗"}，模板要求${roleRule.bold ? "加粗" : "不加粗"}。`,
        location: loc,
      });
      bump();
    }
    if (roleRule.align && eff.align && roleRule.align !== eff.align) {
      issues.push({
        code: "ALIGN",
        role: p.role,
        message: `对齐方式实际为「${formatAlignLabel(eff.align)}」，模板要求「${formatAlignLabel(roleRule.align)}」。`,
        location: loc,
      });
      bump();
    }
    if (
      roleRule.spaceBeforePt != null &&
      eff.spaceBeforePt != null &&
      !near(eff.spaceBeforePt, roleRule.spaceBeforePt, tol.spacingPt)
    ) {
      issues.push({
        code: "SPACE_BEFORE",
        role: p.role,
        message: `段前间距实际为 ${eff.spaceBeforePt} 磅，模板要求 ${roleRule.spaceBeforePt} 磅。`,
        location: loc,
      });
      bump();
    }
    if (
      roleRule.spaceAfterPt != null &&
      eff.spaceAfterPt != null &&
      !near(eff.spaceAfterPt, roleRule.spaceAfterPt, tol.spacingPt)
    ) {
      issues.push({
        code: "SPACE_AFTER",
        role: p.role,
        message: `段后间距实际为 ${eff.spaceAfterPt} 磅，模板要求 ${roleRule.spaceAfterPt} 磅。`,
        location: loc,
      });
      bump();
    }
    const ls = compareLineSpacing(eff.lineSpacing, roleRule.lineSpacing, tol.spacingPt);
    if (ls && !ls.ok) {
      issues.push({
        code: "LINE_SPACING",
        role: p.role,
        message: ls.detail,
        location: loc,
      });
      bump();
    }
    if (
      roleRule.firstLineChars != null &&
      eff.firstLineChars != null &&
      !near(eff.firstLineChars, roleRule.firstLineChars, 0.35)
    ) {
      issues.push({
        code: "INDENT",
        role: p.role,
        message: `首行缩进实际约 ${Number(eff.firstLineChars).toFixed(2)} 字符，模板要求约 ${roleRule.firstLineChars} 字符。`,
        location: loc,
      });
      bump();
    }
    if (
      roleRule.hangingChars != null &&
      eff.hangingChars != null &&
      !near(eff.hangingChars, roleRule.hangingChars, 0.35)
    ) {
      issues.push({
        code: "HANGING_INDENT",
        role: p.role,
        message: `悬挂缩进实际约 ${Number(eff.hangingChars).toFixed(2)} 字符，模板要求约 ${roleRule.hangingChars} 字符。`,
        location: loc,
      });
      bump();
    }
    if (
      roleRule.charSpacingPt != null &&
      eff.charSpacingPt != null &&
      !near(eff.charSpacingPt, roleRule.charSpacingPt, tol.spacingPt)
    ) {
      issues.push({
        code: "CHAR_SPACING",
        role: p.role,
        message: `字符间距实际为 ${eff.charSpacingPt} 磅，模板要求 ${roleRule.charSpacingPt} 磅。`,
        location: loc,
      });
      bump();
    }
    if (roleRule.color && eff.color && normColor(roleRule.color) !== normColor(eff.color)) {
      issues.push({
        code: "COLOR",
        role: p.role,
        message: `字体颜色实际为 ${eff.color}，模板要求 ${roleRule.color}。`,
        location: loc,
      });
      bump();
    }
    for (const [key, code, label] of [
      ["italic", "ITALIC", "斜体"],
      ["underline", "UNDERLINE", "下划线"],
      ["keepNext", "KEEP_NEXT", "与下段同页"],
      ["pageBreakBefore", "PAGE_BREAK", "另起页"],
      ["widowControl", "WIDOW_CONTROL", "孤行控制"],
    ]) {
      const exp = roleRule[key];
      const act = eff[key];
      if (exp != null && act != null && Boolean(exp) !== Boolean(act)) {
        let message;
        if (code === "ITALIC") {
          message = `当前${act ? "为斜体" : "非斜体"}，模板要求${exp ? "斜体" : "非斜体"}。`;
        } else if (code === "UNDERLINE") {
          message = `当前${act ? "有下划线" : "无下划线"}，模板要求${exp ? "有下划线" : "无下划线"}。`;
        } else if (code === "KEEP_NEXT") {
          message = `${act ? "已勾选" : "未勾选"}「与下段同页」，模板要求${exp ? "勾选" : "不勾选"}。`;
        } else if (code === "PAGE_BREAK") {
          message = `${act ? "已勾选" : "未勾选"}「段前分页」，模板要求${exp ? "勾选" : "不勾选"}。`;
        } else {
          message = `${act ? "已启用" : "未启用"}「孤行控制」，模板要求${exp ? "启用" : "不启用"}。`;
        }
        issues.push({
          code,
          role: p.role,
          message,
          location: loc,
        });
        bump();
      }
    }
    if (
      roleRule.maxWidthCm != null &&
      eff.imageWidthCm != null &&
      Number(eff.imageWidthCm) > Number(roleRule.maxWidthCm) + 0.05
    ) {
      issues.push({
        code: "IMAGE_WIDTH",
        role: p.role,
        message: `图片宽度实际为 ${Number(eff.imageWidthCm).toFixed(2)} cm，模板要求不超过 ${roleRule.maxWidthCm} cm。`,
        location: loc,
      });
      bump();
    }
  }

  // 表格级：三线表 / 表头 / 跨页重复
  const TABLE_MESSAGES = {
    TABLE_THREE_LINE: [
      "当前表格不是三线表，模板要求三线表（仅保留上下框线与表头下框线，无竖线）。",
      "当前表格是三线表，模板要求不使用三线表。",
    ],
    TABLE_HEADER_BOLD: [
      "表头未加粗，模板要求表头加粗。",
      "表头已加粗，模板要求表头不加粗。",
    ],
    TABLE_HEADER_CENTER: [
      "表头未居中，模板要求表头居中。",
      "表头已居中，模板要求表头不居中。",
    ],
    TABLE_REPEAT_HEADER: [
      "未设置「重复表头」，模板要求跨页重复表头。",
      "已设置「重复表头」，模板要求不重复表头。",
    ],
  };
  const tableRules = ruleset.table || {};
  (layout.tables || []).forEach((t, i) => {
    for (const [key, code] of TABLE_CHECKS) {
      const exp = tableRules[key];
      const act = t[key];
      if (exp == null || act == null) continue;
      if (Boolean(exp) !== Boolean(act)) {
        issues.push({
          code,
          role: "table",
          message: exp ? TABLE_MESSAGES[code][0] : TABLE_MESSAGES[code][1],
          location: `第${i + 1}个表格`,
        });
      }
    }
    if (
      tableRules.headerRows != null &&
      t.headerRows != null &&
      Number(tableRules.headerRows) !== Number(t.headerRows)
    ) {
      issues.push({
        code: "TABLE_HEADER_ROWS",
        role: "table",
        message: `表头实际为 ${t.headerRows} 行，模板要求 ${tableRules.headerRows} 行。`,
        location: `第${i + 1}个表格`,
      });
    }
  });

  // 题注编号格式（只校验已存在的题注，不强制每张表/图都加题注）
  const captionRules = ruleset.caption || {};
  for (const [key, role, code, label] of [
    ["table", "table_caption", "CAPTION_TABLE_FORMAT", "表题"],
    ["figure", "figure_caption", "CAPTION_FIGURE_FORMAT", "图题"],
  ]) {
    const format = captionRules[key]?.format;
    const re = captionRegex(format);
    if (!re) continue;
    for (const p of layout.paragraphs) {
      if (p.role !== role) continue;
      const text = String(p.text || "").trim();
      if (!text || text.includes("（图片）")) continue;
      if (re.test(text)) continue;
      issues.push({
        code,
        role,
        message: `${label}编号格式为「${text}」，模板要求「${format}」形式。`,
        location: `第${p.index}段 · ${label} · 「${text}」`,
      });
    }
  }

  // 统一补齐展示字段：位置 / 原文 / 规则名称 / 修复建议
  for (const i of issues) {
    i.roleLabel = ROLE_LABELS[i.role] || i.role;
    i.rule_title = LAYOUT_RULE_TITLES[i.code] || i.code;
    i.suggestion = layoutFixTip(i.code);
    if (!i.original) {
      const m = String(i.location || "").match(/「([^」]*)」\s*$/);
      if (m) i.original = m[1];
      else i.original = "";
    }
  }

  const stem = path.basename(opts.input, path.extname(opts.input));
  // 报告目录：优先调用方传入（audit 传缓存目录）；未传时落到稿件旁的独立目录。
  // （历史版本此处还有一个「.., 缓存, stem」的死分支，两处 fallback 不一致，已清理）
  const reportDir =
    opts.outDir
      ? path.resolve(opts.outDir)
      : path.join(path.dirname(path.resolve(opts.input)), `${stem}_排版检查`);
  fs.mkdirSync(reportDir, { recursive: true });

  const inactive = isLayoutRulesetInactive(ruleset);
  const reportPath = path.join(reportDir, "排版检查报告.md");
  const jsonPath = path.join(reportDir, "排版检查数据.json");
  const reportMd = renderLayoutReport({
    input: opts.input,
    ruleset,
    rulesetAbs,
    layout,
    issues,
    inactive,
  });
  fs.writeFileSync(reportPath, reportMd, "utf-8");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        input: opts.input,
        ruleset: rulesetAbs,
        ruleset_id: ruleset.id,
        ruleset_inactive: inactive,
        page: layout.page,
        headerFooter: layout.headerFooter,
        paragraph_count: layout.paragraph_count,
        issue_count: issues.length,
        issues,
      },
      null,
      2,
    ),
    "utf-8",
  );

  return {
    passed: issues.length === 0,
    inactive,
    issues,
    reportPath,
    jsonPath,
    layout,
    ruleset,
  };
}

function renderLayoutReport({
  input,
  ruleset,
  rulesetAbs,
  layout,
  issues,
  inactive,
}) {
  const conclusion = inactive
    ? "本期未启用排版标准（规则集 page/roles 为空占位），未做版式比对"
    : issues.length
      ? `发现 ${issues.length} 处版式差异`
      : "未发现差异（在已声明检查项内）";
  const lines = [
    "# 排版检查报告",
    "",
    `> 规则集：**${esc(ruleset.name || ruleset.id)}**（${esc(ruleset.status || "n/a")}）· \`${esc(path.basename(rulesetAbs))}\``,
    `> 方案：\`${esc(path.basename(input))}\` · 格式：${esc(layout.format)}`,
    "",
    `结论：**${conclusion}**`,
    "",
    "## 说明",
    "",
  ];
  if (inactive) {
    lines.push(
      "- 当前为**空占位**规则集：不产生 `LAYOUT_*` 问题属正常。",
      "- **0 差异 ≠ 版式合格**；有排版 Excel 后走「规则入库 → 确认入库」。",
      "",
    );
  } else {
    lines.push(
      "- 以 Word（`.docx`）为主；其它格式需转换或后续扩展。",
      "- 仅对比规则集中**已声明**的字段。",
      "- 每类角色最多抽样若干段，避免报告过长。",
      "",
    );
  }
  lines.push(
    "## 页面实测",
    "",
    `- 纸张：${esc(layout.page?.paper || "（未读到）")}`,
    `- 方向：${
      layout.page?.orientation
        ? layout.page.orientation === "landscape"
          ? "横向"
          : "纵向"
        : "（未读到）"
    }`,
    `- 页边距(cm)：${
      layout.page?.marginCm
        ? `上${num(layout.page.marginCm.top)} 下${num(layout.page.marginCm.bottom)} 左${num(layout.page.marginCm.left)} 右${num(layout.page.marginCm.right)}`
        : "（未读到）"
    }`,
    `- 分栏：${esc(layout.page?.columns ?? "（未读到）")}`,
    `- 页码起始：${esc(layout.page?.pageNumberStart ?? "（未读到）")}`,
    `- 奇偶页不同：${layout.page?.evenAndOddHeaders == null ? "（未读到）" : layout.page.evenAndOddHeaders ? "是" : "否"}`,
    `- 首页不同：${layout.page?.firstPageDifferent == null ? "（未读到）" : layout.page.firstPageDifferent ? "是" : "否"}`,
    `- 表格数：${(layout.tables || []).length}`,
    `- 非空段落数：${layout.paragraph_count}`,
    "",
    "## 问题清单",
    "",
  );
  if (!issues.length) {
    lines.push("（无）", "");
  } else {
    lines.push("| 代码 | 角色 | 说明 | 位置 |");
    lines.push("|------|------|------|------|");
    for (const i of issues) {
      lines.push(
        `| ${esc(i.code)} | ${esc(i.role)} | ${esc(i.message)} | ${esc(i.location)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## 下一步", "");
  lines.push(
    "- 本报告由审查流水线 **①排版** 自动生成（`psa audit` 内置），不是单独业务步骤。",
    "- 排版问题（`LAYOUT_*`）已并入同目录 `报告数据.json`；语义问题写 JSONL 后用 `pda issues-add` 落盘，再 `pda report` 出终稿。",
    "",
  );
  if (!inactive && ruleset.status === "draft") {
    lines.push(
      "- 当前规则集为 **draft**：修订正式标准前差异仅供校准。",
      "",
    );
  }
  return lines.join("\n");
}

function num(v) {
  return v == null ? "?" : Number(v).toFixed(2);
}
/** Markdown/HTML 安全转义 + 限长：外部文件名、ruleset 字段、docx 段落文本统一走这里 */
function esc(s) {
  return String(s ?? "")
    .slice(0, 300)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "\\`")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r/g, " ")
    .replace(/\n/g, " ");
}

/** 排版问题 → 审核报告 issues 字段（排版不来自规则收集表，不写严重度） */
export function layoutIssuesToAuditIssues(layoutIssues, _ruleset = {}) {
  return (layoutIssues || []).map((i) => ({
    dimension: "方案完整性",
    severity: "",
    location: i.location || "",
    original: i.original || "",
    reason: `[排版] ${i.message}`,
    rule_id: `LAYOUT_${i.code}`,
    rule_title: i.rule_title || LAYOUT_RULE_TITLES[i.code] || i.code,
    suggestion: i.suggestion || layoutFixTip(i.code),
  }));
}

/** 将排版 issues 并入报告数据并重算统计 */
export function mergeLayoutIntoAuditReport(report, layoutIssues, ruleset = {}) {
  const inactive = isLayoutRulesetInactive(ruleset);
  const layoutAudit = inactive
    ? []
    : layoutIssuesToAuditIssues(layoutIssues, ruleset);
  // 语义问题优先，排版问题附后（REQ-02）；渲染层再做角色/规则聚合
  const issues = [...(report.issues || []), ...layoutAudit];
  const stats = rebuildIssueStats(issues);
  return {
    ...report,
    layout: {
      enabled: true,
      ruleset_id: ruleset.id || null,
      ruleset_status: ruleset.status || null,
      ruleset_inactive: inactive,
      issue_count: layoutAudit.length,
      note: inactive
        ? "排版标准未启用（空占位 ruleset）；0 差异≠版式合格"
        : undefined,
    },
    issues,
    ...stats,
  };
}
