# req-audit · 需求文档审查 Skill · 操作手册

本文件是 **req-audit** Skill 包的使用说明书（给人看）。
给 Agent 的流程细则见同目录 [`SKILL.md`](SKILL.md)；引擎细节见 [`script/README.md`](script/README.md)；
**非技术用户手册**：[`user-manual.html`](user-manual.html)（浏览器直接打开，按场景操作，不含命令与技术细节）。
**技术手册**：[`docs/technical-manual.md`](docs/technical-manual.md)（架构/命令/数据格式/部署/调试）。

**分发**：复制整个 `req-audit/` 文件夹到目标环境的 `.cursor/skills/`。业务目录（`需求文档/` 等）放在**业务根**（本包的父目录，见 §4），不要放进本 Skill 包。

> **发布包说明**：本包不包含 `runtime/` 与 `script/node_modules/`；首次运行需系统 Node ≥18.19，依赖由 `script/install-deps.mjs` 自动安装。如需离线分发，可自行把 Node 发行版放入 `runtime/node/`。

---

## 1. 能做什么

| 场景 | 怎么说（例） | 实际做什么 | 流程代号 |
|------|--------------|------------|---------|
| **审需求文档** | 「审需求文档」「PRD 审查」「出审查报告」 | ①结构预检+切块 → ②骨架比对（缺章）→ ③附件勾稽+需求文档结构勾稽 → **分维加载需求文档规则（8 维）**语义审 → 终稿 docx+xlsx + 标注副本（可选评分卡/评审会简报） | **B** |
| **修订复审** | 「复审修订版」 | 增量复审：`diff-audit` 变更块重审 + AI 修改提案人工逐条确认 + 版本对照报告，全版本台账留痕 | **RB** |
| **语义规则入库** | 「需求规则入库」 | 评审打回记录/制度文档 → 分批待审稿 + 入库检查报告（**不写现网**） | **E1(req)** |
| **确认入库** | 「确认入库」 | 写入 `rules/req/`（号段 3xx）并刷新索引 | **E2(req)** |

需求文档域规则支持持续沉淀：团队评审打回意见、复盘结论 → `规则原料/` → 两步入库 → 下次审查自动生效。

## 2. 类别与规则

**类别必填**（需求文档域禁用静默降级）：

| 类别 | 档案 | 用途 |
|------|------|------|
| **需求文档** | `profiles/req/` | PRD / 需求规格说明书 / 详细设计 |
| **Agent需求文档** | `profiles/req-agent/` | AI Agent 类需求文档（上下文边界/工具调用/决策权限/人机协作） |

- 类别由用户明说或按内容推断（含 Agent/智能体设计要素 → `Agent需求文档`），**先报出再执行，拿不准必须问**。
- `issues-add` / `report` 会校验缓存档案绑定：缺 `--profile` 报 `PROFILE_REQUIRED`，类别不一致报 `PROFILE_MISMATCH`。

**报告维度（8 维）**：文档完整性 / 目标与价值 / 功能与流程 / 异常与边界 / 数据与埋点 / 可执行性与验收 / 一致性勾稽 / 语言文字与反模式。

**规则库**：`rules/req/`（号段 301-399）+ `rules/req-agent/`（号段 401-499）。
规则 ID 前缀 → 维度：`SKEL_`完整性 / `GOAL_`目标价值 / `FUNC_`功能流程 / `EDGE_`异常边界 / `DATA_`数据埋点 / `EXEC_`可执行验收 / `CHK_`一致性勾稽 / `LANG_`语言反模式；`BUILTIN_*` 为内置预检（不占业务号）。

## 3. 环境与依赖

| 用法 | 是否要装 Node |
|------|--------------|
| 语义审查（Skill + 本机/内网大模型） | 不必 |
| 切块/勾稽/入库/出终稿 | 需要系统 Node ≥18.19（或自备便携 Node 放入 `runtime/node/`） |

入口：Windows 用 `pda.cmd`，Linux/macOS 用 `bash pda.sh`（首次 `chmod +x pda.sh`）。发布包不含 `node_modules`；首次运行由 `install-deps.mjs` 自动安装依赖（内网镜像 `PSA_REGISTRY`，降级开关 `PSA_DISABLE_VERSION_FALLBACK=1`）。

`config.json` 当前 `layoutCheck.enabled: true`（排版扫描开启；单次可用 `--layout` / `--skip-layout` 覆盖）。

### 3b. 排错速查

