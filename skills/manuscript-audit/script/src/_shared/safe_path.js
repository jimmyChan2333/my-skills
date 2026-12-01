/**
 * 路径安全基座：所有用户可控路径的统一入口。
 * 目标：越界/误传不造成不可逆删除或任意文件读写。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ILLEGAL_NAME = /[\\/:*?"<>|\x00-\x1f]/;
const ILLEGAL_NAME_G = /[\\/:*?"<>|\x00-\x1f]/g;
const WIN_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

export function canonical(abs) {
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return path.resolve(abs);
  }
}

/** target 是否位于 base 之内（含相等） */
export function isInside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return (
    rel === "" ||
    (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`))
  );
}

/**
 * 拒绝删除/写入高危目录：盘根、家目录及其常用子目录、系统目录、
 * 以及调用方显式保护的项目根（工作区根/包根/脚本根及其祖先）。
 */
export function assertNotDangerous(abs, { label = "目录", protectedRoots = [] } = {}) {
  const p = path.resolve(abs);
  const home = os.homedir();
  const forbidden = [
    path.parse(p).root,
    home,
    path.join(home, "Desktop"),
    path.join(home, "Documents"),
    path.join(home, "Downloads"),
    path.join(home, "Pictures"),
    path.join(home, "OneDrive"),
    process.env.USERPROFILE,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/var",
    "/System",
    "/Library",
    ...protectedRoots,
  ].filter(Boolean);

  for (const raw of forbidden) {
    const b = path.resolve(String(raw));
    // p 等于危险目录，或 p 是危险目录的祖先（删除会连带毁掉它）
    if (p === b || isInside(p, b)) {
      throw new Error(`${label}指向受保护目录，已拒绝：${p}`);
    }
  }
  return p;
}

/** 解析并强制约束在 base 之内；用于缓存 JSON / 批次文件派生出的路径 */
export function safeResolveUnder(base, user, label = "路径") {
  const b = canonical(base);
  const p = path.resolve(String(user ?? ""));
  if (!isInside(b, p)) {
    throw new Error(`${label}越界：${p} 不在 ${b} 内`);
  }
  return p;
}

/** 稿件名（--stem）：只接受单个文件名，拒绝 ".." 与非法字符 */
export function safeStem(raw, fallback = "未命名") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  if (s.split(/[\\/]+/).includes("..")) {
    throw new Error(`--stem 不能包含 ".."：${s}`);
  }
  const base = path.basename(s, path.extname(s));
  if (!base || base === "." || ILLEGAL_NAME.test(base) || WIN_DEVICE.test(base)) {
    throw new Error(`--stem 含非法字符或 Windows 保留名：${s}`);
  }
  return base.slice(0, 120);
}

/** 输出文件名净化（保留中文、字母、数字、下划线、连字符、点） */
export function safeFileName(raw, fallback = "file") {
  let s = String(raw ?? "")
    .replace(ILLEGAL_NAME_G, "-")
    .replace(/\.{2,}/g, "-")
    .trim();
  if (!s || s === "." || WIN_DEVICE.test(s)) s = fallback;
  return s.slice(0, 120);
}

/** 引擎在缓存目录里自己产出的条目（用于工作区外目录的安全降级清空） */
const ENGINE_CACHE_ENTRIES = [
  "报告数据.json",
  "工作稿.md",
  "切块清单.md",
  "切块清单.json",
  "chunk_metrics.json",
  "chunk_manifest.json",
  "agent_chunks.json",
  "排版检查报告.md",
  "切块",
  "debug",
];

/**
 * 清空缓存：默认缓存根内保持原有整目录重建行为；
 * 指向工作区外时只清引擎产物，绝不删用户无关文件。
 */
export function resetCacheDir(dir, { cacheRoot, protectedRoots = [], label = "缓存目录" } = {}) {
  const abs = assertNotDangerous(dir, { label, protectedRoots });
  const root = cacheRoot ? canonical(cacheRoot) : null;
  const inEngineRoot = root && abs !== root && isInside(root, abs);

  if (inEngineRoot) {
    fs.rmSync(abs, { recursive: true, force: true });
    fs.mkdirSync(abs, { recursive: true });
    return { dir: abs, cleared: true, scoped: true };
  }
  // 工作区外：只删引擎已知产物；无引擎标记的新目录完全不动
  const hasMarker =
    fs.existsSync(abs) &&
    ENGINE_CACHE_ENTRIES.some((n) => fs.existsSync(path.join(abs, n)));
  if (!hasMarker) {
    fs.mkdirSync(abs, { recursive: true });
    return { dir: abs, cleared: false, scoped: false };
  }
  for (const name of ENGINE_CACHE_ENTRIES) {
    fs.rmSync(path.join(abs, name), { recursive: true, force: true });
  }
  fs.mkdirSync(abs, { recursive: true });
  return { dir: abs, cleared: true, scoped: false };
}
