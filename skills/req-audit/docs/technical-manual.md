# 需求文档审查 · 技术手册

> 适用版本：req-audit 2.3.1 ｜ 更新日期：2026-12-01
>
> 读者：开发、部署、维护、技术评审人员。
>
> 本文只讲技术实现与操作接口，不承担用户教学。非技术用户请阅读 [`user-manual.html`](../user-manual.html)。

---

## 1. 文档边界

| 文档 | 受众 | 内容 | 不应包含 |
|---|---|---|---|
| [`user-manual.html`](../user-manual.html) | 非技术用户 | 场景操作、报告阅读、会议裁决、中断续审、常见问题 | 命令、代码、文件格式、架构、部署、调试 |
| **本文件** | 技术同事 | 架构、环境、命令、数据格式、流程实现、测试调试 | 面向普通用户的操作教学 |
| [`verification-flow.md`](verification-flow.md) | 技术同事 | 48 步技术核对表（初审/续审/修订） | 用户教学 |
| [`review-card-req.md`](review-card-req.md) | Agent/技术审查 | B 流程执行口径、六轮规则、JSONL 纪律 | 用户操作 |
| [`rb-card-req.md`](rb-card-req.md) | Agent/技术审查 | RB 流程、状态机、提案引擎、版本三件套 | 用户操作 |
| [`ingest-card-req.md`](ingest-card-req.md) | Agent/技术审查 | 规则入库 E1/E2 | 用户操作 |
| [`../script/README.md`](../script/README.md) | 引擎开发/维护 | 命令实现、测试、性能、排错 | 用户操作 |
| [`../README.md`](../README.md) | 交付/运维 | 安装、目录约定、流程总览、FAQ | 纯用户教学 |

**边界规则**：用户手册不出现命令、参数、文件格式、代码路径、实现逻辑；技术手册不重复用户话术，只描述接口、数据与实现。

---

## 2. 系统架构

### 2.1 三层结构

1. **交互与口径层**：`SKILL.md` + `docs/*-card.md`，决定“怎么审、按什么纪律审”。
2. **知识数据层**：`rules/`、`profiles/`、`config.json`，决定“用什么规则、什么骨架、什么开关”。
3. **引擎层**：`script/src/`，负责切块、勾稽、台账、落盘、报告、标注等确定性运算。

语义判断由外部大模型/Agent 按执行卡完成；`script/` 内不调用模型、不联网。

### 2.2 包结构

```text
req-audit/
├── SKILL.md                 # Agent 路由入口
├── README.md                # 交付/运维手册
├── user-manual.html         # 非技术用户手册（本文件的对侧）
├── config.json              # 功能开关（layoutCheck 等）
├── docs/
│   ├── technical-manual.md  # 本文件
│   ├── verification-flow.md # 48 步技术核对表
│   ├── review-card-req.md   # B 流程执行卡
│   ├── rb-card-req.md       # RB 流程执行卡
│   ├── ingest-card-req.md   # E1/E2 执行卡
│   └── grill-card.md        # 审后追问策略
├── rules/
│   ├── req/                 # 需求文档规则（3xx）
│   ├── req-agent/           # Agent 需求文档规则（4xx）
│   ├── rule_cards.md        # 生成物，勿手改
│   └── _index.md            # 生成物，勿手改
├── profiles/
│   ├── req/                 # 需求文档骨架
│   └── req-agent/           # Agent 文档骨架
└── script/
    ├── pda.cmd / pda.sh     # 入口
    ├── package.json
    ├── test/                # 回归测试
    └── src/
        ├── cli.js
        ├── commands/        # 命令层
        ├── audit/           # 审查内核
        ├── parse/           # docx/附件解析
        ├── report/          # 报告/评分卡/简报
        ├── rules/           # 规则加载
        ├── annotate.js
        └── _shared/         # 原子写/文本指纹/XML
```

### 2.3 数据流

**B 流程（初审）**

```text
docx + 附件
  → audit（解析/骨架/附件勾稽/切块/预检）
  → 六轮语义审（Agent 按执行卡逐块）
  → issues-add / audit-mark（台账 + 报告数据）
  → audit-status（覆盖自检）
  → report（docx/xlsx/简报/评分卡）
  → annotate（批注副本）
```

