/**
 * 需求文档域结构勾稽（req-audit · T3b，已按高保真样本校准）：
 *   BUILTIN_CHK_DUP_1  功能点编号重复（同编号多处不同句子定义）
 *   BUILTIN_CHK_AC_1   存在验收章节但未按功能点编号关联验收标准
 *   BUILTIN_CHK_AC_2   验收标准引用了不存在的功能点编号
 *   BUILTIN_CHK_EVT_1  埋点事件触发时机缺失/占位
 *   BUILTIN_CHK_EVT_2  埋点事件触发时机在正文无对应功能动作
 *
 * 模式门控：
 *   DUP/AC —— 功能点编号体系（FR/FUNC/F-xx，≥3 个）可识别时启用；
 *   EVT   —— 埋点事件命名（event_xxx，≥2 个）可识别时启用；
 * 未命中门控整体跳过并在日志说明，避免无样本支撑的误报。不调模型。
 */
import { hashText, normalizeText } from "../_shared/text_hash.js";

const FUNC_ID_RE = /\b(?:FR|FUNC|F)[-–]?(\d{2,4})\b/g;
const AC_ID_RE = /\bAC[-–]?(\d{2,4})\b/gi;
const EVENT_ID_RE = /\bevent_[a-z_0-9]+\b/gi;
const PLACEHOLDER_RE = /(待确认|待定|TBD|占位|后续补充)/i;

function collectSentences(chunkRecords) {
  const out = [];
  for (const ch of chunkRecords || []) {
    const section = Array.isArray(ch.section_path) ? ch.section_path.join(" > ") : "";
    // 结构勾稽口径：排除附录章节（附录 A/B/C 为说明性内容，不构成正文承诺）
    if (/(附录|appendix)/i.test(section)) continue;
    const sents = Array.isArray(ch.auditable_sentences) ? ch.auditable_sentences : [];
    for (const s of sents) {
      out.push({ id: String(s.id || ""), text: String(s.text || ""), section });
    }
  }
  return out;
}

function mkIssue({ sentence_id, dimension, location, original, reason, rule_id, rule_title, suggestion, section_path, source }) {
  return {
    sentence_id: sentence_id || "",
    dimension,
    severity: "",
    location: location || "",
    original: String(original || "").slice(0, 120),
    reason,
    rule_id,
    rule_title,
    suggestion,
    section_path: section_path || (location ? location.split(" > ") : []),
    source: source || "builtin-req",
  };
}

/**
 * @param {object} parsed parseDocx 结果（含 nodes）
 * @param {object[]} chunkRecords serializeChunkDebug 结果
 * @param {string} profileName 档案名（展示用）
 * @returns {{ issues: object[], enabled: boolean, note: string }}
 */
