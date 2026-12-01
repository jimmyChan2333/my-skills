/**
 * 规则入库机械检查：
 * 一期阻断 — ID/前缀、标题、与现网及候选内部不重复
 * 二期告警 — 关键词行、标题过短、标题近似、文件名与前缀
 * 不写现网 rules/；不调模型。
 */
import fs from "node:fs";
import path from "node:path";
import {
  collectExistingRules,
  nextIdHints,
} from "./rules_extract.js";
import { suspectUnsplitBody } from "./rules_split_hint.js";

const ALLOWED_PREFIXES = new Set(["STRUCT", "LANG", "STYLE", "RULE"]);
const VALID_ID_RE = /^(STRUCT|LANG|STYLE|RULE)_(\d+)$/;
/** 待入库禁止占用内置号段 */
const BUILTIN_ID_RE = /^BUILTIN_/i;
const HEADING_LOOSE_RE = /^###\s+(\S+)(?:\s+(.*))?$/;
const KEYWORD_LINE_RE = /^关键词\s*[:：]/;
const KEYWORD_LOOKALIKE_RE = /^(关键字|关键词|keywords?)\s*[:：]?/i;
const MIN_TITLE_LEN = 4;
const TITLE_SIM_THRESHOLD = 0.72;

const SKIP_NAMES = new Set([
  "原文.md",
  "说明.md",
  "现有规则索引.md",
  "入库检查报告.md",
  "拆条提示.md",
]);

/** 文件名暗示 → 期望前缀 */
const FILE_PREFIX_HINTS = [
  { re: /struct|结构/i, prefix: "STRUCT" },
  { re: /lang|language|文字|语言/i, prefix: "LANG" },
  { re: /style|表达|文风/i, prefix: "STYLE" },
  { re: /complian|rule|合规|制度/i, prefix: "RULE" },
];

function writeText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf-8");
}

function listPendingMarkdownFiles(pendingDir) {
  if (!fs.existsSync(pendingDir)) return [];
  return fs
    .readdirSync(pendingDir)
    .filter((f) => f.endsWith(".md") && !SKIP_NAMES.has(f))
    .map((f) => path.join(pendingDir, f))
    .sort();
}

function expectedPrefixFromFileName(fileName) {
  for (const h of FILE_PREFIX_HINTS) {
    if (h.re.test(fileName)) return h.prefix;
  }
  return null;
}

function normalizeTitle(t) {
  return String(t || "")
    .toLowerCase()
    .replace(/[\s\u3000，。、；：:！!？?「」『』【】（）()《》""''·\-—_]/g, "");
}

function bigramSet(s) {
  const set = new Set();
  if (s.length < 2) {
    if (s) set.add(s);
    return set;
  }
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

// 候选 × 现网双层遍历时，同一标题会被反复归一化/建 bigram 集合，按原文缓存
const titlePrepCache = new Map();
function prepTitle(t) {
  const s = String(t || "");
  let p = titlePrepCache.get(s);
  if (!p) {
    if (titlePrepCache.size > 5000) titlePrepCache.clear();
    const norm = normalizeTitle(s);
    p = { norm, bigrams: bigramSet(norm) };
    titlePrepCache.set(s, p);
  }
  return p;
}
function titleSimilarity(a, b) {
  const A = prepTitle(a);
  const B = prepTitle(b);
  const na = A.norm;
  const nb = B.norm;
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const shorter = Math.min(na.length, nb.length);
    const longer = Math.max(na.length, nb.length);
    if (shorter >= 4) return shorter / longer;
  }
  let inter = 0;
  for (const x of A.bigrams) if (B.bigrams.has(x)) inter += 1;
  const union = A.bigrams.size + B.bigrams.size - inter;
  return union ? inter / union : 0;
}

/**
 * @returns {{ file: string, abs: string, line: number, id: string|null, title: string, raw: string, keywordLine: string|null, keywordLineNo: number|null, body: string }[]}
 */
