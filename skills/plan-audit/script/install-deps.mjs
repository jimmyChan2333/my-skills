#!/usr/bin/env node
/**
 * 依赖自检 + 安装（内网兼容）。
 *
 * 常规路径：npm install（按 package.json / package-lock.json 声明的版本与完整性）。
 * 兜底路径（**默认开启**；PSA_DISABLE_VERSION_FALLBACK=1 或 PSA_ALLOW_VERSION_FALLBACK=0 可关闭）：
 *   1. 对缺失依赖逐个查询 registry 可用版本（npm view <pkg> versions --json）；
 *   2. 只挑选「满足原版本范围」的最高版，且版本必须严格符合 semver 白名单；
 *   3. 改写 package.json（首次改写前备份 .bak，不覆盖已有备份），
 *      用 --package-lock=false 重试安装（**不删除/挪动 lock 文件**）；
 *   4. 失败自动回滚 package.json 到本次启动时的内容。
 *
 * 安全约束：
 *   - PSA_REGISTRY 只接受合法 http(s) URL 且不含空白/shell 元字符；
 *   - 优先用 node 直接执行 npm-cli.js（shell:false），从根上消除命令注入；
 *   - 安装一律 --ignore-scripts，避免依赖生命周期脚本执行；
 *   - 降级路径仍受控：严格 semver 白名单、只取满足原范围的版本、保留 lock 文件、
 *     --ignore-scripts、失败自动回滚；需要更严格策略时可整体关闭降级。
 *
 * 镜像源：PSA_REGISTRY（或 MSA_REGISTRY）。由 psa.cmd / psa.sh 在依赖缺失时调用。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PKG_FILE = path.join(SCRIPT_ROOT, "package.json");
const LOCK_FILE = path.join(SCRIPT_ROOT, "package-lock.json");
const NM_DIR = path.join(SCRIPT_ROOT, "node_modules");
const IS_WIN = process.platform === "win32";
/**
 * 内网自动降级默认开启，可用任一方式关闭：
 *   PSA_DISABLE_VERSION_FALLBACK=1   或   PSA_ALLOW_VERSION_FALLBACK=0
 * 显式 PSA_ALLOW_VERSION_FALLBACK=1 仍兼容（等同开启）。
 */
const ALLOW_VERSION_FALLBACK =
  process.env.PSA_DISABLE_VERSION_FALLBACK !== "1" &&
  process.env.PSA_ALLOW_VERSION_FALLBACK !== "0";

function log(msg) {
  console.log(`[psa-install] ${msg}`);
}
function warn(msg) {
  console.warn(`[psa-install] ${msg}`);
}

