# CHANGELOG · req-audit

## 2.3.1（2026-11-30 · 试点开发收尾 D1–D5）

- **D1 提案表 write-through（7.3 缺口关闭）**：`proposals-add` 生成提案表后立即归集到 `审核结果/<名>/<下一版次>/过程数据/修订/提案/`（版次按 修订/ 现有 vN 自动 +1，无目录即 v2；按缓存目录推导落位，非标准布局跳过）；人工评审阶段不再依赖工作区文件。
- **D2 存量目录迁移脚本**：新增 `tools/migrate-process-data.cjs`（幂等，支持 --dry-run）——旧平铺 过程数据 整理为新布局：空 issues_*.jsonl 删除、非空移入 输入批次/（同名同哈希去重、异文保留告警）、缺 批次清单.json 时从台账重建、审查进度.log 移入 归档/。
- **D3 副本规范（文档）**：技术手册新增 8.7「演练/验证副本规范」——复制工作区必须同步改 报告数据.json 的 source_file/document_title 与副本目录名，否则报告写回正式基线目录（真实试点误写事件教训）；附验证与复原方法。
- **D4 待确认报错计数**：`parseProposalConfirmXlsx` 未确认报错改为「提案共 N 条：已确认 X · 待确认 Y」+ 清单，中途填表重试可直观看到进度。
- **D5 裁决统计路径容错**：`tools/adjudication-stats.cjs` 支持传目录（自动取最新 审核报告*.xlsx）与传不存在的文件名（同目录按版本回退并提示），双击 .bat 同样受益。
- **回归**：新增 WP7-08（proposals-add 端到端 write-through）；`npm test` 40/40；D5 双模式在试点 v2 目录实测通过。

## 2.3.0（2026-11-30 · WP7 试点体验补丁）

- **audit 重跑自动留底（7.5+7.6）**：工作区有进度时重跑 `audit` 不再报错二选一，默认「留底后删除重建」——删前状态快照（报告数据/台账/非空批次）到 `审核结果/<名>/初审/过程数据/`，旧版次目录（初审/vN）整体移入 `审核结果/<名>/历史/<ISO时间戳>/`；`--keep-cache` 仍为断点续审复用；`--force-reset` 降级为兼容参数。新增导出函数 `archivePreviousRound` / `deriveReportRootForCache`（context.js）。
- **归集快照改造（7.1+7.2）**：`snapshotCoreArtifacts` 中 issues_*.jsonl 改归 `过程数据/输入批次/` 子目录且 0 有效行的空文件不复制；新增派生 `过程数据/批次清单.json`（从台账 issues_add/audit_mark 事件提取 batch/round/blocks/issue_count/action/ts，字段缺失容错 null）。
- **归档完整性自检（7.3）**：`audit-status` 文本输出末尾追加只读自检——最新版次目录三件套（审核报告.docx/xlsx）与 过程数据（审查台账/报告数据）齐全 →「归档完整：审核工作区可安全删除」；否则列出缺件并建议重跑 report。失败不阻断（`checkArchiveIntegrity`，ledger.js）。
- **审核报告.xlsx 四表（7.4a）**：`writeUnifiedAuditExcel` 在缓存目录存在对应数据时追加「提案确认」（最新提案指针→提案表，确认状态默认待确认）、「变更块」（修订/vN/变更块清单.json：块ID/变更类型/句数变化/摘要）、「确认记录」（修订/vN/确认记录.json 或 修订/提案/确认记录.json）三 sheet；缺数据不建不报错；`report --revision` 读对应版次。
- **proposal-apply 支持 xlsx 确认导入（7.4b）**：`-i` 传 .xlsx 时解析「提案确认」sheet（或首个含"提案号"表头的 sheet）：接受/accepted→accepted、拒绝/rejected→rejected（意见列作 note、操作人列作 operator）；"待确认"或空视为未确认并报错列出提案号（保持"未确认不落盘"铁律）；转换结果照常归档 `修订/<版次>/确认记录.json`。JSON 输入行为不变。新增导出 `parseProposalConfirmXlsx`。
- **执行卡（7.1）**：review-card-req.md 零问题批次指引改为「不写空 jsonl，直接 audit-mark 登记」；audit 重跑口径同步为默认留底重建。
- **回归**：新增 `test/wp7.test.mjs` 7 用例（留底/快照/自检/xlsx 四表/xlsx 解析/audit 重跑端到端）；`npm test` 39/39 通过。

## 2.2.1（2026-11-30 · 试点前置补丁）

- **简报③待定收口**：决策清单新增"待定收口：每条「待定」当场写明负责人+确认期限；有待定项未填负责人，不得散会"（对应模拟复盘红灯 B2=3.4）。
- **类别推荐话术（FR-02）**：`profiles` 命令输出每类别"一句话"差异说明（req=讲系统做什么；req-agent=讲 AI 助手怎么工作）+ 类别推荐纪律行；SKILL.md 类别判定规则同步"报出推断必须附一句话解释、经用户确认再启动"。
- **工具**：新增 `裁决统计-双击运行.bat`（组织者拖入 xlsx 即可取数）。
- **回归**：新增 WP3-02/WP3-03 用例，`npm test` 32/32；基线简报重出实测"待定收口/不得散会"命中、原提示保留；65 条状态与原稿哈希不变。

## 2.2.0（2026-11-30 · 展示层收口：完善方案 WP1–WP4）

- **报告 top 5（WP1）**：审核报告概要后新增"先看这 5 条 · 严重风险提示"区块（`pickTop5Severe`）——过滤未解决（open/persist/pending_fix）且严重，维度优先 功能与流程→异常与边界→可执行性与验收→其余，取 5；每条含截断描述+句子定位+"为什么先看"话术；0 条降级提示；工作稿 Markdown 同步。
- **pending 分组摘要（WP2）**：`summarizePendingFixes`（`report_normalize.js`）按 A 原句已改/删、B 同块句号漂移、C 其余兜底分组，总数守恒；输出至 `report --revision` 修订对照节与 `reaudit` 完成摘要。
- **简报提示行与术语统一（WP3）**：① 速览后固定提示"本会只做裁决；'已修复'以复查终审为准"；裁决三态全链路统一为"要改 / 不改（附理由）/ 待定（责任人+期限）"，与用户手册口径一致。
- **裁决工作簿（WP4）**：xlsx「审核问题」追加 5 列（决定/理由/是否让AI改/修改意见/待定负责人+期限，共 15 列）；决定、是否让AI改列下拉数据验证；表头批注注明条件必填规则；配套 `tools/adjudication-stats.cjs`（只读）输出裁决完成率、三态计数、待定清单与必填/非法值违规清单；新增 `裁决统计-双击运行.bat`（非技术用户拖入 xlsx 即可取数）。
- **回归**：新增 `test/presentation.test.mjs` 11 用例；`npm test` 30/30 通过。基线重出报告实测：top 5 命中 5 条、简报提示行与新术语命中、xlsx 15 列+下拉读回验证通过；原稿哈希与 65 条状态不变。
- **文档同步（WP6）**：用户手册（"先看这 5 条"、自带决定列、加密 FAQ）；技术手册（3.2 规则目录懒创建、8.2 pending 分组、9.1 报告新特性）；角色执行方案与场景化方案状态列刷新（FR-09/15/18/26 → 已有）。

