import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRulesFromMarkdown } from "./load_rules.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const rulesDir = path.join(dir, "..", "..", "..", "rules");
const outPath = path.join(rulesDir, "rule_cards.md");

function oneLine(text) {
  const first = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*#>]\s*/, "").trim())
    .find((line) => line && !line.startsWith("关键词") && !line.startsWith("严重度"));
  return (first || "").replace(/\s+/g, " ").slice(0, 100);
}

const rules = loadRulesFromMarkdown(rulesDir);
const business = rules.filter((r) => !r.builtin);
const builtin = rules.filter((r) => r.builtin);
const order = ["结构格式性", "语言文字", "表达规范性", "制度合规性"];

const lines = [
  "# 规则卡（语义审用）",
  "",
  "> 自动生成，勿手改。完整条文见各规则 md；严重度仅来自条文。",
  "> 生成：`npm run rules-cards`",
  "",
];

for (const category of order) {
  const items = business.filter((r) => r.category === category);
  if (!items.length) continue;
  lines.push(`## ${category}`);
  for (const r of items) {
    const sev = r.severity ? `｜${r.severity}` : "";
    lines.push(`- **${r.id}**｜${r.title}｜${oneLine(r.content)}${sev}`);
  }
  lines.push("");
}

if (builtin.length) {
  lines.push("## 预检（不用于语义审）");
  for (const r of builtin) {
    lines.push(`- **${r.id}**｜${r.title}｜${oneLine(r.content)}`);
  }
  lines.push("");
}

lines.push(`合计 **${rules.length}** 条（业务 ${business.length} + 预检 ${builtin.length}）。`);
fs.writeFileSync(outPath, `${lines.join("\n")}\n`, "utf-8");
console.log(`规则卡 -> ${outPath}（${rules.length} 条）`);