/** 外部镜像地址白名单：拒绝空白与所有 cmd/shell 元字符（含 %/! 的环境变量展开） */
function validateRegistry(raw) {
  if (!raw) return [];
  const s = String(raw).trim();
  if (!/^https?:\/\/[^\s"'`<>&|;^()%!\\]*$/i.test(s)) {
    warn(`PSA_REGISTRY 非法（仅接受不含空白/元字符的 http(s) URL），已忽略`);
    return [];
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
  } catch {
    warn(`PSA_REGISTRY 无法解析，已忽略`);
    return [];
  }
  return ["--registry", s];
}
const REGISTRY_ARGS = validateRegistry(process.env.PSA_REGISTRY || process.env.MSA_REGISTRY);

/** 优先 node + npm-cli.js（无需 shell）；Windows 下找不到即失败退出，绝不回退 shell 调用 */
function findNpm() {
  const dir = path.dirname(process.execPath);
  for (const c of [
    path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(dir, "..", "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ]) {
    if (fs.existsSync(c)) {
      return { cmd: process.execPath, prefix: [c], useShell: false };
    }
  }
  if (!IS_WIN) {
    const local = path.join(dir, "npm");
    return { cmd: fs.existsSync(local) ? local : "npm", prefix: [], useShell: false };
  }
  // Windows：spawn npm.cmd 必须开 shell，属于注入面 —— 拒绝降级（对齐安全基线）
  return null;
}
const NPM = findNpm();
if (!NPM) {
  warn("未找到 npm-cli.js；Windows 下不会启用 shell 调用（避免命令注入）。");
  warn("请使用完整的内置 Node 发行版，或先手动执行 npm install 再重试。");
  process.exit(1);
}

/** 执行 npm：capture=true 时捕获 stdout（供 JSON 解析） */
function runNpm(args, capture) {
  return spawnSync(NPM.cmd, [...NPM.prefix, ...args, ...REGISTRY_ARGS], {
    cwd: SCRIPT_ROOT,
    encoding: "utf-8",
    shell: NPM.useShell,
    stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
  });
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PKG_NAME_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i;

function semverParts(v) {
  const m = String(v).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function cmpSemver(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
/** 判定 v 是否满足 ^x.y.z / ~x.y.z / x.y.z / >=x.y.z（不处理 OR/通配，够用） */
function satisfies(range, v) {
  const p = semverParts(v);
  if (!p) return false;
  const m = String(range || "*").trim().match(/^(\^|~|>=?)?\s*v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return true;
  const op = m[1] || "";
  const min = [Number(m[2]), Number(m[3]), Number(m[4])];
  const c = cmpSemver(p, min);
  if (op === "^") return p[0] === min[0] && c >= 0;
  if (op === "~") return p[0] === min[0] && p[1] === min[1] && c >= 0;
  if (op === ">=") return c >= 0;
  if (op === ">") return c > 0;
  return c === 0;
}
/** 只从「满足原范围」的合法版本里挑最高版；无匹配则拒绝降级，避免装到任意版本 */
function pickVersion(versions, range) {
  const sorted = versions
    .filter((v) => SEMVER_RE.test(v))
    .map((v) => ({ v, p: semverParts(v) }))
    .filter((x) => x.p)
    .sort((a, b) => cmpSemver(a.p, b.p));
  const ok = sorted.filter((x) => satisfies(range, x.v));
  return ok.length ? ok[ok.length - 1].v : null;
}

function missingDeps(deps) {
  return Object.keys(deps || {}).filter(
    (n) => !fs.existsSync(path.join(NM_DIR, ...n.split("/"))),
  );
}

function viewVersions(name) {
  if (!PKG_NAME_RE.test(name)) {
    warn(`依赖名不合法，跳过查询：${name}`);
    return [];
  }
  const r = runNpm(["view", name, "versions", "--json"], true);
  if (r.status !== 0 || !r.stdout) return [];
  try {
    const arr = JSON.parse(r.stdout);
    const list = Array.isArray(arr) ? arr : [arr];
    return list.map(String).filter((v) => SEMVER_RE.test(v));
  } catch {
    return [];
  }
}

function npmInstall(extraArgs = []) {
  return runNpm(
    ["install", "--no-audit", "--no-fund", "--ignore-scripts", ...extraArgs],
    false,
  );
}

// —— 主流程 ——
log(
  `npm 执行方式：${NPM.useShell ? "npm.cmd（回退）" : "node + npm-cli.js（无 shell）"}` +
    ` · 内网自动降级：${ALLOW_VERSION_FALLBACK ? "开启" : "关闭"}`,
);
let pkg;
let originalPkgText;
try {
  originalPkgText = fs.readFileSync(PKG_FILE, "utf-8");
  pkg = JSON.parse(originalPkgText);
} catch (err) {
  warn(`package.json 无法解析：${err.message}`);
  process.exit(1);
}
const deps = pkg.dependencies || {};
const missing = missingDeps(deps);
if (!missing.length) {
  log(`依赖齐全（${Object.keys(deps).join(", ") || "无依赖声明"}），跳过安装`);
  process.exit(0);
}

log(`缺失依赖：${missing.join(", ")}，开始安装…`);
if (npmInstall().status === 0) {
  log("依赖安装完成");
  process.exit(0);
}

if (!ALLOW_VERSION_FALLBACK) {
  warn("常规安装失败，且自动降级已关闭（PSA_DISABLE_VERSION_FALLBACK=1 / PSA_ALLOW_VERSION_FALLBACK=0）。");
  warn("排查：① 检查 PSA_REGISTRY 是否指向可用镜像；② 手动修正 package.json 版本后重跑；");
  warn("或取消上述环境变量以启用默认降级（严格 semver、保留 lock、--ignore-scripts、失败回滚）。");
  process.exit(1);
}

warn("内网自动降级已开启：查询可用版本并尝试降级…");
const original = { ...deps };
let modified = false;
for (const name of missing) {
  const versions = viewVersions(name);
  if (!versions.length) {
    warn(`无法查询 ${name} 的可用版本（或返回版本均不合法）。请检查 registry 连通性。`);
    process.exit(1);
  }
  const v = pickVersion(versions, original[name]);
  if (!v) {
    warn(`${name} 在 registry 没有满足 ${original[name]} 的版本，拒绝降级到任意版本。`);
    warn("请手动确认可用版本后修改 package.json，或修正 PSA_REGISTRY 指向正确镜像。");
    process.exit(1);
  }
  if (v !== original[name]) {
    deps[name] = v;
    modified = true;
    log(`改写版本：${name} ${original[name]} → ${v}`);
  } else {
    log(`${name}@${v} 在镜像可用且满足 ${original[name]}，不改写`);
  }
}

if (modified) {
  if (!fs.existsSync(`${PKG_FILE}.bak`)) {
    fs.copyFileSync(PKG_FILE, `${PKG_FILE}.bak`);
    log("package.json 已备份为 package.json.bak");
  }
  fs.writeFileSync(PKG_FILE, `${JSON.stringify(pkg, null, 2)}\n`, "utf-8");
  log("package.json 已按可用版本改写");
}

// lock 文件保留不动，仅本次安装忽略它；失败可无损回滚
log(`安装时临时忽略 ${path.basename(LOCK_FILE)}（文件本身保留不改）`);
if (npmInstall(["--package-lock=false"]).status === 0) {
  log("兜底安装成功（建议复核 package.json 改动后再提交）");
  process.exit(0);
}

if (modified) {
  fs.writeFileSync(PKG_FILE, originalPkgText, "utf-8");
  log("已回滚 package.json 到本次启动时的内容");
}
warn("兜底安装仍失败。请检查网络/镜像，或手动执行：npm install");
process.exit(1);
