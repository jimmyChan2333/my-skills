import fs from "node:fs";
import path from "node:path";
import { dedupeIssues } from "../audit/issue_ops.js";
import { normalizeReport, computeReqVerdict } from "../report/report_normalize.js";
import { resolveProfile } from "../profile.js";
import { appendEvent, buildAuditStatus } from "../review_ledger.js";
import {
  PACKAGE_ROOT,
  DEFAULT_CACHE_ROOT,
  DEFAULT_RULES,
  readLayoutConfigEnabled,
  resolveInput,
  ensureDir,
  writeJson,
  writeText,
  safeStem,
  stemFromPath,
  resolveReportDir,
  snapshotCoreArtifacts,
  writeWorkspaceReadme,
  loadRulesForProfile,
  assertCacheProfileBinding,
} from "./context.js";

export async function runReportCommand(opts) {
  const phaseStartedAt = new Date();
  let cacheDir = opts.cacheDir ? path.resolve(opts.cacheDir) : null;
  let stem = opts.stem ? safeStem(opts.stem) : null;

  if (!cacheDir && opts.input) {
    const input = resolveInput(opts.input);
    stem = stemFromPath(input);
    cacheDir = path.join(DEFAULT_CACHE_ROOT, stem);
  }
  if (!cacheDir && stem) {
    cacheDir = path.join(DEFAULT_CACHE_ROOT, stem);
  }
  if (!cacheDir) {
    throw new Error("请指定 --cache-dir，或 --stem / --input 以定位缓存目录");
  }

  const dataPath = path.join(cacheDir, "报告数据.json");
  if (!fs.existsSync(dataPath)) {
    throw new Error(`未找到报告数据：${dataPath}`);
  }

  const raw = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
  try {
    assertCacheProfileBinding(raw, opts.profile);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const coverage = buildAuditStatus(cacheDir, {
    infer: false,
    revision: opts.revision ? String(opts.revision) : null,
    packageRoot: PACKAGE_ROOT,
  });
  const coverageIssue =
    coverage.mode !== "ledger" || coverage.pending > 0 || coverage.unknown > 0;
  if (coverageIssue) {
    const detail =
      coverage.mode !== "ledger"
        ? "未找到审查台账，无法确认覆盖"
        : `块级轮次待审 ${coverage.pending} 块，未知/待确认 ${coverage.unknown} 块`;
    console.warn(`! 覆盖检查：${detail}`);
    if (opts.strictCoverage) {
      console.error("✗ --strict-coverage：存在待审/未知块，已终止报告生成。");
      console.error("  继续请先补齐审查，或改用 --partial --reason \"<原因>\" 生成部分报告。");
      process.exitCode = 2;
      return;
    }
    if (opts.partial) {
      console.warn(`! 部分报告：${opts.reason || "未提供原因（建议补 --reason）"}`);
    }
  }
  const rulesDir = path.resolve(opts.rulesDir || DEFAULT_RULES);
  // 与 audit 相同的规则合并逻辑：通用 + 类别专属（回填规则描述需一致）
  const layoutCfg = readLayoutConfigEnabled();
  const profileName =
    (opts.profile && String(opts.profile).trim()) ||
    layoutCfg.defaultProfile ||
    null;
  const profile = resolveProfile(PACKAGE_ROOT, profileName);
  const rulesById = Object.fromEntries(
    loadRulesForProfile(profile, rulesDir).map(
      (r) => [r.id, r],
    ),
  );
  const warnings = [];
  let sentenceIds = null;
  const manifestPath = path.join(cacheDir, "切块清单.json");
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      sentenceIds = new Set(
        (manifest || []).flatMap((c) => {
          if (Array.isArray(c.auditable_sentence_ids)) {
            return c.auditable_sentence_ids;
          }
          // 兼容旧缓存：早期切块清单未写 auditable_sentence_ids
          return (c.auditable_sentences || []).map((s) => s.id);
        }),
      );
    } catch {
      warnings.push("切块清单.json 无法解析，跳过句子校验");
    }
  }
  raw.issues = dedupeIssues(raw.issues || []);
  for (const issue of raw.issues) {
    const rid = String(issue.rule_id || "");
    if (rid && !/^LAYOUT_/.test(rid) && !/^BUILTIN_/.test(rid) && !rulesById[rid]) {
      warnings.push(`未知规则：${rid}`);
    }
    if (issue.sentence_id && sentenceIds && !sentenceIds.has(issue.sentence_id)) {
      warnings.push(`未知句子：${issue.sentence_id}`);
    }
    if (!issue.dimension) warnings.push(`缺少维度：${rid || issue.sentence_id || "(未知)"}`);
  }
  const report = normalizeReport(raw, rulesById);
  if (warnings.length) report.validation_warnings = warnings;
  // 修订对照（T9）：状态计数 + 台账摘要 + 待人工确认清单
  if (opts.revision) {
    const counts = { fixed: 0, pending_fix: 0, persist: 0, open: 0, waived: 0 };
    for (const it of report.issues || []) {
      const s = String(it.status || "open");
      if (counts[s] != null) counts[s] += 1;
    }
    const pending = (report.issues || [])
      .filter((it) => it.status === "pending_fix")
      .map((it) => ({
        rule_id: it.rule_id,
        sentence_id: it.sentence_id,
        original: String(it.original || "").slice(0, 80),
        reason: it.reason,
      }));
    let ledgerSummary = null;
    const ledgerPath = path.join(cacheDir, "修订", "台账.jsonl");
    if (fs.existsSync(ledgerPath)) {
      for (const line of fs.readFileSync(ledgerPath, "utf-8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e.summary && (!opts.revision || e.version === opts.revision)) {
            ledgerSummary = e;
          }
        } catch {
          /* 台账行损坏跳过 */
        }
      }
    }
    report.revision_block = {
      revision: opts.revision,
      ...counts,
      ledger: ledgerSummary,
      pending,
    };
  }
  // 回写归一化后的报告数据，并按模板重渲工作稿（限制结构漂移）
  writeJson(dataPath, report);
  const { renderUnifiedAuditMarkdown, writeFinalReports } = await import(
    "../report/audit_report.js"
  );
  writeText(
    path.join(cacheDir, "工作稿.md"),
    renderUnifiedAuditMarkdown(report),
  );

  stem = stem || stemFromPath(report.source_file || cacheDir);
  const reportDir = ensureDir(resolveReportDir(opts, stem));

  // 评分卡计算（--rubric）：挂到 report 对象，供 docx 开篇"质量评分卡"节内嵌（不再产出独立评分卡文件）
  if (opts.rubric) {
    try {
      const { computeRubric } = await import("../report/rubric.js");
      report.rubric = computeRubric(report);
    } catch (err) {
      console.warn(`! 评分卡计算失败：${err.message}`);
    }
  }

  const { docxPath, xlsxPath } = await writeFinalReports(report, reportDir, {
    revision: opts.revision || null,
    cacheDir,
  });
  if (opts.rubric) {
    const rb = report.rubric;
    if (rb) console.info(`  评分卡: 已内嵌报告开篇（总评 ${rb.overall} · 缺失 ${rb.brokenCount} · 薄弱 ${rb.thinCount} · 充分 ${rb.adequateCount}）`);
  }
  let briefingFile = null;
  if (opts.briefing) {
    try {
      const { writeBriefingDocx } = await import("../report/briefing.js");
      const bf = await writeBriefingDocx(report, reportDir, { revision: opts.revision || null });
      briefingFile = bf.file || null;
      console.info(`  评审会简报: ${bf.file}（未解决 ${bf.total} 条，严重 ${bf.severe}）`);
    } catch (err) {
      console.warn(`! 简报生成失败：${err.message}`);
    }
  }
  // 审查收尾（阶段③）：报告状态 / 输出时间 / 核心摘要，随报告事件一并留痕
  const phaseFinishedAt = new Date();
  const outputFiles = [docxPath, xlsxPath, briefingFile]
    .filter(Boolean)
    .map((p) => {
      const full = path.isAbsolute(p) ? p : path.join(reportDir, p);
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {
        /* 文件缺失时保留 null，供台账体检发现 */
      }
      return {
        file: path.basename(full),
        path: full,
        exists: Boolean(st),
        bytes: st ? st.size : null,
        mtime: st ? new Date(st.mtimeMs).toISOString() : null,
      };
    });
  const statusCounts = { open: 0, pending_fix: 0, fixed: 0, persist: 0, waived: 0 };
  for (const it of report.issues || []) {
    const s = String(it.status || "open");
    if (statusCounts[s] != null) statusCounts[s] += 1;
  }
  const rb = report.rubric || null;
  const reportSummary = {
    issue_count: report.issue_count ?? (report.issues || []).length,
    severity_stats: report.severity_stats || null,
    issue_stats: report.issue_stats || null,
    status_counts: statusCounts,
    conclusion: computeReqVerdict(report),
    rubric: rb
      ? {
          overall: rb.overall || null,
          overallText: rb.overallText || null,
          thin: rb.thinCount ?? null,
          broken: rb.brokenCount ?? null,
          adequate: rb.adequateCount ?? null,
        }
      : null,
    profile: report.profile || null,
    revision: opts.revision || null,
    partial: Boolean(opts.partial),
  };
  try {
    await appendEvent(cacheDir, {
      action: "report",
      revision: opts.revision || null,
      outputs: outputFiles.map((o) => o.file),
      output_paths: outputFiles.map((o) => o.path),
      report_dir: reportDir,
      issue_count: report.issue_count ?? (report.issues || []).length,
      coverage: {
        mode: coverage.mode,
        pending: coverage.pending,
        unknown: coverage.unknown,
      },
      partial: Boolean(opts.partial),
      partial_reason: opts.reason || "",
      phase: {
        id: "wrapup",
        label: "审查收尾",
        started_at: phaseStartedAt.toISOString(),
        finished_at: phaseFinishedAt.toISOString(),
        duration_min:
          Math.round(((phaseFinishedAt - phaseStartedAt) / 60000) * 10) / 10,
      },
      report: {
        status: "generated",
        generated_at: phaseFinishedAt.toISOString(),
        report_dir: reportDir,
        outputs: outputFiles,
        summary: reportSummary,
      },
    });
  } catch (err) {
    console.warn(`! 台账写入失败：${err.message}`);
  }
  // 核心数据归集（T16a）：report 节点只归基础数据（报告数据/JSONL/进度）；修订/ 档案由 RB 三节点归集
  const snapN = snapshotCoreArtifacts(reportDir, cacheDir, { revision: opts.revision || null });
  writeWorkspaceReadme(cacheDir);
  if (snapN) console.info(`  归集: ${snapN} 项核心业务数据 → ${path.join(reportDir, "过程数据")}`);
  console.info("=".repeat(60));
  console.info("  终稿已生成（供审查人员）");
  console.info(`  工作区: ${cacheDir}（临时运算数据，可安全清理；说明见其中 README.txt）`);
  console.info(`  报告目录: ${reportDir}（成品 + 过程数据，按版次归集）`);
  console.info(`  工作稿已按模板重渲: ${path.join(cacheDir, "工作稿.md")}`);
  console.info(`  Docx: ${docxPath}`);
  console.info(`  Excel: ${xlsxPath}`);
  console.info(
    `  问题 ${report.issue_count ?? (report.issues || []).length} 条（审查结论与评分卡见报告开篇）`,
  );
  console.info("=".repeat(60));
  // report 链路结束：释放 zip/buffer 缓存与解压预算计数
  const { clearZipCache } = await import("../parse/safe_zip.js");
  clearZipCache();
}

