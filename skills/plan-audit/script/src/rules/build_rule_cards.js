import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRulesFromMarkdown } from "./load_rules.js";
import { profileNameFromSlug } from "./dimensions.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const rulesRoot = path.join(dir, "..", "..", "..", "rules");
const generalDir = path.join(rulesRoot, "general");
const outPath = path.join(rulesRoot, "rule_cards.md");

function oneLine(text) {
  const first = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*#>]\s*/, "").trim())
    .find((line) => line && !line.startsWith("关键词") && !line.startsWith("严重度"));
  return (first || "").replace(/\s+/g, " ").slice(0, 100);
}

const rules = loadRulesFromMarkdown(generalDir);
const business = rules.filter((r) => !r.builtin);
const builtin = rules.filter((r) => r.builtin);
// 类别专属规则（rules/<slug>/*.md，排除 general）：卡片带【类别】标签，语义审按 --profile 取用
const catDirs = fs
  .readdirSync(rulesRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== "general")
  .map((e) => path.join(rulesRoot, e.name));
const catRules = catDirs.flatMap((d) =>
  loadRulesFromMarkdown(d).map((r) => ({
    ...r,
    cat: profileNameFromSlug(path.basename(d)),
  })),
);
const order = [
  "方案完整性",
  "依据合规性",
  "指标体系合理性",
  "可执行性",
  "一致性勾稽",
  "语言文字",
];

const lines = [
  "# 规则卡（语义审用）",
  "",
  "> 自动生成，勿手改。完整条文见各规则 md；严重度仅来自条文。",
  "> 生成：`npm run rules-cards`",
  "",
];

for (const category of order) {
  const items = business.filter((r) => r.category === category);
  const catItems = catRules.filter((r) => r.category === category);
  if (!items.length && !catItems.length) continue;
  lines.push(`## ${category}`);
  for (const r of items) {
    const sev = r.severity ? `｜${r.severity}` : "";
    lines.push(`- **${r.id}**｜${r.title}｜${oneLine(r.content)}${sev}`);
  }
  for (const r of catItems) {
    const sev = r.severity ? `｜${r.severity}` : "";
    lines.push(`- **${r.id}**｜${r.title}｜【${r.cat}】${oneLine(r.content)}${sev}`);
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

lines.push(
  `合计 **${rules.length + catRules.length}** 条（业务 ${business.length} + 类别 ${catRules.length} + 预检 ${builtin.length}）。`,
);
fs.writeFileSync(outPath, `${lines.join("\n")}\n`, "utf-8");
console.log(
  `规则卡 -> ${outPath}（${rules.length + catRules.length} 条）`,
);