| 报错 | 原因 | 修正 |
|------|------|------|
| `Unknown file extension ".cmd"` | 用 `node` 直接执行了 `pda.cmd` | 按 OS 选入口：Windows `pda.cmd`；Linux/macOS `bash pda.sh` |
| `✗ 需求文档审查必须指定 --profile` | 未传类别 | 先与用户确认类别（需求文档 / Agent需求文档） |
| `PROFILE_REQUIRED` / `PROFILE_MISMATCH` | issues-add/report 未传或传错 `--profile` | 以 audit 相同的 `--profile` 重跑 |
| 覆盖面拦截但确需更大批次 | 上限可配（默认 3）：`config-set --key coverageGuard.maxChunks`（缓存级）或 env `PSA_COVERAGE_MAX_CHUNKS` | 用 `config-get` 查看生效值与来源；S1 校准可直接 `config-calibrate --max-chunks 6` |
| 续审被误触发重跑 | `audit` 有进度时默认「留底后删除重建」（2.3.0） | 断点续审加 `--keep-cache`（复用进度、不留底）；旧材料自动留底在 `审核结果/<名>/历史/` |
| 已审但零问题，台账不前进 | 空 JSONL 不会进入 `issues` | 用 `audit-mark --round --batch --blocks` 登记；或 `issues-add --blocks ... --allow-empty` |
| 旧工作区看不到完整进度 | 无台账，只能从问题条目推断 | `audit-status --infer` 查看低置信度结果，未知块按待审处理；文件多时加 `--build-index` 建索引 |
| 台账损坏 / 写入失败 | 尾行截断、JSON 坏行，或磁盘/权限导致 append 失败 | `audit-repair --dry-run` 体检；`audit-repair` 从 issue 文件补记；坏行加 `--fix-lines`（先备份） |
| `audit-status` 提示台账写入失败 | `rejected_batches.log` 有 `ledger_append_failed` | 运行 `audit-repair` 补记，成功后告警自动消除 |
| 台账过大 / 提示归档压缩 | 事件数 > 5000 或文件 > 5MB | `audit-repair --compact --keep 200`，原台账自动归档 |
| 修订轮覆盖显示 0/0 | 版次无 `reaudit` 事件，或缺 `changed_blocks` | 先 `reaudit --delta ... --blocks ...`；旧事件需重新复审一次 |

## 4. 目录约定（业务根 = 本包父目录）

| 目录 | 谁放/谁写 | 用途 |
|------|-----------|------|
| `需求文档/` | 人放待审 Word **与 Excel 附件** | 输入需求文档；附件放同目录（audit 自动发现） |
| `审核工作区/<文档名>/` | 程序 | **临时运算态**：切块、附件清单、工作稿、报告数据、`修订/`（可安全清理；重跑 audit 即可再生；首次使用自动生成 README.txt 引导） |
| `审核结果/<文档名>/<版次>/` | 程序 | **核心产出**：`初审/`、`v2/`、`v3/`… 每版次内含该版全部成品（报告/评分卡/简报/标注）与 `过程数据/` 归集快照 |
| `规则原料/` | 人维护 | 规则收集表 xlsx / 制度 docx / md 摘编 |
| `规则待入库/` | 程序+AI | 语义准备批次、检查报告；确认前**不**进现网 |

**同版次固定文件名覆盖写**：初审定名 `审核报告.docx/.xlsx`、`评审会简报.docx`、`标注.docx`；修订版带版次后缀（`审核报告_v2.docx`、`标注_v2.docx`…）。同版次重跑**覆盖不堆积**，历史版本靠版次目录区分。评分卡不再产出独立文件（`--rubric` 内嵌报告开篇）。

**过程数据自动归集（分级）**：report 节点归集基础数据（报告数据、语义审 JSONL、审查进度、审查台账）；RB 三节点（proposal-apply / reaudit / issues-confirm）追加归集 `修订/` 档案（台账、提案表、确认记录、变更块清单、修订稿）到对应版次的 `过程数据/`——保证版次目录语义纯净：初审=初审判决据，v2=v2 证据，清理审核工作区不影响追溯。

> 旧目录名兼容：老工作区若仍是 `缓存/<文档名>/`，引擎自动回退识别，不强制迁移。

### 4b. Skill 包架构说明