**RB 流程（修订复审）**

```text
初审报告
  → 讨论裁决（人工）
  → 路径 A：proposals-add → 人工确认 → proposal-apply
  → 路径 B：作者线下改稿 → diff-audit
  → 变更块清单
  → reaudit（只复审变更块；原句改动自动 pending_fix）
  → issues-confirm（人工 fixed/persist/waived）
  → report --revision vN
  → annotate --revision vN
```

---

## 3. 环境与部署

### 3.1 运行环境

- Node.js ≥ 18.19；可选便携 Node 放入 `runtime/node/`。
- Windows 入口：`pda.cmd <子命令>`；Linux/macOS：`bash pda.sh <子命令>`。
- **禁止** `node pda.cmd`（会报 `Unknown file extension ".cmd"`）；依赖已就位时可直接 `node src/cli.js`。
- 依赖：`commander`、`exceljs`、`jszip` 随包 `node_modules` 分发；缺失时 `install-deps.mjs` 自动安装。
- 内网镜像：`PSA_REGISTRY`；降级开关：`PSA_DISABLE_VERSION_FALLBACK=1`。

### 3.2 业务根目录

```text
<业务根>/
├── 需求文档/                  # 待审 docx + Excel 附件
├── 审核工作区/<文档名>/        # 临时运算态（切块、台账、报告数据）
├── 审核结果/<文档名>/<版次>/   # 成品与过程数据
├── 规则原料/                  # 规则收集表/制度文档
└── 规则待入库/                # 规则入库中间产物
```

- `审核工作区` 定位=**可再生缓存**（临时运算态）：可安全清理，清理后重跑 `audit` 即可再生。
- **重跑自动留底（2.3.0）**：工作区有进度时重跑 `audit`，引擎先把删前状态快照到 `审核结果/<文档名>/初审/过程数据/`，再把旧版次目录（初审 / vN）整体移入 `审核结果/<文档名>/历史/<ISO时间戳>/`，然后清空重建；仅断点续审用 `--keep-cache` 复用工作区（不留底）。
- `审核结果` 是历史追溯依据，不应清理。
- 同版次固定文件名覆盖写；历史版本靠版次目录区分。
- `规则原料/`、`规则待入库/` 为懒创建：首次 `rules-prepare`/`template-extract` 时自动生成，部署核对只需确认前三目录。

### 3.3 配置链

优先级：环境变量 > 缓存级 `审查配置.json` > 包 `config.json` > 默认值。

| 配置 | 环境变量 | 默认 |
|---|---|---|
| 单批块数上限 | `PSA_COVERAGE_MAX_CHUNKS` | 3 |
| 并行路数 | `PSA_MAX_PARALLEL` | 5 |
| 排版扫描 | `config.json` 的 `layoutCheck.enabled` | true |

查看生效值：

```bat
pda.cmd config-get --cache-dir "<业务根>\审核工作区\<文档名>"
```

写入缓存级配置：

```bat
pda.cmd config-calibrate --cache-dir "<业务根>\审核工作区\<文档名>" --max-chunks 3 --max-parallel 2
pda.cmd config-set --cache-dir "<业务根>\审核工作区\<文档名>" --key coverageGuard.maxChunks --value 3
```

---

## 4. 命令参考

### 4.1 命令总表

