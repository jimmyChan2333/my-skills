# 完善卡_req · RB 流程唯一执行口径（修订复审与 AI 辅助修订闭环）

> 与本卡冲突时以本卡为准。阶段二能力已交付：diff-audit / reaudit / issues-confirm / proposals-add / proposal-apply / proposal-rollback / report --revision / annotate --revision。
> 修订铁律：AI 可生成修改提案，但**未经人工逐条确认的提案一律不落盘**；原稿永不修改（所有修改作用于副本）；修复终审（fixed）与豁免（waived）仅由人完成。

## ⓪ 报告交接与人工裁决（RT · RB 的前置环节）

终稿生成后，审查不结束——由本节把报告交到人手里并回收裁决，全流程零新增命令。

1. **RT-1 交付**：四件套发作者与评审角色——报告 docx（结论三态 + 开篇完整性核对表与质量评分卡）、xlsx、标注副本、评审会简报。约定审阅期限（默认 3 个工作日，可按项目调整）并在交付说明中明示。
2. **RT-2 逐条裁决**（作者/评审人）：对每条问题表态——**接受**（待修改）/ **不成立**（驳回）/ **待定**（上评审会）；驳回必附理由。载体二选一：
   - 推荐：xlsx 增加"人工裁决"五列——问题号 / 裁决 / 理由 / 是否委托AI起草 / 修改意见（自由文本）；
   - 备选：标注副本上直接对 Word 批注回复裁决。
3. **RT-3 意见回流**（Agent 执行）：
   - 裁决落状态机：`issues-confirm` 提交裁决清单——不成立 → `waived`（reason 必填，记录"人判定不成立"）；接受 → 保持 `open` 待修订；
   - 修改意见 → 修订提案：把"接受"问题的修改意见（自由文本）交给 AI 起草 → `proposals-add` 生成提案 → 提案表人工逐条确认 → `proposal-apply`（见 ②④）；
   - 批注提取转提案为可选增强（阶段三 T16 候选），当前以人工填表为准。
4. **RT-4 修订**：作者线下改稿，或走提案应用——两条路径汇合后进入 RB 复审（① 节）。
5. **RT-5 复审**：`diff-audit` → `reaudit` → `report --revision vN` 对照报告，回到本节 RT-1 交付新版。

## ① 双路径数据流（汇合点 pending_fix）

```text
路径 A（AI 提案修订）：报告 v(N) → proposals-add 生成提案表 → 人工逐条确认
                      → proposal-apply 应用（A5 校验+改后自检）→ 变更块 → reaudit → pending_fix
路径 B（人工线下改稿）：人工修改 docx → diff-audit 变更块清单 → reaudit（变更块）→ pending_fix
汇合：pending_fix → issues-confirm 人工终审 → report --revision v(N+1) → 循环至清零
```

## ② 命令链（B 流程初审后）

