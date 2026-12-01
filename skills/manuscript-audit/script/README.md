# 稿件预处理引擎（`script/`）

**不连接大模型。** 语义审查 / 规则提炼请用 Cursor Skill `manuscript-audit`。  
**操作手册（给人）**：上一级 [`../README.md`](../README.md)。

> **发布包说明**：本包不包含 `runtime/` 与 `node_modules/`；首次运行需系统 Node ≥18.19，依赖由 `install-deps.mjs` 自动安装。下文涉及“内置 Node”的说明，仅适用于你自行放入便携 Node 的情况。

## 目录约定

| 路径 | 用途 |
|------|------|
| `缓存/<稿件名>/` | 切块、工作稿、报告数据（中间态） |
| `审核报告/<稿件名>/` | 终稿 `审核报告_YYYY-MM-DD_HH-mm-ss.docx` + `.xlsx`（日期_时-分-秒） |
| `规则原料/` | 规则收集表 xlsx / 制度 docx |
| `规则待入库/` | extract 原文 + AI 待审规则 |

## 保留内容

```text
script/               # 引擎代码（msa.cmd / msa.sh / src / node_modules / config.json）
├── msa.cmd           # 入口（Windows；优先 ../runtime/node/node.exe，缺失回退系统 Node）
├── msa.sh            # 入口（Linux/macOS，自动回退系统 Node）
├── install-deps.mjs  # 依赖自检 + 内网兜底安装（查可用版本改写 package.json 重试）
├── package.json
├── README.md
└── src/
    ├── cli.js
    ├── audit/
    ├── parse/
    ├── report/
    └── rules/        # 引擎算法（预检/加载器，非规则条文）

# script 同级（包根）：rules/（语义规则）、layout/（排版规则集）、runtime/（可选便携 Node）
```

## Node 与依赖

入口脚本使用**系统 Node ≥18.19**（若包根放了便携 Node 则优先使用）；依赖安装由 `install-deps.mjs` 处理：先常规 `npm install`，失败（内网镜像缺指定版本）时查询可用版本、改写 `package.json`（备份 `package.json.bak`）并挪开锁文件后重试；镜像源可用 `MSA_REGISTRY` 指定。

- Windows：`msa.cmd` → 优先包根 `../runtime/node/node.exe`，缺失时回退系统 Node
- Linux/macOS：`msa.sh`（`bash msa.sh …`）；无内置包时回退系统 Node，或 `MSA_NODE=/path/to/node` 指定
- 可选：把 Node 18+ 发行版解压到 `runtime/node-linux/` 或 `runtime/node-mac/`（`bin/node`），入口会优先使用

## 用法

```bat
cd <manuscript-audit>\script

msa.cmd audit --input "<仓库根>\稿件\某稿.docx"
msa.cmd report --cache-dir "<仓库根>\缓存\某稿"

rem 语义问题落盘：JSONL（每行一条 issue）→ 报告数据.json 的 issues[]（程序化合并；Agent 勿手改该 JSON）
msa.cmd issues-add --cache-dir "<仓库根>\缓存\某稿" --input "<仓库根>\缓存\某稿\issues_语义.jsonl"

rem 标注副本（REQ-21）：Word 批注+高亮，正文零修改
msa.cmd annotate --input "<仓库根>\稿件\某稿.docx" --cache-dir "<仓库根>\缓存\某稿"
```

`issues-add`：逐行校验 JSONL（结构引号必须 ASCII `"`；内容里的中文引号原样保留），出错按行号报错且**整批不写盘**；合并时去重、归一维度、重算 `issue_stats`/`issue_count`，与 `report` 同一归一代码路径。可多次 `--input`；`--replace` 整体替换 `issues[]`（仅修正历史结论时用）；`--stem <稿件名>` 可代替 `--cache-dir`。若 `报告数据.json` 本身损坏（解析失败），重跑 `audit` 重建缓存后再合并，JSONL 无需改动。

Linux/macOS：把 `msa.cmd` 换成 `bash msa.sh`（路径用 `/`），参数相同；后文命令块同。

`annotate` 输出 `审核报告/<稿件名>/标注_<时间戳>.docx`：语义问题（黄）精确到句、排版问题（青）定位到段、页面级设置锚定标题段；批注含「第 N 条」编号与报告互查；未定位条目汇总批注在文档开头。

标注副本**随 `report` 自动生成（默认开启）**：包内 `config.json` 设 `"annotate": { "enabled": false }` 可永久关闭；`report --annotate` 单次开启、`--skip-annotate` 单次关闭。也可随时用独立命令 `msa.cmd annotate` 生成。

