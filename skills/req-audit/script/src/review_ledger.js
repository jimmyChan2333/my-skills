/**
 * 断点续审台账：追加式事件日志 + 缓存锁 + 覆盖状态计算。
 *
 * 设计要点：
 * - reviewed_blocks：本轮实际审过的块（由 --blocks / audit-mark 声明，含零问题块）
 * - found_chunks：本轮问题条目实际命中的块（覆盖面护栏口径）
 * - 台账只追加，不改写；读取时容忍坏行/尾行并告警
 * - 并发写用同目录锁文件串行化（issues-add / audit-mark）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveEffective } from "./config_chain.js";
import { writeAtomic, writeJsonAtomic } from "./_shared/atomic_write.js";
import { buildReviewJournal } from "./review_journal.js";

const MODULE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKAGE_ROOT = path.resolve(MODULE_ROOT, "..", "..");

export const LEDGER_NAME = "审查台账.jsonl";
export const LEGACY_LEDGER_NAME = "审查进度.jsonl";
export const LOCK_NAME = "审查台账.lock";
/** 大文档推断索引（派生缓存；仅 --build-index/audit-repair 写入） */
export const INFER_INDEX_NAME = "审查推断索引.json";

/** 默认轮次计划；可由 <缓存>/review_plan.json 覆盖 */
export const DEFAULT_REVIEW_PLAN = {
  schema: 1,
  rounds: [
    { id: "1", order: 1, type: "precheck", label: "完整性(SKEL/预检)", targets: "all" },
    { id: "2", order: 2, type: "block", label: "目标+功能", targets: "all" },
    { id: "3", order: 3, type: "block", label: "边界+数据", targets: "all" },
    { id: "4", order: 4, type: "block", label: "可执行+验收", targets: "all" },
    { id: "4b", order: 5, type: "cross", label: "勾稽(CHK)", targets: "all" },
    { id: "5", order: 6, type: "block", label: "语言+反模式", targets: "all" },
    { id: "6", order: 7, type: "summary", label: "汇总", targets: "none" },
  ],
};

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

export function ledgerPaths(cacheDir) {
  const out = [];
  const legacy = path.join(cacheDir, LEGACY_LEDGER_NAME);
  const current = path.join(cacheDir, LEDGER_NAME);
  if (fs.existsSync(legacy)) out.push(legacy);
  if (fs.existsSync(current)) out.push(current);
  return out;
}

export function primaryLedgerPath(cacheDir) {
  const current = path.join(cacheDir, LEDGER_NAME);
  if (fs.existsSync(current)) return current;
  const legacy = path.join(cacheDir, LEGACY_LEDGER_NAME);
  if (fs.existsSync(legacy)) return legacy;
  return current;
}

/** 读取台账；兼容旧文件名，坏行跳过并告警 */
export function readLedger(cacheDir) {
  const events = [];
  const warnings = [];
  const paths = ledgerPaths(cacheDir);
  for (const p of paths) {
    let text = "";
    try {
      text = fs.readFileSync(p, "utf-8").replace(/^\uFEFF/, "");
    } catch (err) {
      warnings.push(`台账读取失败 ${path.basename(p)}：${err.message}`);
      continue;
    }
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === "object" && !Array.isArray(e)) events.push(e);
        else warnings.push(`${path.basename(p)}:${i + 1} 不是对象，已跳过`);
      } catch {
        warnings.push(`${path.basename(p)}:${i + 1} JSON 损坏，已跳过`);
      }
    });
  }
  return { events, warnings, paths };
}

/**
 * 台账体检（audit-repair 用）：逐行区分有效事件与损坏行。
 * 只读；不修复、不改写。
 */
export function inspectLedger(cacheDir) {
  const paths = ledgerPaths(cacheDir);
  const files = [];
  const events = [];
  for (const p of paths) {
    const info = {
      path: p,
      name: path.basename(p),
      totalLines: 0,
      blankLines: 0,
      validLines: 0,
      corruptLines: [],
    };
    let text = "";
    try {
      text = fs.readFileSync(p, "utf-8").replace(/^\uFEFF/, "");
    } catch (err) {
      info.readError = err.message;
      files.push(info);
      continue;
    }
    text.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) {
        info.blankLines += 1;
        return;
      }
      info.totalLines += 1;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === "object" && !Array.isArray(e)) {
          info.validLines += 1;
          events.push(e);
        } else {
          info.corruptLines.push({ line: i + 1, reason: "不是 JSON 对象", raw: line.slice(0, 200) });
        }
      } catch (err) {
        info.corruptLines.push({
          line: i + 1,
          reason: `JSON 解析失败：${err.message}`,
          raw: line.slice(0, 200),
        });
      }
    });
    files.push(info);
  }
  return { paths, files, events };
}

/**
 * 清理台账损坏行：先备份原文件，再原子重写为“仅有效 JSON 对象行”。
 * 保留原行文本与 seq（不重排），只删除尾行/中段坏行。
 */
export async function rewriteLedgerWithoutCorruptLines(cacheDir) {
  const inspection = inspectLedger(cacheDir);
  const targets = inspection.files.filter((f) => !f.readError && f.corruptLines.length);
  if (!targets.length) return { rewritten: [], backups: [] };
  return withCacheLock(cacheDir, async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const rewritten = [];
    const backups = [];
    for (const f of targets) {
      const text = fs.readFileSync(f.path, "utf-8").replace(/^\uFEFF/, "");
      const kept = [];
      let removed = 0;
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e && typeof e === "object" && !Array.isArray(e)) kept.push(line);
          else removed += 1;
        } catch {
          removed += 1;
        }
      }
      const backup = `${f.path}.bak-${stamp}`;
      fs.copyFileSync(f.path, backup);
      writeAtomic(f.path, kept.length ? `${kept.join("\n")}\n` : "");
      backups.push(backup);
      rewritten.push({ file: f.name, removed, kept: kept.length });
    }
    return { rewritten, backups };
  });
}

