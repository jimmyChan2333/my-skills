# 流程总表（INDEX）

> **唯一 ID**：`WF-三位递增数字`，由总表 `registry.json` 分配，ID 一经分配永久不变，删除后不复用。
> **分区规则**：`status = solidified` 为已固化；`draft` 为未固化（草稿）；两类流程分开管理，草稿不可计入日常批量执行。
> **权威来源**：机器总表为 `workflows/registry.json`，本文件表格区由 `node tools/flowctl.js sync-index` 自动生成，**勿手工编辑表格**。
> 示例档案（`_examples/` 下）仅为格式演示，不登记入表。

## 已固化（可日常执行）

<!-- index:auto:solidified -->
| 编号 | 流程名称 | 版本 | 开关 | 确认日期 | 所在位置 | 备份 |
|---|---|---|---|---|---|---|
<!-- index:auto:solidified:end -->

<!-- index:auto:draft -->
（暂无）
<!-- index:auto:draft:end -->

<!-- index:auto:stats -->
- 已固化：0 ｜ 草稿：0
- 下一个可用 ID：**WF-001**
- 最近更新：—
<!-- index:auto:stats:end -->
