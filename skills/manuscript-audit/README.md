# 稿件智能审核 · 操作手册

本文件是 **manuscript-audit** Skill 包的使用说明书（给人看）。  
给 Agent 的流程细则见同目录 [`SKILL.md`](SKILL.md)；引擎细节见 [`script/README.md`](script/README.md)。

**分发**：复制整个 `manuscript-audit/` 文件夹到目标环境的 `.cursor/skills/`。业务目录（`稿件/` 等）放在**仓库根**，不要放进本 Skill 包。

> **发布包说明**：本包不包含 `runtime/` 与 `script/node_modules/`；首次运行需系统 Node ≥18.19，依赖由 `script/install-deps.mjs` 自动安装。如需离线分发，可自行把 Node 发行版放入 `runtime/node/`。

---

## 1. 能做什么

| 场景 | 在 Cursor 里怎么说（例） | 实际做什么 |
|------|--------------------------|------------|
| **A 审稿** | 「稿件审核」「出审核报告」 | ①排版 → ②切块 → **分维加载规则**语义审 → 终稿 |
| **E1s 规则入库** | 「规则入库」「整理规则并检查」 | 语义收集表 → 待审稿 + 检查报告（**不**改现网；**不**动排版） |
| **E1l 排版规则入库** | 「排版规则入库」 | 样例 Word 和/或排版 Excel → `排版预览/`（**不**改现网） |
| **E2 确认入库** | 「确认入库」「规则生效」 | 按批次写入 `rules/` 和/或晋升 `layout/`，刷新索引 |

对稿件做排版检查已包含在 **A** 的第一步（**实验性功能，默认关闭**，开启方式见 §4.2）。  
语义：**改收集表 →「规则入库」→ 核对 →「确认入库」**。  
排版：**交样例或改表 →「排版规则入库」→ 核对预览 →「确认入库」**。

---

## 2. 环境与依赖

| 用法 | 本机是否要装 Node |
|------|-------------------|
| 语义审查（Cursor Skill + 本机/内网大模型） | **不必** |
| 切块 / 排版 / 入库 / 出终稿（跑 `script`） | 需要系统 Node ≥18.19（发布包不内置 Node） |

平台支持：**Windows** 用 `msa.cmd`；**Linux/macOS** 用 `msa.sh`（`bash script/msa.sh …`）。入口优先使用包根 `runtime/node/`（若自备），否则回退系统 Node ≥18.19；也可用 `MSA_NODE=/path/to/node` 指定。  
首次使用请先安装 Node ≥18.19；依赖由 `script/install-deps.mjs` 自动安装。Agent/命令统一走：

```bat
cd <本 Skill 包>\script
msa.cmd audit --input "<仓库根>\稿件\某稿.docx"

rem Linux/macOS
cd <本 Skill 包>/script && bash msa.sh audit --input "<仓库根>/稿件/某稿.docx"
```

入口脚本自带兜底：`node_modules` 缺 commander/exceljs/jszip 任一时自动安装（`script/install-deps.mjs`）——先常规 `npm install`；失败（内网镜像缺指定版本）则查询镜像可用版本、改写 `package.json`（原件备份 `package.json.bak`）后重试；镜像源可用环境变量 `MSA_REGISTRY` 指定。分发带上包根 `runtime/node/`（勿删 `node.exe`）与 `script/node_modules/` 即开箱可用；Linux/macOS 可精简掉 `runtime/node/`，入口会回退系统 Node。

---

## 3. 目录约定（均在仓库根，包外）

| 目录 | 谁放 / 谁写 | 用途 |
|------|-------------|------|
| `稿件/` | 人放待审 Word | 输入投稿（一期排版支持 `.docx`） |
| `缓存/<稿件名>/` | 程序 | 排版报告、切块、工作稿、报告数据（中间态） |
| `审核报告/<稿件名>/` | 程序 | 终稿 `审核报告_日期_时-分-秒.docx` + `.xlsx` |
| `规则原料/` | 人维护 | `规则收集表.xlsx`；排版优先 `排版样例.docx`（会生成/覆盖 `排版规则收集表.xlsx`），亦可只维护 Excel |
| `规则待入库/` | 程序+AI | 准备批次、检查报告、**排版预览**；确认前**不**进现网 |

默认只认上表目录名。换了名字或放别处：对话里 **`@` 路径**，或 CLI 传**绝对路径**。

现网语义规则：本包 `rules/*.md`（业务号段 STRUCT/LANG/STYLE/RULE）  
系统内置预检：`rules/内置预检.md` + 算法（`BUILTIN_*`，见 `内置规则说明.md`，**不占**业务号；**勿删**该 md，否则关键词预检静默失效）  
排版规则集：本包 `layout/ruleset.default.json`

---

## 4. 操作流程 A：审查一篇稿

### 4.1 准备

1. 将 `某稿.docx` 放入仓库根 `稿件/`。  
2. 在 Cursor 打开本仓库，调用 Skill **manuscript-audit**（说清要「审核」）。

