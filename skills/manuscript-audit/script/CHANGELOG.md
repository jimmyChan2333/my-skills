# Changelog

## 2026-11-13 · v1.8.1（fix/annotate-intranet，内网实测三问题）

- **问题 1 · 标注副本格式乱（两个实锤 bug）**：
  - 段落/run/w:t 三处抽取正则修正：Word 保存空段常用**带属性自闭合形式** `<w:p w14:paraId="x"/>`，旧正则把它当开标签、非贪婪吞到下一个 `</w:p>`，产生跨段落伪 span；重写后产出畸形 XML → Word 打开触发「修复模式」，整份文档格式重置。修复：自闭合（可带属性）分支前置，且 `<w:br w:type="page"/>` 等带属性行内元素也能识别。
  - run 切分丢内容：切分 run 重建片段只保留文本与行内元素，**run 内的图片 / OLE 附件图标 / 域代码会被整体丢弃**。修复：含 `drawing/pict/object/OLEObject/fldChar/AlternateContent` 的 run 禁止切分、整 run 保留，批注标记只落在 run 边界。
- **问题 2 · 标注偶发不输出**：
  - 原稿被 Word/WPS 占用（EBUSY/EPERM/EACCES）读取失败 → 报错明确提示「请关闭后重试」，不再输出原始堆栈。
  - 输出落点误导：非「缓存/<稿件名>」标准布局（内网自定义 cache-dir 常见）时，标注文件落 cacheDir 自身并 **console.warn 明确提示落点**，用户不再误以为「没有输出」。
  - 目标文件被占用时自动换名另存（`_另存_HH-MM-SS`）。
- **问题 3 · JSONL 中文引号解析失败**（`issues-add`）：标准解析失败且含全角引号时**自动按定界符修复重试**（“”→"），成功则合并并 warn 提示复核；仍失败报行号+摘要、整批不写盘不变。安全性：值内容里的中文引号不会导致 parse 失败，实测 `“GB/T 25000.51”` 原样保留。
- 回归：专项 7/7（自闭合段/run、属性值含 `/`、drawing 原子化、fldChar/OLE 保留、带属性 br、自闭合防御）；真实稿 report 终稿+标注 7/7、结构对比 8 项与原稿全等（含段落 286=286）；构造稿（自闭合空段 + drawing run）标注 1/1、解包良构性 11 项全 OK；英文缓存目录落点提示与实际落盘一致。

## 2026-11-12 · v1.8.0（feat/issues-add-jsonl）

- 新增 `msa issues-add`：语义问题 JSONL（每行一条 issue）→ 程序化合并进 `报告数据.json` 的 `issues[]`。**落盘不再由 Agent 手改 JSON**——修复外站事故（模型把中文引号当成 JSON 分界符写坏 JSON，修复时又把整份大 JSON 读进上下文，834K tokens 触发模型调用失败 `[181001] Internal error`）。
- JSONL 逐行校验：结构引号必须 ASCII `"`（内容里的中文引号原样保留）；缺 `rule_id`、`original`/`reason` 全空、非对象行均报错；含中文引号的坏行给出定向提示。**出错逐行报错（含行号）且整批不写盘**；所有报错只含行号与原因，不回显文件内容，避免上下文爆炸。
- 合并逻辑与 `report` 同一代码路径：`dedupeIssues` 去重 → `normalizeReport` 归一维度/回填规则标题/重算 `issue_stats`/`issue_count`。可多次 `--input`；`--replace` 整体替换（修正历史结论用）；`--stem` 代替 `--cache-dir` 定位缓存。
- `报告数据.json` 损坏时报简短解析错误并指引重跑 `audit` 重建（JSONL 无需改动），不输出文件内容。
- 引擎生成的 Agent 指引同步更新（`切块清单.md` / 工作稿「使用说明」/ 排版报告「下一步」）：改为「JSONL → issues-add」流程，并把过时的 `npm run …` 提示改为 `msa …`。
- 文档同步：SKILL.md（落盘流程改写 + 禁读大 JSON / 禁手改 JSON 硬约束）、README §4.3/§6、script/README 用法。
- 回归验证：坏行逐行报错不写盘（中文引号行有提示）、正常合并去重（3→2，含内容中文引号保留与规则标题回填）、统计重算、损坏 JSON 短报错、`--replace`（3→1）全部通过。

## 2026-11-12 · v1.7.0（feat/annotate-ga）

- 标注副本由实验性功能转为**正式功能，默认开启**：`report` 出终稿时自动产出 `标注_<同戳>.docx`，审查人员无需额外开启。
- 关闭方式：包内 `config.json` 设 `"annotate": { "enabled": false }`（永久），或 `report --skip-annotate`（单次）；`--annotate` 保留为单次强制开启。
- 既有保护不变：标注失败仅警告、不影响终稿；原稿非 `.docx` 自动跳过；未定位问题汇总批注在文首。
- 文档同步：SKILL.md 新增意图行与控制表；README §4.5、script/README 去除「实验性/默认关闭」表述。

