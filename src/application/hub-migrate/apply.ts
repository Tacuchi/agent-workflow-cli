/**
 * Applying the migration: the plan is RE-derived inside the hub lock and
 * the writes come from that derivation, never from the one a person read.
 *
 * The preview is read-only and can be minutes old; the hub files it described
 * may have been edited since. Re-deriving under the lock is what makes "what
 * you approved" and "what happens" the same decision instead of two.
 */

import { relative } from "node:path";
import type { FileSystemPort } from "../../ports/file-system.js";
import { withCwdLock } from "../lock-service.js";
import type { PathsService } from "../paths-service.js";
import { publishArtifacts } from "../semantic-operation/publish.js";
import type { KeepChoice } from "./block-file.js";
import { type HubMigrationPlan, type MigrationConflict, planHubMigration } from "./plan.js";

export interface HubMigrationApplied {
  hub: string;
  /** Hub files whose block markers now carry the running namespace. */
  markers_renamed: string[];
  /** Open plans whose source declarations now name `hub`. */
  aliases_rewritten: string[];
  /** Hub files that also lost the empty block the CLI had appended. */
  duplicates_dropped: string[];
  /** The legacy CLAUDE.md mirror: retired, or stripped down to the person's content. */
  block_file: {
    claude: "retired" | "stripped";
    agents: "written" | "unchanged";
    source: KeepChoice;
    adds_import: boolean;
    dropped_lines: string[];
  } | null;
  conflicts: MigrationConflict[];
}

export async function applyHubMigration(
  fs: FileSystemPort,
  paths: PathsService,
  keep?: KeepChoice,
): Promise<HubMigrationApplied | { error: string }> {
  return withCwdLock(fs, paths, async () => {
    const plan = await planHubMigration(fs, paths, keep);
    await writePlan(fs, plan);
    return summarize(plan);
  });
}

async function writePlan(fs: FileSystemPort, plan: HubMigrationPlan): Promise<void> {
  const rewrites = [...plan.markers, ...plan.aliases];
  if (rewrites.length > 0) {
    const published = await publishArtifacts(
      fs,
      plan.hub,
      rewrites.map((file) => ({
        path: relative(plan.hub, file.path),
        content: file.text,
        overwrite: true,
      })),
    );
    if (!published.ok) throw new Error(published.failure.message);
  }
  await writeBlockFile(fs, plan);
}

/**
 * AGENTS.md first: if the second step fails, the hub still has a readable block
 * and the mirror is still there to retry from — never the other way round.
 */
async function writeBlockFile(fs: FileSystemPort, plan: HubMigrationPlan): Promise<void> {
  const migration = plan.block_file;
  if (migration === null) return;
  if (migration.agents !== null) {
    const published = await publishArtifacts(fs, plan.hub, [
      {
        path: relative(plan.hub, migration.agents.path),
        content: migration.agents.text,
        overwrite: true,
      },
    ]);
    if (!published.ok) throw new Error(published.failure.message);
  }
  if (migration.legacy.text === null) await fs.remove(migration.legacy.path);
  else await fs.writeText(migration.legacy.path, migration.legacy.text);
}

function summarize(plan: HubMigrationPlan): HubMigrationApplied {
  return {
    hub: plan.hub,
    markers_renamed: plan.markers.map((hub) => hub.path),
    duplicates_dropped: plan.markers.filter((h) => h.drops_duplicate).map((hub) => hub.path),
    aliases_rewritten: plan.aliases.map((rewrite) => rewrite.path),
    block_file:
      plan.block_file === null
        ? null
        : {
            claude: plan.block_file.legacy.action === "retire" ? "retired" : "stripped",
            agents: plan.block_file.agents === null ? "unchanged" : "written",
            source: plan.block_file.source,
            adds_import: plan.block_file.adds_import,
            dropped_lines: plan.block_file.dropped_lines,
          },
    conflicts: plan.conflicts,
  };
}
