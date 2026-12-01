/**
 * 审查核心信息台账（阶段化视图）：
 * - 审前校准：数据源范围 / 审查规则 / 校验标准 / 基准配置 / 校准时间
 * - 审查执行：批次时间节点、覆盖块、板块覆盖、当前进度
 * - 审查收尾：报告状态、输出时间、核心摘要、产出物核验
 * - 全流程：逐步耗时（分钟级）、阶段耗时、信息断点体检、续审/重审/调整选项
 *
 * 只读派生：全部信息来自 审查台账.jsonl / 报告数据.json / 切块清单.json /
 * 报告产出物，不新增重复存储；旧台账无阶段字段时降级为推断并标注。
 */
import fs from "node:fs";
import path from "node:path";
import { computeReqVerdict } from "./report/report_normalize.js";

const CALIBRATION_ACTIONS = new Set(["audit", "calibration_config"]);
const EXECUTION_ACTIONS = new Set(["issues_add", "audit_mark", "reaudit"]);
const WRAPUP_ACTIONS = new Set([
  "report",
  "annotate",
  "issues_confirm",
  "proposal_apply",
  "proposal_rollback",
]);
const OTHER_ACTION_LABELS = {
  repair: "台账修复",
  ledger_snapshot: "台账压缩快照",
  rotation: "台账轮转归档",
  ledger_append_failed: "台账写入失败",
};

function toMs(v) {
  const t = Date.parse(String(v || ""));
  return Number.isFinite(t) ? t : null;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function diffMin(fromMs, toMs) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.max(0, round1((toMs - fromMs) / 60000));
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function asIds(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === "string" ? x : x?.chunk_id))
    .map((x) => String(x || ""))
    .filter(Boolean);
}

function blockIdsOf(e) {
  if (Array.isArray(e?.reviewed_blocks)) return asIds(e.reviewed_blocks);
  if (Array.isArray(e?.found_chunks)) return asIds(e.found_chunks);
  return [];
}

function blockLabelsOf(e) {
  if (Array.isArray(e?.reviewed_block_labels) && e.reviewed_block_labels.length) {
    return e.reviewed_block_labels.map((x) => String(x));
  }
  return blockIdsOf(e);
}

function phaseOf(e) {
  if (e?.phase?.id) return String(e.phase.id);
  const a = String(e?.action || "");
  if (CALIBRATION_ACTIONS.has(a)) return "calibration";
  if (EXECUTION_ACTIONS.has(a)) return "execution";
  if (WRAPUP_ACTIONS.has(a)) return "wrapup";
  return "other";
}

export const PHASE_LABELS = {
  calibration: "审前校准",
  execution: "审查执行",
  wrapup: "审查收尾",
  other: "台账维护",
};

export const PHASE_STATUS_LABELS = {
  not_started: "未开始",
  in_progress: "进行中",
  complete: "已完成",
  partial: "部分完成",
  pending_confirmation: "待确认",
};

function sortEvents(events) {
  return (events || [])
    .map((e, i) => ({ e, i, t: toMs(e?.ts) }))
    .sort((a, b) => {
      if (a.t != null && b.t != null && a.t !== b.t) return a.t - b.t;
      const sa = Number(a.e?.seq);
      const sb = Number(b.e?.seq);
      if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
      return a.i - b.i;
    })
    .map((x) => x.e);
}

function actionLabel(e) {
  const a = String(e?.action || "");
  const round = e?.revision ? `修订 ${e.revision}` : e?.round ? `轮${e.round}` : "未归轮";
  const batch = e?.batch ? ` · ${e.batch}` : "";
  switch (a) {
    case "audit":
      return e?.mode === "keep"
        ? "审前校准（保留旧数据重建基线）"
        : "审前校准（预处理 / 切块 / 结构勾稽）";
    case "calibration_config":
      return `审查配置定值（${Object.keys(e?.applied || {}).join(" / ") || e?.source_command || "配置校准"}）`;
    case "issues_add":
      return `提交语义问题（${round}${batch}）`;
    case "audit_mark":
      return `零问题批次登记（${round}${batch}）`;
    case "reaudit":
      return `修订复审（${round}${batch}）`;
    case "report":
      return e?.revision ? `生成修订对照报告（${e.revision}）` : "生成审查报告";
    case "annotate":
      return e?.revision ? `生成标注副本（${e.revision}）` : "生成标注副本";
    case "issues_confirm":
      return "人工确认落盘";
    case "proposal_apply":
      return "应用修订提案";
    case "proposal_rollback":
      return "回滚修订提案";
    default:
      return OTHER_ACTION_LABELS[a] || a || "事件";
  }
}

