import crypto from "node:crypto";

/** 归一化文本（与 unified 去重口径一致）：压空白、去弯引号 */
export function normalizeText(t) {
  return String(t || "")
    .replace(/\s+/g, "")
    .replace(/[“”"'`]/g, "")
    .trim();
}

/** 文本指纹：sha256 前 16 hex（跨版本比对用，不区分仅空白/引号差异） */
export function hashText(t) {
  return crypto.createHash("sha256").update(normalizeText(t)).digest("hex").slice(0, 16);
}
