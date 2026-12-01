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

const rules = fs.existsSync(generalDir) ? loadRulesFromMarkdown(generalDir) : [];
const business = rules.filter((r) => !r.builtin);
const builtin = rules.filter((r) => r.builtin);
// 类别专属规则（rules/<slug>/*.md）：卡片带【类别】标签，语义审按 --profile 取用
const catDirs = fs
  .readdirSync(rulesRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== "general")
  .map((e) => path.join(rulesRoot, e.name));
const catRulesAll = catDirs.flatMap((d) =>
  loadRulesFromMarkdown(d).map((r) => ({
    ...r,
    cat: profileNameFromSlug(path.basename(d)),
  })),
);
// 类别目录中的 BUILTIN_*（如 rules/req/builtin-precheck.md）同样只进预检节，不参与语义审
const catRules = catRulesAll.filter((r) => !r.builtin);
const catBuiltin = catRulesAll.filter((r) => r.builtin);
const order = [
  "方案完整性",
  "依据合规性",
  "指标体系合理性",
  "可执行性",
  "一致性勾稽",
  "语言文字",
  // 需求文档域（req/req-agent 档案）
  "文档完整性",
  "目标与价值",
  "功能与流程",
  "异常与边界",
  "数据与埋点",
  "可执行性与验收",
  "语言文字与反模式",
];

const lines = [
  "# 规则卡（语义审用）",
  "",
  "> 自动生成，勿手改。完整条文见各规则 md；严重度仅来自条文。",
  "> 维度为需求文档域八维（req-audit）；规则号段 301-399。",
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

if (builtin.length || catBuiltin.length) {
  lines.push("## 预检（不用于语义审）");
  for (const r of builtin) {
    lines.push(`- **${r.id}**｜${r.title}｜${oneLine(r.content)}`);
  }
  for (const r of catBuiltin) {
    lines.push(`- **${r.id}**｜${r.title}｜【${r.cat}】${oneLine(r.content)}`);
  }
  lines.push("");
}

lines.push(
  `合计 **${rules.length + catRulesAll.length}** 条（业务 ${business.length} + 类别 ${catRules.length} + 预检 ${builtin.length + catBuiltin.length}）。`,
);
fs.writeFileSync(outPath, `${lines.join("\n")}\n`, "utf-8");
console.log(
  `规则卡 -> ${outPath}（${rules.length + catRulesAll.length} 条）`,
);
