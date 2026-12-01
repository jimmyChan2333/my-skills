/**
 * Excel 附件解析 + 通用勾稽算法（不调模型）。
 *
 * 附件发现：与待审方案同目录下的 .xlsx（排除 ~$ 临时文件）；或 --attachments 显式指定；
 *   以及方案 docx 内以「插入对象」方式嵌入的 Excel 工作簿（word/embeddings/*.xlsx，按内容去重）。
 * 勾稽算法（确定性，BUILTIN_CHK_*）：
 *   BUILTIN_CHK_SUM_001  合计/小计行 ≠ 分项求和
 *   BUILTIN_CHK_SUM_002  权重/占比列合计 ≠ 100%
 *   BUILTIN_CHK_SEQ_001  编号列跳号/重复
 *   BUILTIN_SKEL_EMPTY_1 空工作表（归方案完整性）
 *
 * 问题定位：`附件<文件名> · Sheet「<名>」 · R<r>C<c>`；行条目 id `A<fi>_<sheet>_R<r>`
 * 供语义审续查：行级 sentence_id 与 Markdown 表格一并写入切块。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  loadZipSafe,
  readZipText,
  readZipBuffer,
  getFileBuffer,
} from "../parse/safe_zip.js";

/** 单附件解析上限：Excel 行号最大可到 1048576，必须截断 */
const MAX_SHEETS = 50;
const MAX_ROWS = 20000;
const MAX_COLS = 100;
/** docx 内嵌工作簿数量上限 */
const MAX_EMBEDDED_WORKBOOKS = 50;

/**
 * 合计行识别（包含式）：「权重合计」「类内合计均为100%」等中间位置也命中。
 * 仅用于「该行是否为合计行」判定（isTotalRow / 分组锚点），排除其参与求和。
 */
const TOTAL_LABEL_RE = /(?:合计|总计|小计|汇总|总得分|总分)/;
/** 合计标签单元格（严格锚定开头）：用于 SUM_001 合计行定位，保持原匹配面不变 */
const TOTAL_LABEL_STRICT_RE = /^\s*(?:【[^】]*】)?\s*(?:合计|总计|小计|汇总|总得分|总分)/;
const WEIGHT_HEADER_RE = /(权重|占比|比例|百分比)/;
const ID_HEADER_RE = /(序号|编号|no\.?|id)/i;
/** 金额/预算类表头：金额列数值大且唯一率高，绝不可当编号列 */
const MONEY_HEADER_RE = /(金额|费用|预算|单价|总价|价格|元[）)]?\s*$)/;
const ID_CELL_RE = /^(?:([A-Za-z]{1,4}))?(\d{1,6})$/;
/** 权重列求和容差（百分点） */
const SUM100_TOL = 0.5;
/** 合计行容差（绝对值） */
const SUM_TOL = 0.01;
/** 编号值合理性上限：达到金额量级（≥5 位纯数字）的是度量值而非编号 */
const ID_VALUE_MAX = 9999;

function cellText(v) {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v.text) return String(v.text).trim();
    if (v.result != null) return String(v.result).trim();
    if (Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text || "").join("").trim();
    }
    if (v.hyperlink && v.value) return String(v.value).trim();
  }
  if (typeof v === "number") return String(v);
  return String(v ?? "").trim();
}

/** 解析数字：容忍千分位/百分号/单位；% 归一为 0-1 */
function parseNum(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  let t = s.replace(/[,，\s￥¥元万亿]/g, "");
  let isPct = false;
  if (t.endsWith("%")) {
    isPct = true;
    t = t.slice(0, -1);
  }
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return isPct ? n / 100 : n;
}

