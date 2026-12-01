/**
 * 标注 docx（REQ-21，自动修订 REQ-18 的前置）：
 * 读取原稿 + 报告数据 → 生成带 Word 批注 + 高亮的标注副本。
 * 正文文字零修改；原稿只读；批注内容复用报告数据，不改描述。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { loadZipSafe, readZipText } from "./parse/safe_zip.js";
import { escapeXmlBody as xmlEscapeText, decodeXmlText } from "./_shared/xml_text.js";
import { reportFileStamp, orderIssuesLikeReport } from "./report/audit_report.js";
import { isLayoutIssue } from "./audit/unified.js";
const AUTHOR = "需求文档智能审查助手（req-audit）";
const HL_SEMANTIC = "yellow";
const HL_LAYOUT = "cyan";

/* ───────────── XML 工具 ───────────── */

// xmlEscapeText / decodeXmlText 统一来自 _shared/xml_text.js：
// 解码支持数字实体（此前本地版只认 5 个命名实体，被批注切分重写的段落中
// &#x4E30; 这类实体会被字面化，违反「正文零修改」）；转义额外过滤 XML 1.0
// 非法控制字符（坏控制字符会让 Word 判定文档损坏）。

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
  // 自闭合分支（含 <w:p attr/> 与 <w:p/>）必须在前：
  // Word/WPS 保存空段落常用带属性自闭合形式，若被开标签分支命中，
  // 会非贪婪吞到下一个 </w:p> 形成跨段落伪 span，重写后产出畸形 XML（Word 触发修复→格式全乱）
  const re = /<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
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
  const innerRe = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:t\s*\/>|<w:tab\s*\/?>|<w:br\s*\/?>|<w:cr\s*\/?>/g;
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
  const re = /<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>|<w:r\s*\/>/g;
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

