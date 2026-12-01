/**
 * 评审会简报（T13 · 会议操作手册，docx 交付）：
 * 报告 = 判决书（完整判决据，作者与全体评审审前细读）；
 * 简报 = 会议操作手册（主持人会中手持，推动 60 分钟把结论议出来）。
 * 版式复用审核报告的 docx 工具集（buildDocxBuffer/heading/table），单文件同版次覆盖写。
 * 差异化纪律：**不抄报告**——不复制问题描述长文；角色表中「AI 修改建议」= 报告"修改要求"
 * （suggestion 全文，会上逐条表态），「人工审核建议」为空白列供会上填写。
 * 角色归属按规则 ID 静态映射（研发/测试/设计/运营数据/产品负责人）。不调模型。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "../audit/diff.js";
import {
  orderIssuesLikeReport,
  buildDocxBuffer,
  pText,
  emptyPara,
  sectionHeading,
  subHeading,
  kvTable,
  ACCENT,
  MUTED,
  LINE as LINE_COLOR,
  SEVERITY_COLOR,
} from "./audit_report.js";

/** 规则 ID → 评审角色（3xx / 4xx 显式映射；未命中 → 产品负责人） */
const RULE_OWNER = {
  // 完整性
  SKEL_301: "产品负责人", SKEL_302: "产品负责人", SKEL_303: "产品负责人",
  SKEL_304: "产品负责人", SKEL_305: "测试", SKEL_306: "运营/数据",
  // 目标与价值
  GOAL_307: "运营/数据", GOAL_308: "运营/数据", GOAL_309: "产品负责人", GOAL_310: "设计",
  // 功能与流程
  FUNC_311: "研发", FUNC_312: "研发", FUNC_313: "研发", FUNC_314: "研发",
  FUNC_315: "测试", FUNC_316: "设计",
  // 异常与边界
  EDGE_317: "设计", EDGE_318: "设计", EDGE_319: "测试", EDGE_320: "研发",
  EDGE_321: "研发", EDGE_322: "研发", EDGE_323: "研发", EDGE_324: "研发",
  // 数据与埋点
  DATA_325: "运营/数据", DATA_326: "运营/数据", DATA_327: "运营/数据",
  DATA_328: "运营/数据", DATA_329: "运营/数据",
  // 可执行性与验收
  EXEC_330: "测试", EXEC_331: "测试", EXEC_332: "研发", EXEC_333: "测试",
  EXEC_334: "研发", EXEC_335: "运营/数据",
  // 一致性勾稽
  CHK_336: "测试", CHK_337: "运营/数据", CHK_338: "设计",
  // 语言文字与反模式
  LANG_339: "设计", LANG_340: "产品负责人", LANG_341: "产品负责人", LANG_342: "设计",
  // Agent 域（4xx）
  GOAL_401: "产品负责人", GOAL_402: "运营/数据",
  FUNC_403: "产品负责人", FUNC_404: "研发", FUNC_405: "研发", FUNC_406: "设计",
  EDGE_407: "研发", EDGE_408: "测试", EDGE_409: "研发", EDGE_410: "研发",
  DATA_411: "测试", DATA_412: "运营/数据",
  EXEC_413: "产品负责人", EXEC_414: "运营/数据", DATA_415: "运营/数据",
};

const ROLES = ["研发", "测试", "设计", "运营/数据", "产品负责人"];

function ownerOf(issue) {
  const rid = String(issue.rule_id || "");
  if (RULE_OWNER[rid]) return RULE_OWNER[rid];
  if (/^BUILTIN_/.test(rid)) {
    if (rid.startsWith("BUILTIN_CHK_")) return "测试";
    if (rid.startsWith("BUILTIN_SKEL_") || rid.startsWith("BUILTIN_STRUCT_")) return "产品负责人";
    return "设计";
  }
  return "产品负责人";
}

