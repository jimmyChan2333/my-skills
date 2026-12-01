/**
 * 步骤②确认入库：待审语义 → rules/；排版预览 → layout/；刷新 _index.md。
 * 有阻断时不写语义；排版仍可单独晋升（除非 --layout-only 反选语义）。
 */
import fs from "node:fs";
import path from "node:path";
import { checkPendingRules } from "./rules_check.js";
import { writeRulesIndex } from "./rules_index.js";
import {
  defaultLayoutPreviewDir,
  readLatestBatch,
} from "./rules_batch.js";
import { isLayoutRulesetInactive } from "./layout_check.js";
import { safeResolveUnder, assertNotDangerous } from "./_shared/safe_path.js";
import { writeAtomic } from "./_shared/atomic_write.js";

const RULE_BLOCK_RE = /^###\s+((?:STRUCT|LANG|STYLE|RULE)_\d+)\s+(.+)$/m;
const PREFIX_FILE = {
  STRUCT: "structure.md",
  LANG: "language.md",
  STYLE: "style.md",
  RULE: "compliance.md",
};

const SKIP_PENDING = new Set([
  "原文.md",
  "说明.md",
  "现有规则索引.md",
  "入库检查报告.md",
  "行条目.json",
  "拆条提示.md",
  "排版预览说明.md",
]);

function listPendingRuleFiles(pendingDir) {
  if (!pendingDir || !fs.existsSync(pendingDir)) return [];
  return fs
    .readdirSync(pendingDir)
    .filter(
      (f) =>
        f.endsWith(".md") &&
        !SKIP_PENDING.has(f) &&
        !f.startsWith("_") &&
        (f.includes("待审") || /^(structure|language|style|compliance)/i.test(f)),
    )
    .map((f) => path.join(pendingDir, f))
    .sort();
}

/** 若文件名不含「待审」，仍收录含 ### RULE_ 等标题的 md */
function listCandidatePendingFiles(pendingDir) {
  const preferred = listPendingRuleFiles(pendingDir);
  if (preferred.length) return preferred;
  if (!pendingDir || !fs.existsSync(pendingDir)) return [];
  return fs
    .readdirSync(pendingDir)
    .filter((f) => f.endsWith(".md") && !SKIP_PENDING.has(f) && !f.startsWith("_"))
    .map((f) => path.join(pendingDir, f))
    .filter((abs) => {
      const t = fs.readFileSync(abs, "utf-8");
      return /^###\s+(STRUCT|LANG|STYLE|RULE)_\d+/m.test(t);
    })
    .sort();
}

/**
 * 拆成 { id, prefix, block }[]
 */
