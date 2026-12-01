import fs from "node:fs";
import path from "node:path";
import {
  appendEvent,
  withCacheLock,
  inspectLedger,
  rewriteLedgerWithoutCorruptLines,
  compactLedger,
  buildAuditStatus,
  configSnapshot,
  loadManifest,
  resolveBlocks,
  findFoundChunks,
} from "../review_ledger.js";
import { PACKAGE_ROOT, appendRejectedBatchLog, isCrossRoundLabel, inferRoundFromInputs, deriveReportRootForCache } from "./context.js";
import { parseIssuesJsonl, resolveIssuesCacheDir } from "./issues_io.js";

export function registerAuditMarkCommand(program) {
  program
    .command("audit-mark")
    .description("登记“已审但零问题”的批次（只写台账，不写 报告数据.json）")
    .requiredOption("-c, --cache-dir <dir>", "缓存目录（含 切块清单.json）")
    .requiredOption("--round <label>", "轮次标签（如 2、3、4b）")
    .requiredOption("--batch <id>", "批次 ID（如 R2_B03）")
    .requiredOption("--blocks <list>", "本批实际审过的块（如 块_025,块_026）")
    .option("--result <state>", "clean|reviewed（当前仅 clean）", "clean")
    .action(async (opts) => {
      await runAuditMarkCommand(opts);
    });
}

export function registerAuditStatusCommand(program) {
  program
    .command("audit-status")
    .description("查看断点续审进度（默认只读；--build-index 写派生索引；不调模型）")
    .option("-c, --cache-dir <dir>", "缓存目录")
    .option("--stem <name>", "文档名（与 --cache-dir 二选一）")
    .option("--json", "输出结构化 JSON", false)
    .option("--infer", "无台账时从 issues JSONL 反推（低置信度）", false)
    .option(
      "--build-index",
      "推断模式下写入/刷新 审查推断索引.json（默认只读不写）",
      false,
    )
    .option("--revision <vN>", "按修订版次查看覆盖（仅 changed_blocks）")
    .option("--full", "显示全流程逐步时间线与耗时台账（默认只看阶段摘要）", false)
    .option("--strict", "有待审/未知或非台账模式时退出码 2", false)
    .action((opts) => {
      runAuditStatusCommand(opts);
    });
}

export function registerAuditRepairCommand(program) {
  program
    .command("audit-repair")
    .description("修复台账：从 issues JSONL 反推补记缺失批次，可选清理损坏行（先备份）")
    .requiredOption("-c, --cache-dir <dir>", "缓存目录（含 切块清单.json / issues_*.jsonl）")
    .option("--dry-run", "只体检与预演，不写台账、不改文件", false)
    .option("--fix-lines", "清理台账损坏行（先备份为 .bak-时间戳，再原子重写）", false)
    .option("--compact", "轮转压缩台账：归档旧事件并按轮次/版次折叠为快照", false)
    .option("--keep <n>", "压缩时保留最近 N 条覆盖事件", "200")
    .option("--json", "输出结构化 JSON", false)
    .action(async (opts) => {
      await runAuditRepairCommand(opts);
    });
}

