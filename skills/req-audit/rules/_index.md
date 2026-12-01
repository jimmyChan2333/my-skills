# 规则短索引（自动生成，勿手改）

> 供语义审查**分步加载**：先看本索引定位 ID，本步再只读对应 `*.md` 正文。
> `BUILTIN_*` 为系统内置（不占业务号段）；说明见 `内置规则说明.md`。
> `req/`、`req-agent/` 为需求文档域规则（需求文档=_3xx、Agent需求文档=_4xx），仅 `audit --profile <类>` 时并入。
> 重新生成：`npm run rules-index`

## SKEL_*（6）— 文档完整性 · skeleton.md（需求文档域）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| SKEL_301 | 缺少背景与目标章节 | 背景, 目的 | req/skeleton.md |
| SKEL_302 | 缺少用户与场景章节 | 用户, 场景, 角色 | req/skeleton.md |
| SKEL_303 | 缺少需求范围（In/Out of Scope） | 范围, 不做, scope | req/skeleton.md |
| SKEL_304 | 缺少功能说明主体 | 功能说明, 功能需求 | req/skeleton.md |
| SKEL_305 | 缺少异常与边界说明 | 异常, 边界 | req/skeleton.md |
| SKEL_306 | 缺少数据埋点方案 | 埋点, 数据上报 | req/skeleton.md |

## GOAL_*（6）— 目标与价值 · goals.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| GOAL_307 | 目标不可衡量 | 提升, 优化, 改善 | req/goals.md |
| GOAL_308 | 成功指标缺失 | 成功标准, 北极星 | req/goals.md |
| GOAL_309 | 目标与背景脱节 | 因此, 所以 | req/goals.md |
| GOAL_310 | 未定义目标用户 | 面向, 服务于 | req/goals.md |
| GOAL_401 | 未回答"为什么用 Agent 而非传统方案" | Agent, 智能体, 大模型 | req-agent/agent.md |
| GOAL_402 | Agent 成功口径无评估依据 | 效果, 准确率 | req-agent/agent.md |

## FUNC_*（10）— 功能与流程 · functions.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| FUNC_311 | 状态流转有去无回 | 状态 | req/functions.md |
| FUNC_312 | 流程分支覆盖不全 | 流程, 若, 如果 | req/functions.md |
| FUNC_313 | 权限矩阵缺失 | 权限, 角色 | req/functions.md |
| FUNC_314 | 流程闭环断裂 | 提交, 审核, 通过 | req/functions.md |
| FUNC_315 | 功能点无编号 | 功能点 | req/functions.md |
| FUNC_316 | 交互时序未定义 | 异步, 同步, 加载 | req/functions.md |
| FUNC_403 | Agent 身份与角色定义不清 | 角色, 人设, 身份 | req-agent/agent.md |
| FUNC_404 | 决策权限边界未定义 | 自主, 权限, 决策 | req-agent/agent.md |
| FUNC_405 | 输入输出契约缺失 | 输入, 输出, schema | req-agent/agent.md |
| FUNC_406 | 行为规约缺反例清单 | 规约, 禁止, 反例 | req-agent/agent.md |

## EDGE_*（12）— 异常与边界 · boundaries.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| EDGE_317 | 空状态未定义 | 列表, 空数据, 无记录 | req/boundaries.md |
| EDGE_318 | 报错文案未定义 | 失败, 错误 | req/boundaries.md |
| EDGE_319 | 权限不足场景缺失 | 无权限, 权限 | req/boundaries.md |
| EDGE_320 | 并发冲突未定义 | 编辑, 同时, 并发 | req/boundaries.md |
| EDGE_321 | 历史数据兼容缺失 | 存量, 历史数据, 老数据 | req/boundaries.md |
| EDGE_322 | 第三方依赖失败未定义 | 第三方, 接口, 依赖 | req/boundaries.md |
| EDGE_323 | 降级方案缺失 | 降级, 兜底 | req/boundaries.md |
| EDGE_324 | 超时与重试未定义 | 超时, 重试 | req/boundaries.md |
| EDGE_407 | 输入无降级策略 | 输入, 异常, 降级 | req-agent/agent.md |
| EDGE_408 | 输出缺置信度与证据要求 | 置信度, evidence, 依据 | req-agent/agent.md |
| EDGE_409 | 幻觉防范机制缺失 | 幻觉, 编造 | req-agent/agent.md |
| EDGE_410 | Agent 特有风险未列 | 越权, 泄露, 注入 | req-agent/agent.md |