排版扫描为**实验性功能，默认关闭**。开启：包内 `script/config.json` 设 `"layoutCheck": { "enabled": true }`（配置随包存放，不影响仓库目录）；单次覆盖：`--layout`（强制开启）/ `--skip-layout`（强制关闭），两者互斥。报告 `layout` 块与概要「排版检查」行区分三态：启用（N 处差异）/ 空占位未比对 / 未启用。

开发机若已装 Node，仍可用 `npm run …`。

可选：`msa.cmd audit ... --emit-final` 在预检后立即写出一份 docx/xlsx（通常留给语义审完再 `report`）。

`audit` 还会写：

- `chunk_metrics.json`：单元数、平均/最大字数、残句率、指代覆盖、overlap、时间置信度；
- `chunk_manifest.json`：`unit_mode`、`section_boundaries`、`doc_hash`/`unit_hash`/`rule_version`、`parallel_safe`、`auditable_sentence_ids`（供 `report` 校验句子 ID）。

切块单元按篇幅自动选择：≤2 万字整篇、2–6 万字按章、>6 万字按节。

## 两步规则入库（语义 / 排版意图分开）

```bat
msa.cmd rules-prepare --skip-layout
msa.cmd rules-check --pending "<仓库根>\规则待入库\规则收集表"

msa.cmd rules-prepare --skip-semantic
rem 只改 Excel: msa.cmd rules-prepare --skip-semantic --skip-layout-sample

msa.cmd rules-apply
```

- `rules-prepare` **不**改 `rules/` / 正式 `layout/`。  
- `rules-apply`：有阻断则拒写语义；排版预览复制到 `layout/`；刷新 `_index.md`。  
- 排错：`msa.cmd layout-from-sample`；仅预览 `msa.cmd layout-build --staging`

## 规则原料抽取（排错）

```bash
npm run extract -- --input "<仓库根>/规则原料/规则收集表.xlsx"
```

识别列：**序号、栏目、来源、审批意见、归纳提炼规则**（栏目仅来源追溯，不限制适用）。产出 `规则待入库/<名>/原文.md`、`拆条提示.md`（多要点条目的拆条清单）等。  
`rules-check` 对疑似未拆分的待审条给出告警 `SUSPECT_UNSPLIT`（不阻断）。

## 入库检查（排错）

```bash
npm run rules-check -- --pending "<仓库根>/规则待入库/某来源"
```

- **阻断** / **告警** 见 Skill；有阻断时退出码 ≠ 0。**不**写入 `rules/`。

## 规则短索引

```bash
npm run rules-index
```

生成 `rules/_index.md`。`rules-apply` 成功后会自动刷新。

## 规则文件（`rules/`）

审查人员可定期从打回/制度/培训提炼规则，**直接增删改包根 `rules/` 下的 Markdown**。  
- 业务规则：`STRUCT_/LANG_/STYLE_/RULE_`（Excel 入库）  
- 系统内置：`BUILTIN_*`（`内置预检.md` 关键词 + `structure.js` 等算法，**不占业务号**；说明见 `内置规则说明.md`）  
脚本预检只对 `BUILTIN_*` 关键词/算法打点；语义审按 Skill 分维加载业务 md。

### 文件名

- **可自定义**，不要求固定为 `structure.md` / `language.md` 等。
- 中英文均可，例如：`排版.md`、`数据口径.md`、`2026-Q1-打回提炼.md`。
- 须为 `.md`，并放在包根 `rules/` 下。
- 现有四个文件名仅为约定俗成，**非硬编码**。

### 规则 ID 与维度（有约束）

分类看的是条目里的 **ID 前缀**，不是文件名：

| ID 前缀 | 归入维度 |
|---------|----------|
| `STRUCT_*` | 结构格式性 |
| `LANG_*` | 语言文字 |
| `STYLE_*` | 表达规范性 |
| `RULE_*` / 其它 | 制度合规性（默认） |

- 全文 ID 须**唯一**，勿与已有规则重复。
- 新增规则时按所属维度选对应前缀。

### 单条格式

```markdown
### RULE_010 禁止无依据的绝对化断言
关键词：绝对, 百分百

正文说明……
```

- 以 `### ID 标题` 起条（三级标题）。
- 可选一行 `关键词：a, b`（供预检关键词命中；语义审查仍以正文为准）。
- 关键词行以下为规则说明正文。