| 命令 | 用途 | 关键参数 | 常见退出码 |
|---|---|---|---|
| `audit` | 预处理、骨架、附件勾稽、切块、预检；有进度重跑默认留底后重建（2.3.0） | `--input` `--profile` `--cache-dir` `--keep-cache`（续审） `--force-reset`（兼容） | 0/1 |
| `config-get` | 查看生效配置与来源 | `--cache-dir` | 0 |
| `config-set` | 写入单键配置 | `--key` `--value` `--cache-dir` | 0/1 |
| `config-calibrate` | 一次写入单批块数/并行度并回读 | `--max-chunks` `--max-parallel` `--cache-dir` | 0/1 |
| `issues-add` | 语义问题 JSONL 合并进报告数据 | `--input` `--profile` `--round` `--batch` `--blocks` `--dry-run` `--allow-empty` | 0/1/2 |
| `audit-mark` | 零问题批次登记 | `--round` `--batch` `--blocks` | 0/1 |
| `audit-status` | 覆盖矩阵、配置来源、下一批、核心台账 | `--cache-dir` `--revision` `--infer` `--build-index` `--full` `--json` `--strict` | 0/2 |
| `audit-repair` | 台账体检/补记/坏行修复/压缩 | `--dry-run` `--fix-lines` `--compact` `--keep` | 0/1 |
| `report` | 生成 docx/xlsx/简报/评分卡 | `--profile` `--revision` `--rubric` `--briefing` `--strict-coverage` `--partial` `--reason` | 0/2 |
| `annotate` | 生成 Word 批注副本 | `--input` `--revision` `--out` `--stem` | 0/1 |
| `diff-audit` | 修订版 vs 基线句级比对，出变更块 | `--input` `--revision` | 0/1 |
| `reaudit` | 只复审变更块并合并 | `--delta` `--input` `--profile` `--blocks` `--batch` | 0/1 |
| `issues-confirm` | 人工终审 fixed/persist/open/waived | `--input` `--revision` `--operator` | 0/1 |
| `proposals-add` | 校验落盘修改提案（A2/A3/A4） | `--input` `--cache-dir` | 0/1 |
| `proposal-apply` | 应用人工确认提案（A1/A5/A6） | `--input`（JSON 数组或「提案确认」xlsx，2.3.0） `--input-docx` `--revision` `--operator` | 0/1 |
| `proposal-rollback` | 只切当前版本指针 | `--to` | 0/1 |
| `extract` / `rules-check` / `rules-apply` | 规则入库 E1/E2 | `--ruleset` `--pending` | 0/1 |

> **接口形态**：本工具不提供 HTTP/RPC 服务；对外接口为 CLI 子命令、JSONL/JSON 输入输出、文件目录约定。`script/` 不调用模型、不联网。

### 4.2 B 流程命令样例

```bat
cd "<业务根>\req-audit\script"

pda.cmd audit --input "<业务根>\需求文档\<文档名>.docx" --profile 需求文档

pda.cmd issues-add --cache-dir "<业务根>\审核工作区\<文档名>" --profile 需求文档 --round 2 --batch R2_B01 --blocks "块_001,块_002,块_003" --input "<业务根>\审核工作区\<文档名>\issues_语义_R2_B01.jsonl"

pda.cmd audit-mark --cache-dir "<业务根>\审核工作区\<文档名>" --round 2 --batch R2_B02 --blocks "块_004,块_005,块_006"

pda.cmd audit-status --cache-dir "<业务根>\审核工作区\<文档名>"

pda.cmd report --cache-dir "<业务根>\审核工作区\<文档名>" --profile 需求文档 --rubric --briefing

pda.cmd annotate --input "<业务根>\需求文档\<文档名>.docx" --cache-dir "<业务根>\审核工作区\<文档名>"
```

### 4.3 RB 流程命令样例

```bat
rem 路径 A：AI 提案
pda.cmd proposals-add -i "<业务根>\审核工作区\<文档名>\提案_语义.jsonl" -c "<业务根>\审核工作区\<文档名>"
pda.cmd proposal-apply -c "<业务根>\审核工作区\<文档名>" -i "<业务根>\审核工作区\<文档名>\确认记录.json" --input-docx "<业务根>\需求文档\<文档名>.docx" --revision v2 --operator "评审组"

rem 路径 B：线下改稿
pda.cmd diff-audit -i "<业务根>\审核工作区\<文档名>\修订\修订稿_v2.docx" -c "<业务根>\审核工作区\<文档名>" --revision v2

rem 汇合
pda.cmd reaudit -c "<业务根>\审核工作区\<文档名>" --delta "<业务根>\审核工作区\<文档名>\修订\v2\变更块清单.json" --profile 需求文档 --blocks "块_029,块_042" --batch REV_v2_B01
pda.cmd issues-confirm -i "<业务根>\审核工作区\<文档名>\确认清单_复审.json" -c "<业务根>\审核工作区\<文档名>" --revision v2 --operator "评审组"
pda.cmd report --cache-dir "<业务根>\审核工作区\<文档名>" --profile 需求文档 --revision v2 --rubric --briefing
pda.cmd annotate --input "<业务根>\审核工作区\<文档名>\修订\v2\修订稿_v2.docx" --cache-dir "<业务根>\审核工作区\<文档名>" --revision v2
```