## DATA_*（8）— 数据与埋点 · data.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| DATA_325 | 埋点事件无定义 | 埋点, 事件 | req/data.md |
| DATA_326 | 事件无触发场景 | 触发 | req/data.md |
| DATA_327 | 指标无埋点支撑 | 指标, 转化率, 留存 | req/data.md |
| DATA_328 | 埋点无验收责任人 | 验收, 埋点验收 | req/data.md |
| DATA_329 | 无复盘机制 | 复盘, 上线后 | req/data.md |
| DATA_411 | 离线评估集缺失 | 评估集, 测试集 | req-agent/agent.md |
| DATA_412 | 失败模式监控缺失 | 监控, 告警 | req-agent/agent.md |
| DATA_415 | 反馈回流与演进机制缺失 | 回流, 迭代, 飞轮 | req-agent/agent.md |

## EXEC_*（8）— 可执行性与验收 · executability.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| EXEC_330 | 验收标准不可测 | 验收标准, AC | req/executability.md |
| EXEC_331 | AC 与功能点无对应 | AC, 验收 | req/executability.md |
| EXEC_332 | 性能指标无场景 | 性能, 响应时间, 并发 | req/executability.md |
| EXEC_333 | 兼容范围未定义 | 兼容, 浏览器, 版本 | req/executability.md |
| EXEC_334 | 依赖接口未列明 | 依赖, 接口, 中台 | req/executability.md |
| EXEC_335 | 灰度回滚缺失 | 灰度, 回滚, 上线 | req/executability.md |
| EXEC_413 | 人工兜底入口未明确 | 人工, 转人工, 兜底 | req-agent/agent.md |
| EXEC_414 | 灰度节奏未规划 | 灰度, 上线 | req-agent/agent.md |

## CHK_*（3）— 一致性勾稽 · crosscheck.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| CHK_336 | 状态名前后不一致 | 状态 | req/crosscheck.md |
| CHK_337 | 数字口径前后不一致 | 数量, 上限, 金额 | req/crosscheck.md |
| CHK_338 | 术语不统一 | 工单, 订单, 任务 | req/crosscheck.md |

## LANG_*（4）— 语言文字与反模式 · language.md

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| LANG_339 | "细节后面再定"无归宿 | 后面再定, 下个版本再说, 后续补充 | req/language.md |
| LANG_340 | 待定项无责任人期限 | 待定, TBD, 待确认 | req/language.md |
| LANG_341 | 绝对化断言无依据 | 绝对, 百分百, 一定 | req/language.md |
| LANG_342 | 指代不明 | 该, 上述, 其 | req/language.md |

## BUILTIN_*（3）— 系统内置预检 · builtin-precheck.md（不占业务号）

| ID | 标题 | 关键词 | 文件 |
|----|------|--------|------|
| BUILTIN_LANG_301 | 待定类词预检 | 后面再定, 待定, TBD, 后续补充, 再说 | req/builtin-precheck.md |
| BUILTIN_LANG_302 | 绝对化断言预检 | 绝对, 百分百, 100%保证, 一定不会 | req/builtin-precheck.md |
| BUILTIN_CHK_301 | 占位符残留预检 | 待补充, XXX, ??, 占位 | req/builtin-precheck.md |

合计 **60** 条。