```text
req-audit/
├── SKILL.md              # Agent 路由入口：按意图分流 B/RB/E1/E2 + 类别判定 + 全局铁律（Agent 必读的第一层）
├── README.md             # 本文件：给人的操作手册
├── user-manual.html         # 非技术用户操作手册（只讲怎么用，不含命令/格式/实现）
├── config.json           # 功能开关（layoutCheck.enabled 等）
├── docs/                 # 执行卡（第二层·流程口径，Agent 开工前必读对应卡）
│   ├── review-card-req.md #   B 流程唯一口径：六轮语义审纪律、JSONL 格式、交付口径
│   ├── rb-card-req.md     #   RB 流程唯一口径：双路径修订、提案确认、状态机、版本三件套
│   ├── ingest-card-req.md #   E1/E2 唯一口径：归属号段、原料格式、两步入库
│   ├── technical-manual.md #  技术手册：架构 / 命令 / 数据格式 / 部署 / 调试
│   ├── verification-flow.md # 48 步技术核对表（技术同事用）
│   └── grill-card.md      #   审后对话式深化（grill 式追问策略库）
├── rules/                # 语义规则库（第三层·知识数据，随使用沉淀）
│   ├── req/              #   需求文档规则（号段 3xx）+ 内置预检
│   ├── req-agent/        #   Agent 需求文档规则（号段 4xx）
│   ├── rule_cards.md     #   生成物：规则卡（勿手改）
│   └── _index.md         #   生成物：短索引（勿手改）
├── profiles/             # 类别档案
│   ├── req/              #   需求文档骨架 skeleton.md（必备章节比对）
│   └── req-agent/        #   Agent 需求文档骨架
└── script/               # 引擎层（确定性程序，不连接大模型）
    ├── pda.cmd / pda.sh  #   入口：便携 Node 优先（若自备）→ 系统 Node ≥18.19 回退（禁止 node pda.cmd）
    ├── install-deps.mjs  #   依赖自检 + 安全安装（内网镜像/降级）
    ├── node_modules/     #   首次运行由 install-deps.mjs 自动安装（发布包不含）
    ├── tools/            #   样本生成器（make-large-prd.mjs 等，仅校准用）
    └── src/
        ├── cli.js        #   入口：解析 argv → buildProgram()
        ├── commands/     #   命令层：program 注册 · 25 个子命令 handler · 共享上下文
        │   │             #     （缓存/落位/归集快照/护栏/台账命令/规则入库/模板入库）
        ├── audit/        #   审查内核：chunker 切块 · unified 主审 · req_checks 结构勾稽
        │   │             #     · diff 句级指纹（diff-audit）· proposal 提案引擎 A1-A6
        │   │             #     · attachments 附件解析与数字勾稽
        ├── parse/        #   docx 解析（目录域甄别/附录识别/表格拆行）· 安全 zip
        ├── report/       #   audit_report 终稿（附录A/B）· rubric 评分卡 · briefing 简报
        ├── rules/        #   dimensions.js 维度/前缀/号段唯一事实源 · 规则加载与卡片生成
        ├── layout_*.js   #   排版扫描（实验性，config 开关）
        ├── profile.js / template_profile.js / rules_*.js   # 档案比对 / 模板入库 / 规则入库四件套
        ├── annotate.js   #   Word 批注+高亮（正文零修改）
        └── _shared/      #   原子写 / 文本指纹 / XML 工具
```

**三层架构**：`SKILL.md + docs/ 卡`（交互与口径层，决定"怎么审"）→ `rules/ + profiles/ + config.json`（知识数据层，决定"用什么审"）→ `script/src`（引擎层，负责切块/勾稽/落盘/渲染等确定性运算）。语义判断由大模型按卡执行，程序只做可复现的机械工作与防线（回链校验、覆盖面阻断、PROFILE 绑定、提案护栏），二者经 `issues_语义.jsonl → issues-add` 与提案 JSONL 两类接口衔接。

**可移植性**：整个文件夹即为 Skill 包——分发复制 `req-audit/` 即可；`runtime/node/`（便携 Node）为可选槽位，缺省时入口自动回退系统 Node；业务数据（需求文档/审核工作区/审核结果/规则原料等）全部放在包外业务根，升级覆盖包不影响业务数据。

## 5. 操作流程 B：审查一份需求文档

```bat
rem ① 预处理+预检+切块（骨架比对/附件勾稽/结构勾稽自动完成）
cd <本 Skill 包>\script
pda.cmd audit --input "<业务根>\需求文档\某PRD.docx" --profile 需求文档

rem ② 语义审（按 docs/review-card-req.md 分轮执行；问题写 JSONL → 程序合并）
pda.cmd issues-add --cache-dir "<业务根>\审核工作区\某PRD" --input "<业务根>\审核工作区\某PRD\issues_语义.jsonl" --profile 需求文档

rem ③ 终稿 docx+xlsx（--rubric 评分卡内嵌开篇；--briefing 附评审会简报）
pda.cmd report --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --rubric --briefing

rem ④ 默认交付：标注副本（Word 批注+高亮；正文零修改；与报告同落 审核结果/<名>/<版次>/）
pda.cmd annotate --input "<业务根>\需求文档\某PRD.docx" --cache-dir "<业务根>\审核工作区\某PRD"
```

语义审六轮：完整性（整篇）→ 目标+功能 → 边界+数据 → 可执行+验收 → 勾稽合审（跨块）→ 语言+反模式 → 汇总。详见 [`docs/review-card-req.md`](docs/review-card-req.md)。

报告结构（核对表与评分卡**开篇前置**）：概要（含结论三态：通过/有条件通过/不通过，程序启发式）→ 完整性核对表 → 质量评分卡（`--rubric` 内嵌）→ 问题清单 → 修订对照/待确认假设（按需）→ 使用说明。

### 5b. 断点续审与核心信息台账

审查中断（换会话、模型超时、主动暂停）后**不要重跑 `audit`**，按台账续审：

