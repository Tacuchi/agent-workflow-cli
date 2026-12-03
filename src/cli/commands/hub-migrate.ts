/**
 * `aw hub-migrate`: bring a hub whose block predates 29.0.0 up to the model
 * the rest of the CLI operates, and with `--documents` delete what the session
 * model left behind.
 *
 * The block migration is read-only by default and explicit by design: nothing
 * is written until somebody types `--apply`, and what gets written is
 * re-derived under the hub lock at that moment.
 */

import { ensureAgentWorkflowMaterialized } from "../../application/hub-materialization-service.js";
import {
  type HubMigrationApplied,
  applyHubMigration,
} from "../../application/hub-migrate/apply.js";
import { KEEP_CHOICE_TEXT, type KeepChoice } from "../../application/hub-migrate/block-file.js";
import { planHubMigration } from "../../application/hub-migrate/plan.js";
import {
  type HubMigrationPreview,
  migrationPreview,
  renderMigrationApplied,
  renderMigrationPreview,
} from "../../application/hub-migrate/preview.js";
import { BLOCK_FILE, LEGACY_BLOCK_FILE } from "../../application/parsers/hub-block.js";
import type { CommandResult } from "../../domain/types.js";
import type { ParsedArgs } from "../parser.js";
import type { CliCommand, CommandFlags } from "../registry.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";
import {
  type SessionMigrationOutput,
  renderSessionCleanup,
  sessionsMigrationVerb,
} from "./hub-migrate-sessions.js";

const FLAGS: CommandFlags = {
  known: ["apply", "keep", "documents", "dry-run"],
  // The former two-step `--documents` form: tolerated, ignored with a warning.
  retired: ["commit", "approval"],
};
const KEEP_CHOICES: readonly KeepChoice[] = [BLOCK_FILE, LEGACY_BLOCK_FILE];

export interface MigratePreviewOutput extends HubMigrationPreview {
  action: "preview";
}

export interface MigrateApplyOutput extends HubMigrationApplied {
  action: "apply";
}

export type HubMigrateOutput = MigratePreviewOutput | MigrateApplyOutput | SessionMigrationOutput;

export const hubMigrateCommand: CliCommand<HubMigrateOutput> = {
  name: "hub-migrate",
  flags: FLAGS,
  help: {
    purpose:
      "Bring a hub up to the current model: block markers and heading, the hub block only in AGENTS.md and the reserved hub alias of open plans. With --documents, delete what the 30.x model left behind, in one call.",
    flags: {
      apply: {
        effect: "Write the migration under the hub lock; without it nothing is written.",
      },
      documents: {
        effect:
          "Delete the 30.x records nothing reads any more (the runs folder, the history table and the reservation ledger under .<ns>/), rewrite each plan whose 30.x state deduces to one value, and commit exactly those paths when git tracks them. A plan whose state cannot be deduced is left as it is, with a warning.",
      },
      "dry-run": {
        effect: "With --documents: say what it would delete and rewrite, without writing.",
      },
      keep: {
        value: "<AGENTS.md|CLAUDE.md>",
        effect: "Block that survives when CLAUDE.md and AGENTS.md declare different hub blocks.",
      },
    },
    output:
      "{action: preview, hub, markers[], aliases[], block_file, block_divergence, conflicts[], pending, next, choices[]} — next is null while a divergent pair waits for --keep, and choices[] then lists the two commands | {action: apply, hub, markers_renamed[], duplicates_dropped[], aliases_rewritten[], block_file, conflicts[]} | with --documents: {action: legacy-clean, written, removed[], open_runs[], plans[], unresolved[], commit {hash, message, paths[]} | null}.",
    notes: [
      "Renames the block markers to <NS>-HUB-START/END (also from a PROJECT block or an older namespace) and its ## Proyecto heading to ## Hub, renames the reserved alias workspace to hub in open plans (closed ones stay byte for byte). A busy lock fails with LOCK_BUSY.",
      "Retires the legacy CLAUDE.md copy of the hub block: a CLAUDE.md holding only the block is deleted; one with other content keeps it, loses the block and gains an @AGENTS.md import at its top; one that only imports @AGENTS.md is left alone. The surviving block is rewritten in AGENTS.md with the current format. When the two copies differ, the preview lists the lines only one declares and nothing is written for them until --keep names the copy that wins. Lines the CLI cannot honour are reported in dropped_lines; a CLAUDE.md symlinked to AGENTS.md is left alone and a file with two blocks is reported, not written.",
      "With --documents, --apply, --commit and --approval, required by the former two-step form, are ignored with a FLAG_IGNORED warning.",
    ],
  },

  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<HubMigrateOutput>> {
    if (args.flags.has("--documents")) return sessionsMigrationVerb(args, ctx);
    const keep = args.values.get("keep");
    const keepGiven = keep !== undefined || args.flags.has("--keep");
    if (keepGiven && !KEEP_CHOICES.includes(keep as KeepChoice)) {
      return failSemantic<HubMigrateOutput>({
        code: "INVALID_INPUT",
        message: `--keep acepta ${KEEP_CHOICES.join(" o ")}, no '${keep ?? ""}'`,
        action: `usá ${KEEP_CHOICE_TEXT}`,
      });
    }
    const choice = keep as KeepChoice | undefined;
    if (!args.flags.has("--apply")) {
      const plan = await planHubMigration(ctx.fs, ctx.paths, choice);
      return {
        ok: true,
        data: {
          action: "preview",
          ...migrationPreview(plan, choice),
        },
        exitCode: 0,
      };
    }

    await ensureAgentWorkflowMaterialized(ctx.fs, ctx.paths);
    const applied = await applyHubMigration(ctx.fs, ctx.paths, choice);
    if ("error" in applied) {
      return failSemantic<HubMigrateOutput>({
        code: "LOCK_BUSY",
        message: applied.error,
        action: "esperá a que termine la operación en curso y reintentá",
      });
    }
    return { ok: true, data: { action: "apply", ...applied }, exitCode: 0 };
  },

  renderHuman(result): string {
    if (!result.ok || result.data === undefined) return "";
    const data = result.data;
    if (data.action === "legacy-clean") return renderSessionCleanup(data);
    const legacy = data as MigratePreviewOutput | MigrateApplyOutput;
    const lines =
      legacy.action === "apply"
        ? [renderMigrationApplied(legacy)]
        : [renderMigrationPreview(legacy as MigratePreviewOutput)];
    // The writer emits this verbatim, so the trailing newline belongs here.
    return `${lines.join("\n").trimEnd()}\n`;
  },
};
