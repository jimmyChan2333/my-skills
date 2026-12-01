/**
 * 修订提案引擎（T8b/T8c · req-audit）：
 *   proposals-add    提案校验落盘（A3 冲突合并 / A4 幅度护栏 / A2 级联传播）→ 提案表 json+xlsx
 *   proposal-apply   人工逐条确认后程序化应用（A1 锚点稳定 / A5 一致性校验 / A6 改后自检）→ 修订稿 + 台账
 *   proposal-rollback 按版本指针回退（历史文件一律保留）
 *
 * 铁律：未经人工确认（accepted）的提案一律不应用；原稿永不修改（所有修改作用于副本）；附件只生成修改清单。
 * docx 手术粒度：段落内文本替换（保留 pPr 与首 run 格式）；表格单元格内 w:p 同样适用。
 * 不调模型。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import {
  ensureDir,
  assertSequentialRevision,
  resolveCurrentManifestPath,
  writeRevisionBundle,
} from "./diff.js";
import { hashText, normalizeText } from "../_shared/text_hash.js";

function writeJson(file, obj) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), "utf-8");
}

function appendLedger(cacheDir, entry) {
  const file = path.join(cacheDir, "修订", "台账.jsonl");
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf-8");
  return file;
}

function readCurrentPointer(cacheDir) {
  const p = path.join(cacheDir, "修订", "当前.json");
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

function writeCurrentPointer(cacheDir, pointer) {
  writeJson(path.join(cacheDir, "修订", "当前.json"), pointer);
}

/** 当前审计版句子索引（供提案校验与级联扫描） */
function loadSentenceIndex(cacheDir) {
  const manifestPath = resolveCurrentManifestPath(cacheDir);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`缺基线清单：${manifestPath}（请先 audit）`);
  }
  const entries = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  const hasText = (entries || []).some(
    (e) => Array.isArray(e.auditable_sentences) && e.auditable_sentences.some((s) => s.text),
  );
  if (!hasText) {
    throw new Error("基线清单缺句子文本（旧版缓存），请先重跑 audit。");
  }
  const byId = new Map();
  const list = [];
  for (const e of entries) {
    for (const s of e.auditable_sentences || []) {
      if (!s.id || !s.text) continue;
      const rec = { id: s.id, text: String(s.text), chunk_id: e.chunk_id || "" };
      if (!byId.has(s.id)) byId.set(s.id, rec);
      list.push(rec);
    }
  }
  return { manifestPath, entries, byId, list };
}

/* ─────────── T8b：提案校验落盘 ─────────── */

function validateProposalLine(obj, at, sentenceById) {
  const errors = [];
  const warnings = [];
  const sid = String(obj.sentence_id || "").trim();
  const issueId = String(obj.issue_id || "").trim();
  const original = String(obj.original ?? "").trim();
  const before = String(obj.before ?? "").trim();
  const after = String(obj.after ?? "").trim();
  if (!issueId) errors.push(`${at}：缺少 issue_id（关联问题号）`);
  if (!sid) errors.push(`${at}：缺少 sentence_id`);
  if (!before) errors.push(`${at}：缺少 before（原文）`);
  if (!after) errors.push(`${at}：缺少 after（改后文本）`);
  if (before && after && normalizeText(before) === normalizeText(after)) {
    errors.push(`${at}：before 与 after 相同（不是修改）`);
  }
  const sent = sentenceById.get(sid);
  if (!sent) {
    errors.push(`${at}：sentence_id "${sid}" 不在当前审计版切块清单（疑似幻觉）`);
  } else {
    const nSent = normalizeText(sent.text);
    if (original && !nSent.includes(normalizeText(original))) {
      errors.push(`${at}：original 与原文不一致（须逐字摘录）@ ${sid}`);
    }
    if (before && !nSent.includes(normalizeText(before))) {
      errors.push(`${at}：before 不在句 ${sid} 原文中（须逐字摘录）`);
    }
  }
  return { errors, warnings, sid, issueId, original, before, after };
}

