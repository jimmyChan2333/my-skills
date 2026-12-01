/** 聚合扫描：剩余块的占位/待定、跨块引用、术语一致性 */
import fs from "node:fs";
import path from "node:path";

const dir = "f:/工具/我的skills/prd审查skill/缓存/十万字PRD/切块";
const files = fs
  .readdirSync(dir)
  .filter((f) => /^块_(02[5-9]|03\d|04\d|0[5-9]\d)/.test(f))
  .sort();

const placeholders = [];
const frDefs = new Set();
const frRefs = new Map();
const sectionRefs = new Map();
const terms = [];

for (const f of files) {
  const text = fs.readFileSync(path.join(dir, f), "utf-8");
  const sec = (text.match(/【章节】(.+)/) || ["", ""])[1].trim();
  for (const line of text.split(/\r?\n/)) {
    if (!/^\[S\d+\]/.test(line)) continue;
    const sid = (line.match(/^\[(S\d+)\]/) || ["", ""])[1];
    const body = line.replace(/^\[S\d+\]/, "").replace(/^\[时间:[^\]]*\]/, "").trim();
    if (!body) continue;
    if (/待确认|待定|TBD|后续补充|占位/.test(body) && !/待定问题|不阻断|待排期/.test(body)) {
      placeholders.push(`${f} ${sid} ${body.slice(0, 70)}`);
    }
    for (const m of body.matchAll(/FR-\d+/g)) {
      const def = new RegExp(`^${m[0]}\\s*[\\u4e00-\\u9fa5]{2,}`).test(body);
      if (def) frDefs.add(m[0]);
      else frRefs.set(m[0], (frRefs.get(m[0]) || 0) + 1);
    }
    for (const m of body.matchAll(/见 (第 [\d.]+ 节|第 \d+ 章|7\.1 表|附录 ?[A-Z]|FR-\d+)/g)) {
      sectionRefs.set(m[1], (sectionRefs.get(m[1]) || 0) + 1);
    }
    if (/工单据|任务单/.test(body)) terms.push(`${f} ${sid} ${body.slice(0, 60)}`);
  }
}

console.log("=== 占位/待定（潜在 LANG_340）===");
placeholders.slice(0, 15).forEach((p) => console.log(p));
console.log(`共 ${placeholders.length} 处`);
console.log("=== 术语异常（工单据/任务单 混用）===");
terms.slice(0, 10).forEach((t) => console.log(t));
console.log(`共 ${terms.length} 处`);
console.log("=== FR 引用（无定义的引用）===");
for (const [k, v] of frRefs) {
  if (!frDefs.has(k)) console.log(`${k} x${v}（无定义）`);
}
console.log("=== 跨节引用目标 ===");
for (const [k, v] of [...sectionRefs].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`${k} x${v}`);
}
