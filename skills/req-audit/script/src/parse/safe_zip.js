/**
 * OOXML / ZIP 安全读取层（统一入口）。
 *
 * 解决两类问题：
 *  1) zip bomb：加载前校验文件体积、ZIP 条目数、单条目与累计解压后大小；
 *     解压每个条目之前再校验一次，超限直接拒绝。
 *  2) 重复 IO：同一文件在一次进程内只 readFileSync 一次、只 loadAsync 一次，
 *     buffer 与 zip 实例按 (路径 + size + mtime) 缓存复用。
 *
 * 写场景（annotate 会往 zip 里塞 comments.xml）请用 useCache:false，
 * 避免污染只读缓存中的 zip 实例。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

export const ZIP_LIMITS = Object.freeze({
  maxInputBytes: 64 * 1024 * 1024,
  maxEntries: 2000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  /** 单个 zip 的声明解压总量 / 输入体积 压缩比上限（正常 OOXML 实测 ~17 倍） */
  maxRatio: 300,
  /** 进程级「实际解压字节」预算：不信任 ZIP 头声明值，按真实解压量累计 */
  maxProcessUncompressedBytes: 512 * 1024 * 1024,
});

/** 最多缓存 8 个文件，避免长驻内存 */
const MAX_CACHED_FILES = 8;
const fileCache = new Map();

function fmtMB(n) {
  return `${Math.round(n / 1024 / 1024)}MB`;
}

/** 取（或建）缓存项：同一路径 + 体积 + mtime 视为同一版本 */
function cachedEntry(p, limits) {
  const abs = path.resolve(String(p));
  const st = fs.statSync(abs);
  if (st.size > limits.maxInputBytes) {
    throw new Error(
      `文件过大（${fmtMB(st.size)} > ${fmtMB(limits.maxInputBytes)}），拒绝解析：${abs}`,
    );
  }
  const key = `${abs}\u0000${st.size}\u0000${Math.round(st.mtimeMs)}`;
  let entry = fileCache.get(key);
  if (!entry) {
    entry = { buf: fs.readFileSync(abs), zip: null };
    if (fileCache.size >= MAX_CACHED_FILES) {
      fileCache.delete(fileCache.keys().next().value);
    }
    fileCache.set(key, entry);
  }
  return entry;
}

/** 只读复用：文件字节（已过体积上限校验） */
export function getFileBuffer(p, limits = ZIP_LIMITS) {
  return cachedEntry(p, limits).buf;
}