```bat
cd "<本 Skill>\script"
rem ── 路径 B：作者线下改稿后 ──
pda.cmd diff-audit --input "<业务根>\需求文档\某PRD_v2.docx" --cache-dir "<业务根>\审核工作区\某PRD" --revision v2
rem   → 修订/v2/：变更块清单.json + 修订版切块 + 复审清单.md（变更块置顶）
rem   → Agent 按 1–3 块/轮复审变更块（纪律同审查卡），复审问题写 JSONL

pda.cmd reaudit --cache-dir "<业务根>\审核工作区\某PRD" --delta "<...>\修订\v2\变更块清单.json" --input "<...>\复审.jsonl" --profile 需求文档 --blocks "块_012,块_013" --batch REV_v2_B01
rem   → 原句已改/删 → 自动 pending_fix；复审新问题合并（review_round=v2）；未变块结论沿用
pda.cmd audit-status --cache-dir "<业务根>\审核工作区\某PRD" --revision v2
rem   → 修订轮只按 changed_blocks 计算；与全量块轮分开展示

rem ── 路径 A：AI 提案修订 ──
pda.cmd proposals-add -i "<审核工作区>\某PRD\提案_语义.jsonl" -c "<业务根>\审核工作区\某PRD"
rem   → 提案表 json+xlsx（A3 冲突合并 / A4 重点确认 / A2 级联子提案）
rem   → 人工逐条确认（xlsx 填列或对话）→ 写 确认记录.json（accepted|rejected；revised=按意见重出提案再确认）

pda.cmd proposal-apply -c "<业务根>\审核工作区\某PRD" -i "<...>\确认记录.json" --operator 操作人
rem   → A1 锚点稳定 + A5 一致性校验 → 修订稿_v3.docx（副本）+ 台账.jsonl
rem   → A6 改后自检：变更块清单自动生成 → Agent 复审 → 受影响问题自动 pending_fix

rem ── 汇合 ──
pda.cmd issues-confirm -i "<...>\确认清单.json" -c "<业务根>\审核工作区\某PRD" --revision v3 --operator 操作人
pda.cmd report --cache-dir "<业务根>\审核工作区\某PRD" --profile 需求文档 --revision v3 --rubric --briefing
pda.cmd annotate --input "<当前 docx>" --cache-dir "<业务根>\审核工作区\某PRD" --revision v3
```

## ③ 状态机与人工卡点

```text
open ──(原句被改/删，程序标记)──▶ pending_fix ──(issues-confirm 人工终审)──▶ fixed / persist / open(打回)
open|persist ──(复审确认仍在)──▶ persist          任意状态 ──(人工给原因)──▶ waived
```

**三道人工卡点**：
1. **逐条确认**：提案表人工逐条给 accepted / rejected / 修改意见（revised → AI 重出提案再确认）；未经确认不落盘。
2. **fixed 终审**：pending_fix → fixed 仅经 `issues-confirm`；支持批量确认"自检通过"项，persist/存疑项逐条。
3. **豁免**：waived 必须附原因（note），且仅由人工给出。

## ④ JSONL 格式

**复审问题 JSONL**（reaudit --input，与初审同构 + 仅修订版句）：

```json
{"dimension":"异常与边界","rule_id":"EDGE_318","sentence_id":"S25","original":"逐字摘录（修订版）","reason":"…","suggestion":"…"}
{"kind":"assumption","text":"假设：客服系统 V5.2 已上线（待确认）","source":"假设来自第 2 章"}
```

**提案 JSONL**（proposals-add -i）：

```json
{"issue_id":"GOAL_307","sentence_id":"S4","original":"本需求旨在大幅提升客服效率","problem":"目标不可衡量","before":"本需求旨在大幅提升客服效率","after":"客服平均分配耗时从 20 分钟降至 1 分钟（3 个月内）"}
```

可选字段：`termMap`（如 `{"待审核":"待审批"}` → A2 自动生成全文级联子提案）；`risk`（仅"严重/一般"自规则推导）。
程序校验：sentence_id 回链、original/before 逐字、after≠before；**A4** 长度比失衡 → "重点确认"禁批量接受；**A3** 同句冲突标记。

**确认记录 JSON**（proposal-apply -i）：

```json
[{"proposal_id":"P_001","action":"accepted","note":"","operator":"作者A"},
 {"proposal_id":"P_002","action":"rejected","note":"改法与产品规划冲突"}]
```

**确认清单 JSON**（issues-confirm -i）：

```json
[{"rule_id":"GOAL_307","sentence_id":"S4","action":"fixed","operator":"作者A"},
 {"rule_id":"EDGE_317","action":"persist","note":"V2 再补"},
 {"rule_id":"DATA_325","action":"waived","note":"无埋点系统，另行安排"}]
```

## ⑤ 版本、台账与回滚

