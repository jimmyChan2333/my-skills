/**
 * 校准夹具（T3b/T5/T6）：生成高保真 PRD docx（含功能点编号体系、埋点事件表、AC 表、
 * 状态机、FR 编号重复、触发时机占位等校准素材）。
 * 用法：node tools/make-realistic-prd.mjs <输出目录>
 * 校准预期（audit 命中）：
 *   BUILTIN_CHK_DUP_1  FR-105 在两个功能点标题句重复
 *   BUILTIN_CHK_EVT_1  event_kb_feedback 触发时机占位（待确认）
 *   BUILTIN_CHK_EVT_2  event_ticket_export 触发时机"点击导出时"在正文无对应动作
 *   BUILTIN_CHK_AC_2   AC-05 引用不存在的 FR-999
 *   BUILTIN_SKEL_MISSING 无（章节齐全，验证通过路径）
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

const CT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
const P = (t, heading = false) =>
  `<w:p>${heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ""}<w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
const CELL = (t) => `<w:tc><w:p><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p></w:tc>`;
const ROW = (cells) => `<w:tr>${cells.map(CELL).join("")}</w:tr>`;
const TBL = (rows) => `<w:tbl>${rows.map(ROW).join("")}</w:tbl>`;

function documentXml() {
  const body = [
    P("智能客服工单系统 产品需求文档 V1.3"),
    P("1 背景与目标", true),
    P("当前客服工单全靠人工分配，平均分配耗时 20 分钟，高峰期积压严重；客服团队 40 人，日均工单量 1200 单。"),
    P("目标：工单平均分配耗时从 20 分钟降至 1 分钟（3 个月内）；首次响应时长 P50 从 8 分钟降至 3 分钟。"),
    P("2 用户与场景", true),
    P("客服专员：处理分配给自己的工单，日均处理 30 单。"),
    P("客服主管：监控队列、人工改派、关闭工单。"),
    P("3 需求范围", true),
    P("本期范围：工单创建、自动分配、催办、工单导出、消息通知、数据埋点。"),
    P("不做：智能推荐（列入 V2）、多语言支持、移动端原生 App。"),
    P("4 功能说明", true),
    P("FR-101 工单创建：客服专员可创建工单，填写标题、描述、优先级；点击提交成功后工单进入待审批状态。"),
    P("FR-102 工单自动分配：系统按负载与技能组将待审批工单分配给专员，分配完成时通知双方。"),
    P("FR-103 工单催办：用户可对处理中工单发起催办，催办后主管队列置顶。"),
    P("FR-104 知识库检索应答：创建工单时检索知识库推荐解决方案，供客服引用。"),
    P("FR-105 工单导出：主管可按筛选条件导出工单明细，生成 csv 文件。"),
    P("FR-105 消息通知：分配、催办、关闭时发送站内信通知相关角色。"),
    P("5 状态流转", true),
    TBL([
      ["当前状态", "事件", "目标状态"],
      ["待审核", "提交", "处理中"],
      ["处理中", "完成", "已完成"],
      ["已完成", "归档", "已关闭"],
    ]),
    P("状态说明：所有状态变更记录操作人与时间戳。"),
    P("6 异常与边界", true),
    P("提交失败时提示网络异常；列表无数据时展示空态插画；无权限用户访问配置页展示 403。"),
    P("7 数据埋点", true),
    TBL([
      ["事件名", "参数", "触发时机"],
      ["event_ticket_submit", "ticket_id, priority", "点击提交成功后"],
      ["event_ticket_assign", "ticket_id, assignee", "分配完成时"],
      ["event_kb_feedback", "kb_id", "待确认"],
      ["event_ticket_export", "export_id, rows", "点击导出时"],
    ]),
    P("埋点由数据团队在提测环境验收。"),
    P("8 验收标准", true),
    TBL([
      ["编号", "关联功能", "验收标准"],
      ["AC-01", "FR-101", "填写完整信息点击提交，工单列表新增该单且状态为待审核"],
      ["AC-02", "FR-103", "发起催办后主管队列置顶展示"],
      ["AC-03", "FR-105", "导出生成 csv 且行数与筛选结果一致"],
      ["AC-05", "FR-999", "异常输入提示准确"],
    ]),
    P("9 非功能性需求", true),
    P("工单列表查询（1 万条数据）响应不超过 1 秒；兼容 Chrome/Edge 最近两个大版本。"),
    P("10 上线计划", true),
    P("按白名单 5% → 50% → 全量灰度；错误率超过 1% 自动回滚。上线 30 天复盘分配耗时与首次响应时长。"),
  ].join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`;
}

const outDir = path.resolve(process.argv[2] || ".");
fs.mkdirSync(outDir, { recursive: true });
(async () => {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CT);
  zip.file("_rels/.rels", RELS);
  zip.file("word/document.xml", documentXml());
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const out = path.join(outDir, "校准PRD_工单系统V1.3.docx");
  fs.writeFileSync(out, buf);
  console.log(`生成 ${out}`);
})();