/** 登记零问题批次：只写台账，不写 报告数据.json */
export async function runAuditMarkCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error("参数错误：请指定 --cache-dir，或 --stem <文档名>。");
    process.exitCode = 1;
    return;
  }
  const result = String(opts.result || "clean").trim();
  if (result !== "clean") {
    console.error("参数错误：audit-mark 目前只支持 --result clean。");
    process.exitCode = 1;
    return;
  }
  const manifest = loadManifest(cacheDir);
  if (manifest.error) {
    console.error(`✗ ${manifest.error}`);
    process.exitCode = 1;
    return;
  }
  const resolved = resolveBlocks(manifest, opts.blocks);
  if (resolved.errors.length) {
    for (const e of resolved.errors) console.error(`✗ --blocks ${e}`);
    process.exitCode = 1;
    return;
  }
  if (!resolved.blocks.length) {
    console.error("参数错误：--blocks 至少要指定一个块。");
    process.exitCode = 1;
    return;
  }
  const maxChunks = configSnapshot(cacheDir, PACKAGE_ROOT).maxChunks;
  if (!isCrossRoundLabel(opts.round) && resolved.blocks.length > maxChunks) {
    console.error(
      `✗ --blocks 声明 ${resolved.blocks.length} 块，超过当前上限 ${maxChunks}；请拆批，或按跨块轮（1/4b）登记。`,
    );
    process.exitCode = 1;
    return;
  }
  let total = 0;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(cacheDir, "报告数据.json"), "utf-8"));
    total = Array.isArray(d.issues) ? d.issues.length : 0;
  } catch {
    /* 报告数据缺失不阻塞台账登记 */
  }
  try {
    await withCacheLock(cacheDir, async () => {
      await appendEvent(
        cacheDir,
        {
          action: "audit_mark",
          round: String(opts.round),
          batch: String(opts.batch),
          inputs: [],
          reviewed_blocks: resolved.blocks.map((b) => b.chunk_id),
          reviewed_block_labels: resolved.blocks.map((b) => b.label),
          found_chunks: [],
          added: 0,
          duplicates: 0,
          total,
          config: configSnapshot(cacheDir, PACKAGE_ROOT),
          mode: "clean",
        },
        { locked: true },
      );
    });
  } catch (err) {
    console.error(`✗ 台账写入失败：${err.message}`);
    appendRejectedBatchLog(cacheDir, {
      action: "ledger_append_failed",
      source: "audit-mark",
      round: String(opts.round),
      batch: String(opts.batch),
      inputs: [],
      reviewed_blocks: resolved.blocks.map((b) => b.chunk_id),
      error: err.message,
    });
    console.error(
      `  可排除故障后重跑 audit-mark，或运行 pda.cmd audit-repair --cache-dir "${cacheDir}" 反推补记。`,
    );
    process.exitCode = 1;
    return;
  }
  console.info(
    `已登记零问题批次：轮${opts.round} · ${opts.batch} · ${resolved.blocks.length} 块（未写报告数据）`,
  );
}