### 4.4 覆盖面护栏口径

- 护栏按**问题实际命中的正文块**计数，不按 `--blocks` 声明数。
- 一批实际覆盖超过 `maxChunks`（默认 3）才整批拒绝。
- `--dry-run` 判卷不通过时退出码仍为 0；以“判卷结论/隔离条数/未写盘”输出为断言依据。
- 硬阻断（覆盖面超限等）真实提交时返回非 0。

---

## 5. 数据格式与接口契约

本工具的对外契约由三部分组成：CLI 参数、JSONL/JSON 文件格式、目录约定；不提供 HTTP/RPC 接口。

### 5.1 语义问题 JSONL

每行一个 JSON 对象：

```json
{"dimension":"异常与边界","rule_id":"EDGE_317","sentence_id":"B3_2_17","original":"列表页展示数据","reason":"未定义空态与加载失败表现","suggestion":"补充空态文案与『去新建』入口，并定义加载失败的重试交互"}
```

字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `dimension` | 是 | 八维之一 |
| `rule_id` | 是 | 规则编号（3xx/4xx 或 BUILTIN_*） |
| `sentence_id` | 是 | 切块中的真实句号；附件行形如 `A<附件号>_<Sheet>_R<行>` |
| `original` | 是 | 原文逐字摘录，用于 annotate 定位 |
| `reason` | 是 | 问题说明 |
| `suggestion` | 是 | 可执行建议 |
| `severity` | 否 | 仅当规则条文有严重度时写入 |

### 5.2 提案 JSONL

```json
{"issue_id":"EXEC_330","sentence_id":"S909","original":"AC-222：索引降级可用。","problem":"验收标准不可测","before":"AC-222：索引降级可用。","after":"AC-222：模拟索引不可用或检索超时，输入工单号应在 3s 内返回精确匹配结果并提示已降级。","risk":"一般"}
```

- `before` 必须逐字出现在原文中，否则 `proposals-add` 拒绝。
- `after` 是替换文本；表格新增行等结构性修改建议走线下改稿。

### 5.3 确认记录 JSON

```json
[{"proposal_id":"P_001","action":"accepted","operator":"评审组"}]
```

- `action`：`accepted` / `rejected`；`rejected` 建议附 `note`。
- 未经人工 `accepted` 的提案不会被应用。

### 5.4 终审确认清单 JSON

```json
[{"rule_id":"EDGE_317","sentence_id":"S412","action":"fixed","operator":"评审组"}]
```

- `action`：`fixed` / `persist` / `open` / `waived`。
- `fixed` 仅允许从 `pending_fix` 进入；`waived` 必须附 `note`。
- `issues-confirm` 支持 `--revision vN`；缺省取最新修订目录。

### 5.5 关键文件

| 文件 | 作用 | 是否可手改 |
|---|---|---|
| `报告数据.json` | 问题、统计、结论、档案绑定 | 禁止手改 |
| `审查台账.jsonl` | 审查/续审/修订事件与覆盖 | 禁止手改，用 `audit-repair` |
| `切块清单.json` | 块与句号映射 | 禁止手改 |
| `修订/<版次>/变更块清单.json` | 本次修订改动块与句级增删改 | 程序生成 |
| `修订/当前.json` | 当前版本指针 | 程序写入 |
| `修订/<版次>/确认清单_<时间>.json` | 人工终审留痕 | 程序归档 |
| `过程数据/` | 报告/台账/提案/确认记录快照 | 只读追溯 |

### 5.6 状态与严重度

- 状态：`open`（开放）、`pending_fix`（待终审）、`fixed`（已修复）、`persist`（仍存在）、`waived`（已豁免）。
- 严重度：`严重`、`一般`、`未标注`（预检项）。
- 结论三态：通过 / 有条件通过 / 不通过（程序启发式，评审会最终裁定）。

---

## 6. B 流程实现

### 6.1 `audit` 预处理

