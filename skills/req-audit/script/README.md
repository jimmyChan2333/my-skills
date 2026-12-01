# 需求文档审查引擎（`script/`）

**不连接大模型。** 语义审查 / 规则提炼由 Agent 按 Skill 卡执行。
**操作手册（给人）**：上一级 [`../README.md`](../README.md)；入口 Windows `pda.cmd` / Linux·macOS `bash pda.sh`（**禁止** `node pda.cmd`）。

## 目录约定（业务根 = Skill 包父目录）

| 路径 | 用途 |
|------|------|
| `审核工作区/<文档名>/` | **临时运算态**（可安全清理）：切块、附件清单、工作稿、报告数据.json、`修订/`（修订稿_vN.docx / 台账.jsonl / 当前.json / 提案 / 变更块清单）；首次使用自动写 README.txt 引导 |
| `审核结果/<文档名>/<版次>/` | **核心产出**：`初审/` `v2/` `v3/`… 每版次内固定名成品——`审核报告[.docx/.xlsx]`（完整性核对表与评分卡内嵌开篇）、`评审会简报.docx`（会议操作手册）、`标注.docx`（修订版加 `_vN` 后缀，同版次重跑覆盖不堆积）+ `过程数据/` 自动归集快照 |
| `规则原料/` | 规则收集表 xlsx / 制度与打回记录 docx / md 摘编 |
| `规则待入库/` | extract 原文 + AI 待审规则批次（确认前不进现网） |

**版次口径**：`--revision vN`（缺省"初审"）；归集分级——report 节点归基础数据（报告数据/JSONL/进度），RB 三节点（proposal-apply / reaudit / issues-confirm）追加归集 `修订/` 档案到对应版次 `过程数据/`（`issues-confirm` 的确认清单归档到 `修订/<版次>/确认清单_<时间>.json`）；annotate 的落位与 report 同源（同一 `<文档名>/<版次>/`）。
**兼容**：旧工作区目录名 `缓存/<文档名>/` 仍被识别（未迁移不强制改）。

## 包结构

```text
req-audit/
├── rules/           # 语义规则：req/（3xx 通用需求文档）+ req-agent/（4xx Agent 需求文档）；rule_cards.md、_index.md 为生成物
├── profiles/        # 类别档案：req / req-agent（skeleton.md 等）
├── docs/            # 执行卡：review-card-req / rb-card-req / ingest-card-req / grill-card
├── runtime/         # 便携 Node 18.19.0 win-x64（runtime/node/）；Linux/macOS 可放 runtime/node-linux|node-mac/
├── config.json      # 功能开关（layoutCheck.enabled 当前 true）
└── script/
    ├── pda.cmd / pda.sh      # 入口（内置 Node 优先 → 系统 Node ≥18.19 回退）
    ├── install-deps.mjs      # 依赖自检 + 安全安装（镜像 PSA_REGISTRY，降级 PSA_DISABLE_VERSION_FALLBACK=1）
    └── src/
        ├── cli.js             # 25 个子命令注册与编排
        ├── annotate.js        # Word 批注+高亮（正文零修改）
        ├── audit/
        │   ├── unified.js     # 主审查内核
        │   ├── chunker.js     # 切块（≤2万字 whole / 2-6万按章 / >6万按节；表格按行拆可审句）
        │   ├── req_checks.js  # 需求域结构勾稽（DUP_1 句首定义 / AC_1 / AC_2 / EVT_1 / EVT_2）
        │   ├── diff.js        # 句级文本指纹比对（diff-audit）
        │   ├── proposal.js    # 提案引擎 A1-A6（生成/应用/回滚）
        │   └── attachments.js # Excel 附件解析 + 数字勾稽（BUILTIN_CHK_*）
        ├── parse/docx.js      # docx 解析（目录域甄别 / 附录章识别 APPENDIX_RE）
        ├── report/            # audit_report.js 终稿（开篇：完整性核对表/质量评分卡 → 问题清单）· rubric.js 评分计算 · briefing.js 简报
        ├── rules/dimensions.js # 维度/前缀/号段归属唯一事实源
        └── tools/             # 样本生成器（make-large-prd.mjs 等）
```

## 测试（M5 自动化回归）

```bat
cd <req-audit>\script
npm test
```