- 版次约定：v1 = 初审基线；**每轮修订 = 一版，禁止跳版**；版次号与 `report --revision` 一致（v2、v3…）。`diff-audit` / `proposal-apply` 已硬校验：只接受 v(最新+1) 或已有 vN，跳版退出码 1。
- 确认清单归集：`issues-confirm` 缺省取最新修订目录（不依赖可能滞后的 `当前.json`）；确认旧版次显式传 `--revision vN`。清单自动归档到 `修订/<版次>/确认清单_<时间>.json`，并随 `过程数据` 快照进入对应版次目录。
- **每版必产三件套**（版本管理记录的完整闭环）：
  1. **修了什么** → `diff-audit` 变更块清单（句级增/删/改，`修订/<版次>/变更块清单.json`）；
  2. **怎么改** → 提案表（before/after/理由/来源问题号）+ 台账（确认动作/operator/时间）；
  3. **改得怎样** → `report --revision vN` 修订对照（已修复/待确认/仍存在/新增/豁免）。
- 存储（以实现为准）：`修订/` 平铺——`修订稿_vN.docx`（文件名带版次）、`台账.jsonl`（全版本追加、只增不删）、`当前.json` 版本指针；未定位提案只记台账不应用。
- **成品覆盖写（同版次固定文件名）**：每版次产出定名于 `审核结果/<名>/<版次>/`——初审 `审核报告.docx/评审会简报.docx/标注.docx`，修订版带 `_vN` 后缀（`审核报告_v2.docx/评审会简报_v2.docx/…/标注_v2.docx`）；同版次重跑**覆盖不堆积**，历史追溯靠版次目录（禁跳版）。
- **归集规则（T16a，分级）**：审核工作区（原"缓存"）仅是临时运算态，可安全清理；report 节点归集基础数据（报告数据、语义审 JSONL、审查进度、审查台账），RB 三节点（proposal-apply / reaudit / issues-confirm）追加归集 `修订/` 档案（台账、提案表、确认记录、变更块清单、修订稿）到 `审核结果/<名>/<版次>/过程数据/`——历史追溯以审核结果目录为准，按版次（初审/v2/v3…）组织。RB 节点同样向 `审查台账.jsonl` 追加事件，续审时 `audit-status` 可看到版次动作。
- **修订轮覆盖（M2）**：`reaudit --blocks --batch` 记录 `changed_blocks/target_blocks/reviewed_blocks`；`audit-status --revision vN` 只按该版次变更块计算覆盖并给出下一批 `reaudit` 命令；零问题变更块必须用 `--blocks` 声明。`report --revision --strict-coverage` 按修订范围门禁。
- **台账轮转（L1）**：台账过大时 `audit-repair --compact --keep 200` 归档压缩；原台账保留为 `.archive-时间戳`，当前台账以 `ledger_snapshot` 保留轮次/版次覆盖，历史明细在归档文件。
- 回滚：`pda.cmd proposal-rollback -c <审核工作区> --to v1` —— 仅切换"当前基线"指针；历史文件一律保留。报告数据状态不自动反转，以回退版修订稿为新基线时显式重跑 audit。
- 对照报告：`report --revision vN` 输出"修订对照"（已修复/待确认/仍存在/新增/豁免 + 待人工确认清单）；`annotate --revision vN` 只标未解决问题。

## ⑥ 边界与排错

1. 图片内容不做语义审（同审查卡）；附件类提案只生成**单元格级修改清单**供人工执行，程序不写附件。
2. `PROFILE_REQUIRED` / `PROFILE_MISMATCH` → 以 audit 相同 `--profile` 重跑。
3. "未能定位"提案 → 记台账未应用：多为原文分段/断行差异，人工在修订稿中直接修改该处。
4. 文档 ≤2 万字（whole 模式）单块时，任何变更即整块变更 → 增量复审退化为全块复审，属预期。
5. `EVT 勾稽`（埋点↔触发场景算法）已启用（EVT_1 触发时机缺失 / EVT_2 无场景关联，门控：event_xxx ≥2）。
