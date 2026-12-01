import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeRulesById } from "../audit/issue_ops.js";
import { loadRulesFromMarkdown } from "../rules/load_rules.js";
import { writeAtomic, writeJsonAtomic } from "../_shared/atomic_write.js";
import { PROFILE_RULES_SLUGS, profileRulesSlug } from "../rules/dimensions.js";

/** S4：profiles 类别 slug 白名单 + 越界校验。
 * manifest.slug 来自「规则待入库」下可被篡改的批次 JSON，绝不能直接 path.join；
 * profileRulesSlug 对未知名回退原名，同样必须过白名单。 */
export const ALLOWED_PROFILE_SLUGS = new Set(Object.values(PROFILE_RULES_SLUGS));

export function assertProfileSlug(slug) {
  const s = String(slug || "").trim();
  if (!ALLOWED_PROFILE_SLUGS.has(s)) {
    throw new Error(
      `非法类别 slug："${s}"（允许：${[...ALLOWED_PROFILE_SLUGS].join(" / ")}；中文档案名会自动映射，未登记类别请先扩展 dimensions.js）`,
    );
  }
  const root = path.resolve(PACKAGE_ROOT, "profiles");
  const dir = path.resolve(root, s);
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    throw new Error(`类别目标越界：${dir}`);
  }
  return s;
}

export const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 本文件位于 script/src/commands/，向上两级回到 script/ */
export const SCRIPT_ROOT = path.resolve(__dirname, "..", "..");
/** Skill 根：与 script/ 同级，存放 rules / profiles / runtime / config.json */
export const PACKAGE_ROOT = path.resolve(SCRIPT_ROOT, "..");
/** 业务根：Skill 包的父目录（req-audit 独立包部署于 req-audit/，缓存/报告/规则原料放其父级） */
export const WORKSPACE_ROOT = path.resolve(SCRIPT_ROOT, "..", "..");
/** 工作区（原"缓存"）：仅存放临时运算与当前操作态（切块/工作稿/状态文件），可安全清理；
 *  核心业务数据由 snapshotCoreArtifacts 归集快照到 审核结果/<名>/<版次>/过程数据/ */
export const DEFAULT_CACHE_ROOT = path.join(WORKSPACE_ROOT, "审核工作区");
/** 旧版缓存目录名（兼容：未迁移的老工作区继续可用，不强制迁移） */
export const LEGACY_CACHE_ROOT = path.join(WORKSPACE_ROOT, "缓存");
export const DEFAULT_REPORT_ROOT = path.join(WORKSPACE_ROOT, "审核结果");

/** 版次名：--revision 优先（v2/v3…），初审缺省"初审" */
export function versionLabel(opts) {
  return String(opts?.revision || "").trim() || "初审";
}

/** 语义规则根（req / req-agent 归属子目录） */
export const DEFAULT_RULES_ROOT = path.join(PACKAGE_ROOT, "rules");
/** 通用语义规则目录（审核默认加载；不含任何类别规则） */
export const DEFAULT_RULES = path.join(DEFAULT_RULES_ROOT, "general");
export const DEFAULT_SOURCE_DIR = path.join(WORKSPACE_ROOT, "规则原料");
export const DEFAULT_PENDING_ROOT = path.join(WORKSPACE_ROOT, "规则待入库");
export const DEFAULT_SEMANTIC_XLSX = path.join(DEFAULT_SOURCE_DIR, "规则收集表.xlsx");
export const PACKAGE_CONFIG = path.join(PACKAGE_ROOT, "config.json");

/** 读包内「config.json」：layoutCheck.enabled 与 audit.defaultProfile；缺省/非法返回 null */
export function readLayoutConfigEnabled() {
  if (!fs.existsSync(PACKAGE_CONFIG)) return { enabled: null };
  try {
    const cfg = JSON.parse(fs.readFileSync(PACKAGE_CONFIG, "utf-8"));
    const v = cfg?.layoutCheck?.enabled;
    if (typeof v === "boolean") {
      return {
        enabled: v,
        defaultProfile:
          typeof cfg?.audit?.defaultProfile === "string"
            ? cfg.audit.defaultProfile
            : null,
      };
    }
    return { enabled: null, invalid: true };
  } catch (err) {
    return { enabled: null, invalid: true, error: err.message };
  }
}

