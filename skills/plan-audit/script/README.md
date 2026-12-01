# 方案预处理引擎（`script/`）

**不连接大模型。** 语义审查 / 规则提炼请用 Cursor Skill `plan-audit`。
**操作手册（给人）**：上一级 [`../README.md`](../README.md)。

> **发布包说明**：本包不包含 `runtime/` 与 `node_modules/`；首次运行需系统 Node ≥18.19，依赖由 `install-deps.mjs` 自动安装。下文涉及“内置 Node”的说明，仅适用于你自行放入便携 Node 的情况。

## 目录约定

| 路径 | 用途 |
|------|------|
| `缓存/<方案名>/` | 切块、附件清单、工作稿、报告数据（中间态） |
| `审核报告/<方案名>/` | 终稿 `审核报告_YYYY-MM-DD_HH-mm-ss.docx` + `.xlsx`（日期_时-分-秒） |
| `规则原料/` | 规则收集表 xlsx / 制度与打回记录 docx / 模板 docx |
| `规则待入库/` | extract 原文 + AI 待审规则 + 模板入库时间戳批次 |

## 保留内容

```text
plan-audit/
├── rules/           # 语义规则（general/service/software；生成物 rule_cards.md、_index.md 在根）
├── profiles/        # 类别档案：service / software（skeleton.md / template_profile.json / table_rules.md / ruleset.*.json）
├── runtime/         # （可选）自备便携 Node；发布包不内置
├── config.json      # 功能开关
└── script/          # 脚本逻辑
    ├── psa.cmd      # 入口（Windows；优先 ../runtime/node/node.exe，缺失回退系统 Node）
    ├── psa.sh       # 入口（Linux/macOS，自动回退系统 Node）
    ├── install-deps.mjs # 依赖自检 + 安全安装（降级默认开启，PSA_DISABLE_VERSION_FALLBACK=1 关闭）
    ├── package.json
    ├── README.md
    └── src/
        ├── cli.js
        ├── profile.js           # 类别档案与骨架比对
        ├── annotate.js
        ├── audit/
        │   ├── unified.js       # 主审查内核
        │   ├── attachments.js   # Excel 附件解析 + 勾稽算法（BUILTIN_CHK_*）
        │   ├── chunker.js
        │   └── chunk_prompt.js
        ├── parse/
        ├── report/
        └── rules/
            ├── dimensions.js    # 维度/前缀/规则归属唯一事实源
            └── ...
```

## Node 与依赖

入口脚本使用**系统 Node ≥18.19**（若包根放了便携 Node 则优先使用；Linux/macOS 可把发行版解压到 `runtime/node-linux/bin/node` 或 `runtime/node-mac/bin/node`）。

依赖安装由 `install-deps.mjs` 处理：`node_modules` 缺 commander/exceljs/jszip/xlsx 任一时自动安装——常规 `npm install --ignore-scripts`；**内网自动降级默认开启**：失败时查镜像可用版本、只取满足原范围的最高版并改写 `package.json`（备份 `.bak`、失败回滚），严格 semver 白名单、保留 `package-lock.json`、`--ignore-scripts`、免 shell 执行。需关闭设 `PSA_DISABLE_VERSION_FALLBACK=1`（或 `PSA_ALLOW_VERSION_FALLBACK=0`）。镜像源用 `PSA_REGISTRY`（或 `MSA_REGISTRY`）指定，仅接受合法 http(s) URL。**发布包不包含 `runtime/node/` 与 `script/node_modules/`；首次运行由 `install-deps.mjs` 自动安装依赖，需系统 Node ≥18.19。如需离线分发，可自行放入 `runtime/node/` 与 `node_modules/`。**

## 用法

