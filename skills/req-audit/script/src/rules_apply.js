/**
 * 步骤②确认入库：待审语义 → rules/<归属>/；刷新 _index.md。
 * 有阻断时不写语义。排版规则不在此流程（由 template-extract --with-layout 生成）。
 */
import fs from "node:fs";
import path from "node:path";
import { checkPendingRules } from "./rules_check.js";
import { writeRulesIndex } from "./rules_index.js";
import { readLatestBatch } from "./rules_batch.js";
import { writeAtomic } from "./_shared/atomic_write.js";
import {
  BUSINESS_PREFIXES,
  BUSINESS_ID_SOURCE_RE,
  RULESETS,
  rulesetDir,
} from "./rules/dimensions.js";

const PREFIX_ALT = BUSINESS_PREFIXES.join("|");
const RULE_BLOCK_RE = new RegExp(
  `^###\\s+(${PREFIX_ALT}_\\d+)\\s+(.+)$`,
  "m",
);
const PREFIX_FILE = {
  SKEL: "skeleton.md",
  STD: "standards.md",
  IND: "indicators.md",
  EXEC: "executability.md",
  CHK: "crosscheck.md",
  LANG: "language.md",
  GOAL: "goals.md",
  FUNC: "functions.md",
  EDGE: "boundaries.md",
  DATA: "data.md",
};

const SKIP_PENDING = new Set([
  "原文.md",
  "说明.md",
  "现有规则索引.md",
  "入库检查报告.md",
  "行条目.json",
  "拆条提示.md",
  "批次清单.md",
  "批次总清单.md",
]);

