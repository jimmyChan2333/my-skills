import fs from "node:fs";
import path from "node:path";
import {
  CONFIG_KEYS,
  resolveEffective,
  setCacheConfig,
  setCacheConfigMany,
  formatLayer,
} from "../config_chain.js";
import { appendEvent, configSnapshot } from "../review_ledger.js";
import { PACKAGE_ROOT } from "./context.js";
import { resolveIssuesCacheDir } from "./issues_io.js";

/** 审查配置定值留痕（阶段①审前校准）：写成功后追加校准事件 */
async function appendCalibrationConfigEvent(cacheDir, applied, source) {
  const startedAt = new Date();
  const finishedAt = new Date();
  try {
    await appendEvent(cacheDir, {
      action: "calibration_config",
      source_command: source,
      applied,
      config: configSnapshot(cacheDir, PACKAGE_ROOT),
      phase: {
        id: "calibration",
        label: "审前校准",
        started_at: startedAt.toISOString(),
        finished_at: finishedAt.toISOString(),
        duration_min:
          Math.round(((finishedAt - startedAt) / 60000) * 10) / 10,
      },
      mode: source,
      keys: Object.keys(applied || {}),
    });
  } catch (err) {
    console.warn(`! 校准留痕写入失败（配置已生效）：${err.message}`);
  }
}

/** 审查配置生效链命令（P0：批次块数/并行度；additive） */
export async function runConfigSetCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error(
      "参数错误：请指定 --cache-dir（config-set 只写缓存级 审查配置.json）。",
    );
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(cacheDir)) {
    console.error(`缓存目录不存在：${cacheDir}（请先 audit 生成缓存）。`);
    process.exitCode = 1;
    return;
  }
  const r = setCacheConfig(cacheDir, String(opts.key || "").trim(), opts.value);
  if (!r.ok) {
    console.error(`✗ ${r.error}`);
    process.exitCode = 1;
    return;
  }
  console.info(`✓ 已写入 ${r.path}`);
  console.info(`  ${opts.key} = ${r.value}`);
  await appendCalibrationConfigEvent(
    cacheDir,
    { [String(opts.key)]: r.value },
    "config-set",
  );
}

export function printEffectiveConfig(cacheDir, keys) {
  const srcName = {
    env: "环境变量",
    cache: "缓存配置",
    package: "包 config.json",
    default: "内置默认",
  };
  for (const key of keys) {
    const spec = CONFIG_KEYS[key];
    const eff = resolveEffective(key, cacheDir, PACKAGE_ROOT);
    console.info(`  ${key} = ${eff.value}（来源:${srcName[eff.source]}）`);
    console.info(`    ${spec.desc}`);
    console.info(
      `    层值: env(${spec.env})=${formatLayer(eff.layers.env)} · 缓存=${formatLayer(eff.layers.cache)} · 包=${formatLayer(eff.layers.package)} · 默认=${eff.layers.default}（范围 ${spec.min}..${spec.max}）`,
    );
  }
}

export function runConfigGetCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  console.info("=".repeat(60));
  console.info(
    "  审查配置生效链：env > 缓存 审查配置.json > 包 config.json > 默认",
  );
  if (!cacheDir) {
    console.info("  （未指定 --cache-dir：缓存层按未设置显示）");
  }
  printEffectiveConfig(cacheDir, Object.keys(CONFIG_KEYS));
}

/** 一次进程完成两项定值写入 + 回读（S1/S2/S3 定值用） */
export async function runConfigCalibrateCommand(opts) {
  const cacheDir = resolveIssuesCacheDir(opts);
  if (!cacheDir) {
    console.error(
      "参数错误：请指定 --cache-dir（config-calibrate 只写缓存级 审查配置.json）。",
    );
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(cacheDir)) {
    console.error(`缓存目录不存在：${cacheDir}（请先 audit 生成缓存）。`);
    process.exitCode = 1;
    return;
  }
  const entries = {
    "coverageGuard.maxChunks": opts.maxChunks,
    "agent.maxParallel": opts.maxParallel,
  };
  const r = setCacheConfigMany(cacheDir, entries);
  if (!r.ok) {
    console.error(`✗ ${r.error}`);
    process.exitCode = 1;
    return;
  }
  console.info(`✓ 已写入 ${r.path}`);
  console.info(
    `  coverageGuard.maxChunks = ${r.applied["coverageGuard.maxChunks"]} · agent.maxParallel = ${r.applied["agent.maxParallel"]}`,
  );
  await appendCalibrationConfigEvent(cacheDir, r.applied, "config-calibrate");
  console.info("=".repeat(60));
  console.info(
    "  审查配置生效链：env > 缓存 审查配置.json > 包 config.json > 默认",
  );
  printEffectiveConfig(cacheDir, Object.keys(entries));
}

export function registerConfigSetCommand(program) {
  program
    .command("config-set")
    .description(
      "写缓存级审查配置「审查配置.json」（白名单键：coverageGuard.maxChunks / agent.maxParallel；只写缓存级，不碰包 config.json）",
    )
    .requiredOption("-c, --cache-dir <dir>", "缓存目录（须已由 audit 生成）")
    .requiredOption("--key <name>", "配置键（白名单）")
    .requiredOption("--value <n>", "配置值（正整数）")
    .action(async (opts) => {
      await runConfigSetCommand(opts);
    });
}

export function registerConfigCalibrateCommand(program) {
  program
    .command("config-calibrate")
    .description(
      "一次进程写入并回读两项定值（coverageGuard.maxChunks / agent.maxParallel；只写缓存级）",
    )
    .requiredOption("-c, --cache-dir <dir>", "缓存目录（须已由 audit 生成）")
    .requiredOption("--max-chunks <n>", "coverageGuard.maxChunks（整数 1..20）")
    .requiredOption("--max-parallel <n>", "agent.maxParallel（整数 1..16）")
    .action(async (opts) => {
      await runConfigCalibrateCommand(opts);
    });
}

export function registerConfigGetCommand(program) {
  program
    .command("config-get")
    .description(
      "打印审查配置生效链各层取值与最终生效值（env > 缓存 > 包 config.json > 默认）",
    )
    .option("-c, --cache-dir <dir>", "缓存目录（缺省仅显示包配置与默认层）")
    .action(async (opts) => {
      runConfigGetCommand(opts);
    });
}