function parseCandidateHeadings(filePath) {
  const text = fs.readFileSync(filePath, "utf-8");
  const base = path.basename(filePath);
  const found = [];
  const lines = text.split(/\r?\n/);
  const headingIdx = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("###")) headingIdx.push(i);
  }
  for (let hi = 0; hi < headingIdx.length; hi++) {
    const i = headingIdx[hi];
    const line = lines[i];
    const m = line.match(HEADING_LOOSE_RE);
    let keywordLine = null;
    let keywordLineNo = null;
    for (let j = i + 1; j < lines.length && j <= i + 6; j++) {
      const L = lines[j].trim();
      if (!L) continue;
      if (L.startsWith("#")) break;
      if (KEYWORD_LOOKALIKE_RE.test(L) || L.includes("关键词") || L.includes("关键字")) {
        keywordLine = L;
        keywordLineNo = j + 1;
      }
      break;
    }
    const end = hi + 1 < headingIdx.length ? headingIdx[hi + 1] : lines.length;
    const body = lines.slice(i + 1, end).join("\n").trim();
    if (!m) {
      found.push({
        file: base,
        abs: filePath,
        line: i + 1,
        id: null,
        title: "",
        raw: line,
        keywordLine,
        keywordLineNo,
        body,
      });
      continue;
    }
    found.push({
      file: base,
      abs: filePath,
      line: i + 1,
      id: m[1],
      title: (m[2] || "").trim(),
      raw: line,
      keywordLine,
      keywordLineNo,
      body,
    });
  }
  return found;
}

/**
 * @param {{ pendingDir?: string, inputFiles?: string[], rulesDir: string, outReport?: string }} opts
 */