/** 审前校准基准：优先台账快照，旧台账降级为报告数据推断 */
function buildCalibration(sorted, ctx) {
  const audits = sorted.filter((e) => String(e.action || "") === "audit");
  const lastAudit = audits.length ? audits[audits.length - 1] : null;
  const latest = [...audits].reverse().find((e) => e?.calibration) || lastAudit;
  if (latest?.calibration) {
    return {
      source: "ledger",
      calibrated_at:
        latest.phase?.finished_at || latest.calibration.calibrated_at || latest.ts || null,
      confidence: "high",
      data: latest.calibration,
      event_seq: latest.seq ?? null,
    };
  }
  const d = ctx.reportData || null;
  if (!d) return null;
  const config = ctx.config || {};
  const plan = ctx.planInfo?.plan;
  return {
    source: "derived",
    calibrated_at: d.timestamp || latest?.ts || null,
    confidence: "low",
    event_seq: latest?.seq ?? null,
    data: {
      calibrated_at: d.timestamp || latest?.ts || null,
      source: "derived_from_report_data",
      data_sources: {
        document: {
          name: d.source_file ? path.basename(String(d.source_file)) : null,
          path: d.source_file || null,
          doc_hash: d.doc_hash || null,
          document_title: d.document_title || null,
        },
        attachments: [],
        attachment_count: null,
        chunks: {
          total: ctx.manifest?.chunks?.length ?? null,
          text: null,
          attachment: null,
        },
        sentences: d.coverage?.total_sentences ?? null,
        auditable_total: d.coverage?.auditable_total ?? null,
        unit_mode: d.coverage?.unit_mode || null,
      },
      rules: {
        profile: { name: d.profile?.name || null, slug: d.profile?.slug || null },
        base_dir: null,
        category_dirs: [],
        category_rule_count: d.profile?.category_rules ?? null,
        total_rule_count: d.rule_count ?? null,
        rule_ids: null,
        rule_version: d.rule_version || null,
      },
      standards: {
        max_chunks: config.maxChunks ?? null,
        max_parallel: config.maxParallel ?? null,
        config_sources: config.sources || null,
        review_plan: plan
          ? { source: ctx.planInfo.source, rounds: plan.rounds || [] }
          : null,
        skeleton: d.profile
          ? {
              enabled: Boolean(d.profile.skeleton_enabled),
              matched: d.profile.skeleton_matched ?? null,
              missing: d.profile.skeleton_missing ?? null,
            }
          : null,
        note: "旧台账无校准快照，基准信息由 报告数据.json 推断",
      },
    },
  };
}

function buildBatches(sorted, executionStartMs, ctx) {
  const exec = sorted.filter((e) => EXECUTION_ACTIONS.has(String(e.action || "")));
  let prevMs = executionStartMs;
  const cumulative = new Set();
  const knownIds = ctx.manifest?.byId;
  return exec.map((e) => {
    const t = toMs(e.ts);
    const ids = blockIdsOf(e).filter((id) => !knownIds || knownIds.has(id));
    for (const id of ids) cumulative.add(id);
    const gap = t != null && prevMs != null ? diffMin(prevMs, t) : null;
    if (t != null) prevMs = t;
    return {
      seq: e.seq ?? null,
      ts: e.ts || null,
      action: e.action || null,
      revision: e.revision || null,
      round: e.round ?? e.revision ?? null,
      batch: e.batch || null,
      blocks: blockLabelsOf(e),
      block_count: blockIdsOf(e).length,
      found_chunks: Array.isArray(e.found_chunks) ? e.found_chunks.length : null,
      added: numOrNull(e.added),
      new_issues: numOrNull(e.new_issues),
      total: numOrNull(e.total),
      quality: e.quality || null,
      inputs: Array.isArray(e.inputs) ? e.inputs.map(String) : [],
      mode: e.mode || null,
      inferred: Boolean(e.inferred),
      gap_min: gap,
      cumulative_blocks: cumulative.size,
    };
  });
}

