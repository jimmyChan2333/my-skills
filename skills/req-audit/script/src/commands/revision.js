import fs from "node:fs";
import path from "node:path";
import { dedupeIssues } from "../audit/issue_ops.js";
import { normalizeReport, summarizePendingFixes } from "../report/report_normalize.js";
import { resolveProfile } from "../profile.js";
import { hashText, normalizeText } from "../_shared/text_hash.js";
import {
  appendEvent,
  readLedger,
  configSnapshot,
  loadManifestFile,
  resolveBlocks,
} from "../review_ledger.js";
import {
  PACKAGE_ROOT,
  DEFAULT_CACHE_ROOT,
  DEFAULT_RULES,
  resolveInput,
  ensureDir,
  writeJson,
  writeText,
  safeStem,
  stemFromPath,
  appendRejectedBatchLog,
  resolveReportDir,
  snapshotCoreArtifacts,
  deriveReportRootForCache,
  writeWorkspaceReadme,
  loadRulesForProfile,
  assertCacheProfileBinding,
  collectOption,
} from "./context.js";
import { parseIssuesJsonl, resolveIssuesCacheDir, migrateIssueStatuses } from "./issues_io.js";

export async function runAnnotateCommand(opts) {
  const phaseStartedAt = new Date();
  const input = opts.input ? resolveInput(opts.input) : null;
  let cacheDir = opts.cacheDir ? path.resolve(opts.cacheDir) : null;
  if (!cacheDir && input) {
    cacheDir = path.join(DEFAULT_CACHE_ROOT, stemFromPath(input));
  }
  if (!cacheDir) {
    throw new Error("请指定 --cache-dir，或与 --input 搭配使用");
  }
  if (!input) {
    throw new Error("请指定 --input（原稿 docx 路径）");
  }
  const dataPath = path.join(cacheDir, "报告数据.json");
  if (!fs.existsSync(dataPath)) {
    throw new Error(`未找到报告数据：${dataPath}`);
  }
  // stem 与 report 同源（report：stemFromPath(report.source_file || cacheDir)），
  // 保证标注副本与审核报告落进同一个 审核结果/<stem>/<版次>/ 目录
  let stem = opts.stem ? safeStem(opts.stem) : null;
  if (!stem) {
    let src = null;
    try {
      src = JSON.parse(fs.readFileSync(dataPath, "utf-8"))?.source_file || null;
    } catch {}
    stem = stemFromPath(src || cacheDir);
  }
  console.info("=".repeat(60));
  console.info("  标注生成（Word 批注 + 高亮；正文零修改，原稿只读）");
  console.info(`  原稿: ${path.basename(input)}`);
  console.info(`  缓存: ${cacheDir}`);
  const { annotateDocx } = await import("../annotate.js");
  const result = await annotateDocx({
    input,
    cacheDir,
    stem,
    outPath: opts.out ? path.resolve(opts.out) : undefined,
    statuses: opts.revision ? ["open", "persist", "pending_fix"] : null,
    revision: opts.revision || null,
  });
  const phaseFinishedAt = new Date();
  try {
    await appendEvent(cacheDir, {
      action: "annotate",
      revision: opts.revision || null,
      outputs: [path.basename(result.outPath)],
      output_path: result.outPath,
      issue_count: result.total,
      anchored: result.anchored,
      phase: {
        id: "wrapup",
        label: "审查收尾",
        started_at: phaseStartedAt.toISOString(),
        finished_at: phaseFinishedAt.toISOString(),
        duration_min:
          Math.round(((phaseFinishedAt - phaseStartedAt) / 60000) * 10) / 10,
      },
    });
  } catch (err) {
    console.warn(`! 台账写入失败：${err.message}`);
  }
  console.info(
    `  定位 ${result.anchored} / ${result.total} 条 → 批注 ${result.commentCount} 条` +
      (result.mergedCount ? `（同位置合并 ${result.mergedCount} 条）` : ""),
  );
  if (result.missed.length) {
    console.warn(
      `  未定位 ${result.missed.length} 条（第 ${result.missed.join("、")} 条），已汇总批注在文档开头`,
    );
  }
  console.info(`  标注副本: ${result.outPath}`);
  console.info("=".repeat(60));
}

