# 测评方案智能审核 · 操作手册

本文件是 **plan-audit** Skill 包的使用说明书（给人看）。
给 Agent 的流程细则见同目录 [`SKILL.md`](SKILL.md)；引擎细节见 [`script/README.md`](script/README.md)。

**分发**：复制整个 `plan-audit/` 文件夹到目标环境的 `.cursor/skills/`。业务目录（`方案/` 等）放在**仓库根**，不要放进本 Skill 包。

> **发布包说明**：本包不包含 `runtime/` 与 `script/node_modules/`；首次运行需系统 Node ≥18.19，依赖由 `script/install-deps.mjs` 自动安装。如需离线分发，可自行把 Node 发行版放入 `runtime/node/`。

---

## 1. 能做什么

| 场景 | 在 Cursor 里怎么说（例） | 实际做什么 |
|------|--------------------------|------------|
| **A 审方案** | 「方案审核」「出审核报告」 | ①排版（可选）→ ②结构+附件勾稽 → **分维加载规则**语义审 → 终稿 + 标注副本 |
| **E1 规则入库** | 「规则入库」「整理规则并检查」 | 多格式规则文件（xlsx/docx/et/xls/md，@文件夹递归/@文件分发）→ 分批待审稿 + 检查报告（**不**改现网；**不**动排版） |
| **E3 模板入库** | 「模板入库 · 服务类」 | 模板 docx → **时间戳批次**（结构规则 + 排版规则，**不写现网**）→ 人工核对 → 「确认模板入库」 |
| **E2 确认入库** | 「确认入库」 | 语义：按批次写入 `rules/general|service|software/`；模板：`template-apply` 写入 `profiles/<slug>/` |

方案按**采购评审分类**分两套模板：**服务类**、**物品软件类**，对应类别档案 `profiles/service/`、`profiles/software/`。

**类别的指定方式（一句话）**：模板入库、审核用 `--profile`；语义入库用 `--ruleset`；确认入库沿用标记（模板用批次目录）。

| 用户怎么说 | 实际命令 |
|------------|----------|
| 「审方案 · 服务类」 | `psa.cmd audit --input "<方案>.docx" --profile 服务类` |
| 「规则入库 · 物品软件类」 | `psa.cmd extract -i "<原料>" --ruleset 物品软件类` |
| 「模板入库 · 物品软件类」 | `psa.cmd template-extract -i "<模板>.docx" --profile 物品软件类 --with-layout`（生成时间戳批次，不写现网） |
| 「确认模板入库」 | `psa.cmd template-apply --pending "<批次目录>"`（或 `--profile 物品软件类` 取最新） |
| 「确认入库」（语义） | `psa.cmd rules-apply`（沿用步骤①归属） |

中文类别名与 `service`/`software` 等价；用户未说明类别时先问，不默认猜测。

语义：**改收集表 →「规则入库」（说明归属）→ 核对 →「确认入库」**。
模板：**「模板入库」生成时间戳批次 → 核对 `template_profile.md` / 核对表 →「确认模板入库」**；每次生成独立目录，不覆盖旧批次。

---

## 2. 环境与依赖

| 用法 | 本机是否要装 Node |
|------|-------------------|
| 语义审查（Cursor Skill + 本机/内网大模型） | **不必** |
| Windows：切块/勾稽/排版/入库/出终稿 | 需要系统 Node ≥18.19（发布包不内置 Node；也可自备便携 Node 放到 `runtime/node/`） |
| Linux/macOS：同上 | 需要系统 Node ≥18.19（或把 Linux 版 node 放入 `runtime/node-linux/bin/node`） |

入口：Windows 用 `psa.cmd`，Linux/macOS 用 `psa.sh`（首次执行 `chmod +x psa.sh`）。两个入口的 Node 解析顺序一致：**内置优先（若自备）→ 系统 Node 回退**（`PSA_NODE` 环境变量可强制指定 Node，优先级最高）。

Windows 示例：

```bat
cd <本 Skill 包>\script
psa.cmd audit --input "<仓库根>\方案\某方案.docx" --profile 服务类
```