- 使用 Node 内置 test runner + 系统临时目录 fixture，不读写真实工作区、不联网、不调模型。
- 覆盖：10 路并发提交、零问题批次、台账缺失/中段损坏/尾行损坏、`audit-repair` 补记与幂等、旧区推断索引增量、修订轮 `changed_blocks`、跨块轮、实际覆盖块超限、版次顺序校验、确认清单按版次归集、台账压缩。
- 口径提示：覆盖面护栏按**问题实际命中的正文块**计数，不是按 `--blocks` 声明数；`--dry-run` 判卷不通过时退出码仍为 0，断言以「判卷结论 / 隔离条数 / 未写盘」输出为准。
- 用例文件：`test/resume.test.mjs`；Node ≥18.19。

## 用法（25 个子命令）

```bat
cd <req-audit>\script

rem ── B 流程（审需求文档；--profile 必填）──
pda.cmd audit --input "<业务根>\需求文档\某PRD.docx" --profile 需求文档
rem ①b 断点续审：只读查看覆盖矩阵/配置来源/下一批命令（旧区无台账加 --infer）
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD"
rem 旧区文件多时：首次建推断索引，后续 --infer 只重扫变化文件
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --infer --build-index
rem ② 每批提交带 --round/--batch/--blocks；零问题批次用 audit-mark（或 issues-add --allow-empty）
pda.cmd issues-add --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --round 2 --batch R2_B02 --blocks "块_022,块_023" --input "<业务根>\审核工作区\某PRD\issues_语义_R2_B02.jsonl"
pda.cmd audit-mark --cache-dir "<业务根>\审核工作区\某PRD" --round 2 --batch R2_B03 --blocks "块_025,块_026"
rem ②c 台账异常：按 issue 文件反推补记；--fix-lines 清理损坏行（先备份）
pda.cmd audit-repair --cache-dir "<业务根>\审核工作区\某PRD" --dry-run
pda.cmd audit-repair --cache-dir "<业务根>\审核工作区\某PRD" --fix-lines
pda.cmd report --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --rubric --briefing
pda.cmd annotate --input "<业务根>\需求文档\某PRD.docx" --cache-dir "<业务根>\审核工作区\某PRD"

rem ── RB 流程（修订复审与提案）──
pda.cmd diff-audit --input "<…>_v2.docx" --cache-dir "<业务根>\审核工作区\某PRD" --revision v2
pda.cmd reaudit --cache-dir "<…>\审核工作区\某PRD" --delta "<…>\修订\v2\变更块清单.json" --input "<…>\复审.jsonl" --profile 需求文档 --blocks "块_012,块_013" --batch REV_v2_B01
rem 修订轮覆盖：只按 changed_blocks 计算
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --revision v2
pda.cmd issues-confirm -i "<…>\确认清单.json" -c "<…>\审核工作区\某PRD" --revision v2 --operator 操作人
pda.cmd proposals-add -i "<…>\提案_语义.jsonl" -c "<…>\审核工作区\某PRD"
pda.cmd proposal-apply -c "<…>\审核工作区\某PRD" -i "<…>\确认记录.json" --operator 操作人
pda.cmd proposal-rollback -c "<…>\审核工作区\某PRD" --to v1
pda.cmd report --cache-dir "<…>\审核工作区\某PRD" --profile 需求文档 --revision v2
pda.cmd annotate --input "<当前修订稿>" --cache-dir "<…>\审核工作区\某PRD" --revision v2

rem ── 档案 / 规则入库 / 工具 ──
pda.cmd profiles
pda.cmd extract -i "<业务根>\规则原料\<某>.xlsx" --ruleset 需求文档
pda.cmd rules-check --pending "<业务根>\规则待入库\<某>"
pda.cmd rules-apply
pda.cmd rules-index / rules-check / rules-prepare / rules-apply / template-extract / template-apply / layout-check
```

要点：