/** A4 幅度护栏：改后文本与原文长度比失衡 → 重点确认，禁止批量接受 */
function amplitudeGuard(before, after) {
  const lb = normalizeText(before).length || 1;
  const la = normalizeText(after).length;
  const ratio = la / lb;
  if (ratio > 3 || ratio < 1 / 3) {
    return { risk: "重点确认", batch_forbidden: true, ratio: Number(ratio.toFixed(2)) };
  }
  return { risk: "", batch_forbidden: false, ratio: Number(ratio.toFixed(2)) };
}

/** A3 冲突检测与合并：同句提案去重 / 吸收 / 标记冲突 */
function mergeConflicts(proposals) {
  const bySentence = new Map();
  for (const p of proposals) {
    if (!bySentence.has(p.sentence_id)) bySentence.set(p.sentence_id, []);
    bySentence.get(p.sentence_id).push(p);
  }
  const absorbed = new Set();
  for (const [, group] of bySentence) {
    if (group.length < 2) continue;
    for (const p of group) p._nBefore = normalizeText(p.before);
    for (const a of group) {
      for (const b of group) {
        if (a === b || absorbed.has(b.proposal_id) || absorbed.has(a.proposal_id)) continue;
        if (a._nBefore === b._nBefore) {
          if (normalizeText(a.after) === normalizeText(b.after)) {
            absorbed.add(b.proposal_id); // 完全重复 → 去重
            b.merged_into = a.proposal_id;
          } else {
            a.conflict = true;
            b.conflict = true; // 同位置不同改法 → 矛盾，强制人工裁决
          }
        } else if (a._nBefore.includes(b._nBefore) || b._nBefore.includes(a._nBefore)) {
          const longer = a._nBefore.length >= b._nBefore.length ? a : b;
          const shorter = longer === a ? b : a;
          absorbed.add(shorter.proposal_id);
          shorter.merged_into = longer.proposal_id; // 包含关系 → 吸收为一条
        }
      }
    }
    const alive = group.filter((p) => !absorbed.has(p.proposal_id));
    if (alive.length > 1) {
      // 同句仍有多条互不包含的改法 → 全组标冲突
      for (const p of alive) p.conflict = true;
    }
  }
  return proposals.filter((p) => !absorbed.has(p.proposal_id));
}

/** A2 影响传播：termMap 术语/口径改动 → 全文同串出现处生成级联子提案 */
function buildCascades(proposals, sentenceList) {
  const children = [];
  const ownBySentence = new Set(proposals.map((p) => p.sentence_id));
  let seq = proposals.length;
  for (const parent of proposals) {
    if (!parent.termMap || typeof parent.termMap !== "object") continue;
    for (const [term, termAfter] of Object.entries(parent.termMap)) {
      if (!term || !termAfter || term === termAfter) continue;
      for (const s of sentenceList) {
        if (s.id === parent.sentence_id || ownBySentence.has(s.id)) continue;
        if (!s.text.includes(term)) continue;
        const after = s.text.split(term).join(termAfter);
        if (normalizeText(after) === normalizeText(s.text)) continue;
        seq += 1;
        children.push({
          proposal_id: `P_${String(seq).padStart(3, "0")}`,
          issue_id: parent.issue_id,
          sentence_id: s.id,
          original: s.text,
          before: s.text,
          after,
          problem: `级联修改（术语/口径「${term}」→「${termAfter}」）`,
          cascade: true,
          parent_id: parent.proposal_id,
          risk: parent.risk || "",
          conflict: false,
          batch_forbidden: false,
        });
      }
    }
  }
  return children;
}

const PROPOSAL_XLSX_COLUMNS = [
  "提案号", "关联问题", "句ID", "风险", "原文(before)", "问题", "改后(after)", "级联", "冲突", "确认状态", "意见",
];

function proposalsToXlsxFile(proposals, file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("修改提案表");
  ws.columns = PROPOSAL_XLSX_COLUMNS.map((h) => ({ header: h, key: h, width: h === "原文(before)" || h === "改后(after)" ? 46 : 16 }));
  for (const p of proposals) {
    ws.addRow({
      提案号: p.proposal_id,
      关联问题: p.issue_id,
      句ID: p.sentence_id,
      风险: p.risk || (p.batch_forbidden ? "重点确认" : ""),
      "原文(before)": p.before,
      问题: p.problem || "",
      "改后(after)": p.after,
      级联: p.cascade ? `是（母：${p.parent_id}）` : "",
      冲突: p.conflict ? "是（须人工裁决）" : "",
      确认状态: "待确认",
      意见: "",
    });
  }
  return wb.xlsx.writeFile(file);
}

