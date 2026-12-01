# 入库卡_req · E1(req)/E2(req) 唯一执行口径（需求文档规则入库）

> 与本卡冲突时以本卡为准。需求文档域规则号段：3xx（通用需求文档，`rules/req/`）/ 4xx（Agent需求文档，`rules/req-agent/`，已启用）。跨号段入库被 `ID_RANGE_MISMATCH` 阻断。

## ① 归属判定（入库前先定，写 `--ruleset`）

| 归属 | 谁该放进来 | 目录 | 号段 |
|------|-----------|------|------|
| **需求文档** | 所有需求文档（PRD/需求规格/详设）都成立的规则 | `rules/req/` | 301-399 |
| **Agent需求文档** | 仅 AI Agent 类需求文档成立（上下文边界/工具调用/决策权限/人机协作等） | `rules/req-agent/` | 401-499 |

**判定口径**：两类都成立 → `需求文档`；仅 Agent 类成立 → `Agent需求文档`；拿不准 → 先放 `需求文档`。归属写入批次标记后，`rules-check` / `rules-apply` 自动沿用。

## ② 原料格式（放 `规则原料/`，多格式多文件）

| 格式 | 说明 |
|------|------|
| `.xlsx` 收集表 | 列：序号、栏目、来源、审批意见、**归纳提炼规则**；可选 **严重度**=严重/一般 |
| `.docx` | 评审制度、打回记录等；表格命中收集表列名时逐行提取 |
| `.et` / `.xls` | WPS 表格（尽力解析；失败提示另存 .xlsx） |
| `.md` | 制度/规范摘编；表格命中列名时逐行提取 |

**条目格式（落 `### ID 标题`）**：前缀按维度选——`SKEL_`完整性 / `GOAL_`目标价值 / `FUNC_`功能流程 / `EDGE_`异常边界 / `DATA_`数据埋点 / `EXEC_`可执行验收 / `CHK_`一致性勾稽 / `LANG_`语言反模式。多要点必须拆条；严重度勿自拟；ID 避开现网（见检查报告"现网下一可用号"）。

## ③ 流程（两步，不写现网 → 确认才生效）

```bat
cd "<本 Skill>\script"
rem 步骤① 规则入库（分批待审 + 检查报告，不写 rules/）
pda.cmd extract -i "<业务根>\规则原料\<某>.xlsx" --ruleset 需求文档
pda.cmd rules-check --pending "<业务根>\规则待入库\<某>"
rem   → AI 逐批提炼写 待审_B0x.md（只读批次清单与批次文件，不整读原文）
rem   → 核对 入库检查报告.md 与 待审_B0x.md

rem 步骤② 确认入库（有阻断拒写；追加进 rules/req/ 并刷新 _index.md）
pda.cmd rules-apply
```

| 检查结论 | 怎么做 |
|----------|--------|
| 通过（可有告警） | 语义核对后说 **「确认入库」** |
| 有阻断（含 `ID_RANGE_MISMATCH`） | 改待审 md，再重跑 `rules-check`；**先不要**确认入库 |

## ④ 审核加载关系（谁生效）

`pda.cmd audit --input <文档> --profile 需求文档` → 加载 `rules/req/`（声明式，**不并入** rules/general）；
`--profile Agent需求文档` → `rules/req/` + `rules/req-agent/`（已启用）。
规则卡 `rules/rule_cards.md` / 索引 `rules/_index.md` 由 `npm run rules-cards` / `npm run rules-index` 刷新，勿手改。

## ⑤ 排错

1. `ID_RANGE_MISMATCH` → 号段与归属不符 → 按"建议改用"改 ID 后重跑 `rules-check`。
2. `SUSPECT_UNSPLIT`（告警）→ 疑似未拆条 → 拆分后重跑。
3. `非法类别 slug` → `--ruleset` 取值须为 `需求文档|Agent需求文档`（或 `req|req-agent`）。
