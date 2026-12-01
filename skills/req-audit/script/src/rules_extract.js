/**
 * 规则原料抽取（多格式 · 多文件 · 分批防上下文溢出）：
 * - 类型分发：@文件 → 按扩展名/魔数分发解析；@文件夹 → 递归收集全部规则文件
 * - 支持：.docx / .xlsx / .xlsm / .et / .xls（WPS 表格，尽力解析）/ .md
 * - 分批：每个来源切成 ≤N 条 / ≤4000 字的「批次」片段，Agent 逐批提炼，禁止整读原文
 * - 台账：提取台账.json 记录 sha1，未变更文件自动跳过（--force 重提）
 * 产出（每来源）：原文.md / 现有规则索引.md / 行条目.json / 拆条提示.md / 批次/B0x.md / 批次清单.md
 * 产出（根）：批次总清单.md（Agent 唯一入口）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import ExcelJS from "exceljs";
import { parseDocx } from "./parse/docx.js";
import {
  analyzeSplitHint,
  renderSplitHintsMarkdown,
} from "./rules_split_hint.js";
import { RULESETS } from "./rules/dimensions.js";
import { getFileBuffer } from "./parse/safe_zip.js";

const RULE_HEADING_RE = /^###\s+([A-Za-z]+_\d+)\s+(.+)$/;

/** 每批上限 */
const BATCH_MAX_ITEMS = 12;
const BATCH_MAX_CHARS = 4000;

/** 表头别名 → 标准字段 */
const HEADER_ALIASES = {
  序号: ["序号", "编号", "no", "id"],
  栏目: ["栏目", "栏目名称", "刊物", "频道"],
  来源: ["来源", "意见来源"],
  审批意见: ["审批意见", "审核意见", "打回原因", "意见", "原文意见"],
  归纳提炼规则: [
    "归纳提炼规则",
    "提炼规则",
    "归纳规则",
    "规则要点",
  ],
  严重度: ["严重度", "等级", "问题等级", "severity"],
};

const SUPPORTED_EXT = [".docx", ".xlsx", ".xlsm", ".et", ".xls", ".doc", ".wps", ".md"];
const SKIP_DIRS = new Set(["批次", "node_modules", ".git"]);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeText(filePath, text) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, text, "utf-8");
}

function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function stemFromPath(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

function sha1Of(absPath) {
  // S2：统一走 getFileBuffer（64MB 上限 + 缓存），不再裸 readFileSync
  return crypto
    .createHash("sha1")
    .update(getFileBuffer(absPath))
    .digest("hex");
}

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
  return String(v).trim();
}

function normalizeHeader(h) {
  return cellText(h).replace(/\s+/g, "").toLowerCase();
}

function mapHeaders(headerRow) {
  const fieldToCol = {};
  for (let i = 0; i < headerRow.length; i++) {
    const raw = normalizeHeader(headerRow[i]);
    if (!raw) continue;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.some((a) => normalizeHeader(a) === raw || raw.includes(normalizeHeader(a)))) {
        if (fieldToCol[field] == null) fieldToCol[field] = i;
      }
    }
  }
  return fieldToCol;
}

function isRuleCollectionSheet(fieldToCol) {
  return fieldToCol.归纳提炼规则 != null || fieldToCol.审批意见 != null;
}