/* ───────────── 阶段二：RB 复审 / 修订提案（T7–T9） ───────────── */

export function pickLatestDelta(cacheDir) {
  const root = path.join(cacheDir, "修订");
  const candidates = [];
  if (fs.existsSync(root)) {
    for (const d of fs.readdirSync(root)) {
      const dp = path.join(root, d, "变更块清单.json");
      if (fs.existsSync(dp)) {
        candidates.push({ dp, mtime: fs.statSync(dp).mtimeMs });
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0].dp;
}

export async function runReauditCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error("参数错误：请指定 --cache-dir，或 --stem <文档名>。");
    process.exitCode = 1;
    return;
  }
  const dataPath = path.join(cacheDir, "报告数据.json");
  if (!fs.existsSync(dataPath)) {
    console.error(`未找到报告数据：${dataPath}`);
    process.exitCode = 1;
    return;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
    assertCacheProfileBinding(data, opts.profile);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
    return;
  }

  // 变更块清单：显式 --delta 或取最新
  const deltaPath = opts.delta ? path.resolve(opts.delta) : pickLatestDelta(cacheDir);
  if (!deltaPath || !fs.existsSync(deltaPath)) {
    console.error(
      "✗ 未找到变更块清单（先 diff-audit 或 proposal-apply 生成），或用 --delta 指定。",
    );
    process.exitCode = 1;
    return;
  }
  const delta = JSON.parse(fs.readFileSync(deltaPath, "utf-8"));
  const revDir = path.dirname(deltaPath);
  const round = Number(String(delta.revision || "").replace(/^v/, "")) || 1;

  // 目标版句子索引（校验 + 哈希）
  const v2ManifestPath = path.join(revDir, "chunk_manifest.json");
  if (!fs.existsSync(v2ManifestPath)) {
    console.error(`✗ 修订清单缺失：${v2ManifestPath}`);
    process.exitCode = 1;
    return;
  }
  const v2Manifest = JSON.parse(fs.readFileSync(v2ManifestPath, "utf-8"));
  const v2Ids = new Set();
  const v2Hashes = new Set();
  const chunkOfSentence = new Map();
  for (const c of v2Manifest || []) {
    for (const s of c.auditable_sentences || []) {
      v2Ids.add(String(s.id));
      if (normalizeText(s.text)) v2Hashes.add(hashText(s.text));
      if (!chunkOfSentence.has(String(s.id))) chunkOfSentence.set(String(s.id), String(c.chunk_id));
    }
  }

  // 修订范围（M2）：目标=变更块；本次实际复审块由 --blocks 声明，缺省只记问题命中块
  const v2ManifestInfo = loadManifestFile(v2ManifestPath);
  let revisionBlocks = [];
  if (opts.blocks) {
    const rr = resolveBlocks(v2ManifestInfo, opts.blocks);
    if (rr.errors.length) {
      for (const e of rr.errors) console.error(`✗ --blocks ${e}`);
      process.exitCode = 1;
      return;
    }
    revisionBlocks = rr.blocks.map((b) => b.chunk_id);
  }
  const maxChunks = configSnapshot(cacheDir, PACKAGE_ROOT).maxChunks;
  if (revisionBlocks.length > maxChunks) {
    console.error(
      `✗ --blocks 声明 ${revisionBlocks.length} 块，超过当前上限 ${maxChunks}；请按变更块拆批复审。`,
    );
    process.exitCode = 1;
    return;
  }
  const changedBlocks = (Array.isArray(delta.changed) ? delta.changed : [])
    .map((c) => String(typeof c === "string" ? c : c?.chunk_id || ""))
    .filter(Boolean);
  if (!changedBlocks.length) {
    console.warn("! 变更块清单为空：修订轮覆盖无法按 changed_blocks 计算。");
  }

  // 基线版句子（pending 判定：原句哈希不在目标版 → 已修改/删除）
  const { resolveCurrentManifestPath } = await import("../audit/diff.js");
  const baselineManifestPath =
    delta.baseline_manifest || resolveCurrentManifestPath(cacheDir);
  const baseline = fs.existsSync(baselineManifestPath)
    ? JSON.parse(fs.readFileSync(baselineManifestPath, "utf-8"))
    : [];
  const baselineSentences = [];
  for (const e of baseline) {
    for (const s of e.auditable_sentences || []) baselineSentences.push(String(s.text || ""));
  }
  const baselineNorm = baselineSentences.map(normalizeText);

  // —— 状态自动流转（程序只标记 pending_fix；fixed 由 issues-confirm 人工终审）——
  migrateIssueStatuses(data.issues);
  let autoPending = 0;
  for (const it of data.issues || []) {
    if (it.status !== "open" && it.status !== "persist") continue;
    const no = normalizeText(it.original || "");
    if (!no) continue;
    const baseHit = baselineNorm.some((ns) => ns === no || ns.includes(no) || no.includes(ns));
    if (baseHit && !v2Hashes.has(hashText(it.original))) {
      it.status = "pending_fix";
      it.review_round = round;
      it.last_seen_sentence_id = it.sentence_id || "";
      it.pending_note = `复审：原句已修改/删除（${delta.revision}）`;
      autoPending += 1;
    }
  }

  // —— 复审 JSONL 合并（--delta 模式：句 id 必须在修订版清单内）——
  const inputs = (Array.isArray(opts.input) ? opts.input : [opts.input]).filter(Boolean);
  const newIssues = [];
  const assumptionEntries = [];
  let mergeErrors = 0;
  for (const raw of inputs) {
    const filePath = resolveInput(raw);
    if (!fs.existsSync(filePath)) {
      console.error(`✗ 复审 JSONL 不存在：${filePath}`);
      mergeErrors += 1;
      continue;
    }
    try {
      const r = parseIssuesJsonl(filePath);
      for (const e of r.entries) {
        if (e.kind === "assumption") {
          assumptionEntries.push({
            text: e.text,
            source: e.source || "",
            added_at: new Date().toISOString(),
          });
          continue;
        }
        const sid = String(e.sentence_id || "");
        if (sid && !v2Ids.has(sid)) {
          console.warn(`! 隔离：sentence_id "${sid}" 不在修订版 ${delta.revision} 清单（疑似幻觉）`);
          continue;
        }
        e.review_round = round;
        e.status = "open";
        newIssues.push(e);
      }
      for (const w of r.warnings) console.warn(`! ${w}`);
      for (const e of r.errors) {
        console.error(`✗ ${e}`);
        mergeErrors += 1;
      }
    } catch (err) {
      console.error(`✗ 读取失败：${err.message}`);
      mergeErrors += 1;
    }
  }
  // 覆盖面护栏：非勾稽/完整性新问题 ≤3 个修订块
  if (process.env.PSA_DISABLE_COVERAGE_GUARD !== "1") {
    const isExempt = (rid) => /^(CHK|SKEL)_/i.test(String(rid || ""));
    const covered = new Set();
    for (const it of newIssues) {
      if (isExempt(it.rule_id)) continue;
      const cid = chunkOfSentence.get(String(it.sentence_id || ""));
      if (cid && !/^att_/i.test(cid)) covered.add(cid);
    }
    if (covered.size > 3) {
      console.error(`✗ 复审新问题覆盖 ${covered.size} 个块（>3）——按分轮纪律拆批重跑。`);
      process.exitCode = 1;
      return;
    }
  }
  if (mergeErrors) {
    console.error("复审 JSONL 存在错误，本轮未合并（修正后重跑 reaudit）。");
    process.exitCode = 1;
    return;
  }

  data.issues = dedupeIssues([...(data.issues || []), ...newIssues]);
  migrateIssueStatuses(data.issues);
  if (assumptionEntries.length) {
    data.assumptions = [
      ...(Array.isArray(data.assumptions) ? data.assumptions : []),
      ...assumptionEntries,
    ];
  }
  const rulesById = Object.fromEntries(
    loadRulesForProfile(
      resolveProfile(PACKAGE_ROOT, opts.profile),
      path.resolve(opts.rulesDir || DEFAULT_RULES),
    ).map((r) => [r.id, r]),
  );
  const normalized = normalizeReport(data, rulesById);
  writeJson(dataPath, normalized);
  const { renderUnifiedAuditMarkdown } = await import("../report/audit_report.js");
  writeText(
    path.join(cacheDir, "工作稿.md"),
    renderUnifiedAuditMarkdown(normalized),
  );

  const foundChunks = new Set();
  for (const it of newIssues) {
    const cid = chunkOfSentence.get(String(it.sentence_id || ""));
    if (cid && !/^att_/i.test(cid)) foundChunks.add(cid);
  }
  if (revisionBlocks.length) {
    const unexpected = [...foundChunks].filter((id) => !revisionBlocks.includes(id));
    if (unexpected.length) {
      console.warn(
        `! ${unexpected.length} 个问题命中块不在 --blocks 声明中；台账以声明块为准，请核对。`,
      );
    }
    const notChanged = revisionBlocks.filter(
      (id) => changedBlocks.length && !changedBlocks.includes(id),
    );
    if (notChanged.length) {
      console.warn(
        `! ${notChanged.length} 个声明块不在 changed_blocks 中；修订轮覆盖只统计变更块。`,
      );
    }
  }
  const reviewedBlocks = revisionBlocks.length ? revisionBlocks : [...foundChunks];
  const priorReaudits = readLedger(cacheDir).events.filter(
    (e) =>
      e.action === "reaudit" &&
      String(e.revision || "") === String(delta.revision || ""),
  ).length;
  const batch = opts.batch
    ? String(opts.batch)
    : `REV_${delta.revision}_B${String(priorReaudits + 1).padStart(2, "0")}`;
  try {
    await appendEvent(cacheDir, {
      action: "reaudit",
      revision: delta.revision,
      delta: deltaPath,
      batch,
      changed_blocks: changedBlocks,
      target_blocks: changedBlocks,
      reviewed_blocks: reviewedBlocks,
      reviewed_blocks_source: revisionBlocks.length ? "declared" : "issues_only",
      found_chunks: [...foundChunks],
      new_issues: newIssues.length,
      total: normalized.issues.length,
      config: configSnapshot(cacheDir, PACKAGE_ROOT),
      mode: "revision",
    });
  } catch (err) {
    console.warn(`! 台账写入失败：${err.message}`);
    appendRejectedBatchLog(cacheDir, {
      action: "ledger_append_failed",
      source: "reaudit",
      revision: delta.revision,
      batch,
      reviewed_blocks: reviewedBlocks,
      found_chunks: [...foundChunks],
      error: err.message,
    });
  }
  console.info("=".repeat(60));
  console.info(`  增量复审（${delta.revision}）`);
  console.info(`  变更块: ${delta.changed?.length ?? 0}/${delta.total_v2_chunks ?? "?"}`);
  console.info(
    `  复审覆盖: ${reviewedBlocks.length}/${changedBlocks.length} 变更块${revisionBlocks.length ? "" : "（未声明 --blocks，零问题块不可见）"}`,
  );
  console.info(
    `  状态: 自动 pending_fix ${autoPending} 条 · 复审新问题 ${newIssues.length} 条 · 假设 ${assumptionEntries.length} 条`,
  );
  // WP2：待人工确认三组计数（A 原句已改 / B 块内漂移 / C 新发现，总数守恒）
  const pendingGroups = summarizePendingFixes(normalized.issues || []);
  console.info(
    `  待确认分组: A 原句已改 ${pendingGroups.changed} · B 块内漂移 ${pendingGroups.drifted} · C 新发现 ${pendingGroups.newfind}（共 ${pendingGroups.total}）`,
  );
  console.info(`  下一步: 人工确认 pending_fix（pda.cmd issues-confirm）→ pda.cmd report --revision ${delta.revision}`);
  // 核心数据归集（T16a）：复审后的状态迁移快照到对应版次目录（版次取 delta 的 revision）
  const reaReportDir = ensureDir(resolveReportDir({ ...opts, revision: delta.revision }, stemFromPath(cacheDir)));
  const reaSnap = snapshotCoreArtifacts(reaReportDir, cacheDir, { revision: delta.revision, includeRevision: true });
  writeWorkspaceReadme(cacheDir);
  if (reaSnap) console.info(`  归集: ${reaSnap} 项核心业务数据 → ${path.join(reaReportDir, "过程数据")}`);
  console.info("=".repeat(60));
}

