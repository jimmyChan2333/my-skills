#!/usr/bin/env node
/**
 * 依赖自检 + 兜底安装（内网兼容，可选方案）
 *
 * 常规路径：npm install（按 package.json 声明的版本范围）。
 * 兜底路径（内网镜像缺指定版本时自动触发）：
 *   1. 对缺失依赖逐个查询 registry 可用版本（npm view <pkg> versions --json）；
 *   2. 只从稳定版里选一个满足原范围的最高版；
 *   3. 临时改写 package.json 版本号、临时移开 package-lock.json；
 *   4. 重试安装，并在 finally 中无条件恢复两个清单文件（杜绝版本漂移）。
 *
 * 安全约束：
 *   - 全程 shell:false，参数以数组传递，MSA_REGISTRY 与包名均做白名单校验；
 *   - 直接调用 npm 的 JS 入口（npm-cli.js），绕开 Windows 的 npm.cmd/shell；
 *   - 安装加 --ignore-scripts，避免第三方包安装脚本执行。
 *
 * 镜像源：默认沿用 npm 配置；可用环境变量 MSA_REGISTRY 指定（如内网镜像）。
 * 由 msa.cmd / msa.sh 在 node_modules 缺失时自动调用，也可单独执行：node install-deps.mjs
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
const PKG_NAME_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i;

function log(msg) {
  console.log(`[msa-install] ${msg}`);
}
function warn(msg) {
  console.warn(`[msa-install] ${msg}`);
}
function die(msg) {
  warn(msg);
  process.exit(1);
}

/** 环境变量只接受标准 http(s) URL，且不含内嵌凭据 */
function sanitizeRegistry(raw) {
  if (!raw) return "";
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    die("MSA_REGISTRY 不是合法 URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    die("MSA_REGISTRY 仅允许 http/https 协议");
  }
  if (!url.hostname || url.username || url.password) {
    die("MSA_REGISTRY 主机非法或包含内嵌凭据");
  }
  return url.toString();
}

const REGISTRY = sanitizeRegistry(process.env.MSA_REGISTRY);
const REGISTRY_ARGS = REGISTRY ? ["--registry", REGISTRY] : [];

/**
 * 优先用 npm 的 JS 入口配合当前 node 可执行文件，彻底避开 .cmd/shell。
 * 内置 Node 发行版与官方安装版的布局均为 <node>/../node_modules/npm/bin/npm-cli.js。
 */
