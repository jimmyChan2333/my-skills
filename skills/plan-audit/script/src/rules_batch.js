/**
 * 两步入库：批次指针（_latest_batch.json）读写（仅语义规则）。
 */
import fs from "node:fs";
import path from "node:path";

export const BATCH_FILE_NAME = "_latest_batch.json";

export function batchFilePath(pendingRoot) {
  return path.join(path.resolve(pendingRoot), BATCH_FILE_NAME);
}

/**
 * @param {string} pendingRoot
 * @param {{
 *   semanticPendingDir?: string|null,
 *   semanticSource?: string|null,
 *   ruleset?: string|null,
 *   note?: string
 * }} data
 */
export function writeLatestBatch(pendingRoot, data) {
  const root = path.resolve(pendingRoot);
  fs.mkdirSync(root, { recursive: true });
  const payload = {
    preparedAt: new Date().toISOString(),
    semanticPendingDir: data.semanticPendingDir
      ? path.resolve(data.semanticPendingDir)
      : null,
    semanticSource: data.semanticSource || null,
    ruleset: data.ruleset || "general",
    note: data.note || "步骤①准备完成；核对后说「确认入库」再 rules-apply",
  };
  const out = batchFilePath(root);
  fs.writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
  return { path: out, batch: payload };
}

/**
 * @param {string} pendingRoot
 */
export function readLatestBatch(pendingRoot) {
  const file = batchFilePath(pendingRoot);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}
