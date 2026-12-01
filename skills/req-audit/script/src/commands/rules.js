import fs from "node:fs";
import path from "node:path";
import { writeRulesIndex } from "../rules_index.js";
import { resolveRuleset, RULESETS, rulesetDir } from "../rules/dimensions.js";
import {
  DEFAULT_RULES_ROOT,
  DEFAULT_SOURCE_DIR,
  DEFAULT_PENDING_ROOT,
  DEFAULT_SEMANTIC_XLSX,
  resolveInput,
} from "./context.js";

export function registerExtractCommand(program) {
  program
    .command("extract")
    .description(
      "抽取规则原料（@文件按类型分发 / @文件夹递归收集；docx/xlsx/xlsm/et/xls/md）→「规则待入库/」，分批防上下文溢出",
    )
    .option("-i, --input <path>", "单个规则文件（按扩展名/内容自动识别类型）")
    .option(
      "-d, --dir <path>",
      "扫描目录（递归收集全部规则文件；默认：仓库「规则原料/」）",
    )
    .option(
      "-o, --out-root <path>",
      "产出根目录（默认：仓库「规则待入库/」）",
      DEFAULT_PENDING_ROOT,
    )
    .option(
      "--rules-dir <path>",
      "语义规则根目录（含 req / req-agent；索引按归属子目录统计）",
      DEFAULT_RULES_ROOT,
    )
    .option(
      "--ruleset <归属>",
      "规则归属：通用 / 服务类 / 物品软件类（默认 general；写入待入库标记，供 rules-check/apply 沿用）",
      "general",
    )
    .option("--force", "忽略提取台账，强制重新提取", false)
    .action(async (opts) => {
      await runExtractCommand(opts);
    });

  /** 读取待入库目录下的归属标记（extract 写入） */
}

/**
 * 读取归属标记（extract 写入）：先查目录本身，再向上最多 3 层。
 * 兼容 `--pending <规则待入库/某批次>` 这类指向子目录的用法。
 */