/** 递归列出目录下待审 Markdown（跳过 批次/ 原料片段与清单文件） */
function walkPendingMd(pendingDir) {
  const out = [];
  if (!pendingDir || !fs.existsSync(pendingDir)) return out;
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
        !SKIP_PENDING.has(name) &&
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

function listPendingRuleFiles(pendingDir) {
  return walkPendingMd(pendingDir).filter((f) =>
    path.basename(f).includes("待审") ||
    /^(skeleton|standards|indicators|executability|crosscheck|language)/i.test(path.basename(f)),
  );
}

/** 若文件名不含「待审」，仍收录含 ### SKEL_/STD_ 等标题的 md */
function listCandidatePendingFiles(pendingDir) {
  const preferred = listPendingRuleFiles(pendingDir);
  if (preferred.length) return preferred;
  const headingRe = new RegExp(
    `^###\\s+(?:${PREFIX_ALT}_\\d+)\\b`,
    "m",
  );
  return walkPendingMd(pendingDir).filter((abs) => {
    const t = fs.readFileSync(abs, "utf-8");
    return headingRe.test(t);
  });
}

/**
 * 拆成 { id, prefix, block }[]
 */
export function splitRuleBlocks(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const blocks = [];
  let cur = null;
  const blockRe = new RegExp(
    `^###\\s+((?:${PREFIX_ALT})_(\\d+))\\s+(.+)$`,
  );
  for (const line of lines) {
    const m = line.match(blockRe);
    if (m) {
      if (cur) blocks.push(cur);
      cur = {
        id: m[1],
        prefix: m[1].split("_")[0],
        title: m[3].trim(),
        lines: [line],
      };
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  if (cur) blocks.push(cur);
  return blocks.map((b) => ({
    id: b.id,
    prefix: b.prefix,
    title: b.title,
    block: b.lines.join("\n").trimEnd() + "\n",
  }));
}

function collectLiveIds(...dirs) {
  const ids = new Set();
  for (const rulesDir of dirs) {
    if (!rulesDir || !fs.existsSync(rulesDir)) continue;
    const liveRe = new RegExp(`^###\\s+((?:${PREFIX_ALT})_\\d+)\\b`, "gm");
    for (const f of fs.readdirSync(rulesDir)) {
      if (!f.endsWith(".md") || f === "_index.md") continue;
      const abs = path.join(rulesDir, f);
      if (!fs.statSync(abs).isFile()) continue;
      const text = fs.readFileSync(abs, "utf-8");
      for (const m of text.matchAll(liveRe)) {
        ids.add(m[1]);
      }
    }
  }
  return ids;
}

function appendBlock(rulesDir, prefix, blockText) {
  const fileName = PREFIX_FILE[prefix] || "standards.md";
  const abs = path.join(rulesDir, fileName);
  let existing = "";
  if (fs.existsSync(abs)) {
    existing = fs.readFileSync(abs, "utf-8").replace(/\s*$/, "\n\n");
  } else {
    const headers = {
      SKEL: "# 完整性规则\n\n方案/文档骨架与必备要素审查。\n\n",
      STD: "# 依据合规性规则\n\n标准引用与合规表述审查。\n\n",
      IND: "# 指标体系规则\n\n指标/评分/权重审查。\n\n",
      EXEC: "# 可执行性规则\n\n方案/需求落地能力审查。\n\n",
      CHK: "# 一致性勾稽规则\n\n正文与附件数据一致性审查。\n\n",
      LANG: "# 语言文字规则\n\n按正文小段审查。\n\n",
      GOAL: "# 目标与价值规则\n\n背景目标/成功指标/用户场景审查。\n\n",
      FUNC: "# 功能与流程规则\n\n状态流转/角色权限/流程闭环审查。\n\n",
      EDGE: "# 异常与边界规则\n\n空态/报错/并发/兼容等边界审查。\n\n",
      DATA: "# 数据与埋点规则\n\n埋点事件↔指标↔触发场景闭环审查。\n\n",
    };
    existing = headers[prefix] || "# 规则\n\n";
  }
  // 现网规则文件：读改写必须原子替换（tmp+rename），中断绝不留截断的规则库（S7）
  writeAtomic(abs, existing + blockText.trimEnd() + "\n", { encoding: "utf-8" });
  return abs;
}

/**
 * 未指定 --pending 时，自动定位待入库根下「最新」的待审批次目录。
 * 只应用最新一批，避免历史批次里的已入库/冲突条目阻断本次入库。
 */
function latestPendingDir(pendingRoot) {
  const files = listCandidatePendingFiles(pendingRoot);
  if (!files.length) return null;
  const newest = new Map();
  for (const f of files) {
    const dir = path.dirname(f);
    const t = fs.statSync(f).mtimeMs;
    if (!newest.has(dir) || newest.get(dir) < t) newest.set(dir, t);
  }
  let best = null;
  let bestT = -Infinity;
  for (const [dir, t] of newest) {
    if (t > bestT) {
      best = dir;
      bestT = t;
    }
  }
  return best;
}

/**
 * @param {{
 *   pendingRoot: string,
 *   pendingDir?: string|null,
 *   rulesDir: string,
 *   skipSemantic?: boolean,
 *   ruleset?: string,
 * }} opts
 */
export function applyPendingRules(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot);
  const batch = readLatestBatch(pendingRoot);
  const ruleset = opts.ruleset || batch?.ruleset || "general";
  const rulesetCfg = RULESETS[ruleset] || RULESETS.general;

  // 显式 --pending > rules-prepare 批次指针 > 根目录下最新待审批次
  const rawPending =
    opts.pendingDir || batch?.semanticPendingDir || latestPendingDir(pendingRoot);
  const pendingDir = rawPending ? path.resolve(rawPending) : null;
  const rulesDir = path.resolve(opts.rulesDir);
  // 目标目录：需求文档/Agent需求文档 = 根下对应子目录
  const targetRulesDir = rulesetDir(rulesDir, ruleset);

  const result = {
    semantic: {
      skipped: !!opts.skipSemantic,
      applied: false,
      reason: null,
      ruleset,
      rulesetLabel: rulesetCfg.label,
      targetDir: targetRulesDir,
      appended: [],
      skippedExisting: [],
      check: null,
    },
    indexPath: null,
    ruleCount: 0,
    batch,
  };

  // —— 语义 ——
  if (!opts.skipSemantic) {
    const hasPending =
      pendingDir &&
      fs.existsSync(pendingDir) &&
      listCandidatePendingFiles(pendingDir).length;

    if (!hasPending) {
      result.semantic.skipped = true;
      result.semantic.reason = "无语义待审目录或无可追加规则文件";
    } else {
      const check = checkPendingRules({
        pendingDir,
        rulesDir,
        ruleset,
      });
      result.semantic.check = {
        passed: check.passed,
        blockers: check.blockers.length,
        warnings: (check.warnings || []).length,
        reportPath: check.reportPath,
      };

      if (!check.passed) {
        result.semantic.applied = false;
        result.semantic.reason = `存在 ${check.blockers.length} 条阻断，拒绝写入 ${targetRulesDir}`;
      } else {
        const liveIds = collectLiveIds(
          rulesetDir(rulesDir, "general"),
          targetRulesDir,
        );
        const files = listCandidatePendingFiles(pendingDir);
        fs.mkdirSync(targetRulesDir, { recursive: true });
        for (const file of files) {
          const blocks = splitRuleBlocks(fs.readFileSync(file, "utf-8"));
          for (const b of blocks) {
            if (liveIds.has(b.id)) {
              result.semantic.skippedExisting.push(b.id);
              continue;
            }
            const target = appendBlock(targetRulesDir, b.prefix, b.block);
            liveIds.add(b.id);
            result.semantic.appended.push({
              id: b.id,
              title: b.title,
              file: path.basename(target),
              from: path.basename(file),
            });
          }
        }
        result.semantic.applied = true;
        result.semantic.reason =
          result.semantic.appended.length === 0
            ? "无新 ID 可追加（可能均已存在）"
            : null;
      }
    }
  }

  // —— 索引（写了语义才刷新）——
  if (result.semantic.applied) {
    const { out, index } = writeRulesIndex(rulesDir);
    result.indexPath = out;
    result.ruleCount = Object.values(index.byPrefix).reduce(
      (a, b) => a + b.length,
      0,
    );
  }

  return result;
}

void RULE_BLOCK_RE;
