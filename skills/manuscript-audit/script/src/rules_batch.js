/**
 * 两步入库：批次指针（_latest_batch.json）读写。
 */
import fs from "node:fs";
import path from "node:path";

export const BATCH_FILE_NAME = "_latest_batch.json";
export const LAYOUT_PREVIEW_DIR_NAME = "排版预览";

export function batchFilePath(pendingRoot) {
  return path.join(path.resolve(pendingRoot), BATCH_FILE_NAME);
}

export function defaultLayoutPreviewDir(pendingRoot) {
  return path.join(path.resolve(pendingRoot), LAYOUT_PREVIEW_DIR_NAME);
}

/**
 * @param {string} pendingRoot
 * @param {{
 *   semanticPendingDir?: string|null,
 *   layoutPreviewDir?: string|null,
 *   semanticSource?: string|null,
 *   layoutSource?: string|null,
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
    layoutPreviewDir: data.layoutPreviewDir
      ? path.resolve(data.layoutPreviewDir)
      : null,
    semanticSource: data.semanticSource || null,
    layoutSource: data.layoutSource || null,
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
  } catch (err) {
    console.warn(
      `[msa] 批次文件解析失败，已忽略：${path.basename(file)}（${err.message}）`,
    );
    return null;
  }
}