function fmt(n) {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

/**
 * 附件发现：显式路径优先；否则与方案同目录 .xlsx；再补充方案 docx 内嵌工作簿。
 * @returns {Promise<Array<{ label: string, abs?: string, buffer?: Buffer, source: string }>>}
 */
export async function collectAttachments({ input, attachments } = {}) {
  const items = [];
  const seen = new Set();
  const push = (item, hash) => {
    const key = hash || `abs:${item.abs}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  const pushPath = (abs, source) => {
    if (!fs.existsSync(abs)) return;
    let hash = "";
    try {
      hash = crypto.createHash("sha256").update(getFileBuffer(abs)).digest("hex");
    } catch {
      hash = "";
    }
    push({ label: path.basename(abs), abs, source }, hash);
  };

  if (attachments && String(attachments).trim()) {
    const base = path.dirname(path.resolve(input || ""));
    for (const s of String(attachments).split(/[,;；]+/)) {
      const p = s.trim();
      if (!p) continue;
      pushPath(path.isAbsolute(p) ? p : path.join(base, p), "指定");
    }
  } else {
    const dir = path.dirname(path.resolve(input || ""));
    if (fs.existsSync(dir)) {
      fs.readdirSync(dir)
        .filter(
          (f) =>
            /\.(xlsx|xlsm)$/i.test(f) &&
            !f.startsWith("~$") &&
            path.resolve(dir, f) !== path.resolve(input || ""),
        )
        .sort()
        .forEach((f) => pushPath(path.join(dir, f), "同目录"));
    }
  }

  // 方案 docx 内嵌的 Excel 工作簿（Word「插入对象 → 由文件创建」的常见形态）
  for (const emb of await readEmbeddedWorkbooks(input)) {
    push({ label: emb.label, buffer: emb.buffer, source: "docx内嵌" }, emb.hash);
  }
  return items;
}

/**
 * 读取 docx 包内 word/embeddings/*.xlsx，以及 OLE「包」对象（oleObject*.bin）中的内嵌工作簿。
 * OLE 包为复合文档，工作簿原始字节以 ZIP 形式位于 Ole10Native 流内，按 PK 头定位并依 EOCD 截取。
 */
async function readEmbeddedWorkbooks(docxPath) {
  const out = [];
  if (!docxPath || !/\.(docx|docm|dotx)$/i.test(docxPath) || !fs.existsSync(docxPath)) return out;
  let zip;
  try {
    zip = await loadZipSafe(docxPath);
  } catch {
    return out;
  }
  const names = Object.keys(zip.files)
    .filter((n) => /^word\/embeddings\/[^/]+\.(xlsx|xlsm|bin)$/i.test(n))
    .sort()
    .slice(0, MAX_EMBEDDED_WORKBOOKS);
  for (const n of names) {
    let buffer = await readZipBuffer(zip, n);
    if (!buffer) continue;
    if (!/\.(xlsx|xlsm)$/i.test(n)) {
      buffer = sliceEmbeddedZip(buffer);
      if (!buffer) continue;
    }
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) continue;
    out.push({
      label: `内嵌:${path.basename(n)}`,
      buffer,
      hash: crypto.createHash("sha256").update(buffer).digest("hex"),
    });
  }
  return out;
}

/** 从字节流中截取内嵌的 ZIP（PK 本地头起，至中央目录结束记录止）；非 OLE 包则返回空 */
function sliceEmbeddedZip(buf) {
  const PK_LOCAL = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const start = buf.indexOf(PK_LOCAL);
  if (start < 0) return null;
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      const end = i + 22 + buf.readUInt16LE(i + 20);
      if (end <= buf.length) return buf.subarray(start, end);
    }
  }
  return null;
}

/**
 * 锚点按「OLE 部件名」对应（不用文档顺序：用例库等附件可能嵌在正文中段，部件序 ≠ 文档序）。
 * relsXml: Id → embeddings/oleObjectN.bin；docXml: 每个 o:OLEObject r:id → 该对象前最近的「附件N_xxx.xlsx」文本。
 */
function extractAnchorByPart(docXml, relsXml) {
  const relMap = new Map();
  for (const m of String(relsXml || "").matchAll(
    /<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g,
  )) {
    relMap.set(m[1], path.basename(m[2]));
  }
  const out = new Map();
  let last = "";
  for (const p of String(docXml || "").split(/<\/w:p>/)) {
    const text = (p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [])
      .map((t) => t.replace(/<[^>]+>/g, ""))
      .join("");
    const m = text.match(/附件[^\s，,。；;（）()]{0,60}\.(?:xlsx|xlsm)/i);
    if (m) last = m[0];
    for (const om of p.matchAll(/<o:OLEObject[^>]*r:id="([^"]+)"/g)) {
      const part = relMap.get(om[1]);
      if (part) out.set(part, last);
    }
  }
  return out;
}

async function loadDocAndRels(docxPath) {
  try {
    const zip = await loadZipSafe(docxPath);
    const docXml = (await readZipText(zip, "word/document.xml")) || "";
    const relsXml =
      (await readZipText(zip, "word/_rels/document.xml.rels")) || "";
    return { docXml, relsXml };
  } catch {
    return { docXml: "", relsXml: "" };
  }
}

/**
 * 模板入库用：提取 docx 内嵌工作簿的结构基准（不含数据）。
 * @returns Promise<{index:number, anchor:string, file:string, sheets:{name:string, headers:string[]}[]}[]>
 */
export async function extractEmbeddedStructures(docxPath) {
  const items = await readEmbeddedWorkbooks(docxPath);
  if (!items.length) return [];
  const atts = await parseAttachments(items);
  const { docXml, relsXml } = await loadDocAndRels(docxPath);
  const anchorMap = extractAnchorByPart(docXml, relsXml);
  return atts.map((a, i) => ({
    index: a.index,
    anchor: anchorMap.get(String(items[i].label).replace(/^内嵌:/, "")) || "",
    file: a.file,
    sheets: a.sheets.map((s) => {
      const first = (s.rows || []).find((r) =>
        (r || []).some((c) => String(c || "").trim()),
      );
      return {
        name: s.name,
        headers: (first || []).map((c) => String(c || "").trim()),
      };
    }),
  }));
}

/** 方案侧：内嵌对象锚点（数组顺序与 readEmbeddedWorkbooks/parseAttachments 的内嵌附件序一致） */
export async function extractEmbeddedAnchors(docxPath) {
  const items = await readEmbeddedWorkbooks(docxPath);
  if (!items.length) return [];
  const { docXml, relsXml } = await loadDocAndRels(docxPath);
  const anchorMap = extractAnchorByPart(docXml, relsXml);
  return items.map(
    (it) => anchorMap.get(String(it.label).replace(/^内嵌:/, "")) || "",
  );
}

/** 解析附件为 { file, name, sheets: [{ name, rows: string[][] }] } */
export async function parseAttachments(items) {
  const attachments = [];
  let fi = 0;
  for (const item of items || []) {
    fi += 1;
    const label = item.label || (item.abs ? path.basename(item.abs) : `附件${fi}`);
    try {
      const wb = new ExcelJS.Workbook();
      // 复用已缓存的文件字节，避免同一附件二次读盘
      if (item.abs) await wb.xlsx.load(getFileBuffer(item.abs));
      else await wb.xlsx.load(item.buffer);
      const sheets = [];
      let sheetsRead = 0;
      for (const sheet of wb.worksheets) {
        if (sheetsRead++ >= MAX_SHEETS) break;
        // 保留真实行号：rows[i] 对应 Excel 第 i+1 行；空行为 undefined
        // Excel 行号可达 1048576，必须截断，否则按下标赋值会产生百万级稀疏数组
        const rows = [];
        let maxRow = 0;
        sheet.eachRow({ includeEmpty: false }, (row, rowNum) => {
          if (rowNum > MAX_ROWS) return;
          rows[rowNum - 1] = row.values.slice(1, MAX_COLS + 1).map(cellText);
          if (rowNum > maxRow) maxRow = rowNum;
        });
        rows.length = maxRow;
        for (let i = 0; i < rows.length; i++) {
          if (!rows[i]) rows[i] = [];
        }
        sheets.push({ name: sheet.name || `Sheet${sheets.length + 1}`, rows });
      }
      attachments.push({
        index: fi,
        file: label,
        abs: item.abs,
        source: item.source,
        sheets,
      });
    } catch (err) {
      attachments.push({
        index: fi,
        file: label,
        abs: item.abs,
        source: item.source,
        error: err.message || String(err),
        sheets: [],
      });
    }
  }
  return attachments;
}

function makeIssue(partial, sheetRef) {
  return {
    sentence_id: partial.sentence_id || "",
    dimension: partial.dimension || "一致性勾稽",
    severity: "",
    location: partial.location || sheetRef || "附件",
    original: partial.original || "",
    reason: `[内置勾稽] ${partial.reason || ""}`.trim(),
    rule_id: partial.rule_id,
    rule_title: partial.rule_title || "",
    suggestion: partial.suggestion || "",
    section_path: [sheetRef],
    source: "builtin-attachment",
  };
}

function sheetRefOf(att, sheet) {
  return `附件${att.index}〈${att.file}〉 · Sheet「${sheet.name}」`;
}

/**
 * 勾稽主入口：对全部附件跑确定性算法。
 * @returns {{ issues: object[], inventory: object[] }}
 */
export function crossCheckAttachments(attachments) {
  const issues = [];
  const inventory = [];
  for (const att of attachments || []) {
    if (att.error) {
      issues.push(
        makeIssue(
          {
            rule_id: "BUILTIN_SKEL_EMPTY_1",
            rule_title: "附件可读性（内置）",
            dimension: "方案完整性",
            location: `附件${att.index}〈${att.file}〉`,
            original: `（无法读取：${att.error}）`,
            reason: "附件文件无法解析，勾稽与语义审均无法覆盖该文件。",
            suggestion: "确认文件未加密/未损坏后重审，或提供可读副本。",
          },
          `附件${att.index}〈${att.file}〉`,
        ),
      );
      continue;
    }
    for (const sheet of att.sheets) {
      const ref = sheetRefOf(att, sheet);
      const dataRows = (sheet.rows || []).filter((r) => r && r.some((c) => c !== ""));
      inventory.push({
        attachment: att.index,
        file: att.file,
        sheet: sheet.name,
        rows: dataRows.length,
      });
      if (!dataRows.length) {
        issues.push(
          makeIssue(
            {
              rule_id: "BUILTIN_SKEL_EMPTY_1",
              rule_title: "空工作表（内置）",
              dimension: "方案完整性",
              location: ref,
              original: `（Sheet「${sheet.name}」无数据行）`,
              reason: "附件工作表为空，评审无法依据该表核查。",
              suggestion: "补充该表数据；若确无内容请删除该工作表。",
            },
            ref,
          ),
        );
        continue;
      }
      issues.push(...checkTotalRows(att, sheet, ref));
      issues.push(...checkWeightColumns(att, sheet, ref));
      issues.push(...checkIdSequence(att, sheet, ref));
    }
  }
  return { issues, inventory };
}

/* ───────── BUILTIN_CHK_SUM_001 合计行 ───────── */

function checkTotalRows(att, sheet, ref) {
  const issues = [];
  const rows = sheet.rows;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const label = row.find((c) => c && TOTAL_LABEL_STRICT_RE.test(c));
    if (!label) continue;
    for (let c = 0; c < row.length; c++) {
      const total = parseNum(row[c]);
      if (total == null) continue;
      // 向上找连续数值块（跳过空/非数值即停）
      let sum = 0;
      let count = 0;
      for (let r2 = r - 1; r2 >= 0; r2--) {
        const v = parseNum((rows[r2] || [])[c]);
        if (v == null) break;
        sum += v;
        count += 1;
      }
      if (count < 2) continue;
      if (Math.abs(sum - total) > Math.max(SUM_TOL, Math.abs(total) * 0.0001)) {
        issues.push(
          makeIssue(
            {
              rule_id: "BUILTIN_CHK_SUM_001",
              rule_title: "合计行与分项求和不一致（内置）",
              location: `${ref} · R${r + 1}C${c + 1}`,
              sentence_id: `A${att.index}_${sheet.name}_R${r + 1}`,
              original: `「${label}」列 ${c + 1}：合计 ${fmt(total)} ≠ 分项求和 ${fmt(sum)}（${count} 行）`,
              reason: "合计行数值与上方分项之和不一致。",
              suggestion: `核对分项数值或合计公式，使 Σ分项（${fmt(sum)}）= 合计（${fmt(total)}）。`,
            },
            ref,
          ),
        );
      }
    }
  }
  return issues;
}

/* ───────── BUILTIN_CHK_SUM_002 权重/占比列 ───────── */

/** 该行是否为合计行（任一单元格命中合计标签） */
function isTotalRow(row) {
  return (row || []).some((c) => c && TOTAL_LABEL_RE.test(String(c)));
}

/**
 * 找分组锚点列（合并单元格展开特征：文本稀疏、非空行充当组首行）。
 * 返回列号；找不到返回 -1。锚点列须为文本列（非纯数字为主）且非空行存在间隔（不连续）。
 */
function findGroupAnchorCol(rows, skipCol) {
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (let c = 0; c < width; c++) {
    if (c === skipCol) continue;
    if (!String((rows[0] || [])[c] || "").trim()) continue;
    const texts = [];
    for (let r = 1; r < rows.length; r++) {
      const cell = String((rows[r] || [])[c] ?? "").trim();
      if (cell) texts.push({ r, cell });
    }
    if (texts.length < 2) continue;
    const dataRows = rows.length - 1;
    // 无空隙的连续填充列（如序号 1..n）不是分组锚点
    if (texts.length >= dataRows) continue;
    if (!texts.some((t, i) => i > 0 && t.r > texts[i - 1].r + 1)) continue;
    if (texts.every((t) => TOTAL_LABEL_RE.test(t.cell))) continue;
    if (texts.filter((t) => parseNum(t.cell) == null).length < texts.length * 0.6) {
      continue;
    }
    return c;
  }
  return -1;
}

/** 按锚点列切组：组 i = [锚点行 i, 下一锚点行)；行号均为 1-based（与 vals.r 一致） */
function buildGroups(rows, anchorCol) {
  const anchors = [];
  for (let r = 1; r < rows.length; r++) {
    const cell = String((rows[r] || [])[anchorCol] ?? "").trim();
    if (cell) {
      anchors.push({ r: r + 1, label: cell, isTotal: TOTAL_LABEL_RE.test(cell) });
    }
  }
  const groups = [];
  for (let i = 0; i < anchors.length; i++) {
    const end = i + 1 < anchors.length ? anchors[i + 1].r : rows.length;
    groups.push({ label: anchors[i].label, isTotal: anchors[i].isTotal, start: anchors[i].r, end });
  }
  return groups;
}

function weightIssueFlat(att, sheet, ref, col, headerText, vals, scopeLabel) {
  const issues = [];
  if (vals.length < 2) return issues;
  const scale = vals.some((x) => x.v > 1.5) ? 100 : 1;
  const sum = vals.reduce((a, b) => a + b.v, 0);
  const target = scale === 100 ? 100 : 1;
  const sumPct = scale === 100 ? sum : sum * 100;
  if (Math.abs(sum - target) > SUM100_TOL / (scale === 100 ? 1 : 100)) {
    issues.push(
      makeIssue(
        {
          rule_id: "BUILTIN_CHK_SUM_002",
          rule_title: "权重/占比列合计应为 100%（内置）",
          location: `${ref} · 列 ${col + 1}（表头「${headerText}」）R${vals[vals.length - 1].r}`,
          sentence_id: `A${att.index}_${sheet.name}_R${vals[vals.length - 1].r}`,
          original: `${scopeLabel}列「${headerText}」共 ${vals.length} 项，合计 ${fmt(sumPct)}% ≠ 100%`,
          reason: scopeLabel
            ? "权重/占比列合计偏离 100%，评分基数不闭合（合计行已排除参与求和）。"
            : "权重/占比列合计偏离 100%，评分基数不闭合。",
          suggestion: `调整各项权重使合计为 100%（当前差 ${fmt(Math.abs(sumPct - 100))} 个百分点）。`,
        },
        ref,
      ),
    );
  }
  return issues;
}

function checkWeightColumns(att, sheet, ref) {
  const issues = [];
  const rows = sheet.rows;
  if (!rows.length) return issues;
  const header = rows[0] || [];
  for (let c = 0; c < header.length; c++) {
    if (!WEIGHT_HEADER_RE.test(header[c] || "")) continue;
    const vals = [];
    for (let r = 1; r < rows.length; r++) {
      if (isTotalRow(rows[r])) continue;
      const v = parseNum((rows[r] || [])[c]);
      if (v != null) vals.push({ v, r: r + 1 });
    }
    if (vals.length < 2) continue;
    const anchorCol = findGroupAnchorCol(rows, c);
    if (anchorCol >= 0) {
      // 分组权重表：按锚点列切组；组级（值全在组首行）→ 全体求和；组内 → 每组各自 ≈100%
      const anchorLabel = String((rows[0] || [])[anchorCol] || "").trim() || `列 ${anchorCol + 1}`;
      const groups = buildGroups(rows, anchorCol).filter((g) => !g.isTotal);
      const valsByGroup = groups.map((g) => ({
        g,
        gv: vals.filter((x) => x.r >= g.start && x.r < g.end),
      }));
      const withVals = valsByGroup.filter((x) => x.gv.length);
      const isGroupLevel =
        withVals.length >= 2 &&
        withVals.every((x) => x.gv.length === 1 && x.gv[0].r === x.g.start);
      if (isGroupLevel) {
        issues.push(
          ...weightIssueFlat(att, sheet, ref, c, header[c], vals, ""),
        );
      } else {
        const scale = vals.some((x) => x.v > 1.5) ? 100 : 1;
        for (const { g, gv } of valsByGroup) {
          if (gv.length < 2) continue;
          const sum = gv.reduce((a, b) => a + b.v, 0);
          const target = scale === 100 ? 100 : 1;
          const sumPct = scale === 100 ? sum : sum * 100;
          if (Math.abs(sum - target) > SUM100_TOL / (scale === 100 ? 1 : 100)) {
            issues.push(
              makeIssue(
                {
                  rule_id: "BUILTIN_CHK_SUM_002",
                  rule_title: "权重/占比列分组合计应为 100%（内置）",
                  location: `${ref} · 列 ${c + 1}（表头「${header[c]}」）${anchorLabel}「${g.label}」`,
                  sentence_id: `A${att.index}_${sheet.name}_R${gv[gv.length - 1].r}`,
                  original: `${anchorLabel}「${g.label}」内列「${header[c]}」共 ${gv.length} 项，合计 ${fmt(sumPct)}% ≠ 100%`,
                  reason: "权重/占比列分组内合计偏离 100%，该类别评分基数不闭合。",
                  suggestion: `调整「${g.label}」各项权重使组内合计为 100%（当前差 ${fmt(Math.abs(sumPct - 100))} 个百分点）。`,
                },
                ref,
              ),
            );
          }
        }
      }
    } else {
      issues.push(...weightIssueFlat(att, sheet, ref, c, header[c], vals, ""));
    }
  }
  return issues;
}

/* ───────── BUILTIN_CHK_SEQ_001 编号连续 ───────── */

function checkIdSequence(att, sheet, ref) {
  const issues = [];
  const rows = sheet.rows;
  if (rows.length < 5) return issues;
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (let c = 0; c < width; c++) {
    const headerText = String((rows[0] || [])[c] || "");
    // 金额/预算类列数值巨大且唯一率高，绝不可当编号列
    if (MONEY_HEADER_RE.test(headerText)) continue;
    // 第一遍：收集该列（跳过表头）的编号样式值
    const hits = [];
    let bigNums = 0;
    for (let r = 1; r < rows.length; r++) {
      const cell = String((rows[r] || [])[c] || "").trim();
      const m = cell.match(ID_CELL_RE);
      if (m) {
        if (Number(m[2]) > ID_VALUE_MAX) bigNums++;
        hits.push({ r: r + 1, num: Number(m[2]), text: cell });
      }
    }
    if (hits.length < 4) continue;
    // ID 列判定：表头含「序号/编号」或值基本唯一（≥80%）。
    // 常量数据列（如每行分值都是 10）唯一率极低 → 不是编号列，避免误报重复。
    const headerHint = ID_HEADER_RE.test(headerText);
    const uniqRatio = new Set(hits.map((h) => h.text)).size / hits.length;
    if (!headerHint && uniqRatio < 0.8) continue;
    // 数值特征兜底：多数匹配值达金额量级 → 度量列（金额/工时等），非编号列
    if (bigNums / hits.length > 0.5) continue;
    // 第二遍：连续块切分（遇空/非编号即断，块内 ≥4 行才校验）
    let run = [];
    const flush = () => {
      if (run.length >= 4) issues.push(...seqIssuesForRun(att, sheet, ref, c, run, rows));
      run = [];
    };
    const hitByRow = new Map(hits.map((h) => [h.r, h]));
    for (let r = 2; r <= rows.length; r++) {
      const h = hitByRow.get(r);
      if (h) run.push(h);
      else flush();
    }
    flush();
  }
  return issues;
}

/**
 * 分组序号豁免：重复编号的两行在其他列存在「罕见相同文本」（全列出现 ≤2 次），
 * 说明是同一实体的多条记录（如一人多证共用序号），合法分组，不算编号错误。
 * P8：列值频次按 rows 引用缓存（WeakMap），重复编号成对检查时不再每对全表扫描。
 */
const colFreqCache = new WeakMap();

function colFrequency(rows, col) {
  let byRows = colFreqCache.get(rows);
  if (!byRows) {
    byRows = new Map();
    colFreqCache.set(rows, byRows);
  }
  let freq = byRows.get(col);
  if (!freq) {
    freq = new Map();
    for (const row of rows) {
      const v = String(row?.[col] ?? "").trim();
      if (!v) continue;
      freq.set(v, (freq.get(v) || 0) + 1);
    }
    if (byRows.size > 64) byRows.clear();
    byRows.set(col, freq);
  }
  return freq;
}

function isGroupedIdRows(rows, r1, r2, idCol) {
  const a = rows[r1 - 1] || [];
  const b = rows[r2 - 1] || [];
  for (let c = 0; c < Math.max(a.length, b.length); c++) {
    if (c === idCol) continue;
    const ta = String(a[c] ?? "").trim();
    const tb = String(b[c] ?? "").trim();
    if (!ta || ta !== tb) continue;
    const occ = colFrequency(rows, c).get(ta) || 0;
    if (occ <= 2) return true;
  }
  return false;
}

function seqIssuesForRun(att, sheet, ref, col, run, rows) {
  const issues = [];
  const nums = run.map((x) => x.num);
  // 重复
  const seen = new Map();
  for (const item of run) {
    const prevRow = seen.get(item.num);
    if (prevRow != null) {
      if (isGroupedIdRows(rows, prevRow, item.r, col)) continue;
      issues.push(
        makeIssue(
          {
            rule_id: "BUILTIN_CHK_SEQ_001",
            rule_title: "编号重复（内置）",
            location: `${ref} · 列 ${col + 1} · R${item.r}`,
            sentence_id: `A${att.index}_${sheet.name}_R${item.r}`,
            original: `编号「${item.text}」与 R${prevRow} 重复`,
            reason: "编号列出现重复，可能指向不同指标却共用同一编号。",
            suggestion: "重排该列编号，保证唯一且连续。",
          },
          ref,
        ),
      );
    } else {
      seen.set(item.num, item.r);
    }
  }
  // 跳号（仅校验等差为 1 的序列）
  const numSet = new Set(nums);
  const uniq = [...numSet].sort((a, b) => a - b);
  const diffs = uniq.slice(1).map((n, i) => n - uniq[i]);
  const isUnitStep = diffs.length > 0 && diffs.every((d) => d === 1);
  if (!isUnitStep && uniq[uniq.length - 1] - uniq[0] < uniq.length * 1.5) {
    const missing = [];
    for (let n = uniq[0]; n <= uniq[uniq.length - 1]; n++) {
      if (!numSet.has(n)) missing.push(n);
    }
    if (missing.length) {
      issues.push(
        makeIssue(
          {
            rule_id: "BUILTIN_CHK_SEQ_001",
            rule_title: "编号跳号（内置）",
            location: `${ref} · 列 ${col + 1}`,
            sentence_id: `A${att.index}_${sheet.name}_R${run[0].r}`,
            original: `编号缺项：${missing.join("、")}`,
            reason: "编号列存在跳号，指标清单可能被删改或编号错误。",
            suggestion: `补齐缺失编号 ${missing.join("、")} 对应条目，或重排编号使其连续。`,
          },
          ref,
        ),
      );
    }
  }
  return issues;
}

/* ───────── 附件切块（供语义审） ───────── */

function tableMarkdown(rows) {
  if (!rows.length) return "（空表）";
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const norm = rows.map((r) => {
    const cells = [...(r || [])];
    while (cells.length < width) cells.push("");
    return cells.map((c) =>
      String(c ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " "),
    );
  });
  const lines = [`| ${norm[0].join(" | ")} |`, `| ${norm[0].map(() => "---").join(" | ")} |`];
  for (const r of norm.slice(1)) lines.push(`| ${r.join(" | ")} |`);
  return lines.join("\n");
}

/**
 * 附件内容转为语义审切块：按 Sheet 切分——不论 Sheet 大小一律整 Sheet 一块（v4 定稿）。
 * Sheet 是附件的天然语义单元：整表同一种数据，合计/权重/编号连续等表内勾稽关系不跨块；
 * 按字数硬切会切断表内联系，故不做行组分段。大 Sheet 整块投喂的取舍：
 * 数字类勾稽由引擎 BUILTIN_CHK_* 兜底（不依赖大模型读表），语义勾稽轮配合「宁缺毋滥」纪律。
 * 行数上限：每 Sheet 最多 400 行转 Markdown（超限截断并注明）。
 * 行 id（A{附件号}_{Sheet}_R{行}）供 report 校验与标注回链，切分不影响。
 */
export function buildAttachmentChunks(attachments) {
  const chunks = [];
  for (const att of attachments || []) {
    if (att.error) continue;
    let sheetSeq = 0;
    for (const sheet of att.sheets) {
      sheetSeq += 1;
      const ref = sheetRefOf(att, sheet);
      const limited = sheet.rows.slice(0, 400);
      const truncated = sheet.rows.length > 400;
      const sentences = [];
      limited.forEach((row, i) => {
        const id = `A${att.index}_${sheet.name}_R${i + 1}`;
        const text = row.filter(Boolean).join(" | ");
        if (text) sentences.push({ id, text });
      });
      const parts = [
        `# 附件${att.index}〈${att.file}〉（程序解析，供语义审）`,
        "",
        `## ${ref}`,
        "",
        ...(truncated
          ? [`> 仅展示前 400 行（实际 ${sheet.rows.length} 行）。`, ""]
          : []),
        tableMarkdown(limited),
        "",
      ];
      chunks.push({
        index: 0, // 由调用方统一重排
        chunk_id: `att_${att.index}_${sheetSeq}`,
        unit_mode: "attachment",
        unit_hash: "",
        // ref 已含「附件N〈file〉 · Sheet「name」」全前缀，作为单元素路径避免重复
        section_path: [ref],
        section_boundaries: [],
        auditable_sentence_ids: sentences.map((s) => s.id),
        char_count: sentences.reduce((a, b) => a + (b.text || "").length, 0),
        context_chars: 0,
        context_truncated: false,
        prompt_truncated: false,
        parallel_safe: true,
        prompt_text: parts.join("\n"),
      });
    }
  }
  return chunks;
}

/** 附件清单 Markdown（写缓存，供审查人员核对覆盖范围） */
export function renderAttachmentInventoryMd(inventory, attachments) {
  // 文件名/Sheet 名来自外部 Excel，含 | 或换行会破坏 Markdown 表格（S10）
  const escCell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const lines = [
    "# 附件清单（程序解析）",
    "",
    "> 勾稽算法（BUILTIN_CHK_*）与语义审均以下列文件为范围。",
    "",
    "| # | 文件 | Sheet | 数据行数 |",
    "|---|------|-------|----------|",
  ];
  for (const item of inventory || []) {
    lines.push(
      `| ${item.attachment} | ${escCell(item.file)} | ${escCell(item.sheet)} | ${item.rows} |`,
    );
  }
  for (const att of attachments || []) {
    if (att.error) {
      lines.push(`| ${att.index} | ${escCell(att.file)} | （解析失败：${escCell(att.error)}） | 0 |`);
    }
  }
  if (!(inventory || []).length && !(attachments || []).length) {
    lines.push("| — | （未发现附件） | — | — |");
  }
  lines.push("");
  return lines.join("\n");
}
