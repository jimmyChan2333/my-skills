// 审查配置生效链（additive）：环境变量 > 缓存级「审查配置.json」> 包 config.json > 内置默认
// 仅服务白名单两键（批次块数/并行度）；默认值 = 现状行为（3 块/批、5 并发），
// 未做任何配置时所有命令行为与改造前完全一致。
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./_shared/atomic_write.js";

/** 配置键白名单与取值范围（超出范围的层值视为未设置，不生效） */
export const CONFIG_KEYS = {
  "coverageGuard.maxChunks": {
    env: "PSA_COVERAGE_MAX_CHUNKS",
    min: 1,
    max: 20,
    def: 3,
    desc: "覆盖面护栏：单次 issues-add 提交覆盖正文块数上限（勾稽/完整性轮豁免不受影响）",
  },
  "agent.maxParallel": {
    env: "PSA_MAX_PARALLEL",
    min: 1,
    max: 16,
    def: 5,
    desc: "Agent 并行编排子任务数上限（引擎不调度并发，仅向 Agent 公示生效值）",
  },
};

/** 缓存级配置文件路径：<缓存目录>/审查配置.json */
export function cacheConfigPath(cacheDir) {
  return path.join(cacheDir, "审查配置.json");
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

/** 读缓存级配置（文件缺失/损坏返回 {}，不抛错——配置缺失即默认行为） */
export function readCacheConfig(cacheDir) {
  if (!cacheDir || !fs.existsSync(cacheConfigPath(cacheDir))) return {};
  const raw = readJsonSafe(cacheConfigPath(cacheDir));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function readPackageConfig(packageRoot) {
  const p = path.join(packageRoot, "config.json");
  if (!fs.existsSync(p)) return {};
  const raw = readJsonSafe(p);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

/** 取键值：先按扁平键取，取不到再按「.」分段嵌套取（兼容 config.json 的分组书写风格） */
function pickValue(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  let cur = obj;
  for (const seg of key.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[seg];
  }
  return cur;
}

function toInt(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

function inRange(spec, n) {
  return n != null && n >= spec.min && n <= spec.max;
}

/**
 * 解析单键生效值。
 * @returns {value, source, layers, spec} ；source ∈ env|cache|package|default
 */
export function resolveEffective(key, cacheDir, packageRoot) {
  const spec = CONFIG_KEYS[key];
  if (!spec) return null;
  const envRaw = process.env[spec.env];
  const envInt = envRaw != null && envRaw !== "" ? toInt(envRaw) : null;
  const cacheInt = toInt(pickValue(readCacheConfig(cacheDir), key));
  const pkgInt = toInt(pickValue(readPackageConfig(packageRoot), key));
  const layers = {
    env: envInt,
    cache: cacheInt,
    package: pkgInt,
    default: spec.def,
  };
  let value = spec.def;
  let source = "default";
  const candidates = [
    ["env", envInt],
    ["cache", cacheInt],
    ["package", pkgInt],
  ];
  for (const [name, n] of candidates) {
    if (inRange(spec, n)) {
      value = n;
      source = name;
      break;
    }
  }
  return { value, source, layers, spec };
}

/** 校验单键值（白名单 + 整数范围；不写盘） */
export function validateConfigValue(key, value) {
  const spec = CONFIG_KEYS[key];
  if (!spec) {
    return {
      ok: false,
      error: `未知配置键「${key}」；白名单：${Object.keys(CONFIG_KEYS).join("、")}`,
    };
  }
  const n = toInt(value);
  if (!inRange(spec, n)) {
    return {
      ok: false,
      error: `值非法：${key} 须为整数且 ${spec.min}..${spec.max}（收到：${value}）`,
    };
  }
  return { ok: true, value: n, spec };
}

/** 写缓存级配置（白名单 + 整数范围校验；只写缓存级，不碰包 config.json） */
export function setCacheConfig(cacheDir, key, value) {
  const v = validateConfigValue(key, value);
  if (!v.ok) return v;
  const p = cacheConfigPath(cacheDir);
  const cfg = readCacheConfig(cacheDir);
  cfg[key] = v.value;
  writeJsonAtomic(p, cfg);
  return { ok: true, value: v.value, path: p };
}

/** 批量写缓存级配置：先全量校验，再一次性原子写入（避免半写入） */
export function setCacheConfigMany(cacheDir, entries) {
  const cfg = readCacheConfig(cacheDir);
  const applied = {};
  for (const [key, value] of Object.entries(entries || {})) {
    const v = validateConfigValue(key, value);
    if (!v.ok) return v;
    cfg[key] = v.value;
    applied[key] = v.value;
  }
  const p = cacheConfigPath(cacheDir);
  writeJsonAtomic(p, cfg);
  return { ok: true, applied, path: p };
}

/** 供展示用的层值格式化（未设置为「-」） */
export function formatLayer(n) {
  return n == null ? "-" : String(n);
}