## 2026-11-12 · v1.6.4（fix/annotate-truncated-original）

- 修复标注无法锚定内置「过长句」问题：此类 issue 的 `original` 以「…」截断，且当前 `切块清单.json` 仅含 `auditable_sentence_ids`（无句子全文），精确匹配必然失败；定位时去除尾部省略号后按前缀匹配。实测 11/11 全部锚定（修复前 10/11）。
- 修复报告检索索引在「无排版问题」时输出「第 12–11 条」无意义区间：工作稿与终稿 docx 均改为仅在存在排版问题时拼接该段。

## 2026-11-12 · v1.6.3（feat/annotate-parity）

- 批注头补严重度徽标：规则条文有 `严重度：严重|一般` 时显示 `第 N 条 · [语义] · 【严重】 · 规则`，与终稿卡片一致。
- 兼容旧缓存原文前缀：定位时剥离 `表前文本：` 再匹配，避免历史缓存的结构预检问题无法锚定。
- 附件内问题锚定：正文定位失败且 `sentence_id` 形如 `A<附件号>_<Sheet>_R<行>`（或 location 为 `附件N〈…〉 · Sheet「…」`）时，锚定到正文附件图标段并合并批注，逐行列出去重后的工作表与行号。
- 汇总批注改用 `extraId` 计数，避免附件合并批注与「未定位汇总」编号冲突。
- 回归验证：严重度徽标、旧前缀剥离、附件锚定、批注 id 唯一四项单测通过；真实稿件端到端 7 条问题 → 批注 7 条（6 锚定 + 1 汇总），批注头格式正确。

## 2026-11-12 · v1.6.2（fix/annotate-consistency）

- 新增 `orderIssuesLikeReport`（audit_report.js）：终稿统一编号基准「语义在前（原序）+ 排版在后（按角色/规则分组展开）」；docx 卡片、xlsx「审核问题」表、标注批注三处共用，**修复标注「第 N 条」与终稿编号错位**（此前标注用 `报告数据.json` 原始顺序）。
- 标注高亮插入改为按 `CT_RPr` 子元素序（`sz/szCs` 之后、`u/shd/lang` 之前），避免带下划线/底纹的 run 生成不合规 OOXML。
- 标注批注内容中的 `\n` 拆为多个 `w:p`（Word 不渲染 `w:t` 内换行）；批注头「第 N 条」仅对数字序号输出（汇总条不再显示「第 未定位汇总 条」）。
- 原稿缺 `word/_rels/document.xml.rels`（极简 docx）时自动创建，避免 comments.xml 成孤儿部件导致 Word 报错。
- 回归验证：注入「排版分组会重排顺序」的样例后，docx / xlsx / 标注三处逐条比对序号、分类、规则**完全一致**；高亮位置、缺 rels 兜底、批注多段落单测通过。

## 2026-11-09 · v1.6.1（feature/annotate-integrate · REQ-21）

- 标注副本并入审稿流程：`report` 生成终稿后可自动产出标注副本（与终稿同时间戳配对，`审核报告_xxx.docx` + `标注_xxx.docx`）；**实验性功能，默认关闭**。
- 开关机制与排版检查同款：包内 `script/config.json` 增 `annotate.enabled`（默认 false）；`report --annotate` 单次开启 / `--skip-annotate` 单次关闭，互斥；解析顺序 CLI > 配置 > 默认。
- 标注失败不影响终稿生成（警告后继续）；原稿非 docx 或缺失时跳过并提示。
- 回归验证：默认关（无标注输出）与 `--annotate`（59/59 批注、同戳配对）两条路径实测通过；测试新增 1 项，共 16/16 通过。

## 2026-11-09 · v1.6.0（feature/annotate-docx · REQ-21）

- 新增 `msa.cmd annotate`：读原稿 + 报告数据 → 输出带 **Word 批注 + 高亮** 的标注副本（`审核报告/<稿件名>/标注_时间戳.docx`）；正文文字零修改，原稿只读。REQ-18 自动修订的前置能力（自动修订本期不做）。
- 定位策略：语义问题按 `sentence_id` → 句子文本出现序次消歧（附录重复段安全），可精确到句；排版问题按「第 N 段」（= body 第 N 个 w:p）定位到段，附「」摘录校验；页面级设置锚定文档标题段。
- 实现：`src/annotate.js`（run 切分 + commentRangeStart/End + comments.xml + Content_Types/rels 注入）；高亮区分语义（黄）/排版（青）；未定位问题汇总批注在文档开头；批注内容复用报告数据（含「第 N 条」编号与报告互查）。
- 回归验证（测试稿开启排版，59 条问题）：**59/59 全部锚定**，正文文本与原稿逐字一致，标记 59/59/59 配对；测试新增 3 项（切分配对、重叠区间、XML 转义），共 15/15 通过。

## 2026-11-09 · v1.5.3（feature/layout-aggregate · REQ-02）

