#!/usr/bin/env node
/**
 * 裁决统计（WP4 配套）：读「审核报告.xlsx」的「审核问题」表，输出
 * 裁决完成率、三态计数、待定清单、条件必填缺失项。
 * 用法：node tools/adjudication-stats.cjs "<xlsx路径>"
 * 只读，不写任何文件；退出码 0=正常，1=文件/表缺失。
 */
const ExcelJS = require("exceljs");
const fs = require("fs");
const path = require("path");

/** D5：路径容错——传入目录则找最新 审核报告*.xlsx；传入不存在的文件则在同目录按 _vN 后缀重试。 */
function resolveXlsx(input) {
  let p = path.resolve(input);
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
    const cands = fs.readdirSync(p).filter((f) => /^审核报告.*\.xlsx$/i.test(f) && !f.startsWith("~$"));
    if (!cands.length) return null;
    cands.sort(); // 审核报告.xlsx < 审核报告_v2.xlsx < 审核报告_v3.xlsx（字典序即版本序）
    return path.join(p, cands[cands.length - 1]);
  }
  if (!fs.existsSync(p)) {
    const dir = path.dirname(p);
    const m = /^审核报告(_v\d+)?\.xlsx$/i.exec(path.basename(p));
    if (m && fs.existsSync(dir)) {
      const cands = fs.readdirSync(dir).filter((f) => /^审核报告.*\.xlsx$/i.test(f) && !f.startsWith("~$"));
      if (cands.length) {
        cands.sort();
        const pick = path.join(dir, cands[cands.length - 1]);
        console.log(`! 未找到 ${path.basename(p)}，改用同目录最新报告：${path.basename(pick)}`);
        return pick;
      }
    }
    return null;
  }
  return p;
}

async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error("用法: node tools/adjudication-stats.cjs <审核报告.xlsx 或其所在目录>");
    process.exit(1);
  }
  const file = resolveXlsx(input);
  if (!file) {
    console.error(`ERR 找不到 审核报告*.xlsx：${input}`);
    process.exit(1);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet("审核问题");
  if (!ws) {
    console.error("未找到「审核问题」表");
    process.exit(1);
  }
  // 表头定位（按列名，不依赖列序）
  const header = {};
  ws.getRow(1).eachCell({ includeEmpty: false }, (c, i) => {
    header[String(c.text).trim()] = i;
  });
  const need = ["序号", "决定", "理由", "待定负责人+期限", "维度"];
  const miss = need.filter((k) => !header[k]);
  if (miss.length) {
    console.error("缺少列: " + miss.join(", ") + "（请用 2.2.0+ 重新导出）");
    process.exit(1);
  }
  const stats = { total: 0, decided: 0, 要改: 0, 不改: 0, 待定: 0 };
  const pendings = [];
  const violations = []; // {row, no, type}
  for (let r = 2; r <= ws.rowCount; r++) {
    const no = String(ws.getRow(r).getCell(header["序号"]).text || "").trim();
    if (!no) continue;
    stats.total++;
    const dec = String(ws.getRow(r).getCell(header["决定"]).text || "").trim();
    const reason = String(ws.getRow(r).getCell(header["理由"]).text || "").trim();
    const owner = String(ws.getRow(r).getCell(header["待定负责人+期限"]).text || "").trim();
    if (!dec) continue;
    stats.decided++;
    if (dec === "要改") stats["要改"]++;
    else if (dec === "不改") {
      stats["不改"]++;
      if (!reason) violations.push({ no, type: "不改缺理由" });
    } else if (dec === "待定") {
      stats["待定"]++;
      if (!owner) violations.push({ no, type: "待定缺负责人+期限" });
      const dim = String(ws.getRow(r).getCell(header["维度"]).text || "").trim();
      pendings.push(`${no}（${dim}）→ ${owner || "未填负责人"}`);
    } else {
      stats.decided--; // 非法值不计
      violations.push({ no, type: `决定非法值「${dec}」` });
    }
  }
  const rate = stats.total ? ((stats.decided / stats.total) * 100).toFixed(1) : "0.0";
  console.log("=== 裁决统计 ===");
  console.log(`问题总数 ${stats.total} · 已裁决 ${stats.decided} · 完成率 ${rate}%`);
  console.log(`要改 ${stats["要改"]} · 不改 ${stats["不改"]} · 待定 ${stats["待定"]}`);
  if (pendings.length) {
    console.log("--- 待定清单 ---");
    pendings.forEach((p) => console.log("  " + p));
  }
  if (violations.length) {
    console.log(`--- 必填/合法问题 ${violations.length} 条 ---`);
    violations.slice(0, 20).forEach((v) => console.log(`  #${v.no}: ${v.type}`));
    if (violations.length > 20) console.log(`  …另 ${violations.length - 20} 条`);
  } else {
    console.log("必填校验: 通过");
  }
}

main().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
