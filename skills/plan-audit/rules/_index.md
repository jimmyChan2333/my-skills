# 规则短索引（自动生成，勿手改）

> 供语义审查**分步加载**：先看本索引定位 ID，本步再只读对应 `*.md` 正文。
> `BUILTIN_*` 为系统内置（不占业务号段）；说明见 `内置规则说明.md`。
> `service/`、`software/` 为类别专属规则（服务类=_1xx、物品软件类=_2xx），仅 `audit --profile <类>` 时并入。
> 重新生成：`npm run rules-index`

## SKEL_*（6）— 方案完整性 · skeleton.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| SKEL_001 | 章节编号与层级统一 | 章节, 目录, 标题, 层级 | general/skeleton.md |
| SKEL_002 | 必备章节不得缺失或空泛 | 待补充, 缺失, 空缺 | general/skeleton.md |
| SKEL_003 | 占位符与模板残留清理 | XXX, 待补充, 【模板】, TBD, 待定 | general/skeleton.md |
| SKEL_004 | 图表题注与引用对应 | 如表, 见图, 表N, 图N, 题注 | general/skeleton.md |
| SKEL_005 | 目录与正文一致 | 目录 | general/skeleton.md |
| SKEL_006 | 附件枚举与正文引用齐全 | 附件, 附录, 附表 | general/skeleton.md |

## STD_*（7）— 依据合规性 · standards.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| STD_001 | 标准引用须写明编号与版本 | GB, GB/T, ISO, 标准, 规范 | general/standards.md |
| STD_002 | 引用依据须与内容对应 | 依据, 引用, 按照 | general/standards.md |
| STD_003 | 禁止无依据的绝对化断言 | 绝对, 百分百, 永远, 必定, 毫无疑问, 完全可靠 | general/standards.md |
| STD_004 | 关键数据与结论须可追溯 | 据悉, 据说, 有消息称, 网传, 预计 | general/standards.md |
| STD_005 | 保密与敏感信息红线 | 内部, 未公开, 机密, 仅供内部, 保密 | general/standards.md |
| STD_101 | 服务类依据须引用 IT 服务标准或 SLA | GB/T 28827, 运行维护, 服务级别, SLA, 依据 | service/service.md |
| STD_201 | 软件类依据须引用软件专项标准并说明适用性 | GB/T 25000.51, GB/T 28035, GB/T 15532, 依据, 标准 | software/software.md |

## IND_*（7）— 指标体系 · indicators.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| IND_001 | 指标须可量化可验证 | 指标, 量化, 可验证, 定性 | general/indicators.md |
| IND_002 | 评分标准须明确无歧义 | 评分, 打分, 满分, 扣分, 及格 | general/indicators.md |
| IND_003 | 权重设定须说明依据且合计正确 | 权重, 合计, 100%, 比例 | general/indicators.md |
| IND_004 | 指标须覆盖测评对象与需求 | 覆盖, 遗漏, 对应, 需求 | general/indicators.md |
| IND_005 | 评分方法与指标体系一致 | 评分方法, 计分, 综合评分, 计算 | general/indicators.md |
| IND_101 | 服务考核指标维度须完整 | 人员, 资源, 考核, 服务过程, 应急响应 | service/service.md |
| IND_201 | 指标体系须覆盖软件质量特性 | 功能性, 性能效率, 信息安全性, 可靠性, 易用性, 质量特性 | software/software.md |

## EXEC_*（11）— 可执行性 · executability.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| EXEC_001 | 进度安排须明确可核查 | 进度, 时间, 计划, 工期, 节点 | general/executability.md |
| EXEC_002 | 人员配置与资质对应 | 人员, 资质, 团队, 投入 | general/executability.md |
| EXEC_003 | 测评工具与环境须具体 | 工具, 环境, 设备, 软件, 版本 | general/executability.md |
| EXEC_004 | 风险控制与应对措施可行 | 风险, 应急, 回退, 影响, 措施 | general/executability.md |
| EXEC_005 | 交付物清单明确完整 | 交付, 成果, 报告, 清单 | general/executability.md |
| EXEC_101 | 分期考核安排须明确 | 考核, 分期, 服务期, 频次, 结算 | service/service.md |
| EXEC_102 | 服务承诺须可验证 | 满意度, 响应时限, 覆盖率, 承诺, 量化 | service/service.md |
| EXEC_103 | 应急响应要求须落实 | 应急, 响应, 预案, 升级, 演练 | service/service.md |
| EXEC_201 | 测试用例要素须齐全 | 用例, 前置条件, 操作步骤, 预期结果, 优先级 | software/software.md |
| EXEC_202 | 缺陷分级与复测判定须明确 | 缺陷, 分级, 复测, 整改, 验收结论 | software/software.md |
| EXEC_203 | 验收环节安排须完整 | 到货, 安装调试, 验收环节, 部署, 配套 | software/software.md |

## CHK_*（7）— 一致性勾稽 · crosscheck.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| CHK_001 | 正文与附件数据一致 | 共, 合计, 附件, 一致 | general/crosscheck.md |
| CHK_002 | 多附件之间相互对应 | 对应, 附件, 附表 | general/crosscheck.md |
| CHK_003 | 数值口径与单位统一 | 口径, 单位, 万元, %, 百分比 | general/crosscheck.md |
| CHK_004 | 前后文表述一致 | 前后, 一致, 冲突 | general/crosscheck.md |
| CHK_101 | 服务投入与合同约定一致 | 服务期限, 人员, 驻场, 合同, 范围 | service/service.md |
| CHK_201 | 用例须与测试要素和测评对象对应 | 用例, 对应, 覆盖, 子系统, 要素 | software/software.md |
| CHK_202 | 功能核验方式与比率须写明 | 抽检, 核验, 比率, 功能, 覆盖 | software/software.md |

## LANG_*（5）— 语言文字 · language.md 等（业务）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| LANG_001 | 错别字与明显别字 | 的地得, 在再, 即既 | general/language.md |
| LANG_002 | 语句须完整通顺 | 残句, 不通顺, 成分残缺 | general/language.md |
| LANG_003 | 避免同句内无意义重复 | 进行进行, 的的, 了了 | general/language.md |
| LANG_004 | 标点使用规范 | 。。, ！！, ，。 | general/language.md |
| LANG_005 | 单句不宜过长难读 | 过长, 逗号连用 | general/language.md |

## BUILTIN_*（7）— 系统内置预检 · 内置预检.md（不占业务号）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| BUILTIN_LANG_004 | 草稿痕迹与非书面表述（预检） | 待定, 待补充, 此处省略, TBD, 大概就行, 应该没问题 | general/内置预检.md |
| BUILTIN_LANG_005 | 含糊量化与程度词（预检） | 大幅提升, 显著改善, 明显提高, 多次, 若干 | general/内置预检.md |
| BUILTIN_STD_001 | 绝对化断言（预检） | 百分之百, 绝对安全, 永远不会, 毫无疑问, 万无一失, 零风险, 完全杜绝, 绝对不会 | general/内置预检.md |
| BUILTIN_STD_002 | 夸大与不实领先表述（预检） | 业界领先, 国际领先, 行业首创, 最先进, 国内一流, 全球首发 | general/内置预检.md |
| BUILTIN_LANG_001 | 无意义字词重复（预检） | 的的, 了了, 是是, 在在, 进行进行 | general/内置预检.md |
| BUILTIN_LANG_002 | 标点异常叠用（预检） | 。。\|！！\|？？ | general/内置预检.md |
| BUILTIN_LANG_003 | 矛盾标点组合（预检） | ，。\|。， | general/内置预检.md |

合计 **50** 条。