/**
 * WP7（7.4b）：解析 xlsx 人工确认表 → JSON 确认数组（导出便于单测）。
 * 取名为「提案确认」的 sheet，否则第一个表头含"提案号"的 sheet。
 * 确认状态：接受/accepted→accepted；拒绝/rejected→rejected；修改意见/revised→revised；
 * "待确认"或空→未确认（存在未确认即报错，保持"未确认不落盘"铁律）。
 * 意见列作 note；操作人列（若有）作 operator。
 */
export async function parseProposalConfirmXlsx(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  let ws = wb.getWorksheet("提案确认");
  if (!ws) {
    ws = wb.worksheets.find((w) => {
      const headers = [];
      w.getRow(1).eachCell({ includeEmpty: true }, (c) => headers.push(String(c.text || "").trim()));
      return headers.includes("提案号");
    });
  }
  if (!ws) throw new Error(`xlsx 中未找到「提案确认」表（或含"提案号"表头的表）：${file}`);
  const colIdx = {};
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, n) => {
    colIdx[String(cell.text || "").trim()] = n;
  });
  const pidCol = colIdx["提案号"];
  if (!pidCol) throw new Error(`「提案确认」表缺"提案号"列：${file}`);
  const statusCol = colIdx["确认状态"];
  const noteCol = colIdx["意见"];
  const operatorCol = colIdx["操作人"];
  const cellText = (row, n) => (n ? String(row.getCell(n).text || "").trim() : "");
  const confirms = [];
  const unconfirmed = [];
  const unknown = [];
  for (let n = 2; n <= ws.rowCount; n += 1) {
    const row = ws.getRow(n);
    const pid = cellText(row, pidCol);
    if (!pid) continue;
    const status = cellText(row, statusCol);
    const note = cellText(row, noteCol);
    const operator = cellText(row, operatorCol);
    const low = status.toLowerCase();
    if (!status || status === "待确认") {
      unconfirmed.push(pid);
      continue;
    }
    if (status === "接受" || low === "accepted") {
      confirms.push({ proposal_id: pid, action: "accepted", note, operator });
    } else if (status === "拒绝" || low === "rejected") {
      confirms.push({ proposal_id: pid, action: "rejected", note, operator });
    } else if (status === "修改意见" || low === "revised") {
      confirms.push({ proposal_id: pid, action: "revised", note, operator });
    } else {
      unknown.push(`${pid}（"${status}"）`);
    }
  }
  if (unknown.length) {
    throw new Error(`确认状态存在无法识别的值：${unknown.join("、")}（可用：接受 / 拒绝 / 待确认）`);
  }
  if (unconfirmed.length) {
    throw new Error(
      `提案共 ${confirms.length + unconfirmed.length + unknown.length} 条：已确认 ${confirms.length} · 待确认 ${unconfirmed.length}。未确认不落盘，待确认清单：${unconfirmed.join("、")}；请在「提案确认」表逐条填写 接受/拒绝 后重试。`,
    );
  }
  if (!confirms.length) {
    throw new Error(`「提案确认」表中没有确认记录：${file}`);
  }
  return confirms;
}

/**
 * T8b：提案校验落盘。
 * @param {{cacheDir: string, inputs: string[]}} opts
 */