```bat
cd <plan-audit>\script

rem --profile 可选；未指定按通用规则降级（骨架/分类规则注明未启用）
psa.cmd audit --input "<仓库根>\方案\某方案.docx" --profile 服务类
psa.cmd report --cache-dir "<仓库根>\缓存\某方案" --profile 服务类

rem 语义问题落盘：JSONL（每行一条 issue）→ 报告数据.json 的 issues[]（程序化合并；Agent 勿手改该 JSON）
psa.cmd issues-add --cache-dir "<仓库根>\缓存\某方案" --input "<仓库根>\缓存\某方案\issues_语义.jsonl" --profile 服务类

rem 标注副本（REQ-21）：Word 批注+高亮，正文零修改
psa.cmd annotate --input "<仓库根>\方案\某方案.docx" --cache-dir "<仓库根>\缓存\某方案"

rem 类别档案状态
psa.cmd profiles

rem 模板入库：步骤①生成时间戳批次（不写现网）→ 核对 → 步骤②确认
psa.cmd template-extract -i "<模板>.docx" --profile 服务类 --with-layout
psa.cmd template-apply --pending "<仓库根>\规则待入库\模板入库\service\<时间戳>"
```

`annotate` 输出 `审核报告/<方案名>/标注_<时间戳>.docx`：语义问题（黄）精确到句、排版问题（青）定位到段；同一位置的多条问题合并为一条批注（头部汇总编号、子项逐条列出），文档级/表格级排版问题单独汇总，附件/骨架问题无法定位正文时汇总批注在文档开头。

排版扫描为**实验性功能，默认关闭**。开启：包内 `config.json` 设 `"layoutCheck": { "enabled": true }`；单次覆盖：`--layout` / `--skip-layout`（互斥）。报告 `layout` 块区分三态：启用（N 处差异）/ 空占位未比对 / 未启用。

开发机若已装 Node，仍可用 `npm run …`。

可选：`psa.cmd audit ... --emit-final` 在预检后立即写出一份 docx/xlsx（通常留给语义审完再 `report`）。

`audit` 还会写：

- `附件清单.md`：附件×Sheet×数据行数盘点（勾稽与语义审范围）；
- `chunk_metrics.json`：单元数、平均/最大字数、残句率、指代覆盖、overlap、时间置信度；
- `chunk_manifest.json`：`unit_mode`（含 `attachment`）、`doc_hash`/`unit_hash`/`rule_version`、`parallel_safe`、`auditable_sentence_ids`（供 `report` 校验句子 ID；附件行 id 形如 `A<附件号>_<Sheet>_R<行>`）。

切块单元按篇幅自动选择：≤2 万字整篇、2–6 万字按章、>6 万字按节。

## 语义规则目录与归属

> 以下目录均位于 **Skill 根**（与 `script/` 同级），不在 `script/` 内。

```text
rules/
├── general/     ← 通用语义规则（001-099；所有方案都加载）
├── service/     ← 服务类专用（101-199；仅 audit --profile 服务类）
├── software/    ← 物品软件类专用（201-299；仅 audit --profile 物品软件类）
├── rule_cards.md ← 生成物：规则卡（通用 + 类别，带【类别】标签）
└── _index.md     ← 生成物：短索引
```

- **审核**：`audit --profile <类>` 加载「`general/` + 对应类别目录」；无 `--profile` 只加载 `general/`。
- **入库**：`--ruleset 通用|服务类|物品软件类` 决定写入哪个子目录、使用哪个号段；`extract`/`rules-prepare` 写入归属标记，`rules-check`/`rules-apply` 自动沿用。
- 号段不符阻断 `ID_RANGE_MISMATCH`；`rule_cards.md` / `_index.md` 由 `rules-index`、`rules-cards` 生成，勿手改。

## 类别档案（profiles）

`profiles/<slug>/` 槽位，随用随加：

| 槽位 | 文件 | 作用 |
|------|------|------|
| 骨架 | `skeleton.md` | 每行 `- 必备：章节名` / `- 可选：章节名`（HTML 注释块不启用）→ audit 自动比对缺章 → `BUILTIN_SKEL_MISSING` |
| 模板画像 | `template_profile.json` | 章/节、前置要素、应有表头 → `BUILTIN_TPL_*` 比对 |
| 表结构规则 | `table_rules.md` | 派生只读（每表一条 `TPL_TBL_*`），由 `template-extract` 重跑覆盖 |
| 排版 | `ruleset.*.json` | audit `--profile` 时使用；无档案则不比对 |
| 分类规则（兼容） | `rules/*.md` | 与 `rules/<slug>/` 等价，两处都并入语义审（按 ID 去重）；**主位置为 `rules/service`、`rules/software`** |

未指定 `--profile` 或档案缺失 → 降级通用审；报告 `profile` 块注明状态。

## Excel 附件勾稽（attachments.js）

