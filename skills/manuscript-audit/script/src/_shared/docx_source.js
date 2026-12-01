/**
 * docx/xlsx 读取统一入口：文件限额 + 压缩包炸弹防护 + 单次流程内缓存。
 * - readZipBuffer：按 路径+size+mtime 缓存 Buffer，省去重复读盘（docHash/解析/标注）
 * - getDocxZip：共享只读 JSZip 实例，避免同一稿件重复解压
 * - freshDocxZip：写场景（批注注入）用独立实例，不污染缓存
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

export const ZIP_LIMITS = {
  maxFileBytes: 100 * 1024 * 1024,
  maxEntries: 3000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalUncompressed: 256 * 1024 * 1024,
  maxRatio: 300,
};

const MAX_CACHE = 4;
const bufCache = new Map();
const zipCache = new Map();

function put(map, key, value) {
  map.set(key, value);
  if (map.size > MAX_CACHE) {
    map.delete(map.keys().next().value);
  }
}

export function assertFileSafe(abs, { maxBytes = ZIP_LIMITS.maxFileBytes } = {}) {
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error(`不是普通文件：${path.basename(abs)}`);
  if (st.size > maxBytes) {
    throw new Error(
      `文件过大（${(st.size / 1048576).toFixed(1)} MB > ${(maxBytes / 1048576).toFixed(0)} MB）：${path.basename(abs)}`,
    );
  }
  return st;
}

export function readZipBuffer(abs) {
  const p = path.resolve(String(abs));
  const st = assertFileSafe(p);
  const key = `${p}|${st.size}|${st.mtimeMs}`;
  const hit = bufCache.get(key);
  if (hit) return { buf: hit.buf, key };
  const buf = fs.readFileSync(p);
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error(`不是有效的 ZIP/Office 文件（缺少 PK 魔数）：${path.basename(p)}`);
  }
  put(bufCache, key, { buf });
  return { buf, key };
}

function assertZipSafe(zip, buf) {
  const files = zip.files || {};
  const names = Object.keys(files);
  if (names.length > ZIP_LIMITS.maxEntries) {
    throw new Error(`压缩包条目数超过上限 ${ZIP_LIMITS.maxEntries}`);
  }
  let total = 0;
  for (const name of names) {
    const entry = files[name];
    if (entry?.dir) continue;
    const size = Number(entry?._data?.uncompressedSize ?? 0);
    if (size > ZIP_LIMITS.maxEntryBytes) {
      throw new Error(`压缩包条目解压后过大：${name}`);
    }
    total += size;
    if (total > ZIP_LIMITS.maxTotalUncompressed) {
      throw new Error("压缩包累计解压体积超过上限，已拒绝（疑似压缩包炸弹）");
    }
  }
  if (buf.length > 0 && total / buf.length > ZIP_LIMITS.maxRatio) {
    throw new Error("压缩包压缩比异常，已拒绝（疑似压缩包炸弹）");
  }
}

/** 只读共享实例：parseDocx / 版式扫描 / 结构预检走这里 */
export async function getDocxZip(abs) {
  const { buf, key } = readZipBuffer(abs);
  const hit = zipCache.get(key);
  if (hit) return hit;
  const zip = await JSZip.loadAsync(buf);
  assertZipSafe(zip, buf);
  put(zipCache, key, zip);
  return zip;
}

/** 写场景独立实例：annotate.js 会 zip.file(...) 改内容，不能共享 */
export async function freshDocxZip(abs) {
  const { buf } = readZipBuffer(abs);
  const zip = await JSZip.loadAsync(buf);
  assertZipSafe(zip, buf);
  return zip;
}

/**
 * S5：实际解压字节预算——ZIP 头声明值（_data.uncompressedSize）攻击者可伪造为 0，
 * 累计初筛不可信；真实防线按每次解压的实际字节数在进程级累计。
 */
let processUncompressedBytes = 0;
/** 只读文本条目缓存：按 zip 实例隔离（WeakMap），同一 zip 的同一只读条目只解压一次 */
const zipTextCache = new WeakMap();

function chargeUncompressed(bytes, name) {
  processUncompressedBytes += bytes;
  if (processUncompressedBytes > ZIP_LIMITS.maxTotalUncompressed) {
    throw new Error(
      `本次运行实际解压总量超过预算（>${ZIP_LIMITS.maxTotalUncompressed / 1048576}MB），疑似压缩包炸弹，拒绝继续（${name}）`,
    );
  }
}

/** 读取条目文本，带单条目解压大小校验 + 实解压预算 + 文本缓存 */
export async function readZipText(zip, name, { required = false } = {}) {
  const entry = zip.file(name);
  if (!entry) {
    if (required) throw new Error(`缺少 ${name}`);
    return "";
  }
  let cache = zipTextCache.get(zip);
  if (!cache) {
    cache = new Map();
    zipTextCache.set(zip, cache);
  }
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  const buf = await entry.async("nodebuffer");
  if (buf.length > ZIP_LIMITS.maxEntryBytes) {
    throw new Error(`条目解压后过大：${name}`);
  }
  chargeUncompressed(buf.length, name);
  const text = buf.toString("utf-8");
  if (cache.size > 256) cache.clear();
  cache.set(name, text);
  return text;
}

/** 清空缓存（长驻进程/批量处理时可调用） */
export function clearSourceCache() {
  bufCache.clear();
  zipCache.clear();
  // zipTextCache 按 WeakMap 随实例回收；重置实际解压预算
  processUncompressedBytes = 0;
}