/** 位置摘要：location 优先（前两段），无则句号 */
function locOf(issue) {
  if (issue.location) return String(issue.location).split(" · ").slice(0, 2).join(" · ");
  return issue.sentence_id ? `句 ${issue.sentence_id}` : "—";
}

/** 结论三态（与报告概要同一启发式口径） */
function verdictOf(issues) {
  const severe = issues.filter((i) => i.severity === "严重").length;
  if (severe > 0) return `不通过（存在 ${severe} 条未解决严重问题）`;
  if (issues.length === 0) return "通过（未发现未解决问题）";
  return `有条件通过（${issues.length} 条一般问题待补齐期限）`;
}

/** 通用多列表格：headers [{t,w,align}]；rows 单元格 string 或 {text,bold,color,fill} */
function gridTable(headers, rows) {
  const head = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${headers
    .map(
      (h) =>
        `<w:tc><w:tcPr><w:tcW w:w="${h.w}" w:type="dxa"/><w:shd w:val="clear" w:fill="${ACCENT}"/></w:tcPr>${pText(
          h.t,
          { bold: true, size: 18, color: "FFFFFF", font: "微软雅黑" },
          { after: 40, before: 40, align: h.align || "center" },
        )}</w:tc>`,
    )
    .join("")}</w:tr>`;
  const body = rows
    .map((cells, i) => {
      const fill = i % 2 ? "FFFFFF" : "FCFCFD";
      return `<w:tr>${cells
        .map((c, j) => {
          const o = typeof c === "string" ? { text: c } : c;
          const h = headers[j];
          return `<w:tc><w:tcPr><w:tcW w:w="${h.w}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="${o.fill || fill}"/></w:tcPr>${pText(
            String(o.text ?? ""),
            { bold: !!o.bold, size: 19, color: o.color || "1D2939", font: o.font || "宋体" },
            { after: 40, before: 40, align: h.align || "left", line: 300 },
          )}</w:tc>`;
        })
        .join("")}</w:tr>`;
    })
    .join("");
  return `<w:tbl>
  <w:tblPr>
    <w:tblW w:w="5000" w:type="pct"/>
    <w:tblLayout w:type="fixed"/>
    <w:tblBorders>
      <w:top w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
      <w:left w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
      <w:bottom w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
      <w:right w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
      <w:insideH w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
      <w:insideV w:val="single" w:sz="4" w:color="${LINE_COLOR}"/>
    </w:tblBorders>
  </w:tblPr>
  <w:tblGrid>${headers.map((h) => `<w:gridCol w:w="${h.w}"/>`).join("")}</w:tblGrid>
  ${head}${body}
</w:tbl>`;
}

/** 提示框：浅蓝底单格 + 左色条 */
function noteBox(text) {
  return `<w:tbl>
  <w:tblPr>
    <w:tblW w:w="5000" w:type="pct"/>
    <w:tblBorders>
      <w:top w:val="single" w:sz="8" w:color="2E5EAA"/>
      <w:left w:val="single" w:sz="24" w:color="2E5EAA"/>
      <w:bottom w:val="single" w:sz="8" w:color="2E5EAA"/>
      <w:right w:val="single" w:sz="8" w:color="2E5EAA"/>
      <w:insideH w:val="nil"/><w:insideV w:val="nil"/>
    </w:tblBorders>
    <w:tblCellMar>
      <w:top w:w="110"/><w:left w:w="150"/><w:bottom w:w="110"/><w:right w:w="150"/>
    </w:tblCellMar>
  </w:tblPr>
  <w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>
  <w:tr>
    <w:tc>
      <w:tcPr><w:tcW w:w="5000" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="E4EBF7"/></w:tcPr>
      ${pText(text, { size: 19, color: "274B84", font: "宋体" }, { after: 20, line: 320 })}
    </w:tc>
  </w:tr>
</w:tbl>`;
}

/**
 * 生成评审会简报（docx，会议操作手册）。
 * @param {{outDir: string, revision?: string|null}} opts
 */
export async function writeBriefingDocx(report, outDir, opts = {}) {
  ensureDir(outDir);
  const active = (report.issues || []).filter((it) =>
    ["open", "persist", "pending_fix"].includes(String(it.status || "open")),
  );
  const pending = active.filter((i) => String(i.status || "open") === "pending_fix");
  const severe = active.filter((i) => i.severity === "严重");
  const severeN = severe.length;
  const normalN = active.length - severeN;

  // 报告条目编号基准与终稿一致（语义在前、排版分组在后）
  const ordered = orderIssuesLikeReport(report.issues || []);
  const numOf = new Map(ordered.map((it, i) => [it, i + 1]));

  const byRole = new Map(ROLES.map((r) => [r, []]));
  for (const it of active) byRole.get(ownerOf(it)).push(it);

  const suffix = opts.revision ? `_${opts.revision}` : "";
  const file = path.join(outDir, `评审会简报${suffix}.docx`);
  const title = report.document_title || report.subject || "（未命名）";
  const revLabel = opts.revision || "初审";
  const reportName = `审核报告${suffix || ""}.docx`;

  const parts = [];

  // 标题块
  parts.push(
    pText("评审会简报（会议操作手册）", {
      bold: true,
      size: 40,
      color: ACCENT,
      font: "黑体",
      eastAsia: "黑体",
    }, { align: "center", after: 80, before: 200, line: 400 }),
  );
  parts.push(pText(title, { size: 22, color: MUTED, font: "微软雅黑", eastAsia: "微软雅黑" }, { align: "center", after: 40 }));
  parts.push(
    pText(
      `版次：${revLabel}　·　未解决 ${active.length} 条（严重 ${severeN} · 待人工确认 ${pending.length}）`,
      { size: 18, color: MUTED, font: "微软雅黑" },
      { align: "center", after: 200, borderBottom: ACCENT },
    ),
  );

  // 配合说明
  parts.push(
    noteBox(
      `本手册配合《${reportName}》使用：只做会议导航与决策推动——每条问题以「报告第 N 条」指回报告（编号与报告完全一致），细节请在报告中查阅，本页不重复报告内容。`,
    ),
  );
  parts.push(emptyPara(120));

  // ① 一行速览
  parts.push(sectionHeading("① 一行速览"));
  parts.push(
    kvTable([
      ["审查结论", `${verdictOf(active)}（程序启发式，最终以评审会为准）`],
      ...(report.rubric
        ? [["质量总评", `${report.rubric.overall} · ${report.rubric.overallText}（判定见报告开篇质量评分卡）`]]
        : []),
      [
        "争议焦点",
        `${severeN ? `${severeN} 条严重问题必须当场表态` : "无严重问题"}；另有 ${normalN} 条一般问题默认按报告建议限期整改，除非当场改判「不改」`,
      ],
    ]),
  );
  // WP3 固定提示：本会职责边界（裁决 vs 修复认定）
  parts.push(
    pText(
      "本会只做裁决；“已修复”以复查终审为准。",
      { bold: true, size: 19, color: ACCENT, font: "微软雅黑" },
      { before: 80, after: 60, line: 320 },
    ),
  );
  parts.push(emptyPara(120));

  // ② 各角色逐条表态
  parts.push(sectionHeading("② 各角色逐条表态（AI 修改建议 + 人工审核建议）"));
  parts.push(
    pText(
      "「AI 修改建议」= 报告对应条目的修改要求全文；「人工审核建议」会上逐条填写（要改 / 不改（附理由）/ 待定（责任人+期限）），会后随本页归档。",
      { size: 18, color: MUTED, font: "微软雅黑" },
      { after: 120 },
    ),
  );
  for (const role of ROLES) {
    const list = byRole.get(role) || [];
    const roleSevere = list.filter((i) => i.severity === "严重").length;
    parts.push(subHeading(`${role}（${list.length} 条${roleSevere ? ` · 严重 ${roleSevere}` : ""}）`));
    if (!list.length) {
      parts.push(pText("（无未解决问题）", { size: 19, color: MUTED, font: "微软雅黑" }, { after: 100 }));
      continue;
    }
    const rows = list.map((it) => {
      const sev = it.severity === "严重" ? "严重" : it.severity === "一般" ? "一般" : "";
      return [
        { text: `第 ${numOf.get(it) || "?"} 条`, align: "center" },
        {
          text: `${it.rule_id || "—"}（${it.severity || "未标注"}·${it.status || "open"}）`,
          bold: sev === "严重",
          color: sev ? SEVERITY_COLOR[sev] : "1D2939",
          font: "微软雅黑",
        },
        { text: locOf(it), color: MUTED },
        { text: String(it.suggestion || it.reason || "—") },
        { text: "", fill: "FFFDF5" },
      ];
    });
    parts.push(
      gridTable(
        [
          { t: "报告条", w: 900, align: "center" },
          { t: "规则（严重度·状态）", w: 1700 },
          { t: "位置", w: 1200 },
          { t: "AI 修改建议", w: 2800, align: "left" },
          { t: "人工审核建议", w: 2400, align: "left" },
        ],
        rows,
      ),
    );
    parts.push(emptyPara(100));
  }

  // ③ 会上决策清单
  parts.push(sectionHeading("③ 会上决策清单"));
  const decisions = [
    `严重问题处置（${severeN} 条）：逐条表态（要改 / 不改（附理由）/ 待定（责任人+期限）），要改的当场定实现方案或打回相应章节重写`,
    "豁免（waived）候选：当场明确豁免项与理由；会后由人走 issues-confirm 落状态（waived 仅人工+原因）",
    "补齐期限：一般问题逐条给责任人 + 日期（「有条件通过」的生效前提）",
    "待定收口：每条「待定」当场写明负责人 + 确认期限；有待定项未填负责人，不得散会",
    `范围确认：In / Out of Scope 当场宣读并记录${pending.length ? `；${pending.length} 条待人工确认（pending_fix）逐条过` : ""}`,
  ];
  decisions.forEach((d) => {
    parts.push(pText(`☐ ${d}`, { size: 19, color: "344054", font: "宋体" }, { after: 80, line: 320 }));
  });
  parts.push(emptyPara(80));

  // ④ 决议记录模板
  parts.push(sectionHeading("④ 决议记录（会后填写，随过程数据归档）"));
  parts.push(
    gridTable(
      [
        { t: "#", w: 600, align: "center" },
        { t: "决议", w: 2500, align: "left" },
        { t: "责任人", w: 1500, align: "left" },
        { t: "期限", w: 1500, align: "left" },
        { t: "回填 PRD 位置", w: 2900, align: "left" },
      ],
      [1, 2, 3, 4, 5].map((n) => [{ text: String(n), align: "center" }, "", "", "", ""]),
    ),
  );
  parts.push(emptyPara(120));

  // ⑤ 会后动作
  parts.push(sectionHeading("⑤ 会后动作"));
  [
    "本页决议记录回填 PRD；待定项清零或登记归宿。",
    "会上「不改（附理由）」与打回意见 → 规则原料/ → 「需求规则入库」（规则沉淀，下次审查自动生效）。",
    "修订完成后走 RB 复审闭环：diff-audit → reaudit → report --revision（见 rb-card-req.md）。",
  ].forEach((t, i) => {
    parts.push(pText(`${i + 1}. ${t}`, { size: 19, color: "344054", font: "宋体" }, { after: 80, line: 320 }));
  });
  parts.push(emptyPara(80));
  parts.push(
    pText(
      `本手册只做会议导航与决策推动；问题细节以《${reportName}》对应条目为准。`,
      { size: 18, color: MUTED, font: "微软雅黑" },
      { after: 140 },
    ),
  );

  const buf = await buildDocxBuffer(parts.join("\n"), `${title} · 评审会简报`);
  fs.writeFileSync(file, buf);
  return { file, total: active.length, severe: severeN };
}