export function runReqStructuralChecks(parsed, chunkRecords, profileName) {
  const issues = [];
  const sentences = collectSentences(chunkRecords);
  if (!sentences.length) {
    return { issues, enabled: false, note: "无句级文本，跳过" };
  }
  const notes = [];

  // ── 功能点编号扫描（DUP/AC 门控）──
  const isAcRow = (text) => /AC[-–]?\d+/i.test(String(text || ""));
  const funcDefs = new Map(); // FR-xxx -> 首个定义句（非 AC 句）
  const acRows = [];          // AC 表行句
  for (const s of sentences) {
    const isAc = isAcRow(s.text);
    for (const m of s.text.matchAll(FUNC_ID_RE)) {
      const fid = `FR-${m[1]}`;
      if (isAc) continue; // AC 行引用不计入定义集合
      if (!funcDefs.has(fid)) funcDefs.set(fid, s);
    }
    if (isAc) acRows.push(s);
  }
  const funcGate = funcDefs.size >= 3;

  if (funcGate) {
    // ── BUILTIN_CHK_DUP_1：同编号多处"定义"。
    // 口径：定义句 = 归一化后以功能点编号开头的句子（如「FR-101 工单创建：…」）；
    //   表格行（模块总表/AC 表/事件表）、说明段中的引用（「接口契约：FR-101…」）均不计入。
    const byId = new Map();
    for (const s of sentences) {
      const n = normalizeText(s.text);
      const mDef = n.match(/^(FR|FUNC|F)[-–]?(\d{2,4})/i);
      if (!mDef) continue;
      const fid = `FR-${mDef[2]}`;
      if (!byId.has(fid)) byId.set(fid, []);
      byId.get(fid).push({ ...s, nText: n });
    }
    let dupCount = 0;
    for (const [fid, hits] of byId) {
      const texts = new Set(hits.map((h) => h.nText));
      if (texts.size > 1) {
        const first = hits[0];
        dupCount += 1;
        issues.push(
          mkIssue({
            sentence_id: first.id,
            dimension: "一致性勾稽",
            location: first.section,
            original: first.text,
            reason: `功能点编号 ${fid} 有 ${texts.size} 处不同定义（疑似编号冲突或复制残留）`,
            rule_id: "BUILTIN_CHK_DUP_1",
            rule_title: "功能点编号重复",
            suggestion: `核对 ${fid} 的唯一定义处；重复处改为引用或改用新编号`,
            section_path: first.section ? first.section.split(" > ") : [],
          }),
        );
      }
    }
    notes.push(`编号重复 ${dupCount} 处`);

    // ── BUILTIN_CHK_AC_1 / AC_2 ──
    const hasAcSection = (parsed?.nodes || []).some(
      (n) => n.node_type === "heading" && /验收|acceptance/i.test(String(n.text || "")),
    );
    const acLinked = [...funcDefs.values()].some((s) => /验收/.test(s.text)) || acRows.length > 0;
    if (hasAcSection && !acLinked) {
      issues.push(
        mkIssue({
          dimension: "一致性勾稽",
          location: "文档结构",
          original: "验收章节未关联任何功能点编号",
          reason: "存在验收相关章节，但未按功能点编号（FR-xxx）逐条关联验收标准",
          rule_id: "BUILTIN_CHK_AC_1",
          rule_title: "验收标准与功能点编号未关联",
          suggestion: "为验收标准逐条标注对应功能点编号（如 FR-010），保证需求可追溯",
        }),
      );
    }
    if (acRows.length) {
      for (const row of acRows) {
        const refs = [...row.text.matchAll(FUNC_ID_RE)].map((m) => `FR-${m[1]}`);
        const missing = refs.filter((fid) => !funcDefs.has(fid));
        if (missing.length) {
          issues.push(
            mkIssue({
              sentence_id: row.id,
              dimension: "一致性勾稽",
              location: row.section,
              original: row.text,
              reason: `验收标准引用了不存在的功能点编号：${missing.join("、")}`,
              rule_id: "BUILTIN_CHK_AC_2",
              rule_title: "验收标准引用无效功能点",
              suggestion: `核对 ${missing.join("、")} 的编号（拼写错误或已删除功能），改为有效功能点或删除该行`,
              section_path: row.section ? row.section.split(" > ") : [],
            }),
          );
        }
      }
      notes.push(`AC 行 ${acRows.length} 条反向校验完成`);
    } else {
      notes.push("未检测到 AC 编号行（AC_2 跳过）");
    }
  } else {
    notes.push(`未检测到功能点编号体系（仅命中 ${funcDefs.size} 个 FR-xx），DUP/AC 勾稽跳过`);
  }

  // ── 埋点事件扫描（EVT 门控：event_ 命名 ≥2）──
  // 事件行两种形态：md 表行（含 | 分隔）与正文声明行（event_xxx（参数）— 触发时机。）
  const eventRows = []; // {event, timing, sentence}
  const bodySentences = []; // 正文句（供 EVT_2 场景关联）
  for (const s of sentences) {
    const em = s.text.match(EVENT_ID_RE);
    if (!em) {
      bodySentences.push(s);
      continue;
    }
    const event = em[0].toLowerCase();
    let timing = "";
    if (s.text.includes("|")) {
      const parts = s.text.split("|").map((x) => x.trim()).filter(Boolean);
      if (parts.length >= 2) timing = parts[parts.length - 1];
    } else {
      const dash = s.text.split(/—|－|--/).map((x) => x.trim()).filter(Boolean);
      if (dash.length >= 2) timing = dash[dash.length - 1].replace(/[。.]+$/, "");
    }
    eventRows.push({ event, timing, sentence: s });
    bodySentences.push(s);
  }
  if (eventRows.length >= 2) {
    let evt1 = 0;
    let evt2 = 0;
    const seenEvents = new Set();
    for (const { event, timing, sentence } of eventRows) {
      if (seenEvents.has(event)) continue;
      seenEvents.add(event);
      const nTiming = normalizeTrim(timing);
      if (!nTiming || PLACEHOLDER_RE.test(nTiming)) {
        evt1 += 1;
        issues.push(
          mkIssue({
            sentence_id: sentence.id,
            dimension: "数据与埋点",
            location: sentence.section,
            original: sentence.text,
            reason: `埋点事件 ${event} 的触发时机缺失或为占位（${timing || "空"}）`,
            rule_id: "BUILTIN_CHK_EVT_1",
            rule_title: "埋点事件触发时机缺失",
            suggestion: `补充 ${event} 的明确触发时机（用户动作 + 系统状态），并与对应功能点对齐`,
            section_path: sentence.section ? sentence.section.split(" > ") : [],
          }),
        );
        continue;
      }
      // EVT_2：触发时序词宽松匹配（去尾部"时/后/之时"后双向包含）
      const coreTiming = nTiming.replace(/(之时|以后|之后|时|后)$/, "");
      if (coreTiming.length >= 4) {
        const linked = bodySentences.some((s) => {
          if (s.id === sentence.id) return false;
          const ns = normalizeTrim(s.text);
          return ns.includes(coreTiming) || coreTiming.includes(ns) && ns.length >= 6;
        });
        if (!linked) {
          evt2 += 1;
          issues.push(
            mkIssue({
              sentence_id: sentence.id,
              dimension: "数据与埋点",
              location: sentence.section,
              original: sentence.text,
              reason: `埋点事件 ${event} 的触发时机「${timing}」在正文功能描述中无对应动作`,
              rule_id: "BUILTIN_CHK_EVT_2",
              rule_title: "埋点事件无触发场景关联",
              suggestion: `在对应功能描述中写明触发动作（含「${timing}」），或修正触发时机口径`,
              section_path: sentence.section ? sentence.section.split(" > ") : [],
            }),
          );
        }
      }
    }
    notes.push(`埋点事件 ${seenEvents.size} 个 · 触发时机缺失 ${evt1} · 无场景关联 ${evt2}`);
  } else {
    notes.push(`埋点事件命名不足（${eventRows.length} 个 event_xxx），EVT 勾稽跳过`);
  }

  return { issues, enabled: true, note: notes.join(" · ") + `（${profileName}）` };
}

function normalizeTrim(s) {
  return String(s || "").replace(/\s+/g, "").replace(/[｜|]/g, "").trim();
}
void hashText;