export function registerAnnotateCommand(program) {
  program
    .command("annotate")
    .description(
      "生成带 Word 批注+高亮的标注副本（REQ-21）：正文零修改，原稿只读 →「审核结果/<文档名>/<版次>/标注[_版次].docx」（版次内固定名覆盖）",
    )
    .option("-i, --input <path>", "原稿 docx 路径")
    .option("-c, --cache-dir <dir>", "缓存目录（含 报告数据.json 与 切块清单.json）")
    .option("-o, --out <path>", "输出路径（默认：审核结果/<文档名>/<版次>/标注[_版次].docx）")
    .option("--stem <name>", "文档名（缺省按报告数据/缓存目录推导，与 report 落点一致）")
    .option("--revision <name>", "版次号：只标注未解决问题（open/persist/pending_fix），文件名带版次")
    .action(async (opts) => {
      await runAnnotateCommand(opts);
    });
}

export function registerDiffAuditCommand(program) {
  program
    .command("diff-audit")
    .description(
      "修订版 vs 基线的文本指纹比对（T7）→ 修订/<版次>/变更块清单.json + 修订版切块（供增量复审）；版次须顺序递增（v2 起，禁跳版）",
    )
    .requiredOption("-i, --input <path>", "修订版 docx")
    .requiredOption("-c, --cache-dir <dir>", "基线缓存目录（含 chunk_manifest.json）")
    .option("--revision <name>", "版次号（缺省自动递增 vN）")
    .action(async (opts) => {
      try {
        const { runDiffAudit } = await import("../audit/diff.js");
        const res = await runDiffAudit({
          input: resolveInput(opts.input),
          cacheDir: path.resolve(opts.cacheDir),
          revision: opts.revision,
        });
        console.info("=".repeat(60));
        console.info(`  diff-audit（${res.revision}）`);
        console.info(
          `  变更块 ${res.changedCount}/${res.totalChunks} · 句级：新增或改写 ${res.addedCount}，删除 ${res.removedCount}，未变 ${res.unchangedSentenceCount}`,
        );
        console.info(`  修订目录: ${res.revDir}`);
        console.info(`  下一步: Agent 按 docs/review-card-req.md 复审变更块 → pda.cmd reaudit --delta "${res.deltaPath}" --input <复审.jsonl> --profile <类>`);
        console.info("=".repeat(60));
      } catch (err) {
        console.error(`✗ ${err.message}`);
        process.exitCode = 1;
      }
    });
}