## 2.1.1（2026-11-29 · RB 版次与归集修复）

- **跳版拦截**：新增 `assertSequentialRevision`（`diff-audit` / `proposal-apply` 共用）——初始基线记为 v1，只允许新建 v(最新+1) 或重跑已有 vN；无修订时自动从 v2 开始，`--revision v5` 等跳版直接拒绝。
- **确认清单按版次归集**：`issues-confirm` 新增 `--revision`；缺省取最新修订目录（避免 `当前.json` 指针滞后误归到旧版），确认清单复制到 `修订/<版次>/确认清单_<时间>.json`，并随 `snapshotCoreArtifacts` 进入对应版次 `过程数据/`；初审裁决归入 `修订/初审/`。
- **回归**：新增 `test/revision_guard.test.mjs` 5 用例（顺序校验、diff-audit 跳版、默认最新版归集、显式旧版归集、初审归集）；`npm test` 19/19 通过。
- **文档分层**：`user-manual.html` 改为纯非技术操作指南（场景操作/报告阅读/会议裁决/中断续审）；新增 `docs/technical-manual.md` 技术手册（架构/命令/数据格式/部署/调试）；`verification-flow.md` 改为 48 步技术核对。

## 2.1.0（2026-11-29 · 核心信息台账与全流程耗时）

- **新增 `review_journal.js`**：从 `审查台账.jsonl` / `报告数据.json` / `切块清单.json` / 报告产出物只读派生三阶段核心信息台账——审前校准（数据源/附件/规则/校验标准/校准时间）、审查执行（批次时间节点/覆盖块/板块覆盖/当前进度）、审查收尾（报告状态/输出时间/产出物/问题与结论摘要）。
- **自动耗时台账**：`appendEvent` 为每条事件追加 `step.gap_min`（距上一步，分钟 1 位小数）；`audit` / `report` / `annotate` 记录阶段 `phase` 起止与耗时；`audit-status` 汇总校准/执行/收尾/总耗时与批次耗时。
- **校准基准留痕**：`audit` 事件写入 `calibration`（文档哈希、附件清单、块数/句数、规则数量与规则 ID、maxChunks/maxParallel、轮次计划、骨架/排版/模板）；`config-set` / `config-calibrate` 追加 `calibration_config` 事件，展示时以当前生效配置覆盖标准值。
- **查询与续审入口**：`audit-status` 默认输出阶段摘要、校准基准、执行进度、报告摘要与操作选项；新增 `--full` 逐步时间线；`--json` 的 `journal` 含 `phases/calibration/execution/wrapup/durations/timeline/artifacts/integrity/options`。
- **用户自主决策**：`journal.options` 给出续审命令、重审（`--force-reset`）、调整数据源、调整规则、调整范围、重新生成报告的可执行命令；旧台账无校准快照时降级推断并写入 `integrity.gaps` 信息断点。
- **旧落位兼容**：报告产出物按 `报告目录 → 上级目录 → 缓存目录` 多级回退定位，兼容旧版 `审核结果/<文档名>/` 无版次子目录的布局。
- **回归**：新增 `test/journal.test.mjs` 5 用例（阶段/耗时、旧台账推断、步骤耗时、配置校准留痕、--full 输出）；`npm test` 14/14 通过。
- **文档同步**：README 增补「5b 断点续审与核心信息台账」；script README 修正护栏计数口径（按实际命中块，不按声明块）并补充 `--dry-run` 退出码说明；用户手册补 2 条 FAQ；审查卡明确覆盖面计数口径。

## 2.0.9（2026-11-29 · 生产仿真回归修复）

- **pda.cmd 参数转发**：改用 `%*` 原样转发，修复 `--blocks "块_001,块_002"` 在 PowerShell 等未自动加引号的调用方下被 CMD 按逗号拆开、只记录首块且静默成功的问题；含空格/元字符的参数仍需调用方加双引号（文档示例本就如此）。
- **rules-check 归属继承**：`--pending <规则待入库/某批次>` 时向上最多 3 层查找 `_target_ruleset.json`，不再误判成「通用规则」并报 `ID_RANGE_MISMATCH`；`--ruleset` 显式覆盖行为不变。
- **rules-apply 无参入库**：未传 `--pending` 时自动定位待入库根下**最新**待审批次并应用，避免历史批次里已入库条目阻断本次入库；无待审文件时仍安全跳过，显式 `--pending` 行为不变。
- **验证**：真实包与仿真包 `npm test` 均 9/9；pda.cmd 逗号参数 3 块全部落账；rules-check 子目录归属正确；rules-apply 无参追加 EXEC_337、空目录安全跳过。

## 2.0.8（2026-11-29 · CLI 模块化拆分）

- **cli.js 由 4,212 行收敛为 24 行入口**：仅保留 `buildProgram().parseAsync()`；命令注册与 handler 迁入 `src/commands/`。
- **新目录 `src/commands/`**：`program.js`（按原顺序注册 25 个子命令）、`context.js`（路径常量/共享护栏/落位与归集）、`issues_io.js`（问题 JSONL 校验与合并工具）、`audit.js` / `report.js` / `issues.js` / `ledger.js` / `revision.js` / `config.js` / `template.js` / `rules.js` / `layout.js`（按域拆分 handler 与注册块）。
- **行为不变**：25 个子命令 `--help` 输出逐字一致；`audit`（104 块文档）stdout、产物文件清单、`报告数据.json`（除 timestamp）完全一致；`report --partial` 生成的 docx 内部条目逐字节一致，xlsx 仅 `docProps/core.xml` 时间戳不同。
- **回归**：`npm test` 9/9 通过；`audit-status / audit-repair --dry-run / report --strict-coverage / config-get/set` 等只读与错误路径输出与原入口一致。
- **路径修正**：`context.js` 位于 `src/commands/`，`SCRIPT_ROOT` 相应上移两级，确保 `PACKAGE_ROOT` / `WORKSPACE_ROOT` / `DEFAULT_RULES` 等落位不变。

## 2.0.7（2026-11-29 · 断点续审自动化回归）