- `issues-add` 语义问题 JSONL（每行一条）程序化合并进 `报告数据.json`；句级回链校验、覆盖面阻断（非勾稽/完整性条目一次覆盖超过当前 maxChunks——默认 3、校准后可至 6——整批拒绝）、同句业务 ID 优先于 BUILTIN 自动去重；`--round/--batch/--blocks` 登记已审块，零问题批次用 `--allow-empty` 或 `audit-mark`。
- **断点续审台账**：`审查台账.jsonl` 追加记录 `reviewed_blocks`（含零问题块）与 `found_chunks`；`issues-add`/`audit-mark` 同目录文件锁串行化，并行不丢更新；`audit-status` 只读查看覆盖矩阵与下一批命令，旧区 `--infer` 为低置信度推断；`audit` 有进度默认拒绝清空（`--force-reset` 重建 / `--keep-cache` 保留旧报告数据）；`report` 用 `--strict-coverage`（有待审退出码 2）或 `--partial --reason` 显式生成部分报告。
- **推断索引与修复**：`audit-status --infer --build-index` 写 `审查推断索引.json`（默认不写），后续只重扫 `mtimeMs/size` 变化的 issue 文件，清单变化自动失效；`audit-repair` 从 issue 文件反推缺失批次补记、跳过被拒批次、`--fix-lines` 先备份再清理坏行；台账写入失败会记入 `rejected_batches.log` 并由 `audit-status` 提示修复。
- **修订轮覆盖（M2）**：`reaudit --blocks/--batch` 记录 `changed_blocks/target_blocks/reviewed_blocks`；`audit-status --revision vN` 只按变更块计算，与全量块轮分开展示；`report --revision --strict-coverage` 同步按修订范围门禁。
- **台账轮转（L1）**：`audit-repair --compact [--keep N]` 归档原台账，按轮次/版次折叠为 `ledger_snapshot`，保留最近 N 条原始覆盖事件、非覆盖事件与未归轮提交；重复压缩不反复轮转。
- `report`：开篇结构（概要含结论三态 → 完整性核对表 → 质量评分卡（`--rubric` 内嵌，档位中文）→ 问题清单）+ `--briefing` 简报 docx（会议操作手册：议程时间盒/各角色逐条表态表（AI 修改建议+人工审核建议列）/决策清单/决议模板，不抄报告）；`--revision vN` 输出修订对照（已修复/待确认/仍存在/新增/豁免）。
- `annotate`：语义问题（黄）精确到句、排版问题（青）定位到段；同位置合并批注；`--revision` 只标未解决问题（open/persist/pending_fix）；表格行/附件/骨架问题汇总批注在文档开头；目标被占用时换名另存。
- `audit` 还会写：`附件清单.md`、`chunk_metrics.json`、`chunk_manifest.json`（`auditable_sentence_ids` 句 id 形如 `S1/S301`；附件行 `A<附件号>_<Sheet>_R<行>`）。
- **PROFILE 绑定防线**：audit 把 `profile_slug` 写入缓存 manifest；`issues-add` / `report` 缺 `--profile` 报 `PROFILE_REQUIRED`、类别不符报 `PROFILE_MISMATCH`（`--profile` 校验前置到清缓存之前，防误清）。

## 核心信息台账（阶段 / 耗时 / 续审）

审查全过程信息由 `审查台账.jsonl` 自动沉淀，`audit-status` 只读派生为三阶段台账，无需新增文件或人工维护：

| 阶段 | 自动记录内容 | 写入时机 |
|------|--------------|----------|
| 审前校准 | 数据源（文档路径/哈希/附件清单/块数/句数）、审查规则（类别/目录/规则数/规则 ID/版本）、校验标准（maxChunks/maxParallel/轮次计划/骨架/排版/模板）、校准起止与耗时 | `audit`、`config-set` / `config-calibrate` |
| 审查执行 | 每批次时间节点、轮次/批次/块标签、新增问题数、累计问题、累计覆盖块、板块（一级章节）覆盖、当前下一批 | `issues-add` / `audit-mark` / `reaudit`（每条事件附 `step.gap_min`） |
| 审查收尾 | 报告状态、输出时间、报告目录、docx/xlsx/简报产出物（存在性/字节/mtime）、核心摘要（问题数/严重度/结论/评分卡） | `report`（`annotate` 记标注副本） |

查询方式：

```bat
rem 默认：阶段状态 + 校准基准 + 执行进度 + 报告摘要 + 操作选项
pda.cmd audit-status --cache-dir "<缓存>"
rem 全流程逐步时间线（每一步耗时，分钟级）
pda.cmd audit-status --cache-dir "<缓存>" --full
rem 结构化全量台账（含 timeline/artifacts/integrity/options）
pda.cmd audit-status --cache-dir "<缓存>" --json
```