/**
 * 台账轮转/压缩（L1）：
 * - 原台账归档为 .archive-时间戳
 * - 保留最近 keep 条覆盖事件，以及全部非覆盖事件（audit/report/annotate/repair…）
 * - 更早的覆盖事件按轮次/版次折叠为 ledger_snapshot（reviewed/found 并集）
 * - 未归轮提交原样保留（需人工关注，不折叠）
 */
export async function compactLedger(cacheDir, opts = {}) {
  const keep = Math.max(0, Number(opts.keep) || 200);
  const dryRun = Boolean(opts.dryRun);
  return withCacheLock(cacheDir, async () => {
    const paths = ledgerPaths(cacheDir);
    if (!paths.length) return { skipped: true, reason: "台账不存在" };
    const inspection = inspectLedger(cacheDir);
    const events = inspection.events;
    const coverageActions = new Set([
      "issues_add",
      "audit_mark",
      "reaudit",
      "ledger_snapshot",
    ]);
    const coverageEvents = events.filter(
      (e) =>
        coverageActions.has(String(e.action || "")) && (e.round || e.revision),
    );
    const existingSnapshots = coverageEvents.filter(
      (e) => String(e.action || "") === "ledger_snapshot",
    );
    const rawCoverage = coverageEvents.filter(
      (e) => String(e.action || "") !== "ledger_snapshot",
    );
    const unassigned = events.filter(
      (e) =>
        coverageActions.has(String(e.action || "")) && !e.round && !e.revision,
    );
    // 阈值只看原始提交事件；已压缩快照不触发再次压缩（避免反复轮转）
    if (rawCoverage.length <= keep) {
      return {
        skipped: true,
        reason: `原始覆盖事件 ${rawCoverage.length} 条，未超过保留阈值 ${keep}`,
        events: events.length,
        keep,
      };
    }

    const cutoff = rawCoverage.length - keep;
    const oldEvents = [...existingSnapshots, ...rawCoverage.slice(0, cutoff)];
    const keptCoverage = rawCoverage.slice(cutoff);
    const nonCoverage = events.filter(
      (e) => !coverageActions.has(String(e.action || "")),
    );

    const byRound = new Map();
    const byRevision = new Map();
    for (const e of oldEvents) {
      if (e.action === "reaudit" || (e.action === "ledger_snapshot" && e.revision)) {
        const rev = String(e.revision || "");
        if (!rev) continue;
        if (!byRevision.has(rev)) {
          byRevision.set(rev, {
            changed: new Set(),
            reviewed: new Set(),
            count: 0,
            firstTs: "",
            lastTs: "",
            config: null,
          });
        }
        const s = byRevision.get(rev);
        s.count += eventSubmissionCount(e);
        for (const id of eventChangedIds(e)) s.changed.add(id);
        for (const id of eventBlockIds(e)) s.reviewed.add(id);
        if (!s.firstTs && e.ts) s.firstTs = String(e.ts);
        if (e.ts) s.lastTs = String(e.ts);
        if (e.config) s.config = e.config;
      } else {
        const round = String(e.round || "");
        if (!round) continue;
        if (!byRound.has(round)) {
          byRound.set(round, {
            reviewed: new Set(),
            found: new Set(),
            count: 0,
            firstTs: "",
            lastTs: "",
            config: null,
          });
        }
        const s = byRound.get(round);
        s.count += eventSubmissionCount(e);
        for (const id of eventBlockIds(e)) s.reviewed.add(id);
        for (const id of asChunkIds(e.found_chunks)) s.found.add(id);
        if (!s.firstTs && e.ts) s.firstTs = String(e.ts);
        if (e.ts) s.lastTs = String(e.ts);
        if (e.config) s.config = e.config;
      }
    }

    // 逐条取最大值：避免大台账（>12 万条）展开参数导致调用栈溢出
    let maxSeq = 0;
    for (const e of events) {
      const n = Number(e.seq) || 0;
      if (n > maxSeq) maxSeq = n;
    }
    let seq = maxSeq;
    const now = new Date().toISOString();
    const snapshots = [];
    for (const [round, s] of byRound) {
      seq += 1;
      const reviewed = [...s.reviewed];
      snapshots.push({
        schema: 1,
        seq,
        event_id: `ledger_snapshot-r${round}-${stableHash({
          round,
          reviewed,
          count: s.count,
          first: s.firstTs,
          last: s.lastTs,
        })}`,
        ts: now,
        action: "ledger_snapshot",
        round,
        reviewed_blocks: reviewed,
        found_chunks: [...s.found],
        submission_count: s.count,
        compacted: true,
        source_first_ts: s.firstTs,
        source_last_ts: s.lastTs,
        config: s.config || configSnapshot(cacheDir, DEFAULT_PACKAGE_ROOT),
      });
    }
    for (const [rev, s] of byRevision) {
      seq += 1;
      const changed = [...s.changed];
      const reviewed = [...s.reviewed];
      snapshots.push({
        schema: 1,
        seq,
        event_id: `ledger_snapshot-${rev}-${stableHash({
          rev,
          changed,
          reviewed,
          count: s.count,
        })}`,
        ts: now,
        action: "ledger_snapshot",
        revision: rev,
        changed_blocks: changed,
        target_blocks: changed,
        reviewed_blocks: reviewed,
        found_chunks: reviewed,
        submission_count: s.count,
        compacted: true,
        source_first_ts: s.firstTs,
        source_last_ts: s.lastTs,
        config: s.config || configSnapshot(cacheDir, DEFAULT_PACKAGE_ROOT),
      });
    }

    const newEvents = [...nonCoverage, ...keptCoverage, ...unassigned, ...snapshots];
    seq += 1;
    const archiveStamp = now.replace(/[:.]/g, "-");
    const rotation = {
      schema: 1,
      seq,
      event_id: `rotation-${archiveStamp}`,
      ts: now,
      action: "rotation",
      events_before: events.length,
      events_after: newEvents.length + 1,
      snapshots: snapshots.length,
      kept_coverage: keptCoverage.length,
      archived: path.basename(`${primaryLedgerPath(cacheDir)}.archive-${archiveStamp}`),
      config: configSnapshot(cacheDir, DEFAULT_PACKAGE_ROOT),
    };
    newEvents.push(rotation);

    if (dryRun) {
      return {
        skipped: false,
        dryRun: true,
        eventsBefore: events.length,
        eventsAfter: newEvents.length,
        snapshots: snapshots.length,
        keptCoverage: keptCoverage.length,
        nonCoverage: nonCoverage.length,
        unassigned: unassigned.length,
        archiveName: rotation.archived,
      };
    }

    const mainPath = primaryLedgerPath(cacheDir);
    const archivePath = `${mainPath}.archive-${archiveStamp}`;
    fs.copyFileSync(mainPath, archivePath);
    const archived = [archivePath];
    const legacyPath = path.join(cacheDir, LEGACY_LEDGER_NAME);
    if (
      fs.existsSync(legacyPath) &&
      path.resolve(legacyPath) !== path.resolve(mainPath)
    ) {
      const legacyArchive = `${legacyPath}.archive-${archiveStamp}`;
      fs.renameSync(legacyPath, legacyArchive);
      archived.push(legacyArchive);
    }
    writeAtomic(mainPath, `${newEvents.map((e) => JSON.stringify(e)).join("\n")}\n`);
    return {
      skipped: false,
      dryRun: false,
      eventsBefore: events.length,
      eventsAfter: newEvents.length,
      snapshots: snapshots.length,
      keptCoverage: keptCoverage.length,
      nonCoverage: nonCoverage.length,
      unassigned: unassigned.length,
      archived,
    };
  });
}

