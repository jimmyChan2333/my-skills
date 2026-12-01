/**
 * 步骤①机械准备：语义规则来源 → extract（不写现网）。
 * 写 _latest_batch.json。AI 提炼与 rules-check 仍由 Skill Agent 完成。
 * 排版规则不经此流程：由 template-extract --with-layout 从模板生成。
 */
import fs from "node:fs";
import path from "node:path";
import {
  extractRulesSource,
  extractRulesSources,
  collectSourceFiles,
} from "./rules_extract.js";
import { writeLatestBatch } from "./rules_batch.js";

function existsFile(p) {
  return p && fs.existsSync(p) && fs.statSync(p).isFile();
}

/**
 * @param {{
 *   pendingRoot: string,
 *   rulesDir: string,
 *   semanticInput?: string|null,
 *   skipSemantic?: boolean,
 *   forceSemantic?: boolean,
 *   ruleset?: string|null,
 * }} opts
 */
export async function prepareRulesIngest(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot);
  const rulesDir = path.resolve(opts.rulesDir);
  fs.mkdirSync(pendingRoot, { recursive: true });

  const report = {
    semantic: null,
    batchPath: null,
    skipped: [],
  };

  let semanticPendingDir = null;
  if (opts.skipSemantic) {
    report.skipped.push("已跳过语义支路");
  } else if (opts.semanticInput && fs.existsSync(path.resolve(opts.semanticInput)) && fs.statSync(path.resolve(opts.semanticInput)).isDirectory()) {
    // 语义输入为文件夹：递归收集全部规则文件，逐个提取
    const files = collectSourceFiles(opts.semanticInput);
    if (!files.length) {
      report.skipped.push(`语义目录中无规则文件: ${opts.semanticInput}`);
    } else {
      const results = await extractRulesSources({
        inputs: files,
        outRoot: pendingRoot,
        rulesDir,
        force: !!opts.forceSemantic,
      });
      semanticPendingDir = pendingRoot; // 多来源：确认入库时在产出根递归收集 待审
      report.semantic = {
        source: opts.semanticInput,
        kind: "multi",
        fileCount: files.length,
        outDir: pendingRoot,
        results: results.map((r) => ({
          stem: r.stem,
          kind: r.kind,
          entries: r.entryCount,
          batches: r.batchCount,
          skipped: !!r.skipped,
        })),
      };
    }
  } else if (existsFile(opts.semanticInput)) {
    const r = await extractRulesSource({
      input: opts.semanticInput,
      outRoot: pendingRoot,
      rulesDir,
      force: !!opts.forceSemantic,
    });
    semanticPendingDir = r.outDir;
    report.semantic = {
      source: opts.semanticInput,
      outDir: r.outDir,
      kind: r.kind,
      rowCount: r.rowCount,
      entryCount: r.entryCount,
      batchCount: r.batchCount,
      originalPath: r.originalPath,
      indexPath: r.indexPath,
    };
  } else if (opts.semanticInput) {
    report.skipped.push(`语义表不存在: ${opts.semanticInput}`);
  } else {
    report.skipped.push("未指定语义规则收集表，跳过语义支路");
  }

  if (!semanticPendingDir) {
    throw new Error("语义原料不可用，无法准备入库批次");
  }

  const { path: batchPath, batch } = writeLatestBatch(pendingRoot, {
    semanticPendingDir,
    semanticSource: opts.semanticInput || null,
    ruleset: opts.ruleset || "general",
  });
  report.batchPath = batchPath;
  report.batch = batch;
  return report;
}
