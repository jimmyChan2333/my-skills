# 参考（非执行必需）

- 操作手册：[`README.md`](README.md)（路径、报告字段、对人流程）
- Agent 流程：[`SKILL.md`](SKILL.md)（A / E1 规则入库 / E3 模板入库（生成批次→确认）/ E2）
- 引擎：[`script/README.md`](script/README.md)
- 规则短索引：`rules/_index.md`（生成物）
- 语义规则目录：`rules/general/`（通用，0xx）、`rules/service/`（服务类，1xx）、`rules/software/`（物品软件类，2xx）
- 内置规则：`rules/general/内置规则说明.md`、`general/内置预检.md`（`BUILTIN_*`，含附件勾稽算法）
- 类别档案：`profiles/<slug>/`（骨架 / 模板画像与表结构规则 / 排版 ruleset / 分类规则兼容槽位；状态自查 `psa.cmd profiles`）
- 入口：**规则入库**（语义）或 **模板入库**（结构+排版，生成时间戳批次）→ 核对 → **确认入库**（`rules-apply` / `template-apply`）