- **新增 `test/resume.test.mjs`**：基于 Node 内置 test runner + 临时目录 fixture，不读写真实工作区、不联网、不调模型；`cd script && npm test` 一键运行。
- **9 个用例**：10 路并发提交不丢更新；零问题批次（`audit-mark` / `--allow-empty`）；合并成功但台账缺失后 `audit-repair` 反推补记与幂等；台账中段/尾行损坏 `--fix-lines`；旧区 `--infer` + `--build-index` 增量复用；修订轮只按 `changed_blocks`；跨块轮不推进全量覆盖；声明块超限拒绝；台账压缩保覆盖且重复压缩跳过。
- **结果**：9/9 通过，总耗时约 5.6s（Windows / Node 22）。
- **性能修复**：`dedupeIssues` 的规则桶由逐条全量扫描改为索引查询（首 40 字集合 + 后缀自动机 + 首 8 字候选 + 短串集合），1 万条同规则问题去重 **7126ms → 150ms**；`issues-add`（1 万问题 + 2 万台账事件）**4405ms → 795ms**。输出与优化前逐条差分一致（125 组用例 0 差异），9 项回归全通过。
- **健壮性**：`compactLedger` 的 `seq` 最大值改用循环计算，避免超大台账参数展开导致调用栈溢出。

## 2.0.6（2026-11-29 · 修订轮覆盖 + 台账轮转）

- **修订轮覆盖（M2）**：`reaudit` 新增 `--blocks/--batch`，台账事件记录 `changed_blocks/target_blocks/reviewed_blocks/found_chunks/delta`；`audit-status --revision vN` 只按变更块计算覆盖，与全量块轮分离；`report --revision` 的 strict 门禁同步按修订范围判断。
- **台账轮转（L1）**：`audit-repair --compact [--keep N]` 归档原台账并按轮次/版次折叠为 `ledger_snapshot`；保留最近 N 条原始覆盖事件、全部非覆盖事件与未归轮提交；重复压缩不反复轮转。
- **实测**：修订 v2 变更 2 块，声明 1 块 → `1/2` 待审 1，补齐后 `2/2` strict 通过；台账 13 条压缩为 7 条（2 快照 + 保留 3 + 非覆盖 1 + rotation），轮 2 覆盖 `10/96` 与修订 `2/2` 均保持，二次压缩正确跳过。

## 2.0.5（2026-11-29 · 推断索引 + 台账修复）

- **新增推断索引（M4）**：`audit-status --infer --build-index` 生成 `审查推断索引.json`，按文件 `mtimeMs/size` 复用未变化的 issue 文件；切块清单变化时整份索引自动失效。默认 `--infer` 仍然只读，不写索引。
- **新增 `audit-repair`（M8）**：从 `issues_*.jsonl` 反推台账缺失批次并补记（`mode:"repair"`，幂等）；跳过 `coverage_reject` 记录的被拒批次；`--fix-lines` 先备份再原子清理损坏行；`--dry-run` 只体检。
- **台账失败可发现**：`audit` / `issues-add` / 空批次 / `audit-mark` 写台账失败时，除告警外追加 `rejected_batches.log`（`action:"ledger_append_failed"`）；`audit-status` 提示运行 `audit-repair`，补记成功后自动消除告警。
- **性能实测**（1000 块）：1 万条问题 cold 234ms / warm 222ms；5 万条问题 cold 384ms / warm 235ms（中位，含 Node 启动；索引复用后约省 39%）。
- **兼容性**：新增命令与索引文件均为 additive；`报告数据.json` 结构不变；旧工作区不建索引也可继续用 `--infer`。

## 2.0.4（2026-11-29 · 断点续审台账）

- **新增 `review_ledger.js`**：追加式 `审查台账.jsonl`（兼容读取旧 `审查进度.jsonl`），记录 `reviewed_blocks`（含零问题块）、`found_chunks`、`event_id/seq`、配置快照；同目录文件锁串行化 `issues-add` / `audit-mark` 的“读取→合并→写盘→台账”。
- **`issues-add` 扩展**：新增 `--round --batch --blocks --allow-empty`；声明块可覆盖零问题批次；`--dry-run` 仍不写台账；有台账时禁用 `--replace`。
- **新增 `audit-mark`**：登记“已审但零问题”的批次，只写台账，不写 `报告数据.json`。
- **新增 `audit-status`**：只读查看覆盖矩阵、配置来源、失败批次、未归轮提交与下一批命令；支持 `--json`、`--infer`（旧区低置信度推断）、`--strict`（有待审/未知退出码 2）。
- **`audit` 保护**：缓存已有台账/问题/报告数据时默认拒绝清空重建；重建需 `--force-reset`，保留旧文件用 `--keep-cache`（不覆盖旧 `报告数据.json` 的语义问题）；台账写配置快照。
- **`report`/`annotate` 与 RB 台账**：成功后追加事件；`report` 支持 `--strict-coverage` / `--partial --reason`，并把台账复制到 `过程数据/`；`proposal-apply` / `reaudit` / `issues-confirm` 追加版次动作事件。
- **修复**：零问题块不再因空 JSONL 被拒绝而永远待审；并行提交不再丢更新；旧区推断明确标注低置信度，未知块按待审处理。
- **兼容性**：旧 `审查进度.jsonl` 可读；`报告数据.json` 结构不变；不使用台账的旧工作区仍可运行。

## 2.0.3（2026-11-29 · 定值单命令 + 试审并行）

- **新增 `config-calibrate`**：一次进程写入 `coverageGuard.maxChunks` / `agent.maxParallel` 并回读；批量先全量校验、后一次性原子写入，避免半写入；`config-set` / `config-get` 保持兼容。
- **实测**：30 轮中位 **593.5ms**（旧三步 1,731ms，下降 **65.71%**）；3 轮初测 pda 中位 616ms（旧 1,838ms，省 66%）；直接 node **187ms**；非法值（maxChunks=99）被拒绝且不破坏已有配置。
- **S2/S3 试审并行口径**：试审按 2 路并行拆分（6 块=3+3，各自独立出 JSONL），合并后一次 `issues-add --dry-run` 判卷，判据不变；不支持并行时回退串行。预估 S2 试审 109s→约 55s、S3 634s→约 580s（待实测）。
- **文档**：方案 §0/§2/§4.1/§4.2/§4.3/§6、审查卡 ①b、README 同步更新；S1 默认流程改用 `config-calibrate`。

## 2.0.2（2026-11-29 · 默认定值档位改为 S1 极速档）

- **默认档位**：审查卡 ①b 与《审查提速方案》将 S1 极速档设为默认——自评 → `config-set` ×2 → `config-get`，默认不再执行试审判卷；S2 标准档仅在「新模型首次 / 高风险文档 / 自评存疑 / 近期隔离或漂移」时启用，S3 严格档仅在「高风险文档 / 完全陌生模型」时启用。
- **口径对齐**：审查卡试审块数由「2-3 块」修正为与方案一致「定 N 试 N（含 ≥1 个 BUILTIN 命中块）」。
- **S3 验证波口径**：方案 §2 S3 增加备注并同步 P-07 参数表——验证波=正式首轮审查，产出即正式进度，不是额外重复轮；实测其 26 条问题全部进入正式判卷（24 条入库、2 条按句去重），不得以提速为由取消。
- **不变项**：引擎默认值仍为 3 块/批、5 并发；安全网（句级回链 / 漂移摘录 / 覆盖面护栏 / 按句去重）不依赖档位，始终在线。