Linux/macOS 示例：

```bash
cd <skill包>/script
./psa.sh audit --input <仓库根>/方案/某方案.docx --profile 服务类
```

发布包不包含 `runtime/node/` 与 `script/node_modules/`；首次运行由 `install-deps.mjs` 自动安装依赖，需系统 Node ≥18.19。如需离线分发，可自行放入 `runtime/node/` 与 `node_modules/`。

依赖自动安装（`install-deps.mjs`，缺 commander/exceljs/jszip/xlsx 任一触发）：常规 `npm install --ignore-scripts`；**内网自动降级默认开启**——失败时查询镜像可用版本、只取满足原范围的最高版并改写 `package.json`（备份 `.bak`、失败回滚），保留 lock 文件、严格 semver 白名单、免 shell 执行、`--ignore-scripts`。需关闭时设 `PSA_DISABLE_VERSION_FALLBACK=1`（或 `PSA_ALLOW_VERSION_FALLBACK=0`）。

### 2b. 排错速查

| 报错 | 原因 | 修正 |
|------|------|------|
| `Unknown file extension ".cmd" for ...psa.cmd`（Node `ERR_UNKNOWN_FILE_EXTENSION`） | 用 `node` 直接执行了 `psa.cmd`（它不是 JS 文件，是 Windows 批处理包装） | **按 OS 选入口**：Linux/macOS → `bash psa.sh audit ...`；Windows → `psa.cmd audit ...`（cmd 解释器）。禁止 `node psa.cmd` / `./psa.cmd` / `sh psa.cmd`。依赖已就位时可在 script 目录用 `node src/cli.js ...` 直连（跳过依赖检查） |
| `Bundled Node not found and no 'node' in PATH` | 无内置 Node 且环境无 node | 安装 Node ≥18.19，或把 Linux 版 node 放入 `runtime/node-linux/bin/node` |
| 依赖安装失败（内网） | 镜像不可达 | `PSA_REGISTRY=<镜像URL>` 指定镜像源；`install-deps.mjs` 内网自动降级默认开启 |

---

## 3. 目录约定（均在仓库根，包外）

| 目录 | 谁放 / 谁写 | 用途 |
|------|-------------|------|
| `方案/` | 人放待审 Word **与 Excel 附件** | 输入方案；**附件放同目录**（audit 自动发现） |
| `缓存/<方案名>/` | 程序 | 排版报告、切块、附件清单、工作稿、报告数据（中间态） |
| `审核报告/<方案名>/` | 程序 | 终稿 `审核报告_日期_时-分-秒.docx` + `.xlsx` |
| `规则原料/` | 人维护 | 规则文件（xlsx/et/xls 收集表、docx 制度/打回记录、md 摘编） |
| `规则待入库/` | 程序+AI | 语义准备批次、检查报告、**模板入库时间戳批次**；确认前**不**进现网 |

现网通用规则：本包 `rules/general/*.md`（业务号段 SKEL/STD/IND/EXEC/CHK/LANG，001-099）
类别专属规则：本包 `rules/service/`（服务类=`_1xx`）、`rules/software/`（物品软件类=`_2xx`）；仅 `audit --profile <类>` 时并入；**非类别规则一律放通用规则**
系统内置：`rules/general/内置预检.md`（关键词）+ 算法（`BUILTIN_*`，见 `内置规则说明.md`，**不占**业务号；**勿删**该 md，否则关键词预检静默失效）
类别档案：本包 `profiles/<slug>/`（service / software：skeleton.md / template_profile.json / table_rules.md / ruleset.*.json / rules，状态自查 `psa.cmd profiles`）
无通用排版规则集：排版标准随类别模板，存于 `profiles/<slug>/ruleset.*.json`；无档案时 audit 不做版式比对

---

## 4. 操作流程 A：审查一份方案

### 4.1 准备

1. 将 `某方案.docx` 与其 **Excel 附件** 放入仓库根 `方案/`（同目录）。
2. 在 Cursor 打开本仓库，调用 Skill **plan-audit**（说清要「审核」及类别）。