/** JSZip 内部 CompressedObject 带 uncompressedSize；取不到时返回 null */
function declaredSize(file) {
  const n = Number(file?._data?.uncompressedSize);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function assertZipLimits(zip, limits = ZIP_LIMITS, label = "", inputBytes = 0) {
  const files = Object.values(zip.files || {}).filter((f) => !f.dir);
  if (files.length > limits.maxEntries) {
    throw new Error(
      `ZIP 条目过多（${files.length} > ${limits.maxEntries}），拒绝解析${label ? `：${label}` : ""}`,
    );
  }
  let total = 0;
  for (const f of files) {
    const size = declaredSize(f);
    if (size != null && size > limits.maxEntryBytes) {
      throw new Error(
        `ZIP 条目解压后过大（${f.name}，${fmtMB(size)} > ${fmtMB(limits.maxEntryBytes)}），拒绝解析`,
      );
    }
    total += size || 0;
    if (total > limits.maxTotalBytes) {
      throw new Error(
        `ZIP 累计解压后过大（>${fmtMB(limits.maxTotalBytes)}），拒绝解析${label ? `：${label}` : ""}`,
      );
    }
  }
  // 压缩比初筛（声明值可伪造，仅作前置闸；真正防线是 readZipText/Buffer 的实际解压预算）：
  // 输入体积 > 1KB 且声明解压总量 / 输入 > maxRatio 时直接拒绝
  if (inputBytes > 1024 && total / inputBytes > limits.maxRatio) {
    throw new Error(
      `ZIP 压缩比异常（${(total / inputBytes).toFixed(0)} 倍 > ${limits.maxRatio}），疑似压缩包炸弹，拒绝解析${label ? `：${label}` : ""}`,
    );
  }
}

function assertEntrySize(file, limits, name) {
  const size = declaredSize(file);
  if (size != null && size > limits.maxEntryBytes) {
    throw new Error(
      `ZIP 条目解压后过大（${name}，${fmtMB(size)} > ${fmtMB(limits.maxEntryBytes)}），拒绝解析`,
    );
  }
  return size;
}

/**
 * 安全加载 ZIP。默认复用进程内缓存；写场景传 { useCache: false }。
 * @returns {Promise<JSZip>}
 */
export async function loadZipSafe(p, opts = {}) {
  const { limits = ZIP_LIMITS, useCache = true } = opts;
  const abs = path.resolve(String(p));
  const entry = cachedEntry(abs, limits);
  if (useCache && entry.zip) return entry.zip;
  const zip = await JSZip.loadAsync(entry.buf);
  assertZipLimits(zip, limits, abs, entry.buf.length);
  if (useCache) entry.zip = zip;
  return zip;
}

/** 实际解压字节累计：ZIP 头声明值可伪造为 0，预算必须按真实解压量计 */
let processUncompressedBytes = 0;
/** 每个 zip 实例已解压字节数（loadZipSafe 传入输入体积用于压缩比参考） */
const perZipUncompressed = new WeakMap();

function chargeUncompressed(zip, bytes, limits, name) {
  processUncompressedBytes += bytes;
  const perZip = perZipUncompressed.get(zip) || 0;
  perZipUncompressed.set(zip, perZip + bytes);
  if (processUncompressedBytes > limits.maxProcessUncompressedBytes) {
    throw new Error(
      `本次运行解压总量超预算（>${fmtMB(limits.maxProcessUncompressedBytes)}），疑似压缩包炸弹，拒绝继续（${name}）`,
    );
  }
}

/** 读取文本条目（不存在返回 null），解压前后各校验一次大小 + 实解压预算 */
export async function readZipText(zip, name, limits = ZIP_LIMITS) {
  const file = zip.file(name);
  if (!file) return null;
  // 文本缓存：同一 zip 实例的同一只读条目只解压一次（P2：一次 audit 中
  // document.xml 会被 parseDocx / parseDocxLayout / attachments 解压多次）。
  // 缓存按 zip 实例隔离（WeakMap）；条目被 zip.file() 重写后应换新实例或直读。
  let cache = textCache.get(zip);
  if (!cache) {
    cache = new Map();
    textCache.set(zip, cache);
  }
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  assertEntrySize(file, limits, name);
  const buf = await file.async("nodebuffer");
  if (buf.length > limits.maxEntryBytes) {
    throw new Error(
      `ZIP 条目解压后过大（${name}，${fmtMB(buf.length)}），拒绝解析`,
    );
  }
  chargeUncompressed(zip, buf.length, limits, name);
  const text = buf.toString("utf-8");
  if (cache.size > 256) cache.clear();
  cache.set(name, text);
  return text;
}

/** 读取二进制条目（不存在返回 null），不做文本缓存（annotate 等写场景使用） */
export async function readZipBuffer(zip, name, limits = ZIP_LIMITS) {
  const file = zip.file(name);
  if (!file) return null;
  assertEntrySize(file, limits, name);
  const buf = await file.async("nodebuffer");
  if (buf.length > limits.maxEntryBytes) {
    throw new Error(
      `ZIP 条目解压后过大（${name}，${fmtMB(buf.length)}），拒绝解析`,
    );
  }
  chargeUncompressed(zip, buf.length, limits, name);
  return buf;
}

/** 只读文本条目缓存（按 zip 实例隔离） */
const textCache = new WeakMap();

export function clearZipCache() {
  fileCache.clear();
  // textCache 以 WeakMap 按实例隔离，随 JSZip 实例回收；这里重置解压预算
  processUncompressedBytes = 0;
}
