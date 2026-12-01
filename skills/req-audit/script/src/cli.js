#!/usr/bin/env node
/**
 * 文档预处理 CLI：解析 / 切块 / 结构预检 / 附件勾稽；终稿导出；规则原料抽取。
 * 不连接大模型；语义审查/规则提炼请用 Cursor Skill plan-audit。
 *
 * 目录约定：
 *   缓存/<文档名>/     — 切块、预检、工作稿（Agent 用）
 *   审核结果/<文档名>/ — 终稿 审核结果_时间戳.docx + .xlsx
 *   方案/              — 待审方案 docx + Excel 附件
 *   规则原料/          — 制度/打回收集表（docx/xlsx）
 *   规则待入库/        — 抽取原文 + AI 待审规则稿
 */
import { buildProgram } from "./commands/program.js";

buildProgram().parseAsync(process.argv).catch((err) => {
  if (err?.userFacing) console.error(`✗ ${err.message}`);
  else console.error(err);
  process.exitCode = 1;
});