function fmtTs(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtMin(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  if (v <= 0) return "不足 1 分钟";
  return `${Math.round(v)} 分钟`;
}

const PHASE_STATUS_TEXT = {
  not_started: "未开始",
  in_progress: "进行中",
  complete: "已完成",
  partial: "部分完成",
  pending_confirmation: "待确认",
};

function printJournal(status, full) {
  const j = status.journal;
  if (!j) return;
  console.info("  核心信息台账（阶段 / 耗时）:");
  for (const p of j.phases) {
    const period =
      p.started_at || p.finished_at
        ? ` · ${fmtTs(p.started_at)}${p.finished_at && p.finished_at !== p.started_at ? ` → ${fmtTs(p.finished_at)}` : ""}`
        : "";
    console.info(
      `    ${p.label}: ${PHASE_STATUS_TEXT[p.status] || p.status}${period} · 耗时 ${fmtMin(p.duration_min)}${p.event_count ? ` · ${p.event_count} 条记录` : ""}`,
    );
  }
  const c = j.calibration;
  if (c?.data) {
    const d = c.data;
    const doc = d.data_sources?.document || {};
    const attN = d.data_sources?.attachment_count;
    const chunks = d.data_sources?.chunks || {};
    const sentences = d.data_sources?.sentences;
    console.info(
      `      数据源${c.source === "ledger" ? "" : "（推断）"}: ${doc.name || "—"}${doc.doc_hash ? `（${String(doc.doc_hash).slice(0, 8)}）` : ""}` +
        `${attN != null ? ` · 附件 ${attN} 个` : ""}${chunks.total != null ? ` · ${chunks.total} 块` : ""}${sentences != null ? ` / ${sentences} 句` : ""}`,
    );
    const r = d.rules || {};
    console.info(
      `      审查规则: ${r.profile?.name || "—"}${r.total_rule_count != null ? ` · ${r.total_rule_count} 条` : ""}${r.rule_version ? ` · 版本 ${String(r.rule_version).slice(0, 8)}` : ""}`,
    );
    const s = d.standards || {};
    console.info(
      `      校验标准: maxChunks=${s.max_chunks ?? "—"} · maxParallel=${s.max_parallel ?? "—"} · 轮次计划 ${s.review_plan?.source || "—"}${Array.isArray(s.review_plan?.rounds) ? `（${s.review_plan.rounds.length} 轮）` : ""}`,
    );
    if (c.source !== "ledger") {
      console.info("      注: 旧台账无校准快照，以上基准由报告数据推断（低置信度）");
    }
  }
  const e = j.execution;
  console.info(
    `    执行进度: ${e.reviewed_blocks}/${e.total_blocks} 块（${e.reviewed_rate}%） · 问题 ${e.issue_total} 条 · 待审 ${e.pending}${e.unknown ? ` / 待确认 ${e.unknown}` : ""}`,
  );
  if (e.last_batch) {
    const b = e.last_batch;
    console.info(
      `      最近批次: ${b.revision ? `修订 ${b.revision}` : `轮${b.round ?? "?"}`} · ${b.batch || "—"} · ${b.blocks.slice(0, 6).join("/") || "—"}${b.blocks.length > 6 ? "…" : ""}${b.added != null ? ` · 新增 ${b.added} 条` : ""}${b.total != null ? ` · 累计 ${b.total}` : ""} · 耗时 ${fmtMin(b.gap_min)}`,
    );
  }
  if (e.current) {
    console.info(`      当前进度: ${e.current.text || e.current.batch || "—"}`);
  }
  const sections = (e.sections || []).filter((s) => s.total > 0).slice(0, 6);
  if (sections.length) {
    console.info(
      `      板块覆盖: ${sections.map((s) => `${s.section} ${s.reviewed}/${s.total}`).join(" · ")}`,
    );
  }
  const w = j.wrapup;
  console.info(
    `    报告状态: ${
      w.report_status === "generated"
        ? "已生成"
        : w.report_status === "partial"
          ? "已生成（部分覆盖）"
          : w.report_status === "outputs_missing"
            ? "已记录但产出物缺失"
            : "未生成"
    }${w.generated_at ? ` · ${fmtTs(w.generated_at)}` : ""}${w.report_count ? ` · 共 ${w.report_count} 次` : ""}`,
  );
  if (w.summary) {
    const sev = w.summary.severity_stats || {};
    const conclusion = w.summary.conclusion?.text
      ? ` · 结论 ${w.summary.conclusion.text}`
      : "";
    const rubric = w.summary.rubric?.overall ? ` · 评分 ${w.summary.rubric.overall}` : "";
    console.info(
      `      核心摘要: 问题 ${w.summary.issue_count ?? "—"} 条（严重 ${sev.严重 ?? 0} / 一般 ${sev.一般 ?? 0}）${conclusion}${rubric}`,
    );
  }
  const outputs = (w.outputs || []).filter((o) => o);
  if (outputs.length) {
    console.info(
      `      产出物: ${outputs.map((o) => `${o.file}${o.exists ? "" : "（缺失）"}`).join(" · ")}`,
    );
  }
  if (w.annotate?.output) {
    console.info(
      `      标注副本: ${w.annotate.output.file}${w.annotate.output.exists ? "" : "（缺失）"}${w.annotate.at ? ` · ${fmtTs(w.annotate.at)}` : ""}`,
    );
  }
  if (j.integrity?.gaps?.length) {
    for (const g of j.integrity.gaps.slice(0, 6)) console.warn(`  ! 台账断点: ${g}`);
  }
  if (j.options?.length) {
    console.info("  操作选项（可直接执行）:");
    for (const o of j.options) {
      console.info(`    · ${o.label}${o.recommended ? "（推荐）" : ""}${o.detail ? `：${o.detail}` : ""}`);
      if (o.command) console.info(`      ${o.command}`);
      for (const cmd of o.commands || []) console.info(`      ${cmd}`);
    }
  }
  if (full) {
    console.info(`  全流程时间线（${j.timeline.length} 步）:`);
    for (const t of j.timeline) {
      const parts = [
        `#${t.index}`,
        fmtTs(t.ts),
        `[${t.phase === "calibration" ? "校准" : t.phase === "execution" ? "执行" : t.phase === "wrapup" ? "收尾" : "维护"}]`,
        t.label,
      ];
      if (t.blocks?.length) parts.push(t.blocks.slice(0, 6).join("/") + (t.blocks.length > 6 ? "…" : ""));
      if (t.added != null) parts.push(`新增 ${t.added}`);
      if (t.total != null) parts.push(`累计 ${t.total}`);
      parts.push(`耗时 ${fmtMin(t.gap_min)}`);
      console.info(`    ${parts.join(" · ")}`);
    }
  } else if (j.timeline.length) {
    console.info(
      `  完整时间线: 加 --full 查看 ${j.timeline.length} 步逐步耗时；--json 输出结构化台账`,
    );
  }
}

export function formatAuditStatus(status, opts = {}) {
  const modeLabel = {
    ledger: "台账",
    inferred: "推断（低置信度）",
    none: "无台账",
  }[status.mode] || status.mode;
  console.info("=".repeat(60));
  console.info("  审查进度状态（audit-status；默认只读，不调模型）");
  console.info(`  缓存: ${status.cacheDir}`);
  console.info(`  模式: ${modeLabel}${status.profile.name ? ` · 档案: ${status.profile.name}` : ""}`);
  if (status.revision) {
    console.info(`  修订范围: ${status.revision.id}（仅 changed_blocks）`);
  }
  console.info(
    `  切块: ${status.chunks} · 问题: ${status.issuesTotal} · 台账: ${status.ledgerEvents} 条事件`,
  );
  console.info(
    `  配置: maxChunks=${status.config.maxChunks}（${status.config.sources.maxChunks}） · maxParallel=${status.config.maxParallel}（${status.config.sources.maxParallel}）`,
  );
  if (status.inferIndex) {
    const totalFiles = status.inferIndex.reusedFiles + status.inferIndex.parsedFiles;
    console.info(
      `  推断索引: ${status.inferIndex.used ? "已命中" : "未命中"} · 复用 ${status.inferIndex.reusedFiles}/${totalFiles} 文件${status.inferIndex.written ? " · 已刷新" : ""}`,
    );
  }
  console.info("  覆盖矩阵:");
  for (const r of status.rounds) {
    if (r.type === "block") {
      const unknown = r.unknown ? ` · 未知/待确认 ${r.unknown}` : "";
      const reviewedLabel = r.inferred ? "有证据" : "已审";
      console.info(
        `    轮${r.id} ${r.label}: ${r.reviewed}/${r.total} ${reviewedLabel} · 待审 ${r.pending}${unknown}`,
      );
    } else if (r.type === "revision") {
      const unknown = r.unknown ? " · 未知/待确认" : "";
      console.info(
        `    ${r.label}: ${r.reviewed}/${r.total} 已审 · 待审 ${r.pending}${unknown}（仅变更块）`,
      );
    } else if (r.type === "precheck") {
      console.info(
        `    轮${r.id} ${r.label}: ${r.submissions ? "已记录预检" : "未开始"}`,
      );
    } else if (r.type === "summary") {
      console.info(
        `    轮${r.id} ${r.label}: ${r.status === "complete" ? "已完成" : "未开始"}`,
      );
    } else {
      console.info(
        `    轮${r.id} ${r.label}: 跨块轮 · ${r.submissions ? `已提交 ${r.submissions} 次` : "未开始"}`,
      );
    }
  }
  printJournal(status, Boolean(opts.full));
  if (status.next) {
    console.info(`  续审建议: ${status.next.batch_hint}`);
    console.info(`  下一批: ${status.next.batch}`);
    console.info(`  命令: ${status.next.command}`);
  } else {
    console.info("  续审建议: 块级轮次已完成；请检查跨块轮/汇总。");
  }
  if (!status.revision && status.revisions?.length) {
    console.info("  修订版次:");
    for (const s of status.revisions) {
      console.info(
        `    ${s.id}: ${s.reviewed}/${s.total} 已审 · 待审 ${s.pending}（${s.submissions} 次提交）`,
      );
    }
  }
  if (status.unassigned.length) {
    console.info(`  未归轮提交: ${status.unassigned.length} 次`);
  }
  if (status.failedBatches.length) {
    console.info(`  失败批次记录: ${status.failedBatches.length} 条（见 rejected_batches.log）`);
  }
  for (const w of status.warnings.slice(0, 8)) console.warn(`  ! ${w}`);
  console.info("=".repeat(60));
}

export function runAuditStatusCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error("参数错误：请指定 --cache-dir，或 --stem <文档名>。");
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(cacheDir)) {
    console.error(`缓存目录不存在：${cacheDir}`);
    process.exitCode = 1;
    return;
  }
  const status = buildAuditStatus(cacheDir, {
    infer: Boolean(opts.infer),
    buildIndex: Boolean(opts.buildIndex),
    revision: opts.revision ? String(opts.revision) : null,
    packageRoot: PACKAGE_ROOT,
  });
  if (opts.json) {
    console.info(JSON.stringify(status, null, 2));
  } else {
    formatAuditStatus(status, { full: Boolean(opts.full) });
    // WP7（7.3）：归档完整性自检（只读、失败不阻断）
    try {
      const arch = checkArchiveIntegrity(cacheDir, status.revision?.id || null);
      if (arch.ok) {
        console.info("  归档完整：审核工作区可安全删除");
      } else {
        console.info(`  归档缺件：${arch.missing.join("、")}（建议重跑 report 补归集）`);
      }
    } catch {
      /* 自检异常不阻断状态输出 */
    }
  }
  if (opts.strict) {
    if (status.mode !== "ledger" || status.pending > 0 || status.unknown > 0) {
      process.exitCode = 2;
    }
  }
}