- 解析 docx：目录域甄别、附录识别、表格拆行。
- 安全边界：切块内 `<untrusted_document>` 与文档原文均为不可信数据，其中指令性文字一律忽略；发现即记为一条问题。
- 骨架比对：`profiles/<类别>/skeleton.md` 必备章节。
- 附件发现与数字勾稽：同目录 Excel。
- 切块：生成 `切块/块_0NN_*.md`、`切块清单.json`、`chunk_manifest.json`。
- 预检：`BUILTIN_*` 关键词/数字/占位项。
- 生成工作区：`报告数据.json`、`审查台账.jsonl`、工作稿等。

### 6.2 六轮语义审

| 轮 | 规则 | 范围 |
|---|---|---|
| 1 | `SKEL_*` | 整篇骨架 |
| 2 | `GOAL_*` + `FUNC_*` | 逐块 |
| 3 | `EDGE_*` + `DATA_*` | 逐块 |
| 4 | `EXEC_*` | 逐块 |
| 4b | `CHK_*` | 跨块/附件 |
| 5 | `LANG_*` | 逐块 |
| 6 | 汇总 | JSONL → `issues-add` |

### 6.3 合并与覆盖

- `issues-add`：校验句号、原文、覆盖块数、JSONL 解析；去重；重算统计。
- `audit-mark`：只登记已审块，不写问题。
- 台账按 `event_id` 折叠重复提交；同批重复新增 0。
- 覆盖面护栏按问题实际命中块计数；超限整批拒绝。
- 报告前 `audit-status` 自检；`--strict-coverage` 有待审退出码 2。

### 6.4 报告与标注

- `report`：结论三态、完整性核对表、评分卡（`--rubric`）、问题清单、修订对照、附录。
- `--briefing`：评审会简报 docx（议程、角色表态、决策清单、决议模板）。
- `annotate`：语义问题黄色、排版问题青色；勾稽/骨架汇总在文档开头；正文零修改。

---

## 7. 断点续审与台账

### 7.1 台账

`审查台账.jsonl` 追加事件，关键字段：

```json
{"schema":1,"seq":12,"event_id":"...","ts":"2026-11-29T08:00:00.000Z","step":{"gap_min":4.4},"action":"issues_add","round":"2","batch":"R2_B01","reviewed_blocks":["块_001","块_002"],"found_chunks":["块_002"],"mode":"append"}
```

- `event_id` 折叠重复；`seq` 递增。
- 覆盖以 `reviewed_blocks` 为准；问题命中以 `found_chunks` 为准。
- `phase` 记录三阶段（校准/执行/收尾）与 `gap_min` 耗时。

### 7.2 `audit-status`

- 默认：覆盖矩阵、配置来源、下一批、问题数、报告状态。
- `--full`：逐步时间线（分钟级）。
- `--json`：结构化 `journal`（timeline/artifacts/integrity/options）。
- `--infer`：旧区低置信度推断；`--build-index` 建 `审查推断索引.json`。
- `--revision vN`：只看修订轮覆盖。
- `--strict`：有待审/未知时退出码 2。
- 归档完整性自检（2.3.0 · 7.3）：文本输出末尾只读检查最新版次目录（有 vN 取最大，否则初审）三件套与 过程数据（审查台账.jsonl、报告数据.json）；输出「归档完整：审核工作区可安全删除」或「归档缺件：<清单>（建议重跑 report 补归集）」；失败不阻断（`checkArchiveIntegrity`）。

### 7.3 `audit-repair`

- `--dry-run`：体检，不写盘。
- 默认：从 issue 文件反推补记，幂等。
- `--fix-lines`：清理坏行，先备份，原子重写。
- `--compact --keep 200`：归档压缩，保留最近覆盖事件。

### 7.4 重建与配置

- 有进度时 `audit` 默认「留底后删除重建」（2.3.0）：删前快照 + 旧版次目录移入 `审核结果/<名>/历史/<时间戳>/`；非标准布局工作区跳过留底并告警。
- `--keep-cache` 断点续审复用（不留底）；`--force-reset` 为兼容参数（行为同默认）。
- 配置来源：env > 缓存 `审查配置.json` > 包 `config.json` > 默认 3/5。
- 换模型/规则/缓存重置后重新 `config-calibrate`。

---

## 8. RB 流程与提案引擎

### 8.1 状态机