## 2.0.1（2026-11-29 · CLI 冷启动优化）

- **重型依赖懒加载**（`cli.js`）：exceljs/jszip 依赖链（audit_report / rules_extract / template_profile / rules_check / layout_check / annotate / layout_from_excel / rules_prepare / rules_apply / attachments / diff / proposal / safe_zip）由静态导入改为命令执行时动态导入；`--help`、`config-get/set`、`issues-add` 等轻命令不再加载 exceljs。
- **去重逻辑拆分为轻量模块**（新增 `src/audit/issue_ops.js`）：`dedupeIssues`/`mergeRulesById`/`sha256_16` 从 `unified.js` 原样迁出，`unified.js` 保留同名再导出以兼容既有导入；`issues-add`/`report`/`reaudit` 不再连带加载 docx/jszip 切块链。
- **实测**：`node src/cli.js --help` 2376ms → 168ms；`pda.cmd config-get` 662ms；`audit`（chunk-limit=1）2872ms、`report` 2558ms、`annotate` 2421ms 全链路通过，去重结果与原实现逐条一致。

## 2.0.0（2026-11-28 · req-audit 需求文档审查全量交付）

自 plan-audit 1.9.4 派生为**需求文档审查** Skill（三阶段全交付，实测记录见仓库《需求文档审查-执行方案.md》执行状态总览）：

- **B 流程**：八维规则（SKEL/GOAL/FUNC/EDGE/DATA/EXEC/CHK/LANG，`rules/req/` 3xx）+ 双档案（`profiles/req`、`profiles/req-agent`）+ PROFILE 绑定防线（PROFILE_REQUIRED/MISMATCH）；需求域结构勾稽 `req_checks.js`（DUP_1 句首定义口径 / AC_1 / AC_2 / EVT_1 / EVT_2）；报告结论三态 + 完整性核对表与质量评分卡**内嵌开篇**（概要之后、问题清单之前）。
- **RB 流程**：`diff-audit` 句级指纹增量 → `reaudit` 变更块复审（原句改/删自动 pending_fix）→ `issues-confirm` 人工终审 → 修订提案引擎 `proposals-add`（A2 级联/A3 冲突合并/A4 幅度护栏）→ `proposal-apply`（A1 锚点/A5 一致性/A6 自检）→ `proposal-rollback`；`report --revision` 版本对照 + `annotate --revision` 只标未解决；每版三件套留痕、禁跳版。
- **体系化**：req-agent 档案+规则（4xx，15 条）；`report --rubric` 八维评分卡（docx 开篇内嵌着色横幅+判定表，档位中文：优秀/良好/中等/不合格）；`report --briefing` 评审会简报 docx（会议操作手册：议程时间盒/各角色逐条表态表（AI 修改建议+人工审核建议列）/决策清单/决议模板，不抄报告）；追问卡（grill 式对话深化）；用户手册 HTML（原助手页速查内容并入手册后删除）。
- **文件管理（T16a）**：`审核工作区/<名>/`（临时运算态，可清理）+ `审核结果/<名>/<版次>/`（成品+过程数据归集快照，归集分级：report 归基础数据、RB 三节点追加修订档案）；同版次固定文件名覆盖写；旧"缓存"目录兼容回退；annotate 落位与 report 同源（stem 统一由 `stemFromPath(报告数据.source_file || cacheDir)` 解析）。
- **灰度实证**：十万字 PRD（100,038 字）全量审查——96 块 / 终稿 51 条（严重 6）/ annotate 47 定位；v2 复审闭环——提案 6 → 确认应用 3（表格行 3 条安全拦截）→ fixed 7 → 对照 44 条（严重 4）。

---

# 历史版本（plan-audit 引擎沿袭）

## 1.9.4（2026-11-18）

### 验证（新纪律真实全流程复跑）

- 按审查卡纪律对仁和方案完整复跑：规则卡一次加载 → 6 轮分维逐块过筛（每轮写 `审查进度.log`）→ **7 批 JSONL 分次提交，逐批覆盖面校验全过**（SKEL/CHK 豁免批 ×2、普通批 ×4 各 ≤3 正文块、边界值 3 块通过）→ report 134 条（validation_warnings 空）→ annotate **134/134 全定位**。覆盖面阻断、同句业务 ID 去重（STD_003/LANG_004 替换预检 BUILTIN，净±0）、回链校验三道防线在真实流程中全部实证。
- 逐块细读捕获首轮漏检 1 条：SKEL_004@S280（术语「分级标准详见1.5.2节」→ 1.5.2 是访谈记录节，缺陷分级实际在 2.8.3/5.2.2，交叉引用错误）。合计 12 条语义问题全部真实回链落盘。
- 审查卡 ③ 措辞统一为「每轮 1–3 块（内网 35B 建议 1 块/轮，旗舰模型至多 3 块/轮）」——与覆盖面阈值 3、方案轮次账三方自洽。实录见《审核流程测试记录_2026-11-18.md》§八。

### 新增（内网适配 · 零人工兜底，见《内网适配方案_2026-11-18.md》定稿 v1.0）