function injectHighlight(runXml, color) {
  const tag = `<w:highlight w:val="${color}"/>`;
  // OOXML 规范：rPr 内 highlight 至多出现一次。原稿 run 已带 highlight（用户自带高亮/
  // 对已标注文档二次标注）时必须原位改色，二次插入会让 Word 进入「修复模式」丢结构。
  if (/<w:highlight(?:\s[^>]*)?\/>/.test(runXml)) {
    return runXml.replace(/<w:highlight(?:\s[^>]*)?\/>/, tag);
  }
  if (/<w:rPr\s*\/>/.test(runXml)) {
    // 自闭合空 rPr：整体替换，避免产生第二个 rPr
    return runXml.replace(/<w:rPr\s*\/>/, `<w:rPr>${tag}</w:rPr>`);
  }
  if (!/<w:rPr>/.test(runXml)) {
    return runXml.replace(/(<w:r(?:\s[^>]*)?>)/, `$1<w:rPr>${tag}</w:rPr>`);
  }
  // highlight 在 rPr 子元素序列中位置固定（sz/szCs 之后、u/shd/lang 之前）：
  // 插到第一个「须在其后」的元素前；否则追加到 rPr 末尾（b/sz/color 均在其前，合法）。
  for (const el of HL_AFTER) {
    const re = new RegExp(`<w:${el}[\\s/>]`);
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

/** run 内不可拆分的结构元素（切分重建会丢失：图片/OLE 图标/域代码等） */
const COMPLEX_RUN_RE =
  /<w:(?:drawing|object|pict|fldChar|instrText|footnoteReference|endnoteReference)[\s/>]/;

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

  const flushEvents = (upto) => {
    let out = "";
    while (events.length && events[0].pos <= upto) {
      const ev = events[0];
      if (ev.pos < upto) break; // 事件位置在更前方（不应发生，防御）
      events.shift();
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
    // run：按事件位置切分；含 drawing/OLE/域等结构元素的 run 禁止切分（防内容丢失）
    const itemLen = item.parts.reduce((a, p) => a + p.decoded.length, 0);
    const itemStart = pos;
    const itemEnd = pos + itemLen;
    const noSplit = COMPLEX_RUN_RE.test(item.xml);
    out.push(flushEvents(itemStart));
    const cuts = [itemStart];
    if (!noSplit) {
      for (const ev of events) {
        if (ev.pos > itemStart && ev.pos < itemEnd && !cuts.includes(ev.pos)) cuts.push(ev.pos);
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

/**
 * 批注正文 = 预格式化逻辑行（lines），空串渲染为空行分隔。
 * 行的拼装由主流程完成：单条问题/同位置合并组/附件组/未定位组各有版式，
 * 但都汇入同一结构，comments.xml 只认「id + 逻辑行」。
 */
function buildCommentXml(entries) {
  const body = entries
    .map((e) => {
      const lines = (e.lines || []).flatMap((line) => String(line).split("\n"));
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

  const findParaByText = (target, occ = 0) => {
    const t = normText(target);
    if (!t) return null;
    let seen = 0;
    for (const p of paragraphs) {
      if (p.textIndex.norm.includes(t)) {
        if (seen === occ) return p;
        seen += 1;
      }
    }
    return null;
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
      // 兼容旧缓存：结构预检曾把表前原文写成「表前文本：xxx」，剥前缀后才是可匹配原文
      const originalText = String(issue.original || "").replace(
        /^表前文本：/,
        "",
      );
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
  // --revision：只标注未解决问题（open/persist/pending_fix），已修复（fixed）不再标注
  const issues = orderIssuesLikeReport(reportData.issues || []).filter(
    (it) => !opts.statuses || opts.statuses.includes(String(it.status || "open")),
  );
  if (!issues.length) throw new Error("报告数据中无 issues，请先完成语义审查与 report");
  if (!/\.docx$/i.test(input)) throw new Error("标注仅支持 .docx 原稿");

  let sentences = [];
  const manifestPath = path.join(cacheDir, "切块清单.json");
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      sentences = (manifest || []).flatMap((c) => c.auditable_sentences || []);
    } catch {
      sentences = [];
    }
  }

  // 标注会往 zip 写入 comments.xml：用独立实例，避免污染只读缓存
  let zip;
  try {
    zip = await loadZipSafe(input, { useCache: false });
  } catch (err) {
    throw new Error(
      `读取原稿失败（${err?.code || err?.message || err}）——若原稿正被 Word/WPS 打开，请关闭后重试`,
    );
  }
  const docXml = await readZipText(zip, "word/document.xml");
  if (!docXml) throw new Error("原稿缺少 word/document.xml");

  // body 全部 w:p（文档顺序）
  const spans = listParagraphs(docXml);
  const paragraphs = spans.map((span) => {
    const { items } = paragraphContent(span.xml);
    return { span, textIndex: buildTextIndex(items) };
  });

  const locate = makeLocator(sentences, paragraphs);

  // 逐条定位；正文定位失败的附件内问题 → 锚定附件图标段
  const date = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const located = []; // { para, start, end, hl, idx, issue, category }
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
    located.push({
      para: loc.para,
      start: loc.range.start,
      end: loc.range.end,
      hl: isLayoutIssue(issue) ? HL_LAYOUT : HL_SEMANTIC,
      idx,
      issue,
      category,
      note: loc.note || "",
    });
  });

  // 同位置合并：同一段落 + 定位区间完全一致的多条问题 → 一条批注。
  // 排版检查对同一段常命中 FONT/SIZE/LINE_SPACING 等多项，逐条出批注会让
  // 同一区间叠 N 个气泡且重复写位置；合并后一个气泡逐项列出，位置只写一次。
  // 区间不同（同段不同摘录、语义不同句）不合并，避免误伤各自的高亮定位。
  const positionGroups = new Map(); // "paraStart:start:end" -> { para, start, end, hl, items }
  // 文档级回退（页面设置/表格等无段号问题，兜底锚定首段）：语义上不属于首段，
  // 单独成组与段落内问题分开展示，否则表格问题会混进首段批注且丢失表格号。
  const docLevel = [];
  for (const it of located) {
    if (it.note === "文档级") {
      docLevel.push(it);
      continue;
    }
    const key = `${it.para.span.start}:${it.start}:${it.end}`;
    if (!positionGroups.has(key)) {
      positionGroups.set(key, {
        para: it.para,
        start: it.start,
        end: it.end,
        hl: it.hl,
        items: [],
      });
    }
    positionGroups.get(key).items.push(it);
  }

  const comments = [];
  const perPara = new Map(); // paraStart -> { para, ranges }
  let nextId = 0;
  /** 写入一条批注 + 对应高亮区间（comment id 全局递增，正文引用与 comments.xml 一致） */
  const addComment = (lines, hl, para, range) => {
    nextId += 1;
    comments.push({ id: nextId, date, lines });
    if (para && range) {
      if (!perPara.has(para.span.start)) {
        perPara.set(para.span.start, { para, ranges: [] });
      }
      perPara.get(para.span.start).ranges.push({
        start: range.start,
        end: range.end,
        id: nextId,
        hl: hl || "",
      });
    }
  };

  /**
   * 单条问题 → 批注行：头行 = 编号 + [分类] 维度 · 规则；其余行（位置/问题/修改要求）沿用旧版式。
   * 定位信息（位置/原文/句子标识）已由「位置」行承载，此处仅补维度。
   */
  const issueLines = (item, withLocation) => {
    const head = Number.isFinite(item.idx) ? `第 ${item.idx} 条 · ` : "";
    const dim = item.dimension ? ` ${item.dimension}` : "";
    const out = [`${head}[${item.category}]${dim} · ${item.rule}`];
    if (withLocation && item.location) out.push(`位置：${item.location}`);
    out.push(`问题：${item.reason}`);
    out.push(`修改要求：${item.suggestion}`);
    return out;
  };
  const toItem = (issue, idx, category) => ({
    idx,
    category,
    dimension: issue?.dimension || "",
    rule: [issue?.rule_id, issue?.rule_title].filter(Boolean).join(" "),
    location: issue?.location || "",
    reason: issue?.reason || "",
    suggestion: issue?.suggestion || "",
  });

  // 同位置合并批注：头部汇总编号 + 位置一次，子项逐条（间以空行），无重复段落信息
  for (const g of positionGroups.values()) {
    const items = g.items.map((it) => toItem(it.issue, it.idx, it.category));
    let lines;
    if (items.length === 1) {
      lines = issueLines(items[0], true);
    } else {
      const ids = items.map((x) => x.idx);
      lines = [
        `同一位置 ${ids.length} 项问题（第 ${ids.join("、")} 条）`,
        `位置：${items[0].location || "（见高亮处）"}`,
        "",
        ...items.flatMap((x) => [...issueLines(x, false), ""]),
      ];
      while (lines.length && lines[lines.length - 1] === "") lines.pop();
    }
    addComment(lines, g.hl, g.para, { start: g.start, end: g.end });
  }

  // 文档级/表格级问题汇总批注：挂在首个非空段落，子项带各自位置（页面设置/第N个表格）
  if (docLevel.length) {
    const items = docLevel.map((it) => toItem(it.issue, it.idx, it.category));
    const ids = items.map((x) => x.idx);
    const anchor = docLevel[0].para;
    const lines = [
      `[排版] · 文档级/表格级设置问题 · 共 ${ids.length} 项（第 ${ids.join("、")} 条）`,
      "位置：页面设置或表格（未锚定到具体段落，请按下述位置核对）",
      "",
      ...items.flatMap((x) => [...issueLines(x, true), ""]),
      "修改要求：按各项位置在 Word 对应设置中调整。",
    ];
    addComment(
      lines,
      HL_LAYOUT,
      anchor,
      { start: 0, end: anchor.textIndex.decoded.length },
    );
  }

  // 附件内问题 → 锚点段合并批注（逐条完整版式；序号与终稿一致）
  for (const g of attachmentGroups.values()) {
    const lines = [
      `[提示] · 以下 ${g.items.length} 条问题位于附件${g.ref.no}的内嵌 Excel（双击图标打开核对）`,
      "",
      ...g.items.flatMap(({ idx, issue, ref }) => {
        const loc =
          `附件${g.ref.no}` +
          (ref.sheet ? ` · Sheet「${ref.sheet}」` : "") +
          (ref.row != null ? ` 第 ${ref.row} 行` : "");
        const item = toItem(issue, idx, isLayoutIssue(issue) ? "排版" : "语义");
        // issue.location 已含 Sheet/行号；ref 兜底（旧缓存缺字段时仍可定位）
        const item2 = { ...item, location: item.location || loc };
        return [...issueLines(item2, true), ""];
      }),
      "修改要求：双击文档中该附件图标打开 Excel，按上述工作表与行号核对。",
    ];
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    addComment(
      lines,
      HL_SEMANTIC,
      g.para,
      { start: 0, end: g.para.textIndex.decoded.length },
    );
  }

  // 未定位问题 → 首个非空段落合并批注（保留报告位置信息供人工查找）
  if (missed.length) {
    const firstPara =
      paragraphs.find((p) => p.textIndex.norm.length > 0) || paragraphs[0];
    const lines = [
      `[提示] · 以下 ${missed.length} 条问题未能自动定位，请人工处理`,
      "",
      ...missed.flatMap(({ idx, issue }) => [
        ...issueLines(
          toItem(issue, idx, isLayoutIssue(issue) ? "排版" : "语义"),
          true,
        ),
        "",
      ]),
      "修改要求：按各项「位置/原文」在报告中人工查找。",
    ];
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    addComment(lines, "", firstPara, firstPara
      ? { start: 0, end: firstPara.textIndex.decoded.length }
      : null);
  }

  // 重写被批注段落：按原始 docXml 的升序位置收集片段，最后一次 join。
  // （旧实现每段 slice 重建整份 XML，O(批注数 × 文档大小)：5MB XML × 300 段
  //  ≈ 1.5GB 字符拷贝、实测 293ms；线性拼接 <1ms）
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
  const ct = (await readZipText(zip, "[Content_Types].xml")) || "";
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
  const rels = (await readZipText(zip, relsPath)) || "";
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

  // 输出落点：仅标准布局（<工作区>/缓存/<稿件名>）镜像到同级的 审核报告/<稿件名>；
  // 其余（Linux 英文缓存目录等）一律落到 cacheDir 自身，保证产物一定找得到。
  let outPath;
  if (opts.outPath) {
    outPath = path.resolve(opts.outPath);
    // S11：输出必须落在 .docx 上，且不得指向原稿自身（防覆盖只读原稿）
    if (!/\.docx$/i.test(outPath)) {
      throw new Error(`--out 必须是 .docx 路径：${outPath}`);
    }
    if (outPath.toLowerCase() === path.resolve(input).toLowerCase()) {
      throw new Error(`--out 不得与原稿相同（原稿只读）：${outPath}`);
    }
  } else {
    const cacheRoot = path.resolve(cacheDir);
    const parent = path.dirname(cacheRoot);
    const standard = /[/\\](?:缓存|审核工作区)$/.test(parent);
    const vLabel = opts.revision ? `_${opts.revision}` : "";
    const rootDir = standard
      ? parent.replace(/[\\/](?:缓存|审核工作区)$/, path.sep + "审核结果")
      : cacheRoot;
    // stem 由 CLI 按 report 同源逻辑解析传入（stemFromPath(报告数据.source_file || cacheDir)）；
    // 缺省（直接 API 调用）回退缓存目录名，保证不与 report 口径分叉
    const stemDir = opts.stem || path.basename(cacheRoot);
    outPath = path.resolve(
      standard
        ? path.join(rootDir, stemDir, opts.revision || "初审", `标注${vLabel}.docx`)
        : path.join(rootDir, `标注${vLabel}.docx`),
    );
    if (!standard) {
      console.warn(`! 输出位于 cache-dir 目录（非标准缓存布局）：${outPath}`);
    }
  }
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // 目标被 Word/WPS 占用（EBUSY/EPERM/EACCES）时换名另存，不整次失败
  let finalPath = outPath;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.writeFileSync(finalPath, buf);
      break;
    } catch (err) {
      if (attempt >= 3 || !["EBUSY", "EPERM", "EACCES"].includes(err.code)) throw err;
      finalPath = outPath.replace(/\.docx$/i, `_另存${attempt}.docx`);
      console.warn(`! 目标文件被占用（${err.code}），已换名另存：${finalPath}`);
    }
  }
  return {
    outPath: finalPath,
    total: issues.length,
    anchored,
    commentCount: comments.length,
    mergedCount:
      located.length - positionGroups.size - (docLevel.length ? 1 : 0),
    missed: missed.map((m) => m.idx),
  };
}

export { annotateParagraph, buildCommentXml, injectHighlight, normText as annotateNormText };