export function collectExistingRules(rulesDir) {
  const entries = [];
  if (!fs.existsSync(rulesDir)) return entries;
  const files = fs
    .readdirSync(rulesDir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  for (const file of files) {
    const text = fs.readFileSync(path.join(rulesDir, file), "utf-8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(RULE_HEADING_RE);
      if (m) entries.push({ id: m[1], title: m[2].trim(), file });
    }
  }
  return entries;
}

export function nextIdHints(entries, range = null) {
  const maxByPrefix = {};
  for (const { id } of entries) {
    const m = id.match(/^([A-Za-z]+)_(\d+)$/);
    if (!m) continue;
    const n = Number(m[2]);
    if (range && (n < range.min || n > range.max)) continue;
    const p = m[1];
    if (!maxByPrefix[p] || n > maxByPrefix[p]) maxByPrefix[p] = n;
  }
  return [
    "SKEL",
    "STD",
    "IND",
    "EXEC",
    "CHK",
    "LANG",
    "GOAL",
    "FUNC",
    "EDGE",
    "DATA",
  ].map((p) => {
    const next = maxByPrefix[p] ? maxByPrefix[p] + 1 : (range?.min ?? 1);
    return `${p}_${String(next).padStart(3, "0")}`;
  });
}

/** 由目录名推断规则归属号段（req/req-agent） */
function rangeForDir(rulesDir) {
  const base = path.basename(path.resolve(rulesDir));
  return Object.values(RULESETS).find((r) => r.dirName === base) || null;
}

export function renderIndexMd(entries, rulesDir) {
  const range = rangeForDir(rulesDir);
  const rangeText = range
    ? `（${range.label} · 号段 ${String(range.min).padStart(3, "0")}-${String(range.max).padStart(3, "0")}）`
    : "";
  const lines = [
    "# 现有规则索引",
    "",
    `来源目录：\`${rulesDir}\`${rangeText}`,
    "",
    `共 **${entries.length}** 条。新 ID 请避开下表；建议自下列序号起编：`,
    "",
    ...nextIdHints(entries, range).map((h) => `- 下一可用：\`${h}\``),
    "",
    "| ID | 标题 | 文件 |",
    "|----|------|------|",
  ];
  for (const e of entries) {
    lines.push(`| ${e.id} | ${e.title.replace(/\|/g, "\\|")} | ${e.file} |`);
  }
  if (!entries.length) lines.push("| （无） | | |");
  lines.push("");
  return lines.join("\n");
}

function renderCollectionMarkdown(stem, sourceName, rows) {
  const lines = [
    `# ${stem}`,
    "",
    `来源：\`${sourceName}\``,
    "",
    "> 表型：**规则收集表**（以「归纳提炼规则」为主提炼对象；「审批意见」作案例背景；「栏目」仅作来源追溯，**不**限制规则适用栏目——入库条文默认全栏目通用）。",
    "",
  ];
  for (const row of rows) {
    lines.push(...entryBlock(row).lines, "");
    lines.push("---", "");
  }
  return lines.join("\n");
}

/** 收集表单行 → 条目块 */
function entryBlock(row) {
  const title = row.序号 ? `条目 ${row.序号}` : "条目";
  const lines = [`## ${title}${row.栏目 ? ` · ${row.栏目}` : ""}`, ""];
  if (row.栏目) lines.push(`- **栏目**：${row.栏目}`);
  if (row.来源) lines.push(`- **来源**：${row.来源}`);
  if (row.附加列) lines.push(`- **附加列**：${row.附加列}`);
  if (row.严重度) lines.push(`- **严重度**：${row.严重度}（入库条文须写 \`严重度：${row.严重度}\`；无则勿自拟）`);
  lines.push("", "### 归纳提炼规则", "", row.归纳提炼规则 || "（空）", "");
  const hint = analyzeSplitHint(row.归纳提炼规则 || "");
  if (hint.needsSplit) {
    lines.push(
      "### 拆条提示（程序）",
      "",
      `本条检测到 **${hint.pointCount}** 个要点 → **必须拆成至少 ${hint.suggestMinRules} 条** \`### ID\`；建议前缀：${hint.suggestPrefixes.map((p) => `\`${p}_*\``).join("、") || "按语义判断"}。`,
      "",
    );
  }
  lines.push("### 审批意见（案例）", "", row.审批意见 || "（空）");
  return { title, hint, lines };
}

function renderGenericSheetMarkdown(stem, sourceName, sheets) {
  const parts = [`# ${stem}`, "", `来源：\`${sourceName}\``, ""];
  for (const { name, rows } of sheets) {
    parts.push(`## 工作表：${name}`, "");
    if (!rows.length) {
      parts.push("（空表）", "");
      continue;
    }
    const width = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => {
      const cells = [...r];
      while (cells.length < width) cells.push("");
      return cells.map((c) => c.replace(/\|/g, "\\|").replace(/\n/g, " "));
    });
    const header = norm[0];
    parts.push(`| ${header.join(" | ")} |`);
    parts.push(`| ${header.map(() => "---").join(" | ")} |`);
    for (const r of norm.slice(1)) parts.push(`| ${r.join(" | ")} |`);
    parts.push("");
  }
  return parts.join("\n");
}