- 报告顺序调整：语义问题（结构/合规/数据/语言/表达）逐条在前，排版问题附后；`mergeLayoutIntoAuditReport` 合并顺序与渲染层双重保证，旧缓存同样生效。
- **呈现重构（每条独立成块）**：每个问题块自含「位置 / 原文 / 问题类型 / 问题描述 / 规则描述 / 修改要求」六项，问题与明细一体化，无需跨区对照；排版部分按「角色 → 规则」分组，组标题仅作导航（含条数与编号区间），块顶检索索引给出语义/排版的编号区间。
- 视觉区分：连续编号「第 N 条」；分类标签 `[语义]`/`[排版]`；严重度标签 `【严重】【一般】`（随规则入库产生）；docx 左侧色条按严重度着色（严重红/一般橙/排版灰蓝/语义墨青）。
- xlsx：审核问题表新增「分类」列（语义/排版），列名与报告四要素对齐（问题类型/问题描述/修改要求）；新增「排版聚合」Sheet。
- 新增 `groupLayoutIssues` / `extractLayoutRole` / `isLayoutIssue`（unified.js）；只调整呈现，不合并 issues，**问题总数与描述不变**。
- 回归验证（《区域产业数字化转型实践与路径研究》开启排版）：终稿 59 条（语义 14 + 排版 45，29 组）；测试新增 2 项，共 12/12 通过。

## 2026-11-09 · v1.5.2（feature/layout-toggle）

- 排版检查转为**实验性功能，默认关闭**：新增包内 `script/config.json`（`layoutCheck.enabled`，持久开关，随包分发、不影响仓库目录）与 `--layout` / `--skip-layout`（单次覆盖，互斥）；解析顺序 CLI > 配置 > 默认。
- 关闭时不生成「排版检查报告.md」、无 `LAYOUT_*` 条目；`报告数据.json` 写入 `layout.enabled:false` 块。
- 报告概要（工作稿 / 终稿 docx / Excel）新增「排版检查」三态行：已启用 · 差异 N 处 / 已启用 · 规则集空占位，未比对 / 未启用 · 未比对版式。
- 文档同步：`README.md`（§1/§4.2）、`SKILL.md`、`script/README.md`；测试新增 2 项（开关解析、三态渲染），共 10/10 通过。

## 2026-11-09 · v1.5.1（fix/report-dedupe）

- 修复 `report` 句子校验误报：切块清单新增 `auditable_sentence_ids`；校验优先读取该字段，兼容旧缓存的 `auditable_sentences`。语义 issue 不再批量误报「未知句子」。
- 修复去重误合并：`issueKey` 在 issue 无原文时改用 `location + reason` 兜底；同规则多条排版问题（如页边距左/右）不再被合并为一条。
- 回归验证（《区域产业数字化转型实践与路径研究》）：终稿 59 条（结构 48 / 合规 5 / 语言 4 / 表达 2）；`validation_warnings` 为空；排版差异 45 处完整入稿；`tests/run_chunk_tests.js` 8/8 通过。

## 2026-11-09 · v1.5.0（feature/chunk-quality）

- 切块单元自动选择：≤2 万字整篇、2–6 万字按章、>6 万字按节。
- 段落感知打包：记录 `paragraph_id`，优先整段装入；长句不切分。
- 句子切分修正：`；`、换行不再作为句子边界，减少残句。
- 章节级打包：同章短节合并，保留 `section_boundaries`。
- overlap 审计角色：overlap 句只作上下文，不再重复审计；去重键改为 `rule_id + sentence_id + 原文哈希`。
- 时间结构化：`time_scope` 增加 `time_source` / `time_confidence`；同比/环比/较上年显式标注。
- 指代回看扩展：`ANCHOR_START_RE` 覆盖这/此/其/该/上述/因此/同比等；块首与边界句检测。
- 上下文前缀结构化：标题、上文、锚点分开；标题不截断；提示词预算受控。
- 规则卡：新增 `rules/rule_cards.md`（37 张卡，语义审一次加载）。
- Prompt 改为段落块：句子 ID 内联，不再逐句一行。
- 新增 `chunk_metrics.json`、`chunk_manifest.json`（含 `doc_hash` / `unit_hash` / `rule_version` / `parallel_safe`）。
- `report` 增加语义 issue 校验（规则/句子/维度）与去重。
- 新增 `tests/run_chunk_tests.js`（8 项切块回归测试）。
- 文档更新：`SKILL.md`、`README.md`、`script/README.md`。

### 当前验证

- 1 万字修订稿：`whole` 模式，1 个单元，平均 4504 字，prompt 5136 字。
- 排版 0 差异；结构/内置预检 0 问题；切块残句 0、overlap 0。
- 切块测试 8/8 通过。
- 前后对比：27 → 1 个单元；总 prompt 10,935 → 8,358 字；跨块前提可见；3 万字长文重复审计 252 → 0；overlap 进入 prompt 的重复记录 21 → 0。