export function registerReportCommand(program) {
  program
    .command("report")
    .description("从缓存「报告数据.json」生成终稿 docx + xlsx →「审核结果/<文档名>/」")
    .option("-c, --cache-dir <dir>", "缓存目录（含报告数据.json）")
    .option("-i, --input <path>", "方案路径（用于推断 缓存/<文档名>）")
    .option("-p, --profile <name>", "类别档案名（与 audit 保持一致，用于回填分类规则描述）")
    .option("--stem <name>", "文档名（无扩展名），用于推断缓存/报告目录")
    .option(
      "--report-dir <dir>",
      "终稿输出目录（默认：仓库「审核结果/<文档名>」）",
    )
    .option("--rules-dir <path>", "现网规则目录（用于回填规则描述）", DEFAULT_RULES)
    .option("--revision <name>", "版次号（输出修订对照，文件名带版次，如 v2）")
    .option(
      "--strict-coverage",
      "有待审/未知块时退出码 2，不生成报告（质量门禁用）",
      false,
    )
    .option("--partial", "允许生成部分报告（建议同时提供 --reason）", false)
    .option("--reason <text>", "部分报告原因（写入台账）")
    .option("--rubric", "生成八维质量评分卡（HTML+MD，档位口径沿用 bmad-prd）")
    .option("--briefing", "生成评审会简报（按角色问题清单 + 60 分钟议程）")
    .action(async (opts) => {
      await runReportCommand(opts);
    });
}
