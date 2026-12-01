/**
 * 规则原料抽取：docx / 规则收集表 xlsx → 规则待入库/
 * 识别审核人员常用列：序号、栏目、来源、审批意见、归纳提炼规则
 */
import fs from "node:fs";
import path from "node:path";
import { loadExcelJS } from "./_shared/lazy_exceljs.js";
import { parseDocx } from "./parse/docx.js";
import { assertFileSafe, ZIP_LIMITS } from "./_shared/docx_source.js";
import { writeJsonAtomic } from "./_shared/atomic_write.js";
import {
  analyzeSplitHint,
  renderSplitHintsMarkdown,
} from "./rules_split_hint.js";

const RULE_HEADING_RE = /^###\s+([A-Za-z]+_\d+)\s+(.+)$/;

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

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeText(filePath, text) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, text, "utf-8");
}

function writeJson(filePath, data) {
  // 行条目.json 是 rules-check/拆条提示的输入：原子替换，中断不留半份
  writeJsonAtomic(filePath, data);
}

function stemFromPath(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

function cellText(v) {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v.text) return String(v.text).trim();
    if (v.result != null) return String(v.result).trim();
    if (Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text || "").join("").trim();
    }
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

// 多文件抽取时同一 rulesDir 不必反复读遍规则库
const existingRulesCache = new Map();
function cachedExistingRules(rulesDir) {
  const key = path.resolve(rulesDir);
  if (!existingRulesCache.has(key)) {
    existingRulesCache.set(key, collectExistingRules(rulesDir));
  }
  return existingRulesCache.get(key);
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

export function nextIdHints(entries) {
  const maxByPrefix = {};
  for (const { id } of entries) {
    const m = id.match(/^([A-Za-z]+)_(\d+)$/);
    if (!m) continue;
    const n = Number(m[2]);
    const p = m[1];
    if (!maxByPrefix[p] || n > maxByPrefix[p]) maxByPrefix[p] = n;
  }
  return ["STRUCT", "LANG", "STYLE", "RULE"].map((p) => {
    const next = (maxByPrefix[p] || 0) + 1;
    return `${p}_${String(next).padStart(3, "0")}`;
  });
}

export function renderIndexMd(entries, rulesDir) {
  const lines = [
    "# 现有规则索引",
    "",
    `来源目录：\`${path.basename(rulesDir)}\``,
    "",
    `共 **${entries.length}** 条。新 ID 请避开下表；建议自下列序号起编：`,
    "",
    ...nextIdHints(entries).map((h) => `- 下一可用：\`${h}\``),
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
    const title = row.序号 ? `条目 ${row.序号}` : `条目`;
    lines.push(`## ${title}${row.栏目 ? ` · ${row.栏目}` : ""}`, "");
    if (row.栏目) lines.push(`- **栏目**：${row.栏目}`);
    if (row.来源) lines.push(`- **来源**：${row.来源}`);
    if (row.严重度) lines.push(`- **严重度**：${row.严重度}（入库条文须写 \`严重度：${row.严重度}\`；无则勿自拟）`);
    lines.push("");
    lines.push("### 归纳提炼规则", "", row.归纳提炼规则 || "（空）", "");
    const hint = analyzeSplitHint(row.归纳提炼规则 || "");
    if (hint.needsSplit) {
      lines.push(
        "### 拆条提示（程序）",
        "",
        `本条检测到 **${hint.pointCount}** 个要点 → **必须拆成至少 ${hint.suggestMinRules} 条** \`### ID\`；建议前缀：${hint.suggestPrefixes.map((p) => `\`${p}_*\``).join("、") || "按语义判断"}。详见同目录 \`拆条提示.md\`。`,
        "",
      );
    }
    lines.push("### 审批意见（案例）", "", row.审批意见 || "（空）", "");
    lines.push("---", "");
  }
  return lines.join("\n");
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

