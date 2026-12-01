/**
 * 类别档案（profile）：`profiles/<slug>/`，随用随加。目录与文件名统一英文。
 *
 *   profile.json         — 档案声明（semanticRulesDirs 语义规则目录组合 / requireProfile 禁用静默降级）
 *   skeleton.md          — 必备/可选章节清单 → 文档完整性比对（缺章报 BUILTIN_SKEL_MISSING）
 *   template_profile.json / table_rules.md — 结构规则（算法 BUILTIN_TPL_*，由 template-extract 生成）
 *   ruleset.*.json       — 排版规则集（audit --profile 时使用）
 *   rules/*.md           — 分类规则兼容槽位（主位置 rules/req|req-agent；两处按 ID 去重合并）
 *
 * 兼容：旧中文文件名（骨架.md / 模板画像.json / 表结构规则.md）仍可读取，新产物一律英文名。
 * req-audit：--profile 必填（需求文档域禁用静默降级）。
 */
import fs from "node:fs";
import path from "node:path";
import {
  domainFromSlug,
  profileRulesSlug,
  profileNameFromSlug,
} from "./rules/dimensions.js";

const PROFILE_ROOT = path.join("profiles");

/** 槽位文件候选名（英文优先，兼容旧中文名） */
const SLOT_FILES = {
  skeleton: ["skeleton.md", "骨架.md"],
  template: ["template_profile.json", "模板画像.json"],
  templateMd: ["template_profile.md", "模板画像.md"],
  tableRules: ["table_rules.md", "表结构规则.md"],
};

/** 在档案目录中找候选文件（存在即返回绝对路径） */
function pickFile(dir, names) {
  for (const n of names) {
    const abs = path.join(dir, n);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

/** 列出全部类别档案及各槽位状态 */
export function listProfiles(scriptRoot) {
  const root = path.join(scriptRoot, PROFILE_ROOT);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((name) => fs.statSync(path.join(root, name)).isDirectory())
    .sort()
    .map((dirName) => {
      const dir = path.join(root, dirName);
      // 目录名即 slug（req / req-agent）；展示名用中文类别名（未知 slug 原样显示）
      const name = profileNameFromSlug(dirName);
      const skeletonPath = pickFile(dir, SLOT_FILES.skeleton);
      // 排版槽位兼容两种命名：手工放的 layout.json；template-extract --with-layout 产出的 ruleset.*.json
      let layoutPath = null;
      const layJson = path.join(dir, "layout.json");
      if (fs.existsSync(layJson)) {
        layoutPath = layJson;
      } else {
        const m = fs
          .readdirSync(dir)
          .filter((f) => /^ruleset\..+\.json$/i.test(f))
          .sort();
        if (m.length) layoutPath = path.join(dir, m[m.length - 1]);
      }
      const rulesDir = fs.existsSync(path.join(dir, "rules"))
        ? path.join(dir, "rules")
        : null;
      // 分类规则主位置在 rules/<slug>/（英文目录，随包分发）；profiles/<slug>/rules/ 为 E2 入库兼容位置
      const catRulesDir = path.join(root, "..", "rules", profileRulesSlug(name));
      const countRules = (d) => {
        if (!d || !fs.existsSync(d)) return 0;
        let n = 0;
        for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".md"))) {
          const text = fs.readFileSync(path.join(d, f), "utf-8");
          n += (text.match(/^###\s+[A-Za-z]+_\d+\s+/gm) || []).length;
        }
        return n;
      };
      const catRuleCount = countRules(catRulesDir) + countRules(rulesDir);
      const templatePath = pickFile(dir, SLOT_FILES.template);
      // 档案声明（可选 profile.json）：semanticRulesDirs 声明语义规则目录组合；requireProfile 禁用静默降级
      let declared = null;
      const declaredPath = path.join(dir, "profile.json");
      if (fs.existsSync(declaredPath)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(declaredPath, "utf-8"));
          if (Array.isArray(cfg?.semanticRulesDirs)) {
            declared = {
              semanticRulesDirs: cfg.semanticRulesDirs.map(String),
              requireProfile: cfg.requireProfile === true,
            };
          }
        } catch {
          declared = { error: "profile.json 无法解析" };
        }
      }
      return {
        name,
        slug: dirName,
        dir,
        skeletonPath,
        layoutPath,
        rulesDir,
        templatePath,
        semanticRulesDirs: declared?.semanticRulesDirs || null,
        requireProfile: declared?.requireProfile === true,
        slots: {
          骨架: skeletonPath ? "已配置" : "未配置",
          模板画像: templatePath ? "已配置" : "未配置",
          排版规则集: layoutPath ? "已配置" : "未配置",
          分类规则: catRuleCount ? `${catRuleCount} 条` : "未配置",
          语义规则目录: declared
            ? declared.semanticRulesDirs.join("、")
            : "未声明（回退 rules/<slug>）",
        },
      };
    });
}