/** 文件指纹（推断索引失效判断） */
function statSignature(filePath) {
  try {
    const st = fs.statSync(filePath);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

export function readInferIndex(cacheDir) {
  const raw = readJsonSafe(path.join(cacheDir, INFER_INDEX_NAME));
  if (!raw || raw.schema !== 1 || !raw.files || typeof raw.files !== "object") return null;
  return raw;
}

export function writeInferIndex(cacheDir, index) {
  const target = path.join(cacheDir, INFER_INDEX_NAME);
  writeJsonAtomic(target, { ...index, schema: 1, updated_at: new Date().toISOString() });
  return target;
}

function stableHash(obj) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(obj))
    .digest("hex")
    .slice(0, 12);
}

function makeEventId(event) {
  const key = [
    event.action || "",
    event.round || "",
    event.batch || "",
    Array.isArray(event.reviewed_blocks) ? event.reviewed_blocks.join(",") : "",
    event.revision || "",
    event.mode || "",
  ].join("|");
  return `${event.action || "event"}-${stableHash(key)}`;
}

/** 进程内/跨进程互斥：同目录锁文件，超时与陈旧锁回收 */
export async function withCacheLock(cacheDir, fn, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) || 15000;
  const staleMs = Number(opts.staleMs) || 60000;
  const lockPath = path.join(cacheDir, LOCK_NAME);
  fs.mkdirSync(cacheDir, { recursive: true });
  const started = Date.now();
  let fd = null;
  while (fd == null) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, ts: new Date().toISOString() }),
        "utf-8",
      );
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        /* 锁刚被释放 */
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(
          `获取台账锁超时：${lockPath}（请确认没有其他 issues-add/audit-mark 在运行，或删除陈旧锁）`,
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 追加一条台账事件；默认自动加锁，已持锁时传 {locked:true} */
export async function appendEvent(cacheDir, event, opts = {}) {
  const doAppend = () => {
    const { events } = readLedger(cacheDir);
    const seq = events.reduce((m, e) => Math.max(m, Number(e.seq) || 0), 0) + 1;
    const ts = new Date().toISOString();
    // 步骤耗时：与上一条台账事件的时间差（分钟，1 位小数），供耗时台账直接读取
    let prev = null;
    let prevMs = NaN;
    for (const e of events) {
      const t = Date.parse(String(e?.ts || ""));
      if (!Number.isFinite(t)) continue;
      if (!prev || t >= prevMs) {
        prev = e;
        prevMs = t;
      }
    }
    const nowMs = Date.parse(ts);
    const step = prev
      ? {
          prev_seq: prev.seq ?? null,
          prev_action: prev.action ?? null,
          prev_ts: prev.ts ?? null,
          gap_min: Number.isFinite(prevMs)
            ? Math.max(0, Math.round(((nowMs - prevMs) / 60000) * 10) / 10)
            : null,
        }
      : { prev_seq: null, prev_action: null, prev_ts: null, gap_min: null };
    const record = {
      schema: 1,
      seq,
      ts,
      step,
      ...event,
    };
    if (!record.event_id) record.event_id = makeEventId(record);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.appendFileSync(primaryLedgerPath(cacheDir), `${JSON.stringify(record)}\n`, "utf-8");
    return record;
  };
  return opts.locked ? doAppend() : withCacheLock(cacheDir, doAppend);
}

/** 配置快照：续审时检测缺失/漂移 */
export function configSnapshot(cacheDir, packageRoot) {
  const maxChunks = resolveEffective("coverageGuard.maxChunks", cacheDir, packageRoot);
  const maxParallel = resolveEffective("agent.maxParallel", cacheDir, packageRoot);
  return {
    maxChunks: maxChunks.value,
    maxParallel: maxParallel.value,
    sources: {
      maxChunks: maxChunks.source,
      maxParallel: maxParallel.source,
    },
  };
}

/** 由切块清单原始数组构建索引对象 */
function buildManifest(raw) {
  const chunks = [];
  const byId = new Map();
  const bySentence = new Map();
  (Array.isArray(raw) ? raw : []).forEach((c, i) => {
    const chunkId = String(c.chunk_id || "");
    if (!chunkId) return;
    const sids = Array.isArray(c.auditable_sentence_ids)
      ? c.auditable_sentence_ids
      : (c.auditable_sentences || []).map((s) => s.id);
    const item = {
      chunk_id: chunkId,
      index: i + 1,
      label: `块_${String(i + 1).padStart(3, "0")}`,
      sentences: sids,
      section_path: Array.isArray(c.section_path) ? c.section_path : [],
    };
    chunks.push(item);
    byId.set(chunkId, item);
    for (const sid of sids) {
      if (!bySentence.has(String(sid))) bySentence.set(String(sid), item);
    }
  });
  return { chunks, byId, bySentence };
}

/** 读取切块清单；返回 chunk_id / 序号 / 块标签 / 句 id */
export function loadManifest(cacheDir) {
  const manifestPath = path.join(cacheDir, "切块清单.json");
  if (!fs.existsSync(manifestPath)) {
    return { chunks: [], byId: new Map(), bySentence: new Map(), error: "切块清单.json 不存在" };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    return { ...buildManifest(raw), error: null };
  } catch (err) {
    return {
      chunks: [],
      byId: new Map(),
      bySentence: new Map(),
      error: `切块清单.json 解析失败：${err.message}`,
    };
  }
}

/** 读取指定切块清单（修订版清单用）；语义同 loadManifest */
export function loadManifestFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      chunks: [],
      byId: new Map(),
      bySentence: new Map(),
      error: `${path.basename(filePath)} 不存在`,
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    return { ...buildManifest(raw), error: null };
  } catch (err) {
    return {
      chunks: [],
      byId: new Map(),
      bySentence: new Map(),
      error: `${path.basename(filePath)} 解析失败：${err.message}`,
    };
  }
}