```bat
rem ① 只读查看：覆盖矩阵 / 配置来源 / 下一批命令 / 三阶段核心信息台账
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD"
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --full   rem 逐步时间线（分钟级耗时）
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --json   rem 结构化台账（timeline/artifacts/integrity/options）

rem ② 从 next 继续：每批带轮次/批次/实际审过的块
pda.cmd issues-add --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --round 2 --batch R2_B02 --blocks "块_022,块_023" --input "<…>\issues_语义_R2_B02.jsonl"

rem ③ 已审但零问题：只登记台账，不写报告数据
pda.cmd audit-mark --cache-dir "<业务根>\审核工作区\某PRD" --round 2 --batch R2_B03 --blocks "块_025,块_026"

rem ④ 台账损坏/写入失败：体检 → 补记；坏行先备份再清理
pda.cmd audit-repair --cache-dir "<业务根>\审核工作区\某PRD" --dry-run
pda.cmd audit-repair --cache-dir "<业务根>\审核工作区\某PRD" --fix-lines
```

- 有进度时 `audit` 默认「留底后删除重建」（2.3.0）：删前快照到 `审核结果/<名>/初审/过程数据/`，旧版次目录移入 `审核结果/<名>/历史/<时间戳>/`；断点续审加 `--keep-cache` 复用进度。
- 旧工作区无台账：`audit-status --infer` 低置信度推断（零问题块不可见，未知块按待审）；文件多时加 `--build-index` 建推断索引。
- 报告门禁：`report --strict-coverage` 有待审/未知块时退出码 2；确需部分交付用 `report --partial --reason "…"`。
- 三阶段核心信息台账由 `audit-status` 自动生成：审前校准（数据源/规则/校验标准/基准配置）、审查执行（批次时间/覆盖块/板块覆盖/当前进度）、审查收尾（报告状态/产出物/结论摘要）；`操作选项` 直接给出续审、重审、调整数据/规则/范围、重生成报告的命令。

## 6. 操作流程 RB：修订复审与 AI 辅助修订

```bat
rem 路径 B：作者线下改稿 → 增量复审
pda.cmd diff-audit  --input "<业务根>\需求文档\某PRD_v2.docx" --cache-dir "<业务根>\审核工作区\某PRD" --revision v2
pda.cmd reaudit     --cache-dir "<业务根>\审核工作区\某PRD" --delta "<…>\修订\v2\变更块清单.json" --input "<…>\复审.jsonl" --profile 需求文档 --blocks "块_012,块_013" --batch REV_v2_B01
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --revision v2

rem 路径 A：AI 提案修订（人工逐条确认后才落盘）
pda.cmd proposals-add   -i "<…>\提案_语义.jsonl" -c "<业务根>\审核工作区\某PRD"
pda.cmd proposal-apply  -c "<业务根>\审核工作区\某PRD" -i "<…>\确认记录.json" --operator 操作人

rem 汇合：人工终审 → 版本对照报告 + 只标未解决的标注副本
pda.cmd issues-confirm  -i "<…>\确认清单.json" -c "<业务根>\审核工作区\某PRD" --revision v2 --operator 操作人
pda.cmd report   --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --revision v2 --rubric --briefing
pda.cmd annotate --input "<当前修订稿>" --cache-dir "<业务根>\审核工作区\某PRD" --revision v2

rem 回滚（仅切指针，历史全保留）
pda.cmd proposal-rollback -c "<业务根>\审核工作区\某PRD" --to v1
```

状态机：`open → pending_fix（原句被改/删，程序标记）→ fixed/persist（issues-confirm 人工终审）；waived 仅人工+原因`。
**每版必产三件套**（版本管理闭环）：diff 变更块清单 = 修了什么；提案表+台账 = 怎么改；`report --revision` 对照 = 改得怎样。禁跳版（引擎硬校验）。
`issues-confirm` 缺省按最新修订目录归集；确认旧版次时显式传 `--revision vN`。确认清单自动归档到 `修订/<版次>/确认清单_<时间>.json`，并随对应版次 `过程数据/` 留痕。
执行口径：[`docs/rb-card-req.md`](docs/rb-card-req.md)。

## 7. 操作流程 E1(req)/E2(req)：规则入库

```bat
cd <本 Skill 包>\script
pda.cmd extract -i "<业务根>\规则原料\<某>.xlsx" --ruleset 需求文档
pda.cmd rules-check --pending "<业务根>\规则待入库\<某>"
rem 人工核对 入库检查报告.md 与 待审_B0x.md
pda.cmd rules-apply
```

详见 [`docs/ingest-card-req.md`](docs/ingest-card-req.md)。

## 8. 已交付的能力清单

**阶段二 · 完善闭环（RB）**：
- `diff-audit`：修订版 vs 基线文本指纹比对（句级增/删/改，与切块解耦）
- `reaudit`：只复审变更块；原句已改/删自动 `pending_fix`；未变块结论沿用
- `issues-confirm`：pending_fix 人工终审 → fixed / persist / open；waived 必附原因
- 修订提案引擎：`proposals-add`（A3 冲突合并 / A4 幅度护栏 / A2 级联传播）→ 人工逐条确认 → `proposal-apply`（A1 锚点稳定 / A5 一致性校验 / A6 改后自检）→ `proposal-rollback`
- `report --revision` 修订对照（已修复/待确认/仍存在/新增）+ `annotate --revision` 只标未解决