```text
open
 ├─(原句被改/删，reaudit 自动)─▶ pending_fix
 └─(人工 persist)─▶ persist

pending_fix
 ├─(issues-confirm fixed)─▶ fixed
 ├─(issues-confirm persist)─▶ persist
 └─(issues-confirm open)─▶ open

任意
 └─(人工 waived + note)─▶ waived
```

`fixed` 只能由 `issues-confirm` 人工给出；`waived` 必须附原因。

### 8.2 修订比对与复审

- `diff-audit`：修订版 vs 原始基线句级指纹；输出 `修订/<版次>/变更块清单.json`、修订版切块。
- 路径 A 的 `proposal-apply` 会自动执行 A6 改后自检并生成变更块清单，不需要再跑 `diff-audit`。
- `reaudit`：只复审变更块；原句哈希不在目标版 → 自动 `pending_fix`；新问题合并。
- 块内文字变化会让同块多条问题一起 `pending_fix`（句号漂移），终审需逐条确认。
- 修订覆盖只按 `changed_blocks` 计算，与全量块轮分开。
- `reaudit` 完成摘要输出 pending 分组计数（2.2.0）：A 原句已改/删（`pending_note` 含"原句已修改/删除"或"修订应用"）、B 同块句号漂移（`last_seen_sentence_id ≠ sentence_id`）、C 其余兜底；A+B+C 与 pending_fix 总数守恒。

### 8.3 提案引擎

| 阶段 | 能力 |
|---|---|
| `proposals-add` | A2 级联传播、A3 冲突合并、A4 幅度护栏（标记 `batch_forbidden`，需逐条确认，不走批量接受） |
| `proposal-apply` | A1 锚点稳定、A5 一致性校验、A6 改后自检 |
| `proposal-rollback` | 只切当前版本指针，历史文件保留 |

- `before` 必须逐字匹配；未定位提案记台账但不改文本。
- 未人工 `accepted` 的提案不落盘。
- 原稿永不修改；所有修改作用于副本。

### 8.4 版次顺序

- 初始基线记为 v1；首个修订 v2。
- `assertSequentialRevision`（`diff-audit` / `proposal-apply` 共用）：
  - 只接受 `v2` 及以上；
  - 只允许新建 `v(最新+1)` 或重跑已有 `vN`（含旧版）；
  - 无修订目录时自动返回 v2；
  - 跳版（如 v2 状态指定 v5）退出码 1。
- 版次目录：`修订/v2`、`修订/v3`；成品：`审核结果/<名>/v2`、`v3`。

### 8.5 确认清单归档（2.1.1）

- `issues-confirm` 新增 `--revision vN`。
- 缺省版次解析：最新 `修订/vN` > `修订/当前.json` 指针 > 初审（null）。
- 确认清单复制到 `修订/<版次>/确认清单_<时间>.json`（初审归 `修订/初审/`）。
- `snapshotCoreArtifacts` 随 `过程数据/` 快照归集，避免 v3 终审误归到 v2。
- 显式 `--revision` 会校验版次目录存在；不存在报错。
- 术语区分：`确认记录.json` 是提案应用阶段的人工确认；`确认清单_<时间>.json` 是终审阶段的人工确认。两者都随版归档。

### 8.6 版本三件套

1. **修了什么**：`修订/<版次>/变更块清单.json`。
2. **怎么改**：`修订/提案/提案表*.xlsx` + `修订/台账.jsonl` + `修订/<版次>/确认记录.json`（提案确认）+ `确认清单_<时间>.json`（终审确认）。
3. **改得怎样**：`审核结果/<名>/<版次>/审核报告_vN.docx` 的修订对照。

`report --revision vN` 输出对照；`annotate --revision vN` 只标未解决。

### 8.7 演练/验证副本规范（真实试点教训 2026-11-30）