/**
 * 解析 --blocks：
 * - 块标签：块_001 / 001 / 1
 * - chunk_id：ch_0-1/1、1.1-1/1
 * - 连续范围：001-003（仅纯数字）
 */
export function resolveBlocks(manifest, raw) {
  const tokens = (Array.isArray(raw) ? raw : [raw])
    .flatMap((x) => String(x || "").split(/[,，\s]+/))
    .map((x) => x.trim())
    .filter(Boolean);
  const blocks = [];
  const errors = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || seen.has(item.chunk_id)) return;
    seen.add(item.chunk_id);
    blocks.push(item);
  };
  for (const token of tokens) {
    if (manifest.byId.has(token)) {
      push(manifest.byId.get(token));
      continue;
    }
    const m = token.match(/^(?:块[_\-]?)?(\d{1,4})$/);
    if (m) {
      const n = Number(m[1]);
      const item = manifest.chunks[n - 1];
      if (item) push(item);
      else errors.push(`${token}：块序号越界（1-${manifest.chunks.length}）`);
      continue;
    }
    const range = token.match(/^(\d{1,4})-(\d{1,4})$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let n = lo; n <= hi; n += 1) {
        const item = manifest.chunks[n - 1];
        if (item) push(item);
        else errors.push(`${token}：块序号 ${n} 越界`);
      }
      continue;
    }
    errors.push(`${token}：无法识别为块标签或 chunk_id`);
  }
  return { blocks, errors };
}

/** 从问题条目反推“有问题的块”；不含零问题块 */
export function findFoundChunks(parsed, manifest) {
  const found = new Set();
  for (const it of parsed || []) {
    const rid = String(it.rule_id || "");
    if (/^(CHK|SKEL)_/i.test(rid)) continue;
    const sid = String(it.sentence_id || "");
    if (!sid) continue;
    const chunk = manifest.bySentence.get(sid);
    if (!chunk) continue;
    if (/^att_/i.test(chunk.chunk_id)) continue;
    found.add(chunk.chunk_id);
  }
  return found;
}

export function loadReviewPlan(cacheDir, packageRoot, profileSlug) {
  const candidates = [
    path.join(cacheDir, "review_plan.json"),
    profileSlug ? path.join(packageRoot, "profiles", profileSlug, "review_plan.json") : null,
  ].filter(Boolean);
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const raw = readJsonSafe(p);
    if (raw && Array.isArray(raw.rounds) && raw.rounds.length) {
      return { plan: { schema: raw.schema || 1, rounds: raw.rounds }, source: p };
    }
  }
  return { plan: DEFAULT_REVIEW_PLAN, source: "default" };
}