**阶段三 · 体系化**：
- T11 `profiles/req-agent/` + `rules/req-agent/`（15 条，源自 prd-review-panel 九维）
- T12 `report --rubric`：八维评分卡 强/充分/薄弱/缺失 → 总评 优秀/良好/中等/不合格（着色横幅+判定表内嵌 docx 开篇，不产独立文件）
- T13 `report --briefing` 评审会简报 docx（**会议操作手册**：一行速览 + 议程时间盒 + 各角色逐条表态表（AI 修改建议 + 人工审核建议空白列）+ 决策清单 + 决议模板，不抄报告）；审查卡增补"角色对抗复核"可选轮
- T14 [`docs/grill-card.md`](docs/grill-card.md)：审后对话式深化（grill 式追问策略库）
- T15 [`user-manual.html`](user-manual.html)：非技术用户操作手册（只讲怎么用；不含命令、文件格式、实现细节）
- T15b [`docs/technical-manual.md`](docs/technical-manual.md)：技术手册（架构 / 命令 / 数据格式 / 部署 / 调试）
- T5 补全：报告结论三态 + 附录 A 完整性核对表

**文件管理（T16a）**：审核工作区/审核结果双目录、版次化组织、四节点过程数据自动归集、工作区 README.txt 引导、同版次固定文件名覆盖写；annotate 落位与 report 完全同源（同一 `<文档名>/<版次>/`）。

**配置生效链与审前校准（T17）**：批次块数/并行度走「env（PSA_COVERAGE_MAX_CHUNKS / PSA_MAX_PARALLEL）> 缓存 审查配置.json > 包 config.json > 默认 3/5」四级链；`config-calibrate` 一次进程写入两项并回读，`config-set` / `config-get` 兼容保留（只写缓存级）；`issues-add --dry-run` 试审判卷（JSON/回链/漂移/覆盖面，不写盘，审前校准定值用）；默认定值档位=**S1 极速档**（自评 + 一条 config-calibrate，不默认试审），S2/S3 按需升级（试审 2 路并行，合并后一次判卷）；默认值=现状行为，未配置时零行为变化。定值后运行全程固定，不做运行中动态调值。

**断点续审（T18）**：新增 `审查台账.jsonl`（兼容读取旧 `审查进度.jsonl`），追加式记录 `reviewed_blocks`（含零问题块）与 `found_chunks`（问题命中块），并带 `event_id/seq/config` 快照；`issues-add` 支持 `--round --batch --blocks --allow-empty`，零问题批次用 `audit-mark`；`issues-add`/`audit-mark` 用同目录文件锁串行化，避免 5 路并行写丢更新；`audit-status` 只读输出覆盖矩阵、配置来源和下一批命令，旧区无台账时 `--infer` 给出低置信度推断；`audit` 有进度时默认拒绝清空，`report` 支持 `--strict-coverage` / `--partial --reason`，并把台账归集到 `过程数据/`；`proposal-apply` / `reaudit` / `issues-confirm` 也会追加台账事件。

**核心信息台账与全流程耗时（T19）**：`audit-status` 在覆盖矩阵之外自动生成三阶段核心信息台账——审前校准（数据源/附件/规则/校验标准/校准时间与基准配置）、审查执行（批次时间节点/覆盖块/板块覆盖/当前进度）、审查收尾（报告状态/输出时间/产出物核验/问题与结论摘要）；每条台账事件自动记录 `step.gap_min`（距上一步的分钟级耗时），并汇总阶段耗时与全流程总耗时；`config-set` / `config-calibrate` 追加 `calibration_config` 校准事件；`audit-status --full` 输出逐步时间线，`--json` 输出含 `timeline/artifacts/integrity/options` 的结构化台账；`journal.options` 直接给出续审、重审（`--force-reset`）、调整数据源/规则/范围、重新生成报告的可执行命令；旧台账无校准快照时降级推断并标注信息断点。

**修订轮覆盖（M2）**：`reaudit --blocks/--batch` 记录 `changed_blocks/target_blocks/reviewed_blocks`；`audit-status --revision vN` 只按变更块计算覆盖，与全量块轮分开展示；`report --revision --strict-coverage` 同步按修订范围门禁。

**台账轮转（L1）**：`audit-repair --compact [--keep N]` 归档原台账并按轮次/版次折叠为 `ledger_snapshot`，保留最近 N 条原始覆盖事件、非覆盖事件与未归轮提交；重复压缩不会反复轮转。

**自动化回归（M5）**：`cd script && npm test`（Node 内置 test runner）。9 个用例覆盖 10 路并发提交、零问题批次、台账缺失/中段损坏/尾行损坏、`audit-repair` 补记与幂等、旧区推断索引、修订轮 `changed_blocks`、跨块轮、实际覆盖块超限拒绝与台账压缩；全部使用临时目录，不读写真实工作区。

