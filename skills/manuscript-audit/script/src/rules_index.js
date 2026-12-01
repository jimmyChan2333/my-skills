/**
 * 生成规则短索引（ID + 标题 + 关键词），供 Skill 分步审时先扫目录、再按需读正文。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RULE_HEADING_RE =
  /^###\s+((?:BUILTIN_[A-Za-z0-9_]+)|(?:[A-Za-z]+_\d+))\s+(.+)$/;
const KW_RE = /^关键词[：:]\s*(.+)$/;
const SKIP_FILES = new Set(["_index.md", "内置规则说明.md"]);

export function buildRulesIndex(rulesDir) {
  const dir = path.resolve(rulesDir);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !SKIP_FILES.has(f))
    .sort();

  const byPrefix = {
    STRUCT: [],
    LANG: [],
    STYLE: [],
    RULE: [],
    BUILTIN: [],
    OTHER: [],
  };

  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), "utf-8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(RULE_HEADING_RE);
      if (!m) continue;
      const id = m[1];
      const title = m[2].trim();
      let keywords = "";
      for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
        const km = lines[j].match(KW_RE);
        if (km) {
          keywords = km[1].trim();
          break;
        }
        if (lines[j].startsWith("###")) break;
      }
      let bucket = "OTHER";
      if (id.startsWith("BUILTIN_")) bucket = "BUILTIN";
      else {
        const prefix = id.split("_")[0];
        bucket = byPrefix[prefix] ? prefix : "OTHER";
      }
      byPrefix[bucket].push({ id, title, keywords, file });
    }
  }

  return { dir, byPrefix, files };
}

export function renderRulesIndexMd(index) {
  const lines = [
    "# 规则短索引（自动生成，勿手改）",
    "",
    "> 供语义审查**分步加载**：先看本索引定位 ID，本步再只读对应 `*.md` 正文。",
    "> `BUILTIN_*` 为系统内置（不占业务号段）；说明见 `内置规则说明.md`。",
    "> 重新生成：`npm run rules-index`",
    "",
  ];

  const order = [
    ["STRUCT", "结构格式 · structure.md 等（业务）"],
    ["LANG", "语言文字 · language.md 等（业务）"],
    ["STYLE", "表达规范 · style.md 等（业务）"],
    ["RULE", "制度合规 · compliance.md 等（业务）"],
    ["BUILTIN", "系统内置预检 · 内置预检.md（不占业务号）"],
    ["OTHER", "其它前缀"],
  ];

  let total = 0;
  for (const [key, label] of order) {
    const list = index.byPrefix[key] || [];
    if (!list.length && (key === "OTHER" || key === "BUILTIN")) continue;
    total += list.length;
    lines.push(`## ${key === "BUILTIN" ? "BUILTIN_*" : `${key}_*`}（${list.length}）— ${label}`, "");
    if (!list.length) {
      lines.push("（无）", "");
      continue;
    }
    lines.push("| ID | 标题 | 关键词 | 文件 |");
    lines.push("|----|------|--------|------|");
    for (const r of list) {
      lines.push(
        `| ${r.id} | ${r.title.replace(/\|/g, "\\|")} | ${(r.keywords || "").replace(/\|/g, "\\|")} | ${r.file} |`,
      );
    }
    lines.push("");
  }

  lines.push(`合计 **${total}** 条。`, "");
  return lines.join("\n");
}

export function writeRulesIndex(rulesDir) {
  const index = buildRulesIndex(rulesDir);
  const out = path.join(path.resolve(rulesDir), "_index.md");
  fs.writeFileSync(out, renderRulesIndexMd(index), "utf-8");
  return { out, index };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const dir =
    process.argv[2] ||
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "rules");
  const { out, index } = writeRulesIndex(dir);
  const n = Object.values(index.byPrefix).reduce((a, b) => a + b.length, 0);
  console.info(`规则索引 → ${out}（${n} 条）`);
}