/** 解析档案；--profile 可用中文类别名或英文 slug（如 服务类 / service） */
export function resolveProfile(scriptRoot, name) {
  if (!name || !String(name).trim()) return null;
  const wanted = String(name).trim().toLowerCase();
  const found = listProfiles(scriptRoot).find(
    (p) =>
      p.name.toLowerCase() === wanted || p.slug.toLowerCase() === wanted,
  );
  return found || null;
}

/** 标题归一：去空白/标点/编号前缀，用于骨架匹配 */
function normalizeTitle(t) {
  return String(t || "")
    .replace(/\s+/g, "")
    .replace(/^[（(]?[一二三四五六七八九十百零\d]+[）)]?[、.．:：\s]*/, "")
    .replace(/^(第?[一二三四五六七八九十百零\d]+[章节部分篇])[、.．:：\s]*/, "")
    .replace(/[「」『』【】（）()：:，,。.·\-—_]/g, "")
    .toLowerCase();
}

/**
 * 解析骨架清单。
 * 格式：仅认列表项行（`- ` / `* ` 开头），每行一条：
 *   - 必备：测评依据
 *   - 可选：附录
 * 列表项内未标「可选」的一律按必备；标题/引用/编号等其它行忽略。
 */
export function loadSkeleton(skeletonPath) {
  const raw = fs.readFileSync(skeletonPath, "utf-8");
  // 剥离 HTML 注释块（模板示例默认注释 = 未启用）
  const text = raw.replace(/<!--[\s\S]*?-->/g, "");
  const required = [];
  const optional = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+(.+)$/);
    if (!m) continue;
    const t = m[1].trim();
    if (!t || t.startsWith("#") || t.startsWith(">")) continue;
    const tag = t.match(/^(必备|可选)\s*[：:]\s*(.+)$/);
    const title = (tag ? tag[2] : t).trim();
    if (!title) continue;
    if (tag && tag[1] === "可选") optional.push(title);
    else required.push(title);
  }
  return { required, optional };
}

/**
 * 骨架完整性比对：必备章节逐一与方案标题树匹配（归一化包含匹配）。
 * @param {object} parsed parseDocx 结果（nodes 含 heading）
 * @param {{ required: string[], optional: string[] }} skeleton
 * @param {string} profileName
 * @param {string} [slug] 档案 slug（req/req-agent → 需求文档域维度名）
 * @returns {{ issues: object[], matched: string[], missing: string[] }}
 */
export function checkSkeleton(parsed, skeleton, profileName, slug) {
  const dimension = domainFromSlug(slug) === "req" ? "文档完整性" : "方案完整性";
  const issues = [];
  const headings = (parsed?.nodes || [])
    .filter((n) => n.node_type === "heading")
    .map((n) => normalizeTitle(n.text))
    .filter(Boolean);
  const fullText = normalizeTitle(
    (parsed?.nodes || [])
      .map((n) => n.text || "")
      .join(" "),
  );

  const isMatched = (title) => {
    const norm = normalizeTitle(title);
    if (!norm) return false;
    if (headings.some((h) => h.includes(norm) || norm.includes(h))) return true;
    return fullText.includes(norm);
  };

  const matched = [];
  const missing = [];
  for (const title of skeleton.required || []) {
    if (isMatched(title)) matched.push(title);
    else missing.push(title);
  }
  if (missing.length) {
    issues.push({
      sentence_id: "",
      dimension,
      severity: "",
      location: "文档结构",
      original: `缺少必备章节：${missing.join("、")}`,
      reason: `[方案骨架 · ${profileName}] 未检测到 ${missing.length} 个必备章节。`,
      rule_id: "BUILTIN_SKEL_MISSING",
      rule_title: `方案骨架缺少必备章节（${profileName}）`,
      suggestion: `补充章节：${missing.join("、")}；若确不适用，请在方案中说明原因。`,
      section_path: ["文档结构"],
      source: "builtin-skeleton",
    });
  }
  return { issues, matched, missing };
}
