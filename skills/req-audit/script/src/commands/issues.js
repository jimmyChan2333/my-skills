import fs from "node:fs";
import path from "node:path";
import { dedupeIssues } from "../audit/issue_ops.js";
import { normalizeReport } from "../report/report_normalize.js";
import { resolveProfile } from "../profile.js";
import { normalizeText } from "../_shared/text_hash.js";
import { resolveEffective } from "../config_chain.js";
import {
  appendEvent,
  withCacheLock,
  readLedger,
  configSnapshot,
  loadManifest,
  resolveBlocks,
  findFoundChunks,
} from "../review_ledger.js";
import {
  PACKAGE_ROOT,
  DEFAULT_RULES,
  readLayoutConfigEnabled,
  resolveInput,
  ensureDir,
  writeJson,
  stemFromPath,
  appendRejectedBatchLog,
  isCrossRoundLabel,
  inferRoundFromInputs,
  resolveReportDir,
  snapshotCoreArtifacts,
  writeWorkspaceReadme,
  loadRulesForProfile,
  assertCacheProfileBinding,
  collectOption,
} from "./context.js";
import { shortJsonError, parseIssuesJsonl, resolveIssuesCacheDir, migrateIssueStatuses } from "./issues_io.js";

export async function runIssuesAddCommand(opts) {
  const inputs = (Array.isArray(opts.input) ? opts.input : [opts.input]).filter(
    Boolean,
  );
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error("参数错误：请指定 --cache-dir，或 --stem <文档名> 以定位缓存目录。");
    process.exitCode = 1;
    return;
  }
  const dataPath = path.join(cacheDir, "报告数据.json");
  if (!fs.existsSync(dataPath)) {
    console.error(`未找到报告数据：${dataPath}`);
    console.error("请先执行 audit 生成缓存，再跑 issues-add。");
    process.exitCode = 1;
    return;
  }
  try {
    assertCacheProfileBinding(
      JSON.parse(fs.readFileSync(dataPath, "utf-8")),
      opts.profile,
    );
  } catch (err) {
    if (/^PROFILE_/.test(String(err.message))) {
      console.error(`✗ ${err.message}`);
      process.exitCode = 1;
      return;
    }
    // 报告数据损坏：此处忽略，由后续合并逻辑按原口径报错
  }

  const manifestInfo = loadManifest(cacheDir);
  let blockResolution = { blocks: [], errors: [] };
  if (opts.blocks) {
    if (manifestInfo.error) {
      console.error(`✗ ${manifestInfo.error}；无法校验 --blocks。`);
      process.exitCode = 1;
      return;
    }
    blockResolution = resolveBlocks(manifestInfo, opts.blocks);
    if (blockResolution.errors.length) {
      for (const e of blockResolution.errors) console.error(`✗ --blocks ${e}`);
      process.exitCode = 1;
      return;
    }
  }
  if (
    !opts.dryRun &&
    !isCrossRoundLabel(opts.round) &&
    blockResolution.blocks.length > configSnapshot(cacheDir, PACKAGE_ROOT).maxChunks
  ) {
    console.error(
      `✗ --blocks 声明 ${blockResolution.blocks.length} 块，超过当前上限 ${configSnapshot(cacheDir, PACKAGE_ROOT).maxChunks}；请拆批，或按跨块轮（1/4b）提交。`,
    );
    process.exitCode = 1;
    return;
  }
  if (opts.round) {
    const mismatched = inputs
      .map((x) => path.basename(String(x || "")))
      .filter((name) => {
        const r = inferRoundFromInputs([name]);
        return r && r !== String(opts.round);
      });
    if (mismatched.length) {
      console.error(
        `✗ 输入文件名轮次与 --round ${opts.round} 不一致：${mismatched.join("、")}`,
      );
      process.exitCode = 1;
      return;
    }
  }
  if (opts.replace && readLedger(cacheDir).events.some((e) => e.action === "issues_add" || e.action === "audit_mark")) {
    console.error("✗ 已存在审查台账时禁用 --replace：整体替换会让覆盖矩阵失真。");
    console.error("  如需重建基线，请先归档/删除 审查台账.jsonl，或改用追加模式。");
    process.exitCode = 1;
    return;
  }

  console.info("=".repeat(60));
  console.info("  语义问题落盘（issues-add；程序化合并，不调模型）");
  console.info(`  缓存: ${cacheDir}`);
  console.info(`  模式: ${opts.replace ? "替换 issues[]" : "追加 issues[]"}`);

  // ① 解析全部 JSONL（有任何错误即不写盘，保证原子性）
  const parsed = [];
  const allErrors = [];
  const allWarnings = [];
  for (const raw of inputs) {
    const filePath = resolveInput(raw);
    if (!fs.existsSync(filePath)) {
      allErrors.push(`JSONL 不存在：${filePath}`);
      continue;
    }
    try {
      const r = parseIssuesJsonl(filePath);
      parsed.push(...r.entries);
      allErrors.push(...r.errors);
      allWarnings.push(...r.warnings);
      console.info(`  输入: ${path.basename(filePath)}（${r.entries.length} 条）`);
    } catch (err) {
      allErrors.push(`读取失败 ${path.basename(filePath)}：${shortJsonError(err)}`);
    }
  }
  const chunkManifestPath = path.join(cacheDir, "切块清单.json");
  // ①.55 假设条目分流（T10：kind=assumption 不进 issues 统计）
  const assumptionEntries = parsed.filter((e) => e.kind === "assumption");
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (parsed[i].kind === "assumption") parsed.splice(i, 1);
  }

  // ①.58 报告自检（T10）：弱建议 / 漂移摘录（告警级，不阻断）
  let sentenceTextMap = null;
  if (fs.existsSync(chunkManifestPath)) {
    try {
      const cm = JSON.parse(fs.readFileSync(chunkManifestPath, "utf-8"));
      sentenceTextMap = new Map();
      for (const c of cm || []) {
        for (const s of c.auditable_sentences || []) {
          sentenceTextMap.set(String(s.id), String(s.text || ""));
        }
      }
    } catch {
      /* 清单解析失败时跳过漂移校验 */
    }
  }
  const WEAK_SUGGESTION_RE = /(建议完善|建议优化|后续再定|视情况|进一步优化|酌情)/;
  for (const it of parsed) {
    const sug = String(it.suggestion || "");
    if (sug && WEAK_SUGGESTION_RE.test(sug)) {
      allWarnings.push(
        `WEAK_SUGGESTION：${it.rule_id || it.sentence_id || "(无)"} 建议疑似空泛（建议须写明改什么、怎么改）`,
      );
    }
    if (sentenceTextMap && it.sentence_id && sentenceTextMap.has(String(it.sentence_id))) {
      const sent = normalizeText(sentenceTextMap.get(String(it.sentence_id)));
      const no = normalizeText(it.original || "");
      if (no && sent && !sent.includes(no)) {
        allWarnings.push(
          `DRIFTED_QUOTE：${it.rule_id} original 与所在句不匹配（疑似漂移摘录）`,
        );
      }
    }
  }
  for (const w of allWarnings) console.warn(`! ${w}`);
  if (allErrors.length) {
    for (const e of allErrors) console.error(`✗ ${e}`);
    console.error("未写入任何文件；请修正 JSONL 后重试（勿手改 报告数据.json）。");
    process.exitCode = 1;
    return;
  }
  if (!parsed.length && !assumptionEntries.length) {
    if (!(opts.allowEmpty && blockResolution.blocks.length)) {
      console.error("JSONL 中没有有效条目，未写入。");
      console.error("  若这是“已审但零问题”的批次，请提供 --blocks 并加 --allow-empty（或改用 audit-mark）。");
      process.exitCode = 1;
      return;
    }
    const round = opts.round ? String(opts.round) : inferRoundFromInputs(inputs);
    const batch = opts.batch
      ? String(opts.batch)
      : inputs[0]
        ? path.basename(inputs[0]).replace(/\.jsonl$/i, "")
        : `R${round || "NA"}_EMPTY`;
    let total = 0;
    try {
      const d = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
      total = Array.isArray(d.issues) ? d.issues.length : 0;
    } catch {
      /* 后续合并会按原口径报损坏 */
    }
    try {
      await withCacheLock(cacheDir, async () => {
        await appendEvent(
          cacheDir,
          {
            action: "audit_mark",
            round,
            batch,
            inputs: inputs.map((x) => path.basename(x)),
            reviewed_blocks: blockResolution.blocks.map((b) => b.chunk_id),
            reviewed_block_labels: blockResolution.blocks.map((b) => b.label),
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
      console.info(
        `已登记空批次：轮${round || "未归轮"} · ${blockResolution.blocks.length} 块（未写报告数据）`,
      );
      return;
    } catch (err) {
      console.error(`✗ 空批次台账写入失败：${err.message}`);
      appendRejectedBatchLog(cacheDir, {
        action: "ledger_append_failed",
        source: "issues-add-empty",
        round: opts.round ? String(opts.round) : null,
        batch: opts.batch ? String(opts.batch) : null,
        inputs: inputs.map((x) => path.basename(x)),
        reviewed_blocks: blockResolution.blocks.map((b) => b.chunk_id),
        error: err.message,
      });
      process.exitCode = 1;
      return;
    }
  }

  // ①.5 句级回链校验：sentence_id 必须存在于切块清单（防幻觉产出混入报告数据）。
  // 失配条目隔离、不写盘（视为幻觉丢弃）；切块清单缺失/解析失败时跳过校验（仅告警）。
  const dryParseTotal = parsed.length;
  let dryIsolated = 0;
  let dryCovered = 0;
  let sentenceIds = null;
  if (fs.existsSync(chunkManifestPath)) {
    try {
      const chunkManifest = JSON.parse(
        fs.readFileSync(chunkManifestPath, "utf-8"),
      );
      sentenceIds = new Set(
        (chunkManifest || []).flatMap((c) =>
          Array.isArray(c.auditable_sentence_ids)
            ? c.auditable_sentence_ids
            : // 兼容旧缓存：早期清单未写 auditable_sentence_ids
              (c.auditable_sentences || []).map((s) => s.id),
        ),
      );
    } catch {
      console.warn("! 切块清单.json 无法解析，跳过句级回链校验");
    }
  }
  if (sentenceIds && sentenceIds.size) {
    const kept = [];
    let dropped = 0;
    for (const it of parsed) {
      const sid = String(it.sentence_id || "");
      if (sid && !sentenceIds.has(sid)) {
        dropped += 1;
        console.warn(
          `! 句子失配隔离：sentence_id "${sid}"（rule_id=${it.rule_id || "无"}）不在切块清单，疑似幻觉产出，未合并`,
        );
        continue;
      }
      kept.push(it);
    }
    if (dropped) {
      console.warn(
        `! 句级回链校验：共隔离 ${dropped} 条失配产出（未写入报告数据）`,
      );
      parsed.length = 0;
      parsed.push(...kept);
    }
    dryIsolated = dropped;
  }

  // ①.6 覆盖面阻断：非勾稽/完整性条目一次覆盖 >3 个正文块 → 整批退回（分轮纪律硬约束）。
  // 设计：无人工监督，违规必须让模型收到失败并自纠（拆批重跑），不能只告警等人处理。
  // 豁免：CHK_*/SKEL_* 条目跨块合法（勾稽合审轮/完整性标题树轮本来跨块），不计入统计；
  //       附件块（att_*）不计入正文块数（附件只进勾稽轮）。
  // 逃生口：PSA_DISABLE_COVERAGE_GUARD=1 关闭；切块清单缺失/解析失败时跳过校验（仅告警）。
  // 上限走配置生效链（env > 缓存 审查配置.json > 包 config.json > 默认 3；additive，默认行为不变）。
  const guardCfg = resolveEffective(
    "coverageGuard.maxChunks",
    cacheDir,
    PACKAGE_ROOT,
  );
  const COVERAGE_GUARD_MAX_CHUNKS = guardCfg.value;
  if (guardCfg.source !== "package" || guardCfg.value !== 3) {
    console.info(
      `  覆盖面护栏: ≤${COVERAGE_GUARD_MAX_CHUNKS} 块/提交（来源:${guardCfg.source}）`,
    );
  }
  if (
    process.env.PSA_DISABLE_COVERAGE_GUARD !== "1" &&
    fs.existsSync(chunkManifestPath)
  ) {
    let chunkOfSentence = null;
    try {
      const chunkManifest = JSON.parse(
        fs.readFileSync(chunkManifestPath, "utf-8"),
      );
      chunkOfSentence = new Map();
      for (const c of chunkManifest || []) {
        const cid = String(c.chunk_id || "");
        if (!cid) continue;
        const sids = Array.isArray(c.auditable_sentence_ids)
          ? c.auditable_sentence_ids
          : // 兼容旧缓存：早期清单未写 auditable_sentence_ids
            (c.auditable_sentences || []).map((s) => s.id);
        for (const sid of sids) {
          if (!chunkOfSentence.has(String(sid))) {
            chunkOfSentence.set(String(sid), cid);
          }
        }
      }
    } catch {
      console.warn("! 切块清单.json 无法解析，跳过覆盖面校验");
    }
    if (chunkOfSentence && chunkOfSentence.size) {
      const isExempt = (rid) => /^(CHK|SKEL)_/i.test(String(rid || ""));
      const coveredChunks = new Set();
      let guardedEntries = 0;
      for (const it of parsed) {
        if (isExempt(it.rule_id)) continue;
        const sid = String(it.sentence_id || "");
        if (!sid) continue; // 无句级编号的条目不参与块统计
        const cid = chunkOfSentence.get(sid);
        if (!cid || /^att_/i.test(cid)) continue;
        coveredChunks.add(cid);
        guardedEntries += 1;
      }
      dryCovered = coveredChunks.size;
      if (coveredChunks.size > COVERAGE_GUARD_MAX_CHUNKS) {
        const ruleDist = {};
        for (const it of parsed) {
          const rid = String(it.rule_id || "(无)");
          ruleDist[rid] = (ruleDist[rid] || 0) + 1;
        }
        console.error(
          `✗ 覆盖面阻断：本次提交覆盖 ${coveredChunks.size} 个正文块（上限 ${COVERAGE_GUARD_MAX_CHUNKS}），违反逐块审查纪律，整批未写入报告数据。`,
        );
        console.error(`  覆盖块: ${[...coveredChunks].join("、")}`);
        console.error(
          "  修正: 按块分批提交——每轮只审 1 个切块、问题追加后即跑一次 issues-add；勾稽/完整性轮（CHK_*/SKEL_*）跨块豁免，附件按组分批。",
        );
        // 被拒批次全量记日志（追溯：拦截是否正常工作/模型自纠是否成功）
        try {
          const logLine =
            JSON.stringify({
              time: new Date().toISOString(),
              action: "coverage_reject",
              inputs: inputs.map((x) => path.basename(resolveInput(x))),
              entries: parsed.length,
              guardedEntries,
              coveredChunks: [...coveredChunks],
              ruleDist,
            }) + "\n";
          fs.appendFileSync(
            path.join(cacheDir, "rejected_batches.log"),
            logLine,
            "utf-8",
          );
        } catch {
          // 日志写失败不改变拒绝结果
        }
        process.exitCode = 1;
        return;
      }
      if (coveredChunks.size) {
        console.info(
          `  覆盖面校验: 非勾稽/完整性条目覆盖 ${coveredChunks.size} 个正文块（≤${COVERAGE_GUARD_MAX_CHUNKS}，通过）`,
        );
      }
    }
  }

  // ①.7 试审判卷（--dry-run）：校验全走一遍，不写 报告数据.json（审前校准定值用）
  if (opts.dryRun) {
    const drifted = allWarnings.filter((w) => w.startsWith("DRIFTED_QUOTE"))
      .length;
    const weak = allWarnings.filter((w) => w.startsWith("WEAK_SUGGESTION"))
      .length;
    const pass =
      drifted === 0 && dryIsolated === 0 && allErrors.length === 0;
    console.info("-".repeat(60));
    console.info("  试审判卷（--dry-run；未写 报告数据.json）");
    console.info(
      `  输入条数: ${dryParseTotal} · 参与判卷: ${parsed.length} · 解析错误: ${allErrors.length}`,
    );
    console.info(`  句级回链: 隔离 ${dryIsolated} 条（幻觉句）`);
    console.info(`  漂移摘录: ${drifted} 条 · 弱建议: ${weak} 条`);
    console.info(
      `  覆盖正文块: ${dryCovered}（护栏 ≤${COVERAGE_GUARD_MAX_CHUNKS}）`,
    );
    console.info(
      pass
        ? "  判卷结论: ✓ 通过（可作为定值依据）"
        : "  判卷结论: ✗ 不通过（按审前校准规则降档重试）",
    );
    return;
  }

  // ② 合并 + 去重 + 归一（与 report 同一代码路径，统计自动重算）
  const layoutCfg = readLayoutConfigEnabled();
  const profileName =
    (opts.profile && String(opts.profile).trim()) ||
    layoutCfg.defaultProfile ||
    null;
  const profile = resolveProfile(PACKAGE_ROOT, profileName);
  const rulesById = Object.fromEntries(
    loadRulesForProfile(
      profile,
      path.resolve(opts.rulesDir || DEFAULT_RULES),
    ).map((r) => [r.id, r]),
  );
  if (!blockResolution.blocks.length) {
    console.warn(
      "! 未提供 --blocks：台账只能记录问题命中的块，零问题块不可见；建议补 --blocks，零问题批次用 audit-mark。",
    );
  }
  if (!opts.round) {
    console.warn("! 未提供 --round：将尝试从文件名解析；仍失败则记为未归轮。");
  }
  const driftedCount = allWarnings.filter((w) => w.startsWith("DRIFTED_QUOTE")).length;
  let mergeBefore = 0;
  let mergeTotal = 0;
  let mergeAdded = 0;
  let mergeFailed = false;

  await withCacheLock(cacheDir, async () => {
    let report;
    try {
      report = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
    } catch (err) {
      console.error(`✗ 报告数据.json 解析失败：${shortJsonError(err)}`);
      console.error(
        "  缓存已损坏：重跑 audit 重建缓存后，再用本命令合并语义 JSONL（JSONL 无需改动）。",
      );
      process.exitCode = 1;
      mergeFailed = true;
      return;
    }
    const before = (report.issues || []).length;
    report.issues = opts.replace ? parsed : [...(report.issues || []), ...parsed];
    report.issues = dedupeIssues(report.issues);
    // 状态机迁移（T8）：open / pending_fix / fixed / persist / waived
    for (const it of report.issues || []) {
      if (!it.status) it.status = "open";
      if (!it.review_round) it.review_round = 1;
      if (!it.last_seen_sentence_id) it.last_seen_sentence_id = it.sentence_id || "";
      if (it.due_date == null) it.due_date = "";
      if (it.waive_reason == null) it.waive_reason = "";
    }
    // 假设区（T10）：不进问题统计
    if (assumptionEntries.length) {
      report.assumptions = [
        ...(Array.isArray(report.assumptions) ? report.assumptions : []),
        ...assumptionEntries.map((a) => ({
          text: a.text,
          source: a.source || "",
          added_at: new Date().toISOString(),
        })),
      ];
    }

    report = normalizeReport(report, rulesById);
    writeJson(dataPath, report);
    mergeBefore = before;
    mergeTotal = report.issues.length;
    mergeAdded = report.issues.length - before;

    try {
      const round = opts.round ? String(opts.round) : inferRoundFromInputs(inputs);
      const batch = opts.batch
        ? String(opts.batch)
        : inputs[0]
          ? path.basename(inputs[0]).replace(/\.jsonl$/i, "")
          : null;
      const declaredBlocks = blockResolution.blocks.map((b) => b.chunk_id);
      const foundChunks = [...findFoundChunks(parsed, manifestInfo)];
      if (declaredBlocks.length) {
        const mismatched = foundChunks.filter((id) => !declaredBlocks.includes(id));
        if (mismatched.length) {
          console.warn(
            `! ${mismatched.length} 个问题命中块不在 --blocks 声明中；台账以声明块为准，请核对。`,
          );
        }
      }
      await appendEvent(
        cacheDir,
        {
          action: "issues_add",
          round,
          batch,
          inputs: inputs.map((x) => path.basename(x)),
          reviewed_blocks: declaredBlocks.length ? declaredBlocks : foundChunks,
          reviewed_block_labels: blockResolution.blocks.map((b) => b.label),
          reviewed_blocks_source: declaredBlocks.length ? "declared" : "issues_only",
          found_chunks: foundChunks,
          added: mergeAdded,
          duplicates: Math.max(0, parsed.length - mergeAdded),
          total: mergeTotal,
          quality: {
            drifted: driftedCount,
            isolated: dryIsolated,
            rejected: false,
          },
          config: configSnapshot(cacheDir, PACKAGE_ROOT),
          mode: opts.replace ? "replace" : "append",
        },
        { locked: true },
      );
    } catch (err) {
      console.warn(`! 台账写入失败：${err.message}`);
      console.warn(
        `  报告数据已合并，但覆盖记录缺失；修复后运行 pda.cmd audit-repair --cache-dir "${cacheDir}" 补记。`,
      );
      appendRejectedBatchLog(cacheDir, {
        action: "ledger_append_failed",
        source: "issues-add",
        round: opts.round ? String(opts.round) : null,
        batch: opts.batch ? String(opts.batch) : null,
        inputs: inputs.map((x) => path.basename(x)),
        reviewed_blocks: blockResolution.blocks.map((b) => b.chunk_id),
        found_chunks: [...findFoundChunks(parsed, manifestInfo)],
        error: err.message,
      });
    }
  });
  if (mergeFailed) return;

  console.info(
    `  合并: ${mergeBefore} → ${mergeTotal} 条（去重后；新增 ${mergeAdded}）`,
  );
  console.info("  统计已按 issues 重算（issue_stats / issue_count）。");
  console.info(`  下一步: pda report --cache-dir "${cacheDir}"`);
  console.info("=".repeat(60));
}

/** 最新修订目录（vN 最大者）；无修订返回 null */
function latestRevisionLabel(cacheDir) {
  const root = path.join(cacheDir, "修订");
  let max = 0;
  if (fs.existsSync(root)) {
    for (const name of fs.readdirSync(root)) {
      const m = name.match(/^v(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return max >= 2 ? `v${max}` : null;
}

/** 确认版次：显式 > 最新修订目录 > 当前指针 > 初审（null） */
function resolveConfirmRevision(cacheDir, explicit) {
  if (explicit) {
    const rev = String(explicit).trim();
    if (!/^v\d+$/.test(rev)) {
      throw new Error(`版次号格式应为 vN（收到 "${rev}"）`);
    }
    if (!fs.existsSync(path.join(cacheDir, "修订", rev))) {
      throw new Error(`修订版次不存在：${rev}（先 diff-audit / proposal-apply）`);
    }
    return rev;
  }
  const latest = latestRevisionLabel(cacheDir);
  if (latest) return latest;
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(cacheDir, "修订", "当前.json"), "utf-8"));
    return cur?.revision || cur?.version || null;
  } catch {
    return null;
  }
}

export async function runIssuesConfirmCommand(opts) {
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
  if (!fs.existsSync(opts.input)) {
    console.error(`✗ 确认清单不存在：${opts.input}`);
    process.exitCode = 1;
    return;
  }
  let confirms;
  try {
    confirms = JSON.parse(fs.readFileSync(opts.input, "utf-8"));
    if (!Array.isArray(confirms)) throw new Error("须为 JSON 数组");
  } catch (err) {
    console.error(`✗ 确认清单解析失败：${err.message}`);
    process.exitCode = 1;
    return;
  }
  let confirmRev;
  try {
    confirmRev = resolveConfirmRevision(cacheDir, opts.revision);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const data = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
  migrateIssueStatuses(data.issues);
  const errors = [];
  const applied = [];
  for (const c of confirms) {
    const rid = String(c.rule_id || "").trim();
    const sid = String(c.sentence_id || "").trim();
    const action = String(c.action || "").trim();
    const note = String(c.note || "").trim();
    let hits = data.issues.filter((i) => i.rule_id === rid);
    if (sid) hits = hits.filter((i) => i.sentence_id === sid);
    if (!hits.length) {
      errors.push(`未找到问题：${rid}${sid ? ` @ ${sid}` : ""}`);
      continue;
    }
    if (hits.length > 1 && !sid) {
      errors.push(`${rid} 命中多条，请附 sentence_id 消歧`);
      continue;
    }
    const it = hits[0];
    if (action === "fixed") {
      if (it.status !== "pending_fix") {
        errors.push(`${rid}：仅 pending_fix 可置 fixed（当前 ${it.status}）`);
        continue;
      }
      it.status = "fixed";
    } else if (action === "persist") {
      if (!["pending_fix", "open"].includes(it.status)) {
        errors.push(`${rid}：当前状态 ${it.status} 不允许置 persist`);
        continue;
      }
      it.status = "persist";
    } else if (action === "open") {
      if (it.status !== "pending_fix") {
        errors.push(`${rid}：当前状态 ${it.status} 不允许打回 open`);
        continue;
      }
      it.status = "open";
    } else if (action === "waived") {
      if (!note) {
        errors.push(`${rid}：waived 必须给原因（note）`);
        continue;
      }
      it.status = "waived";
      it.waive_reason = note;
    } else {
      errors.push(`${rid}：未知动作 "${action}"（fixed|persist|open|waived）`);
      continue;
    }
    it.confirm = {
      action,
      at: new Date().toISOString(),
      operator: String(c.operator || opts.operator || ""),
      note,
    };
    if (c.due_date) it.due_date = String(c.due_date);
    applied.push({ rule_id: rid, action });
  }
  if (errors.length) {
    for (const e of errors) console.error(`✗ ${e}`);
    console.error("确认清单存在错误，本轮未写盘（修复后重跑 issues-confirm）。");
    process.exitCode = 1;
    return;
  }
  writeJson(dataPath, data);
  try {
    await appendEvent(cacheDir, {
      action: "issues_confirm",
      revision: confirmRev,
      applied: applied.length,
      total: (data.issues || []).length,
    });
  } catch (err) {
    console.warn(`! 台账写入失败：${err.message}`);
  }
  console.info("=".repeat(60));
  console.info(`  人工确认落盘：${applied.length} 条`);
  for (const a of applied) console.info(`    · ${a.rule_id} → ${a.action}`);
  // 核心数据归集（T16a）：终审后的状态迁移快照（版次取最新修订目录，避免当前指针滞后）
  const icRev = confirmRev;
  // 确认清单随版留痕：复制到 修订/<版次>/，由 snapshotCoreArtifacts 一并归集
  try {
    const revLabel = icRev || "初审";
    const archiveDir = ensureDir(path.join(cacheDir, "修订", revLabel));
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 23);
    const archivePath = path.join(archiveDir, `确认清单_${stamp}.json`);
    fs.copyFileSync(path.resolve(opts.input), archivePath);
    console.info(`  确认清单归档: ${archivePath}`);
  } catch (err) {
    console.warn(`! 确认清单归档失败（不阻断）：${err.message}`);
  }
  const icReportDir = ensureDir(resolveReportDir({ ...opts, revision: icRev }, stemFromPath(cacheDir)));
  const icSnap = snapshotCoreArtifacts(icReportDir, cacheDir, { revision: icRev, includeRevision: true });
  writeWorkspaceReadme(cacheDir);
  if (icSnap) console.info(`  归集: ${icSnap} 项核心业务数据 → ${path.join(icReportDir, "过程数据")}`);
  console.info(
    `  下一步: pda.cmd report --cache-dir "${cacheDir}" --profile <类>${icRev ? ` --revision ${icRev}` : ""}`,
  );
  console.info("=".repeat(60));
}

export function registerIssuesAddCommand(program) {
  program
    .command("issues-add")
    .description(
      "语义问题 JSONL（每行一条）→ 合并进 缓存「报告数据.json」的 issues[]（程序化写盘；Agent 勿手改该 JSON）",
    )
    .requiredOption(
      "-i, --input <path>",
      "语义问题 JSONL 文件（每行一条 issue；可多次传入）",
      collectOption,
      [],
    )
    .option("-c, --cache-dir <dir>", "缓存目录（含 报告数据.json）")
    .option("--stem <name>", "文档名（无扩展名），用于推断 缓存/<文档名>")
    .option("-p, --profile <name>", "类别档案名（与 audit 保持一致，用于回填分类规则描述）")
    .option("--round <label>", "轮次标签（如 2、3、4b）；缺省尝试从文件名解析")
    .option("--batch <id>", "批次 ID（如 R2_B02）；缺省取输入文件名")
    .option(
      "--blocks <list>",
      "本批实际审过的块（如 块_022,块_023 或 chunk_id）；用于零问题块覆盖",
    )
    .option(
      "--allow-empty",
      "配合 --blocks 登记“已审但零问题”的空批次",
      false,
    )
    .option(
      "--replace",
      "用 JSONL 整体替换 issues[]（默认追加；有台账时禁用）",
      false,
    )
    .option(
      "--dry-run",
      "试审判卷：完整走校验（JSON/回链/漂移/覆盖面），不写 报告数据.json（审前校准用）",
      false,
    )
    .action(async (opts) => {
      await runIssuesAddCommand(opts);
    });
}

export function registerIssuesConfirmCommand(program) {
  program
    .command("issues-confirm")
    .description(
      "人工确认落盘（T8）：pending_fix → fixed / persist / open（打回）；waived 须附原因。fixed 仅此入口；确认清单按版次归档。",
    )
    .requiredOption("-i, --input <path>", "确认清单 JSON（数组：{rule_id, sentence_id?, action, note?, due_date?, operator?}）")
    .option("-c, --cache-dir <dir>", "缓存目录")
    .option("--stem <name>", "文档名（无扩展名），用于推断 缓存/<文档名>")
    .option("--revision <name>", "版次号（缺省取最新修订目录；初审留空）")
    .option("--operator <name>", "操作人（写入确认记录）")
    .action(async (opts) => {
      await runIssuesConfirmCommand(opts);
    });
}