export function addProposals(opts) {
  const cacheDir = path.resolve(opts.cacheDir);
  const { byId, list } = loadSentenceIndex(cacheDir);
  const proposals = [];
  const errors = [];
  const warnings = [];
  let seq = 0;
  for (const input of opts.inputs || []) {
    const file = path.resolve(input);
    if (!fs.existsSync(file)) {
      errors.push(`提案 JSONL 不存在：${file}`);
      continue;
    }
    const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    lines.forEach((line, i) => {
      const t = line.trim();
      if (!t) return;
      const at = `${path.basename(file)} 第 ${i + 1} 行`;
      let obj;
      try {
        obj = JSON.parse(t);
      } catch (err) {
        errors.push(`${at}：JSON 解析失败（${err.message}）`);
        return;
      }
      seq += 1;
      const p = {
        proposal_id: String(obj.proposal_id || `P_${String(seq).padStart(3, "0")}`),
        issue_id: String(obj.issue_id || "").trim(),
        sentence_id: String(obj.sentence_id || "").trim(),
        original: String(obj.original ?? "").trim(),
        problem: String(obj.problem ?? "").trim(),
        before: String(obj.before ?? "").trim(),
        after: String(obj.after ?? "").trim(),
        cascade: obj.cascade === true,
        parent_id: String(obj.parent_id || "").trim(),
        risk: String(obj.risk || "").trim(),
        conflict: false,
        batch_forbidden: false,
        merged_into: "",
        termMap: obj.termMap && typeof obj.termMap === "object" ? obj.termMap : null,
      };
      if (p.cascade && !p.parent_id) {
        warnings.push(`${at}：cascade=true 但缺 parent_id，按独立提案处理`);
        p.cascade = false;
      }
      const { errors: ve, warnings: vw } = validateProposalLine(obj, at, byId);
      errors.push(...ve);
      warnings.push(...vw);
      if (!ve.length) {
        const guard = amplitudeGuard(p.before, p.after);
        p.risk = p.risk || guard.risk;
        p.batch_forbidden = guard.batch_forbidden;
        proposals.push(p);
      }
    });
  }
  if (errors.length) {
    return { ok: false, errors, warnings, proposals: [] };
  }
  if (!proposals.length) {
    return { ok: false, errors: ["JSONL 中没有有效提案"], warnings, proposals: [] };
  }

  const merged = mergeConflicts(proposals);
  const cascades = buildCascades(merged, list);
  const all = [...merged, ...cascades];

  const revRoot = path.join(cacheDir, "修订", "提案");
  ensureDir(revRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonFile = path.join(revRoot, `提案表_${stamp}.json`);
  const xlsxFile = path.join(revRoot, `提案表_${stamp}.xlsx`);
  writeJson(jsonFile, {
    generated_at: new Date().toISOString(),
    count: all.length,
    conflict_count: all.filter((p) => p.conflict).length,
    proposals: all,
  });
  proposalsToXlsxFile(all, xlsxFile);
  writeJson(path.join(revRoot, "最新提案.json"), { file: jsonFile, xlsx: xlsxFile, generated_at: new Date().toISOString() });

  warnings.push(
    `提案 ${all.length} 条（级联 ${cascades.length}，冲突 ${all.filter((p) => p.conflict).length}，重点确认 ${all.filter((p) => p.batch_forbidden).length}）。`,
    "人工逐条确认（接受/给修改意见/拒绝）后，将确认记录写入 确认记录.json 再执行 proposal-apply。",
  );
  for (const w of warnings) console.warn(`! ${w}`);
  return {
    ok: true,
    jsonFile,
    xlsxFile,
    count: all.length,
    cascadeCount: cascades.length,
    conflictCount: all.filter((p) => p.conflict).length,
    proposals: all,
    errors,
    warnings,
  };
}

/* ─────────── T8c：docx 手术（A1/A5）─────────── */

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function xmlUnescape(s) {
  return String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
const PARA_RE = /<w:p\b[^>]*\/>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;

/** 段落原文（w:t 拼接 + 实体反转义；保留原始空白） */
function paraRawText(paraXml) {
  const parts = [];
  for (const m of paraXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
    parts.push(xmlUnescape(m[1]));
  }
  return parts.join("");
}

/** 宽松空白匹配：before 的字符间允许任意空白（docx 断行/多空格容错） */
function flexibleWhitespaceRegex(s) {
  const esc = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(esc.split("").join("\\s*"));
}

/**
 * A1 + A5：段落内顺序替换并整段重建（保留 pPr/首 run 格式/段尾标记）。
 * 段落数量不变 → 不存在跨段锚点漂移；段内多提案按出现位置顺序替换。
 */
function applyReplacementsToParagraphXml(paraXml, reps) {
  let text = paraRawText(paraXml);
  const applied = [];
  for (const rep of reps) {
    let idx = text.indexOf(rep.find);
    if (idx < 0) {
      const m = text.match(flexibleWhitespaceRegex(rep.find));
      if (m) idx = m.index;
    }
    if (idx < 0) return { ok: false, applied, reason: `未能定位：${rep.find.slice(0, 40)}…` };
    text = text.slice(0, idx) + rep.after + text.slice(idx + rep.find.length);
    applied.push(rep);
  }
  const openMatch = paraXml.match(/^<w:p\b[^>]*>/);
  if (!openMatch) return { ok: false, applied, reason: "段落开标签异常" };
  const firstRunIdx = paraXml.search(/<w:r\b/);
  if (firstRunIdx < 0) return { ok: false, applied, reason: "段落无 run" };
  const prefix = paraXml.slice(0, firstRunIdx);
  const lastRunEnd = paraXml.lastIndexOf("</w:r>");
  const suffix = lastRunEnd >= 0 ? paraXml.slice(lastRunEnd + "</w:r>".length) : "</w:p>";
  const firstRun = paraXml.slice(firstRunIdx).match(/<w:r\b[\s\S]*?<\/w:r>/);
  const rPrMatch = firstRun ? firstRun[0].match(/<w:rPr>[\s\S]*?<\/w:rPr>/) : null;
  const rPr = rPrMatch ? rPrMatch[0] : "";
  const newPara = `${prefix}<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>${suffix}`;
  // A5：重建后回读校验
  const check = paraRawText(newPara);
  const ok = reps.every((r) => normalizeText(check).includes(normalizeText(r.after)));
  return { ok, newPara, applied, reason: ok ? "" : "重建校验失败" };
}

/* ─────────── T8c：提案应用 ─────────── */

/**
 * T8c：应用已确认提案 → 修订稿 + 台账 + 改后自检。
 * @param {{cacheDir: string, confirmFile: string, docx?: string, proposalsFile?: string,
 *          revision?: string, operator?: string}} opts
 */
export async function applyProposals(opts) {
  const cacheDir = path.resolve(opts.cacheDir);
  const pointer = readCurrentPointer(cacheDir);
  const proposalsFile = opts.proposalsFile || path.join(cacheDir, "修订", "提案", "最新提案.json");
  if (!fs.existsSync(proposalsFile)) {
    throw new Error(`未找到提案表：${proposalsFile}（先执行 proposals-add）`);
  }
  let proposalDoc = JSON.parse(fs.readFileSync(proposalsFile, "utf-8"));
  // 最新提案.json 是指针（{file, xlsx}）——指向真实提案表时二次读取
  if (proposalDoc?.file && !Array.isArray(proposalDoc.proposals)) {
    proposalDoc = JSON.parse(fs.readFileSync(proposalDoc.file, "utf-8"));
  }
  const byId = new Map((proposalDoc.proposals || []).map((p) => [p.proposal_id, p]));

  if (!fs.existsSync(opts.confirmFile)) {
    throw new Error(`确认记录不存在：${opts.confirmFile}`);
  }
  const confirms = JSON.parse(fs.readFileSync(opts.confirmFile, "utf-8"));
  if (!Array.isArray(confirms)) throw new Error("确认记录须为 JSON 数组");

  const accepted = [];
  const rejected = [];
  for (const c of confirms) {
    const p = byId.get(String(c.proposal_id || ""));
    if (!p) {
      console.warn(`! 确认记录指向未知提案 ${c.proposal_id}，跳过`);
      continue;
    }
    const action = String(c.action || "").trim();
    if (action === "accepted") {
      if (p.conflict) {
        throw new Error(
          `提案 ${p.proposal_id} 为冲突提案（同句存在互斥改法），禁止接受；请先在提案表裁决后重新生成提案。`,
        );
      }
      accepted.push({ ...p, note: String(c.note || ""), operator: String(c.operator || opts.operator || "") });
    } else if (action === "rejected") {
      rejected.push({ ...p, note: String(c.note || ""), operator: String(c.operator || opts.operator || "") });
    } else if (action === "revised") {
      throw new Error(
        `提案 ${p.proposal_id} 的确认动作是 revised（修改意见）——请先按意见重新生成提案并再次确认，再执行 apply。`,
      );
    } else {
      throw new Error(`未知确认动作 "${action}"（须为 accepted|rejected|revised）`);
    }
  }
  if (!accepted.length) {
    throw new Error("没有 accepted 提案，未应用任何修改。");
  }
  // 级联子提案默认随母：母 accepted → 未被显式拒绝的子提案一并应用；被拒子跳过
  const acceptedIds = new Set(accepted.map((p) => p.proposal_id));
  const rejectedIds = new Set(rejected.map((p) => p.proposal_id));
  const appliedSet = [];
  for (const p of proposalDoc.proposals || []) {
    if (p.conflict) continue;
    if (rejectedIds.has(p.proposal_id)) continue;
    if (acceptedIds.has(p.proposal_id)) {
      appliedSet.push(p);
      continue;
    }
    if (p.cascade && acceptedIds.has(p.parent_id)) appliedSet.push(p);
  }

  const docxPath = opts.docx
    ? path.resolve(opts.docx)
    : pointer?.docx || (() => {
        const data = JSON.parse(fs.readFileSync(path.join(cacheDir, "报告数据.json"), "utf-8"));
        return data.source_file;
      })();
  if (!docxPath || !fs.existsSync(docxPath)) {
    throw new Error(`原稿 docx 不存在：${docxPath}（用 --input-docx 显式指定待改版本）`);
  }

  // —— docx 手术：段落定位 → 段内顺序替换（A1）→ 重建 ——
  const zip = await JSZip.loadAsync(fs.readFileSync(docxPath));
  const docXml = await zip.file("word/document.xml").async("string");
  const paras = [...docXml.matchAll(PARA_RE)].map((m) => ({ xml: m[0], start: m.index }));
  const nParaText = paras.map((p) => normalizeText(paraRawText(p.xml)));
  const repByPara = new Map();
  const unlocated = [];
  for (const p of appliedSet) {
    const nBefore = normalizeText(p.before);
    if (!nBefore) continue;
    let best = -1;
    for (let i = 0; i < paras.length; i++) {
      if (!nParaText[i]) continue;
      if (nParaText[i] === nBefore) { best = i; break; } // 整句成段：最精确
    }
    if (best < 0) {
      for (let i = 0; i < paras.length; i++) {
        if (nParaText[i] && nParaText[i].includes(nBefore)) {
          if (best < 0 || nParaText[i].length < nParaText[best].length) best = i; // 最小包含段
        }
      }
    }
    if (best < 0) {
      unlocated.push(p);
      continue;
    }
    if (!repByPara.has(best)) repByPara.set(best, []);
    repByPara.get(best).push({ find: p.before, after: p.after, proposal: p });
  }

  const revision = assertSequentialRevision(cacheDir, opts.revision);
  const applied = [];
  const failed = [];
  for (const [paraIdx, reps] of repByPara) {
    reps.sort((a, b) => paras[paraIdx].xml.indexOf(a.find) - paras[paraIdx].xml.indexOf(b.find));
    const res = applyReplacementsToParagraphXml(paras[paraIdx].xml, reps);
    if (res.ok) {
      paras[paraIdx].xml = res.newPara;
      applied.push(...res.applied.map((r) => ({ rep: r, proposal: r.proposal })));
    } else {
      failed.push(...reps.map((r) => ({ rep: r, reason: res.reason })));
    }
  }
  const newDocXml = docXml.replace(PARA_RE, () => paras.shift()?.xml ?? "");

  // —— 写修订稿副本（原稿永不修改）——
  zip.file("word/document.xml", newDocXml);
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const revDir = ensureDir(path.join(cacheDir, "修订", revision));
  const outDocx = path.join(revDir, `修订稿_${revision}.docx`);
  fs.writeFileSync(outDocx, buf);

  // —— A6 改后自检：对修订稿重切块，产出变更块清单供 reaudit ——
  const bundle = await writeRevisionBundle({
    cacheDir,
    revision,
    inputDocx: outDocx,
    baselineManifestEntries: null,
    profileSlug: null,
  });

  // —— 受影响问题 → pending_fix（程序只标记；fixed 由 issues-confirm 人工终审）——
  const dataPath = path.join(cacheDir, "报告数据.json");
  const report = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
  let pendingCount = 0;
  for (const issue of report.issues || []) {
    if (!issue.status) issue.status = "open";
    if (!issue.review_round) issue.review_round = 1;
    const h = hashText(issue.original || "");
    const hit = applied.find((a) => {
      const hb = hashText(a.rep.find);
      const na = normalizeText(issue.original || "");
      return hb === h || (na && (na.includes(normalizeText(a.rep.find)) || normalizeText(a.rep.find).includes(na)));
    });
    if (hit && (issue.status === "open" || issue.status === "persist")) {
      issue.status = "pending_fix";
      issue.review_round = Number(revision.replace(/^v/, "")) || 1;
      issue.pending_note = `修订应用（提案 ${hit.proposal.proposal_id}）`;
      pendingCount += 1;
    }
  }
  writeJson(dataPath, report);

  // —— 台账（全版本留痕，只增不删）——
  const appliedIds = new Set(applied.map((a) => a.proposal.proposal_id));
  const at = new Date().toISOString();
  for (const p of (proposalDoc.proposals || [])) {
    const c = confirms.find((x) => String(x.proposal_id) === p.proposal_id);
    const isChild = p.cascade && acceptedIds.has(p.parent_id);
    const action = !c
      ? isChild && appliedIds.has(p.proposal_id)
        ? "applied"
        : "unconfirmed"
      : appliedIds.has(p.proposal_id)
        ? "applied"
        : String(c.action);
    appendLedger(cacheDir, {
      version: revision,
      proposal_id: p.proposal_id,
      issue_id: p.issue_id,
      action,
      operator: String(c?.operator || opts.operator || ""),
      note: String(c?.note || ""),
      applied_at: appliedIds.has(p.proposal_id) ? at : "",
      before_hash: hashText(p.before),
      after_hash: hashText(p.after),
    });
  }
  appendLedger(cacheDir, {
    summary: true,
    version: revision,
    applied: applied.length,
    unlocated: unlocated.length,
    failed: failed.length,
    rejected: rejected.length,
    pending_fix: pendingCount,
    operator: String(opts.operator || ""),
    at,
  });

  // —— 当前版本指针 ——
  writeCurrentPointer(cacheDir, {
    version: revision,
    docx: outDocx,
    manifest: path.join(revDir, "chunk_manifest.json"),
    delta: bundle.deltaPath,
    applied_at: at,
  });

  if (unlocated.length) {
    for (const p of unlocated) {
      console.warn(`! 未能定位（记台账，未应用）：${p.proposal_id} · before=${p.before.slice(0, 40)}…`);
    }
  }
  for (const f of failed) {
    console.warn(`! 应用失败（记台账）：${f.rep.proposal.proposal_id} · ${f.reason}`);
  }

  console.info(
    `修订稿 ${revision} → ${outDocx}`,
  );
  return {
    revision,
    outDocx,
    appliedCount: applied.length,
    unlocatedCount: unlocated.length,
    failedCount: failed.length,
    rejectedCount: rejected.length,
    pendingFixCount: pendingCount,
    changedCount: bundle.changedCount,
    deltaPath: bundle.deltaPath,
    ledgerFile: path.join(cacheDir, "修订", "台账.jsonl"),
  };
}

/**
 * 回滚：将当前版本指针回退至指定版次（历史文件一律保留，不删除任何数据）。
 * 说明：报告数据.json 的 issue 状态不随回滚自动反转——需要以回退后的修订稿为新基线时，
 * 显式对其重跑 audit（新缓存）或 reaudit；本命令只切换"当前基线"指针并记录台账。
 */
export function rollbackProposals(opts) {
  const cacheDir = path.resolve(opts.cacheDir);
  const to = String(opts.to || "").trim();
  const revDir = path.join(cacheDir, "修订", to);
  const docx = path.join(revDir, `修订稿_${to}.docx`);
  const manifest = path.join(revDir, "chunk_manifest.json");
  if (!fs.existsSync(manifest)) {
    throw new Error(`回退目标不存在：${revDir}（检查 --to 版次）`);
  }
  const at = new Date().toISOString();
  writeCurrentPointer(cacheDir, {
    version: to,
    docx: fs.existsSync(docx) ? docx : "",
    manifest,
    delta: path.join(revDir, "变更块清单.json"),
    rolled_back_at: at,
    note: String(opts.note || ""),
  });
  appendLedger(cacheDir, { summary: true, action: "rollback", to, operator: String(opts.operator || ""), at });
  return { to, manifest, docx };
}
