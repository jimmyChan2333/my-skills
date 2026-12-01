/**
 * 标注 docx（REQ-21，自动修订 REQ-18 的前置）：
 * 读取原稿 + 报告数据 → 生成带 Word 批注 + 高亮的标注副本。
 * 正文文字零修改；原稿只读；批注内容复用报告数据，不改描述。
 */
import fs from "node:fs";
import path from "node:path";
import { freshDocxZip, readZipText, assertFileSafe } from "./_shared/docx_source.js";
import { decodeXmlText } from "./_shared/xml_util.js";
import { reportFileStamp, orderIssuesLikeReport } from "./report/audit_report.js";
import { isLayoutIssue } from "./audit/unified.js";
const AUTHOR = "稿件智能审核助手";
const HL_SEMANTIC = "yellow";
const HL_LAYOUT = "cyan";

/**
 * 标注开关（正式功能，默认开启）：CLI 单次覆盖（--annotate / --skip-annotate，互斥）> 配置文件 annotate.enabled > 默认开启。
 */
export const ANNOTATE_DEFAULT_ENABLED = true;

export function resolveAnnotateEnabled({
  flagOn = false,
  flagOff = false,
  configEnabled = null,
} = {}) {
  if (flagOn && flagOff) {
    throw new Error("--annotate 与 --skip-annotate 互斥，请只传其一");
  }
  if (flagOn) return true;
  if (flagOff) return false;
  return typeof configEnabled === "boolean"
    ? configEnabled
    : ANNOTATE_DEFAULT_ENABLED;
}

/* ───────────── XML 工具 ───────────── */