/** 表格行（数组数组）→ 收集表条目或 generic */
function processSheets(stem, sourceName, sheets) {
  const collectionRows = [];
  const genericSheets = [];
  for (const { name, rows } of sheets) {
    if (!rows.length) continue;
    const fieldToCol = mapHeaders(rows[0]);
    if (isRuleCollectionSheet(fieldToCol)) {
      const mapped = new Set(Object.values(fieldToCol));
      for (const cells of rows.slice(1)) {
        const get = (f) => {
          const i = fieldToCol[f];
          return i == null ? "" : cells[i] || "";
        };
        const rule = get("归纳提炼规则");
        const opinion = get("审批意见");
        if (!rule && !opinion) continue;
        const sevRaw = get("严重度").trim();
        const sev =
          sevRaw === "严重" || sevRaw === "一般"
            ? sevRaw
            : /严重/.test(sevRaw)
              ? "严重"
              : /一般/.test(sevRaw)
                ? "一般"
                : "";
        // 未被映射的列（项目名称、日期、定级等）作为附加信息保留，避免片段丢失上下文
        const extras = [];
        cells.forEach((c, i) => {
          if (mapped.has(i)) return;
          const v = String(c || "").trim();
          if (!v) return;
          const k = String(rows[0][i] || "").trim();
          extras.push(k ? `${k}=${v}` : v);
        });
        collectionRows.push({
          序号: get("序号"),
          栏目: get("栏目"),
          来源: get("来源"),
          审批意见: opinion,
          归纳提炼规则: rule,
          严重度: sev,
          附加列: extras.join("；"),
        });
      }
    } else {
      genericSheets.push({ name, rows });
    }
  }
  if (collectionRows.length) {
    return {
      kind: "rule_collection",
      markdown: renderCollectionMarkdown(stem, sourceName, collectionRows),
      rows: collectionRows,
    };
  }
  return {
    kind: "generic",
    markdown: renderGenericSheetMarkdown(stem, sourceName, genericSheets),
    rows: [],
  };
}

/** S2：加载后行数硬上限（防超长表拖垮处理；输入体积上限已由 getFileBuffer 把守） */
const MAX_SHEET_ROWS = 50000;
const MAX_SHEETS = 64;
function assertWorksheetLimits(wb, label) {
  if (wb.worksheets.length > MAX_SHEETS) {
    throw new Error(`工作表数量超上限（${wb.worksheets.length} > ${MAX_SHEETS}），拒绝解析：${label}`);
  }
  for (const ws of wb.worksheets) {
    if (ws.rowCount > MAX_SHEET_ROWS) {
      throw new Error(`工作表「${ws.name}」行数超上限（${ws.rowCount} > ${MAX_SHEET_ROWS}），拒绝解析：${label}`);
    }
  }
}

async function extractXlsx(absPath) {
  const wb = new ExcelJS.Workbook();
  // S2：统一入口收口（64MB 上限）；加载后行数硬上限
  await wb.xlsx.load(getFileBuffer(absPath));
  assertWorksheetLimits(wb, absPath);
  const sheets = [];
  for (const sheet of wb.worksheets) {
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rows.push(row.values.slice(1).map(cellText));
    });
    sheets.push({ name: sheet.name, rows });
  }
  return processSheets(stemFromPath(absPath), path.basename(absPath), sheets);
}



/**
 * Markdown 条目切分：按标题（#/##）切块；无标题时按「第 N 条」切；再退化为整文一块。
 */
