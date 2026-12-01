/**
 * D2（2.3.x）：存量 过程数据 目录一次性迁移——把 2.3.0 之前的旧平铺布局整理为新布局：
 *   1) 根目录 issues_*.jsonl：空文件删除；非空文件移入 输入批次\（同名且内容一致则删根副本）；
 *   2) 缺 批次清单.json 时从 审查台账.jsonl 生成（与 snapshotCoreArtifacts 同口径）；
 *   3) 审查进度.log 等辅助文件移入 归档\。
 * 用法：node tools/migrate-process-data.cjs <过程数据目录> [--dry-run]
 * 幂等：重复执行无副作用；只动指定目录，绝不触碰 审核工作区。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const dir = process.argv[2];
const dry = process.argv.includes("--dry-run");
if (!dir || !fs.existsSync(dir)) {
  console.error("用法：node tools/migrate-process-data.cjs <过程数据目录> [--dry-run]");
  process.exit(1);
}
const h = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const report = { deleted: [], movedIn: [], mergedDup: [], archived: [], manifest: null, skipped: [] };

// 1) issues_*.jsonl 整理
const inputDir = path.join(dir, "输入批次");
for (const f of fs.readdirSync(dir)) {
  const p = path.join(dir, f);
  if (!fs.statSync(p).isFile() || !/^issues_.*\.jsonl$/i.test(f)) continue;
  if (fs.readFileSync(p, "utf8").trim().length === 0) {
    report.deleted.push(f);
    if (!dry) fs.unlinkSync(p);
    continue;
  }
  const dup = path.join(inputDir, f);
  if (fs.existsSync(dup)) {
    if (h(p) === h(dup)) {
      report.mergedDup.push(f);
      if (!dry) fs.unlinkSync(p);
    } else {
      report.skipped.push(`${f}（输入批次 同名但内容不同，保留待人工裁决）`);
    }
    continue;
  }
  report.movedIn.push(f);
  if (!dry) {
    fs.mkdirSync(inputDir, { recursive: true });
    fs.renameSync(p, dup);
  }
}

// 2) 批次清单.json
const manifestPath = path.join(dir, "批次清单.json");
const ledgerPath = path.join(dir, "审查台账.jsonl");
if (!fs.existsSync(manifestPath) && fs.existsSync(ledgerPath)) {
  const rows = [];
  for (const line of fs.readFileSync(ledgerPath, "utf8").split(/\n/)) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.action !== "issues_add" && e.action !== "audit_mark") continue;
    rows.push({
      batch: e.batch ?? null, round: e.round ?? null,
      blocks: Array.isArray(e.reviewed_blocks) ? e.reviewed_blocks.length : (e.blocks ?? null),
      issue_count: e.added ?? null, action: e.action, ts: e.ts ?? null,
    });
  }
  report.manifest = rows.length;
  if (!dry) fs.writeFileSync(manifestPath, JSON.stringify(rows, null, 2), "utf-8");
}

// 3) 辅助文件归档
const archiveDir = path.join(dir, "归档");
for (const f of fs.readdirSync(dir)) {
  const p = path.join(dir, f);
  if (!fs.statSync(p).isFile()) continue;
  if (/^审查进度\.log$/i.test(f)) {
    report.archived.push(f);
    if (!dry) {
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.renameSync(p, path.join(archiveDir, f));
    }
  }
}

console.log(`${dry ? "[dry-run] " : ""}迁移结果：删除空文件 ${report.deleted.length} · 移入输入批次 ${report.movedIn.length} · 去重删副本 ${report.mergedDup.length} · 归档 ${report.archived.length} · 批次清单 ${report.manifest === null ? "已存在/无台账" : report.manifest + " 行"}`);
if (report.skipped.length) console.log("需人工处理：\n  " + report.skipped.join("\n  "));
if (dry) console.log("（--dry-run 未写盘）");