function xmlEscapeText(s) {
  return String(s ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// 解码统一复用 _shared/xml_util.js 的 decodeXmlText：
// 支持数字实体（&#x4E2D; 等）。此前本地版只认 5 个命名实体，段落被批注
// 切分重写时数字实体会被字面化（原稿显示「中」→ 副本显示 "&#x4E2D;"），
// 违反「正文零修改」承诺。

/** 匹配用归一化：去空白与引号（与引擎去重口径一致） */
function normText(s) {
  return String(s || "")
    .replace(/\s+/g, "")
    .replace(/[“”"'`]/g, "")
    .trim();
}

/* ───────────── 段落/Run 解析 ───────────── */

/** 抽取 body 中全部 w:p（文档顺序，含空段与表格内段落），返回 {xml, start, end} */
function listParagraphs(docXml) {
  const spans = [];
  // 自闭合形式（可带属性，如 <w:p w14:paraId="x"/>）必须放在交替式最前：
  // 若放成对分支之后，第一分支的 [^>]* 会把 "/" 一并吞入当作开标签，
  // 非贪婪延伸到下一个 </w:p>，产生跨段落伪 span → 重写出畸形 XML，
  // Word 打开触发「修复模式」，整份文档格式被重置（内网实测事故）。
  const re = /<w:p(?:\s[^>]*?)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  let m;
  while ((m = re.exec(docXml))) {
    spans.push({ xml: m[0], start: m.index, end: m.index + m[0].length });
    re.lastIndex = m.index + m[0].length;
  }
  return spans;
}

/** 段落内 run 的行内片段：w:t（文本）与其它行内元素（tab/br 等按空白计） */
function runParts(runXml) {
  const parts = [];
  // 同 listParagraphs：自闭合（可带属性，如 <w:t xml:space="preserve"/>、<w:br w:type="page"/>）
  // 先于成对分支，避免被当开标签吞并；br/tab/cr 允许携带属性
  const innerRe = /<w:t(?:\s[^>]*?)?\/>|<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:tab(?:\s[^>]*?)?\/?>|<w:br(?:\s[^>]*?)?\/?>|<w:cr(?:\s[^>]*?)?\/?>/g;
  let m;
  while ((m = innerRe.exec(runXml))) {
    const raw = m[0];
    if (raw.startsWith("<w:t")) {
      const openEnd = raw.indexOf(">") + 1;
      const closeStart = raw.lastIndexOf("</w:t>");
      const inner = closeStart >= openEnd ? raw.slice(openEnd, closeStart) : "";
      parts.push({ kind: "text", decoded: decodeXmlText(inner), rawOpen: raw.slice(0, openEnd), rawClose: "</w:t>" });
    } else if (raw.startsWith("<w:tab")) {
      parts.push({ kind: "elem", decoded: "\t", raw });
    } else {
      parts.push({ kind: "elem", decoded: "\n", raw });
    }
    innerRe.lastIndex = m.index + raw.length;
  }
  return parts;
}

/** 段落 XML → 内容片段序列（保留 pPr/bookmark 等非 run 内容的原始顺序） */
function paragraphContent(paraXml) {
  const openEnd = paraXml.indexOf(">") + 1;
  const closeStart = paraXml.lastIndexOf("</w:p>");
  const openTag = paraXml.slice(0, openEnd);
  const inner = paraXml.slice(openEnd, closeStart >= 0 ? closeStart : paraXml.length);
  const items = [];
  // 同 listParagraphs：自闭合 run（可带属性，如 <w:r w14:rsidR="x"/>）先于成对分支
  const re = /<w:r(?:\s[^>]*?)?\/>|<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g;
  let last = 0;
  let m;
  while ((m = re.exec(inner))) {
    if (m.index > last) items.push({ kind: "other", xml: inner.slice(last, m.index) });
    const xml = m[0];
    items.push({ kind: "run", xml, parts: runParts(xml) });
    last = m.index + xml.length;
    re.lastIndex = last;
  }
  if (last < inner.length) items.push({ kind: "other", xml: inner.slice(last) });
  return { openTag, items };
}

/** 归一化剔除集：与 normText 口径严格一致（\s + 各类引号），单正则一次判定 */
const NORM_SKIP_RE = /[\s“”"'`]/;

/** charCode 快速路径：CJK 表意区 / 全角标点区必然保留（正文 90%+ 字符免正则）。
 * 0x4e00-0x9fff 与 0xff00-0xffef 内不含任何 \s 成员与剔除引号，可直接放行。 */
function isNormSkip(code) {
  if (code >= 0x4e00 && code <= 0x9fff) return false;
  if (code >= 0xff00 && code <= 0xffef) return false;
  return NORM_SKIP_RE.test(String.fromCharCode(code));
}

/** 段落解码文本 + 归一化映射（normIdx → decodedIdx） */
function buildTextIndex(items) {
  let decoded = "";
  const normMap = [];
  for (const it of items) {
    if (it.kind !== "run") continue;
    for (const p of it.parts) {
      const base = decoded.length;
      const s = p.decoded;
      for (let i = 0; i < s.length; i += 1) {
        if (!isNormSkip(s.charCodeAt(i))) normMap.push(base + i);
      }
      decoded += s;
    }
  }
  return { decoded, normMap, norm: normText(decoded) };
}

/** 在归一化坐标下查找目标，返回 decoded 坐标 [start,end) */
function findRange(textIndex, target) {
  const t = normText(target);
  if (!t) return null;
  const at = textIndex.norm.indexOf(t);
  if (at < 0) return null;
  const start = textIndex.normMap[at];
  const lastIdx = textIndex.normMap[at + t.length - 1];
  return { start, end: lastIdx + 1 };
}

/* ───────────── 段落重写：批注区间 + 高亮 ───────────── */

/** rPr 子元素中「必须位于 highlight 之后」的元素（CT_RPr 序：…sz/szCs → highlight → u → …shd → …lang） */
const HL_AFTER = [
  "u",
  "effect",
  "bdr",
  "shd",
  "fitText",
  "vertAlign",
  "rtl",
  "cs",
  "em",
  "lang",
  "eastAsianLayout",
  "specVanish",
];

// 模块级预编译：避免每个 run 片段重复 new RegExp
const HL_AFTER_RE = HL_AFTER.map((el) => new RegExp(`<w:${el}[\\s/>]`));

/** 含图片/OLE 附件图标/域代码等结构元素的 run：禁止切分。
 * runFragment 重建片段只保留 w:t/tab/br/cr 文本与行内元素，
 * 一旦切分，run 内的 drawing/pict/object/OLEObject/fldChar 会被整体丢弃
 * （内网实测：附件图标、图片在标注副本中消失）。 */
const STRUCT_RUN_RE =
  /<w:drawing[\s>]|<w:pict[\s>]|<w:object[\s>]|o:OLEObject|<w:fldChar[\s>]|<mc:AlternateContent[\s>]/i;

function injectHighlight(runXml, color) {
  const tag = `<w:highlight w:val="${color}"/>`;
  // 防御：自闭合 run（无文本，<w:r w14:x/>）不插入任何内容，
  // 否则 replace 开标签会产出 <w:r .../><w:rPr>…</w:rPr> 畸形结构
  if (!/<\/w:r>\s*$/.test(runXml)) return runXml;
  // 原稿 run 已带 highlight（用户高亮或二次标注）时不得再插入：
  // CT_RPr 中 highlight maxOccurs=1，双元素违反 schema → Word 打开触发
  // 「修复模式」丢弃结构，整份文档格式大乱（内网实测事故）。改为原位改色。
  if (/<w:highlight[\s>]/.test(runXml)) {
    return runXml.replace(/<w:highlight\s+w:val="[^"]*"\s*\/>/, tag);
  }
  if (!/<w:rPr>/.test(runXml)) {
    return runXml.replace(/(<w:r(?:\s[^>]*)?>)/, `$1<w:rPr>${tag}</w:rPr>`);
  }
  // highlight 在 rPr 子元素序列中位置固定（sz/szCs 之后、u/shd/lang 之前）：
  // 插到第一个「须在其后」的元素前；否则追加到 rPr 末尾（b/sz/color 均在其前，合法）。
  for (const re of HL_AFTER_RE) {
    const mm = runXml.match(re);
    if (mm) {
      const idx = runXml.indexOf(mm[0]);
      return `${runXml.slice(0, idx)}${tag}${runXml.slice(idx)}`;
    }
  }
  return runXml.replace("</w:rPr>", `${tag}</w:rPr>`);
}

/** 切分 run：按 decoded 偏移切出 [a,b) 片段（片段 = 行内元素序列的裁剪） */
function runFragment(item, a, b, hlColor) {
  let offset = 0;
  const pieces = [];
  let clipped = false;
  for (const p of item.parts) {
    const pStart = offset;
    const pEnd = offset + p.decoded.length;
    offset = pEnd;
    if (pEnd <= a || pStart >= b) continue; // 完全在区间外
    clipped = true;
    if (p.kind === "elem") {
      pieces.push(p.raw);
      continue;
    }
    const s = Math.max(0, a - pStart);
    const e = Math.min(p.decoded.length, b - pStart);
    const slice = p.decoded.slice(s, e);
    pieces.push(`${ensurePreserve(p.rawOpen)}${xmlEscapeText(slice)}${p.rawClose}`);
  }
  if (!clipped) return null;
  // 重建 run：取原 run 的 rPr（若有），其余属性保留 open 标签
  const openEnd = item.xml.indexOf(">") + 1;
  const openTag = item.xml.slice(0, openEnd);
  const rPrMatch = item.xml.match(/<w:rPr>[\s\S]*?<\/w:rPr>/);
  const rPrXml = rPrMatch ? rPrMatch[0] : "";
  let xml = `${openTag}${rPrXml}${pieces.join("")}</w:r>`;
  if (hlColor) xml = injectHighlight(xml, hlColor);
  return xml;
}

function fullRunWithHl(item, hlColor) {
  if (!hlColor) return item.xml;
  return injectHighlight(item.xml, hlColor);
}

/** 保证 w:t 携带 xml:space="preserve"（切分后片段可能以空格开头/结尾） */
function ensurePreserve(openTag) {
  if (/xml:space=/i.test(openTag)) return openTag;
  if (/^<w:t>$/.test(openTag)) return '<w:t xml:space="preserve">';
  return openTag.replace(/^<w:t /, '<w:t xml:space="preserve" ');
}

/**
 * 重写段落（事件扫描）：ranges 为 decoded 坐标区间 [{start,end,id,hl}]。
 * 在区间边界切分 run、插入 commentRangeStart/End + 批注引用，覆盖片段注入高亮。
 */
function annotateParagraph(paraSpan, ranges) {
  const { openTag, items } = paragraphContent(paraSpan.xml);
  const { decoded } = buildTextIndex(items);
  const len = decoded.length;

  const events = [];
  for (const r of ranges) {
    const s = Math.max(0, Math.min(len, r.start));
    const e = Math.max(0, Math.min(len, r.end));
    if (s === e) continue;
    events.push({ pos: s, kind: "start", id: r.id, hl: r.hl });
    events.push({ pos: e, kind: "end", id: r.id });
  }
  events.sort((a, b) => a.pos - b.pos || (a.kind === "end" ? -1 : 1) - (b.kind === "end" ? -1 : 1));

  const openStack = []; // 已开启的 comment id
  const refRun = (id) =>
    `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;

  // 事件按 pos 升序，用游标推进代替 shift()，避免反复删数组头
  let eventCursor = 0;
  const flushEvents = (upto) => {
    let out = "";
    while (eventCursor < events.length && events[eventCursor].pos <= upto) {
      const ev = events[eventCursor];
      if (ev.pos < upto) break; // 事件位置在更前方（不应发生，防御）
      eventCursor += 1;
      if (ev.kind === "end") {
        const k = openStack.indexOf(ev.id);
        if (k >= 0) openStack.splice(k, 1);
        out += `<w:commentRangeEnd w:id="${ev.id}"/>${refRun(ev.id)}`;
      } else {
        openStack.push(ev.id);
        out += `<w:commentRangeStart w:id="${ev.id}"/>`;
      }
    }
    // 同位置先 end 后 start 已由排序保证；跨区间嵌套由 Word 兼容
    return out;
  };

  const out = [openTag];
  let pos = 0;
  for (const item of items) {
    if (item.kind === "other") {
      out.push(flushEvents(pos));
      out.push(item.xml);
      continue;
    }
    // run：按事件位置切分
    const itemLen = item.parts.reduce((a, p) => a + p.decoded.length, 0);
    const itemStart = pos;
    const itemEnd = pos + itemLen;
    if (STRUCT_RUN_RE.test(item.xml)) {
      // 结构 run 原子化：整 run 保留，批注标记只落在 run 边界，绝不切进 run 内部
      out.push(flushEvents(itemStart));
      const full = ranges.find(
        (r) => r.start <= itemStart && r.end >= itemEnd && r.end > r.start,
      );
      out.push(fullRunWithHl(item, full?.hl || ""));
      out.push(flushEvents(itemEnd));
      pos = itemEnd;
      continue;
    }
    out.push(flushEvents(itemStart));
    const cuts = [itemStart];
    const cutSet = new Set([itemStart]);
    for (let k = eventCursor; k < events.length; k += 1) {
      const ev = events[k];
      if (ev.pos > itemStart && ev.pos < itemEnd && !cutSet.has(ev.pos)) {
        cutSet.add(ev.pos);
        cuts.push(ev.pos);
      }
    }
    cuts.push(itemEnd);
    cuts.sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const a = cuts[i];
      const b = cuts[i + 1];
      // 开启集合在 a 处（含 a 之前开启、a 处开启）：flushEvents(a) 已把 a 处 start 入栈
      const covering = ranges.filter(
        (r) => r.start <= a && r.end >= b && r.end > r.start,
      );
      const hl = covering[0]?.hl || "";
      const isFull = a === itemStart && b === itemEnd;
      if (isFull) {
        out.push(fullRunWithHl(item, hl));
      } else {
        out.push(runFragment(item, a, b, hl) || fullRunWithHl(item, ""));
      }
      out.push(flushEvents(b));
      // b 处 start 已入栈，继续下一片段
    }
    pos = itemEnd;
  }
  out.push(flushEvents(pos));
  if (openStack.length) {
    for (const id of [...openStack].reverse()) {
      out.push(`<w:commentRangeEnd w:id="${id}"/>${refRun(id)}`);
    }
  }
  out.push("</w:p>");
  return out.join("");
}

/* ───────────── 批注内容 ───────────── */

function commentParagraph(text) {
  return `<w:p><w:r><w:t xml:space="preserve">${xmlEscapeText(text)}</w:t></w:r></w:p>`;
}

function buildCommentXml(entries) {
  const body = entries
    .map((e) => {
      const head = Number.isFinite(e.idx) ? `第 ${e.idx} 条 · ` : "";
      const sev = e.severity ? ` · 【${e.severity}】` : "";
      const lines = [
        `${head}[${e.category}]${sev} · ${e.rule}`,
        e.location ? `位置：${e.location}` : "",
        `问题：${e.reason}`,
        `修改要求：${e.suggestion}`,
      ]
        .filter(Boolean)
        // 逻辑行含 \n 时拆成多个段落（Word 不渲染 w:t 内换行）
        .flatMap((line) => String(line).split("\n"));
      return `  <w:comment w:id="${e.id}" w:author="${AUTHOR}" w:date="${e.date}" w:initials="审核">\n${lines
        .map(commentParagraph)
        .join("\n")}\n  </w:comment>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${body}
</w:comments>`;
}

/* ───────────── 定位 ───────────── */

function locationExcerpt(location) {
  const m = String(location || "").match(/「([^」]+)」/);
  return m ? m[1] : "";
}

function layoutParaIndex(location) {
  const m = String(location || "").match(/^第(\d+)段/);
  return m ? Number(m[1]) : null;
}

/**
 * 构造定位器。
 * sentences: 切块清单 auditable_sentences（文档顺序，primary）
 * paragraphs: [{span, textIndex}] body 全部 w:p
 */
function makeLocator(sentences, paragraphs) {
  // 句子文本出现序次表：normText(text) → 出现序次
  const occurrence = new Map();
  const sentenceById = new Map();
  for (const s of sentences || []) {
    const key = normText(s.text);
    occurrence.set(key, (occurrence.get(key) || 0) + 1);
    sentenceById.set(s.id, { key, occ: occurrence.get(key) - 1, text: s.text });
  }

  // 全文拼接 norm 串 + 段落起始偏移：把「逐段 includes 全量扫描」
  // （O(段数×段长)，段落数千时是标注阶段热点）换成一次 indexOf 扫描 + 二分定位。
  const paraStarts = new Array(paragraphs.length);
  let concatLen = 0;
  for (let i = 0; i < paragraphs.length; i += 1) {
    paraStarts[i] = concatLen;
    concatLen += paragraphs[i].textIndex.norm.length;
  }
  const concatNorm = paragraphs.map((p) => p.textIndex.norm).join("");

  // 匹配段索引按出现顺序去重（同段多次出现只计一次，与旧逐段 filter 口径一致）
  const segIdxCache = new Map();
  const findSegIdxList = (t) => {
    let list = segIdxCache.get(t);
    if (list) return list;
    list = [];
    let from = 0;
    for (;;) {
      const at = concatNorm.indexOf(t, from);
      if (at < 0) break;
      from = at + 1;
      // 二分：最后一个 paraStarts <= at 的段
      let lo = 0;
      let hi = paraStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (paraStarts[mid] <= at) lo = mid;
        else hi = mid - 1;
      }
      // 拼接串允许跨段误匹配（旧口径为段内匹配），越界即丢弃
      const segEnd =
        lo + 1 < paraStarts.length ? paraStarts[lo + 1] : concatLen;
      if (at + t.length > segEnd) continue;
      if (!list.length || list[list.length - 1] !== lo) list.push(lo);
      if (from > concatLen) break;
    }
    if (segIdxCache.size > 2000) segIdxCache.clear();
    segIdxCache.set(t, list);
    return list;
  };
  const findParaByText = (target, occ = 0) => {
    const t = normText(target);
    if (!t) return null;
    const list = findSegIdxList(t);
    const idx = list[occ];
    return idx == null ? null : paragraphs[idx];
  };

  return {
    /** 返回 { para, range, note } 或 null */
    locate(issue) {
      if (isLayoutIssue(issue)) {
        const n = layoutParaIndex(issue.location);
        const excerpt = locationExcerpt(issue.location) || issue.original || "";
        if (n && n <= paragraphs.length) {
          const p = paragraphs[n - 1];
          if (!excerpt || p.textIndex.norm.includes(normText(excerpt))) {
            const range = excerpt ? findRange(p.textIndex, excerpt) : null;
            return { para: p, range: range || { start: 0, end: p.textIndex.decoded.length }, note: "" };
          }
        }
        // 回退：文本检索（「」摘录优先，其次 original）
        const p2 = (excerpt && findParaByText(excerpt)) || (issue.original && findParaByText(issue.original));
        if (p2) {
          const t = (excerpt || issue.original) && findRange(p2.textIndex, excerpt || issue.original);
          return { para: p2, range: t || { start: 0, end: p2.textIndex.decoded.length }, note: "文本回退" };
        }
        // 页面级设置（页边距/奇偶页等，无段号无原文）：锚定首个非空段落
        const pDoc = paragraphs.find((p) => p.textIndex.norm.length > 0);
        if (pDoc) {
          return { para: pDoc, range: { start: 0, end: pDoc.textIndex.decoded.length }, note: "文档级" };
        }
        return null;
      }
      // 语义问题：句子记录 → 文本出现序次消歧
      const rec = issue.sentence_id ? sentenceById.get(issue.sentence_id) : null;
      // 兼容旧缓存：结构预检曾把表前原文写成「表前文本：xxx」，剥前缀后才是可匹配原文；
      // 内置过长句等问题会以「…」截断原文，去尾省略号后可按前缀定位
      const originalText = String(issue.original || "")
        .replace(/^表前文本：/, "")
        .replace(/(…|\.{3,})$/, "");
      const candidates = [];
      if (originalText) candidates.push(originalText);
      if (rec) candidates.push(rec.text);
      const para =
        (rec && findParaByText(rec.text, rec.occ)) ||
        (originalText && findParaByText(originalText));
      if (!para) return null;
      for (const c of candidates) {
        const r = findRange(para.textIndex, c);
        if (r) return { para, range: r, note: "" };
      }
      return { para, range: { start: 0, end: para.textIndex.decoded.length }, note: "整段回退" };
    },
  };
}

/* ───────────── 附件内问题：锚定到正文的附件图标段 ───────────── */

/** 从 sentence_id（A<附件号>_<Sheet>_R<行>）或 location（附件N〈…〉 · Sheet「…」）解析附件引用 */
function parseAttachmentRef(issue) {
  const sid = String(issue.sentence_id || "");
  let m = /^A(\d+)_(.+)_R(\d+)$/.exec(sid);
  if (m) return { no: Number(m[1]), sheet: m[2], row: Number(m[3]) };
  const loc = String(issue.location || "");
  m = /^附件(\d+)〈[^〉]*〉\s*·\s*Sheet「([^」]*)」/.exec(loc);
  if (m) return { no: Number(m[1]), sheet: m[2] || "", row: null };
  return null;
}

/**
 * 在正文找附件锚点段（批注挂这里，读者双击图标打开 Excel 核对）：
 * ① OLE 对象段且正文以「附件N」开头；② 含 OLE 对象的第 N 段；
 * ③ 以「附件N」开头且含「双击图标/.xlsx」的文件名段；④ 以「附件N」开头的标题段。
 */
function findAttachmentAnchor(paragraphs, no) {
  const prefix = `附件${no}`;
  const oleParas = [];
  const namedParas = [];
  const titleParas = [];
  for (const p of paragraphs) {
    const hasOle = /<w:object[\s>]|o:OLEObject/i.test(p.span.xml);
    if (hasOle) oleParas.push(p);
    if (p.textIndex.norm.startsWith(prefix)) {
      if (/双击图标|\.xlsx|\.xlsm/i.test(p.textIndex.norm)) namedParas.push(p);
      else titleParas.push(p);
    }
  }
  return (
    oleParas.find((p) => p.textIndex.norm.startsWith(prefix)) ||
    (oleParas.length >= no ? oleParas[no - 1] : null) ||
    namedParas[0] ||
    titleParas[0] ||
    null
  );
}

/* ───────────── 主流程 ───────────── */

function nextRId(relsXml) {
  let max = 0;
  const re = /Id="rId(\d+)"/g;
  let m;
  while ((m = re.exec(relsXml))) max = Math.max(max, Number(m[1]));
  return `rId${max + 1}`;
}

/**
 * 生成标注 docx。
 * @param {{ input: string, cacheDir: string, outPath?: string, reportData?: object }} opts
 * @returns {{ outPath: string, total: number, anchored: number, missed: object[], layoutGroups: number }}
 */
export async function annotateDocx(opts) {
  const input = path.resolve(opts.input);
  const cacheDir = path.resolve(opts.cacheDir);
  const reportData =
    opts.reportData ||
    JSON.parse(fs.readFileSync(path.join(cacheDir, "报告数据.json"), "utf-8"));
  // 与终稿（docx/xlsx）同一编号基准：语义在前、排版按分组在后，保证「第 N 条」两边一致
  const issues = orderIssuesLikeReport(reportData.issues || []);
  if (!issues.length) throw new Error("报告数据中无 issues，请先完成语义审查与 report");
  if (!/\.docx$/i.test(input)) throw new Error("标注仅支持 .docx 原稿");

  let sentences = [];
  const manifestPath = path.join(cacheDir, "切块清单.json");
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      sentences = (manifest || []).flatMap((c) => c.auditable_sentences || []);
    } catch (err) {
      console.warn(
        `[msa] 切块清单解析失败，批注定位退化为文本检索：${err.message}`,
      );
      sentences = [];
    }
  }

  assertFileSafe(input);
  let zip;
  try {
    zip = await freshDocxZip(input); // 独立实例，避免污染只读解析缓存
  } catch (err) {
    if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES")) {
      throw new Error(`原稿被占用（Word/WPS 正在打开？），请关闭后重试：${input}`);
    }
    throw err;
  }
  const docXml = await readZipText(zip, "word/document.xml", { required: true });
  if (!docXml) throw new Error("原稿缺少 word/document.xml");

  // body 全部 w:p（文档顺序）
  const spans = listParagraphs(docXml);
  const paragraphs = spans.map((span) => {
    const { items } = paragraphContent(span.xml);
    return { span, textIndex: buildTextIndex(items) };
  });

  const locate = makeLocator(sentences, paragraphs);

  // 逐条定位 → 按段落聚合；正文定位失败的附件内问题 → 锚定附件图标段
  const date = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const perPara = new Map();
  const comments = [];
  const missed = [];
  const attachmentGroups = new Map(); // 锚点段 start -> { para, ref, items }
  let anchored = 0;
  issues.forEach((issue, i) => {
    const idx = i + 1;
    const category = isLayoutIssue(issue) ? "排版" : "语义";
    const loc = locate.locate(issue);
    if (!loc) {
      const ref = parseAttachmentRef(issue);
      const anchor = ref ? findAttachmentAnchor(paragraphs, ref.no) : null;
      if (anchor) {
        if (!attachmentGroups.has(anchor.span.start)) {
          attachmentGroups.set(anchor.span.start, { para: anchor, ref, items: [] });
        }
        attachmentGroups.get(anchor.span.start).items.push({ idx, issue, ref });
        anchored += 1;
        return;
      }
      missed.push({ idx, issue });
      return;
    }
    anchored += 1;
    const hl = isLayoutIssue(issue) ? HL_LAYOUT : HL_SEMANTIC;
    const range = {
      ...loc.range,
      id: idx,
      hl,
    };
    if (!perPara.has(loc.para.span.start)) perPara.set(loc.para.span.start, { para: loc.para, ranges: [] });
    perPara.get(loc.para.span.start).ranges.push(range);
    comments.push({
      id: idx,
      idx,
      category,
      severity:
        issue.severity === "严重" || issue.severity === "一般"
          ? issue.severity
          : "",
      rule: [issue.rule_id, issue.rule_title].filter(Boolean).join(" "),
      location: issue.location || "",
      reason: issue.reason || "",
      suggestion: issue.suggestion || "",
      date,
    });
  });

  // 附件内问题 → 锚点段合并批注（逐行列出；序号与终稿一致）
  let extraId = issues.length;
  for (const g of attachmentGroups.values()) {
    extraId += 1;
    const lines = g.items.map(
      ({ idx, issue, ref }) =>
        `第 ${idx} 条 · ${ref.sheet ? `Sheet「${ref.sheet}」` : ""}${
          ref.row != null ? `第 ${ref.row} 行` : ""
        }：${issue.reason || issue.message || ""}`,
    );
    comments.push({
      id: extraId,
      idx: null,
      category: "提示",
      rule: `以下 ${g.items.length} 条问题位于附件${g.ref.no}的内嵌 Excel（双击图标打开核对）`,
      location: `附件${g.ref.no}${g.ref.sheet ? ` · Sheet「${g.ref.sheet}」` : ""}`,
      reason: lines.join("\n"),
      suggestion: "双击文档中该附件图标打开 Excel，按上述工作表与行号核对。",
      date,
    });
    if (!perPara.has(g.para.span.start)) {
      perPara.set(g.para.span.start, { para: g.para, ranges: [] });
    }
    perPara.get(g.para.span.start).ranges.push({
      start: 0,
      end: g.para.textIndex.decoded.length,
      id: extraId,
      hl: HL_SEMANTIC,
    });
  }

  // 未定位问题 → 首个非空段落合并批注
  if (missed.length) {
    const firstPara =
      paragraphs.find((p) => p.textIndex.norm.length > 0) || paragraphs[0];
    const lines = missed.map(
      ({ idx, issue }) =>
        `第 ${idx} 条（未能定位）：${issue.location || ""} ${issue.reason || ""}`,
    );
    comments.push({
      id: extraId + 1,
      idx: "未定位汇总",
      category: "提示",
      rule: "以下问题未能自动定位，请人工处理",
      location: "文档开头",
      reason: lines.join("\n"),
      suggestion: "按报告位置信息人工查找。",
      date,
    });
    if (firstPara) {
      if (!perPara.has(firstPara.span.start)) perPara.set(firstPara.span.start, { para: firstPara, ranges: [] });
      perPara
        .get(firstPara.span.start)
        .ranges.push({ start: 0, end: firstPara.textIndex.decoded.length, id: extraId + 1, hl: "" });
    }
  }

  // 重写被批注段落：按原始 docXml 的升序位置收集片段，最后一次 join
  // （原先每轮 slice 重建整份 XML，复杂度 O(批注数 × 文档大小)）
  const paraSpans = [...perPara.values()].sort((a, b) => a.para.span.start - b.para.span.start);
  const outParts = [];
  let cursor = 0;
  for (const { para, ranges } of paraSpans) {
    if (para.span.start < cursor) continue; // 防御重叠 span
    outParts.push(docXml.slice(cursor, para.span.start));
    outParts.push(annotateParagraph(para.span, ranges));
    cursor = para.span.end;
  }
  outParts.push(docXml.slice(cursor));
  const outXml = outParts.join("");

  // 注入 comments.xml / Content_Types / rels
  zip.file("word/document.xml", outXml);
  zip.file("word/comments.xml", buildCommentXml(comments));
  const ct = (await zip.file("[Content_Types].xml")?.async("string")) || "";
  if (ct && !ct.includes("comments.xml")) {
    zip.file(
      "[Content_Types].xml",
      ct.replace(
        "</Types>",
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>',
      ),
    );
  }
  const relsPath = "word/_rels/document.xml.rels";
  const rels = (await zip.file(relsPath)?.async("string")) || "";
  if (rels && !rels.includes("comments.xml")) {
    const rid = nextRId(rels);
    zip.file(
      relsPath,
      rels.replace(
        "</Relationships>",
        `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`,
      ),
    );
  } else if (!rels) {
    // 原稿无 document.xml.rels（极简 docx）：必须创建，否则 comments.xml 成孤儿部件，Word 报「无法读取的内容」
    zip.file(
      relsPath,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId100" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>`,
    );
  }

  const defaultOutDir = (() => {
    const parent = path.dirname(cacheDir);
    // 仅当缓存目录位于「缓存/<稿件名>」标准布局时，镜像到同级「审核报告/<稿件名>」；
    // 其余（如 Linux 上 /home/u/cache/xxx 等英文路径）一律落到缓存目录自身，
    // 保证产物一定能找到（此前 replace 不生效时路径错乱，用户误以为"没有输出"）。
    if (path.basename(parent) === "缓存") {
      return path.join(path.dirname(parent), "审核报告", path.basename(cacheDir));
    }
    return cacheDir;
  })();
  const outPath = path.resolve(
    opts.outPath || path.join(defaultOutDir, `标注_${reportFileStamp()}.docx`),
  );
  // S11：--out 必须落在 .docx 上，且不得指向原稿自身（防覆盖只读原稿）
  if (opts.outPath) {
    if (!/\.docx$/i.test(outPath)) {
      throw new Error(`--out 必须是 .docx 路径：${outPath}`);
    }
    if (outPath.toLowerCase() === path.resolve(input).toLowerCase()) {
      throw new Error(`--out 不得与原稿相同（原稿只读）：${outPath}`);
    }
  }
  if (!opts.outPath && defaultOutDir === cacheDir) {
    console.warn(`  提示：缓存目录非「缓存/<稿件名>」标准布局，标注文件输出到缓存目录：${outPath}`);
  }
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // 目标被占用（Word/WPS 开着同名文件）时换名另存，避免整次标注白跑
  let finalPath = outPath;
  try {
    fs.writeFileSync(finalPath, buf);
  } catch (err) {
    if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES")) {
      const parsed = path.parse(outPath);
      finalPath = path.join(
        parsed.dir,
        `${parsed.name}_另存_${new Date().toISOString().slice(11, 19).replace(/[:T]/g, "-")}${parsed.ext}`,
      );
      fs.writeFileSync(finalPath, buf);
      console.warn(`  目标文件被占用，已另存：${path.basename(finalPath)}`);
    } else {
      throw err;
    }
  }
  return {
    outPath: finalPath,
    total: issues.length,
    anchored,
    missed: missed.map((m) => m.idx),
  };
}

export { annotateParagraph, buildCommentXml, normText as annotateNormText };