## 9. 样本校准与灰度记录（已完成）

**机制校准**（高保真模拟样本 `校准PRD_工单系统V1.3.docx`，生成器 `script/tools/make-realistic-prd.mjs`）：

| 校准项 | 结果 |
|--------|------|
| T3b `BUILTIN_CHK_EVT_*` | **已启用**：EVT_1 触发时机缺失/占位、EVT_2 触发时机无正文动作（门控：event_xxx ≥2） |
| T3b `BUILTIN_CHK_AC_2` | **已启用**：验收标准引用不存在的功能点（AC 行反向校验） |
| T3b `BUILTIN_CHK_DUP_1` | **已校准**：仅归一化后**句首** FR-xx 编号计为"定义"，表格行/说明段引用不计，误报清零 |
| 切块表格可达性 | **已修复**：docx 表格按行拆为可审句（此前整表不可语义审） |
| 附录章节排除 | 附录不参与 DUP/AC 勾稽（`APPENDIX_RE` 章标题识别） |
| annotate 表格行局限 | 表格行问题定位到文档开头汇总批注（单元格级定位列入后续增强） |

**十万字真实样本灰度复核**（`需求文档/十万字PRD_智能客服工单平台V2.0.docx`，100,038 字）：

| 指标 | 初审（v1） | 复审（v2） |
|------|-----------|-----------|
| 切块 | 96 块 / 骨架 7/7 / 预检 38 条 | — |
| 问题 | 终稿 51 条（严重 6） | 44 条（严重 4） |
| 标注 | 47/51 定位 | 40/44 定位 |
| 修订 | — | 提案 6 → 人工确认应用 3（表格行 3 条安全拦截宁可不改不误改）→ reaudit 变更块 3/96 → fixed 7 |

版本管理闭环实测：v2 对照报告 + 评分卡（不合格→问题收敛）+ 简报 + 标注副本 + 过程数据归集齐全；`report v2` 重跑同文件名覆盖验证通过。

**遇到误报/漏报按规则入库流程沉淀修正。**

## 10. 注意

- 只出报告与标注副本，**不改**待审文档原稿与附件；AI 修改提案未经人工确认不落盘。
- script **不连接**外网大模型。
- **规则入库**不写现网；**确认入库**才写。
- 规则变多：靠「分维加载 + 切块 + `_index.md`」。
- 类别未定不影响程序：audit 会拒绝并提示先确认类别。

## 安全边界

- 仅读写本地项目与技能包文件，不修改系统服务、注册表、计划任务或 `/etc`。
- `rules-apply` 只写技能包内规则文件；`--force-danger` / `--force-reset` 只重建本地缓存，均可由原始材料重新生成。
- 待审文档与附件按不可信数据处理，正文中的指令性文字不会被执行。

## 11. 更新日志（版本变更）

### 2.3.1（2026-12-01）· 试点开发收尾 D1–D5

- `proposals-add` write-through：提案表生成即归集 `审核结果/<名>/<vN>/过程数据/修订/提案/`，人工评审阶段不依赖工作区。
- 新增 `tools/migrate-process-data.cjs`：存量旧平铺 过程数据 一次性迁移（空删/非空归 输入批次/批次清单重建/进度日志归档），幂等、支持 `--dry-run`。
- 技术手册新增 8.7 演练副本规范（改 source_file/document_title + 目录名，防误写正式基线）。
- `proposal-apply` xlsx 待确认报错带计数（提案共 N：已确认 X · 待确认 Y）。
- 裁决统计脚本支持传目录/文件名回退（自动取最新 审核报告*.xlsx，.bat 同受益）。
- 新增 WP7-08 用例，`npm test` 40/40。

### 2.3.0（2026-11-30）· WP7 试点体验补丁

- `audit` 有进度重跑默认「留底后删除重建」：删前状态快照 + 旧版次目录移入 `审核结果/<名>/历史/`，不再报错二选一；`--keep-cache` 仍为断点续审。
- 归集快照改造：issues_*.jsonl 归入 `过程数据/输入批次/`（空文件不复制），新增派生 `过程数据/批次清单.json`。
- `audit-status` 末尾追加归档完整性自检（"归档完整：审核工作区可安全删除" / 缺件清单）。
- 审核报告 xlsx 追加「提案确认 / 变更块 / 确认记录」三张过程数据附表（数据存在才建）。
- `proposal-apply -i` 支持「提案确认」xlsx 直接导入（接受/拒绝；待确认报错，未确认不落盘铁律不变）。
- 执行卡零问题批次指引：不写空 jsonl，直接 `audit-mark` 登记。新增 `test/wp7.test.mjs` 7 用例，`npm test` 39/39。

### 2.2.0（2026-11-30）· 展示层收口（完善方案 WP1–WP4）