export function readTargetRulesetMarker(dir) {
  if (!dir) return null;
  let cur = path.resolve(dir);
  for (let depth = 0; depth < 4; depth++) {
    const p = path.join(cur, "_target_ruleset.json");
    if (fs.existsSync(p)) {
      try {
        const obj = JSON.parse(fs.readFileSync(p, "utf-8"));
        return obj.ruleset || null;
      } catch {
        return null;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function writeTargetRulesetMarker(dir, rulesetKey) {
  const p = path.join(path.resolve(dir), "_target_ruleset.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(
    p,
    `${JSON.stringify(
      {
        ruleset: rulesetKey,
        label: (RULESETS[rulesetKey] || RULESETS.general).label,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );
  return p;
}

/** --ruleset 解析失败时打印可选值并返回 null */
export function parseRulesetOrExit(raw, cmdLabel) {
  const key = resolveRuleset(raw);
  if (!key) {
    console.error(
      `--ruleset 取值无效: ${raw}（可选：通用 / 服务类 / 物品软件类，或 general / service / software）`,
    );
    process.exitCode = 1;
    return null;
  }
  return key;
}

export async function runExtractCommand(opts) {
  const rulesetKey = parseRulesetOrExit(opts.ruleset || "general");
  if (!rulesetKey) return;
  const outRoot = path.resolve(opts.outRoot || DEFAULT_PENDING_ROOT);
  const rulesRoot = path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT);
  // 现有规则索引按「本次归属」统计（通用=general/，类别=对应子目录）
  const rulesDir = rulesetDir(rulesRoot, rulesetKey);
  const { collectSourceFiles, extractRulesSources } = await import("../rules_extract.js");
  let inputs = [];
  if (opts.input) {
    const p = resolveInput(opts.input);
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
      inputs = collectSourceFiles(p);
      if (!inputs.length) {
        console.error(`目录中无规则文件（支持 docx/xlsx/xlsm/et/xls/md）: ${p}`);
        process.exitCode = 1;
        return;
      }
      console.info(`输入为文件夹：递归收集 ${inputs.length} 个规则文件`);
    } else {
      inputs = [p];
    }
  } else {
    const dir = resolveInput(opts.dir || DEFAULT_SOURCE_DIR);
    if (!fs.existsSync(dir)) {
      console.error(`原料目录不存在: ${dir}`);
      console.error("请先将规则文件（docx/xlsx/xlsm/et/xls/md）放入「规则原料/」");
      process.exitCode = 1;
      return;
    }
    inputs = collectSourceFiles(dir);
    if (!inputs.length) {
      console.error(`目录中无规则文件（支持 docx/xlsx/xlsm/et/xls/md）: ${dir}`);
      process.exitCode = 1;
      return;
    }
  }

  console.info("=".repeat(60));
  console.info("  规则原料抽取（不调模型 · 多格式 · 分批）");
  console.info(`  来源: ${inputs.length} 个文件`);
  console.info(`  产出根: ${outRoot}`);
  console.info(`  现网规则: ${rulesDir}`);
  console.info(
    `  规则归属: ${(RULESETS[rulesetKey] || RULESETS.general).label}（入库目标 ${rulesDir}）`,
  );
  console.info("=".repeat(60));

  const results = await extractRulesSources({
    inputs,
    outRoot,
    rulesDir,
    force: !!opts.force,
  });
  let newCount = 0;
  let totalBatches = 0;
  const failedResults = [];
  for (const r of results) {
    if (r.failed) {
      failedResults.push(r);
      continue;
    }
    totalBatches += r.batchCount || 0;
    const src = r.sourceRel ? `（${r.sourceRel}）` : "";
    const flag = r.skipped ? "↷" : r.empty ? "⚠" : "✓";
    console.info(
      `${flag} ${r.stem}${src} [${r.kind}] 条目 ${r.entryCount ?? 0} · 批次 ${r.batchCount ?? 0}${r.skipped ? "（未变更，跳过）" : r.empty ? "（文件无可提炼内容）" : ""}`,
    );
    if (!r.skipped) {
      newCount += 1;
      console.info(`  批次清单: ${r.batchListPath}`);
      console.info(`  原文(备查): ${r.originalPath}`);
      console.info(`  索引: ${r.indexPath}（现网 ${r.ruleCount} 条）`);
    }
  }
  if (failedResults.length) {
    console.info("-".repeat(60));
    console.info(`⚠ ${failedResults.length} 个文件提取失败（其余文件已正常产出，不受影响）：`);
    for (const f of failedResults) {
      console.info(`  ✗ ${f.stem}：${f.error}`);
      if (f.convertHint) {
        console.info("    需转换格式（自动提示）：");
        f.convertHint.steps.forEach((s, i) => console.info(`      ${i + 1}. ${s}`));
      }
    }
  }
  console.info("-".repeat(60));
  console.info(`总清单: ${path.join(outRoot, "批次总清单.md")}`);
  const markerPath = writeTargetRulesetMarker(outRoot, rulesetKey);
  console.info(
    `规则归属标记: ${markerPath}（${(RULESETS[rulesetKey] || RULESETS.general).label}；rules-check/rules-apply 默认沿用，可 --ruleset 覆盖）`,
  );
  if (opts.force) console.info("（--force：台账已刷新，全部重新提取）");
  console.info(
    `下一步: 读「批次总清单.md」→ 逐批读 批次/B0x.md 提炼为 待审_B0x.md（勿整读原文）→ 全部完成后 rules-check -p "${outRoot}"`,
  );
}

export function registerRulesCheckCommand(program) {
  program
    .command("rules-check")
    .description(
      "入库机械检查：ID/前缀、与现网及候选内部不重复 → 写出「入库检查报告.md」",
    )
    .option("-p, --pending <dir>", "规则待入库子目录（检查其中待审 .md）")
    .option("-i, --input <path>", "单个待审 Markdown（可多次；见重复传参）")
    .option("--rules-dir <path>", "语义规则根目录（含 req / req-agent）", DEFAULT_RULES_ROOT)
    .option(
      "--ruleset <归属>",
      "规则归属：通用 / 服务类 / 物品软件类（省略则沿用 extract 写入的标记，默认 general）",
    )
    .option("--out-report <path>", "报告路径（默认：待入库目录/入库检查报告.md）")
    .action(async (opts) => {
      await runRulesCheckCommand(opts);
    });
}

export async function runRulesCheckCommand(opts) {
  const rulesDir = path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT);
  let pendingDir = opts.pending ? resolveInput(opts.pending) : null;
  let inputFiles = [];
  if (opts.input) {
    const raw = opts.input;
    inputFiles = (Array.isArray(raw) ? raw : [raw]).map(resolveInput);
    if (!pendingDir && inputFiles.length) {
      pendingDir = path.dirname(inputFiles[0]);
    }
  }
  if (!pendingDir && !inputFiles.length) {
    console.error("请指定 --pending <规则待入库子目录> 或 --input <待审.md>");
    process.exitCode = 1;
    return;
  }

  // 归属：--ruleset > extract 写入的标记 > 通用
  const markedRuleset = readTargetRulesetMarker(pendingDir || path.dirname(inputFiles[0]));
  const rulesetKey = parseRulesetOrExit(opts.ruleset || markedRuleset || "general");
  if (!rulesetKey) return;
  const rulesetCfg = RULESETS[rulesetKey] || RULESETS.general;

  console.info("=".repeat(60));
  console.info("  规则入库检查（机械；不调模型；不写现网 rules）");
  console.info(`  待检: ${pendingDir || inputFiles.join(", ")}`);
  console.info(`  现网: ${rulesDir}`);
  console.info(
    `  归属: ${rulesetCfg.label}（号段 ${String(rulesetCfg.min).padStart(3, "0")}-${String(rulesetCfg.max).padStart(3, "0")}）`,
  );
  console.info("=".repeat(60));

  const { checkPendingRules } = await import("../rules_check.js");
  const result = checkPendingRules({
    pendingDir: inputFiles.length ? undefined : pendingDir,
    inputFiles: inputFiles.length ? inputFiles : undefined,
    rulesDir,
    ruleset: rulesetKey,
    outReport: opts.outReport ? path.resolve(opts.outReport) : undefined,
  });

  for (const b of result.blockers) {
    console.info(`✗ [${b.code}] ${b.message}`);
  }
  for (const w of result.warnings || []) {
    console.info(`! [${w.code}] ${w.message}`);
  }
  for (const n of result.notes) {
    console.info(`· ${n.message}`);
  }
  if (result.reportPath) {
    console.info(`报告: ${result.reportPath}`);
  }
  const warnN = (result.warnings || []).length;
  console.info(
    result.passed
      ? warnN
        ? `结果: 通过（${warnN} 条告警）`
        : "结果: 通过"
      : "结果: 未通过",
  );
  if (!result.passed) process.exitCode = 1;
}

export function registerRulesIndexCommand(program) {
  program
    .command("rules-index")
    .description("生成 rules/_index.md 短索引（分步语义审用）")
    .option("--rules-dir <path>", "语义规则根目录（含 req / req-agent）", DEFAULT_RULES_ROOT)
    .action((opts) => {
      const dir = path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT);
      const { out, index } = writeRulesIndex(dir);
      const n = Object.values(index.byPrefix).reduce((a, b) => a + b.length, 0);
      console.info(`规则索引 → ${out}（${n} 条）`);
    });
}

export function registerRulesPrepareCommand(program) {
  program
    .command("rules-prepare")
    .description(
      "步骤①机械准备：语义 extract + _latest_batch.json（不写现网；排版规则已并入 template-extract --with-layout）",
    )
    .option(
      "--semantic <path>",
      "语义规则来源（文件或文件夹；文件按类型分发，文件夹递归收集）",
      DEFAULT_SEMANTIC_XLSX,
    )
    .option("--pending-root <dir>", "规则待入库根目录", DEFAULT_PENDING_ROOT)
    .option("--rules-dir <path>", "语义规则根目录（含 req / req-agent）", DEFAULT_RULES_ROOT)
    .option("--force", "语义来源重提取（忽略提取台账）", false)
    .option(
      "--ruleset <归属>",
      "规则归属：通用 / 服务类 / 物品软件类（写入 _latest_batch.json，供 rules-apply 沿用）",
      "general",
    )
    .action(async (opts) => {
      await runRulesPrepareCommand(opts);
    });
}

export async function runRulesPrepareCommand(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot || DEFAULT_PENDING_ROOT);
  const rulesetKey = parseRulesetOrExit(opts.ruleset || "general");
  if (!rulesetKey) return;
  console.info("=".repeat(60));
  console.info("  规则入库 · 步骤①准备（不写现网）");
  console.info(`  待入库根: ${pendingRoot}`);
  console.info(
    `  规则归属: ${(RULESETS[rulesetKey] || RULESETS.general).label}`,
  );
  console.info("=".repeat(60));
  try {
    const { prepareRulesIngest } = await import("../rules_prepare.js");
    const report = await prepareRulesIngest({
      pendingRoot,
      rulesDir: path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT),
      ruleset: rulesetKey,
      semanticInput: resolveInput(opts.semantic || DEFAULT_SEMANTIC_XLSX),
      skipSemantic: false,
      forceSemantic: !!opts.force,
    });
    if (report.semantic) {
      if (report.semantic.kind === "multi") {
        console.info(`✓ 语义来源（文件夹 · ${report.semantic.fileCount} 个文件）→ ${report.semantic.outDir}`);
        for (const r of report.semantic.results) {
          console.info(
            `  ${r.skipped ? "↷" : "✓"} ${r.stem} [${r.kind}] 条目 ${r.entries} · 批次 ${r.batches}`,
          );
        }
        console.info("  总清单: 批次总清单.md（逐批提炼，勿整读原文）");
      } else {
        console.info(`✓ 语义原文 → ${report.semantic.outDir}`);
        console.info(
          `  条目 ${report.semantic.entryCount ?? 0} · 批次 ${report.semantic.batchCount ?? 0} · ${report.semantic.originalPath}`,
        );
      }
    }
    for (const s of report.skipped) console.info(`· ${s}`);
    console.info(`批次: ${report.batchPath}`);
    if (report.semantic) {
      console.info(
        "语义下一步: AI 提炼待审 md → npm run rules-check → 确认后 rules-apply",
      );
    }
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
}

export function registerRulesApplyCommand(program) {
  program
    .command("rules-apply")
    .description(
      "步骤②确认入库：待审→rules/<归属>/；刷新 _index.md（排版规则由 template-extract --with-layout 生成，不经此命令）",
    )
    .option("--pending-root <dir>", "规则待入库根（读 _latest_batch.json）", DEFAULT_PENDING_ROOT)
    .option("-p, --pending <dir>", "语义待审目录（覆盖批次指针）")
    .option("--rules-dir <path>", "语义规则根目录（含 req / req-agent）", DEFAULT_RULES_ROOT)
    .option(
      "--ruleset <归属>",
      "规则归属：通用 / 服务类 / 物品软件类（省略则沿用 extract 标记或批次记录，默认 general）",
    )
    .action(async (opts) => {
      await runRulesApplyCommand(opts);
    });
}

export async function runRulesApplyCommand(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot || DEFAULT_PENDING_ROOT);
  const marked =
    readTargetRulesetMarker(opts.pending ? resolveInput(opts.pending) : pendingRoot) ||
    readTargetRulesetMarker(pendingRoot);
  const rulesetKey = parseRulesetOrExit(opts.ruleset || marked || "general");
  if (!rulesetKey) return;
  const rulesetCfg = RULESETS[rulesetKey] || RULESETS.general;

  console.info("=".repeat(60));
  console.info("  规则入库 · 步骤②确认写入现网");
  console.info(`  待审目录: ${opts.pending ? resolveInput(opts.pending) : pendingRoot}`);
  console.info(
    `  规则归属: ${rulesetCfg.label} → ${rulesetDir(path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT), rulesetKey)}`,
  );
  console.info("=".repeat(60));

  const { applyPendingRules } = await import("../rules_apply.js");
  const result = applyPendingRules({
    pendingRoot,
    pendingDir: opts.pending ? resolveInput(opts.pending) : null,
    rulesDir: path.resolve(opts.rulesDir || DEFAULT_RULES_ROOT),
    skipSemantic: false,
    ruleset: rulesetKey,
  });

  if (result.semantic.skipped && result.semantic.reason) {
    console.info(`语义: 跳过 — ${result.semantic.reason}`);
  } else if (!result.semantic.skipped) {
    if (result.semantic.check) {
      const c = result.semantic.check;
      console.info(
        `语义检查: ${c.passed ? "通过" : "未通过"}（阻断 ${c.blockers}，告警 ${c.warnings}）`,
      );
      if (c.reportPath) console.info(`  报告: ${c.reportPath}`);
    }
    if (result.semantic.applied) {
      for (const a of result.semantic.appended) {
        console.info(`✓ 追加 ${a.id} → ${a.file}（来自 ${a.from}）`);
      }
      for (const id of result.semantic.skippedExisting) {
        console.info(`· 已存在跳过: ${id}`);
      }
      if (result.semantic.reason) console.info(`语义: ${result.semantic.reason}`);
    } else if (result.semantic.reason) {
      console.info(`✗ 语义未写入: ${result.semantic.reason}`);
      process.exitCode = 1;
    }
  }

  if (result.indexPath) {
    console.info(`索引: ${result.indexPath}（${result.ruleCount} 条）`);
  }

  if (result.semantic.applied && !process.exitCode) {
    console.info("完成: 现网已更新；下一篇 A 审稿将使用新规则。");
  }
}