- **issues-add 覆盖面阻断**（`cli.js`）：非勾稽/完整性条目一次覆盖 >3 个正文块 → 整批拒绝落盘 + 修正指引（按块分批重跑），被拒批次全量记入 `缓存/<名>/rejected_batches.log`（条数/覆盖块/rule_id 分布）。设计为无人介入的自动自纠回路：模型收到失败自行拆批重试，宁可显性失败不让违规数据静默混入终稿。**豁免**：CHK_*/SKEL_* 条目跨块合法不计入统计（勾稽合审轮/完整性标题树轮本来就跨块）；附件块（att_*）不计入正文块数。逃生口 `PSA_DISABLE_COVERAGE_GUARD=1`；切块清单缺失/解析失败跳过校验仅告警。沙盒实测 6 用例：5 块拒绝（报告数据哈希不变+日志落盘）、CHK 跨 4 块豁免、STD1 块+CHK 跨 3 块混合、恰好 3 块边界通过、逃生口通过、真实 11 条按块分 3 批回归全部合并正确。
- **SKILL.md 路由化瘦身**（307 行/13,514 字符 ≈9.5k token → 1,494 字符 ≈1k token）：只留路由表 + 类别判定 + 全局铁律；原 A 节执行口径移入 `docs/审查卡.md`，E1/E2/E3 移入 `docs/入库卡.md`，环境机制细节（PSA_NODE/依赖降级/镜像源）并入 README §2。目的：qwen3.6-35B 有效注意力约 16k，原 SKILL.md 常驻占 60%，A 流程常驻 9.5k → 2.4k token，把注意力还给审查本身；307 行指令同场的"指令稀释"效应同步消除。
- **新增 `docs/审查卡.md`**（A 流程唯一执行口径，≈2.8k 字符）：OS→入口规则（含"禁止 node psa.cmd"禁令）、分轮步骤表、逐轮 1 块循环清单 + 进度日志格式（`缓存/<名>/审查进度.log`，追溯用）、JSONL 格式与落盘命令（含整批被拒的两类情形与自纠指引）、排错 3 行、交付口径。
- **新增 `docs/入库卡.md`**（E1/E2/E3 压缩口径）：归属号段表、提取/提炼硬约束、rules-check→确认入库、模板两步流程。
- **新增 `docs/内网操作规程.md`**（审核员一页纸）：唯一人工步骤 = 触发提示词模板；内网入口约定；交付物位置；三类现象的处置（均非必须操作）。
- **README §2b 排错速查**：`Unknown file extension ".cmd"`（内网实测报错：根因为用 node 执行 psa.cmd，按 OS 选入口修正）+ Node 缺失 + 内网依赖镜像三条。
- 决策留档：人工投喂模式否决（skill 定位最少人工）；audit-run 程序化调度因内网无 HTTP API 删除（未来提供推理端点可重启）。人工介入点唯一 = 触发提示词，其余全自动。

## 1.9.3（2026-11-17）

### 新增（阶段四：块级均衡与附件切块治理，见《多轮审查优化方案_2026-11-17.md》§六）

- **附件块按 Sheet 切分**（`attachments.js`）：原每附件文件一块（35,481 字整块投喂，勾稽合审轮实为扫读）→ 每 Sheet 一块（不论 Sheet 大小，不做行组分段——Sheet 是附件天然语义单元，表内合计/权重/编号连续等勾稽关系不跨块）。仁和实测：att_1 1 块 → 6 个 Sheet 块（462–9,693 字）、att_4 → 10 块，共 19 个 Sheet 块。块标注 `附件号+Sheet 名+行范围`；句级 ID（`A{n}_{Sheet}_R{行}`）不变，回链/标注/去重不受影响；`chunk_id` 由 `att_N` 改为 `att_N_{Sheet 序}`。
- **相邻短大章合并**（`chunker.js` 新增 `mergeAdjacentSmallGroups`）：章组可审字符 <800 与文档相邻章合并（消除数百字超小块的任务过碎），累计达 1,500 封块、3,000 硬上限；**短章夹在两大章之间时归附后继大章组头部**（`pathOverride` 强制保持大章章名，防 section_path 取到短章标题）；front 前置组豁免。仁和实测：第3章（617 字）归附第4章组、第6章（584 字）归附第7章组，投喂包正文以第3/6章开头、本节结构透明显示合并范围。
- **滑窗均分**（`chunker.js` `slidingWindowSubchunks`）：块数 = ⌈总量/上限⌉、每块 = ⌈总量/块数⌉，消除贪心滑窗的尾部超小子块（如 1,649 字被切成 1,500+149）。10 万字稿 46 → 40 块，全部 ≤1,786 字、无 <300 字正文块（front 豁免除外）。
- 块级均衡后回归：audit 124 条 → report → annotate 47 批注全链路无回归；句 ID 总数 954（重叠句随切分边界变化），S135 等关键句齐全。

## 1.9.2（2026-11-17）

### 新增（大方案多轮审查优化 · 准确率优先，见《多轮审查优化方案_2026-11-17.md》）

- **整篇切块阈值 20000 → 10000**（`chunker.js`）：2 万字 ≈ 2 万 token，超出 35B 级模型有效注意力舒适区，逐句比对漏检率上升。阈值降后 1.8 万字方案自动落 chapter 档（实测仁和方案：whole 1 块 → chapter 16 块，平均 1,136 字/块），全部轮次退出注意力稀释区。200K 标称上下文 ≠ 有效注意力：塞得进去 ≠ 审得准。
- **投喂包审查纪律硬约束**（`chunk_prompt.js`）：尾部追加「仅报告有把握、能回链句级编号的问题；无问题返回空，禁止凑数/编造 sentence_id」——防多轮下的"凑数"产出与幻觉期望累积。
- **issues-add 句级回链校验**（`cli.js`）：合并前校验每条 issue 的 `sentence_id` 是否存在于切块清单（兼容旧字段），失配条目隔离、不写盘并逐条告警——幻觉产出无法混入报告数据；切块清单缺失/解析失败时跳过校验仅告警。实测：失配句 S999 被隔离、有效句正常合并。
- **SKILL.md 审查流程修订**：步骤 3 拆为「3 可执行（逐块）+ 3b 勾稽合审（跨块，不按单块切）」——勾稽本质是跨块比对，单块视野会漏；明确勾稽分工（数字类引擎 `BUILTIN_CHK_*` 兜底，语义勾稽轮补口径/表述一致性）；每轮「宁缺毋滥」纪律写入。
- 轮次模式决策：**采用模式 A（四步分维，块 × 单维规则子集）**，准确率优先、时间成本已确认接受；"每块一轮全维"与"两遍法"记录不实现（旗舰模型升级后备选）。回归：阈值调整后全流程（audit 124 条 → report → annotate 47 批注）无回归。

## 1.9.1（2026-11-16）

### 修正（annotate 同位置重复批注合并）

- **同一位置多条问题合并为一条批注**：排版检查对同一段常命中字体/字号/行距/间距等多项（实测一份 130 条的方案里 47 个位置有 24 个位置叠 2–7 个批注气泡），此前每条 issue 独立出批注。`annotate` 现按「段落 + 定位区间」合并：同一段落同一区间的多条问题 → 一条 Word 批注，头部汇总编号（「同一位置 N 项问题（第 a、b、… 条）」），子项逐条列出、位置只写一次、空行分隔。区间不同（同段不同摘录、语义不同句）不合并，不误伤各自的高亮定位。
- **文档级/表格级问题独立成组**：页面设置、表格级问题（location 无段号，兜底锚定首段）不再与首段自身问题混进同一条批注，单独汇总展示，子项带各自位置（「第 17 个表格」等不再丢失表格号）。
- **附件/未定位汇总批注改逐条版式**：每条「第 X 条 · Sheet…第 Y 行 + 问题」独立两行，不再挤在一个「问题：」行里换行堆叠。
- 实测回归：130 条 → 48 条批注（同位置合并 78 条），批注内子项总数 = 问题总数（无丢失）；commentRangeStart/End/Reference 与 comments.xml id 全配对、无重复区间标记、无重复 highlight；附件组、文档级组、语义单条批注格式均验证通过。
- **批注头行补充维度**：`第 N 条 · [排版/语义] · 规则` → `第 N 条 · [分类] 维度 · 规则`（维度取报告数据的 `dimension`，如「依据合规性/一致性勾稽/语言文字」；定位信息已由「位置」行承载，不另加字段）。附件组/未定位汇总子项同步走统一版式。回归：124 条子项头行维度 0 缺失。
- **严重度不得擅自标注**：现网规则未定义严重度，引擎不得代标。移除 `template_profile.js` 缺章问题硬编码的 `severity: "严重"`；`report_normalize` 的规则回填机制保留（仅认规则文件显式定义的严重度，规则没有即空）；JSONL 白名单中的 `severity` 为审查人员显式标注入口，保留。全链路验证：报告数据 severity 全空、终稿 docx/工作稿/标注批注均无【严重】/【一般】badge。