export function segmentMarkdown(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const entries = [];
  let cur = null;
  let inCode = false;
  const flush = () => {
    if (cur) {
      const body = cur.lines.join("\n").trim();
      if (body) entries.push({ title: cur.title, body });
    }
  };
  for (const line of lines) {
    if (/^```/.test(line.trim())) inCode = !inCode;
    const isHead = !inCode && /^#{1,2}\s+/.test(line);
    if (isHead) {
      flush();
      cur = { title: line.replace(/^#+\s*/, "").trim(), lines: [] };
      continue;
    }
    if (!cur) cur = { title: "", lines: [line] };
    else cur.lines.push(line);
  }
  flush();
  if (entries.length <= 1) {
    const text = String(markdown || "");
    const parts = text.split(/(?=第[一二三四五六七八九十百\d]+条)/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return parts.map((p) => {
        const m = p.match(/^(第[一二三四五六七八九十百\d]+条)/);
        return { title: m ? m[1] : "", body: p };
      });
    }
  }
  if (!entries.length && String(markdown || "").trim()) {
    return [{ title: "", body: String(markdown).trim() }];
  }
  return entries;
}

/** 条目列表 → 批次（≤12 条且 ≤4000 字；单条超长独立成批） */
export function buildBatches(entries) {
  const batches = [];
  let cur = { items: [], chars: 0 };
  const push = () => {
    if (cur.items.length) {
      batches.push({ id: `B${String(batches.length + 1).padStart(2, "0")}`, items: cur.items, chars: cur.chars });
      cur = { items: [], chars: 0 };
    }
  };
  for (const e of entries) {
    const chars = e.title.length + e.body.length + (e.hintNote ? e.hintNote.length : 0);
    if (cur.items.length && (cur.items.length >= BATCH_MAX_ITEMS || cur.chars + chars > BATCH_MAX_CHARS)) push();
    cur.items.push(e);
    cur.chars += chars;
  }
  push();
  return batches;
}

function hintNoteOf(body) {
  const h = analyzeSplitHint(body);
  if (!h.needsSplit) return "";
  return `**拆条提示（程序）**：本条 ${h.pointCount} 个要点 → 至少拆 ${h.suggestMinRules} 条；建议前缀：${h.suggestPrefixes.map((p) => `\`${p}_*\``).join("、") || "按语义判断"}。`;
}

function renderBatchFragment(sourceRel, batch, total, kind) {
  const first = batch.items[0];
  const last = batch.items[batch.items.length - 1];
  const lines = [
    `# 待提炼批次 ${batch.id}（第 ${Number(batch.id.slice(1))}/${total} 批）`,
    "",
    `> 来源：\`${sourceRel}\` · 类型：${kind} · 本批 ${batch.items.length} 条（${first.idx}-${last.idx} 号）`,
    `> **只处理本批**：提炼为 \`### ID\` 条目写入同目录 \`待审_${batch.id}.md\`，完成后继续下一批。`,
    "> 硬约束：多要点必须拆条；不同维度换前缀（SKEL/STD/IND/EXEC/CHK/LANG/GOAL/FUNC/EDGE/DATA）；严重度按原料标注勿自拟；ID 避开 `现有规则索引.md`。",
    "",
    "---",
    "",
  ];
  for (const e of batch.items) {
    lines.push(`## ${e.idx}. ${e.title || "（无标题）"}`, "");
    lines.push(e.body, "");
    if (e.hintNote) lines.push(e.hintNote, "");
    lines.push("---", "");
  }
  return lines.join("\n");
}

function renderBatchListMd(stem, sourceRel, batches, outDir) {
  const lines = [
    `# 批次清单 · ${stem}`,
    "",
    `来源：\`${sourceRel}\` · 共 ${batches.length} 批`,
    "",
    "> 逐批提炼：只读对应 \`批次/B0x.md\`，结果写 \`待审_B0x.md\`；全部完成后 \`rules-check -p <本目录>\`。",
    "",
    "| 批次 | 条目 | 约字数 | 待审文件 | 状态 |",
    "|------|------|--------|----------|------|",
  ];
  for (const b of batches) {
    const first = b.items[0].idx;
    const last = b.items[b.items.length - 1].idx;
    const pending = path.join(outDir, `待审_${b.id}.md`);
    const done = fs.existsSync(pending);
    lines.push(
      `| ${b.id} | ${first}-${last}（${b.items.length} 条） | ${Math.round(b.chars / 100) / 10}k | 待审_${b.id}.md | ${done ? "✅ 已提炼" : "未提炼"} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

/** 解析 Markdown 表格块 → 二维数组（兼容 docx 转换出的【表N】前缀与转义竖线） */
export function markdownTables(markdown) {
  const tables = [];
  let cur = null;
  for (const raw of String(markdown || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      if (cur && cur.length) tables.push(cur);
      cur = null;
      continue;
    }
    const cells = line
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, "|").trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue; // 分隔行
    if (!cur) cur = [];
    cur.push(cells);
  }
  if (cur && cur.length) tables.push(cur);
  return tables;
}

/** 从任意文本的表格中识别规则收集表；命中返回行条目，否则空数组 */
export function collectionRowsFromMarkdown(markdown) {
  const sheets = markdownTables(markdown).map((rows, i) => ({ name: `表${i + 1}`, rows }));
  if (!sheets.length) return [];
  const res = processSheets("tmp", "tmp", sheets);
  return res.kind === "rule_collection" ? res.rows : [];
}

/** @文件：扩展名 + 内容形态 + 魔数兜底分发 */
export async function parseRuleSource(absPath) {
  const abs = path.resolve(absPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`找不到文件: ${abs}`);
  }
  const ext = path.extname(abs).toLowerCase();
  const stem = stemFromPath(abs);
  const sourceName = path.basename(abs);

  if (ext === ".docx") {
    const parsed = await parseDocx(abs);
    const md = parsed.markdown || "";
    // 内容形态判定：Word 内的规则收集表按行条目提取，而不是整篇当段落
    const rows = collectionRowsFromMarkdown(md);
    return {
      kind: rows.length ? "docx_rule_collection" : "docx",
      markdown: `# ${parsed.title || stem}\n\n来源：\`${sourceName}\`\n\n${md}\n`,
      rows,
    };
  }
  if (ext === ".xlsx" || ext === ".xlsm") {
    return extractXlsx(abs);
  }
  if (ext === ".et" || ext === ".xls") {
    // S3：不再用 xlsx(SheetJS) 直读二进制格式（CVE-2023-30533 / CVE-2024-22363 调用链不可达化）
    throw new Error(
      `${sourceName} 为 .et/.xls（WPS/Excel 97-2003 二进制格式），本工具已不再直接解析此类文件。请用 WPS 或 Excel 另存为 .xlsx 后重试。`,
    );
  }
  if (ext === ".doc" || ext === ".wps") {
    throw new Error(
      `无法直接解析 ${sourceName}（Word 97-2003 / WPS 文字格式），请用 Word 或 WPS 另存为 .docx 后重试。`,
    );
  }
  if (ext === ".md") {
    const md = fs.readFileSync(abs, "utf-8");
    const rows = collectionRowsFromMarkdown(md);
    return {
      kind: rows.length ? "md_rule_collection" : "md",
      markdown: md.trim() + "\n",
      rows,
    };
  }

  // 未知扩展名：魔数嗅探兜底
  const buf = fs.readFileSync(abs);
  const head = buf.subarray(0, 8);
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isOle = head.subarray(0, 4).toString("hex") === "d0cf11e0";
  const isText = !buf.subarray(0, 4096).includes(0x00);
  if (isZip) {
    try {
      return await extractXlsx(abs);
    } catch {
      const parsed = await parseDocx(abs);
      const md = parsed.markdown || "";
      const rows = collectionRowsFromMarkdown(md);
      return {
        kind: rows.length ? "docx_rule_collection" : "docx",
        markdown: `# ${parsed.title || stem}\n\n来源：\`${sourceName}\`\n\n${md}\n`,
        rows,
      };
    }
  }
  if (isOle) {
    throw new Error(
      `${sourceName} 为 OLE 二进制格式（.et/.xls/.doc/.wps），请用 WPS 或 Excel 另存为 .xlsx / .docx 后重试。`,
    );
  }
  if (isText) {
    const md = buf.toString("utf-8");
    const rows = collectionRowsFromMarkdown(md);
    return { kind: rows.length ? "md_rule_collection" : "md", markdown: md.trim() + "\n", rows };
  }
  throw new Error(
    `暂不支持格式: ${ext || "（无扩展名）"}（支持 ${SUPPORTED_EXT.join(" / ")}；扩展名异常时程序已尝试内容识别仍失败）`,
  );
}

/** 递归收集目录下的规则文件（跳过临时/隐藏） */
export function collectSourceFiles(dir) {
  const out = [];
  const visited = new Set();
  const walk = (d) => {
    let real;
    try {
      real = fs.realpathSync(d);
    } catch {
      return;
    }
    if (visited.has(real)) return; // 环路 / junction 去重
    visited.add(real);
    for (const name of fs.readdirSync(d)) {
      if (name.startsWith("~$") || name.startsWith(".")) continue;
      const abs = path.join(d, name);
      const st = fs.lstatSync(abs);
      // 符号链接一律跳过：防无限递归，也防把仓库外文件读进结果
      if (st.isSymbolicLink() || !st.isDirectory()) {
        if (!st.isFile()) continue;
        const ext = path.extname(name).toLowerCase();
        if (SUPPORTED_EXT.includes(ext) || looksLikeRuleSource(abs)) out.push(abs);
        continue;
      }
      if (!SKIP_DIRS.has(name)) walk(abs);
    }
  };
  walk(path.resolve(dir));
  return out.sort();
}

/** 未知扩展名兜底：ZIP / OLE 复合文档 / 纯文本 才视为规则文件 */
export function looksLikeRuleSource(absPath) {
  let fd = null;
  try {
    fd = fs.openSync(absPath, "r");
    const head = Buffer.alloc(8);
    const n = fs.readSync(fd, head, 0, 8, 0);
    if (n < 4) return false;
    if (head[0] === 0x50 && head[1] === 0x4b) return true; // ZIP（docx/xlsx）
    if (head.subarray(0, 4).toString("hex") === "d0cf11e0") return true; // OLE（et/xls）
    const probe = Buffer.alloc(4096);
    const m = fs.readSync(fd, probe, 0, 4096, 0);
    return !probe.subarray(0, m).includes(0x00); // 无 NUL 视为文本
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function manifestPathOf(outRoot) {
  return path.join(path.resolve(outRoot), "提取台账.json");
}

function readManifest(outRoot) {
  const p = manifestPathOf(outRoot);
  if (!fs.existsSync(p)) return { updatedAt: null, files: {} };
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return { updatedAt: null, files: {} };
  }
}

function writeManifest(outRoot, manifest) {
  manifest.updatedAt = new Date().toISOString();
  writeJson(manifestPathOf(outRoot), manifest);
}

/** 展示用路径：优先相对当前工作目录，超出则相对产出根，避免出现大量 ../ */
function displayPath(abs, outRoot) {
  const relCwd = path.relative(process.cwd(), abs);
  if (!relCwd.startsWith("..") && !path.isAbsolute(relCwd)) return relCwd.replace(/\\/g, "/");
  const relParent = path.relative(path.dirname(outRoot), abs);
  if (!relParent.startsWith("..") && !path.isAbsolute(relParent)) return relParent.replace(/\\/g, "/");
  return (path.relative(outRoot, abs) || path.basename(abs)).replace(/\\/g, "/");
}

/** 同名 stem 去重：保留首个，后续追加 _2、_3…（同一来源重复提取除外） */
function uniqueStem(baseStem, relKey, manifest) {
  const used = new Set(
    Object.entries(manifest.files)
      .filter(([k]) => k !== relKey)
      .map(([, v]) => v.stem)
      .filter(Boolean),
  );
  if (!used.has(baseStem)) return baseStem;
  let n = 2;
  while (used.has(`${baseStem}_${n}`)) n += 1;
  return `${baseStem}_${n}`;
}

/**
 * @param {{ input: string, outRoot: string, rulesDir: string, force?: boolean }} opts
 */
export async function extractRulesSource(opts) {
  const abs = path.resolve(opts.input);
  if (!fs.existsSync(abs)) throw new Error(`找不到文件: ${abs}`);
  const outRoot = path.resolve(opts.outRoot);
  const manifest = readManifest(outRoot);
  const relKey = path.relative(outRoot, abs) || path.basename(abs);
  const sha1 = sha1Of(abs);

  const prev = manifest.files[relKey];
  const prevOutDir = prev ? path.join(outRoot, prev.stem || stemFromPath(abs)) : null;
  const prevIntact =
    prev &&
    prevOutDir &&
    fs.existsSync(prevOutDir) &&
    (prev.batches || []).every((b) => fs.existsSync(path.join(outRoot, b.file)));
  if (!opts.force && prev && prev.sha1 === sha1 && prevIntact) {
    return {
      stem: prev.stem || stemFromPath(abs),
      sourceRel: displayPath(abs, outRoot),
      empty: (prev.entries ?? 0) === 0,
      outDir: prevOutDir,
      originalPath: path.join(prevOutDir, "原文.md"),
      indexPath: path.join(prevOutDir, "现有规则索引.md"),
      rowsPath: null,
      splitHintsPath: null,
      batchListPath: path.join(prevOutDir, "批次清单.md"),
      kind: prev.kind,
      rowCount: prev.rows ?? 0,
      entryCount: prev.entries,
      batchCount: (prev.batches || []).length,
      batchMeta: prev.batches || [],
      batchFiles: (prev.batches || []).map((b) => path.join(outRoot, b.file)),
      ruleCount: collectExistingRules(opts.rulesDir).length,
      skipped: true,
    };
  }

  const parsed = await parseRuleSource(abs);
  const baseStem = stemFromPath(abs);
  const sourceName = path.basename(abs);
  // 同名文件（不同子目录）不得互相覆盖：已被其他来源占用的 stem 追加 _2、_3…
  const stem = uniqueStem(baseStem, relKey, manifest);
  const outDir = ensureDir(path.join(outRoot, stem));

  const entries = collectExistingRules(opts.rulesDir);
  const originalPath = path.join(outDir, "原文.md");
  const indexPath = path.join(outDir, "现有规则索引.md");
  writeText(originalPath, parsed.markdown);
  writeText(indexPath, renderIndexMd(entries, opts.rulesDir));

  // 条目化 + 分批
  let items = [];
  let rowsPath = null;
  let splitHintsPath = null;
  if (parsed.rows.length) {
    rowsPath = path.join(outDir, "行条目.json");
    writeJson(rowsPath, { kind: parsed.kind, source: sourceName, rows: parsed.rows });
    splitHintsPath = path.join(outDir, "拆条提示.md");
    writeText(splitHintsPath, renderSplitHintsMarkdown(parsed.rows, sourceName));
    parsed.rows.forEach((row, i) => {
      const blk = entryBlock(row);
      // 去掉首行标题（批次片段外层已有「## 序号. 标题」，避免重复）
      const body = blk.lines.slice(2).join("\n").trim();
      items.push({ idx: i + 1, title: blk.title, body, hintNote: "" });
    });
  } else {
    const segs = segmentMarkdown(parsed.markdown);
    segs.forEach((s, i) => {
      items.push({ idx: i + 1, title: s.title, body: s.body, hintNote: hintNoteOf(s.body) });
    });
  }
  const batches = buildBatches(items);
  const batchDir = ensureDir(path.join(outDir, "批次"));
  const batchMeta = [];
  for (const b of batches) {
    // 相对 outRoot 的路径：供台账跳过校验与总清单直接定位
    const rel = path.relative(outRoot, path.join(outDir, "批次", `${b.id}.md`)).replace(/\\/g, "/");
    writeText(
      path.join(outDir, "批次", `${b.id}.md`),
      renderBatchFragment(sourceName, b, batches.length, parsed.kind),
    );
    batchMeta.push({
      id: b.id,
      range: `${b.items[0].idx}-${b.items[b.items.length - 1].idx}`,
      items: b.items.length,
      chars: b.chars,
      file: rel,
    });
  }
  const batchListPath = path.join(outDir, "批次清单.md");
  writeText(batchListPath, renderBatchListMd(stem, sourceName, batches, outDir));

  manifest.files[relKey] = {
    sha1,
    size: fs.statSync(abs).size,
    stem,
    kind: parsed.kind,
    rows: parsed.rows.length,
    entries: items.length,
    batches: batchMeta,
    extractedAt: new Date().toISOString(),
  };
  writeManifest(outRoot, manifest);

  return {
    stem,
    sourceRel: displayPath(abs, outRoot),
    empty: items.length === 0,
    outDir,
    originalPath,
    indexPath,
    rowsPath,
    splitHintsPath,
    batchListPath,
    kind: parsed.kind,
    rowCount: parsed.rows.length,
    entryCount: items.length,
    batchCount: batches.length,
    batchMeta,
    batchFiles: batches.map((b) => path.join(outDir, "批次", `${b.id}.md`)),
    ruleCount: entries.length,
    skipped: false,
  };
}

function renderMasterList(outRoot, results) {
  const lines = [
    "# 规则提取总清单（自动生成 · Agent 唯一入口）",
    "",
    `> 产出根：\`${outRoot}\` · 生成时间：${new Date().toLocaleString("zh-CN")}`,
    "> **上下文约束**：逐文件逐批处理——只读对应 `批次/B0x.md` 片段与各目录 `现有规则索引.md`，**禁止整读** 原文.md。",
    "> 每批提炼结果写 `待审_B0x.md`；全部批次完成后：`rules-check -p <产出根>` → 用户确认 → `rules-apply`。",
    "",
    "| 文件 | 类型 | 条目 | 批次 | 状态 | 产出目录 |",
    "|------|------|------|------|------|----------|",
  ];
  for (const r of results) {
    const status = r.failed
      ? "❌ 提取失败"
      : r.skipped
        ? "跳过（未变更）"
        : r.empty
          ? "⚠ 无可提炼条目"
          : "✅ 新提取";
    const src = r.sourceRel ? r.sourceRel.replace(/\\/g, "/") : r.stem;
    lines.push(
      `| ${src} | ${r.kind} | ${r.entryCount ?? 0} | ${r.batchCount ?? 0} | ${status} | ${r.outDir ? path.basename(r.outDir) : "—"} |`,
    );
  }
  const failed = results.filter((r) => r.failed);
  if (failed.length) {
    lines.push("", "## 提取失败（需处理）", "");
    for (const f of failed) {
      lines.push(`### ${f.stem}`, "", `- 原因：${f.error}`);
      if (f.convertHint) {
        lines.push("- **需转换格式**：", "");
        f.convertHint.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`));
        lines.push(`- 备注：${f.convertHint.note}`);
      }
      lines.push("");
    }
  }
  lines.push("", "## 各文件批次", "");
  for (const r of results.filter((x) => !x.failed)) {
    lines.push(`### ${r.stem}（${r.batchCount} 批 · ${r.kind}）`, "");
    for (const b of r.batchMeta || []) {
      lines.push(`- ${b.id}：条目 ${b.range}（${b.items} 条，约 ${Math.round(b.chars / 100) / 10}k 字）→ \`${b.file}\``);
    }
    lines.push("");
  }
  lines.push("");
  return lines.join("\n");
}

/** .et/.xls/.doc/.wps 解析失败时的转换提示（另存为 .xlsx / .docx） */
export function convertHintFor(input, err) {
  const ext = path.extname(String(input || "")).toLowerCase();
  const word = ext === ".doc" || ext === ".wps";
  if (!word && ext !== ".et" && ext !== ".xls") return null;
  const target = word ? ".docx" : ".xlsx";
  const app = word ? "Word 或 WPS 文字" : "WPS 表格或 Excel";
  return {
    from: path.basename(input),
    reason: err?.message || String(err),
    steps: [
      `用 ${app} 打开该文件`,
      `「文件 → 另存为」选择 ${word ? "Word 文档（.docx）" : "Excel 工作簿（.xlsx）"}，保存到同一目录`,
      `重新执行：pda.cmd extract -i "<另存后的 ${target} 路径>"（或直接重跑 -d 文件夹，转换后的文件会被自动收集）`,
    ],
    note: `原 ${ext} 文件保留不删；转换后建议在原件旁标注「已转 ${target.slice(1)} 供规则提取」。`,
  };
}

/**
 * @param {{ inputs: string[], outRoot: string, rulesDir: string, force?: boolean }} opts
 */
export async function extractRulesSources(opts) {
  const outRoot = path.resolve(opts.outRoot);
  const results = [];
  for (const input of opts.inputs) {
    try {
      results.push(
        await extractRulesSource({
          input,
          outRoot,
          rulesDir: opts.rulesDir,
          force: opts.force,
        }),
      );
    } catch (err) {
      // 单文件失败不阻断整批：记入结果集，由 CLI/总清单统一提示转换或修复
      const message = err?.message || String(err);
      results.push({
        stem: path.basename(input, path.extname(input)),
        sourceRel: path.basename(input),
        outDir: null,
        kind: "error",
        error: message,
        convertHint: convertHintFor(input, err),
        entryCount: 0,
        batchCount: 0,
        batchMeta: [],
        skipped: false,
        failed: true,
      });
    }
  }
  writeText(path.join(outRoot, "批次总清单.md"), renderMasterList(outRoot, results));
  return results;
}