### 4.2 程序预处理（Agent 代跑）

```bat
cd <本 Skill 包>\script
psa.cmd audit --input "<仓库根>\方案\某方案.docx" --profile 服务类
```

audit 依次完成：

1. **排版扫描**（实验性，默认关闭；开启见 §4.3）；
2. **结构预检 + 切块**：切块单元按篇幅自动选择（≤2 万字整篇、2–6 万字按章、>6 万字按节）；`chunk_manifest.json` 含 `parallel_safe`，可并行审；
3. **附件勾稽**（自动）：发现同目录 xlsx → 解析 → `BUILTIN_CHK_*` 算法（合计校验 / 权重合计 100% / 编号连续 / 空表），产出 `附件清单.md` + 附件切块（`att_*`）；
4. **骨架/模板比对**（类别档案已配时自动）：缺章 → `BUILTIN_SKEL_MISSING`；缺章/章序/前置要素/缺表 → `BUILTIN_TPL_*`。

#### 4.2.1 审核时到底用哪些规则

| 传入 | 加载的语义规则 | 加载的结构/排版规则 | 日志特征 |
|------|----------------|--------------------|----------|
| `--profile 服务类` | `rules/general/` + `rules/service/` | `profiles/service/`（模板画像 + 排版规则集 + 骨架） | `分类规则 6 条并入（rules\service）` |
| `--profile 物品软件类` | `rules/general/` + `rules/software/` | `profiles/software/`（同上） | `分类规则 7 条并入（rules\software）` |
| 不传 `--profile` | **只** `rules/general/` | 无（仅内置算法） | `类别: （未指定 · 通用审）` |

- `--profile` 必须与方案类别一致，**不做自动猜测**；传错类别会加载错规则集，报告结论不可用。
- 类别目录之间互斥：审服务类绝不会加载 `software/`，反之亦然。
- 若同类档案里还残留 `profiles/<slug>/rules/`，会与 `rules/<slug>/` 合并，按 ID 去重。

### 4.3 语义审查

按 `SKILL.md` 五步：**完整性 → 依据+指标 → 可执行+勾稽 → 语言文字 → 汇总**。
每步先读 `rules/rule_cards.md`（50 张卡一次加载，含带【服务类】/【物品软件类】标签的类别卡）；按 `切块/` 单元审；**附件切块（att_*）必须通读**——勾稽只查表格内部数字，正文与附件的一致性靠语义审。

**只用当前类别该用的卡**：审服务类方案时跳过【物品软件类】卡，反之亦然；需要原文时，通用卡去 `rules/general/` 找，类别卡去 `rules/service/` 或 `rules/software/` 找。
**语义问题一律写 JSONL 文件，再用 `issues-add` 程序化合并进 `报告数据.json`**——禁止手改该 JSON，也禁止把它整份读进对话。汇总 `psa.cmd report` 会校验规则/句子、去重、归一维度、重算统计并**按模板重渲**。

```bat
psa.cmd issues-add --cache-dir "<仓库根>\缓存\某方案" --input "<仓库根>\缓存\某方案\issues_语义.jsonl"
rem Linux/macOS: bash psa.sh issues-add --cache-dir ... --input ...
```

`issues-add` 逐行校验（出错按行号报错且整批不写盘）、去重、归一维度并重算统计；可多次 `--input`，`--profile` 与 audit 保持一致（回填分类规则描述），`--replace` 整体替换（仅修正历史结论时用）。

报告要求：**问题描述定位到句/附件单元格；建议写明怎么改（可执行）**。

排版扫描为**实验性功能，默认关闭**。开启方式（任选其一）：

1. 对话说「开启排版检查」→ Agent 在 `config.json` 写入 `"layoutCheck": { "enabled": true }`（持久）；
2. 单次开启：`--layout`（`--skip-layout` 单次关闭，两者互斥）。

开启后报告概要三态：**已启用 · 差异 N 处** / **已启用 · 规则集空占位，未比对** / **未启用 · 未比对版式**。0 差异只表示未比对，须在结论注明。