export function registerReauditCommand(program) {
  program
    .command("reaudit")
    .description(
      "增量复审合并（T8）：原句已改/删 → 自动 pending_fix；复审 JSONL（仅修订版句）程序化合并",
    )
    .option("-c, --cache-dir <dir>", "缓存目录")
    .option("--delta <path>", "变更块清单.json（缺省取修订目录最新）")
    .option("--input <path>", "复审语义问题 JSONL（可多次）", collectOption, [])
    .option("-p, --profile <name>", "类别档案名（必传：需求文档域禁用静默降级）")
    .option("--extra <ids>", "人工补充指定复审块 ID（逗号分隔）")
    .option(
      "--blocks <list>",
      "本次实际复审的变更块（如 块_012,块_013 或 chunk_id）；用于零问题块覆盖",
    )
    .option("--batch <id>", "批次 ID（如 REV_v2_B01）；缺省按版次生成")
    .option("--rules-dir <path>", "规则目录（回填规则描述）", DEFAULT_RULES)
    .action(async (opts) => {
      await runReauditCommand(opts);
    });
}

export function registerProposalsAddCommand(program) {
  program
    .command("proposals-add")
    .description(
      "修改提案校验落盘（T8b）：A3 冲突合并 / A4 幅度护栏 / A2 级联传播 → 修订/提案/提案表 json+xlsx",
    )
    .requiredOption("-i, --input <path>", "提案 JSONL（每行一条：{issue_id, sentence_id, original, problem, before, after, termMap?}）", collectOption, [])
    .requiredOption("-c, --cache-dir <dir>", "缓存目录")
    .action(async (opts) => {
      try {
        const { addProposals } = await import("../audit/proposal.js");
        const res = addProposals({ cacheDir: path.resolve(opts.cacheDir), inputs: opts.input });
        if (!res.ok) {
          for (const e of res.errors) console.error(`✗ ${e}`);
          process.exitCode = 1;
          return;
        }
        console.info("=".repeat(60));
        console.info(`  提案表 → ${res.jsonFile}`);
        console.info(`  提案 ${res.count} 条（级联 ${res.cascadeCount} · 冲突 ${res.conflictCount}）`);
        // D1（7.3 write-through）：提案表生成即归集审核结果，人工评审阶段不依赖工作区
        try {
          const { nextRevision } = await import("../audit/diff.js");
          const pCache = path.resolve(opts.cacheDir);
          const derived = deriveReportRootForCache(pCache);
          if (derived) {
            let pRev = nextRevision(pCache, null);
            if (pRev === "v1") pRev = "v2"; // 首个修订目录即 v2（与 assertSequentialRevision 同口径）
            const pReportDir = ensureDir(path.join(derived.reportRoot, derived.stem, pRev));
            const pSnap = snapshotCoreArtifacts(pReportDir, pCache, { revision: pRev, includeRevision: true });
            if (pSnap) console.info(`  归集: ${pSnap} 项核心业务数据 → ${path.join(pReportDir, "过程数据")}`);
          }
        } catch (err) {
          console.warn(`! 提案表归集失败（不阻断）：${err.message}`);
        }
        console.info("  下一步: 人工逐条确认（xlsx 填列或对话）→ 写 确认记录.json → pda.cmd proposal-apply");
        console.info("=".repeat(60));
      } catch (err) {
        console.error(`✗ ${err.message}`);
        process.exitCode = 1;
      }
    });
}