export function checkPendingRules(opts) {
  const rulesDir = path.resolve(opts.rulesDir);
  const existing = collectExistingRules(rulesDir);
  const existingById = new Map(existing.map((e) => [e.id, e]));
  const hints = nextIdHints(existing);

  let files = [];
  if (opts.inputFiles?.length) {
    files = opts.inputFiles.map((p) => path.resolve(p));
  } else if (opts.pendingDir) {
    files = listPendingMarkdownFiles(path.resolve(opts.pendingDir));
  }

  const blockers = [];
  const warnings = [];
  const notes = [];
  const candidates = [];

  if (!files.length) {
    blockers.push({
      code: "NO_FILES",
      message: "未找到待检查的 Markdown（请指定 --pending 目录或 --input 文件）",
    });
  }

  for (const abs of files) {
    if (!fs.existsSync(abs)) {
      blockers.push({
        code: "MISSING_FILE",
        message: `文件不存在: ${abs}`,
      });
      continue;
    }
    candidates.push(...parseCandidateHeadings(abs));
  }

  const seenInBatch = new Map();

  for (const c of candidates) {
    const loc = `${c.file}:${c.line}`;

    if (c.id && BUILTIN_ID_RE.test(c.id)) {
      blockers.push({
        code: "BUILTIN_ID_FORBIDDEN",
        message: `禁止使用内置号段 ${c.id}（BUILTIN_* 仅用于 rules/内置预检.md）@ ${loc}`,
        id: c.id,
      });
      continue;
    }

    if (!c.id || !VALID_ID_RE.test(c.id)) {
      blockers.push({
        code: "BAD_ID",
        message: `ID 格式无效（须为 STRUCT_/LANG_/STYLE_/RULE_ + 数字）@ ${loc}`,
        detail: c.raw,
        id: c.id,
      });
      continue;
    }

    const prefix = c.id.split("_")[0];
    if (!ALLOWED_PREFIXES.has(prefix)) {
      blockers.push({
        code: "BAD_PREFIX",
        message: `前缀不允许: ${prefix} @ ${loc}`,
        id: c.id,
      });
      continue;
    }

    if (!c.title) {
      blockers.push({
        code: "EMPTY_TITLE",
        message: `标题为空（须 \`### ID 标题\`）@ ${loc}`,
        id: c.id,
      });
    } else if ([...c.title].length < MIN_TITLE_LEN) {
      warnings.push({
        code: "SHORT_TITLE",
        message: `标题过短（< ${MIN_TITLE_LEN} 字）: 「${c.title}」@ ${loc}`,
        id: c.id,
      });
    }

    if (existingById.has(c.id)) {
      const hit = existingById.get(c.id);
      blockers.push({
        code: "CONFLICT_LIVE",
        message: `与现网 ID 冲突: ${c.id} @ ${loc}（现网: ${hit.file}「${hit.title}」）`,
        id: c.id,
        suggest: hints.find((h) => h.startsWith(prefix + "_")),
      });
    }

    if (seenInBatch.has(c.id)) {
      const first = seenInBatch.get(c.id);
      blockers.push({
        code: "DUP_PENDING",
        message: `候选内部重复: ${c.id} @ ${loc}（首次: ${first.file}:${first.line}）`,
        id: c.id,
      });
    } else {
      seenInBatch.set(c.id, { file: c.file, line: c.line });
    }

    // —— 二期告警 ——
    if (c.keywordLine) {
      if (!KEYWORD_LINE_RE.test(c.keywordLine)) {
        warnings.push({
          code: "BAD_KEYWORDS",
          message: `关键词行格式宜为「关键词：a, b」@ ${c.file}:${c.keywordLineNo}`,
          detail: c.keywordLine,
          id: c.id,
        });
      }
    }

    const expectPrefix = expectedPrefixFromFileName(c.file);
    if (expectPrefix && prefix !== expectPrefix) {
      warnings.push({
        code: "PREFIX_FILE_MISMATCH",
        message: `文件名暗示前缀 ${expectPrefix}，条目为 ${prefix}（${c.id}）@ ${loc}`,
        id: c.id,
      });
    }

    if (c.title) {
      for (const e of existing) {
        if (e.id === c.id) continue;
        const sim = titleSimilarity(c.title, e.title);
        if (sim >= TITLE_SIM_THRESHOLD) {
          warnings.push({
            code: "SIMILAR_TITLE",
            message: `标题与现网近似（${Math.round(sim * 100)}%）：「${c.title}」≈ ${e.id}「${e.title}」（${e.file}）@ ${loc}`,
            id: c.id,
          });
          break;
        }
      }
    }

    const unsplit = suspectUnsplitBody(`${c.title}\n${c.body || ""}`);
    if (unsplit.suspect) {
      warnings.push({
        code: "SUSPECT_UNSPLIT",
        message: `疑似未拆分：${unsplit.reason} @ ${loc}`,
        id: c.id,
      });
    }
  }

  if (files.length && !candidates.length) {
    blockers.push({
      code: "NO_RULES",
      message: "待检文件中未找到任何 `###` 规则标题行",
    });
  }

  const verdicts = buildRuleVerdicts(candidates, blockers, warnings);

  notes.push({
    code: "NEXT_IDS",
    message: `现网下一可用号：${hints.join("、")}`,
  });
  notes.push({
    code: "COUNTS",
    message: `现网 ${existing.length} 条；本批 ${candidates.length} 条；可入库 ${verdicts.ok.length}；建议复核 ${verdicts.review.length}；不可入库 ${verdicts.reject.length}`,
  });

  const passed = blockers.length === 0 && files.length > 0;
  const pendingDir = opts.pendingDir
    ? path.resolve(opts.pendingDir)
    : files.length
      ? path.dirname(files[0])
      : null;
  const reportPath =
    opts.outReport ||
    (pendingDir ? path.join(pendingDir, "入库检查报告.md") : null);

  const reportMd = renderCheckReport({
    passed,
    blockers,
    warnings,
    notes,
    candidates,
    verdicts,
    hints,
    rulesDir,
    pendingDir,
    files,
  });

  if (reportPath) writeText(reportPath, reportMd);

  return {
    passed,
    blockers,
    warnings,
    notes,
    candidates,
    verdicts,
    hints,
    reportPath,
    reportMd,
    files,
  };
}