function inferredRoundFromFile(fileName) {
  const m = fileName.match(/R([0-9]+[a-zA-Z]?)[_.-]/);
  return m ? m[1] : null;
}

/**
 * 旧工作区推断：只能看到“有问题的块”，零问题块不可见。
 * 传入 opts.index（审查推断索引.json）时，未变化的 issue 文件直接复用索引结果；
 * opts.manifestSig 用于判断切块清单变化后整份索引失效。
 */
function inferEventsFromIssues(cacheDir, manifest, opts = {}) {
  const events = [];
  const warnings = [];
  let files = [];
  try {
    files = fs.readdirSync(cacheDir).filter((f) => /^issues_.*\.jsonl$/i.test(f)).sort();
  } catch {
    return {
      events,
      warnings: ["缓存目录不可读，无法推断"],
      index: { schema: 1, manifest: opts.manifestSig || null, files: {} },
      parsedFiles: 0,
      reusedFiles: 0,
      indexUsed: false,
    };
  }
  const sameManifest =
    opts.index &&
    JSON.stringify(opts.index.manifest || null) === JSON.stringify(opts.manifestSig || null);
  const cachedFiles = sameManifest ? opts.index.files || {} : {};
  const nextFiles = {};
  let parsedFiles = 0;
  let reusedFiles = 0;

  for (const file of files) {
    const full = path.join(cacheDir, file);
    const sig = statSignature(full);
    const hit = cachedFiles[file];
    if (
      hit &&
      sig &&
      hit.mtimeMs === sig.mtimeMs &&
      hit.size === sig.size &&
      Number.isInteger(hit.valid)
    ) {
      nextFiles[file] = hit;
      reusedFiles += 1;
      if (!hit.valid) {
        warnings.push(`推断跳过 ${file}：无有效条目，无法判断覆盖`);
        continue;
      }
      const found = Array.isArray(hit.found_chunks) ? hit.found_chunks : [];
      events.push({
        action: "issues_add",
        round: hit.round ?? inferredRoundFromFile(file),
        batch: hit.batch || file.replace(/\.jsonl$/i, ""),
        found_chunks: found,
        reviewed_blocks: found,
        inferred: true,
      });
      continue;
    }

    let text = "";
    try {
      text = fs.readFileSync(full, "utf-8").replace(/^\uFEFF/, "");
    } catch {
      warnings.push(`推断跳过 ${file}：读取失败`);
      continue;
    }
    const found = new Set();
    let valid = 0;
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const it = JSON.parse(line);
        valid += 1;
        const rid = String(it?.rule_id || "");
        if (/^(CHK|SKEL)_/i.test(rid)) continue;
        const chunk = manifest.bySentence.get(String(it?.sentence_id || ""));
        if (chunk && !/^att_/i.test(chunk.chunk_id)) found.add(chunk.chunk_id);
      } catch {
        /* 坏行跳过 */
      }
    }
    const entry = {
      mtimeMs: sig ? sig.mtimeMs : null,
      size: sig ? sig.size : null,
      valid,
      round: inferredRoundFromFile(file),
      batch: file.replace(/\.jsonl$/i, ""),
      found_chunks: [...found],
    };
    nextFiles[file] = entry;
    parsedFiles += 1;
    if (!valid) {
      warnings.push(`推断跳过 ${file}：无有效条目，无法判断覆盖`);
      continue;
    }
    events.push({
      action: "issues_add",
      round: entry.round,
      batch: entry.batch,
      found_chunks: entry.found_chunks,
      reviewed_blocks: entry.found_chunks,
      inferred: true,
    });
  }
  if (files.length) {
    warnings.push("推断模式：仅能看到问题条目命中的块；零问题块不可见，未知块按待审处理。");
  }
  return {
    events,
    warnings,
    index: { schema: 1, manifest: opts.manifestSig || null, files: nextFiles },
    parsedFiles,
    reusedFiles,
    indexUsed: reusedFiles > 0,
  };
}

function eventBlockId(manifest, raw) {
  const s = String(raw || "");
  if (manifest.byId.has(s)) return s;
  const m = s.match(/^(?:块[_\-]?)?(\d{1,4})$/);
  if (m) {
    const item = manifest.chunks[Number(m[1]) - 1];
    return item ? item.chunk_id : null;
  }
  return null;
}

function uniqueEvents(events) {
  const map = new Map();
  events.forEach((e, i) => {
    const key = e.event_id || `seq:${e.seq ?? i}`;
    map.set(key, e);
  });
  return [...map.values()];
}

function readFailedBatches(cacheDir) {
  const p = path.join(cacheDir, "rejected_batches.log");
  if (!fs.existsSync(p)) return { entries: [], all: [] };
  const all = [];
  try {
    const lines = fs
      .readFileSync(p, "utf-8")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .filter(Boolean);
    for (const line of lines) {
      try {
        all.push(JSON.parse(line));
      } catch {
        all.push({ raw: line });
      }
    }
  } catch {
    /* ignore */
  }
  return { entries: all.slice(-5), all };
}

const SUBMISSION_ACTIONS = new Set(["issues_add", "audit_mark", "ledger_snapshot"]);
const REVIEW_ACTIONS = new Set(["audit", "issues_add", "audit_mark", "reaudit", "ledger_snapshot"]);

/** 一条事件代表几次提交（压缩快照用 submission_count 汇总） */
function eventSubmissionCount(e) {
  const n = Number(e?.submission_count);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function asChunkIds(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === "string" ? x : x?.chunk_id))
    .map((x) => String(x || ""))
    .filter(Boolean);
}