function buildSections(manifest, reviewedSet) {
  const map = new Map();
  for (const c of manifest?.chunks || []) {
    const sec =
      Array.isArray(c.section_path) && c.section_path.length
        ? String(c.section_path[0])
        : "（未分章）";
    if (!map.has(sec)) map.set(sec, { section: sec, total: 0, reviewed: 0 });
    const s = map.get(sec);
    s.total += 1;
    if (reviewedSet.has(c.chunk_id)) s.reviewed += 1;
  }
  return [...map.values()]
    .map((s) => ({
      ...s,
      pending: s.total - s.reviewed,
      rate: s.total ? round1((s.reviewed / s.total) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total || a.section.localeCompare(b.section));
}

function fileInfo(p) {
  if (!p) return null;
  try {
    const st = fs.statSync(p);
    return {
      path: p,
      file: path.basename(p),
      exists: true,
      bytes: st.size,
      mtime: new Date(st.mtimeMs).toISOString(),
    };
  } catch {
    return { path: p, file: path.basename(p), exists: false, bytes: null, mtime: null };
  }
}

function guessReportDirs(cacheDir, reportData, revision) {
  if (!cacheDir) return [];
  const parent = path.dirname(cacheDir);
  const wsName = path.basename(parent);
  if (wsName !== "审核工作区" && wsName !== "缓存") return [];
  const workspace = path.dirname(parent);
  const stems = new Set();
  if (reportData?.source_file) {
    const src = String(reportData.source_file);
    stems.add(path.basename(src, path.extname(src)));
  }
  stems.add(path.basename(cacheDir));
  const dirs = [];
  for (const stem of stems) {
    dirs.push(path.join(workspace, "审核结果", stem, revision || "初审"));
    dirs.push(path.join(workspace, "审核结果", stem));
  }
  return [...new Set(dirs)];
}

function pickReportDir(cacheDir, reportData, revision, explicit) {
  const candidates = [explicit, ...guessReportDirs(cacheDir, reportData, revision)].filter(
    Boolean,
  );
  const existing = candidates.find((d) => {
    try {
      return fs.statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
  return {
    dir: existing || candidates[0] || null,
    candidates,
  };
}

function summarizeRubric(rubric) {
  if (!rubric || typeof rubric !== "object") return null;
  return {
    overall: rubric.overall || null,
    overallText: rubric.overallText || null,
    dims: Array.isArray(rubric.dims)
      ? rubric.dims.map((d) => ({
          name: d.name,
          verdict: d.verdict,
          label: d.label || d.verdictLabel || d.verdict,
        }))
      : [],
    thin: rubric.thinCount ?? null,
    broken: rubric.brokenCount ?? null,
    adequate: rubric.adequateCount ?? null,
  };
}

function summarizeIssues(reportData) {
  const issues = Array.isArray(reportData?.issues) ? reportData.issues : [];
  const statusCounts = { open: 0, pending_fix: 0, fixed: 0, persist: 0, waived: 0 };
  for (const it of issues) {
    const s = String(it?.status || "open");
    if (statusCounts[s] != null) statusCounts[s] += 1;
  }
  return {
    issue_count: numOrNull(reportData?.issue_count) ?? issues.length,
    severity_stats: reportData?.severity_stats || null,
    issue_stats: reportData?.issue_stats || null,
    status_counts: statusCounts,
    conclusion: computeReqVerdict(reportData),
    rubric: summarizeRubric(reportData?.rubric),
  };
}

function buildExecution(sorted, calibrationEndMs, ctx) {
  const exec = sorted.filter((e) => EXECUTION_ACTIONS.has(String(e.action || "")));
  const reviewedSet = new Set();
  for (const e of exec) {
    for (const id of blockIdsOf(e)) {
      if (!ctx.manifest?.byId || ctx.manifest.byId.has(id)) reviewedSet.add(id);
    }
  }
  const allBatches = buildBatches(sorted, calibrationEndMs, ctx);
  const revisionScope = ctx.revisionId ? ctx.status?.revision || null : null;
  const batches = revisionScope
    ? allBatches.filter((b) => String(b.revision || "") === String(ctx.revisionId))
    : allBatches;
  const last = batches.length ? batches[batches.length - 1] : null;
  const totalBlocks = revisionScope
    ? numOrNull(revisionScope.total) ?? 0
    : ctx.manifest?.chunks?.length ?? 0;
  const issueTotal =
    numOrNull(ctx.reportData?.issue_count) ??
    (Array.isArray(ctx.reportData?.issues) ? ctx.reportData.issues.length : 0);
  // 全量查看按“唯一未覆盖块”计算；修订版次沿用 changed_blocks 的已审/待审数
  const reviewedCount = revisionScope
    ? numOrNull(revisionScope.reviewed) ?? 0
    : reviewedSet.size;
  const pending = revisionScope
    ? numOrNull(revisionScope.pending) ?? 0
    : Math.max(0, totalBlocks - reviewedSet.size);
  const unknown = revisionScope ? numOrNull(revisionScope.unknown) ?? 0 : numOrNull(ctx.status?.unknown) ?? 0;
  let status = "not_started";
  if (batches.length) {
    status = pending > 0 || unknown > 0 ? "in_progress" : "complete";
    if (revisionScope && revisionScope.status === "unknown") status = "pending_confirmation";
    else if (ctx.status?.mode === "inferred" && unknown > 0) status = "pending_confirmation";
  }
  return {
    status,
    started_at: batches.length ? batches[0].ts || null : null,
    phase_started_at: calibrationEndMs != null ? new Date(calibrationEndMs).toISOString() : null,
    last_event_at: batches.length ? batches[batches.length - 1].ts || null : null,
    duration_min: batches.length
      ? diffMin(calibrationEndMs, toMs(batches[batches.length - 1].ts))
      : null,
    reviewed_blocks: reviewedCount,
    total_blocks: totalBlocks,
    reviewed_rate: totalBlocks ? round1((reviewedCount / totalBlocks) * 100) : 0,
    issue_total: issueTotal,
    pending,
    unknown,
    submissions: batches.length,
    current: ctx.status?.next
      ? {
          round: ctx.status.next.round,
          batch: ctx.status.next.batch,
          blocks: ctx.status.next.blocks || [],
          text: ctx.status.next.batch_hint || "",
          command: ctx.status.next.command || "",
        }
      : null,
    last_batch: last,
    batches,
    sections: revisionScope ? [] : buildSections(ctx.manifest, reviewedSet),
  };
}

function buildWrapup(sorted, executionEndMs, ctx) {
  const allWrap = sorted.filter((e) => WRAPUP_ACTIONS.has(String(e.action || "")));
  const wrap = ctx.revisionId
    ? allWrap.filter((e) => String(e.revision || "") === String(ctx.revisionId))
    : allWrap;
  const reports = wrap.filter((e) => String(e.action || "") === "report");
  const latestReport = reports.length ? reports[reports.length - 1] : null;
  const revision = ctx.revisionId || null;
  // 旧版落位兼容：旧报告可能直接放在 审核结果/<文档名>/（无版次子目录）或缓存目录
  const picked = pickReportDir(
    ctx.cacheDir,
    ctx.reportData,
    revision || latestReport?.revision,
    latestReport?.report?.report_dir || null,
  );
  const reportDir = picked.dir;
  const rawOutputs = [];
  if (latestReport) {
    const list =
      latestReport?.report?.outputs ||
      (Array.isArray(latestReport.outputs) ? latestReport.outputs : []);
    for (const o of list) rawOutputs.push({ o, report: latestReport });
  }
  const resolveOutput = (o, fallbackDirs) => {
    if (typeof o === "string") {
      const candidates = fallbackDirs
        .filter(Boolean)
        .map((d) => path.join(d, o))
        .concat([o]);
      const hit = candidates.find((p) => fs.existsSync(p));
      return fileInfo(hit || candidates[0] || o);
    }
    if (o?.path) return fileInfo(o.path);
    if (!o?.file) return null;
    const candidates = fallbackDirs
      .filter(Boolean)
      .map((d) => path.join(d, o.file))
      .concat([o.file]);
    const hit = candidates.find((p) => fs.existsSync(p));
    return fileInfo(hit || candidates[0] || o.file);
  };
  const fallbackDirs = [
    ...picked.candidates,
    reportDir ? path.dirname(reportDir) : null,
    ctx.cacheDir,
  ];
  const outputs = rawOutputs
    .map(({ o, report }) => {
      const ownDir = report?.report?.report_dir || null;
      const dirs = [
        ownDir,
        ownDir ? path.dirname(ownDir) : null,
        ...fallbackDirs,
      ].filter(Boolean);
      return resolveOutput(o, [...new Set(dirs)]);
    })
    .filter(Boolean);
  const annotateEvents = wrap.filter((e) => String(e.action || "") === "annotate");
  const latestAnnotate = annotateEvents.length
    ? annotateEvents[annotateEvents.length - 1]
    : null;
  const annotateOut = latestAnnotate
    ? latestAnnotate.output_path
      ? fileInfo(latestAnnotate.output_path)
      : latestAnnotate.outputs?.[0]
        ? resolveOutput(latestAnnotate.outputs[0], fallbackDirs)
        : null
    : null;
  const summaryEvent = latestReport?.report?.summary || null;
  const summary = summaryEvent
    ? { ...summaryEvent, derived: false }
    : { ...summarizeIssues(ctx.reportData), derived: true };
  let reportStatus = "not_generated";
  if (latestReport) {
    const missing = outputs.some((o) => o && !o.exists);
    reportStatus = missing ? "outputs_missing" : latestReport.partial ? "partial" : "generated";
  }
  const generatedAt =
    latestReport?.report?.generated_at ||
    latestReport?.phase?.finished_at ||
    latestReport?.ts ||
    outputs.find((o) => o?.exists)?.mtime ||
    annotateOut?.mtime ||
    null;
  return {
    status: latestReport || latestAnnotate ? "in_progress" : "not_started",
    report_status: reportStatus,
    generated_at: generatedAt,
    duration_min: wrap.length
      ? diffMin(executionEndMs, toMs(wrap[wrap.length - 1].ts))
      : null,
    report_duration_min: numOrNull(latestReport?.phase?.duration_min),
    report_count: reports.length,
    last_report_at: latestReport?.ts || null,
    report_dir: reportDir,
    outputs,
    annotate: latestAnnotate
      ? {
          at: latestAnnotate.ts || null,
          output: annotateOut,
          issue_count: numOrNull(latestAnnotate.issue_count),
          anchored: numOrNull(latestAnnotate.anchored),
        }
      : null,
    summary,
  };
}

function buildPhases(calibration, execution, wrapup, sorted) {
  const calEvents = sorted.filter((e) => phaseOf(e) === "calibration");
  const execEvents = sorted.filter((e) => phaseOf(e) === "execution");
  const wrapEvents = sorted.filter((e) => phaseOf(e) === "wrapup");
  const firstWrapAt = wrapEvents.length ? wrapEvents[0].ts || null : null;
  const wrapStatus =
    wrapup.report_status === "generated" || wrapup.report_status === "partial"
      ? "complete"
      : wrapup.status === "in_progress"
        ? "in_progress"
        : "not_started";
  const firstCal = calEvents.length ? calEvents[0] : null;
  const lastCal = calEvents.length ? calEvents[calEvents.length - 1] : null;
  const calStartedAt =
    firstCal?.phase?.started_at || firstCal?.ts || calibration?.calibrated_at || null;
  const calFinishedAt =
    lastCal?.phase?.finished_at || lastCal?.ts || calibration?.calibrated_at || null;
  // 旧台账单条 audit 无阶段起止：不臆造耗时，保持 null 交由界面显示“—”
  const hasPhaseTiming = Boolean(
    firstCal?.phase?.started_at || lastCal?.phase?.finished_at,
  );
  const calDuration =
    hasPhaseTiming || calEvents.length > 1
      ? diffMin(toMs(calStartedAt), toMs(calFinishedAt))
      : null;
  return [
    {
      id: "calibration",
      label: PHASE_LABELS.calibration,
      status: calibration ? "complete" : "not_started",
      started_at: calStartedAt,
      finished_at: calFinishedAt,
      duration_min: calDuration,
      event_count: calEvents.length,
      source: calibration?.source || null,
    },
    {
      id: "execution",
      label: PHASE_LABELS.execution,
      status: execution.status,
      started_at: execution.phase_started_at,
      finished_at: execution.last_event_at,
      duration_min: execution.duration_min,
      event_count: execEvents.length,
      source: "ledger",
    },
    {
      id: "wrapup",
      label: PHASE_LABELS.wrapup,
      status: wrapStatus,
      started_at: firstWrapAt,
      finished_at: wrapup.generated_at,
      duration_min: wrapup.duration_min,
      event_count: wrapEvents.length,
      source: "ledger",
    },
  ];
}

function buildTimeline(sorted, calibrationStartMs, executionStartMs, wrapStartMs) {
  let prevMs = null;
  return sorted.map((e, i) => {
    const t = toMs(e.ts);
    const phase = phaseOf(e);
    const phaseStart =
      phase === "calibration"
        ? calibrationStartMs
        : phase === "execution"
          ? executionStartMs
          : phase === "wrapup"
            ? wrapStartMs
            : null;
    const gap = t != null && prevMs != null ? diffMin(prevMs, t) : null;
    if (t != null) prevMs = t;
    return {
      index: i + 1,
      seq: e.seq ?? null,
      event_id: e.event_id || null,
      ts: e.ts || null,
      phase,
      action: e.action || null,
      label: actionLabel(e),
      round: e.round ?? e.revision ?? null,
      batch: e.batch || null,
      blocks: blockLabelsOf(e),
      block_count: blockIdsOf(e).length,
      added: numOrNull(e.added),
      found: Array.isArray(e.found_chunks) ? e.found_chunks.length : null,
      total: numOrNull(e.total),
      gap_min: gap,
      phase_elapsed_min:
        t != null && phaseStart != null ? diffMin(phaseStart, t) : null,
      recorded_gap_min: numOrNull(e.step?.gap_min),
    };
  });
}

function buildArtifacts(cacheDir) {
  const dir = cacheDir;
  const list = (re) => {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => re.test(f))
        .sort()
        .map((f) => fileInfo(path.join(dir, f)))
        .filter(Boolean);
    } catch {
      return [];
    }
  };
  const progressLogPath = path.join(dir, "审查进度.log");
  let tail = [];
  let lines = 0;
  try {
    const text = fs.readFileSync(progressLogPath, "utf-8").replace(/^\uFEFF/, "");
    const all = text.split(/\r?\n/).filter((l) => l.trim());
    lines = all.length;
    tail = all.slice(-10);
  } catch {
    /* 无人工进度日志 */
  }
  return {
    ledger: fileInfo(path.join(dir, "审查台账.jsonl")),
    legacy_ledger: fileInfo(path.join(dir, "审查进度.jsonl")),
    report_data: fileInfo(path.join(dir, "报告数据.json")),
    chunk_manifest: fileInfo(path.join(dir, "切块清单.json")),
    workspace_readme: fileInfo(path.join(dir, "README.txt")),
    issue_files: list(/^issues_.*\.jsonl$/i),
    progress_log: {
      ...fileInfo(progressLogPath),
      lines,
      tail,
    },
  };
}

function buildOptions(ctx, calibration, execution, wrapup) {
  const cacheDir = ctx.cacheDir;
  const docPath =
    calibration?.data?.data_sources?.document?.path ||
    ctx.reportData?.source_file ||
    "";
  const inputExpr = docPath ? `"${docPath}"` : `"<原文档路径>"`;
  const profileName =
    ctx.status?.profile?.name || ctx.reportData?.profile?.name || "";
  const profileExpr = profileName
    ? ` --profile "${profileName}"`
    : " --profile <需求文档|Agent需求文档>";
  const options = [];
  if (ctx.status?.next?.command) {
    options.push({
      id: "resume",
      label: "续审（从当前进度继续）",
      recommended: true,
      command: ctx.status.next.command,
      detail: ctx.status.next.batch_hint || "",
    });
  } else {
    options.push({
      id: "resume",
      label: "续审检查",
      recommended: wrapup.report_status === "not_generated",
      command: `pda.cmd audit-status --cache-dir "${cacheDir}"`,
      detail:
        wrapup.report_status === "not_generated"
          ? "块级轮次已完成，下一步生成审查报告"
          : "块级轮次已完成；如需新版次请走修订复审（reaudit）",
    });
  }
  options.push({
    id: "reaudit",
    label: "全量重审（清空进度，沿用本次数据源与规则）",
    command: `pda.cmd audit --input ${inputExpr}${profileExpr} --force-reset`,
    detail: "丢弃当前覆盖记录与问题，按本次校准基准重新开始；历史可用 --keep-cache 保留旧文件",
  });
  options.push({
    id: "adjust-data",
    label: "调整审查数据（换文档 / 增删附件）",
    commands: [
      `pda.cmd audit --input "<新文档.docx>" --attachments "<附件1.xlsx;附件2.xlsx>"${profileExpr} --force-reset`,
      `pda.cmd audit --input ${inputExpr}${profileExpr} --force-reset`,
    ],
    detail: "换稿或改附件必须重建基线；同一文档只调附件可重新 audit 并自动发现同目录 xlsx",
  });
  options.push({
    id: "adjust-rules",
    label: "调整审查规则",
    commands: [
      `pda.cmd config-get --cache-dir "${cacheDir}"`,
      "pda.cmd rules-apply",
      `pda.cmd audit --input ${inputExpr} --profile "<另一类别>" --force-reset`,
    ],
    detail: "规则入库后重审生效；更换类别会重建规则范围与骨架基准",
  });
  options.push({
    id: "adjust-scope",
    label: "调整审查范围",
    commands: [
      `pda.cmd config-calibrate --cache-dir "${cacheDir}" --max-chunks <N> --max-parallel <P>`,
      `pda.cmd audit --input ${inputExpr}${profileExpr} --chunk-limit <N> --force-reset`,
      `在 ${path.join(cacheDir, "review_plan.json")} 中调整轮次计划`,
    ],
    detail: "批次块数/并行度/轮次计划/切块范围均可调；调整后建议重审以保证覆盖口径一致",
  });
  if (wrapup.report_status !== "not_generated") {
    options.push({
      id: "regenerate-report",
      label: "重新生成报告",
      command: `pda.cmd report --cache-dir "${cacheDir}"${profileExpr} --rubric --briefing`,
      detail: "报告数据不变时可直接重生成；覆盖未补齐时可加 --partial --reason",
    });
  }
  return options;
}

function buildIntegrity(calibration, execution, wrapup, ctx) {
  const gaps = [];
  const notes = [];
  if (!calibration) gaps.push("未找到审前校准记录（audit 事件）；无法确认数据源/规则/校验基准。");
  else if (calibration.source !== "ledger") {
    gaps.push("旧台账无校准快照：基准信息由报告数据推断（低置信度），建议重审以补齐。");
  }
  if (!execution.batches.length) {
    notes.push("尚无审查执行记录：完成首批 issues-add / audit-mark 后自动记录批次时间节点。");
  }
  if (wrapup.report_status === "not_generated") {
    notes.push("尚未生成审查报告：块级轮次完成后运行 report。");
  }
  if (wrapup.report_status === "outputs_missing") {
    gaps.push("台账已记录报告事件，但报告产出物缺失；请重新运行 report。");
  }
  if (ctx.status?.mode === "inferred") {
    gaps.push("当前为推断模式：零问题块不可见，覆盖与耗时均非台账实记。");
  }
  if (ctx.status?.unassigned?.length) {
    gaps.push(`有 ${ctx.status.unassigned.length} 次提交未归轮，执行阶段耗时可能不完整。`);
  }
  for (const w of ctx.warnings || []) {
    if (/台账写入失败|台账损坏|JSON 损坏|rejected_batches\.log|不可解析/.test(String(w))) {
      gaps.push(String(w));
    }
  }
  const complete =
    calibration?.source === "ledger" &&
    execution.batches.length > 0 &&
    ["generated", "partial"].includes(wrapup.report_status) &&
    !gaps.length;
  return {
    ok: !gaps.length,
    complete,
    has_calibration: Boolean(calibration),
    has_execution: execution.batches.length > 0,
    has_wrapup: wrapup.report_status !== "not_generated",
    gaps: [...new Set(gaps)],
    notes,
  };
}

/**
 * 构建核心信息台账。
 * @param {string} cacheDir
 * @param {object} ctx {events,status,manifest,reportData,planInfo,config,revisionId,warnings}
 */
export function buildReviewJournal(cacheDir, ctx = {}) {
  ctx = { cacheDir, ...ctx };
  const sorted = sortEvents(ctx.events || []);
  const calibration = buildCalibration(sorted, ctx);
  // 配置定值发生在 audit 之后（config-calibrate），以当前生效配置覆盖校准快照中的标准值
  if (calibration?.data?.standards && ctx.config) {
    calibration.data = {
      ...calibration.data,
      standards: {
        ...calibration.data.standards,
        max_chunks: ctx.config.maxChunks ?? calibration.data.standards.max_chunks,
        max_parallel: ctx.config.maxParallel ?? calibration.data.standards.max_parallel,
        config_sources: ctx.config.sources || calibration.data.standards.config_sources,
        effective_at_query: true,
      },
    };
  }
  const calEvents = sorted.filter((e) => phaseOf(e) === "calibration");
  const calStartMs = calEvents.length
    ? toMs(calEvents[0]?.phase?.started_at) ?? toMs(calEvents[0]?.ts)
    : null;
  const calEndMs = calEvents.length
    ? toMs(calEvents[calEvents.length - 1]?.phase?.finished_at) ??
      toMs(calEvents[calEvents.length - 1]?.ts)
    : null;
  const execution = buildExecution(sorted, calEndMs ?? calStartMs, ctx);
  const execEvents = sorted.filter((e) => phaseOf(e) === "execution");
  const execEndMs = execEvents.length
    ? toMs(execEvents[execEvents.length - 1]?.ts)
    : null;
  const wrapup = buildWrapup(sorted, execEndMs ?? calEndMs ?? calStartMs, ctx);
  const wrapEvents = sorted.filter((e) => phaseOf(e) === "wrapup");
  const wrapStartMs = wrapEvents.length ? toMs(wrapEvents[0]?.ts) : null;
  const lastEventMs = sorted.length ? toMs(sorted[sorted.length - 1]?.ts) : null;
  const phases = buildPhases(
    calibration ? { ...calibration, event_phase: calEvents[calEvents.length - 1]?.phase } : null,
    execution,
    wrapup,
    sorted,
  );
  const timeline = buildTimeline(sorted, calStartMs, calEndMs ?? calStartMs, wrapStartMs);
  const durations = {
    total_min: diffMin(calStartMs, lastEventMs),
    calibration_min: phases[0].duration_min,
    execution_min: execution.duration_min,
    wrapup_min: wrapup.duration_min,
    batch_min_sum: round1(
      execution.batches.reduce((n, b) => n + (Number(b.gap_min) || 0), 0),
    ),
    batch_count: execution.batches.length,
    report_min: wrapup.report_duration_min,
  };
  return {
    schema: 1,
    cacheDir,
    generated_at: new Date().toISOString(),
    revision: ctx.revisionId || null,
    profile: {
      name: ctx.status?.profile?.name || ctx.reportData?.profile?.name || null,
      slug: ctx.status?.profile?.slug || ctx.reportData?.profile?.slug || null,
    },
    phases,
    calibration: calibration || null,
    execution,
    wrapup,
    durations,
    timeline,
    artifacts: buildArtifacts(cacheDir),
    integrity: buildIntegrity(calibration, execution, wrapup, ctx),
    options: buildOptions(ctx, calibration, execution, wrapup),
  };
}
