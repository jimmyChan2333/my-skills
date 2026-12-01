/**
 * 从 Markdown 规则文件加载 checklist（供预检与 Skill 对照）。
 * 支持业务前缀 STRUCT/LANG/STYLE/RULE 与内置前缀 BUILTIN_*。
 *
 * 同一进程内 audit/report/issues-add 会各自调一次本函数；按
 * 「路径 + 文件尺寸/mtime 签名」做模块级缓存，签名不变直接复用，
 * 避免重复解析；规则文件被修改后自动失效。调用方应只读返回数组。
 */
import fs from "node:fs";
import path from "node:path";

const SKIP_FILES = new Set(["_index.md", "内置规则说明.md"]);

const rulesCache = new Map(); // key: resolved path → { sig, rules }

function filesSignature(dir) {
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".md") && !SKIP_FILES.has(n))
    .map((n) => {
      const st = fs.statSync(path.join(dir, n));
      return `${n}:${st.size}:${st.mtimeMs}`;
    })
    .join("|");
}

function parseRules(dirOrFile) {
  const files = [];
  if (fs.statSync(dirOrFile).isDirectory()) {
    for (const name of fs.readdirSync(dirOrFile)) {
      if (!name.endsWith(".md") || SKIP_FILES.has(name)) continue;
      files.push(path.join(dirOrFile, name));
    }
  } else {
    files.push(dirOrFile);
  }

  const rules = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf-8");
    const blocks = text.split(/^###\s+/m).slice(1);
    for (const block of blocks) {
      const lines = block.trim().split(/\r?\n/);
      const header = lines[0] || "";
      const idMatch = header.match(
        /^(BUILTIN_[A-Za-z0-9_]+|STRUCT_\w+|LANG_\w+|RULE_\w+|STYLE_\w+|C\d+)\b/i,
      );
      if (!idMatch) continue;
      const rawId = idMatch[1];
      const idNorm = /^BUILTIN_/i.test(rawId)
        ? `BUILTIN_${rawId.replace(/^BUILTIN_/i, "")}`
        : rawId.toUpperCase();
      const title = header.slice(idMatch[0].length).trim();
      const category = /^BUILTIN_STRUCT_/i.test(idNorm) || /STRUCT_/i.test(idNorm)
        ? "结构格式性"
        : /^BUILTIN_LANG_/i.test(idNorm) || /LANG_/i.test(idNorm)
          ? "语言文字"
          : /^BUILTIN_STYLE_/i.test(idNorm) || /STYLE_/i.test(idNorm)
            ? "表达规范性"
            : "制度合规性";
      const body = lines.slice(1).join("\n").trim();
      const kwLine = body.match(/关键词[：:]\s*(.+)/);
      // 仅用英文逗号/顿号/分号分隔，避免把「，。」拆成单独的「。」
      const keywords = kwLine
        ? kwLine[1]
            .split(/[,、;；|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      // 严重度仅来自审查人员入库条文（规则收集表 → 待审 md），引擎/Agent 不得自拟
      const sevMatch = body.match(/严重度[：:]\s*(严重|一般)/);
      const severity = sevMatch ? sevMatch[1] : "";
      rules.push({
        id: idNorm,
        title,
        category,
        content: body
          .replace(/关键词[：:].+/g, "")
          .replace(/严重度[：:].+/g, "")
          .trim() || header,
        keywords,
        severity,
        file: path.basename(file),
        builtin: idNorm.startsWith("BUILTIN_"),
      });
    }
  }
  return rules;
}

export function loadRulesFromMarkdown(dirOrFile) {
  const key = path.resolve(String(dirOrFile));
  let sig = "";
  try {
    const st = fs.statSync(key);
    sig = st.isDirectory()
      ? filesSignature(key)
      : `${st.size}:${st.mtimeMs}`;
  } catch {
    // stat 失败：下方 parseRules 抛出原始错误（目录/文件不存在）
  }
  const hit = rulesCache.get(key);
  if (hit && sig && hit.sig === sig) return hit.rules;
  const rules = parseRules(key);
  if (sig) rulesCache.set(key, { sig, rules });
  return rules;
}