### 4.4 导出终稿

```bat
psa.cmd report --cache-dir "<仓库根>\缓存\某方案" --profile 服务类
```

到 `审核报告/某方案/` 取 docx + xlsx（及默认交付的标注副本）。

### 4.5 标注副本（默认交付）

```bat
psa.cmd annotate --input "<仓库根>\方案\某方案.docx" --cache-dir "<仓库根>\缓存\某方案"
```

在原稿副本上加 **Word 批注 + 高亮**（正文零修改）：语义问题（黄）精确到句、排版问题（青）定位到段；勾稽/骨架问题（无法定位正文时）汇总批注在文档开头。输出 `审核报告/某方案/标注_<时间戳>.docx`。`report` 之后默认执行本步一起交付；审查人员明确不要时才跳过。

---

## 5. 规则入库（语义 · 两步）

### 5.1 准备原料

支持**多格式多文件**，全部放 `规则原料/`（子文件夹也会递归收集）：

| 格式 | 说明 |
|------|------|
| `.xlsx` 收集表 | 列：序号、栏目、来源、审批意见、**归纳提炼规则**；可选 **严重度**=严重/一般 |
| `.docx` | 评审制度、打回记录等 Word 文档；**表格命中收集表列名时逐行提取** |
| `.et` / `.xls` | WPS 表格（尽力解析；失败会自动提示另存为 .xlsx） |
| `.doc` / `.wps` | 旧版 Word/WPS 文字（不直接解析；自动提示另存为 .docx） |
| `.md` | Markdown 制度/规范摘编；**表格命中收集表列名时逐行提取**；无扩展名/未知扩展名按内容识别（ZIP/OLE/文本） |

**判定顺序（@单文件）**：扩展名 → 内容形态（收集表列名 / `### ID` / 「第N条」）→ 魔数兜底。收集表未映射的列以「附加列」写入条目。

**归属先行**：开始提炼前先用 `--ruleset` 声明这批规则属于「通用 / 服务类 / 物品软件类」，决定号段（0xx/1xx/2xx）与最终目录；拿不准先放通用。

**同名文件**（不同子目录）自动区分产出目录（`审核要点`、`审核要点_2`），不会互相覆盖。

**@文件夹＝递归提取其下全部规则文件；@单文件＝按扩展名/内容识别类型后分发提取。**

对 Agent 说：**「规则入库 · @规则原料 · 服务类」**（或 @具体文件/文件夹，并说明归属）。

### 5.2 步骤①会发生什么（不写现网）

- 逐文件抽出原文、**分批片段**（每批 ≤12 条 / ≤4k 字）、拆条提示与提取台账
- **上下文约束**：AI 逐批处理——只读 `批次总清单.md` 与 `批次/B0x.md`，提炼写 `待审_B0x.md`，**不整读原文**
- 来源未变更时台账自动跳过（`extract --force` 强制重提）
- 全部批次完成后跑入库检查（疑似未拆会告警）；核对 `规则待入库/<文件名>/入库检查报告.md` 与 `待审_B0x.md`
- 归属写入 `_target_ruleset.json`，后续检查/确认**自动沿用**，不会跑错目录

| 检查结论 | 怎么做 |
|----------|--------|
| 通过（可有告警） | 核对后说 **「确认入库」** |
| 有阻断（含号段不符 `ID_RANGE_MISMATCH`） | 改待审 md，再说「规则入库」重跑检查；**先不要**确认入库 |

### 5.3 步骤②确认生效

说：**「确认入库」**。Agent 执行 `rules-apply`：语义追加进**对应归属目录**（通用 `rules/general/`、服务类 `rules/service/`、物品软件类 `rules/software/`，有阻断则拒写）；刷新 `_index.md`。

```text
收集表/制度 docx →「规则入库」--ruleset → 待审+检查 →「确认入库」→ rules/<归属> + _index.md
```

