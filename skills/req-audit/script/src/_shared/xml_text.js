/**
 * XML 文本工具（annotate / 报告渲染 / 附件共享）。
 * - decodeXmlText：单遍解码，支持数字实体（&#x4E30;）与 6 个命名实体；
 *   单遍替换不会对替换结果二次匹配，语义与标准 XML 解析器一致（&amp;lt; → "&lt;" 字面）。
 *   此前 annotate 本地版只认 5 个命名实体，段落被批注切分重写时数字实体会被
 *   字面化（原稿显示「丰」→ 副本显示 "&#x4E30;"），违反「正文零修改」承诺。
 * - escapeXmlBody：文本节点转义（& < >），保持 annotate 历史产物字节兼容；
 * - escapeXmlText：全转义（& < > " '），供属性/表格等场景。
 * 两者均过滤 XML 1.0 非法控制字符，避免 Word 判定文档损坏。
 */
const ILLEGAL_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

function stripIllegal(s) {
  return String(s ?? "").replace(ILLEGAL_XML_CHARS, "");
}

export function escapeXmlBody(s) {
  return stripIllegal(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeXmlText(s) {
  return escapeXmlBody(s)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
};

export function decodeXmlText(s) {
  return String(s ?? "").replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g,
    (all, ent) => {
      let cp = null;
      if (ent[0] === "#") {
        cp =
          ent[1] === "x" || ent[1] === "X"
            ? Number.parseInt(ent.slice(2), 16)
            : Number.parseInt(ent.slice(1), 10);
      } else if (Object.hasOwn(NAMED_ENTITIES, ent)) {
        return NAMED_ENTITIES[ent];
      }
      if (
        cp !== null &&
        Number.isFinite(cp) &&
        cp > 0 &&
        cp <= 0x10ffff &&
        !(cp >= 0xd800 && cp <= 0xdfff)
      ) {
        return String.fromCodePoint(cp);
      }
      return all;
    },
  );
}
