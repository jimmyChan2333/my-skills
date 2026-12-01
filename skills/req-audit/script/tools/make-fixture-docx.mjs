/**
 * 端到端灰度夹具：生成最小合法 docx（v1 + 修订版 v2）。
 * 用法：node tools/make-fixture-docx.mjs <输出目录>
 * v2 相对 v1：① GOAL 句量化改写 ② 删除一句（字段长度上限待定）
 *             ③ 新增一段异常说明 ④ 埋点表单元格改写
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

function documentXml(version) {
  const isV2 = version >= 2;
  const goalLine = isV2
    ? "客服平均分配耗时从 20 分钟降至 1 分钟（3 个月内）。"
    : "本需求旨在大幅提升客服效率。";
  const closeLine = isV2
    ? "客服主管可关闭处理完成的工单。"
    : "客服主管可关闭完成工单。字段长度上限待定。";
  const evtRow = isV2
    ? ["event_cart_delete", "cart_id", "点击删除购物车"]
    : ["event_cart_delete", "cart_id", "（待确认归属功能）"];
  const extraEdge = isV2 ? [P("批量导入失败时展示失败明细并支持重试。")] : [];
  const body = [
    P("智能工单系统 需求文档（灰度样例）"),
    P("背景与目标", true),
    P("当前客服工单全靠人工分配，平均分配耗时 20 分钟。"),
    P(goalLine),
    P("用户与场景", true),
    P("客服专员：处理分配给自己的工单。"),
    P("需求范围", true),
    P("本期做工单创建、自动分配；不做智能推荐（列入 V2）。"),
    P("功能说明", true),
    P("FR-010 工单创建：客服专员可创建工单，提交后进入待审批状态。"),
    P("FR-011 自动分配：系统按负载将待审批工单分配给专员。"),
    P(closeLine),
    P("异常与边界", true),
    P("提交失败时提示网络异常。"),
    ...extraEdge,
    P("数据埋点", true),
    TBL([
      ["事件名", "参数", "触发时机"],
      ["event_order_submit", "order_id", "点击提交成功后"],
      evtRow,
    ]),
    P("验收标准", true),
    P("提交功能正常可用。"),
    P("上线计划", true),
    P("开发完成后直接上线。"),
  ].join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`;
}

async function writeDocx(outFile, version) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CT);
  zip.file("_rels/.rels", RELS);
  zip.file("word/document.xml", documentXml(version));
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  fs.writeFileSync(outFile, buf);
  console.log(`生成 ${outFile}`);
}

const outDir = path.resolve(process.argv[2] || ".");
ensureDirExists(outDir);
function ensureDirExists(d) {
  fs.mkdirSync(d, { recursive: true });
}
await writeDocx(path.join(outDir, "灰度PRD_v1.docx"), 1);
await writeDocx(path.join(outDir, "灰度PRD_v2.docx"), 2);