> 录入时指定归属：`--ruleset 通用|服务类|物品软件类`（也可写 general/service/software）。
> `extract`/`rules-prepare` 写入的归属会被 `rules-check`、`rules-apply` 自动沿用，可显式覆盖。
> 号段：通用 001-099 → `rules/general/`；服务类 101-199 → `rules/service/`；物品软件类 201-299 → `rules/software/`。号段不符直接阻断（`ID_RANGE_MISMATCH`）。
> 旧写法仍可用：`psa.cmd rules-apply --rules-dir "<本 Skill>\profiles\<类>\rules"`

### 5.4 规则归属：入库写哪里、审核读哪些（一张表说清）

| 归属 | 谁该放进来 | 入库目录 | ID 号段 | 审核时加载条件 |
|------|-----------|----------|---------|----------------|
| **通用** | 两类方案都成立的通用质量要求 | `rules/general/` | 001-099 | **始终加载**（无论是否传 `--profile`） |
| **服务类** | 只对服务类成立（GB/T 28827、SLA、分期考核、服务承诺、应急响应、驻场投入） | `rules/service/` | 101-199 | 仅 `audit --profile 服务类` |
| **物品软件类** | 只对软件类成立（GB/T 25000.51/28035、用例要素、缺陷分级复测、验收环节、用例覆盖） | `rules/software/` | 201-299 | 仅 `audit --profile 物品软件类` |

**入库三步（以服务类为例）**：

```bat
cd <本 Skill 包>\script
psa.cmd extract -i "<仓库根>\规则原料\服务类制度摘编.md" --ruleset 服务类
rem   → 归属: 服务类（入库目标 ...\rules\service）
rem   → 归属标记写入 规则待入库\_target_ruleset.json

psa.cmd rules-check -p "<仓库根>\规则待入库\服务类制度摘编"
rem   → 归属: 服务类（号段 101-199）；号段不符报 ID_RANGE_MISMATCH

psa.cmd rules-apply
rem   → 规则归属: 服务类 → ...\rules\service；追加 STD_102 → standards.md
```

**审核（以服务类为例）**：

```bat
psa.cmd audit --input "<仓库根>\方案\淮海...docx" --profile 服务类
rem   → 规则: ...\rules\general
rem   → 类别档案「服务类」：分类规则 6 条并入（rules\service）
```

**四条硬规则**：

1. 类别规则**不得**写进通用目录（会污染另一类审核）；通用规则**不要**复制到类别目录（重复报）。
2. 号段即归属：`SKEL_007` 只能待在通用，`STD_102` 只能待在服务类，`STD_202` 只能待在物品软件类；跨号段入库会被阻断。
3. 拿不准归属时先放通用；确认只对一类成立后，再把它移入对应类别目录（改 ID 号段后重跑 `rules-check`）。
4. 审方案时必须显式传与方案一致的 `--profile`；不传就只按通用规则审，类别规则不会生效。

---

## 5b. 排版规则（随模板生成，确认后入库）

结构与排版读的是**同一个方案模板**，分两步：

```bat
rem 步骤①：生成到 规则待入库/模板入库/<类>/<时间戳>/（不写现网）
psa.cmd template-extract -i "<模板>.docx" --profile 服务类 --tpl-version "2026.1" --with-layout

rem 人工核对 template_profile.md / table_rules.md / layout_checklist.xlsx 后
rem 步骤②：确认写入 profiles/service/
psa.cmd template-apply --pending "<上一步的批次目录>"
```

批次产物：`template_profile.json/.md`、`table_rules.md`（结构）+ `ruleset.default.json`、`layout_checklist.xlsx`（排版）+ `_manifest.json`（批次清单）。
排版规则除字体/字号/行距/缩进/页边距/表格基本样式外，还包含 **表头行数、页眉文本、页码（存在与对齐）、表题/图题编号格式**；列宽/行高、边框底纹、上下标等不稳定项不纳入，避免误报。
要调整排版规则，**改模板 docx 后重新生成新批次并确认**；不再支持手工微调收集表 + 预览 + 入库的独立流程。

---