## 1.9.0（2026-11-12）

### 新增（issues-add · 语义落盘程序化，与 manuscript-audit v1.8.0 同源）

- 新增 `psa issues-add`：语义问题 JSONL（每行一条 issue）→ 程序化合并进 `报告数据.json` 的 `issues[]`。**落盘不再由 Agent 手改 JSON**——修复外站事故模式（模型把中文引号当成 JSON 分界符写坏 JSON，修复时又把整份大 JSON 读进上下文，超大 token 触发模型调用失败）。
- JSONL 逐行校验：结构引号必须 ASCII `"`（内容里的中文引号原样保留）；缺 `rule_id`、`original`/`reason` 全空、非对象行均报错；含中文引号的坏行给出定向提示。**出错逐行报错（含行号）且整批不写盘**；所有报错只含行号与原因，不回显文件内容，避免上下文爆炸。
- 合并逻辑与 `report` 同一代码路径：`dedupeIssues` 去重 → `normalizeReport` 归一维度（方案完整性/依据合规性/指标体系合理性/可执行性/一致性勾稽/语言文字）/回填规则标题/重算 `issue_stats`/`issue_count`；规则加载与 report 一致（通用 + `--profile` 类别专属）。可多次 `--input`；`--replace` 整体替换（修正历史结论用）；`--stem` 代替 `--cache-dir` 定位缓存。
- `报告数据.json` 损坏时报简短解析错误并指引重跑 `audit` 重建（JSONL 无需改动），不输出文件内容。
- 引擎生成的 Agent 指引同步更新（`切块清单.md` / 工作稿「使用说明」/ 排版报告「下一步」）：改为「JSONL → issues-add」流程，并把过时的 `npm run …` 提示改为 `psa …`。
- 文档同步：SKILL.md（落盘流程改写 + 禁读大 JSON / 禁手改 JSON 硬约束 + 命令块加步骤②）、README §4.3、script/README 用法。
- 回归验证：坏行逐行报错不写盘（中文引号行有提示）、正常合并 1→4（维度白名单正确、内容中文引号保留、规则标题回填）、统计重算、损坏 JSON 短报错、`--replace`（4→3）全部通过。

## 1.8.2（2026-11-12）

### 修正（真实 Word 模板的目录/编号列表误判）

- **目录条目误判为章（内网 35 章缺陷）**：`parse/docx.js` 新增 TOC 域区间跟踪（`fldChar` begin/instrText/end 复杂域栈），TOC 域结果区间内的段落永不判为章/节；识别 Word 2013+ 目录内容控件（`docPartGallery "Table of Contents"`）并整体跳过；`pStyle` 为目录样式（`toc1-9`/`目录1-9`）的段落同样排除。解析结果新增 `toc_detected` 结构性标记。
- **正文编号列表误判为章**：数字编号体例（「1、现场勘查」「2、测试准备」）判章前先做两项客观甄别——段落带 `w:numPr`（Word 自动编号列表）直接排除；不带编号标记时要求具备标题观感（首 run 加粗且字号 ≥ 四号/sz28），常规字重正文字号一律不判章。带标题样式的段落不受影响。
- **前置要素未识别（目录/变更说明）**：`template_profile.js` 前置要素匹配改用 `norm()` 归一化（容忍「目 录」「文 档 变 更 历 史 清 单」等加空格题注）；表格节点文本参与前置要素扫描（属性表/变更历史藏在表内或表头行时可识别）；`hasToc` 优先用解析器结构性证据，归一化文本兜底。
- **提取自检告警**：`template-extract` 输出新增自检——一级章 >15、章标题 key 重复、前置要素 0 项、目录未识别时打印 ⚠ 告警并写入批次 `_manifest.json` 的 `warnings` 字段，批次核对时可见。
- **回归验证**：构造含真实 TOC 域 + 编号列表 + 加空格题注的测试模板复现原缺陷（修复前：章 19/节虚增 6/前置要素仅 1 项/目录未识别；修复后：与干净基线画像逐项一致）；物品软件类与服务类模板提取结果与现网基线完全一致；仁和医院方案审核预检 66 条（该方案不含目录域/编号列表特征，新旧引擎输出一致，无回归）。

## 1.8.1（2026-11-11）

### 新增（Linux/macOS 兼容入口）

- 新增 `psa.sh`（bash）：Linux/macOS 入口，与 `psa.cmd` 等价；按 `uname` 挑选平台匹配的内置 Node（如 `runtime/node-linux/bin/node`），无内置则回退环境 `node`（≥18）。
- `psa.cmd` Node 解析改为「内置优先 → 环境回退」：包内 `runtime\node\node.exe` 缺失时自动使用 PATH 中的 `node`，不再直接报错退出。
- `node_modules` 随包分发，两个平台通用（入口直连 `src/cli.js`，不经 `.bin` 垫片）。
- 文档同步：SKILL.md 引擎入口、README §2 环境与依赖（Windows 内置可用；Linux/macOS 需环境 Node 或自放内置）。

## 1.8.0（2026-11-11）

### 新增（内嵌 Excel 附件结构比对）