export function resolveInput(raw) {
  if (path.isAbsolute(raw)) return raw;
  const fromPkg = path.join(PACKAGE_ROOT, raw);
  if (fs.existsSync(fromPkg)) return fromPkg;
  return path.resolve(raw);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 预期内的用户可修正错误：CLI 顶层只打印 message，不打印调用栈 */
export function resetGuardError(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

/**
 * 删除护栏：默认只允许清空工作区「缓存/<文档名>」下的目录。
 * 明确拒绝盘符根、工作区根、Skill 包根、缓存/报告根自身、家目录，
 * 以及含项目根标记文件（SKILL.md / package.json / .git / 需求.md 等）的目录。
 * --force-danger 只放宽「缓存根之外」这一条；业务/数据目录（方案、规则原料、
 * 规则待入库、审核结果、.git、.workbuddy、profiles）无论何种开关都拒绝清空（S8）。
 */
export function assertSafeResetDir(dir, forceDanger) {
  const abs = path.resolve(dir);
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, "").toLowerCase();
  const forbidden = new Set([
    norm(path.parse(abs).root),
    norm(WORKSPACE_ROOT),
    norm(PACKAGE_ROOT),
    norm(SCRIPT_ROOT),
    norm(DEFAULT_CACHE_ROOT),
    norm(DEFAULT_REPORT_ROOT),
    norm(os.homedir()),
  ]);
  if (forbidden.has(norm(abs))) {
    throw resetGuardError(`拒绝清空危险目录：${abs}（该路径是工作区/缓存根或系统根）`);
  }
  // 业务/数据目录无条件拒绝（--force-danger 也不豁免）：清空它们等于删用户资产。
  // 注意必须拦「子树」而非仅目录本身——--cache-dir 方案/<名> 指向的是业务目录的子目录。
  const protectedRoots = [
    norm(DEFAULT_SOURCE_DIR),
    norm(DEFAULT_PENDING_ROOT),
    path.join(norm(WORKSPACE_ROOT), "方案"),
    path.join(norm(WORKSPACE_ROOT), "审核结果"),
    path.join(norm(WORKSPACE_ROOT), ".git"),
    path.join(norm(WORKSPACE_ROOT), ".workbuddy"),
    path.join(norm(PACKAGE_ROOT), "profiles"),
    path.join(norm(PACKAGE_ROOT), "rules"),
    path.join(norm(PACKAGE_ROOT), "layout"),
  ];
  for (const root of protectedRoots) {
    if (norm(abs) === root || norm(abs).startsWith(root + path.sep)) {
      throw resetGuardError(
        `拒绝清空业务/数据目录（含子目录）：${abs}\n  该路径位于方案、规则或报告等资产目录之下，--force-danger 也不允许清空。`,
      );
    }
  }
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    for (const marker of ["SKILL.md", "package.json", ".git", "需求.md", "功能设计.md"]) {
      if (fs.existsSync(path.join(abs, marker))) {
        throw resetGuardError(`拒绝清空：${abs} 含项目根标记 ${marker}，不像缓存目录`);
      }
    }
  }
  const cacheRootWithSep = norm(DEFAULT_CACHE_ROOT) + path.sep;
  const inCache = norm(abs).startsWith(cacheRootWithSep);
  if (!inCache && !forceDanger) {
    throw resetGuardError(
      `拒绝清空缓存目录之外的路径：${abs}\n` +
        `  默认仅允许 ${DEFAULT_CACHE_ROOT} 下的子目录；确需清理请显式加 --force-danger。`,
    );
  }
  return abs;
}