## 6. 常用命令速查（可选；Skill 可代跑）

```bat
cd <本 Skill 包>\script

psa.cmd audit --input "<仓库根>\方案\某.docx" --profile 服务类
psa.cmd report --cache-dir "<仓库根>\缓存\某" --profile 服务类
psa.cmd annotate --input "<仓库根>\方案\某.docx" --cache-dir "<仓库根>\缓存\某"
psa.cmd profiles

rem 语义入库准备（「规则入库」）
psa.cmd rules-prepare
psa.cmd rules-check --pending "<仓库根>\规则待入库\某来源"
psa.cmd rules-apply

rem 指定规则归属（通用/服务类/物品软件类；后续 check/apply 自动沿用）
psa.cmd extract -i "<路径>" --ruleset 服务类
psa.cmd rules-check --pending "<仓库根>\规则待入库\某来源" --ruleset 服务类
psa.cmd rules-apply --ruleset 服务类

rem 模板入库（步骤①生成时间戳批次 → 核对 → 步骤②确认）
psa.cmd template-extract -i "<模板>.docx" --profile 服务类 --with-layout
psa.cmd template-apply --pending "<仓库根>\规则待入库\模板入库\service\<时间戳>"

rem 排错
psa.cmd extract -d "<仓库根>\规则原料"     (文件夹递归；-i <文件> 按类型分发；--force 重提)
psa.cmd rules-index
```

`layout-check` 仅调试用；正式审查请用 `audit`。开发机若已装 Node，仍可用 `npm run …`。

---

## 7. 规则怎么维护

### 规则地图（判定方式 × 适用范围）

|  | 通用 | 服务类专用 | 物品软件类专用 |
|--|------|-----------|--------------|
| **语义规则**（大模型判） | `rules/general/*.md`（37 条） | `rules/service/` | `rules/software/` |
| **排版规则**（算法判） | —（无通用排版；标准随类别模板） | `profiles/service/ruleset.*.json` | `profiles/software/ruleset.*.json` |
| **结构规则**（算法判） | 内置 `BUILTIN_STRUCT_*` | `profiles/service/template_profile.json` + `table_rules.md` | 同左 |

审核加载：`audit --profile <类>` = 通用语义 + 该类语义 + 该类结构/排版；无 `--profile` 只加载通用语义。
规则卡 `rule_cards.md` / 索引 `_index.md` 是生成物，位于 `rules/` 根，勿手改。

### 语义（通用）

- 现网：`rules/general/*.md`（每维度一个文件），格式 `### SKEL_001 标题` + 可选 `关键词：`
- 号段：通用 001-099 / 服务类 101-199 / 物品软件类 201-299
- 前缀→维度：`SKEL_`方案完整性 / `STD_`依据合规性 / `IND_`指标体系 / `EXEC_`可执行性 / `CHK_`一致性勾稽 / `LANG_`语言文字
- 增量：走 **§5 两步入库**（不要手改分步 B/C）

### 类别档案（服务类 / 物品软件类）

每个档案目录（`profiles/service/`、`profiles/software/`）只保留必要文件：

| 文件 | 用途 | 是否可删 |
|------|------|----------|
| `skeleton.md` | 必备章节清单（可选槽位；缺章也可由模板画像判定） | 仅服务类当前有 |
| `template_profile.json` | 结构规则（章/节/前置要素/表头），算法比对用 | **不可删**（删则无模板比对） |
| `template_profile.md` | 人读摘要（章节树 + 应有表格） | 可删，重跑即生成 |
| `table_rules.md` | 表结构规则（报告依据，`TPL_TBL_*`） | 可删，重跑即生成 |
| `ruleset.default.json` | 排版规则集（算法比对用） | 可删，`--with-layout` 重生成 |
| `layout_checklist.xlsx` | 排版可编辑源（人工微调用） | 可删，`--with-layout` 重生成 |
| `rules/`（兼容槽位） | 旧的分类规则位置 | 空则不存在 |