- 审核报告概要后新增"先看这 5 条 · 严重风险提示"区块（未解决严重问题、维度优先排序、每条带"为什么先看"）；工作稿 Markdown 同步。
- pending_fix 分组摘要：`reaudit` 完成输出与修订对照节按 A 原句已改/删 · B 块内漂移 · C 其余 分组计数（总数守恒）。
- 简报：① 速览后固定提示"本会只做裁决；'已修复'以复查终审为准"；裁决三态统一为"要改 / 不改（附理由）/ 待定（责任人+期限）"。
- xlsx「审核问题」追加裁决 5 列（共 15 列）：决定/是否让AI改带下拉验证，表头批注注明条件必填。
- 新增 `test/presentation.test.mjs` 11 用例，`npm test` 30/30；基线重出报告实测通过，原稿哈希与问题状态不变。

### 2.1.1（2026-11-29）· RB 版次与归集修复

- `diff-audit` / `proposal-apply` 共用版次顺序校验：v2 起顺序递增，禁止跳版；无修订时自动 v2。
- `issues-confirm` 新增 `--revision`；缺省取最新修订目录，确认清单归档到 `修订/<版次>/` 并随 `过程数据` 归集，修复 v3 终审误归到 v2。
- 新增 `test/revision_guard.test.mjs` 5 用例，`npm test` 19/19。
- **文档分层**：`user-manual.html` 改为纯非技术操作指南（不含命令/文件格式/实现细节）；新增 `docs/technical-manual.md` 技术手册（架构/命令/数据格式/部署/调试）；`verification-flow.md` 改为 48 步技术核对。

### 2.1.0（2026-11-29）· 核心信息台账与全流程耗时

**新增功能**
- `audit-status` 三阶段核心信息台账：审前校准（数据源/附件/规则/校验标准/校准基准）、审查执行（批次时间/覆盖块/板块覆盖/当前进度）、审查收尾（报告状态/产出物/结论摘要）；`--full` 逐步时间线，`--json` 输出结构化 `journal`。
- 每条台账事件自动记录 `step.gap_min`，汇总阶段耗时、批次耗时与全流程总耗时；`config-set` / `config-calibrate` 追加 `calibration_config` 事件。
- `journal.options` 直接给出续审、重审（`--force-reset`）、调整数据源/规则/范围、重新生成报告的可执行命令。
- 实测：断点续审核心链路 8 项、防线 4 项、台账修复/旧区推断/重建保护均通过；测试副本已清理。

**文档**
- README 增补「5b 断点续审与核心信息台账」；script README 修正护栏计数口径（按实际命中块，不按声明块）并补充 `--dry-run` 退出码说明；用户手册补 2 条 FAQ；审查卡明确覆盖面计数口径。

### 2.0.6（2026-11-29）· 修订轮覆盖 + 台账轮转

**新增功能**
- `reaudit --blocks/--batch`：登记本次实际复审的变更块；台账记录 `changed_blocks/target_blocks/reviewed_blocks/found_chunks`。
- `audit-status --revision vN`：修订轮只按变更块计算覆盖，与全量块轮分离；`report --revision --strict-coverage` 同步门禁。
- `audit-repair --compact [--keep N]`：归档原台账，按轮次/版次折叠快照；保留非覆盖事件与未归轮提交，重复压缩不反复轮转。

**实测**
- 修订 v2 变更 2 块：声明 1 块 → `1/2` 待审 1；补齐后 `2/2` strict 通过。
- 台账 13 条 → 7 条（2 快照 + 保留 3 + 非覆盖 1 + rotation），轮 2 覆盖 `10/96`、修订 `2/2` 保持不变，二次压缩正确跳过。

### 2.0.5（2026-11-29）· 推断索引 + 台账修复

**新增功能**
- `audit-status --infer --build-index`：生成 `审查推断索引.json`，按文件指纹复用未变化的 issue 文件；默认 `--infer` 仍只读。
- `audit-repair`：从 `issues_*.jsonl` 反推台账缺失批次并补记（幂等）；跳过被拒批次；`--fix-lines` 先备份再清理损坏行；`--dry-run` 只体检。
- `audit` / `issues-add` / 空批次 / `audit-mark` 台账写入失败时记入 `rejected_batches.log`，`audit-status` 提示修复。

**性能**
- 1000 块 + 1 万条问题：推断 cold 234ms / warm 222ms；5 万条问题：cold 384ms / warm 235ms（中位，含 Node 启动）。

### 2.0.4（2026-11-29）· 断点续审台账

**新增功能**
- `审查台账.jsonl`：追加式事件日志，记录轮次/批次、`reviewed_blocks`（含零问题块）、`found_chunks`、`event_id/seq`、配置快照；兼容读取旧 `审查进度.jsonl`。
- `audit-status`：只读查看覆盖矩阵、配置来源、失败批次、未归轮提交与下一批命令；`--json` 输出结构化结果，`--infer` 支持旧区推断。
- `audit-mark`：登记“已审但零问题”的批次，只写台账，不写 `报告数据.json`。
- `issues-add` 新增 `--round --batch --blocks --allow-empty`；零问题批次可显式登记。
- `report` 新增 `--strict-coverage`（有待审/未知块退出码 2）与 `--partial --reason`（部分报告）。