/** 按条归类：可入库 / 建议复核 / 不可入库 */
function buildRuleVerdicts(candidates, blockers, warnings) {
  const ok = [];
  const review = [];
  const reject = [];

  for (const c of candidates) {
    const loc = `${c.file}:${c.line}`;
    const rowBlocks = blockers.filter((b) => {
      if (b.message?.includes(loc)) return true;
      if (!b.id || b.id !== c.id) return false;
      return [
        "CONFLICT_LIVE",
        "DUP_PENDING",
        "EMPTY_TITLE",
        "BAD_ID",
        "BAD_PREFIX",
      ].includes(b.code);
    });
    const rowWarns = [];
    for (const w of warnings) {
      const hit = w.message?.includes(loc) || (w.id && w.id === c.id);
      if (!hit) continue;
      if (!rowWarns.some((x) => x.message === w.message)) rowWarns.push(w);
    }

    const entry = {
      id: c.id || "（无效ID）",
      title: c.title || "（无标题）",
      file: c.file,
      line: c.line,
      blockers: rowBlocks,
      warnings: rowWarns,
    };
    if (rowBlocks.length) reject.push(entry);
    else if (rowWarns.length) review.push(entry);
    else ok.push(entry);
  }

  const globalBlockers = blockers.filter(
    (b) =>
      !b.id &&
      ![
        "BAD_ID",
        "BAD_PREFIX",
        "EMPTY_TITLE",
        "CONFLICT_LIVE",
        "DUP_PENDING",
      ].includes(b.code),
  );

  return { ok, review, reject, globalBlockers };
}