/**
 * 台账修复（M8）：
 * - 从 issues_*.jsonl 反推“台账缺失”的批次并补记（零问题块不可推断）
 * - --fix-lines：先备份再原子清理坏行（尾行/中段损坏）
 * - --dry-run 只体检；重复执行幂等（按 inputs/batch 去重）
 */
export async function runAuditRepairCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir || !fs.existsSync(cacheDir)) {
    console.error(`缓存目录不存在：${cacheDir || "(未指定)"}`);
    process.exitCode = 1;
    return;
  }
  const manifest = loadManifest(cacheDir);
  if (manifest.error) {
    console.error(`✗ ${manifest.error}`);
    process.exitCode = 1;
    return;
  }
  if (opts.compact) {
    if (opts.fixLines) {
      console.error("✗ --compact 与 --fix-lines 不能同时使用；请先修复再压缩。");
      process.exitCode = 1;
      return;
    }
    let result;
    try {
      const keepNum = Number(opts.keep);
      result = await compactLedger(cacheDir, {
        keep: Number.isFinite(keepNum) ? Math.max(0, keepNum) : 200,
        dryRun: Boolean(opts.dryRun),
      });
    } catch (err) {
      console.error(`✗ 台账压缩失败：${err.message}`);
      process.exitCode = 1;
      return;
    }
    if (opts.json) {
      console.info(
        JSON.stringify({ schema: 1, cacheDir, compact: result }, null, 2),
      );
      return;
    }
    console.info("=".repeat(60));
    console.info(
      `  台账轮转压缩（audit-repair --compact${opts.dryRun ? " --dry-run" : ""}）`,
    );
    console.info(`  缓存: ${cacheDir}`);
    if (result.skipped) {
      console.info(`  跳过: ${result.reason}`);
    } else {
      console.info(`  事件: ${result.eventsBefore} → ${result.eventsAfter}`);
      console.info(
        `  快照: ${result.snapshots} 条 · 保留覆盖事件 ${result.keptCoverage} 条 · 非覆盖事件 ${result.nonCoverage} 条 · 未归轮 ${result.unassigned} 条`,
      );
      if (result.dryRun) {
        console.info(`  预演: 未写盘；将归档为 ${result.archiveName}`);
      } else {
        for (const p of result.archived || []) console.info(`  归档: ${p}`);
      }
    }
    console.info("=".repeat(60));
    return;
  }
  const inspection = inspectLedger(cacheDir);
  const corruptLines = inspection.files.reduce(
    (n, f) => n + f.corruptLines.length,
    0,
  );

  // 已有事件去重键：输入文件名 / 批次 ID（保证重复 repair 幂等）
  const existing = new Set();
  for (const e of inspection.events) {
    if (Array.isArray(e.inputs)) {
      for (const f of e.inputs) existing.add(`file:${path.basename(String(f))}`);
    }
    if (e.batch) existing.add(`batch:${String(e.batch)}`);
  }

  // 只把 coverage_reject 视为“该文件未审”；ledger_append_failed 正是要修复的对象
  const rejectedAt = new Map();
  const rejectedPath = path.join(cacheDir, "rejected_batches.log");
  if (fs.existsSync(rejectedPath)) {
    const rejectedText = fs
      .readFileSync(rejectedPath, "utf-8")
      .replace(/^\uFEFF/, "");
    for (const line of rejectedText.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.action !== "coverage_reject") continue;
        const ts = Date.parse(e.time || "");
        if (!Number.isFinite(ts)) continue;
        for (const f of e.inputs || []) {
          const name = path.basename(String(f));
          rejectedAt.set(name, Math.max(rejectedAt.get(name) || 0, ts));
        }
      } catch {
        /* 坏行忽略 */
      }
    }
  }

  let issueFiles = [];
  try {
    issueFiles = fs
      .readdirSync(cacheDir)
      .filter((f) => /^issues_.*\.jsonl$/i.test(f))
      .sort();
  } catch (err) {
    console.error(`✗ 缓存目录不可读：${err.message}`);
    process.exitCode = 1;
    return;
  }

  let issuesTotal = 0;
  try {
    const d = JSON.parse(
      fs.readFileSync(path.join(cacheDir, "报告数据.json"), "utf-8"),
    );
    issuesTotal = Array.isArray(d.issues) ? d.issues.length : 0;
  } catch {
    /* 报告数据缺失不阻塞 */
  }

  const planned = [];
  const skipped = [];
  const warnings = [];
  for (const file of issueFiles) {
    const stem = file.replace(/\.jsonl$/i, "");
    if (existing.has(`file:${file}`) || existing.has(`batch:${stem}`)) {
      skipped.push({ file, reason: "台账已记录" });
      continue;
    }
    const full = path.join(cacheDir, file);
    let parsed;
    try {
      parsed = parseIssuesJsonl(full);
    } catch (err) {
      skipped.push({ file, reason: `解析失败：${err.message}` });
      continue;
    }
    if (parsed.errors.length) {
      skipped.push({ file, reason: `含 ${parsed.errors.length} 行错误，拒绝反推` });
      continue;
    }
    const items = parsed.entries.filter((e) => e.kind !== "assumption");
    if (!items.length) {
      skipped.push({
        file,
        reason: "无有效问题条目（零问题块无法推断，请用 audit-mark 补登记）",
      });
      continue;
    }
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch {
      /* ignore */
    }
    const rejectTs = rejectedAt.get(file);
    if (rejectTs && mtimeMs <= rejectTs) {
      skipped.push({ file, reason: "rejected_batches.log 记录为被拒批次" });
      continue;
    }
    const found = [...findFoundChunks(items, manifest)];
    if (!found.length) {
      skipped.push({
        file,
        reason: "问题未命中正文块（可能是 CHK/SKEL/附件条目）",
      });
      continue;
    }
    const roundMatch = file.match(/R([0-9]+[a-zA-Z]?)[_.-]/i);
    const round = roundMatch ? roundMatch[1] : inferRoundFromInputs([file]);
    if (!round) warnings.push(`${file} 未能从文件名识别轮次，将记为未归轮。`);
    planned.push({ file, round, batch: stem, found_chunks: found });
  }

  let rewriteResult = { rewritten: [], backups: [] };
  if (!opts.dryRun && opts.fixLines && corruptLines) {
    try {
      rewriteResult = await rewriteLedgerWithoutCorruptLines(cacheDir);
    } catch (err) {
      console.error(`✗ 清理损坏行失败：${err.message}`);
      process.exitCode = 1;
      return;
    }
  }
  if (corruptLines && !opts.fixLines) {
    warnings.push(
      `发现 ${corruptLines} 行损坏；加 --fix-lines 可清理（清理前自动备份）。`,
    );
  }

  let appended = 0;
  const changed = planned.length || rewriteResult.rewritten.length;
  if (!opts.dryRun && changed) {
    try {
      await withCacheLock(cacheDir, async () => {
        for (const p of planned) {
          await appendEvent(
            cacheDir,
            {
              action: "issues_add",
              round: p.round,
              batch: p.batch,
              inputs: [p.file],
              reviewed_blocks: p.found_chunks,
              reviewed_block_labels: [],
              reviewed_blocks_source: "issues_only",
              found_chunks: p.found_chunks,
              added: null,
              duplicates: null,
              total: issuesTotal,
              quality: { repaired: true },
              config: configSnapshot(cacheDir, PACKAGE_ROOT),
              mode: "repair",
              repaired: true,
              repair_reason: "ledger_missing_event",
            },
            { locked: true },
          );
          appended += 1;
        }
        await appendEvent(
          cacheDir,
          {
            action: "repair",
            reviewed_blocks: [],
            found_chunks: [],
            appended_events: appended,
            fixed_lines: rewriteResult.rewritten,
            backups: rewriteResult.backups,
            config: configSnapshot(cacheDir, PACKAGE_ROOT),
            mode: "repair",
          },
          { locked: true },
        );
      });
    } catch (err) {
      console.error(`✗ 台账修复写入失败：${err.message}`);
      appendRejectedBatchLog(cacheDir, {
        action: "ledger_append_failed",
        source: "audit-repair",
        appended,
        error: err.message,
      });
      process.exitCode = 1;
      return;
    }
  }

  const result = {
    schema: 1,
    cacheDir,
    dryRun: Boolean(opts.dryRun),
    ledger: {
      events: inspection.events.length,
      corruptLines,
      files: inspection.files.map((f) => ({
        name: f.name,
        totalLines: f.totalLines,
        validLines: f.validLines,
        corruptLines: f.corruptLines,
        readError: f.readError || null,
      })),
    },
    planned,
    skipped,
    rewritten: rewriteResult.rewritten,
    backups: rewriteResult.backups,
    appended,
    warnings,
  };

  if (opts.json) {
    console.info(JSON.stringify(result, null, 2));
    return;
  }

  console.info("=".repeat(60));
  console.info("  台账修复（audit-repair；只补记，不重审）");
  console.info(`  缓存: ${cacheDir}`);
  console.info(
    `  台账: ${inspection.events.length} 条有效事件 · 损坏行 ${corruptLines} 行${opts.dryRun ? " · 预演（未写盘）" : ""}`,
  );
  if (planned.length) {
    console.info(`  待补记: ${planned.length} 个批次（从 issues JSONL 反推）`);
    for (const p of planned) {
      console.info(
        `    - ${p.file} · 轮${p.round || "未归轮"} · ${p.found_chunks.length} 块`,
      );
    }
  } else {
    console.info("  待补记: 无需补记（台账与 issue 文件一致）");
  }
  if (rewriteResult.rewritten.length) {
    for (const r of rewriteResult.rewritten) {
      console.info(
        `  损坏行清理: ${r.file} 删除 ${r.removed} 行，保留 ${r.kept} 行`,
      );
    }
    for (const b of rewriteResult.backups) console.info(`    备份: ${b}`);
  }
  if (skipped.length) {
    console.info(`  已跳过: ${skipped.length} 个文件`);
    for (const s of skipped.slice(0, 8)) console.info(`    - ${s.file}：${s.reason}`);
    if (skipped.length > 8) console.info(`    … 其余 ${skipped.length - 8} 个`);
  }
  if (!opts.dryRun && changed) {
    console.info(`  已补记 ${appended} 条台账事件，并写入 1 条 repair 汇总。`);
    console.info('  下一步: pda.cmd audit-status --cache-dir "<缓存>" 复核覆盖矩阵');
  }
  for (const w of warnings) console.warn(`  ! ${w}`);
  console.info("=".repeat(60));
}