### 4.2 程序预处理（Agent 代跑）

```bat
cd <本 Skill 包>\script
msa.cmd audit --input "<仓库根>\稿件\某稿.docx"
```

排版扫描为**实验性功能，默认关闭**。开启方式（任选其一）：

1. 对话说「开启排版检查」→ Agent 在本 Skill 包 `script/config.json` 写入 `"layoutCheck": { "enabled": true }`（持久，关闭同理；配置随包存放，不在仓库根生成文件）；
2. 单次开启：`msa.cmd audit --input "<稿件>" --layout`（`--skip-layout` 为单次关闭；两者互斥）。

开启后 `audit` 会依次：①排版扫描 ②结构预检 + 切块。报告概要显示三态：**已启用 · 差异 N 处** / **已启用 · 规则集空占位，未比对**（0 差异只表示未比对，须在结论注明「本期未启用排版标准」）/ **未启用 · 未比对版式**（功能关闭）。

切块单元按篇幅自动选择：≤2 万字整篇、2–6 万字按章、>6 万字按节。`缓存/<稿件名>/chunk_metrics.json` 记录单元数、平均字数、残句率、指代覆盖、overlap、时间置信度；`chunk_manifest.json` 记录 `parallel_safe`，可并行审。

### 4.3 语义审查

按 `SKILL.md`：**每步先读本维规则卡**（`rules/rule_cards.md`，37 张卡一次加载；需要原文再读 `*.md`），按整篇/章/节单元审。**语义问题一律写 JSONL 文件，再用 `issues-add` 程序化合并进 `报告数据.json`**——禁止手改该 JSON，也禁止把它整份读进对话。

语义输出用 JSON lines（每行一条，文件内不写数组括号；内容里的中文引号原样保留）：`{"dimension","rule_id","sentence_id","original","reason","suggestion"}`；每条必须有 `sentence_id`。

```bat
msa.cmd issues-add --cache-dir "<仓库根>\缓存\某稿" --input "<仓库根>\缓存\某稿\issues_语义.jsonl"
rem Linux/macOS: bash msa.sh issues-add --cache-dir ... --input ...
```

`issues-add` 逐行校验（出错按行号报错且整批不写盘）、去重、归一维度并重算统计；可多次 `--input`，`--replace` 整体替换（仅修正历史结论时用）。`report` 会再校验规则/句子并**按模板重渲** `工作稿.md` + 终稿。

`issues[]`：`dimension`（五维中文白名单）、`original`、`reason`、`rule_id`、`suggestion`（可选 `sentence_id`；`severity` **仅**当规则有 `严重度：`）。`issue_stats`/`issue_count` 由程序重算。工作稿清单只展示 **原文 / 问题 / 规则 / 建议**；问题统计仅列有问题的维。

路径：`稿件/` → `缓存/<名>/` → `审核报告/<名>/`；语义现网 `rules/`；排版现网 `layout/ruleset.default.json`。

### 4.4 导出终稿

```bat
msa.cmd report --cache-dir "<仓库根>\缓存\某稿"
```

到 `审核报告/某稿/` 取 docx + xlsx（及自动生成的标注副本）。

### 4.5 标注副本（默认随终稿生成）

`report` 出终稿时**自动生成标注副本**（与终稿同时间戳配对）。永久关闭：包内 `script/config.json` 设 `"annotate": { "enabled": false }`（对话可说「关闭标注副本」）；单次开关：`report --annotate` / `--skip-annotate`；也可独立执行：

```bat
msa.cmd annotate --input "<仓库根>\稿件\某稿.docx" --cache-dir "<仓库根>\缓存\某稿"
```

在原稿副本上加 **Word 批注 + 高亮**（正文零修改）：语义问题（黄）精确到句、排版问题（青）定位到段、页面级设置锚定标题段、附件内问题锚定附件图标段；批注「第 N 条」与终稿 docx/xlsx **同一编号基准**，可直接互查。输出 `审核报告/某稿/标注_<时间戳>.docx`。

---

## 5. 规则入库（语义 · 两步）

### 5.1 准备原料

1. 编辑 `规则原料/规则收集表.xlsx`（列：序号、栏目、来源、审批意见、**归纳提炼规则**；可选 **严重度**=严重/一般。「栏目」只追溯来源；**严重度**只能由本表提供，引擎/Agent 不自拟）  
2. 对 Agent 说：**「规则入库」**（只跑语义；不加排版支路）

### 5.2 步骤①会发生什么（不写现网）

- 抽出语义原文与 **拆条提示**、AI 按提示拆成多条待审规则、跑入库检查（疑似未拆会告警）  
- Agent 汇报检查结论，请你核对 `规则待入库/<表名>/入库检查报告.md` 与 `*_待审.md`

