import { Command } from "commander";
import { registerAuditCommand } from "./audit.js";
import { registerReportCommand } from "./report.js";
import { registerIssuesAddCommand, registerIssuesConfirmCommand } from "./issues.js";
import {
  registerAuditMarkCommand,
  registerAuditStatusCommand,
  registerAuditRepairCommand,
} from "./ledger.js";
import {
  registerConfigSetCommand,
  registerConfigCalibrateCommand,
  registerConfigGetCommand,
} from "./config.js";
import {
  registerAnnotateCommand,
  registerDiffAuditCommand,
  registerReauditCommand,
  registerProposalsAddCommand,
  registerProposalApplyCommand,
  registerProposalRollbackCommand,
} from "./revision.js";
import {
  registerProfilesCommand,
  registerTemplateExtractCommand,
  registerTemplateApplyCommand,
} from "./template.js";
import {
  registerExtractCommand,
  registerRulesCheckCommand,
  registerRulesIndexCommand,
  registerRulesPrepareCommand,
  registerRulesApplyCommand,
} from "./rules.js";
import { registerLayoutCheckCommand } from "./layout.js";

/** 按既有顺序注册全部命令（--help 列表顺序与原 cli.js 保持一致） */
export function buildProgram() {
  const program = new Command();
  program
    .name("plan-audit")
    .description("需求文档预处理与终稿导出（不调模型）。语义审查请用 Agent。")
    .version("2.1.0");

  registerAuditCommand(program);
  registerReportCommand(program);
  registerIssuesAddCommand(program);
  registerAuditMarkCommand(program);
  registerAuditStatusCommand(program);
  registerAuditRepairCommand(program);
  registerConfigSetCommand(program);
  registerConfigCalibrateCommand(program);
  registerConfigGetCommand(program);
  registerAnnotateCommand(program);
  registerDiffAuditCommand(program);
  registerReauditCommand(program);
  registerIssuesConfirmCommand(program);
  registerProposalsAddCommand(program);
  registerProposalApplyCommand(program);
  registerProposalRollbackCommand(program);
  registerProfilesCommand(program);
  registerTemplateExtractCommand(program);
  registerTemplateApplyCommand(program);
  registerExtractCommand(program);
  registerRulesCheckCommand(program);
  registerRulesIndexCommand(program);
  registerRulesPrepareCommand(program);
  registerRulesApplyCommand(program);
  registerLayoutCheckCommand(program);

  return program;
}