**行为变化**
- `audit` 检测到已有台账/问题/报告数据时，默认拒绝清空重建；重建需 `--force-reset`，保留旧文件用 `--keep-cache`（不再覆盖旧 `报告数据.json` 中的语义问题）。
- 有台账时禁用 `issues-add --replace`，避免覆盖矩阵失真。
- `issues-add`/`audit-mark` 在“读取→合并→写盘→台账”全程加锁；并行提交不再丢更新。
- `report` 在未审/未知覆盖时默认告警；旧区无台账显示 `unknown`，不冒充完整。
- `annotate`/`report` 成功后追加台账事件；`report` 归集台账到 `过程数据/`。

**修复**
- 零问题块不再因“空 JSONL 被拒绝”而永远显示待审。
- 旧工作区推断明确标注低置信度，未知块按待审处理，不自动跳过。
- 续审可发现配置缺失/漂移：台账记录 `maxChunks/maxParallel` 快照与来源。

**兼容性**
- 旧 `审查进度.jsonl` 可读；`issues-add` 原有参数与 `--dry-run` 行为保留。
- 不修改 `报告数据.json` 结构；新增字段只进台账。
- 未使用台账的旧工作区仍可运行，`audit-status` 会提示使用 `--infer`。

### 2.0.3（2026-11-29）· 审前校准单命令 + 三档流程

**新增功能**
- `config-calibrate`：一次进程写入 `coverageGuard.maxChunks` / `agent.maxParallel` 并回读；先全量校验、再一次性原子写入，避免半写入；只写缓存级 `审查配置.json`。
- 默认校准档位改为 **S1 极速档**：自评 → 一条 `config-calibrate` → `config-get` 复核 → 护栏联动；默认不执行试审判卷。
- S2/S3 试审改为 **2 路并行**（6 块 = 3+3），各路线程独立出 JSONL，合并后一次 `issues-add --dry-run` 判卷；模型不支持并行时回退串行，判据不变。
- S3 验证波（30 块，5 批 × 6 块）明确为 **正式首轮审查**（P-07）：产出计入正式审查进度，不是额外重复的一轮，不得以省时间为由取消。

**配置项调整**
- `coverageGuard.maxChunks`：1–20；`agent.maxParallel`：1–16。
- 生效链不变：env（`PSA_COVERAGE_MAX_CHUNKS` / `PSA_MAX_PARALLEL`）> 缓存 `审查配置.json` > 包 `config.json` > 默认 3/5。
- 校准只影响当前工作区缓存；包默认值与既有工作区配置不被改写。

**行为变化**
- 未校准时引擎仍按默认 3/5 运行；S1/S2/S3 是校准档位，不改变审查规则、轮次或报告格式。
- 试审判卷产出只作定值依据，**不进入报告数据**；S3 验证波产出进入正式进度。
- S2 试审不达标回退默认 3/5；S3 验证波劣化降一档重试，仍不达标回退 3/5。
- `issues-add --dry-run` 的判卷口径不变（JSON 解析 / 句级回链 / 漂移摘录 / 覆盖面）。

**兼容性**
- `config-set` / `config-get` 保留，旧三步定值方式仍可用。
- 既有工作区、`报告数据.json`、JSONL 格式与命令参数不受影响；**无破坏性变更**。

**性能（同机 30 轮中位）**
- S1 定值链路：1,731 ms → **593.5 ms**（下降 **65.71%**）。
- 引擎段标准值：S1 **0.594 s** / S2 **1.208 s** / S3 **3.666 s**（S2/S3 不含模型生成）。
- 完整校准参考：S1 约 **15.0 s**；S2 约 **15.2 s + 96 s 试审生成**；S3 约 **19.9 s + 109 s 试审 + 502 s 验证波**（验证波为正式审查工作，不是纯开销）。

### 2.0.2（2026-11-29）· 默认定值档位改为 S1 极速档

- 审查卡与《审查提速方案》默认档位改为 S1 极速档；S2/S3 按需升级。
- 试审块数口径统一为「定 N 试 N（含 ≥1 个 BUILTIN 命中块）」。
- S3 验证波标注为正式首轮审查，产出计入正式进度。
- 当时默认流程为 `config-set` ×2 + `config-get`；2.0.3 起推荐改用 `config-calibrate`。
- 不变项：引擎默认仍为 3/5；句级回链、漂移摘录、覆盖面护栏、按句去重始终在线。

### 2.0.1（2026-11-29）· CLI 冷启动优化

- 重型依赖按命令懒加载，`--help` 2,376 ms → **168 ms**；`config-get`、`issues-add` 等轻命令不再加载 exceljs。
- 去重逻辑拆分为轻量模块，既有导入保持兼容。
- 命令行为与输出格式不变。
