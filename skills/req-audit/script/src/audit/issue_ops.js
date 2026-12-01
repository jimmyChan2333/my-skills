/**
 * 问题去重/规则合并的轻量逻辑模块。
 * 从 unified.js 原样迁出：issues-add / report / reaudit 只依赖本模块，
 * 不再因静态导入 unified.js 而连带加载切块/解析重型依赖链（docx/jszip）。
 */
import crypto from "node:crypto";
import { BUSINESS_PREFIXES } from "../rules/dimensions.js";

export function normalizeOriginal(text) {
  return String(text || "")
    .replace(/\s+/g, "")
    .replace(/[“”"'`]/g, "")
    .trim();
}

// 统一 SHA-256（截 16 hex）：仅用于去重键与缓存产物指纹，不跨版本比较；
// sha256 成本与 sha1 相同且消除对弃用算法的依赖
export function sha256_16(data) {
  return crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
}

function originalHash(text) {
  return sha256_16(normalizeOriginal(text));
}

function issueKey(issue) {
  const original = issue.original || "";
  // 排版问题常无 sentence_id 与原文（如页边距左/右各一条）。
  // 仅按规则+原文生成键会把这类同规则问题误判为重复，故无原文时用位置与原因兜底。
  const fallback = original
    ? ""
    : JSON.stringify([issue.location || "", issue.reason || ""]);
  return [
    issue.rule_id || "",
    issue.sentence_id || "",
    originalHash(original),
    originalHash(fallback),
  ].join("|");
}

function isBuiltinRuleId(id) {
  return String(id || "").startsWith("BUILTIN_");
}

// 业务前缀以 dimensions.js 为唯一事实源（含需求文档域 GOAL/FUNC/EDGE/DATA）
const BUSINESS_RULE_RE = new RegExp(
  `^(${BUSINESS_PREFIXES.join("|")})_\\d+$`,
  "i",
);

function isBusinessRuleId(id) {
  return BUSINESS_RULE_RE.test(String(id || ""));
}

function originalsOverlap(a, b) {
  const x = String(a || "").trim();
  const y = String(b || "").trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.includes(y) || y.includes(x)) return true;
  return x.slice(0, 40) === y.slice(0, 40);
}

/** 原文去空白边界：与 originalsOverlap 的 trim 口径保持一致 */
function trimOriginal(text) {
  return String(text || "").trim();
}

const GRAM = 8;

/** 后缀自动机：O(|text|) 判断「已有原文是否包含当前原文」 */
class SuffixAutomaton {
  constructor() {
    this.next = [new Map()];
    this.link = [-1];
    this.len = [0];
    this.last = 0;
  }

  add(text) {
    this.last = 0;
    for (const ch of text) this.#extend(ch);
  }

  #extend(ch) {
    const cur = this.next.length;
    this.next.push(new Map());
    this.len.push(this.len[this.last] + 1);
    this.link.push(0);
    let p = this.last;
    while (p !== -1 && !this.next[p].has(ch)) {
      this.next[p].set(ch, cur);
      p = this.link[p];
    }
    if (p === -1) {
      this.link[cur] = 0;
    } else {
      const q = this.next[p].get(ch);
      if (this.len[p] + 1 === this.len[q]) {
        this.link[cur] = q;
      } else {
        const clone = this.next.length;
        this.next.push(new Map(this.next[q]));
        this.len.push(this.len[p] + 1);
        this.link.push(this.link[q]);
        while (p !== -1 && this.next[p].get(ch) === q) {
          this.next[p].set(ch, clone);
          p = this.link[p];
        }
        this.link[q] = clone;
        this.link[cur] = clone;
      }
    }
    this.last = cur;
  }

  contains(text) {
    let state = 0;
    for (const ch of text) {
      state = this.next[state].get(ch);
      if (state === undefined) return false;
    }
    return true;
  }
}

/**
 * 单条规则内的原文重叠索引，只回答「是否存在重叠」，不定位具体条目：
 * - prefix40：首 40 字相同（无需互相包含）
 * - sam：已有原文包含当前原文（含相等）
 * - headGram：已有原文被当前原文包含时，用其首 8 字反查候选
 * - shortByLen：不足 8 字的短原文按长度建集合，避免逐条全量扫描
 */
class RuleOverlapIndex {
  constructor() {
    this.sam = new SuffixAutomaton();
    this.prefix40 = new Set();
    this.headGram = new Map();
    this.shortByLen = new Map();
  }