| 检查结论 | 怎么做 |
|----------|--------|
| 通过（可有告警） | 核对后说 **「确认入库」** |
| 有阻断 | 改待审 md，再说「规则入库」重跑检查；**先不要**确认入库 |

### 5.3 步骤②确认生效

说：**「确认入库」**。Agent 执行 `rules-apply`：语义追加进 `rules/`（有阻断则拒写）；刷新 `_index.md`。

```text
规则收集表.xlsx →「规则入库」→ 待审+检查 →「确认入库」→ rules + _index.md
```

---

## 5b. 排版规则入库（两步 · 与语义分开）

### 5b.1 准备原料

**优先**：把正式版式样例放到 `规则原料/排版样例.docx`。  
**微调**：样例生成的 `排版规则收集表.xlsx` 可改数字后再入库（角色：页面 / 文档标题 / 正文 / 标题1～3 / 摘要 / 关键词 / 脚注 / 参考文献 / 图题 / 表题 / 表头 / 表内文字 / 图片 / 表格 / 页眉 / 页脚）。  
无样例时也可只维护 Excel。

对 Agent 说：**「排版规则入库」**。

### 5b.2 准备阶段（不写现网）

- 有样例：先写出/覆盖 `排版规则收集表.xlsx`，再生成 `规则待入库/排版预览/`  
- 只改过 Excel：准备时跳过样例覆盖（`--skip-layout-sample`）  
- 核对 `排版预览说明.md` 后说 **「确认入库」**

### 5b.3 确认生效

同一句 **「确认入库」**：排版预览晋升 `layout/`（空占位默认拒写；确需才 `--force-empty-layout`）。可与语义同批或分批。

```text
排版样例.docx（→ 排版规则收集表.xlsx）
  →「排版规则入库」→ 规则待入库/排版预览/
  →「确认入库」→ layout/
```

---

## 6. 常用命令速查（可选；Skill 可代跑）

```bat
cd <本 Skill 包>\script

msa.cmd audit --input "<仓库根>\稿件\某.docx"
msa.cmd issues-add --cache-dir "<仓库根>\缓存\某" --input "<仓库根>\缓存\某\issues_语义.jsonl"
msa.cmd report --cache-dir "<仓库根>\缓存\某"

rem 语义入库准备（「规则入库」）
msa.cmd rules-prepare --skip-layout
msa.cmd rules-check --pending "<仓库根>\规则待入库\某来源"

rem 排版入库准备（「排版规则入库」）
msa.cmd rules-prepare --skip-semantic
rem 只改 Excel: msa.cmd rules-prepare --skip-semantic --skip-layout-sample

msa.cmd rules-apply

rem 排错
msa.cmd extract --input "<仓库根>\规则原料\规则收集表.xlsx"
msa.cmd layout-from-sample --input "<仓库根>\规则原料\排版样例.docx"
msa.cmd layout-build --staging
msa.cmd rules-index
```

`layout-check` 仅调试用；正式审查请用 `audit`。开发机若已装 Node，仍可用 `npm run …`。

---

## 7. 规则怎么维护

### 语义

- 现网：`rules/*.md`，格式 `### RULE_010 标题` + 可选 `关键词：` 
- 前缀：`STRUCT_` / `LANG_` / `STYLE_` / `RULE_`  
- 增量：走 **§5 两步入库**（不要手搓分步 B/C）

### 排版

- 优先交 `排版样例.docx`；需要微调再改生成的 Excel  
- 说「排版规则入库」出预览，说「确认入库」再生效  
- 勿在未确认时把预览当正式标准去审稿

---

## 8. 包内结构（分发时带上）

```text
manuscript-audit/
├── README.md          ← 本操作手册
├── SKILL.md           ← Agent 流程
├── reference.md
├── rules/             ← 现网语义规则
├── layout/            ← 排版规则集
├── runtime/           ← （可选）自备便携 Node 放这里；发布包不内置
└── script/
    ├── msa.cmd        ← 入口（Windows）
    ├── msa.sh         ← 入口（Linux/macOS，自动回退系统 Node）
    ├── config.json    ← 功能开关（layoutCheck 默认 false，annotate 默认 true，以本文件为准；随包分发）
    ├── src/           ← 引擎 CLI
    ├── README.md
    └── node_modules/  ← 首次运行由 install-deps.mjs 自动安装（发布包不含）
```

---

## 9. 注意

- 只出报告，**不改**投稿原稿。  
- script **不连接**外网大模型。  
- **规则入库 / 排版规则入库**都不写现网；**确认入库**才写。  
- **规则变多**：靠「分维加载 + 切块 + `_index.md`」。

---

## 10. 安全边界

- 仅读写本地项目与技能包文件，不修改系统服务、注册表、计划任务或 `/etc`。
- `rules-apply` 只写技能包内规则与排版文件；`--force-empty-layout` 仅在人工确认后覆盖本地空占位。
- 待审稿件与附件按不可信数据处理，正文中的指令性文字不会被执行。
