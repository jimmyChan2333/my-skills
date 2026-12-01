import {
  CHAPTER_RE,
  extractSubject,
  PERIOD_RE,
  parseDocx,
  SUBSECTION_RE,
  TABLE_CAPTION_RE,
} from "../parse/docx.js";
const ANCHOR_START_RE = /^(这|此|其|该|上述|前述|以上|该项|这一|这种|如此|因此|据此|同时|此外|另外|相比之下|反之|同比|环比|较上年|较上期|上半年|下半年|其中|本行|与此|对此|在此基础上|全年|本季度|本期)/;
const RELATIVE_TIME_RE = /(同比|环比|较上年|较上期|上年同期)/;
const SENTENCE_SPLIT_RE = /([^。！？?!]+[。！？?!]*)/g;
const DEFAULT_CHUNK_CONFIG = {
  unit_mode: "auto",
  // 整篇块上限：2 万字 ≈ 2 万 token，超出 35B 级模型有效注意力舒适区（约 1.5 万 token），
  // 逐句比对漏检率显著上升。降到 1 万字/块；1 万字以上自动走 chapter/section 档按章/节切。
  // 200K 标称上下文 ≠ 有效注意力：塞得进去 ≠ 审得准。
  whole_doc_max_chars: 10000,
  chapter_mode_max_chars: 60000,
  // 相邻短章合并（块级均衡）：章组可审字符 < small_group_chars 时与文档相邻章合并，
  // 合并累计达 target_auditable_chars 即封块、达 merged_group_max_chars 硬上限强制封块。
  // 消除超小块（数百字独立成块的任务过碎）并让相邻章关联单轮可见；front 前置组豁免。
  small_group_chars: 800,
  merged_group_max_chars: 3000,
  target_auditable_chars: 1500,
  max_auditable_chars: 1800,
  overlap_chars: 300,
  max_previous_context_chars: 400,
  max_total_prompt_chars: 6000,
  max_total_prompt_chars_whole: 20000,
  max_total_prompt_chars_section: 2400,
  max_anchor_lookback: 3
};
function auditableSentences(chunk) {
  return chunk.auditable_records.map((r) => ({
    id: r.global_id,
    text: r.text,
    section_path: [...(r.section_path || [])],
    section_key: r.section_key || "",
    chapter_key: r.chapter_key || "",
    time_scope: r.time_scope,
    time_source: r.time_source || "unknown",
    time_confidence: r.time_confidence || "low",
    paragraph_id: r.paragraph_id || "",
    paragraph_index: r.paragraph_index ?? null,
    audit_role: r.audit_role || "primary"
  }));
}
function overlapSentences(chunk, recordMap) {
  return chunk.overlap_ids.filter((sid) => sid in recordMap).map((sid) => ({
    id: sid,
    text: recordMap[sid].text,
    time_scope: recordMap[sid].time_scope
  }));
}
function timeSourceLabel(source) {
  return {
    explicit: "\u663E\u793A",
    relative: "\u76F8\u5BF9",
    inherited: "\u7EE7\u627F",
    unknown: "\u672A\u77E5"
  }[source] || "\u672A\u77E5";
}
function auditableTextTagged(chunk) {
  return chunk.auditable_records
    .filter((r) => (r.audit_role || "primary") !== "overlap")
    .map((r) => {
      const ts = r.time_scope ? `[时间:${r.time_scope}]` : "";
      const src = `[依据:${timeSourceLabel(r.time_source)}]`;
      return `[${r.global_id}]${ts}${src}${r.text}`;
    })
    .join(" ");
}
function renderAuditableBlocks(chunk) {
  const records = chunk.auditable_records.filter(
    (r) => (r.audit_role || "primary") !== "overlap"
  );
  const paragraphs = /* @__PURE__ */ new Map();
  for (const r of records) {
    const key = r.paragraph_id || r.global_id;
    if (!paragraphs.has(key)) paragraphs.set(key, []);
    paragraphs.get(key).push(r);
  }
  const lines = [];
  let lastSection = "";
  for (const [pid, group] of paragraphs) {
    const first = group[0];
    const sectionTitle =
      (first.section_path || [])[first.section_path.length - 1] || "";
    if (sectionTitle && sectionTitle !== lastSection) {
      lines.push(`【${sectionTitle}】`);
      lastSection = sectionTitle;
    }
    const text = group
      .map((r) => {
        const time = r.time_scope ? `｜时间:${r.time_scope}` : "";
        return `${r.text}（${r.global_id}${time}｜依据:${timeSourceLabel(r.time_source)}）`;
      })
      .join("");
    lines.push(`【${pid}】${text}`);
  }
  return lines.join("\n");
}
function buildContextHeader(chunk) {
  const path = chunk.section_path.length > 0 ? chunk.section_path.join(" > ") : "\uFF08\u672A\u5206\u7C7B\uFF09";
  return [
    `\u3010\u6587\u6863\u3011${chunk.document_title}`,
    `\u3010\u5F53\u524D\u7AE0\u8282\u3011${path}`,
    `\u3010\u4E3B\u4F53\u3011${chunk.subject}`,
    `【审查单元】${chunk.unit_mode || "section"} ${chunk.subchunk_index}/${chunk.subchunk_total}`,
    "【时间范围】同句的 [时间:...] 与 [依据:显式/相对/继承/未知] 标注"
  ].join("\n");
}
function fullPromptText(chunk) {
  const body = [];
  if (chunk.context_prefix) {
    body.push("\u3010\u4E0A\u6587\u8BED\u5883 \xB7 \u53EA\u8BFB \xB7 \u4E0D\u53EF\u5BA1\u8BA1\u3011");
    body.push(chunk.context_prefix);
  }
  body.push("【待审正文 · 可审计】");
  body.push(renderAuditableBlocks(chunk));
  return `${buildContextHeader(chunk)}

${body.join("\n")}`;
}
function extractTimeFromText(text) {
  const patterns = [
    /截至\s*(\d{4}\s*年\s*\d{1,2}\s*月末)/,
    /(\d{4}\s*年\s*\d{1,2}\s*月末)/,
    /(\d{4}\s*年\s*(?:上|下)半年)/,
    /(\d{4}\s*年\s*第[一二三四五六七八九十\d]+季度)/,
    /(\d{4}\s*年\s*\d{1,2}\s*月(?:份|底|初)?)/,
    /(\d{4}\s*年)/
  ];
  for (const pattern of patterns) {
    const m = text.match(pattern);
    if (m) return m[1].replace(/\s+/g, "");
  }
  return "";
}
function extractRelativeTime(text, baseYear) {
  if (/同比|同期|较上年|上年同期|与上/.test(text)) return "";
  if (/上半年/.test(text))
    return baseYear ? `${baseYear}\u5E74\u4E0A\u534A\u5E74` : "\u4E0A\u534A\u5E74";
  if (/下半年/.test(text))
    return baseYear ? `${baseYear}\u5E74\u4E0B\u534A\u5E74` : "\u4E0B\u534A\u5E74";
  for (const [label, q] of [
    ["\u4E00\u5B63\u5EA6", "1"],
    ["\u4E8C\u5B63\u5EA6", "2"],
    ["\u4E09\u5B63\u5EA6", "3"],
    ["\u56DB\u5B63\u5EA6", "4"]
  ]) {
    if (text.includes(label))
      return baseYear ? `${baseYear}\u5E74\u7B2C${q}\u5B63\u5EA6` : label;
  }
  const qm = text.match(/第([一二三四五六七八九十\d]+)季度/);
  if (qm)
    return baseYear ? `${baseYear}\u5E74\u7B2C${qm[1]}\u5B63\u5EA6` : `\u7B2C${qm[1]}\u5B63\u5EA6`;
  if (/^年初/.test(text.trim()) && baseYear) return `${baseYear}\u5E74`;
  return "";
}
function extractRelativeMeta(text) {
  const m = String(text || "").match(RELATIVE_TIME_RE);
  if (!m) return null;
  return {
    type: m[1] === "环比" ? "mom" : "yoy",
    label: m[1] === "环比" ? "环比（基期未标注）" : "同比（基期未标注）",
  };
}