- **模板入库**：`template-extract` 提取模板内嵌 Excel 工作簿的结构基准（锚点文件名 + Sheet 名 + 首行表头），写入 `template_profile.attachments`；模板未嵌入 Excel → 基准为空数组，日志注明「不做附件表结构比对」。
- **审核**：模板含基准时，对方案的内嵌工作簿按三级匹配对应——① 锚点文件名 → ② 附件编号 → ③ Sheet 名重合度（≥50%）→ ④ 文档序号兜底；比对 Sheet 缺失/多余与逐 Sheet 表头（重合 ≥2 列），输出 `BUILTIN_TPL_ATTACH_WORKBOOK_MISSING/_EXTRA`、`_SHEET_MISSING/_EXTRA`、`_HEADER_MISMATCH`。弱匹配（仅文档序号）在 reason 中提示人工复核。
- **锚点对应**：OLE 部件与锚点文本按 `document.xml.rels` 的 r:id 关联（用例库等附件嵌在正文中段时部件序 ≠ 文档序，不能按顺序对应）。
- 方案的同目录外部 xlsx 不参与结构比对（归勾稽）；勾稽与语义审不受影响。
- E2E 验证（以仁和方案为伪模板）：基准 4 工作簿/19 Sheet；自比 0 问题；改名+删 Sheet 负例正确报 `SHEET_MISSING/_EXTRA`。现有模板无内嵌 Excel → 审核日志显示「内嵌附件基准 0（不做附件结构比对）」，预检结果不变（64 条）。

## 1.7.7（2026-11-11）

### 修正（批注多行显示）

- 批注文本含多行（如附件合并批注的问题列表）时，此前放在单个 `w:t` 内用 `\n` 分隔，Word 不渲染 `w:t` 内换行导致挤成一行；现按逻辑行拆为多个 `w:p` 段落。
- 全量核对：标注副本 67 条批注（64 条单条 + 3 条附件合并）**完整覆盖 72 条报告问题，无缺失、无重复**。

## 1.7.6（2026-11-11）

### 修正（缺题注问题可定位）

- `BUILTIN_STRUCT_TABLE_CAPTION` 的 `original` 由「表前文本：xxx」改为直接写表前原文（描述已在 reason），报告「原文」列与标注定位共用真实文本。
- `annotate` 兼容旧缓存：匹配前剥掉「表前文本：」前缀。
- 仁和方案实测：标注定位 **72/72 全命中**，文档开头的「未能自动定位」汇总批注不再出现（兜底逻辑保留）。

## 1.7.5（2026-11-11）

### 新增（附件内问题锚定标注）

- 附件内嵌 Excel 的问题（sentence_id 形如 `A1_表24…_R27`）不再堆在文档开头汇总：`annotate` 现按附件号把批注**锚定到 Word 正文的附件图标段**，并高亮该段；读者双击图标打开 Excel，按批注中的 Sheet 与行号核对。
- 同一附件的多条问题**合并为一条批注**，内部逐行列出（序号与终稿一致）；OLE 对象在标注重写中保持完整。
- 锚点匹配限定「正文以『附件N』开头」的段落（标题段/文件名段）或 OLE 对象段，正文「见附件N」引用不会误匹配。
- 仁和方案实测：未定位 11 → 3（剩余为前置表格缺题注，仍在文档开头汇总）。

## 1.7.4（2026-11-11）

### 修正（终稿与标注编号统一）

- 新增 `orderIssuesLikeReport`：语义在前（原序）、排版按分组在后，**docx / xlsx / 标注副本共用同一编号基准**。
- 此前标注副本按 `报告数据.json` 原始数组顺序编号，而终稿按渲染顺序编号，同一序号指向不同问题；现三处「第 N 条」一致。
- 附件类问题（如权重表 R27 行）无法在 Word 正文定位，仍汇总批注于文档开头，但序号与终稿一致。

## 1.7.3（2026-11-11）

### 删除（连续空段预检）

- 删除 `BUILTIN_STRUCT_BLANK_STACK`（异常连续空段检测）：该问题由排版扫描的间距类规则兜底，脚本预检不再单独报。
- 移除 `src/rules/structure.js` 中的检测逻辑；`内置规则说明.md` 同步删除该条目。

## 1.7.2（2026-11-11）

### 删除（内置长句预检）

- 删除 `BUILTIN_LANG_LONG_SENTENCE`（单句 ≥120 字粗检）：仁和方案实测命中 33 次，长句问题改由语义规则 `LANG_005`（大模型按语境判定）负责，脚本不再预检。
- 移除 `src/rules/language.js` 与 `unified.js` 中的调用；`内置规则说明.md` 同步删除该条目。

## 1.7.1（2026-11-11）

### 修正（内置预检词表方案化）

- 关键词类预检词表来自旧稿件审核 skill，4 条与方案语境不匹配（在正式方案中永不命中，属死词），已全部重写：
  - `BUILTIN_LANG_004` 口语化网络用语（搞定/忽悠/吹牛…）→ **草稿痕迹与非书面表述**（待定/待补充/此处省略/TBD…），与语义规则 SKEL_003 呼应。
  - `BUILTIN_LANG_005` 含糊程度词（超多/巨多/好多）→ **含糊量化与程度词**（大幅提升/显著改善/明显提高/多次/若干），对照 IND_001。
  - `BUILTIN_STD_001` 绝对化断言扩充：万无一失、零风险、完全杜绝、绝对不会。
  - `BUILTIN_STD_002` 夸大营销表述（史上最/完爆/碾压/必看…）→ **夸大与不实领先表述**（业界领先/国际领先/行业首创/最先进/国内一流/全球首发）。
- `BUILTIN_LANG_001/002/003`（字词重复/标点叠用/矛盾标点）为通用校对，保持不变。
- 算法类内置（`BUILTIN_STRUCT_/SKEL_/TPL_/CHK_/LONG_SENTENCE`）均为方案审核专用，未改动。
- 词表维护位置不变：`rules/general/内置预检.md`（审查人员可直接改，不占业务号段）。仁和方案回归：命中与误报均无变化。

## 1.7.0（2026-11-11）

### 新增（排版规则补充高价值字段）

- 表头行数：解析 `tblHeader` 标记（未标记按 1 行），收集表新增「表头行数」，审核新增 `TABLE_HEADER_ROWS`。
- 页码：解析页眉/页脚 `PAGE` 域及其对齐，收集表新增「页码 / 页码位置 / 页码对齐」，审核新增 `PAGE_NUMBER_MISSING`、`PAGE_NUMBER_ALIGN`。
- 页眉：解析页眉文本与对齐，收集表新增「页眉文本」，审核新增 `HEADER_MISSING`（仅模板有页眉时校验）。
- 题注编号：归纳表题/图题编号格式（表N-M / 表N / 图N-M / 图N），收集表新增「表题编号 / 图题编号」，审核新增 `CAPTION_TABLE_FORMAT`、`CAPTION_FIGURE_FORMAT`（只校验已存在的题注）。
- 多行表头：表头行内的单元格统一按「表头」角色聚合（此前只取首行）。
- 未纳入：列宽/行高、缩进/边框底纹、上标下标、文档网格等不稳定或与方案质量无关的项，避免误报。

## 1.6.0（2026-11-10）

### 变更（模板入库改为「生成批次 → 确认入库」）