export function registerProposalApplyCommand(program) {
  program
    .command("proposal-apply")
    .description(
      "应用已确认提案（T8c）：A1 锚点稳定 / A5 一致性校验 / A6 改后自检 → 修订稿副本 + 台账（原稿永不修改）；版次须顺序递增（禁跳版）",
    )
    .requiredOption("-c, --cache-dir <dir>", "缓存目录")
    .requiredOption("-i, --input <path>", "确认记录 JSON 数组，或「提案确认」xlsx（接受/拒绝/待确认；待确认会报错）")
    .option("--input-docx <path>", "待改 docx（缺省取当前版本指针；首次即 audit 的原稿）")
    .option("--proposals <path>", "提案表 json（缺省取最新）")
    .option("--revision <name>", "版次号（缺省自动递增 vN）")
    .option("--operator <name>", "操作人")
    .action(async (opts) => {
      try {
        const cacheDir = path.resolve(opts.cacheDir);
        const { applyProposals, parseProposalConfirmXlsx } = await import("../audit/proposal.js");
        let confirmFile = path.resolve(opts.input);
        let convertedConfirms = null;
        if (/\.xlsx$/i.test(confirmFile)) {
          convertedConfirms = await parseProposalConfirmXlsx(confirmFile);
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          const convertedPath = path.join(cacheDir, "修订", "提案", `确认记录_转换_${stamp}.json`);
          ensureDir(path.dirname(convertedPath));
          fs.writeFileSync(convertedPath, JSON.stringify(convertedConfirms, null, 2), "utf-8");
          console.info(`  xlsx 确认表已转换：${convertedConfirms.length} 条 → ${convertedPath}`);
          confirmFile = convertedPath;
        }
        const res = await applyProposals({
          cacheDir,
          confirmFile,
          docx: opts.inputDocx,
          proposalsFile: opts.proposals,
          revision: opts.revision,
          operator: opts.operator,
        });
        try {
          await appendEvent(cacheDir, {
            action: "proposal_apply",
            revision: res.revision,
            applied: res.appliedCount,
            unlocated: res.unlocatedCount,
            failed: res.failedCount,
            rejected: res.rejectedCount,
            changed_blocks: res.changedCount,
          });
        } catch (err) {
          console.warn(`! 台账写入失败：${err.message}`);
        }
        console.info("=".repeat(60));
        console.info(`  应用完成（${res.revision}）`);
        console.info(
          `  应用 ${res.appliedCount} · 未定位 ${res.unlocatedCount} · 失败 ${res.failedCount} · 拒绝 ${res.rejectedCount} · 受影响问题→pending_fix ${res.pendingFixCount}`,
        );
        console.info(`  改后自检: 变更块 ${res.changedCount}（清单 → pda.cmd reaudit --delta "${res.deltaPath}"）`);
        console.info(`  修订稿: ${res.outDocx}`);
        // 确认记录随版留痕 + 核心数据归集（T16a）
        try {
          const revDir2 = ensureDir(path.join(cacheDir, "修订", res.revision));
          if (convertedConfirms) {
            // xlsx 输入：归档转换后的 JSON 作为 确认记录.json（保持与 JSON 输入同口径）
            fs.writeFileSync(
              path.join(revDir2, "确认记录.json"),
              JSON.stringify(convertedConfirms, null, 2),
              "utf-8",
            );
          } else if (opts.input && fs.existsSync(opts.input)) {
            fs.copyFileSync(opts.input, path.join(revDir2, "确认记录.json"));
          }
        } catch (err) {
          console.warn(`! 确认记录留痕失败（不阻断）：${err.message}`);
        }
        const apReportDir = ensureDir(resolveReportDir(opts, stemFromPath(cacheDir)));
        const apSnap = snapshotCoreArtifacts(apReportDir, cacheDir, { revision: res.revision, includeRevision: true });
        writeWorkspaceReadme(cacheDir);
        if (apSnap) console.info(`  归集: ${apSnap} 项核心业务数据 → ${path.join(apReportDir, "过程数据")}`);
        console.info(`  下一步: Agent 复审变更块 → pda.cmd issues-confirm → pda.cmd report --revision ${res.revision}`);
        console.info("=".repeat(60));
      } catch (err) {
        console.error(`✗ ${err.message}`);
        process.exitCode = 1;
      }
    });
}

export function registerProposalRollbackCommand(program) {
  program
    .command("proposal-rollback")
    .description(
      "回滚当前版本指针（T8c）：--to vN；历史文件一律保留，报告数据状态不自动反转（见完善卡）",
    )
    .requiredOption("-c, --cache-dir <dir>", "缓存目录")
    .requiredOption("--to <name>", "回退目标版次（如 v1）")
    .option("--operator <name>", "操作人")
    .option("--note <text>", "回滚原因")
    .action(async (opts) => {
      try {
        const { rollbackProposals } = await import("../audit/proposal.js");
        const res = rollbackProposals({
          cacheDir: path.resolve(opts.cacheDir),
          to: opts.to,
          operator: opts.operator,
          note: opts.note,
        });
        console.info(`✓ 当前基线已指向 ${res.to}（manifest: ${res.manifest}）`);
      } catch (err) {
        console.error(`✗ ${err.message}`);
        process.exitCode = 1;
      }
    });
}