class TimeHierarchy {
  report_period;
  document_time;
  chapter_time;
  subsection_time;
  section_runtime;
  constructor(init) {
    this.report_period = init?.report_period || "";
    this.document_time = init?.document_time || "";
    this.chapter_time = init?.chapter_time || "";
    this.subsection_time = init?.subsection_time || "";
    this.section_runtime = init?.section_runtime || "";
  }
  baseYear() {
    for (const src of [
      this.section_runtime,
      this.subsection_time,
      this.chapter_time,
      this.document_time,
      this.report_period
    ]) {
      const m = (src || "").match(/(\d{4})/);
      if (m) return m[1];
    }
    return "";
  }
  onChapter(title) {
    const t = extractTimeFromText(title);
    return new TimeHierarchy({
      report_period: this.report_period,
      document_time: this.document_time,
      chapter_time: t || this.chapter_time,
      subsection_time: "",
      section_runtime: ""
    });
  }
  onSubsection(title) {
    const t = extractTimeFromText(title);
    return new TimeHierarchy({
      report_period: this.report_period,
      document_time: this.document_time,
      chapter_time: this.chapter_time,
      subsection_time: t || "",
      section_runtime: t || ""
    });
  }
  resolve(sentenceText) {
    const explicit = extractTimeFromText(sentenceText);
    if (explicit) {
      return [
        explicit,
        this.withRuntime(explicit),
        { source: "explicit", confidence: "high" },
      ];
    }
    const rel = extractRelativeMeta(sentenceText);
    if (rel) {
      const label = this.baseYear() ? `${this.baseYear()}年${rel.label}` : rel.label;
      return [
        label,
        this,
        { source: "relative", confidence: "medium" },
      ];
    }
    const relative = extractRelativeTime(sentenceText, this.baseYear());
    if (relative) {
      return [
        relative,
        this.withRuntime(relative),
        { source: "relative", confidence: "medium" },
      ];
    }
    for (const scope of [
      this.section_runtime,
      this.subsection_time,
      this.chapter_time,
      this.document_time,
      this.report_period
    ]) {
      if (scope) {
        return [
          scope,
          this,
          {
            source: "inherited",
            confidence: scope === this.section_runtime ? "medium" : "low",
          },
        ];
      }
    }
    return ["", this, { source: "unknown", confidence: "low" }];
  }
  withRuntime(time) {
    return new TimeHierarchy({
      report_period: this.report_period,
      document_time: this.document_time,
      chapter_time: this.chapter_time,
      subsection_time: this.subsection_time,
      section_runtime: time
    });
  }
}
function subsectionKey(text) {
  const m = text.trim().match(/^(\d+\.\d+)/);
  return m ? m[1] : text.slice(0, 12);
}
function extractSubjectFromText(text) {
  const firstLine = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 40) : "未识别";
}

