/**
 * 从 Markdown 规则文件加载 checklist（供预检与 Skill 对照）。
 * 业务前缀与内置前缀 BUILTIN_* 见 rules/dimensions.js（唯一事实源）。
 */
import fs from "node:fs";
import path from "node:path";
import {
  BUSINESS_ID_SOURCE_RE,
  builtinCategoryFromId,
  domainFromPath,
} from "./dimensions.js";

const SKIP_FILES = new Set(["_index.md", "内置规则说明.md"]);

// P6：头部 ID 正则是常量串，模块级预编译一次（旧实现每规则块 new RegExp）
const HEAD_ID_RE = new RegExp(
  `^(BUILTIN_[A-Za-z0-9_]+|${BUSINESS_ID_SOURCE_RE})\\b`,
  "i",
);

// P6：进程内结果缓存（路径 + 文件尺寸/mtime 签名），audit/report/issues-add 一次
// 运行加载同一目录 ≥5 次；签名不变直接复用，规则文件被修改后自动失效
const rulesCache = new Map();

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
      const idMatch = header.match(HEAD_ID_RE);
      if (!idMatch) continue;
      const rawId = idMatch[1];
      const idNorm = /^BUILTIN_/i.test(rawId)
        ? `BUILTIN_${rawId.replace(/^BUILTIN_/i, "")}`
        : rawId.toUpperCase();
      const title = header.slice(idMatch[0].length).trim();
      // 域感知维度：rules/req、rules/req-agent、profiles/req* 下的规则按需求文档域取名
      // （共享前缀 SKEL/EXEC/CHK/LANG 在两域维度名不同）
      const domain = domainFromPath(file);
      const category = builtinCategoryFromId(idNorm, domain);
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
        domain,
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
    sig = st.isDirectory() ? filesSignature(key) : `${st.size}:${st.mtimeMs}`;
  } catch {
    return []; // 目录/文件不存在：返回空规则集（req-audit 不携带通用规则库）
  }
  const hit = rulesCache.get(key);
  if (hit && sig && hit.sig === sig) return hit.rules;
  const rules = parseRules(key);
  if (sig) rulesCache.set(key, { sig, rules });
  return rules;
}