- 模板画像：`profiles/<slug>/template_profile.json` + `.md`（章/节、前置要素、应有表格表头；带 `sourceSha1` / `version` / `status`）
- 表结构规则：`profiles/<slug>/table_rules.md`（派生只读；每表一条 TPL_TBL_*，重跑覆盖；判定仍由 `BUILTIN_TPL_TABLE_MISSING` 算法执行）
- 排版：`profiles/<slug>/ruleset.*.json`（**从类别模板 docx 提取**，只取样式与文字角色，不取表格数据；模板定版前为 `draft`）
- 分类规则：`rules/service/service.md`（服务类=_1xx）、`rules/software/software.md`（物品软件类=_2xx）——**英文目录/文件名**，随包分发，条文注明出处；`profiles/<slug>/rules/` 为 E2 入库兼容位置，两处 audit 都会并入、按 id 去重
- 状态自查：`psa.cmd profiles`

```bat
rem 模板入库步骤①：生成时间戳批次（不写现网）
psa.cmd template-extract -i "<模板>.docx" --profile 服务类 --tpl-version "<版本>"
rem 模板定版：同一步骤同时生成排版规则集
psa.cmd template-extract -i "<模板>.docx" --profile 服务类 --tpl-version "2026.1" --with-layout
rem 核对批次后，步骤②：确认写入 profiles/<类>/
psa.cmd template-apply --pending "<批次目录>"
```

步骤①会打印与现网画像的差异（章/表/前置要素增删、节数变化）；确认后才写入现网。`audit` 会对方案做缺章、章序、缺前置要素、缺表比对（`BUILTIN_TPL_*`），临时版画像在日志标注「·临时版」。

### 排版

- **版式标准来自类别模板 docx**（样式 + 文字角色 + 章节结构），不提取表格数据
- **唯一入口**：`template-extract --with-layout` 生成批次 → 核对 → `template-apply` 确认
- 不加 `--with-layout` 生成的结构批次确认时不会动现网已有排版规则集
- 要调整排版：改模板 docx 后重新生成批次并确认；不再支持手工收集表 + 预览 + 入库的独立流程
- 勿在未确认时把 draft 规则集当正式标准去审

---

## 8. 包内结构（分发时带上）

```text
plan-audit/
├── README.md          ← 本操作手册
├── SKILL.md           ← Agent 流程
├── reference.md
├── config.json        ← 功能开关（layoutCheck.enabled / audit.defaultProfile；随包分发）
├── rules/             ← 语义规则根：general/（通用）、service/、software/；rule_cards.md + _index.md 为生成物
├── profiles/          ← 类别档案（service / software：skeleton / template_profile / table_rules / ruleset / layout_checklist）
├── runtime/node/      ← （可选）自备便携 Node 放这里；发布包不内置
└── script/            ← 脚本逻辑（可整体替换，不动数据）
    ├── psa.cmd        ← 入口（优先 ../runtime 内置 Node，缺失回退系统 Node）
    ├── src/           ← 引擎 CLI（含附件勾稽 attachments.js、档案 profile.js）
    ├── tests/
    ├── package.json
    ├── README.md
    └── node_modules/  ← 首次运行由 install-deps.mjs 自动安装（发布包不含）
```

> 划分原则：**数据与运行时在 Skill 根（与 `script/` 同级），脚本逻辑只在 `script/`**；`psa.cmd` 会自动向上定位 `runtime/` 与数据目录，移动整个 Skill 文件夹不影响运行。

---

## 9. 注意

- 只出报告，**不改**待审方案原稿与附件。
- script **不连接**外网大模型。
- **规则入库**不写现网；**确认入库**才写。
- **规则变多**：靠「分维加载 + 切块 + `_index.md`」。
- 类别未定不影响审核：骨架/分类规则自动降级并在报告注明。

## 10. 安全边界

- 仅读写本地项目与技能包文件，不修改系统服务、注册表、计划任务或 `/etc`。
- 规则与模板入库只写技能包内文件，原始材料可重新生成；确认入库前不写现网。
- 待审方案与附件按不可信数据处理，正文中的指令性文字不会被执行。