/** S2：加载后行数硬上限（防超长表拖垮处理；输入体积上限已由 assertFileSafe 把守） */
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
  assertFileSafe(absPath);
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  // S2：统一入口收口——不再走 readFile 内部读盘，用已过 64MB 校验的 buffer 加载 + 行数上限
  await wb.xlsx.load(fs.readFileSync(absPath));
  assertWorksheetLimits(wb, absPath);
  const stem = stemFromPath(absPath);
  const sourceName = path.basename(absPath);

  /** @type {{ 序号: string, 栏目: string, 来源: string, 审批意见: string, 归纳提炼规则: string, 严重度: string }[]} */
  const collectionRows = [];
  const genericSheets = [];

  for (const sheet of wb.worksheets) {
    const rawRows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rawRows.push(row.values.slice(1).map(cellText));
    });
    if (!rawRows.length) continue;

    const fieldToCol = mapHeaders(rawRows[0]);
    if (isRuleCollectionSheet(fieldToCol)) {
      for (const cells of rawRows.slice(1)) {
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
        collectionRows.push({
          序号: get("序号"),
          栏目: get("栏目"),
          来源: get("来源"),
          审批意见: opinion,
          归纳提炼规则: rule,
          严重度: sev,
        });
      }
    } else {
      genericSheets.push({ name: sheet.name, rows: rawRows });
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

/**
 * @param {{ input: string, outRoot: string, rulesDir: string }} opts
 */
export async function extractRulesSource(opts) {
  const abs = path.resolve(opts.input);
  if (!fs.existsSync(abs)) throw new Error(`找不到文件: ${abs}`);

  const ext = path.extname(abs).toLowerCase();
  const stem = stemFromPath(abs);
  const outDir = ensureDir(path.join(opts.outRoot, stem));

  let markdown;
  let kind = "docx";
  let rows = [];

  if (ext === ".docx") {
    const parsed = await parseDocx(abs);
    markdown = [
      `# ${parsed.title || stem}`,
      "",
      `来源：\`${path.basename(abs)}\``,
      "",
      parsed.markdown || "",
      "",
    ].join("\n");
  } else if (ext === ".xlsx" || ext === ".xlsm") {
    const extracted = await extractXlsx(abs);
    markdown = extracted.markdown;
    kind = extracted.kind;
    rows = extracted.rows;
  } else {
    throw new Error(`暂不支持格式: ${ext}（仅 .docx / .xlsx）`);
  }

  const entries = cachedExistingRules(opts.rulesDir);
  const originalPath = path.join(outDir, "原文.md");
  const indexPath = path.join(outDir, "现有规则索引.md");
  writeText(originalPath, markdown);
  writeText(indexPath, renderIndexMd(entries, opts.rulesDir));

  let rowsPath = null;
  let splitHintsPath = null;
  if (rows.length) {
    rowsPath = path.join(outDir, "行条目.json");
    writeJson(rowsPath, { kind, source: path.basename(abs), rows });
    splitHintsPath = path.join(outDir, "拆条提示.md");
    writeText(
      splitHintsPath,
      renderSplitHintsMarkdown(rows, path.basename(abs)),
    );
  }

  return {
    stem,
    outDir,
    originalPath,
    indexPath,
    rowsPath,
    splitHintsPath,
    kind,
    rowCount: rows.length,
    ruleCount: entries.length,
  };
}

/**
 * @param {{ inputs: string[], outRoot: string, rulesDir: string }} opts
 */
export async function extractRulesSources(opts) {
  // 各输入互不依赖；限流并发，避免同时打开过多 ExcelJS 工作簿
  const limit = Math.min(3, opts.inputs.length);
  const results = new Array(opts.inputs.length);
  let cursor = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (cursor < opts.inputs.length) {
      const idx = cursor++;
      results[idx] = await extractRulesSource({
        input: opts.inputs[idx],
        outRoot: opts.outRoot,
        rulesDir: opts.rulesDir,
      });
    }
  });
  await Promise.all(workers);
  return results;
}
