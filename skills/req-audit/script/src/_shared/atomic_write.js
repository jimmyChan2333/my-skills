/**
 * tmp + rename 原子替换写。
 * 目标：进程中断 / 磁盘满时不会留下截断的目标文件——
 * 读改写场景（报告数据.json、现网 rules/*.md、profiles/*.json）一旦写一半被杀，
 * 直接 writeFileSync 会把文件截断，后续所有命令都无法解析。
 * Node 的 fs.renameSync 在 Windows 上等价 MoveFileEx(REPLACE_EXISTING)，可覆盖已有文件。
 */
import fs from "node:fs";
import path from "node:path";

export function writeAtomic(filePath, data, { encoding = "utf-8" } = {}) {
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(
    path.dirname(abs),
    `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, data, { encoding });
    fs.renameSync(tmp, abs);
  } finally {
    // rename 成功后 tmp 已不存在，force 静默；失败时清理残留
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** JSON 落盘默认两空格缩进，与历史 writeJson 输出格式逐字节一致（无尾部换行） */
export function writeJsonAtomic(filePath, data) {
  writeAtomic(filePath, JSON.stringify(data, null, 2), { encoding: "utf-8" });
}
