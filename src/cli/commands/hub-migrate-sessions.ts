import {
  type SessionCleanup,
  cleanSessionResidue,
} from "../../application/hub-migrate/sessions.js";
import type { CliWarning, CommandResult } from "../../domain/types.js";
import type { ParsedArgs } from "../parser.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";
import { ignoredFlagWarnings, withWarnings } from "../warnings.js";

export type SessionMigrationOutput = SessionCleanup;

/**
 * `aw hub migrate --documents`: deletes what the session model left in the hub
 * and commits it in the same call. `--dry-run` only says what it would do.
 */
export async function sessionsMigrationVerb(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<CommandResult<SessionMigrationOutput>> {
  const cleaned = await cleanSessionResidue(ctx.fs, ctx.git, ctx.paths, {
    dryRun: args.flags.has("--dry-run"),
  });
  if (!cleaned.ok) return failSemantic<SessionMigrationOutput>(cleaned.failure);
  return withWarnings({ ok: true, data: cleaned.value, exitCode: 0 }, [
    ...ignoredFlagWarnings(args, ["apply", "commit", "approval"]),
    ...unresolvedWarnings(cleaned.value),
  ]);
}

/** A plan whose state could not be deduced is the person's to set. */
function unresolvedWarnings(cleanup: SessionCleanup): CliWarning[] {
  return cleanup.unresolved.map((plan) => ({
    code: "PLAN_STATE_UNRESOLVED",
    message: `${plan.file}: '${plan.from}' ${plan.reason}; quedó como estaba`,
    action: `escribí en '> Estado:' uno de: ${plan.choices.join(" | ")}`,
  }));
}

export function renderSessionCleanup(cleanup: SessionCleanup): string {
  const lines: string[] = [];
  if (cleanup.removed.length === 0 && cleanup.plans.length === 0) {
    lines.push("El hub no tiene restos del modelo de sesiones.");
  } else {
    lines.push(cleanup.written ? "Restos del modelo de sesiones borrados:" : "Se borrarían:");
    for (const path of cleanup.removed) lines.push(`  ${path}`);
    if (cleanup.open_runs.length > 0) {
      lines.push(`Sesiones sin cerrar entre ellos: ${cleanup.open_runs.join(", ")}`);
    }
    for (const plan of cleanup.plans) lines.push(`  ${plan.file}: ${plan.from} → ${plan.to}`);
  }
  for (const plan of cleanup.unresolved) lines.push(`Sin tocar: ${plan.file} (${plan.reason})`);
  if (cleanup.commit !== null)
    lines.push(`Commit ${cleanup.commit.hash}: ${cleanup.commit.message}`);
  return `${lines.join("\n")}\n`;
}