export function splitRuleBlocks(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const blocks = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^###\s+((STRUCT|LANG|STYLE|RULE)_(\d+))\s+(.+)$/);
    if (m) {
      if (cur) blocks.push(cur);
      cur = {
        id: m[1],
        prefix: m[2],
        title: m[4].trim(),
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

function collectLiveIds(rulesDir) {
  const ids = new Set();
  if (!fs.existsSync(rulesDir)) return ids;
  for (const f of fs.readdirSync(rulesDir)) {
    if (!f.endsWith(".md") || f === "_index.md") continue;
    const text = fs.readFileSync(path.join(rulesDir, f), "utf-8");
    for (const m of text.matchAll(/^###\s+((?:STRUCT|LANG|STYLE|RULE)_\d+)\b/gm)) {
      ids.add(m[1]);
    }
  }
  return ids;
}

/** 按目标文件分组聚合：每个 rules/*.md 只读一次、写一次 */
function appendBlocksBulk(rulesDir, blocks) {
  const headers = {
    STRUCT: "# 结构格式规则\n\n整篇审查（不按正文小段切分）。\n\n",
    LANG: "# 语言文字规则\n\n按正文小段审查。\n\n",
    STYLE: "# 表达规范规则\n\n",
    RULE: "# 制度合规规则\n\n",
  };
  const byPrefix = new Map();
  for (const b of blocks) {
    if (!byPrefix.has(b.prefix)) byPrefix.set(b.prefix, []);
    byPrefix.get(b.prefix).push(b);
  }
  const targets = new Map();
  for (const [prefix, list] of byPrefix) {
    const abs = path.join(rulesDir, PREFIX_FILE[prefix] || "compliance.md");
    const existing = fs.existsSync(abs)
      ? fs.readFileSync(abs, "utf-8").replace(/\s*$/, "\n\n")
      : headers[prefix] || "# 规则\n\n";
    const addition = list.map((b) => b.block.trimEnd()).join("\n") + "\n";
    // 现网规则文件：读改写必须原子替换，中断绝不留截断的规则库
    writeAtomic(abs, existing + addition, { encoding: "utf-8" });
    targets.set(prefix, abs);
  }
  return targets;
}

function listPreviewJson(layoutPreviewDir) {
  if (!layoutPreviewDir || !fs.existsSync(layoutPreviewDir)) return [];
  return fs
    .readdirSync(layoutPreviewDir)
    .filter((f) => /^ruleset\..+\.json$/i.test(f))
    .map((f) => path.join(layoutPreviewDir, f))
    .sort();
}

/**
 * @param {{
 *   pendingRoot: string,
 *   pendingDir?: string|null,
 *   layoutPreviewDir?: string|null,
 *   rulesDir: string,
 *   layoutDir: string,
 *   skipSemantic?: boolean,
 *   skipLayout?: boolean,
 *   layoutStatus?: string|null,
 *   forceEmptyLayout?: boolean,
 * }} opts
 */
export function applyPendingRules(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot);
  const batch = readLatestBatch(pendingRoot);

  // 批次 JSON 可被改写：其中派生的路径必须落在 pendingRoot 内
  const batchPath = (value, label) =>
    value ? safeResolveUnder(pendingRoot, value, label) : null;
  const rawPending =
    opts.pendingDir || batchPath(batch?.semanticPendingDir, "批次语义待审目录");
  const pendingDir = rawPending ? path.resolve(rawPending) : null;
  const rawLayout =
    opts.layoutPreviewDir ||
    batchPath(batch?.layoutPreviewDir, "批次排版预览目录") ||
    defaultLayoutPreviewDir(pendingRoot);
  const layoutPreviewDir = path.resolve(rawLayout);
  const rulesDir = assertNotDangerous(opts.rulesDir, { label: "现网规则目录" });
  const layoutDir = assertNotDangerous(opts.layoutDir, { label: "版式规则目录" });

  const result = {
    semantic: {
      skipped: !!opts.skipSemantic,
      applied: false,
      reason: null,
      appended: [],
      skippedExisting: [],
      check: null,
    },
    layout: {
      skipped: !!opts.skipLayout,
      copied: [],
      blocked: [],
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
      });
      result.semantic.check = {
        passed: check.passed,
        blockers: check.blockers.length,
        warnings: (check.warnings || []).length,
        reportPath: check.reportPath,
      };

      if (!check.passed) {
        result.semantic.applied = false;
        result.semantic.reason = `存在 ${check.blockers.length} 条阻断，拒绝写入 rules/`;
      } else {
        const liveIds = collectLiveIds(rulesDir);
        const files = listCandidatePendingFiles(pendingDir);
        const pendingBlocks = [];
        for (const file of files) {
          const blocks = splitRuleBlocks(fs.readFileSync(file, "utf-8"));
          for (const b of blocks) {
            if (liveIds.has(b.id)) {
              result.semantic.skippedExisting.push(b.id);
              continue;
            }
            pendingBlocks.push({ ...b, sourceFile: file });
            liveIds.add(b.id);
          }
        }
        const targets = appendBlocksBulk(rulesDir, pendingBlocks);
        for (const b of pendingBlocks) {
          result.semantic.appended.push({
            id: b.id,
            title: b.title,
            file: path.basename(targets.get(b.prefix)),
            from: path.basename(b.sourceFile),
          });
        }
        result.semantic.applied = true;
        result.semantic.reason =
          result.semantic.appended.length === 0
            ? "无新 ID 可追加（可能均已存在）"
            : null;
      }
    }
  }

  // —— 排版 ——
  if (!opts.skipLayout) {
    const jsons = listPreviewJson(layoutPreviewDir);
    if (!jsons.length) {
      result.layout.skipped = true;
    } else {
      fs.mkdirSync(layoutDir, { recursive: true });
      for (const src of jsons) {
        const name = path.basename(src);
        const dest = path.join(layoutDir, name);
        let text = fs.readFileSync(src, "utf-8");
        let obj = null;
        try {
          obj = JSON.parse(text);
        } catch (err) {
          // 非法预览 JSON 绝不写入现网 layout/，否则后续排版检查会被破坏
          result.layout.blocked.push({
            file: name,
            reason: `预览 JSON 非法，拒绝写入现网：${err.message}`,
          });
          continue;
        }
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
          result.layout.blocked.push({
            file: name,
            reason: "预览 JSON 顶层必须是对象，拒绝写入现网",
          });
          continue;
        }
        if (
          obj &&
          isLayoutRulesetInactive(obj) &&
          !opts.forceEmptyLayout
        ) {
          result.layout.blocked.push({
            file: name,
            reason:
              "预览为空白占位（page/roles 皆空），拒绝覆盖现网；确需占位请加 --force-empty-layout",
          });
          continue;
        }
        if (obj && opts.layoutStatus) {
          obj.status = opts.layoutStatus;
          text = `${JSON.stringify(obj, null, 2)}\n`;
        }
        // 现网排版规则：同样原子替换
        writeAtomic(dest, text, { encoding: "utf-8" });
        result.layout.copied.push({ from: src, to: dest });
      }
      if (
        !result.layout.copied.length &&
        result.layout.blocked.length &&
        !opts.forceEmptyLayout
      ) {
        result.layout.skipped = true;
      }
    }
  }

  // —— 索引（只要动了语义就刷新；排版-only 也可刷一次无妨）——
  if (result.semantic.applied || result.layout.copied.length) {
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
