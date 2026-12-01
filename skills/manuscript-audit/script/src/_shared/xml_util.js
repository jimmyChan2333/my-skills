/**
 * XML 工具：稳健 tokenizer（不引第三方依赖）+ 统一转义。
 * 契约与旧 parseXmlTree 一致：节点 {tag, attrs, children}，文本节点为 string。
 */
const ILLEGAL_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function stripIllegalXmlChars(s) {
  return String(s ?? "").replace(ILLEGAL_XML_CHARS, "");
}

/** 文本/属性统一转义；过滤 XML 1.0 非法控制字符，避免 Word 报「无法读取的内容」 */
export function escapeXmlText(s) {
  return stripIllegalXmlChars(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const escapeXmlAttr = escapeXmlText;

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00A0" };

/** 解码 XML 实体；未知实体原样保留 */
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
      if (cp !== null && Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return all;
    },
  );
}

/** 属性串 → 字典；用 null 原型对象，避免 __proto__/constructor 干扰 */
export function parseAttrs(s) {
  const attrs = Object.create(null);
  const re = /([:\w.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(s ?? "")))) {
    const key = m[1];
    const value = decodeXmlText(m[2] ?? m[3] ?? "");
    attrs[key] = value;
    const bare = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    if (!(bare in attrs)) attrs[bare] = value;
  }
  return attrs;
}

/**
 * 把 XML 解析为轻量树。相比旧正则实现：
 * - 正确处理属性值中的 ">"、CDATA、注释、处理指令、单引号属性
 * - 显式拒绝 DOCTYPE / ENTITY（防外部实体）
 * - 节点数与嵌套深度上限，防恶意输入爆栈/爆内存
 * 文本节点不做二次实体解码的业务假设由调用方决定（保持旧口径）。
 */
export function parseXmlTree(xml, { maxDepth = 128, maxNodes = 400000 } = {}) {
  const src = stripIllegalXmlChars(String(xml ?? ""));
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(src)) {
    throw new Error("XML 包含 DOCTYPE/ENTITY 声明，已拒绝解析（防外部实体）");
  }
  const root = { tag: "#root", attrs: Object.create(null), children: [] };
  const stack = [root];
  let i = 0;
  let nodes = 0;

  const pushText = (raw) => {
    if (!raw || !raw.trim()) return;
    stack[stack.length - 1].children.push(raw);
  };

  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      pushText(src.slice(i));
      break;
    }
    if (lt > i) pushText(src.slice(i, lt));

    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      pushText(end < 0 ? src.slice(lt + 9) : src.slice(lt + 9, end));
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith("<!", lt)) {
      const end = src.indexOf(">", lt + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }

    // 扫描标签结束位置：引号内的 ">" 不算结束
    let j = lt + 1;
    let quote = null;
    while (j < src.length) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }
    if (j >= src.length) break; // 未闭合标签，按已有树返回
    const raw = src.slice(lt + 1, j);
    i = j + 1;

    if (raw.startsWith("/")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const selfClose = /\/\s*$/.test(raw);
    const body = selfClose ? raw.replace(/\/\s*$/, "") : raw;
    const nameMatch = body.match(/^([^\s/>]+)/);
    if (!nameMatch) continue;
    const tag = nameMatch[1];
    const attrsRaw = body.slice(nameMatch[0].length);
    if (++nodes > maxNodes) throw new Error(`XML 节点数超过上限 ${maxNodes}`);
    if (stack.length > maxDepth) throw new Error(`XML 嵌套深度超过上限 ${maxDepth}`);
    const el = { tag, attrs: parseAttrs(attrsRaw), children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}