- **附件发现**：与方案同目录的 `.xlsx/.xlsm`（排除 `~$`）；`--attachments <路径;路径>` 显式指定。
- **算法**（确定性，`BUILTIN_CHK_*`）：合计/小计行 ≠ 分项求和；权重/占比列合计 ≠ 100%（自动识别 0-1 与 0-100 量纲，容差 0.5 个百分点）；编号列跳号/重复（连续块 ≥4 行才校验）；空工作表（`BUILTIN_SKEL_EMPTY_1`）。
- **定位**：`附件<N>〈文件名〉 · Sheet「名」 · R<r>C<c>`；行条目 id `A<N>_<Sheet>_R<行>` 进入切块供语义审。
- 勾稽只查**表格内部**数字关系；正文 ↔ 附件一致性由语义审对照 `CHK_*` 完成。

## 语义规则两步入库

```bat
rem 通用规则入库
psa.cmd extract -i "<仓库根>\规则原料\<某>.xlsx" --ruleset 通用
psa.cmd rules-check --pending "<仓库根>\规则待入库\规则收集表"

rem 服务类 / 物品软件类规则入库（归属会写入标记，后两步自动沿用）
psa.cmd extract -d "<仓库根>\规则原料" --ruleset 服务类
psa.cmd rules-check --pending "<仓库根>\规则待入库"
psa.cmd rules-apply
```

- `rules-prepare` / `extract` **不**改 `rules/` / `profiles/`。
- `rules-apply`：有阻断则拒写语义；按 `--ruleset`（或标记）写入 `rules/general|service|software`；刷新 `_index.md`。
- 旧写法仍兼容：`--rules-dir profiles\<slug>\rules`（E2 会写到档案兼容槽位，audit 同样并入）。
- 排版规则随模板生成：`template-extract` 只写 `规则待入库/模板入库/<类>/<时间戳>/`，核对后用 `template-apply` 确认写入 `profiles/<slug>/`。

## 规则原料抽取（排错）

```bash
npm run extract -- --input "<仓库根>/规则原料/规则收集表.xlsx"
```

识别列：**序号、栏目、来源、审批意见、归纳提炼规则**（docx 来源直接抽全文与表格）。
产出 `规则待入库/<名>/原文.md`、`拆条提示.md`（多要点条目的拆条清单）等。
`rules-check` 对疑似未拆分的待审条给出告警 `SUSPECT_UNSPLIT`（不阻断）。

## 规则文件（`rules/`）

审查人员可定期从打回/制度/培训提炼规则，走两步入库。
- 目录与归属：通用 `rules/general/`（0xx）、服务类 `rules/service/`（1xx）、物品软件类 `rules/software/`（2xx）
- 业务规则前缀：`SKEL_/STD_/IND_/EXEC_/CHK_/LANG_`（前缀→维度见 `src/rules/dimensions.js`）
- 系统内置：`BUILTIN_*`（`general/内置预检.md` 关键词 + 算法，**不占业务号**；说明见 `内置规则说明.md`）
脚本预检只对 `BUILTIN_*` 关键词/算法打点；语义审按 Skill 分维加载业务 md。

### 文件名

- **可自定义**，不要求固定为 `skeleton.md` / `standards.md` 等；中英文均可，须为 `.md` 放在 `rules/general/`（或 `rules/service`、`rules/software`、`profiles/<slug>/rules/`）下。
- 分类看的是条目里的 **ID 前缀**，不是文件名。

### 规则 ID 与维度（有约束）

| ID 前缀 | 归入维度 |
|---------|----------|
| `SKEL_*` | 方案完整性 |
| `STD_*` | 依据合规性 |
| `IND_*` | 指标体系合理性 |
| `EXEC_*` | 可执行性 |
| `CHK_*` | 一致性勾稽 |
| `LANG_*` | 语言文字 |

- 全文 ID 须**唯一**，勿与已有规则重复。
- 新增规则时按所属维度选对应前缀。

### 单条格式

```markdown
### STD_010 禁止无依据的绝对化断言
关键词：绝对, 百分百

正文说明……
```

- 以 `### ID 标题` 起条（三级标题）。
- 可选一行 `关键词：a, b`（供预检关键词命中；语义审查仍以正文为准）。
- 关键词行以下为规则说明正文。