function eventBlockIds(e) {
  if (Array.isArray(e.reviewed_blocks)) return asChunkIds(e.reviewed_blocks);
  if (Array.isArray(e.found_chunks)) return asChunkIds(e.found_chunks);
  if (Array.isArray(e.covered_chunks)) return asChunkIds(e.covered_chunks);
  return [];
}

function eventChangedIds(e) {
  if (Array.isArray(e.changed_blocks)) return asChunkIds(e.changed_blocks);
  if (Array.isArray(e.target_blocks)) return asChunkIds(e.target_blocks);
  return [];
}

/** 修订版次覆盖：只按 changed_blocks 计算，与全量块轮分离 */
function buildRevisionScopes(events) {
  const map = new Map();
  for (const e of events) {
    const rev = String(e.revision || "").trim();
    if (!rev) continue;
    const isRevision =
      e.action === "reaudit" || (e.action === "ledger_snapshot" && e.revision);
    if (!isRevision) continue;
    if (!map.has(rev)) {
      map.set(rev, {
        id: rev,
        changed: new Set(),
        reviewed: new Set(),
        submissions: 0,
        batches: [],
        lastDelta: "",
      });
    }
    const s = map.get(rev);
    s.submissions += eventSubmissionCount(e);
    for (const id of eventChangedIds(e)) s.changed.add(id);
    for (const id of eventBlockIds(e)) s.reviewed.add(id);
    if (e.batch) s.batches.push(String(e.batch));
    if (e.delta) s.lastDelta = String(e.delta);
  }
  return [...map.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => {
      const changed = [...s.changed];
      const reviewed = [...s.reviewed].filter(
        (id) => s.changed.size === 0 || s.changed.has(id),
      );
      const pending = changed.filter((id) => !s.reviewed.has(id));
      return {
        id: s.id,
        changed,
        reviewed,
        pending,
        submissions: s.submissions,
        batches: s.batches,
        lastDelta: s.lastDelta,
        status: !changed.length
          ? "unknown"
          : pending.length
            ? "pending"
            : "complete",
      };
    });
}

/**
 * 生成只读状态。mode:
 * - ledger：有台账
 * - inferred：无台账但 --infer
 * - none：无台账且未推断
 */