/** 纯文本/Markdown → 结构节点，供整篇结构审查使用 */
function plainTextToNodes(text) {
  const nodes = [];
  let currentSectionKey = "body";
  const lines = String(text || "").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const md = line.replace(/^#+\s+/, "");
    if (CHAPTER_RE.test(md) || CHAPTER_RE.test(line)) {
      const t = CHAPTER_RE.test(md) ? md : line;
      currentSectionKey = t;
      nodes.push({
        node_type: "heading",
        text: t,
        section_key: currentSectionKey,
        heading_kind: "chapter",
      });
      continue;
    }
    if (SUBSECTION_RE.test(md) || SUBSECTION_RE.test(line)) {
      const t = SUBSECTION_RE.test(md) ? md : line;
      currentSectionKey = t;
      nodes.push({
        node_type: "heading",
        text: t,
        section_key: currentSectionKey,
        heading_kind: "subsection",
      });
      continue;
    }
    if (TABLE_CAPTION_RE.test(line) || TABLE_CAPTION_RE.test(md)) {
      nodes.push({
        node_type: "figure",
        text: line,
        section_key: currentSectionKey,
        heading_kind: "table_caption",
      });
      continue;
    }
    nodes.push({
      node_type: "paragraph",
      text: line,
      section_key: currentSectionKey,
    });
  }
  if (!nodes.length) {
    nodes.push({
      node_type: "paragraph",
      text: String(text || ""),
      section_key: "body",
    });
  }
  return nodes;
}
function periodFromText(text) {
  return extractTimeFromText(text);
}
class DocumentAuditor {
  rulesDb;
  config;
  constructor(rulesDb = [], chunkConfig) {
    this.rulesDb = rulesDb;
    this.config = { ...DEFAULT_CHUNK_CONFIG, ...chunkConfig };
  }
  splitIntoSentences(text) {
    const normalized = String(text || "").replace(/\r?\n/g, " ").trim();
    const sentences = normalized.match(SENTENCE_SPLIT_RE) || [];
    const out = [];
    // 兜底：无标点（或极少标点）的超长句无法按句切，单句会超过
    // max_auditable_chars 且 applyPromptBudget 只截上下文不截正文，
    // 产生 oversized chunk 撑爆投喂预算。按上限硬切成片段续审。
    const maxChars = Math.max(200, Number(this.config.max_auditable_chars) || 1800);
    for (const raw of sentences) {
      const s = raw.trim();
      if (!s) continue;
      if (s.length <= maxChars) {
        out.push(s);
        continue;
      }
      for (let i = 0; i < s.length; i += maxChars) {
        out.push(s.slice(i, i + maxChars));
      }
    }
    return out;
  }
  makeRecord(
    counter,
    text,
    sectionPath,
    sectionKey,
    timeScope,
    subject,
    nodeType,
    isAuditable,
    extra = {}
  ) {
    const needs = isAuditable && Boolean(ANCHOR_START_RE.test(text.trim()));
    return {
      global_id: `S${counter}`,
      text,
      section_path: [...sectionPath],
      section_key: sectionKey,
      chapter_key: extra.chapter_key || sectionKey,
      paragraph_id: extra.paragraph_id || "",
      paragraph_index: extra.paragraph_index ?? null,
      time_scope: timeScope,
      time_source: extra.time_source || "unknown",
      time_confidence: extra.time_confidence || "low",
      subject,
      node_type: nodeType,
      is_auditable: isAuditable,
      needs_anchor: needs,
      audit_role: "primary",
      index: 0
    };
  }
  buildSentenceRecords(parsed) {
    const records = [];
    let chapterTitle = "";
    let chapterKey = "front";
    let sectionPath = [];
    let sectionKey = "front";
    let paragraphCounter = 0;
    const subject = parsed.subject;
    let counter = 1;
    let timeCtx = new TimeHierarchy({
      report_period: parsed.report_period,
      document_time: extractTimeFromText(parsed.title) || parsed.report_period
    });
    for (const node of parsed.nodes) {
      if (node.node_type === "heading" && node.heading_kind === "chapter") {
        chapterTitle = node.text;
        chapterKey = node.section_key || `ch_${counter}`;
        sectionPath = [chapterTitle];
        sectionKey = chapterKey;
        timeCtx = timeCtx.onChapter(chapterTitle);
        records.push(
          this.makeRecord(
            counter,
            node.text,
            sectionPath,
            sectionKey,
            timeCtx.chapter_time || timeCtx.document_time || timeCtx.report_period,
            subject,
            "heading", true,
            { chapter_key: chapterKey }
          )
        );
        counter += 1;
        continue;
      }
      if (node.node_type === "heading" && node.heading_kind === "subsection") {
        const subsectionTitle = node.text;
        sectionPath = chapterTitle ? [chapterTitle, subsectionTitle] : [subsectionTitle];
        sectionKey = node.section_key || subsectionKey(node.text);
        timeCtx = timeCtx.onSubsection(subsectionTitle);
        records.push(
          this.makeRecord(
            counter,
            node.text,
            sectionPath,
            sectionKey,
            timeCtx.subsection_time || timeCtx.chapter_time || timeCtx.document_time || timeCtx.report_period,
            subject,
            "heading", true,
            { chapter_key: chapterKey }
          )
        );
        counter += 1;
        continue;
      }
      const sk = node.section_key || sectionKey;
      const sp = sectionPath.length > 0 ? [...sectionPath] : chapterTitle ? [chapterTitle] : ["\u6B63\u6587"];
      const ntype = node.node_type === "figure" || node.node_type === "table" ? node.node_type : "body";
      paragraphCounter += 1;
      const paragraphId = `P${paragraphCounter}`;
      const paragraphIndex = paragraphCounter;
      if (ntype === "figure" || ntype === "table") {
        const [figTime, , figMeta] = timeCtx.resolve("");
        records.push(
          this.makeRecord(
            counter,
            node.text,
            sp,
            sk,
            figTime || timeCtx.report_period,
            subject,
            ntype,
            false,
            {
              chapter_key: chapterKey,
              paragraph_id: paragraphId,
              paragraph_index: paragraphIndex,
              time_source: figMeta.source,
              time_confidence: figMeta.confidence
            }
          )
        );
        counter += 1;
        // 表格行句级可达（T3b 校准）：埋点表/AC 表/字段表是需求文档语义审的关键素材。
        // 逐行拆为可审句（过滤 md 分隔行）；annotate 对表格行定位失败时兜底汇总批注在文档开头。
        if (ntype === "table") {
          const rows = String(node.text)
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => s && s.includes("|") && !/^\|[\s:\-|]*\|?$/.test(s));
          for (const row of rows) {
            const [rowTime] = timeCtx.resolve(row);
            records.push(
              this.makeRecord(
                counter,
                row,
                sp,
                sk,
                rowTime || figTime || timeCtx.report_period,
                subject,
                "table_row",
                true,
                {
                  chapter_key: chapterKey,
                  paragraph_id: paragraphId,
                  paragraph_index: paragraphIndex,
                  time_source: figMeta.source,
                  time_confidence: figMeta.confidence
                }
              )
            );
            counter += 1;
          }
        }
        continue;
      }
      for (const sent of this.splitIntoSentences(node.text)) {
        const [sentTime, nextCtx, meta] = timeCtx.resolve(sent);
        timeCtx = nextCtx;
        records.push(
          this.makeRecord(
            counter,
            sent,
            sp,
            sk,
            sentTime,
            subject,
            "body",
            true,
            {
              chapter_key: chapterKey,
              paragraph_id: paragraphId,
              paragraph_index: paragraphIndex,
              time_source: meta.source,
              time_confidence: meta.confidence
            }
          )
        );
        counter += 1;
      }
    }
    records.forEach((r, i) => {
      r.index = i;
    });
    return records;
  }
  groupByKey(records, keyFn) {
    const groups = /* @__PURE__ */ new Map();
    const order = [];
    for (const r of records) {
      const key = keyFn(r);
      if (!groups.has(key)) {
        groups.set(key, []);
        order.push(key);
      }
      groups.get(key).push(r);
    }
    const ordered = /* @__PURE__ */ new Map();
    for (const k of order) ordered.set(k, groups.get(k));
    return ordered;
  }
  groupBySection(records) {
    return this.groupByKey(records, (r) => r.section_key);
  }
  groupByChapter(records) {
    return this.groupByKey(records, (r) => r.chapter_key || r.section_key);
  }
  resolveUnitMode(totalChars) {
    if (this.config.unit_mode !== "auto") return this.config.unit_mode;
    if (totalChars <= this.config.whole_doc_max_chars) return "whole";
    if (totalChars <= this.config.chapter_mode_max_chars) return "chapter";
    return "section";
  }
  generateContextAwareChunks(records, documentTitle = "") {
    const auditable = records.filter((r) => r.is_auditable);
    const totalChars = auditable.reduce((s, r) => s + r.text.length, 0);
    const mode = this.resolveUnitMode(totalChars);
    if (mode === "whole") {
      return this.chunkWholeDocument(records, documentTitle, this.config);
    }
    const groups =
      mode === "chapter"
        ? this.groupByChapter(records)
        : this.groupBySection(records);
    // 相邻短章合并 pass（chapter 档）：小章与文档相邻章合并，消除超小块并让
    // 相邻章关联单轮可见；section 档暂不启用（>6 万字文档的节块通常不短）。
    const orderedGroups =
      mode === "chapter"
        ? this.mergeAdjacentSmallGroups(groups, this.config)
        : [...groups.entries()].map(([key, groupRecords]) => ({
            key,
            records: groupRecords,
            pathOverride: null,
          }));
    const allChunks = [];
    for (const g of orderedGroups) {
      allChunks.push(
        ...this.chunkGroup(g.records, g.key, documentTitle, this.config, mode, g.pathOverride)
      );
    }
    return allChunks;
  }

  /**
   * 相邻短章合并（块级均衡，阶段四 §6.2）：
   * - 章组可审字符 ≥ small_group_chars（800）→ 独立成组；
   * - < 800 的章与文档相邻章合并，累计达 target_auditable_chars（1500）即封块，
   *   达 merged_group_max_chars（3000）硬上限强制封块；
   * - front 前置组豁免（独立保留，不与正文混）；
   * - 合并仅发生在文档相邻章之间（保语义连续），合并块 section_path 标注合并范围。
   */
  mergeAdjacentSmallGroups(groups, cfg) {
    const SMALL = cfg.small_group_chars ?? 800;
    const MAX = cfg.merged_group_max_chars ?? 3000;
    const TARGET = cfg.target_auditable_chars ?? 1500;
    const entries = [...groups.entries()].map(([key, groupRecords]) => ({
      key,
      records: groupRecords,
      chars: groupRecords
        .filter((r) => r.is_auditable)
        .reduce((s, r) => s + (r.text || "").length, 0),
      title:
        groupRecords.find((r) => r.section_path?.[0])?.section_path?.[0] || key,
    }));
    const out = [];
    let buf = null; // { keys, records, chars, titles }
    const flushBuf = () => {
      if (!buf) return;
      const key =
        buf.keys.length > 1
          ? `${buf.keys[0]}+${buf.keys[buf.keys.length - 1]}`
          : buf.keys[0];
      const pathOverride =
        buf.keys.length > 1 ? [buf.titles.join(" + ")] : null;
      out.push({ key, records: buf.records, pathOverride });
      buf = null;
    };
    for (const g of entries) {
      // front 前置组豁免：先封掉未决缓冲，front 独立成组
      if (String(g.key).startsWith("front")) {
        flushBuf();
        out.push({ key: g.key, records: g.records, pathOverride: null });
        continue;
      }
      if (g.chars >= SMALL) {
        // 大章独立；未决缓冲（前邻短章）归附到本大章组头部——挂靠后继大章，上下文连续，
        // 大章仍按滑窗细分，短章自然融入首子块；pathOverride 强制保持大章章名
        //（防短章在前导致 section_path[0] 取到短章标题）。
        if (buf) {
          g.records = [...buf.records, ...g.records];
          buf = null;
          out.push({ key: g.key, records: g.records, pathOverride: [g.title] });
          continue;
        }
        out.push({ key: g.key, records: g.records, pathOverride: null });
        continue;
      }
      if (!buf) {
        buf = { keys: [g.key], records: [...g.records], chars: g.chars, titles: [g.title] };
      } else {
        buf.keys.push(g.key);
        buf.records.push(...g.records);
        buf.chars += g.chars;
        buf.titles.push(g.title);
      }
      if (buf.chars >= TARGET || buf.chars >= MAX) flushBuf();
    }
    flushBuf();
    return out;
  }
  sectionBoundariesFor(records) {
    const boundaries = [];
    for (const r of records) {
      const key = r.section_key || (r.section_path || []).join(" > ");
      const title =
        (r.section_path || [])[r.section_path.length - 1] || key;
      if (
        !boundaries.length ||
        boundaries[boundaries.length - 1].section_key !== key
      ) {
        boundaries.push({
          section_key: key,
          title,
          start_id: r.global_id,
          end_id: r.global_id,
        });
      } else {
        boundaries[boundaries.length - 1].end_id = r.global_id;
      }
    }
    return boundaries;
  }
  chunkWholeDocument(records, documentTitle, cfg) {
    const auditable = records.filter((r) => r.is_auditable);
    if (!auditable.length) return [];
    const headingRecords = records.filter(
      (r) => !r.is_auditable && r.node_type === "heading"
    );
    const ctx = this.buildSectionContextPrefix(headingRecords, [], cfg, "whole");
    const chunk = {
      chunk_id: "whole-1/1",
      unit_mode: "whole",
      section_path: ["全文"],
      section_key: "whole",
      section_boundaries: this.sectionBoundariesFor(auditable),
      time_scope: auditable[0].time_scope,
      subject: auditable[0].subject,
      document_title: documentTitle,
      context_prefix: ctx.text,
      context_headings: ctx.headings,
      context_previous: ctx.previous,
      context_sentence_ids: [],
      context_truncated: ctx.truncated,
      dropped_fields: ctx.dropped_fields,
      needs_context: auditable
        .filter((r) => r.needs_anchor)
        .map((r) => ({ sentence_id: r.global_id, reason: "anaphora" })),
      auditable_records: auditable.map((r) => ({
        ...r,
        audit_role: "primary",
      })),
      overlap_ids: [],
      auditable_chars: auditable.reduce((s, r) => s + r.text.length, 0),
      context_chars: ctx.text.length,
      subchunk_index: 1,
      subchunk_total: 1,
      parallel_safe: true,
    };
    this.applyPromptBudget(chunk, cfg);
    return [chunk];
  }
  chunkGroup(group, groupKey, documentTitle, cfg, unitMode = "section", pathOverride = null) {
    const auditable = group.filter((r) => r.is_auditable);
    if (!auditable.length) return [];
    const headingRecords = group.filter(
      (r) => !r.is_auditable && r.node_type === "heading"
    );
    // pathOverride：相邻短章合并块的章节路径（标注合并范围，如「第6章… + 第7章…」）
    const sectionPath =
      pathOverride ||
      (unitMode === "chapter"
        ? [auditable[0]?.section_path?.[0] || groupKey]
        : auditable[0]?.section_path ||
          headingRecords[0]?.section_path || [groupKey]);
    const timeScope = auditable[0].time_scope;
    const subject = auditable[0].subject;
    const totalChars = auditable.reduce((s, r) => s + r.text.length, 0);
    if (totalChars <= cfg.target_auditable_chars) {
      const ctx = this.buildSectionContextPrefix(
        headingRecords,
        [],
        cfg,
        unitMode
      );
      const chunk = {
        chunk_id: `${groupKey}-1/1`,
        unit_mode: unitMode,
        section_path: sectionPath,
        section_key: groupKey,
        section_boundaries: this.sectionBoundariesFor(auditable),
        time_scope: timeScope,
        subject,
        document_title: documentTitle,
        context_prefix: ctx.text,
        context_headings: ctx.headings,
        context_previous: ctx.previous,
        context_sentence_ids: [],
        context_truncated: ctx.truncated,
        dropped_fields: ctx.dropped_fields,
        needs_context: auditable
          .filter((r) => r.needs_anchor)
          .map((r) => ({ sentence_id: r.global_id, reason: "anaphora" })),
        auditable_records: auditable.map((r) => ({
          ...r,
          audit_role: "primary",
        })),
        overlap_ids: [],
        auditable_chars: totalChars,
        context_chars: ctx.text.length,
        subchunk_index: 1,
        subchunk_total: 1,
        parallel_safe: true,
      };
      this.applyPromptBudget(chunk, cfg);
      return [chunk];
    }
    const subChunks = this.slidingWindowSubchunks(auditable, cfg);
    const total = subChunks.length;
    const result = [];
    for (let idx = 0; idx < subChunks.length; idx++) {
      const [start, end, overlapIds] = subChunks[idx];
      // Set 化：原实现在 map/filter 内逐元素 includes，整体 O(块数 × 记录数²)
      const overlapSet = new Set(overlapIds);
      const sliceRecords = auditable.slice(start, end).map((r) => ({
        ...r,
        audit_role: overlapSet.has(r.global_id) ? "overlap" : "primary",
      }));
      let anchorCtxIds = [];
      if (sliceRecords[0]?.needs_anchor) {
        anchorCtxIds = this.anchorLookback(
          auditable,
          start,
          cfg.max_anchor_lookback
        );
      }
      const anchorSet = new Set(anchorCtxIds);
      const overlapRecords = auditable.filter((r) => overlapSet.has(r.global_id));
      const anchorRecords = auditable.slice(
        Math.max(0, start - anchorCtxIds.length),
        start
      ).filter((r) => anchorSet.has(r.global_id));
      const ctx = this.buildSectionContextPrefix(
        headingRecords,
        [...overlapRecords, ...anchorRecords],
        cfg,
        unitMode
      );
      const audChars = sliceRecords
        .filter((r) => r.audit_role !== "overlap")
        .reduce((s, r) => s + r.text.length, 0);
      const chunk = {
        chunk_id: `${groupKey}-${idx + 1}/${total}`,
        unit_mode: unitMode,
        section_path: sectionPath,
        section_key: groupKey,
        section_boundaries: this.sectionBoundariesFor(sliceRecords),
        time_scope: timeScope,
        subject,
        document_title: documentTitle,
        context_prefix: ctx.text,
        context_headings: ctx.headings,
        context_previous: ctx.previous,
        context_sentence_ids: [...overlapIds, ...anchorCtxIds],
        context_truncated: ctx.truncated,
        dropped_fields: ctx.dropped_fields,
        needs_context: sliceRecords
          .filter((r) => r.needs_anchor)
          .map((r) => ({ sentence_id: r.global_id, reason: "anaphora" })),
        auditable_records: sliceRecords,
        overlap_ids: overlapIds,
        auditable_chars: audChars,
        context_chars: ctx.text.length,
        subchunk_index: idx + 1,
        subchunk_total: total,
        parallel_safe: true,
      };
      this.applyPromptBudget(chunk, cfg);
      result.push(chunk);
    }
    return result;
  }
  applyPromptBudget(chunk, cfg) {
    const budget =
      chunk.unit_mode === "whole"
        ? cfg.max_total_prompt_chars_whole
        : chunk.unit_mode === "chapter"
          ? cfg.max_total_prompt_chars
          : cfg.max_total_prompt_chars_section;
    const bodyChars = chunk.auditable_records
      .filter((r) => r.audit_role !== "overlap")
      .reduce((s, r) => s + r.text.length, 0);
    const headingText = chunk.context_headings || "";
    const overhead = 200 + headingText.length;
    if (headingText.length + (chunk.context_previous || "").length + bodyChars + 200 <= budget) {
      return;
    }
    const available = Math.max(
      0,
      budget - bodyChars - overhead
    );
    const prevText = (chunk.context_previous || "").slice(-available);
    chunk.context_prefix = [headingText, prevText].filter(Boolean).join(" ");
    chunk.context_previous = prevText;
    chunk.context_chars = chunk.context_prefix.length;
    chunk.context_truncated = true;
    chunk.prompt_truncated = true;
    chunk.dropped_fields = [...(chunk.dropped_fields || []), "previous"];
  }
  slidingWindowSubchunks(auditable, cfg) {
    const n = auditable.length;
    if (!n) return [];
    const totalChars = auditable.reduce(
      (s, r) => s + (r.text || "").length,
      0,
    );
    // 均分滑窗（块级均衡）：块数 = ⌈总量/上限⌉，每块目标 = ⌈总量/块数⌉——
    // 消除贪心滑窗的尾部超小子块（如 1,649 字被切成 1,500+149），块间大小均匀，
    // 每一轮投喂不浪费。上限仍为 max_auditable_chars；重叠与指代延展逻辑不变。
    const maxChars = cfg.max_auditable_chars;
    const chunkCount = Math.max(1, Math.ceil(totalChars / maxChars));
    const perChunk = Math.ceil(totalChars / chunkCount);
    const chunks = [];
    let start = 0;
    while (start < n) {
      let end = start;
      let charCount = 0;
      while (end < n) {
        const nextLen = auditable[end].text.length;
        if (charCount + nextLen > maxChars && end > start)
          break;
        if (charCount >= perChunk && end > start) {
          if (this.shouldExtendForAnaphora(auditable, end)) {
            charCount += nextLen;
            end += 1;
            continue;
          }
          break;
        }
        charCount += nextLen;
        end += 1;
      }
      if (end === start) end = start + 1;
      const overlapIds = [];
      if (chunks.length && end < n) {
        let overlapLen = 0;
        let j = end - 1;
        while (j > start && overlapLen < cfg.overlap_chars) {
          overlapLen += auditable[j].text.length;
          overlapIds.unshift(auditable[j].global_id);
          j -= 1;
        }
      }
      chunks.push([start, end, overlapIds]);
      if (end >= n) break;
      const overlapCount = overlapIds.length;
      let nextStart = end - overlapCount;
      if (nextStart <= start) nextStart = end;
      start = nextStart;
    }
    return chunks;
  }
  shouldExtendForAnaphora(auditable, end) {
    if (end >= auditable.length) return false;
    return ANCHOR_START_RE.test(auditable[end].text.trim());
  }
  anchorLookback(auditable, start, maxLookback) {
    const ids = [];
    for (let j = start - 1; j > Math.max(-1, start - maxLookback - 1); j--) {
      ids.unshift(auditable[j].global_id);
    }
    return ids;
  }
  buildSectionContextPrefix(
    headingRecords,
    extraRecords,
    cfg,
    unitMode = "section"
  ) {
    const headings = [];
    const seen = /* @__PURE__ */ new Set();
    for (const r of headingRecords) {
      if (!seen.has(r.text)) {
        headings.push(r.text);
        seen.add(r.text);
      }
    }
    const previous = [];
    const prevSeen = /* @__PURE__ */ new Set();
    for (const r of extraRecords) {
      if (!prevSeen.has(r.text)) {
        previous.push(r.text);
        prevSeen.add(r.text);
      }
    }
    let prevText = previous.join(" ");
    const prevLimit =
      unitMode === "whole"
        ? cfg.max_total_prompt_chars_whole
        : cfg.max_previous_context_chars;
    let truncated = false;
    if (prevText.length > prevLimit) {
      prevText = prevText.slice(-prevLimit);
      truncated = true;
    }
    const headingText = headings.join(" ");
    return {
      text: [headingText, prevText].filter(Boolean).join(" "),
      headings: headingText,
      previous: prevText,
      truncated,
      dropped_fields: truncated ? ["previous_head"] : [],
    };
  }
  auditCoverage(records, chunks) {
    const auditableIds = new Set(
      records.filter((r) => r.is_auditable).map((r) => r.global_id)
    );
    const covered = /* @__PURE__ */ new Set();
    const oversized = [];
    const sectionKeysPerChunk = [];
    let overlapCount = 0;
    let boundaryFragments = 0;
    let anaphoraBoundaries = 0;
    let contextTruncated = 0;
    let promptTruncated = 0;
    const promptLens = [];
    const timeConfidence = { high: 0, medium: 0, low: 0, unknown: 0 };
    for (const ch of chunks) {
      sectionKeysPerChunk.push(ch.section_key);
      const primary = ch.auditable_records.filter(
        (r) => r.audit_role !== "overlap"
      );
      for (const r of primary) covered.add(r.global_id);
      overlapCount += ch.auditable_records.length - primary.length;
      const limit =
        ch.unit_mode === "whole"
          ? this.config.whole_doc_max_chars
          : this.config.max_auditable_chars;
      if (ch.auditable_chars > limit) {
        oversized.push(ch.chunk_id);
      }
      const first = primary[0];
      if (first) {
        const text = String(first.text || "").trim();
        if (/^[；，、]/.test(text)) boundaryFragments += 1;
        if (ANCHOR_START_RE.test(text)) anaphoraBoundaries += 1;
      }
      if (ch.context_truncated) contextTruncated += 1;
      if (ch.prompt_truncated) promptTruncated += 1;
      promptLens.push(
        (ch.context_prefix?.length || 0) + ch.auditable_chars + 200
      );
    }
    for (const r of records) {
      const key = r.time_confidence || "unknown";
      timeConfidence[key] = (timeConfidence[key] || 0) + 1;
    }
    const missing = [...auditableIds]
      .filter((id) => !covered.has(id))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const avg = (arr) =>
      arr.length ? Math.round(arr.reduce((s, n) => s + n, 0) / arr.length) : 0;
    return {
      total_sentences: records.length,
      auditable_total: auditableIds.size,
      auditable_covered: covered.size,
      missing_ids: missing,
      unit_mode: chunks[0]?.unit_mode || "unknown",
      unit_count: chunks.length,
      chunk_count: chunks.length,
      avg_unit_chars: avg(
        chunks.map((c) => c.auditable_chars)
      ),
      // 用 reduce 代替展开运算符：块数很大时 Math.max(...arr) 会触发栈溢出
      max_unit_chars: chunks.reduce(
        (m, c) => Math.max(m, Number(c.auditable_chars) || 0),
        0
      ),
      no_cross_section_merge:
        new Set(sectionKeysPerChunk).size === sectionKeysPerChunk.length,
      max_auditable_chars_seen: chunks.reduce(
        (m, c) => Math.max(m, Number(c.auditable_chars) || 0),
        0
      ),
      oversized_chunks: oversized,
      all_auditable_covered: missing.length === 0,
      overlap_records: overlapCount,
      has_overlap_duplicates: overlapCount > 0,
      boundary_fragment_count: boundaryFragments,
      anaphora_boundary_count: anaphoraBoundaries,
      context_truncated_count: contextTruncated,
      prompt_truncated_count: promptTruncated,
      prompt_chars_avg: avg(promptLens),
      prompt_chars_max: promptLens.reduce(
        (m, v) => Math.max(m, Number(v) || 0),
        0
      ),
      time_confidence: timeConfidence,
    };
  }
  routeRulesForChunk(chunkText) {
    const text = String(chunkText || "");
    const rules = this.rulesDb || [];
    // 每条规则的关键词预编译为单次扫描的合并正则，避免「规则 × 关键词 × 全文」重复扫
    if (!this._keywordRes || this._keywordResFor !== rules) {
      this._keywordRes = new Map();
      this._keywordResFor = rules;
      for (const rule of rules) {
        const kws = (rule.keywords || []).filter(Boolean).map(String);
        if (!kws.length) continue;
        try {
          const pattern = kws
            .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|");
          this._keywordRes.set(rule.id || rule, new RegExp(pattern));
        } catch {
          // 非法关键词：保留空位，运行时回退逐条 includes
        }
      }
    }
    return rules.filter((rule) => {
      const kws = rule.keywords || [];
      if (!kws.length) return true;
      const re = this._keywordRes.get(rule.id || rule);
      return re ? re.test(text) : kws.some((kw) => text.includes(kw));
    });
  }
  formatMatchedRules(rules) {
    return rules.map((r) => ({
      id: r.id || "",
      category: r.category || "",
      content: r.content || ""
    }));
  }
  serializeChunkDebug(chunk, recordMap, matchedRules) {
    const rules = matchedRules ?? [];
    return {
      chunk_id: chunk.chunk_id,
      unit_mode: chunk.unit_mode || "unknown",
      section_key: chunk.section_key,
      section_path: chunk.section_path,
      section_boundaries: chunk.section_boundaries || [],
      subchunk_index: chunk.subchunk_index,
      subchunk_total: chunk.subchunk_total,
      char_count: chunk.auditable_chars,
      auditable_chars: chunk.auditable_chars,
      context_chars: chunk.context_chars,
      context_truncated: Boolean(chunk.context_truncated),
      prompt_truncated: Boolean(chunk.prompt_truncated),
      dropped_fields: chunk.dropped_fields || [],
      needs_context: chunk.needs_context || [],
      parallel_safe: chunk.parallel_safe !== false,
      document_title: chunk.document_title,
      subject: chunk.subject,
      context_prefix: chunk.context_prefix,
      auditable_sentences: auditableSentences(chunk),
      overlap_sentences: overlapSentences(chunk, recordMap),
      matched_rule_count: rules.length,
      matched_rules: this.formatMatchedRules(rules)
    };
  }
  collectBoundarySamples(records, chunks, limit = 3) {
    const samples = [];
    for (const r of records) {
      if (samples.length >= limit) break; // 样本满即停，免全量空转
      if (!r.needs_anchor) continue;
      const ch = chunks.find(
        (c) => c.auditable_records.some((x) => x.global_id === r.global_id)
      );
      if (ch) {
        samples.push({
          type: "anaphora",
          sentence_id: r.global_id,
          text: r.text,
          chunk_id: ch.chunk_id,
          context_prefix_preview: ch.context_prefix.slice(0, 200)
        });
      }
    }
    for (const ch of chunks) {
      if (samples.length >= limit) break;
      if (ch.subchunk_total > 1) {
        samples.push({
          type: "subchunk_boundary",
          chunk_id: ch.chunk_id,
          section_path: ch.section_path,
          overlap_ids: ch.overlap_ids,
          first_auditable: ch.auditable_records[0]?.global_id || ""
        });
      }
    }
    return samples.slice(0, limit);
  }
  async prepareChunksFromDocx(docxPath) {
    const parsed = await parseDocx(docxPath);
    const records = this.buildSentenceRecords(parsed);
    const chunks = this.generateContextAwareChunks(records, parsed.title);
    const coverage = this.auditCoverage(records, chunks);
    return { parsed, records, chunks, coverage };
  }
  prepareChunksFromText(text, title = "") {
    const nodes = plainTextToNodes(text);
    const parsed = {
      title: title || "\u672A\u547D\u540D\u62A5\u544A",
      report_period: periodFromText(text) || "",
      subject: extractSubjectFromText(text),
      markdown: text,
      nodes,
      source_path: ""
    };
    const records = this.buildSentenceRecords(parsed);
    const chunks = this.generateContextAwareChunks(records, parsed.title);
    const coverage = this.auditCoverage(records, chunks);
    return { parsed, records, chunks, coverage };
  }
}
void PERIOD_RE;
void SUBSECTION_RE;
void extractSubject;
export {
  ANCHOR_START_RE,
  DEFAULT_CHUNK_CONFIG,
  DocumentAuditor,
  SENTENCE_SPLIT_RE,
  TimeHierarchy,
  auditableSentences,
  auditableTextTagged,
  buildContextHeader,
  extractRelativeTime,
  extractSubjectFromText,
  extractTimeFromText,
  fullPromptText,
  overlapSentences,
  periodFromText,
  subsectionKey
};