- `template-extract` 不再直接写 `profiles/<slug>/`：改为生成到 `规则待入库/模板入库/<类>/<时间戳>/`，每次运行新建独立目录，不覆盖旧批次；可用 `--out-root` 换根目录。
- 新增 `template-apply`（模板入库步骤②）：把人工核对后的批次写入 `profiles/<slug>/`，同时打印与现网画像差异、写 `_applied.json` 留痕；`--pending <批次目录>` 或 `--profile <类>`（取最新批次）。
- 批次新增 `_manifest.json`（类别 / 模板 / 指纹 / 版本 / 文件列表），供确认入库识别。
- 未确认的批次可保留或删除，现网档案不受影响。

## 1.5.0（2026-11-10）

### 变更（删除排版规则微调入库）

- 删除 E1l「排版规则微调入库」整条流程：`layout-from-sample`、`layout-build` 命令及排版预览/晋升逻辑全部移除。
- `rules-prepare` / `rules-apply` 只处理语义规则；不再有 `--skip-semantic` / `--skip-layout` / `--skip-layout-sample` / `--layout-sample` / `--layout-preview` / `--layout-dir` / `--layout-status` / `--force-empty-layout` 等排版选项。
- 排版规则唯一入口：`template-extract --with-layout`（从模板 docx 自动生成 `ruleset.*.json` + `layout_checklist.xlsx`）；要调整排版请改模板后重跑，不再支持手工收集表入库。
- 清理：`layout_from_excel.js` 去掉默认 `layout/` 输出与 `writeLayoutPreviewSummary`；`rules_prepare.js` / `rules_apply.js` / `rules_batch.js` 去掉排版支路与预览目录常量（`_latest_batch.json` 不再含排版字段）。
- `layout-check` 仍保留为内部调试命令，但改为必须显式 `-r <规则集>`（不再指向已删除的 `layout/`）。

## 1.4.0（2026-11-10）

### 变更（模板入库合并排版）

- 明确「模板入库一条命令出两套规则」：`template-extract --profile <类> --with-layout` 同时生成结构规则（`template_profile.json/.md`、`table_rules.md`）与排版规则（`ruleset.default.json`、`layout_checklist.xlsx`）。
- E1l 降级为**手工微调支路**（改收集表后重出预览）；常规不再单独执行。
- 不加 `--with-layout` 时只刷新结构规则，保留已微调的排版规则集，避免误覆盖。

## 1.3.0（2026-11-10）

### 变更（档案英文命名 / 去掉通用排版目录）

- 类别档案目录改为英文 slug：`profiles/service`、`profiles/software`；`--profile` 仍接受中文类别名（服务类/物品软件类），也接受 `service`/`software`。
- 档案内文件统一英文：`skeleton.md`、`template_profile.json`、`template_profile.md`、`table_rules.md`、`ruleset.default.json`、`layout_checklist.xlsx`；读取端兼容旧中文名（骨架.md / 模板画像.json / 表结构规则.md）。
- 删除通用排版目录 `layout/`：排版标准只随类别模板存在；无档案时 audit 跳过版式比对（日志说明），不再写空占位规则集。

## 1.2.0（2026-11-10）

### 变更（目录分层）

- 非脚本文件移出 `script/`，与脚本目录同级：`rules/`、`layout/`、`profiles/`、`runtime/`、`config.json` 现位于 **Skill 根**；`script/` 只保留脚本逻辑（`psa.cmd` / `src/` / `tests/` / `package.json` / `node_modules/`）。
- `psa.cmd` 改为相对 Skill 根定位 `runtime/node/node.exe`；CLI 以 Skill 根为数据根（`PACKAGE_ROOT`），仓库根（`方案/`、`缓存/`、`审核报告/`、`规则原料/`、`规则待入库/`）计算方式不变。
- 所有默认路径（`--rules-dir` / `--layout-dir` / `--profile` 档案目录 / `config.json`）随之更新；移动整个 Skill 文件夹不影响运行，无需改配置。

## 1.1.0（2026-11-10）

### 变更（规则归属与目录规整）

- 语义规则目录改为 **判定方式 × 适用范围** 结构：`rules/general/`（通用，001-099）、`rules/service/`（服务类，101-199）、`rules/software/`（物品软件类，201-299）；`rule_cards.md`、`_index.md` 为生成物，留在 `rules/` 根。
- 规则入库新增 `--ruleset 通用|服务类|物品软件类`（或 general/service/software）：`extract` / `rules-prepare` 写入归属标记（`_target_ruleset.json` / `_latest_batch.json`），`rules-check` / `rules-apply` 自动沿用；号段不符阻断 `ID_RANGE_MISMATCH`。
- 审核加载口径固定：`audit --profile <类>` = `rules/general` + 该类目录 + 该类模板画像/排版规则；无 `--profile` 仅通用规则。
- 模板入库（`template-extract`）新增派生产物 `profiles/<类>/表结构规则.md`（每表一条 `TPL_TBL_*`，重跑覆盖，判定仍由算法执行）。

## 1.0.0（2026-11-09）

自 `manuscript-audit`（稿件审核）v1.6.0 派生，改造为**测评方案审核**引擎。

### 新增

- **类别档案（profile）机制**：`script/profiles/<类>/` 三槽位（骨架.md / layout.json / rules/*.md），预置「服务类」「物品软件类」；`audit --profile` 加载，缺失时降级通用审。
- **Excel 附件勾稽**（`src/audit/attachments.js`）：附件自动发现与解析；`BUILTIN_CHK_SUM_001` 合计行校验、`BUILTIN_CHK_SUM_002` 权重列 100%、`BUILTIN_CHK_SEQ_001` 编号跳号/重复、`BUILTIN_SKEL_EMPTY_1` 空表；附件行进入切块（`att_*`，行 id `A<N>_<Sheet>_R<行>`）供语义审。
- **方案骨架比对**（`src/profile.js`）：必备章节缺失 → `BUILTIN_SKEL_MISSING`；骨架.md 支持注释块（未启用）。
- **规则来源支持 docx**：制度/打回记录 Word 走 `extract`（xlsx 收集表流程不变）。
- 标题识别支持「1 概述」式单数字章节体例。

### 变更

- 维度体系五维→六维：方案完整性 / 依据合规性 / 指标体系合理性 / 可执行性 / 一致性勾稽 / 语言文字；业务前缀 `STRUCT/STYLE/RULE` → `SKEL/STD/IND/EXEC/CHK`（集中配置：`src/rules/dimensions.js`）。
- 排版规则集改为**按类别一份**（`profiles/<类>/layout.json`），默认 ruleset 重置为空占位。
- 通用规则库重写：30 条业务规则（SKEL 6 / STD 5 / IND 5 / EXEC 5 / CHK 4 / LANG 5）+ 7 条内置预检。
- 入口 `msa.cmd` → `psa.cmd`；CLI 更名 `plan-audit`；目录约定 `稿件/` → `方案/`；报告文案全面切方案语境。
