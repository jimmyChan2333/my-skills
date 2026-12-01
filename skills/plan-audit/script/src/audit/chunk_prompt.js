/** 将切块格式化为供 Cursor Skill 大模型续审的文本 */
function timeSourceLabel(source) {
  return {
    explicit: "显式",
    relative: "相对",
    inherited: "继承",
    unknown: "未知",
  }[source] || "未知";
}

function renderParagraphBlocks(chunk) {
  const sentences = (chunk.auditable_sentences || []).filter(
    (s) => (s.audit_role || "primary") !== "overlap",
  );
  const groups = new Map();
  for (const s of sentences) {
    const key = s.paragraph_id || s.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const lines = [];
  let lastSection = "";
  for (const [pid, group] of groups) {
    const first = group[0];
    const sectionPath = first.section_path || [];
    const sectionTitle = sectionPath[sectionPath.length - 1] || "";
    if (sectionTitle && sectionTitle !== lastSection) {
      lines.push(`【${sectionTitle}】`);
      lastSection = sectionTitle;
    }
    const text = group
      .map((s) => {
        const time = s.time_scope ? `｜时间:${s.time_scope}` : "";
        return `${s.text}（${s.id}${time}｜依据:${timeSourceLabel(s.time_source)}）`;
      })
      .join("");
    lines.push(`【${pid}】${text}`);
  }
  return lines.join("\n");
}

export function buildChunkPromptText(chunk) {
  const lines = [
    `【文档】${chunk.document_title || ""}`,
    `【主体】${chunk.subject || ""}`,
    `【章节】${(chunk.section_path || []).join(" > ")}`,
    `【块ID】${chunk.chunk_id || ""}`,
    `【审查单元】${chunk.unit_mode || "section"} ${chunk.subchunk_index}/${chunk.subchunk_total}`,
  ];
  if (chunk.section_boundaries?.length) {
    lines.push(
      `【本节结构】${chunk.section_boundaries.map((b) => b.title).join(" > ")}`,
    );
  }
  if (chunk.context_prefix) {
    lines.push("", "【上文语境 · 只读】", chunk.context_prefix);
  }
  if (chunk.overlap_sentences?.length) {
    lines.push("", "【重叠句 · 只读】");
    for (const sent of chunk.overlap_sentences) {
      lines.push(
        `[${sent.id}][时间:${sent.time_scope || ""}]${sent.text}`,
      );
    }
  }
  lines.push("", "【待审正文 · 可审计】");
  lines.push(renderParagraphBlocks(chunk));
  lines.push(
    "",
    "【审查纪律 · 硬约束】",
    "仅报告有把握、能回链到上述句级编号的问题；每条必须携带真实存在的 sentence_id。",
    "正文无对应问题时返回空结果，禁止凑数、禁止泛泛而谈、禁止编造句级编号。",
  );
  return lines.join("\n");
}