/** 改稿再审：清空同名缓存，避免旧切块/旧语义结论残留 */
export function resetDir(dir, forceDanger = false) {
  const abs = assertSafeResetDir(dir, forceDanger);
  fs.rmSync(abs, { recursive: true, force: true });
  return ensureDir(abs);
}

export function writeJson(filePath, data) {
  // 报告数据等缓存 JSON：tmp+rename 原子替换，进程中断不留截断文件（S7）
  writeJsonAtomic(filePath, data);
}

export function writeText(filePath, text) {
  writeAtomic(filePath, text, { encoding: "utf-8" });
}

/** 用户显式指定的 --stem：只接受单个文件名，拒绝 ".." 与路径分隔/非法字符（S11） */
export function safeStem(raw, fallback = "未命名") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  if (s.split(/[\\/]+/).includes("..")) {
    throw resetGuardError(`--stem 不能包含 ".."：${s}`);
  }
  const base = path.basename(s, path.extname(s));
  if (!base || base === "." || /[\\/:*?"<>|\x00-\x1f]/.test(base)) {
    throw resetGuardError(`--stem 含非法字符：${s}`);
  }
  return base.slice(0, 120);
}

export function stemFromPath(filePath) {
  return safeStem(path.basename(filePath, path.extname(filePath)));
}

