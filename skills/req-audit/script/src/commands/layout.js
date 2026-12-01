import path from "node:path";
import { DEFAULT_CACHE_ROOT, resolveInput } from "./context.js";

export function registerLayoutCheckCommand(program) {
  program
    .command("layout-check")
    .description(
      "（内部/调试）仅重跑排版；正式审查请用 audit（已内置①排版→后续流程）",
    )
    .requiredOption("-i, --input <path>", "Word 方案（一期：.docx）")
    .requiredOption(
      "-r, --ruleset <path>",
      "排版规则集 JSON（profiles/<类>/ruleset.*.json）",
    )
    .option(
      "-o, --out-dir <dir>",
      "报告输出目录（默认：缓存/<文档名>/）",
    )
    .option("--sample-limit <n>", "每个角色最多报告条数", "8")
    .action(async (opts) => {
      await runLayoutCheckCommand(opts);
    });
}

export async function runLayoutCheckCommand(opts) {
  const input = resolveInput(opts.input);
  const ruleset = path.resolve(opts.ruleset);
  const stem = path.basename(input, path.extname(input));
  const outDir = opts.outDir
    ? path.resolve(opts.outDir)
    : path.join(DEFAULT_CACHE_ROOT, stem);

  console.info("=".repeat(60));
  console.info("  排版扫描（程序对比；不调模型）");
  console.info(`  方案: ${input}`);
  console.info(`  规则集: ${ruleset}`);
  console.info(`  输出: ${outDir}`);
  console.info("=".repeat(60));

  try {
    const { runLayoutCheck } = await import("../layout_check.js");
    const result = await runLayoutCheck({
      input,
      rulesetPath: ruleset,
      outDir,
      sampleLimit: Number(opts.sampleLimit) || 8,
    });
    console.info(`问题数: ${result.issues.length}`);
    console.info(`报告: ${result.reportPath}`);
    console.info(result.passed ? "结果: 通过" : "结果: 存在版式差异");
    if (!result.passed && result.ruleset?.status !== "draft") {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
}
