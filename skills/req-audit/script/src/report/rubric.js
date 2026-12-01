/**
 * 评分卡（T12）：PRD 八维质量评分 + 总评（档位口径沿用 bmad-prd）。
 * 判定规则（确定性启发式，状态感知）：
 *   broken  = 该维度存在未解决的"严重"问题（open/persist/pending_fix）
 *   thin    = 该维度存在未解决的"一般"问题
 *   adequate= 该维度问题均已 fixed/waived（修复或豁免后的残余风险）
 *   strong  = 该维度从未发现问题
 * 总评（中文档位）：不合格（broken≥1）> 中等（thin≥2）> 良好（thin==1 或仅 adequate）> 优秀（全部 strong）。
 * verdict 字段为内部代码（strong/adequate/thin/broken），展示层统一映射中文（强/充分/薄弱/缺失）。
 * 呈现口径：评分卡不再产出独立文件，由 report --rubric 内嵌 docx 开篇「质量评分卡」节（前置位，见 audit_report.js）。
 */
import { REQ_REPORT_DIMENSIONS } from "../rules/dimensions.js";

const ACTIVE_STATUSES = new Set(["open", "persist", "pending_fix"]);

function dimOf(issue) {
  // 兼容：normalizeDimension 可能已把维度归一；这里直接读 issue.dimension
  const d = String(issue?.dimension || "").trim();
  return REQ_REPORT_DIMENSIONS.includes(d) ? d : d || "未归类";
}

/** 计算八维 verdict 与总体档位 */
export function computeRubric(report) {
  const dims = REQ_REPORT_DIMENSIONS.map((name) => ({
    name,
    verdict: "strong",
    activeSevere: 0,
    activeNormal: 0,
    resolved: 0,
    waived: 0,
    samples: [],
  }));
  const byName = new Map(dims.map((d) => [d.name, d]));
  for (const it of report.issues || []) {
    const name = dimOf(it);
    const d = byName.get(name);
    if (!d) continue;
    const status = String(it.status || "open");
    const sev = it.severity === "严重" ? "严重" : it.severity === "一般" ? "一般" : "未标注";
    if (ACTIVE_STATUSES.has(status)) {
      if (sev === "严重") d.activeSevere += 1;
      else d.activeNormal += 1;
      if (d.samples.length < 2) {
        d.samples.push({
          rule_id: it.rule_id,
          severity: sev,
          status,
          original: String(it.original || "").slice(0, 60),
        });
      }
    } else if (status === "fixed" || status === "pending_fix" ? status === "fixed" : false) {
      d.resolved += 1;
    } else if (status === "waived") {
      d.waived += 1;
    }
  }
  for (const d of dims) {
    if (d.activeSevere > 0) d.verdict = "broken";
    else if (d.activeNormal > 0) d.verdict = "thin";
    else if (d.resolved + d.waived > 0) d.verdict = "adequate";
    else d.verdict = "strong";
  }
  const thinCount = dims.filter((d) => d.verdict === "thin").length;
  const brokenCount = dims.filter((d) => d.verdict === "broken").length;
  const adequateCount = dims.filter((d) => d.verdict === "adequate").length;
  let overall;
  let overallText;
  if (brokenCount > 0) {
    overall = "不合格";
    overallText = "不合格 · 存在缺失维度，建议打回重写相应章节";
  } else if (thinCount >= 2) {
    overall = "中等";
    overallText = "中等 · 多个维度薄弱，建议按维度补齐后再进评审";
  } else if (thinCount === 1) {
    overall = "良好";
    overallText = "良好 · 单一维度薄弱，补齐后可达优秀";
  } else if (adequateCount > 0) {
    overall = "良好";
    overallText = "良好 · 问题均已修复或豁免（注意豁免项残余风险）";
  } else {
    overall = "优秀";
    overallText = "优秀 · 八维全部强";
  }
  return { dims, overall, overallText, thinCount, brokenCount, adequateCount };
}
