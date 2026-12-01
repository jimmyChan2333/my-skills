/**
 * 步骤①机械准备：
 * - 语义：Excel → extract（不写现网）
 * - 排版：样例 Word（可选）→ 可编辑收集表 xlsx → 预览 JSON（不写现网）
 * 写 _latest_batch.json。AI 提炼与 rules-check 仍由 Skill Agent 完成。
 */
import fs from "node:fs";
import path from "node:path";
import { extractRulesSource } from "./rules_extract.js";
import {
  buildLayoutRulesetFromExcel,
  writeLayoutPreviewSummary,
} from "./layout_from_excel.js";
import { writeLayoutExcelFromSample } from "./layout_from_sample.js";
import {
  defaultLayoutPreviewDir,
  writeLatestBatch,
} from "./rules_batch.js";

function existsFile(p) {
  return p && fs.existsSync(p) && fs.statSync(p).isFile();
}

/**
 * @param {{
 *   pendingRoot: string,
 *   rulesDir: string,
 *   semanticInput?: string|null,
 *   layoutInput?: string|null,
 *   layoutSample?: string|null,
 *   skipSemantic?: boolean,
 *   skipLayout?: boolean,
 *   skipLayoutSample?: boolean,
 *   layoutStatus?: string,
 * }} opts
 */
export async function prepareRulesIngest(opts) {
  const pendingRoot = path.resolve(opts.pendingRoot);
  const rulesDir = path.resolve(opts.rulesDir);
  fs.mkdirSync(pendingRoot, { recursive: true });

  const report = {
    semantic: null,
    layout: null,
    batchPath: null,
    skipped: [],
  };

  let semanticPendingDir = null;
  if (opts.skipSemantic) {
    report.skipped.push("已跳过语义支路（--skip-semantic）");
  } else if (existsFile(opts.semanticInput)) {
    const r = await extractRulesSource({
      input: opts.semanticInput,
      outRoot: pendingRoot,
      rulesDir,
    });
    semanticPendingDir = r.outDir;
    report.semantic = {
      source: opts.semanticInput,
      outDir: r.outDir,
      kind: r.kind,
      rowCount: r.rowCount,
      originalPath: r.originalPath,
      indexPath: r.indexPath,
    };
  } else if (opts.semanticInput) {
    report.skipped.push(`语义表不存在: ${opts.semanticInput}`);
  } else {
    report.skipped.push("未指定语义规则收集表，跳过语义支路");
  }

  let layoutPreviewDir = null;
  let layoutExcelPath = opts.layoutInput || null;
  let sampleResult = null;

  if (opts.skipLayout) {
    report.skipped.push("已跳过排版支路（--skip-layout）");
  } else {
    const useSample =
      !opts.skipLayoutSample && existsFile(opts.layoutSample);

    if (useSample) {
      if (!layoutExcelPath) {
        throw new Error("有排版样例时须指定 layout Excel 输出路径（--layout）");
      }
      sampleResult = await writeLayoutExcelFromSample({
        input: opts.layoutSample,
        outExcel: layoutExcelPath,
      });
    } else if (opts.layoutSample && !opts.skipLayoutSample) {
      report.skipped.push(`排版样例不存在: ${opts.layoutSample}`);
    }

    if (existsFile(layoutExcelPath)) {
      layoutPreviewDir = defaultLayoutPreviewDir(pendingRoot);
      const built = await buildLayoutRulesetFromExcel({
        input: layoutExcelPath,
        outPath: layoutPreviewDir,
        status: opts.layoutStatus || "draft",
      });
      const summaryPath = writeLayoutPreviewSummary(
        layoutPreviewDir,
        built,
        layoutExcelPath,
        {
          samplePath: sampleResult?.sourceSample || null,
          fromSample: !!sampleResult,
        },
      );
      // 同步一份可编辑表到预览目录，便于核对
      try {
        const copyTo = path.join(
          layoutPreviewDir,
          path.basename(layoutExcelPath),
        );
        fs.copyFileSync(layoutExcelPath, copyTo);
      } catch (err) {
        console.warn(`[msa] 排版 Excel 复制到预览目录失败：${err.message}`);
      }
      report.layout = {
        source: layoutExcelPath,
        sample: sampleResult?.sourceSample || null,
        fromSample: !!sampleResult,
        outDir: layoutPreviewDir,
        written: built.written,
        summaryPath,
        excelPath: layoutExcelPath,
      };
    } else if (layoutExcelPath) {
      report.skipped.push(`排版收集表不存在: ${layoutExcelPath}`);
    } else {
      report.skipped.push("未指定排版样例或收集表，跳过排版支路");
    }
  }

  if (!semanticPendingDir && !layoutPreviewDir) {
    throw new Error("语义与排版原料均不可用，无法准备入库批次");
  }

  const { path: batchPath, batch } = writeLatestBatch(pendingRoot, {
    semanticPendingDir,
    layoutPreviewDir,
    semanticSource: opts.semanticInput || null,
    layoutSource: layoutExcelPath || null,
    layoutSampleSource: sampleResult?.sourceSample || opts.layoutSample || null,
  });
  report.batchPath = batchPath;
  report.batch = batch;
  return report;
}
