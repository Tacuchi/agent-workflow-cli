// Canonical list of every CLI command. This is the single source of truth for
// "which commands exist": a name with a space (`hub tidy`) is reached through
// its group, the help grouping guard test asserts each top-level name has a
// real home in help-groups.ts, and the order here is the order a group's help
// lists its subcommands in.

import type { CliCommand } from "../registry.js";
import { addSourceCommand } from "./add-source.js";
import { amendCommand } from "./amend.js";
import { checkBranchCommand } from "./check-branch.js";
import { codeScanCommand } from "./code-scan.js";
import { contextBudgetCommand } from "./context-budget.js";
import { contextPlanCommand } from "./context-plan.js";
import { cutIntentCommand } from "./cut-intent.js";
import { harnessCommand, logsCommand, nextNumberCommand, profilesCommand } from "./dev-only.js";
import { discardCommand } from "./discard.js";
import { docBranchCommand } from "./doc-branch.js";
import { doctorCommand } from "./doctor.js";
import { exportScriptsCommand } from "./export.js";
import { flowCommand } from "./flow.js";
import { gitFlowCommand } from "./git-flow.js";
import { hostDoctorCommand } from "./host-doctor.js";
import { hostMemoryCommand } from "./host-memory.js";
import { hubBlockUpsertCommand } from "./hub-block.js";
import { hubCompactCommand } from "./hub-compact.js";
import { hubInitCommand } from "./hub-init.js";
import { hubMigrateCommand } from "./hub-migrate.js";
import { hubMoveCommand } from "./hub-move.js";
import { hubTidyCommand } from "./hub-tidy.js";
import { hubsCommand } from "./hubs.js";
import { mergeStateCommand } from "./merge-state.js";
import { attachMultirootCommand, detachMultirootCommand } from "./multiroot.js";
import { planCommand } from "./plan.js";
import { pluginDoctorCommand } from "./plugin-doctor.js";
import { releasePassCommand } from "./release-pass.js";
import { removeSourceCommand } from "./remove-source.js";
import { resealCommand } from "./reseal.js";
import { resumeCommand } from "./resume.js";
import { selfCommand } from "./self.js";
import {
  setExceptionBranchCommand,
  setQaBranchCommand,
  setWorkingBranchCommand,
} from "./set-branch.js";
import { setEditModeCommand } from "./set-edit-mode.js";
import { setPipelineCommand } from "./set-pipeline.js";
import { settleCommand } from "./settle.js";
import { skillsCommand } from "./skills.js";
import { sourcesCommand } from "./sources.js";
import { stackCommand } from "./stack.js";
import { statusCommand } from "./status.js";
import { visibilityCommand } from "./visibility.js";

export const ALL_COMMANDS: readonly CliCommand[] = [
  // `aw source <subcommand>`: the hub's declared sources.
  sourcesCommand,
  addSourceCommand,
  removeSourceCommand,
  setWorkingBranchCommand,
  setQaBranchCommand,
  setExceptionBranchCommand,
  setEditModeCommand,
  setPipelineCommand,
  // `aw doc <subcommand>`: a spec or plan maintained in place. `discard` marks
  // it abandoned; `reseal` rewrites the baseline of a plan whose review found
  // it still holds; `amend` corrects the wording of a closed one; `settle`
  // discharges what a decision note left owing; `branch` records its branch.
  discardCommand,
  amendCommand,
  resealCommand,
  settleCommand,
  docBranchCommand,
  // `aw doctor` is the aggregate; its subcommands check one piece only.
  doctorCommand,
  pluginDoctorCommand,
  hostDoctorCommand,
  visibilityCommand,
  contextBudgetCommand,
  contextPlanCommand,
  attachMultirootCommand,
  detachMultirootCommand,
  // `aw hub <subcommand>`: the hub itself. `migrate` is the punctual way into
  // the current model for a hub that carries a legacy series.
  hubInitCommand,
  hubMoveCommand,
  hubTidyCommand,
  hubCompactCommand,
  hubBlockUpsertCommand,
  hubMigrateCommand,
  hubsCommand,
  gitFlowCommand,
  mergeStateCommand,
  checkBranchCommand,
  statusCommand,
  resumeCommand,
  hostMemoryCommand,
  stackCommand,
  skillsCommand,
  flowCommand,
  nextNumberCommand,
  // The one place a human intention enters the hub: how a cut of plans born
  // from one spec was meant to be executed.
  cutIntentCommand,
  // The production axis: a pass is its own object, and 'closed' is not
  // 'released'.
  releasePassCommand,
  // The whole plan grammar without a run.
  planCommand,
  exportScriptsCommand,
  codeScanCommand,
  selfCommand,
  harnessCommand,
  profilesCommand,
  logsCommand,
];
