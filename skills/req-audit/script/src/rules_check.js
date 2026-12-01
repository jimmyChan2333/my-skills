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
import {
  BUSINESS_PREFIXES,
  VALID_ID_RE,
  RULESETS,
  rulesetDir,
  idInRuleset,
} from "./rules/dimensions.js";

const ALLOWED_PREFIXES = new Set(BUSINESS_PREFIXES);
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
  "批次清单.md",
  "批次总清单.md",
]);

/** 文件名暗示 → 期望前缀 */
const FILE_PREFIX_HINTS = [
  { re: /skel|skeleton|完整|骨架/i, prefix: "SKEL" },
  { re: /std|standard|合规|依据|标准/i, prefix: "STD" },
  { re: /ind|indicator|指标|评分/i, prefix: "IND" },
  { re: /exec|可执行|实施|验收/i, prefix: "EXEC" },
  { re: /chk|crosscheck|勾稽|一致/i, prefix: "CHK" },
  { re: /lang|language|文字|语言|反模式/i, prefix: "LANG" },
  { re: /goal|目标|价值/i, prefix: "GOAL" },
  { re: /func|功能|流程/i, prefix: "FUNC" },
  { re: /edge|boundar|边界|异常/i, prefix: "EDGE" },
  { re: /data|埋点|数据/i, prefix: "DATA" },
];

function writeText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf-8");
}

/** 递归列出待审 Markdown：跳过 批次/ 原料片段目录与清单/说明文件 */
function listPendingMarkdownFiles(pendingDir) {
  if (!fs.existsSync(pendingDir)) return [];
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
      if (name.startsWith("~$")) continue;
      const abs = path.join(d, name);
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (name !== "批次" && name !== "node_modules" && !name.startsWith(".")) walk(abs);
        continue;
      }
      if (!st.isFile()) continue;
      if (
        name.endsWith(".md") &&
        !SKIP_NAMES.has(name) &&
        !name.startsWith("_") &&
        !name.startsWith("批次")
      ) {
        out.push(abs);
      }
    }
  };
  walk(path.resolve(pendingDir));
  return out.sort();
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

function titleSimilarity(a, b) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const shorter = Math.min(na.length, nb.length);
    const longer = Math.max(na.length, nb.length);
    if (shorter >= 4) return shorter / longer;
  }
  const A = bigramSet(na);
  const B = bigramSet(nb);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  const union = A.size + B.size - inter;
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
 * @param {{ pendingDir?: string, inputFiles?: string[], rulesDir: string, outReport?: string, ruleset?: string }} opts
 */
export function checkPendingRules(opts) {
  const rulesRoot = path.resolve(opts.rulesDir);
  const ruleset = opts.ruleset || "general";
  const range = RULESETS[ruleset] || RULESETS.general;
  // 现网口径 = 通用规则 + 本类别规则（两类方案审核时的实际加载集）
  const liveDirs = [rulesetDir(rulesRoot, "general")];
  if (range.dirName && ruleset !== "general") {
    liveDirs.push(rulesetDir(rulesRoot, ruleset));
  }
  const existing = liveDirs
    .filter((d) => fs.existsSync(d))
    .flatMap((d) => collectExistingRules(d));
  const existingById = new Map(existing.map((e) => [e.id, e]));
  const hints = nextIdHints(existing, range);
  const rulesDir = liveDirs[liveDirs.length - 1];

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
        message: `禁止使用内置号段 ${c.id}（BUILTIN_* 仅用于 rules/req/builtin-precheck.md）@ ${loc}`,
        id: c.id,
      });
      continue;
    }

    if (!c.id || !VALID_ID_RE.test(c.id)) {
      blockers.push({
        code: "BAD_ID",
        message: `ID 格式无效（须为 SKEL_/STD_/IND_/EXEC_/CHK_/LANG_/GOAL_/FUNC_/EDGE_/DATA_ + 数字）@ ${loc}`,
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

    // 号段归属：需求文档 301-399 / Agent需求文档 401-499
    if (!idInRuleset(c.id, ruleset)) {
      const num = Number(c.id.split("_")[1]);
      const suggest = `${prefix}_${String(
        Math.max(range.min, Math.min(range.max, num || range.min)),
      ).padStart(3, "0")}`;
      blockers.push({
        code: "ID_RANGE_MISMATCH",
        message: `ID 号段与规则归属不符: ${c.id}（本次按「${range.label}」入库，号段 ${String(range.min).padStart(3, "0")}-${String(range.max).padStart(3, "0")}）@ ${loc}`,
        id: c.id,
        suggest,
      });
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
    rulesetLabel: range.label,
    rulesetRange: range,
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
        "ID_RANGE_MISMATCH",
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
        "ID_RANGE_MISMATCH",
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
    rulesetLabel,
    rulesetRange,
  } = ctx;

  const { ok, review, reject, globalBlockers } = verdicts;
  const rangeText = rulesetRange
    ? `${String(rulesetRange.min).padStart(3, "0")}-${String(rulesetRange.max).padStart(3, "0")}`
    : "001-099";
  const lines = [
    "# 入库检查报告",
    "",
    "> 本报告仅做**机械检查**（ID/格式/冲突等），**不判断**业务语义是否正确。入库仍须人工确认。",
    "",
    `规则归属：**${rulesetLabel || "通用规则"}** · 号段 ${rangeText}`,
    "",
    `批次结论：**${passed ? "无阻断（可按下列清单操作）" : "存在不可入库项（须先修改）"}**`,
    "",
    `| 分类 | 条数 | 审查人员怎么做 |`,
    `|------|------|----------------|`,
    `| ✅ 可以入库 | **${ok.length}** | 语义确认后说「确认入库」，\`rules-apply\` 按归属写入 |`,
    `| ⚠️ 可以入库（建议先复核） | **${review.length}** | 先看告警原因，改完或确认无妨后再确认入库 |`,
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
  lines.push("机械检查通过，无告警。审查人员确认语义无误后即可「确认入库」。", "");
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
    "无阻断项，**允许**入库，但存在告警。建议处理告警或书面确认后再「确认入库」。",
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
    "存在阻断项，**不要**执行 `rules-apply`。修改后重新执行检查。",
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
      "1. **先处理「不可以入库」**：改 ID/号段/标题/去重后重新执行 `rules-check`。",
      "2. 再查看「建议先复核」：消除告警或确认可接受。",
      "3. 确认无误后说「确认入库」→ `rules-apply` 按归属写入 `rules/general|service|software`。",
      "4. 本检查步骤**不会**写入现网。",
      "",
    );
  } else if (review.length) {
    lines.push(
      "1. 过目「建议先复核」中的告警，必要时修改。",
      "2. 确认后说「确认入库」→ `rules-apply` 按归属写入对应规则目录。",
      "3. 本检查步骤**不会**写入现网。",
      "",
    );
  } else if (ok.length) {
    lines.push(
      "1. 确认上表「可以入库」各条语义无误。",
      "2. 说「确认入库」→ `rules-apply` 按归属写入 `rules/general|service|software`。",
      "3. 本检查步骤**不会**写入现网。",
      "",
    );
  } else {
    lines.push("1. 本批无可操作规则，请检查待审文件后重跑。", "");
  }

  return lines.join("\n");
}