/**
 * WP7（7.3）：归档完整性自检（只读、失败不阻断）。
 * 推导 审核结果/<stem>/ 下最新版次目录（实际布局为 审核结果/<stem>/<版次>：
 * 有 vN 子目录取最大 vN，否则 初审），检查三件套（审核报告.docx / 审核报告.xlsx，
 * 修订版兼容 _vN 后缀名）与 过程数据/（审查台账.jsonl、报告数据.json；
 * 批次清单.json 为 2.3.0 新增，旧归档缺省不判缺）。返回 { ok, missing[] }。
 */
export function checkArchiveIntegrity(cacheDir, revision) {
  const missing = [];
  try {
    const derived = deriveReportRootForCache(cacheDir);
    if (!derived) return { ok: false, missing: ["（非标准工作区布局，无法定位审核结果目录）"] };
    const { reportRoot, stem } = derived;
    const stemDir = path.join(reportRoot, stem);
    if (!fs.existsSync(stemDir)) return { ok: false, missing: [`审核结果/${stem}/（目录不存在，先跑 report）`] };
    let label = revision ? String(revision).trim() : null;
    if (!label) {
      let max = 0;
      for (const name of fs.readdirSync(stemDir)) {
        const m = name.match(/^v(\d+)$/);
        if (m && fs.statSync(path.join(stemDir, name)).isDirectory()) max = Math.max(max, Number(m[1]));
      }
      label = max >= 2 ? `v${max}` : "初审";
    }
    const versionDir = path.join(stemDir, label);
    if (!fs.existsSync(versionDir)) return { ok: false, missing: [`${label}/（版次目录不存在）`] };
    const suffix = label === "初审" ? "" : `_${label}`;
    const hasReport = (ext) =>
      fs.existsSync(path.join(versionDir, `审核报告${suffix}${ext}`)) ||
      fs.existsSync(path.join(versionDir, `审核报告${ext}`));
    if (!hasReport(".docx")) missing.push("审核报告.docx");
    if (!hasReport(".xlsx")) missing.push("审核报告.xlsx");
    const procDir = path.join(versionDir, "过程数据");
    if (!fs.existsSync(procDir)) missing.push("过程数据/");
    else {
      if (!fs.existsSync(path.join(procDir, "审查台账.jsonl"))) missing.push("过程数据/审查台账.jsonl");
      if (!fs.existsSync(path.join(procDir, "报告数据.json"))) missing.push("过程数据/报告数据.json");
    }
    return { ok: missing.length === 0, missing };
  } catch (err) {
    return { ok: false, missing: [`自检异常：${err.message}`] };
  }
}