  add(text) {
    this.sam.add(text);
    this.prefix40.add(text.slice(0, 40));
    if (text.length >= GRAM) {
      const head = text.slice(0, GRAM);
      let list = this.headGram.get(head);
      if (!list) this.headGram.set(head, (list = []));
      list.push(text);
    } else {
      let set = this.shortByLen.get(text.length);
      if (!set) this.shortByLen.set(text.length, (set = new Set()));
      set.add(text);
    }
  }

  overlaps(text) {
    if (!text) return false;
    if (this.prefix40.has(text.slice(0, 40))) return true;
    if (this.sam.contains(text)) return true;
    if (text.length >= GRAM) {
      for (let i = 0; i + GRAM <= text.length; i += 1) {
        const list = this.headGram.get(text.slice(i, i + GRAM));
        if (!list) continue;
        for (const prev of list) {
          if (text.includes(prev)) return true;
        }
      }
    }
    for (const [len, set] of this.shortByLen) {
      if (len > text.length) continue;
      for (let i = 0; i + len <= text.length; i += 1) {
        if (set.has(text.slice(i, i + len))) return true;
      }
    }
    return false;
  }
}

/**
 * 去重：优先保留业务 ID；同 rule_id+原文重叠跨切块合并；同句上 BUILTIN 让位于业务。
 */
export function dedupeIssues(issues) {
  const sorted = [...(issues || [])].sort((a, b) => {
    const ap = isBusinessRuleId(a.rule_id) ? 0 : isBuiltinRuleId(a.rule_id) ? 2 : 1;
    const bp = isBusinessRuleId(b.rule_id) ? 0 : isBuiltinRuleId(b.rule_id) ? 2 : 1;
    if (ap !== bp) return ap - bp;
    return 0;
  });

  const out = [];
  // 判重只会命中「同 rule_id」或「同 sentence_id」或「同 issueKey」的项，故按这三者分桶。
  // 同规则原文重叠改用索引查询，避免同规则海量问题时每条都全量扫描（O(n²)）。
  const keySet = new Set();
  const bySid = new Map();
  const byRule = new Map();

  const addIndex = (it, trimmed, key = issueKey(it)) => {
    keySet.add(key);
    const sid = it.sentence_id || "";
    if (sid) {
      let list = bySid.get(sid);
      if (!list) bySid.set(sid, (list = []));
      list.push(it);
    }
    const rid = String(it.rule_id || "");
    // 原文为空的条目不可能触发 originalsOverlap，无需进入规则索引
    if (!rid || !trimmed) return;
    let index = byRule.get(rid);
    if (!index) byRule.set(rid, (index = new RuleOverlapIndex()));
    index.add(trimmed);
  };

  for (const item of sorted) {
    const rid = String(item.rule_id || "");
    const trimmed = trimOriginal(item.original);
    // 排版问题以段落/表格位置区分：不同位置常出现相同或互含的短原文
    // （如表头「版本」vs「版本号」、两处「V1.0」），原文重叠不代表重复，
    // 去重会丢掉真实待修改位置；同键完全重复在 audit 产物中不会出现，故跳过。
    if (/^LAYOUT_/.test(rid)) {
      out.push(item);
      addIndex(item, trimmed);
      continue;
    }
    const key = issueKey(item);
    if (keySet.has(key)) continue;
    let dup = false;
    if (rid && trimmed) {
      const index = byRule.get(rid);
      if (index && index.overlaps(trimmed)) dup = true;
    }
    if (!dup) {
      const sid = item.sentence_id || "";
      for (const prev of (sid && bySid.get(sid)) || []) {
        // 跨切块同规则原文重叠已由规则索引判定；此处只保留同句特例
        if (isBusinessRuleId(prev.rule_id) && isBuiltinRuleId(item.rule_id)) {
          if (
            originalsOverlap(prev.original, item.original) ||
            !item.original ||
            !prev.original
          ) {
            dup = true;
            break;
          }
        } else if (originalsOverlap(prev.original, item.original)) {
          dup = true;
          break;
        }
      }
    }
    if (!dup) {
      out.push(item);
      addIndex(item, trimmed, key);
    }
  }
  return out;
}

/** 合并通用规则与 profile 分类规则（按 id 去重，通用优先） */
export function mergeRulesById(baseRules, extraRules = []) {
  const byId = new Map();
  for (const r of baseRules || []) byId.set(r.id, r);
  for (const r of extraRules || []) {
    if (r?.id && !byId.has(r.id)) byId.set(r.id, r);
  }
  return [...byId.values()];
}