/** 本地时间戳：YYYY-MM-DD_HH-mm-ss（用于模板入库批次目录，文件名可排序） */
export function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/** 在 base 下建时间戳目录；同秒重跑追加 _2/_3，绝不覆盖旧批次 */
export function makeRunDir(base) {
  const root = path.resolve(base);
  const stamp = stampNow();
  let dir = path.join(root, stamp);
  let i = 2;
  while (fs.existsSync(dir)) dir = path.join(root, `${stamp}_${i++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveCacheDir(opts, stem) {
  if (opts.cacheDir) return path.resolve(opts.cacheDir);
  if (opts.outDir) return path.resolve(opts.outDir); // 兼容旧参数名
  const next = path.join(DEFAULT_CACHE_ROOT, stem);
  if (fs.existsSync(next)) return next;
  const legacy = path.join(LEGACY_CACHE_ROOT, stem);
  if (fs.existsSync(legacy)) {
    console.info(
      `ℹ 未迁移工作区：继续使用旧目录 ${legacy}（可手动改名为 审核工作区/${stem}）`,
    );
    return legacy;
  }
  return next;
}

/** 台账异常留痕：追加 JSONL 到 rejected_batches.log（写失败不改变主流程结果） */
export function appendRejectedBatchLog(cacheDir, record) {
  try {
    fs.appendFileSync(
      path.join(cacheDir, "rejected_batches.log"),
      `${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`,
      "utf-8",
    );
  } catch {
    /* 日志写失败不影响主流程 */
  }
}

/** audit 续审保护：缓存里已有可续审数据时，默认不允许清空重建 */
export function cacheHasProgress(cacheDir) {
  if (!fs.existsSync(cacheDir)) return false;
  const markers = ["报告数据.json", "审查台账.jsonl", "审查进度.jsonl"];
  if (markers.some((f) => fs.existsSync(path.join(cacheDir, f)))) return true;
  try {
    return fs.readdirSync(cacheDir).some((f) => /^issues_.*\.jsonl$/i.test(f));
  } catch {
    return false;
  }
}

export function isCrossRoundLabel(round) {
  return ["1", "4b", "6"].includes(String(round || ""));
}

export function inferRoundFromInputs(inputs) {
  for (const raw of inputs || []) {
    const base = path.basename(String(raw || ""));
    const m = base.match(/issues_语义_R([^_.]+)[_.]/i) || base.match(/\bR([0-9]+[a-z]?)\b/i);
    if (m) return m[1];
  }
  return null;
}

export function resolveReportDir(opts, stem) {
  if (opts.reportDir) return path.resolve(opts.reportDir);
  // 版次化：审核结果/<文档名>/<版次>/（初审 | v2 | v3…），按版本维度组织全部产出
  return path.join(DEFAULT_REPORT_ROOT, stem, versionLabel(opts));
}

/**
 * 核心数据归集快照（T16a）：把工作区中不可再生的业务数据复制快照到
 * 审核结果/<名>/<版次>/过程数据/。只复制不移动、失败不阻断主流程；
 * 工作区仍是运算态（清理后重跑 audit 可再生），历史追溯以报告目录为准。
 * 归集分级（保证版次目录语义纯净）：
 *   - report 节点（includeRevision=false）：报告数据.json（状态迁移史）、issues_*.jsonl（语义审输入）、审查进度.log、审查台账.jsonl；
 *   - RB 三节点（proposal-apply / reaudit / issues-confirm，includeRevision=true）：追加 修订/
 *     （台账、提案表、确认记录、变更块清单、修订稿副本、当前.json）——修订档案只与 RB 版次绑定。
 */
export function snapshotCoreArtifacts(reportDir, cacheDir, { revision, includeRevision = false } = {}) {
  try {
    const dest = ensureDir(path.join(reportDir, "过程数据"));
    let n = 0;
    const copyIfExists = (src, relDest = "") => {
      if (!src || !fs.existsSync(src)) return;
      fs.copyFileSync(src, path.join(ensureDir(path.join(dest, relDest)), path.basename(src)));
      n += 1;
    };
    copyIfExists(path.join(cacheDir, "报告数据.json"));
    copyIfExists(path.join(cacheDir, "审查进度.log"));
    copyIfExists(path.join(cacheDir, "审查台账.jsonl"));
    copyIfExists(path.join(cacheDir, "审查进度.jsonl"));
    // WP7（7.2）：输入批次统一归到 过程数据/输入批次/，0 有效行的空 jsonl 不复制
    for (const f of fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : []) {
      if (!/^issues_.*\.jsonl$/i.test(f)) continue;
      let validLines = 0;
      try {
        validLines = fs
          .readFileSync(path.join(cacheDir, f), "utf-8")
          .replace(/^\uFEFF/, "")
          .split(/\r?\n/)
          .filter((l) => l.trim()).length;
      } catch {
        continue;
      }
      if (!validLines) continue;
      copyIfExists(path.join(cacheDir, f), "输入批次");
    }
    // WP7（7.2）：从台账派生 批次清单.json（issues_add / audit_mark 事件）
    writeBatchManifest(dest, cacheDir);
    if (!includeRevision) return n;
    const revRoot = path.join(cacheDir, "修订");
    if (fs.existsSync(revRoot)) {
      for (const f of fs.readdirSync(revRoot)) {
        const fp = path.join(revRoot, f);
        if (fs.statSync(fp).isFile()) copyIfExists(fp, "修订");
      }
      const vLabel = versionLabel({ revision });
      const revVersionDir = path.join(revRoot, vLabel);
      if (fs.existsSync(revVersionDir)) {
        for (const f of fs.readdirSync(revVersionDir)) {
          const fp = path.join(revVersionDir, f);
          if (fs.statSync(fp).isFile()) copyIfExists(fp, path.join("修订", vLabel));
        }
      }
      const propDir = path.join(revRoot, "提案");
      if (fs.existsSync(propDir)) {
        for (const f of fs.readdirSync(propDir)) {
          if (fs.statSync(path.join(propDir, f)).isFile()) {
            copyIfExists(path.join(propDir, f), path.join("修订", "提案"));
          }
        }
      }
    }
    return n;
  } catch (err) {
    console.warn(`! 核心数据归集快照失败（不阻断主流程）：${err.message}`);
    return 0;
  }
}

/** 工作区引导文案（T16a-4）：说明临时属性与归集位置；幂等写入，已存在不覆盖 */
export function writeWorkspaceReadme(cacheDir) {
  try {
    const p = path.join(cacheDir, "README.txt");
    if (fs.existsSync(p)) return;
    const txt = [
      "【审核工作区说明】",
      "",
      "1. 本目录（审核工作区）仅存放临时运算与当前操作的中间数据（切块、工作稿、状态文件等），",
      "   用于加速当前审查操作，无长期保留价值，可安全清理；清理后重跑 audit 即可再生。",
      "2. 与审核流程相关的核心业务数据（问题状态迁移记录、语义审输入、修订台账、提案与确认记录、",
      "   变更块清单、各版报告数据等）已统一归集快照到：",
      "   审核结果/<文档名>/<版次>/过程数据/",
      "   —— 历史追溯请以审核结果目录为准；只清理本工作区不影响历史追溯。",
      "3. 使用 --cache-dir 自定义路径时，同样适用以上规则。",
    ].join("\r\n");
    fs.writeFileSync(p, txt, "utf-8");
  } catch {
    /* 引导文案写入失败不阻断 */
  }
}

/** 加载类别语义规则：
 *  - 档案声明 semanticRulesDirs（profile.json）→ 只加载声明目录组合（不并入 rules/general，禁用静默降级）
 *  - 未声明 → rules/<slug>/（主）+ profiles/<类>/rules/（兼容），按 id 去重
 */
export function loadCategoryRules(profile) {
  if (!profile) return { rules: [], dirs: [], declared: false };
  if (Array.isArray(profile.semanticRulesDirs) && profile.semanticRulesDirs.length) {
    const dirs = profile.semanticRulesDirs
      .map((d) => path.resolve(PACKAGE_ROOT, d))
      .filter((d) => fs.existsSync(d));
    const seen = new Set();
    const rules = [];
    for (const d of dirs) {
      for (const r of loadRulesFromMarkdown(d)) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          rules.push(r);
        }
      }
    }
    return { rules, dirs, declared: true };
  }
  const dirs = [
    path.join(DEFAULT_RULES_ROOT, assertProfileSlug(profileRulesSlug(profile.name))),
    profile.rulesDir || null,
  ].filter((d) => d && fs.existsSync(d));
  const seen = new Set();
  const rules = [];
  for (const d of dirs) {
    for (const r of loadRulesFromMarkdown(d)) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        rules.push(r);
      }
    }
  }
  return { rules, dirs, declared: false };
}

/** 按 audit 同口径加载规则全集：声明式档案 → 声明目录合并；未声明 → rulesDir(通用) + 类别规则 */
export function loadRulesForProfile(profile, rulesDir) {
  const cat = loadCategoryRules(profile);
  if (cat.declared) return cat.rules;
  return mergeRulesById(loadRulesFromMarkdown(rulesDir), cat.rules);
}

/** 需求文档域禁用静默降级：缓存已绑定 req 域档案时，issues-add/report 必须以相同 --profile 运行 */
export function assertCacheProfileBinding(raw, optsProfileName) {
  const cachedName = raw?.profile?.name || null;
  if (!cachedName) return;
  const cachedSlug = profileRulesSlug(cachedName);
  if (cachedSlug !== "req" && cachedSlug !== "req-agent") return; // 测评域沿用现网行为
  const given = optsProfileName
    ? profileRulesSlug(String(optsProfileName).trim())
    : null;
  if (!given) {
    throw new Error(
      `PROFILE_REQUIRED：该缓存属于「${cachedName}」档案（需求文档域禁用静默降级），请以相同 --profile 运行本命令。`,
    );
  }
  if (given !== cachedSlug) {
    throw new Error(
      `PROFILE_MISMATCH：缓存档案「${cachedName}」与 --profile "${optsProfileName}" 不一致，拒绝处理（防用错类别重跑）。`,
    );
  }
}

export const collectOption = (v, prev) => prev.concat([v]);

/** WP7（7.2）：从 审查台账.jsonl 派生 过程数据/批次清单.json。
 *  只抽取 issues_add / audit_mark 事件，字段按台账实际字段容错（缺失为 null）。 */
export function writeBatchManifest(dest, cacheDir) {
  const candidates = [
    path.join(cacheDir, "审查台账.jsonl"),
    path.join(cacheDir, "审查进度.jsonl"),
  ];
  const ledgerPath = candidates.find((p) => fs.existsSync(p));
  if (!ledgerPath) return 0;
  const batches = [];
  let text = "";
  try {
    text = fs.readFileSync(ledgerPath, "utf-8").replace(/^\uFEFF/, "");
  } catch {
    return 0;
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.action !== "issues_add" && e.action !== "audit_mark") continue;
    const blocks = Array.isArray(e.reviewed_blocks) ? e.reviewed_blocks.length : null;
    batches.push({
      batch: e.batch ?? null,
      round: e.round ?? null,
      blocks,
      issue_count: e.added ?? null,
      action: e.action,
      ts: e.ts ?? null,
    });
  }
  try {
    fs.writeFileSync(path.join(dest, "批次清单.json"), JSON.stringify(batches, null, 2), "utf-8");
    return batches.length;
  } catch {
    return 0;
  }
}

/** WP7（7.5+7.6）：按 annotate.js 同口径推导 审核结果/<stem>/ 根目录。
 *  非标准布局（缓存父目录不是 审核工作区/缓存）返回 null，由调用方决定降级。 */
export function deriveReportRootForCache(cacheDir) {
  const cacheRoot = path.resolve(cacheDir);
  const parent = path.dirname(cacheRoot);
  const standard = /[/\\](?:缓存|审核工作区)$/.test(parent);
  if (!standard) return null;
  return {
    reportRoot: parent.replace(/[\\/](?:缓存|审核工作区)$/, path.sep + "审核结果"),
    stem: path.basename(cacheRoot),
  };
}

/** WP7（7.5+7.6）：audit 重跑前的"留底 + 快照"。
 *  1) 先把工作区的 报告数据.json / 台账 / 非空批次 快照到 审核结果/<stem>/初审/过程数据/；
 *  2) 再把 审核结果/<stem>/ 下所有版次目录（初审 / vN，不含"历史"）整体移入 历史/<ISO时间戳>/。
 *  返回 { stemDir, archiveDir } 或 null（非标准布局无法留底）。 */
export function archivePreviousRound(cacheDir) {
  const derived = deriveReportRootForCache(cacheDir);
  if (!derived) return null;
  const { reportRoot, stem } = derived;
  const stemDir = path.join(reportRoot, stem);
  if (!fs.existsSync(stemDir)) {
    ensureDir(stemDir);
  }
  // ① 先快照到 初审/过程数据/（含 批次清单.json）
  const snapReportDir = ensureDir(path.join(stemDir, "初审"));
  snapshotCoreArtifacts(snapReportDir, cacheDir, { revision: null });
  // ② 把已有的 初审 / vN 目录（排除"历史"）整体移入 历史/<时间戳>/
  const archiveCandidates = [];
  try {
    for (const name of fs.readdirSync(stemDir)) {
      if (name === "历史") continue;
      const full = path.join(stemDir, name);
      if (!fs.statSync(full).isDirectory()) continue;
      if (name === "初审" || /^v\d+$/.test(name) || name === "修订") {
        archiveCandidates.push(name);
      }
    }
  } catch {
    /* 目录不可读时跳过归档 */
  }
  let archiveDir = null;
  if (archiveCandidates.length) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    archiveDir = ensureDir(path.join(stemDir, "历史", stamp));
    for (const name of archiveCandidates) {
      try {
        fs.renameSync(path.join(stemDir, name), path.join(archiveDir, name));
      } catch (err) {
        console.warn(`! 留底移动失败：${name} → ${err.message}`);
      }
    }
  }
  return { stemDir, archiveDir };
}