function findNpmInvoker() {
  const cli = path.join(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  if (fs.existsSync(cli)) {
    return { cmd: process.execPath, prefix: [cli], label: cli };
  }
  if (!IS_WIN) return { cmd: "npm", prefix: [], label: "npm" };
  // Windows 下 spawn .cmd 必须开 shell，属于注入面，故拒绝降级
  return null;
}

/** 全程 shell:false：所有参数都是独立 argv，不拼命令行字符串 */
function runNpm(invoker, args, capture) {
  return spawnSync(invoker.cmd, [...invoker.prefix, ...args, ...REGISTRY_ARGS], {
    cwd: SCRIPT_ROOT,
    encoding: "utf-8",
    shell: false,
    stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
  });
}

function semverParts(v) {
  const s = String(v).trim();
  if (s.includes("-")) return null; // 排除 1.2.3-beta.1 等预发布版
  const m = s.match(/^v?(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/);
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
  if (!m) return false; // 范围不可解析时保守拒绝，不再「不设限」
  const op = m[1] || "";
  const min = [Number(m[2]), Number(m[3]), Number(m[4])];
  const c = cmpSemver(p, min);
  if (op === "^") return p[0] === min[0] && c >= 0;
  if (op === "~") return p[0] === min[0] && p[1] === min[1] && c >= 0;
  if (op === ">=") return c >= 0;
  if (op === ">") return c > 0;
  return c === 0;
}
/** 从可用稳定版里挑：优先满足原范围的最高版；否则取最高可用稳定版 */
function pickVersion(versions, range) {
  const sorted = versions
    .map((v) => ({ v, p: semverParts(v) }))
    .filter((x) => x.p)
    .sort((a, b) => cmpSemver(a.p, b.p));
  if (!sorted.length) return null;
  const ok = sorted.filter((x) => satisfies(range, x.v));
  return (ok[ok.length - 1] || sorted[sorted.length - 1]).v;
}

/** node_modules 里是否已装（支持 @scope/pkg） */
function missingDeps(deps) {
  return Object.keys(deps || {}).filter(
    (n) => !fs.existsSync(path.join(NM_DIR, ...n.split("/"))),
  );
}

function viewVersions(invoker, name) {
  const r = runNpm(invoker, ["view", name, "versions", "--json"], true);
  if (r.status !== 0 || !r.stdout) return [];
  try {
    const arr = JSON.parse(r.stdout);
    return Array.isArray(arr) ? arr.map(String) : [String(arr)];
  } catch {
    warn(`registry 返回了非 JSON 数据（${name}），按无可用版本处理`);
    return [];
  }
}

function npmInstall(invoker) {
  return runNpm(
    invoker,
    ["install", "--no-audit", "--no-fund", "--ignore-scripts"],
    false,
  );
}

function main() {
  const invoker = findNpmInvoker();
  if (!invoker) {
    warn("未找到 npm-cli.js；Windows 下不会启用 shell 调用（避免命令注入）。");
    warn("请使用完整的内置 Node 发行版，或先手动执行 npm install 再重试。");
    return 1;
  }

  let pkg;
  let originalPkgText;
  try {
    originalPkgText = fs.readFileSync(PKG_FILE, "utf-8");
    pkg = JSON.parse(originalPkgText);
  } catch (err) {
    warn(`package.json 无法解析：${err.message}`);
    return 1;
  }
  const originalLockBuf = fs.existsSync(LOCK_FILE)
    ? fs.readFileSync(LOCK_FILE)
    : null;

  const deps = pkg.dependencies || {};
  for (const name of Object.keys(deps)) {
    if (!PKG_NAME_RE.test(name)) die(`package.json 中存在非法包名：${name}`);
  }
  const missing = missingDeps(deps);
  if (!missing.length) {
    log(`依赖齐全（${Object.keys(deps).join(", ") || "无依赖声明"}），跳过安装`);
    return 0;
  }

  log(`缺失依赖：${missing.join(", ")}，开始安装…`);
  log(`npm：${invoker.label}${REGISTRY ? `（registry：${REGISTRY}）` : ""}`);
  if (npmInstall(invoker).status === 0) {
    log("依赖安装完成");
    return 0;
  }

  warn("常规安装失败（内网镜像可能缺指定版本），尝试查询可用版本并降级…");
  const original = { ...deps };
  let modified = false;
  try {
    for (const name of missing) {
      const versions = viewVersions(invoker, name);
      if (!versions.length) {
        warn(`无法查询 ${name} 的可用稳定版本。`);
        warn("请检查 npm registry 连通性；内网镜像可用环境变量 MSA_REGISTRY 指定，如：");
        warn("  Windows: set MSA_REGISTRY=http://<内网镜像> 后重跑 msa.cmd");
        warn("  Linux/macOS: MSA_REGISTRY=http://<内网镜像> bash msa.sh …");
        return 1;
      }
      const v = pickVersion(versions, original[name]);
      if (!v) {
        warn(`${name} 在 registry 无可用稳定版本`);
        return 1;
      }
      if (v !== original[name]) {
        deps[name] = v;
        modified = true;
        log(`临时改写版本：${name} ${original[name]} → ${v}`);
      } else {
        log(`${name}@${v} 在镜像可用且满足 ${original[name]}，不改写`);
      }
    }
    if (modified) {
      fs.writeFileSync(PKG_FILE, `${JSON.stringify(pkg, null, 2)}\n`, "utf-8");
      log("package.json 已临时改写（安装完成后自动恢复）");
    }
    if (originalLockBuf) {
      // 锁文件固定精确版本，是内网缺版本安装失败的常见主因
      fs.rmSync(LOCK_FILE, { force: true });
      log("package-lock.json 已临时移开（安装完成后自动恢复）");
    }
    if (npmInstall(invoker).status === 0) {
      log("兜底安装成功");
      return 0;
    }
    warn("兜底安装仍失败。请检查网络/镜像，或手动执行：npm install");
    return 1;
  } finally {
    // 成功/失败都恢复，保证仓库清单不被安装器永久改写
    try {
      fs.writeFileSync(PKG_FILE, originalPkgText, "utf-8");
      if (originalLockBuf) {
        fs.writeFileSync(LOCK_FILE, originalLockBuf);
      } else if (fs.existsSync(LOCK_FILE)) {
        fs.rmSync(LOCK_FILE, { force: true });
      }
      log("已恢复 package.json / package-lock.json 原始内容");
    } catch (err) {
      warn(`恢复原始清单失败，请手动检查：${err.message}`);
    }
  }
}

process.exit(main());