要点：

- **分钟级耗时**：每条台账事件记录 `step.gap_min`（距上一步）；`audit-status` 汇总阶段耗时、批次耗时、报告耗时与全流程总耗时。
- **基准不可断点**：校准快照随 `audit` 事件落盘；`config-calibrate` 追加 `calibration_config` 事件，展示时以当前生效配置覆盖标准值。旧台账无快照时降级为报告数据推断，并在 `journal.integrity.gaps` 标注“低置信度、建议重审”。
- **续审/重审/调整选项**：`journal.options` 直接给出续审命令、重审（`--force-reset`）、调整数据源、调整规则、调整范围、重新生成报告的可执行命令，用户可自主选择。
- **信息断点体检**：`journal.integrity` 检查校准/执行/收尾是否齐全、报告产出物是否缺失、是否推断模式、是否有未归轮提交；`--full` 与 `--json` 可还原任意时间点状态。

## 排版扫描

实验性功能，本包 `config.json` 当前 `enabled: true`；单次覆盖 `--layout` / `--skip-layout`（互斥）。报告 `layout` 块三态：启用（N 处差异）/ 空占位未比对 / 未启用。

## 语义规则目录与归属

```text
rules/
├── req/         ← 需求文档（301-399；audit --profile 需求文档）
├── req-agent/   ← Agent 需求文档（401-499；audit --profile Agent需求文档 加载 req+req-agent）
├── rule_cards.md ← 生成物（rules-cards/rules-index 刷新，勿手改）
└── _index.md     ← 生成物
```

- 入库归属：`--ruleset 需求文档|Agent需求文档`（或 `req|req-agent`）；号段不符阻断 `ID_RANGE_MISMATCH`。
- 规则 ID 前缀 → 八维：`SKEL_/GOAL_/FUNC_/EDGE_/DATA_/EXEC_/CHK_/LANG_`；`BUILTIN_*` 内置预检不占业务号。

## 类别档案（profiles）

| 槽位 | 文件 | 作用 |
|------|------|------|
| 骨架 | `skeleton.md` | 每行 `- 必备：章节名` / `- 可选：章节名` → audit 自动比对缺章 → `BUILTIN_SKEL_MISSING` |
| 分类规则 | （主位置 `rules/req` 等） | audit `--profile` 时语义审加载 |

未传 `--profile`：audit 拒绝（需求文档域禁用静默降级）；其他类别槽位随用随加（slug 白名单见 `dimensions.js`）。

## Excel 附件勾稽（attachments.js）

- **附件发现**：与文档同目录的 `.xlsx/.xlsm`（排除 `~$`）；`--attachments <路径;路径>` 显式指定。
- **算法**（确定性，`BUILTIN_CHK_*`）：合计/小计行 ≠ 分项求和；权重/占比列合计 ≠ 100%（自动识别 0-1 与 0-100 量纲，容差 0.5 个百分点）；编号列跳号/重复（连续块 ≥4 行才校验）；空工作表。
- 勾稽只查**表格内部**数字关系；正文 ↔ 附件一致性由语义审 `CHK_*` 完成。

## 依赖与 Node

入口使用**系统 Node ≥18.19**（若包根放了便携 Node 则优先使用；Linux/macOS 可解压发行版到 `runtime/node-linux/bin/node` 或 `runtime/node-mac/bin/node`）。发布包不含 `node_modules`；首次运行由 `install-deps.mjs` 自动安装：常规 `npm install --ignore-scripts`；内网自动降级默认开启（失败时查镜像可用版本、取满足范围的最高版并改写 package.json，备份 .bak、失败回滚；严格 semver 白名单、免 shell 执行）。关闭设 `PSA_DISABLE_VERSION_FALLBACK=1`；镜像源 `PSA_REGISTRY`（仅接受合法 http(s) URL）。

## 规则条目格式

```markdown
### EDGE_317 列表页未定义空态
严重度：一般
关键词：列表, 空态

正文说明……
```

- 以 `### ID 标题` 起条；ID 全局唯一、按维度选前缀、号段即归属（3xx/4xx）。
- 可选 `严重度：`（语义审 JSONL 只允许原样引用规则里定义的严重度，禁自拟）与 `关键词：a, b`（预检命中；语义审以正文为准）。