export function buildAuditStatus(cacheDir, opts = {}) {
  const packageRoot = opts.packageRoot || DEFAULT_PACKAGE_ROOT;
  const ledger = readLedger(cacheDir);
  const manifest = loadManifest(cacheDir);
  const manifestSig = statSignature(path.join(cacheDir, "切块清单.json"));
  const reportData = readJsonSafe(path.join(cacheDir, "报告数据.json"));
  const profile = reportData?.profile || {};
  const planInfo = loadReviewPlan(cacheDir, packageRoot, profile.slug);
  const config = configSnapshot(cacheDir, packageRoot);
  const warnings = [...ledger.warnings, ...(manifest.error ? [manifest.error] : [])];

  let events = ledger.events;
  const hasAnyReviewEvent = events.some((e) =>
    REVIEW_ACTIONS.has(String(e.action || "")),
  );
  const hasSubmissionEvents = events.some((e) =>
    SUBMISSION_ACTIONS.has(String(e.action || "")),
  );
  let mode = hasAnyReviewEvent ? "ledger" : "none";
  let inferIndexInfo = null;
  if (!hasSubmissionEvents && opts.infer) {
    const inferred = inferEventsFromIssues(cacheDir, manifest, {
      index: readInferIndex(cacheDir),
      manifestSig,
    });
    events = [...events, ...inferred.events];
    warnings.push(...inferred.warnings);
    mode = "inferred";
    inferIndexInfo = {
      path: path.join(cacheDir, INFER_INDEX_NAME),
      used: inferred.indexUsed,
      reusedFiles: inferred.reusedFiles,
      parsedFiles: inferred.parsedFiles,
      written: false,
    };
    if (opts.buildIndex) {
      writeInferIndex(cacheDir, inferred.index);
      inferIndexInfo.written = true;
    }
  } else if (opts.buildIndex) {
    warnings.push("--build-index 仅在 --infer 推断模式下生效；台账模式无需索引。");
  }
  if (!hasAnyReviewEvent && mode === "none") {
    warnings.push(
      events.length
        ? "台账只有报告/标注事件，没有审查覆盖记录；请补 --infer 或重新审查。"
        : "未找到审查台账；如为旧工作区，可加 --infer 作低置信度推断。",
    );
  } else if (
    !hasSubmissionEvents &&
    mode === "ledger" &&
    !events.some((e) => e.action === "reaudit")
  ) {
    warnings.push("台账只有 audit 预检记录，尚无 issues-add/audit-mark 提交；可加 --infer 补旧区覆盖。");
  }
  if (config.sources.maxChunks === "default" && config.sources.maxParallel === "default") {
    warnings.push("未找到缓存级审查配置，当前按默认 3/5 计算；如已校准请确认 --cache-dir。");
  }

  const unique = uniqueEvents(events);
  const unassigned = unique.filter(
    (e) =>
      !e.round &&
      ["issues_add", "audit_mark"].includes(String(e.action || "")),
  );
  if (unassigned.length) warnings.push(`有 ${unassigned.length} 次提交未归轮（缺 --round 或文件名不规范）。`);
  if (
    unique.some(
      (e) =>
        ["issues_add", "audit_mark"].includes(String(e.action || "")) &&
        !Array.isArray(e.reviewed_blocks),
    )
  ) {
    warnings.push(
      "部分台账事件只有 covered_chunks/found_chunks，零问题块不可见；新提交请带 --blocks。",
    );
  }

  const revisionScopes = buildRevisionScopes(unique);
  if (revisionScopes.some((s) => s.status === "unknown")) {
    warnings.push(
      "部分修订事件缺少 changed_blocks，无法按变更块计算覆盖；请在 reaudit 时带上变更清单。",
    );
  }

  const byRound = new Map();
  for (const e of unique) {
    if (!e.round) continue;
    const key = String(e.round);
    if (!byRound.has(key)) byRound.set(key, []);
    byRound.get(key).push(e);
  }

  const allIds = manifest.chunks.map((c) => c.chunk_id);
  const rounds = [...planInfo.plan.rounds]
    .sort((a, b) => Number(a.order) - Number(b.order))
    .map((r) => {
      const roundEvents = byRound.get(String(r.id)) || [];
      const submissions = roundEvents.reduce(
        (n, e) => n + eventSubmissionCount(e),
        0,
      );
      if (r.type === "block") {
        const reviewed = new Set();
        let inferred = mode === "inferred";
        for (const e of roundEvents) {
          if (!Array.isArray(e.reviewed_blocks)) inferred = true;
          for (const id of eventBlockIds(e)) {
            const cid = eventBlockId(manifest, id);
            if (cid) reviewed.add(cid);
          }
        }
        const target = new Set(allIds);
        const pending = allIds.filter((id) => !reviewed.has(id));
        return {
          id: String(r.id),
          order: Number(r.order),
          label: r.label || `轮${r.id}`,
          type: r.type,
          total: allIds.length,
          reviewed: reviewed.size,
          pending: pending.length,
          unknown: inferred ? pending.length : 0,
          submissions,
          inferred,
          status: pending.length === 0 ? "complete" : reviewed.size ? "pending" : "not_started",
        };
      }
      if (r.type === "precheck") {
        const precheckSubmissions = unique.filter((e) => e.action === "audit").length;
        return {
          id: String(r.id),
          order: Number(r.order),
          label: r.label || `轮${r.id}`,
          type: r.type,
          submissions: precheckSubmissions,
          status: precheckSubmissions ? "complete" : "not_started",
        };
      }
      if (r.type === "summary") {
        const done = unique.some((e) => e.action === "report");
        return {
          id: String(r.id),
          order: Number(r.order),
          label: r.label || `轮${r.id}`,
          type: r.type,
          submissions,
          status: done ? "complete" : "not_started",
        };
      }
      return {
        id: String(r.id),
        order: Number(r.order),
        label: r.label || `轮${r.id}`,
        type: r.type,
        submissions,
        status: submissions ? "submitted" : "not_started",
      };
    });

  const revisionId = String(opts.revision || "").trim();
  let revisionRound = null;
  let revisionManifestInfo = null;
  let scopedRounds = rounds;
  if (revisionId) {
    const scope = revisionScopes.find((s) => s.id === revisionId) || null;
    revisionManifestInfo = loadManifestFile(
      path.join(cacheDir, "修订", revisionId, "chunk_manifest.json"),
    );
    const labelOf = (id) =>
      revisionManifestInfo.byId.get(String(id))?.label || String(id);
    if (!scope) {
      warnings.push(
        `未找到版次 ${revisionId} 的 reaudit 记录；请先运行 diff-audit + reaudit。`,
      );
    }
    const scopeKnown = Boolean(scope && scope.status !== "unknown");
    const revPlan = planInfo.plan.rounds.find(
      (r) => r.type === "revision" || String(r.targets || "") === "changed",
    );
    const revPlanOrder = Number(revPlan?.order);
    revisionRound = {
      id: revisionId,
      order: Number.isFinite(revPlanOrder) ? revPlanOrder : 2.5,
      label: revPlan?.label || `修订 ${revisionId}`,
      type: "revision",
      total: scope ? scope.changed.length : 0,
      reviewed: scope ? scope.reviewed.length : 0,
      pending: scope ? scope.pending.length : 0,
      unknown: scopeKnown ? 0 : 1,
      submissions: scope ? scope.submissions : 0,
      inferred: false,
      status: !scope
        ? "not_started"
        : scope.status === "complete"
          ? "complete"
          : scope.status === "unknown"
            ? "unknown"
            : "pending",
      changed_blocks: (scope?.changed || []).map((id) => ({
        chunk_id: id,
        label: labelOf(id),
      })),
      reviewed_blocks: (scope?.reviewed || []).map((id) => ({
        chunk_id: id,
        label: labelOf(id),
      })),
      pending_blocks: (scope?.pending || []).map((id) => ({
        chunk_id: id,
        label: labelOf(id),
      })),
    };
    scopedRounds = [...rounds.filter((r) => r.type !== "block"), revisionRound].sort(
      (a, b) => Number(a.order) - Number(b.order),
    );
  }

  const nextRound = scopedRounds.find(
    (r) => r.type === "block" && r.pending > 0,
  );
  let next = null;
  if (nextRound) {
    const reviewedSet = new Set();
    for (const e of byRound.get(nextRound.id) || []) {
      const list = Array.isArray(e.reviewed_blocks)
        ? e.reviewed_blocks
        : Array.isArray(e.found_chunks)
          ? e.found_chunks
          : [];
      for (const id of list) {
        const cid = eventBlockId(manifest, id);
        if (cid) reviewedSet.add(cid);
      }
    }
    const blocks = manifest.chunks
      .filter((c) => !reviewedSet.has(c.chunk_id))
      .slice(0, config.maxChunks);
    const batchNums = (byRound.get(nextRound.id) || [])
      .map((e) => String(e.batch || "").match(/(?:^|[_-])B(\d+)/i))
      .filter(Boolean)
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n));
    const batchNo = batchNums.length ? Math.max(...batchNums) + 1 : 1;
    const batch = `R${nextRound.id}_B${String(batchNo).padStart(2, "0")}`;
    next = {
      round: nextRound.id,
      label: nextRound.label,
      blocks: blocks.map((c) => ({ chunk_id: c.chunk_id, label: c.label })),
      limit: config.maxChunks,
      batch,
      batch_hint: `轮${nextRound.id} · ${blocks.map((c) => c.label).join("、")}（≤${config.maxChunks} 块/批）`,
      command: `pda.cmd issues-add --cache-dir "${cacheDir}" --round "${nextRound.id}" --batch "${batch}" --blocks "${blocks
        .map((c) => c.label)
        .join(",")}" -i "issues_语义_${batch}.jsonl"`,
    };
  }

  if (revisionId && revisionRound && revisionRound.pending > 0) {
    const scope = revisionScopes.find((s) => s.id === revisionId);
    const pendingIds = (scope?.pending || []).slice(0, config.maxChunks);
    const blocks = pendingIds.map((id) => ({
      chunk_id: id,
      label: revisionManifestInfo?.byId.get(id)?.label || id,
    }));
    const batchNums = (scope?.batches || [])
      .map((b) => String(b).match(/(?:^|[_-])B(\d+)/i))
      .filter(Boolean)
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n));
    const batchNo = batchNums.length ? Math.max(...batchNums) + 1 : 1;
    const batch = `REV_${revisionId}_B${String(batchNo).padStart(2, "0")}`;
    const deltaArg = scope?.lastDelta ? ` --delta "${scope.lastDelta}"` : "";
    next = {
      round: revisionId,
      label: revisionRound.label,
      blocks,
      limit: config.maxChunks,
      batch,
      batch_hint: `修订 ${revisionId} · ${blocks.map((b) => b.label).join("、") || "待确认变更块"}（仅变更块，≤${config.maxChunks} 块/批）`,
      command: `pda.cmd reaudit --cache-dir "${cacheDir}"${deltaArg} --batch "${batch}" --blocks "${blocks
        .map((b) => b.label)
        .join(",")}" -i "复审_语义_${batch}.jsonl"`,
    };
  }

  const blockRounds = scopedRounds.filter((r) => r.type === "block");
  const pending = revisionRound
    ? revisionRound.pending
    : blockRounds.reduce((n, r) => n + r.pending, 0);
  const unknown = revisionRound
    ? revisionRound.unknown
    : blockRounds.reduce((n, r) => n + r.unknown, 0);
  const failedInfo = readFailedBatches(cacheDir);
  const failedBatches = failedInfo.entries;
  const ledgerAppendFailures = failedInfo.all.filter((b) => {
    if (!b || b.action !== "ledger_append_failed") return false;
    const inputs = Array.isArray(b.inputs)
      ? b.inputs.map((f) => path.basename(String(f)))
      : [];
    const batch = b.batch ? String(b.batch) : "";
    // 已被后续提交/修复事件覆盖的失败记录不再重复告警
    const repaired = unique.some((e) => {
      const hitInput =
        inputs.length > 0 &&
        Array.isArray(e.inputs) &&
        e.inputs.some((f) => inputs.includes(path.basename(String(f))));
      const hitBatch = batch && e.batch && String(e.batch) === batch;
      return hitInput || hitBatch;
    });
    return !repaired;
  });
  if (ledgerAppendFailures.length) {
    warnings.push(
      `有 ${ledgerAppendFailures.length} 次台账写入失败记录；请运行 pda.cmd audit-repair --cache-dir "${cacheDir}" 补记。`,
    );
  }
  let ledgerBytes = 0;
  for (const p of ledger.paths) {
    try {
      ledgerBytes += fs.statSync(p).size;
    } catch {
      /* ignore */
    }
  }
  if (unique.length > 5000 || ledgerBytes > 5 * 1024 * 1024) {
    warnings.push(
      `台账较大（${unique.length} 条 / ${(ledgerBytes / 1024 / 1024).toFixed(1)} MB）；可运行 pda.cmd audit-repair --cache-dir "${cacheDir}" --compact 归档压缩。`,
    );
  }

  const status = {
    schema: 1,
    cacheDir,
    mode,
    profile: { name: profile.name || null, slug: profile.slug || null },
    chunks: manifest.chunks.length,
    issuesTotal: Number(reportData?.issue_count) || (Array.isArray(reportData?.issues) ? reportData.issues.length : 0),
    ledgerEvents: unique.length,
    ledgerBytes,
    planSource: planInfo.source,
    config,
    rounds: scopedRounds,
    revisions: revisionScopes.map((s) => ({
      id: s.id,
      total: s.changed.length,
      reviewed: s.reviewed.length,
      pending: s.pending.length,
      submissions: s.submissions,
      status: s.status,
    })),
    revision: revisionRound,
    pending,
    unknown,
    next,
    unassigned: unassigned.map((e) => ({ batch: e.batch || null, action: e.action || null })),
    failedBatches,
    inferIndex: inferIndexInfo,
    warnings,
  };
  // 核心信息台账（阶段/耗时/基准/收尾/选项）：只读派生，随 audit-status 一并开放查询
  status.journal = buildReviewJournal(cacheDir, {
    events: unique,
    status,
    manifest,
    reportData,
    planInfo,
    config,
    revisionId: revisionId || null,
    warnings,
  });
  return status;
}