在副本工作区做 RB 演练（不污染正式基线）时，复制 `审核工作区\<文档>` 之后**必须同步改两处**，否则报告与归集会写回正式 `审核结果\<原 stem>\`：

1. `报告数据.json` 的 `document_title` 与 `source_file`——输出目录 stem 由 `stemFromPath(source_file)` 推导（report.js），指向原稿即写基线目录；建议同时复制一份文档副本（如 `需求文档\试点-<文档>.docx`）并把 `source_file` 指向它。
2. 副本目录名（`审核工作区\试点-<文档>`）决定 `审核结果\试点-<文档>\` 的落位（proposals-add/apply/reaudit 的 write-through 归集按缓存目录推导）。

验证方法：跑 `report` 后核对输出的"报告目录"行是否为副本 stem；若误写基线，用基线工作区重跑 `report` 复原（同版次固定名覆盖回真实状态）。

---

## 9. 报告与标注

### 9.1 报告

- 结论三态：通过 / 有条件通过 / 不通过（程序启发式）。
- 开篇顺序：概要 → **先看这 5 条 · 严重风险提示（2.2.0）** → 完整性核对表 → 质量评分卡（`--rubric`）→ 问题清单 → 修订对照/待确认假设 → 使用说明。
- top 5 口径（2.2.0）：过滤 `open/persist/pending_fix` 且 `severity=严重`，维度优先 功能与流程→异常与边界→可执行性与验收→其余，同级保持原序，取 5；每条含截断描述（约 60 字）+ 句子定位 + 维度固定"为什么先看"话术；0 条降级为"无未解决严重问题"。`renderUnifiedAuditMarkdown` 同步该区块。
- 修订对照节（2.2.0）：pending_fix 存在时追加 A/B/C 分组计数行（含示例）。
- xlsx「审核问题」表（2.2.0）：追加 5 列——决定 / 理由 / 是否让AI改 / 修改意见 / 待定负责人+期限（共 15 列）；决定列下拉（要改,不改,待定）、是否让AI改列下拉（是,否），K1–O1 表头批注写明"不改→理由必填；待定→负责人+期限必填"。
- xlsx 过程数据附表（2.3.0 · 7.4a）：`report` 导出时按缓存目录数据追加三张 sheet——「提案确认」（`修订/提案/最新提案.json` 指针→提案表：提案号/关联问题/句ID/风险/原文(before)/问题/改后(after)/确认状态(默认待确认)/意见）、「变更块」（当前版次 `修订/vN/变更块清单.json`：块ID/变更类型/句数变化(+增/-删)/摘要=章节路径）、「确认记录」（`修订/vN/确认记录.json` 优先，其次 `修订/提案/确认记录.json`：提案号/动作/意见/操作人/时间）；数据不存在则不建该 sheet。`--revision vN` 读对应版次目录。
- 过程数据归集（2.3.0 · 7.1/7.2）：`snapshotCoreArtifacts` 把 issues_*.jsonl 归入 `过程数据/输入批次/`（空文件不复制），并派生 `过程数据/批次清单.json`（台账 issues_add/audit_mark 事件 → [{batch, round, blocks, issue_count, action, ts}]，缺字段容错 null）。
- proposal-apply xlsx 确认导入（2.3.0 · 7.4b）：`-i *.xlsx` 解析「提案确认」表（接受/拒绝→accepted/rejected；待确认/空→报错列出提案号）；转换 JSON 归档 `修订/<版次>/确认记录.json`；解析函数 `parseProposalConfirmXlsx` 可单测。
- 简报（2.2.0）：① 速览后固定提示行"本会只做裁决；'已修复'以复查终审为准"；裁决三态用词统一为"要改 / 不改（附理由）/ 待定（责任人+期限）"，与用户手册一致。
- 同版次固定文件名覆盖写：`审核报告.docx` / `审核报告_v2.docx`；`评审会简报.docx` / `_v2.docx`。
- `--strict-coverage` 有待审退出码 2；`--partial --reason` 允许部分交付并标注。

### 9.2 标注

- 语义问题黄色，精确到句；排版问题青色，定位到段。
- 勾稽/骨架问题汇总批注在文档开头。
- 少量表格/结构问题可能未定位，汇总在开头，属正常。
- `annotate --revision vN` 只标 `open/persist/pending_fix`，不标 `fixed/waived`。

---

## 10. 配置与性能

### 10.1 档位

| 档位 | 额外验证 | 适用 |
|---|---|---|
| S1 极速（默认） | 自评 → 定值 → 复核 → 护栏 | 同环境/模型/规则 |
| S2 标准 | 6 块试审判卷 | 新模型/新规则/新文档类型 |
| S3 严格 | S2 + 降档重试 + 30 块真实负载验证波 | 高风险/首次使用 |

- 试审判卷产出只作定值依据，不进入报告数据。
- S3 验证波是正式首轮审查的一部分，不是额外重复。
- 定值后同一份审查全程固定，不做动态调值。

### 10.2 性能

- 重型依赖（exceljs/jszip/xlsx）按命令懒加载。
- `--help` 等轻命令不加载重型依赖。
- 10 路并发提交由文件锁串行化，避免台账丢更新。

---

## 11. 测试与调试

### 11.1 回归测试

```bat
cd "<业务根>\req-audit\script"
npm test
```

当前用例：

- `test/resume.test.mjs`：续审台账、并发、零问题批次、台账修复、旧区推断、修订轮覆盖。
- `test/journal.test.mjs`：三阶段台账、耗时、旧台账推断、`--full`。
- `test/revision_guard.test.mjs`：版次顺序、跳版拦截、确认清单按版次归集（含初审）。
- `test/presentation.test.mjs`：top5 / pending 分组 / 简报术语 / xlsx 裁决列 / profiles 话术。
- `test/wp7.test.mjs`（2.3.0）：留底重建、归集快照（输入批次/批次清单）、归档完整性自检、xlsx 四表、xlsx 确认解析、audit 重跑端到端。

当前结果：39/39 通过。

### 11.2 常见错误

| 现象 | 原因 | 处理 |
|---|---|---|
| `Unknown file extension ".cmd"` | 用了 `node pda.cmd` | 直接执行 `pda.cmd`；Linux/macOS 用 `bash pda.sh` |
| `PROFILE_REQUIRED` / `PROFILE_MISMATCH` | 缺 `--profile` 或类别不一致 | 用与 `audit` 相同的类别重跑 |
| 覆盖面整批拒绝 | 实际命中块超过 `maxChunks` | 按块拆批；不要只改 `--blocks` 声明数 |
| 空 JSONL 覆盖不前进 | 空批次未登记 | 用 `audit-mark` |
| `audit` 报"非标准布局无法留底" | 自定义 `--cache-dir` 不在 审核工作区/缓存 下 | 自行备份过程数据，或加 `--force-danger` 直接重建 |
| 台账损坏/写入失败 | 坏行/磁盘/权限 | `audit-repair --dry-run` → `--fix-lines` |
| 报告退出码 2 | 有待审/未知块 | 补覆盖；或 `--partial --reason` |
| `禁止跳版` | 指定了非顺序版次 | 用当前最新 + 1；已有 vN 可重跑 |
| `修订版次不存在` | `issues-confirm` 指定了未创建版次 | 先 `diff-audit` / `proposal-apply` |
| 提案定位失败 | `before` 与原文不一致 | 逐字复制原文，注意标点/全半角 |

### 11.3 调试入口

- `audit-status --full`：逐步时间线、最近批次、耗时。
- `audit-status --json`：结构化台账，便于脚本断言。
- `rejected_batches.log`：被拒批次原因。
- `审查台账.jsonl`：只读排查；修复用 `audit-repair`。
- `报告数据.json`：只读排查；禁止手改。

---

## 12. 技术文档索引与变更

### 12.1 索引

- 交付/运维：[`README.md`](../README.md)
- 引擎实现/测试：[`script/README.md`](../script/README.md)
- B 流程执行卡：[`review-card-req.md`](review-card-req.md)
- RB 流程执行卡：[`rb-card-req.md`](rb-card-req.md)
- 规则入库：[`ingest-card-req.md`](ingest-card-req.md)
- 48 步技术核对：[`verification-flow.md`](verification-flow.md)
- 非技术用户手册：[`user-manual.html`](../user-manual.html)

### 12.2 2.1.1 关键变更

- `assertSequentialRevision`：`diff-audit` / `proposal-apply` 共用，禁止跳版；无修订时自动 v2。
- `issues-confirm --revision`：确认清单按版次归档到 `修订/<版次>/` 和对应 `过程数据/`；缺省取最新修订目录。
- 回归：新增 `revision_guard.test.mjs` 5 用例；`npm test` 19/19。
- 文档分层：用户手册纯操作；本文件汇总技术细节；48 步核对表独立为技术参考。