function escCell(s) {
  return String(s || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function renderCheckReport(ctx) {
  const {
    passed,
    blockers,
    warnings,
    notes,
    verdicts,
    hints,
    rulesDir,
    pendingDir,
    files,
  } = ctx;

  const { ok, review, reject, globalBlockers } = verdicts;
  const lines = [
    "# 入库检查报告",
    "",
    "> 本报告仅做**机械检查**（ID/格式/冲突等），**不判断**业务语义是否正确。入库仍须人工确认。",
    "",
    `批次结论：**${passed ? "无阻断（可按下列清单操作）" : "存在不可入库项（须先修改）"}**`,
    "",
    `| 分类 | 条数 | 审查人员怎么做 |`,
    `|------|------|----------------|`,
    `| ✅ 可以入库 | **${ok.length}** | 语义确认后，复制到 \`rules/\` |`,
    `| ⚠️ 可以入库（建议先复核） | **${review.length}** | 先看告警原因，改完或确认无妨后再复制 |`,
    `| ❌ 不可以入库 | **${reject.length}** | **禁止**入库；按原因改 ID/正文后重新 \`rules-check\` |`,
    "",
    `- 待检目录：\`${pendingDir || "（未指定）"}\``,
    `- 现网规则：\`${rulesDir}\``,
    `- 文件：${files.map((f) => path.basename(f)).join("、") || "（无）"}`,
    "",
  ];

  if (globalBlockers?.length) {
    lines.push("## 全局问题（影响整批）", "");
    for (const b of globalBlockers) {
      lines.push(`- **${b.code}**：${b.message}`);
    }
    lines.push("");
  }

  lines.push("## ✅ 可以入库", "");
  lines.push("机械检查通过，无告警。审查人员确认语义无误后即可复制入库。", "");
  if (!ok.length) {
    lines.push("（本批无）", "");
  } else {
    lines.push("| ID | 标题 | 文件位置 | 结论 |");
    lines.push("|----|------|----------|------|");
    for (const e of ok) {
      lines.push(
        `| \`${e.id}\` | ${escCell(e.title)} | ${e.file}:${e.line} | ✅ 可以入库 |`,
      );
    }
    lines.push("");
  }

  lines.push("## ⚠️ 可以入库（建议先复核）", "");
  lines.push(
    "无阻断项，**允许**入库，但存在告警。建议处理告警或书面确认后再复制。",
    "",
  );
  if (!review.length) {
    lines.push("（本批无）", "");
  } else {
    lines.push("| ID | 标题 | 文件位置 | 结论 | 告警原因 |");
    lines.push("|----|------|----------|------|----------|");
    for (const e of review) {
      const reason = e.warnings.map((w) => w.message).join("； ");
      lines.push(
        `| \`${e.id}\` | ${escCell(e.title)} | ${e.file}:${e.line} | ⚠️ 建议复核 | ${escCell(reason)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## ❌ 不可以入库", "");
  lines.push(
    "存在阻断项，**不要**复制进现网 `rules/`。修改后重新执行检查。",
    "",
  );
  if (!reject.length) {
    lines.push("（本批无）", "");
  } else {
    lines.push("| ID | 标题 | 文件位置 | 结论 | 不可入库原因 | 建议 |");
    lines.push("|----|------|----------|------|--------------|------|");
    for (const e of reject) {
      const reason = e.blockers.map((b) => b.message).join("； ");
      const suggest = e.blockers
        .map((b) => b.suggest)
        .filter(Boolean)
        .join("、");
      lines.push(
        `| \`${e.id}\` | ${escCell(e.title)} | ${e.file}:${e.line} | ❌ 不可以入库 | ${escCell(reason)} | ${escCell(suggest || "按原因修改后重跑检查")} |`,
      );
    }
    lines.push("");
  }

  lines.push("## 附录", "");
  lines.push("### 现网下一可用号", "");
  for (const h of hints) lines.push(`- \`${h}\``);
  lines.push("");
  lines.push("### 统计", "");
  for (const n of notes) lines.push(`- ${n.message}`);
  lines.push("");

  if (blockers.length) {
    lines.push("### 全部阻断明细", "");
    for (const b of blockers) {
      lines.push(`- **${b.code}**：${b.message}`);
      if (b.detail) lines.push(`  - 原文：\`${b.detail}\``);
      if (b.suggest) lines.push(`  - 建议改用：\`${b.suggest}\``);
    }
    lines.push("");
  }
  if (warnings.length) {
    lines.push("### 全部告警明细", "");
    for (const w of warnings) {
      lines.push(`- **${w.code}**：${w.message}`);
      if (w.detail) lines.push(`  - 原文：\`${w.detail}\``);
    }
    lines.push("");
  }

  lines.push("## 审查人员操作清单", "");
  if (reject.length) {
    lines.push(
      "1. **先处理「不可以入库」**：改 ID/标题/去重后执行 `npm run rules-check`。",
      "2. 再查看「建议先复核」：消除告警或确认可接受。",
      "3. 将「可以入库」+ 已确认的复核项，复制到 `.cursor/skills/manuscript-audit/rules/`。",
      "4. 本工具**不会**自动写入现网。",
      "",
    );
  } else if (review.length) {
    lines.push(
      "1. 过目「建议先复核」中的告警，必要时修改。",
      "2. 将「可以入库」与已确认复核项复制到 `rules/`。",
      "3. 本工具**不会**自动写入现网。",
      "",
    );
  } else if (ok.length) {
    lines.push(
      "1. 确认上表「可以入库」各条语义无误。",
      "2. 复制到 `.cursor/skills/manuscript-audit/rules/`（可追加到现有 md 或新建文件）。",
      "3. 本工具**不会**自动写入现网。",
      "",
    );
  } else {
    lines.push("1. 本批无可操作规则，请检查待审文件后重跑。", "");
  }

  return lines.join("\n");
}
