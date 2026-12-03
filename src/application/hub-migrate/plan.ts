/**
 * What a hub with a pre-29 block needs before it can be operated with the same
 * commands as a new one — derived without writing a byte.
 *
 * The hub block may wear markers of an older namespace, so the CLI silently
 * reads a second, empty one it appended itself; open plans may still name the
 * reserved alias `workspace`; and a legacy CLAUDE.md may still mirror the
 * block. This is a PUNCTUAL, explicit operation: a hub file the rename cannot
 * read unambiguously is reported and left as it is.
 */

import { join } from "node:path";
import type { FileSystemPort } from "../../ports/file-system.js";
import { readHubLocalConfig } from "../hub-local-config.js";
import type { HubBlockMarkers } from "../parsers/hub-block.js";
import { BLOCK_FILE, LEGACY_BLOCK_FILE } from "../parsers/hub-block.js";
import type { PathsService } from "../paths-service.js";
import { resolveHubRootFrom } from "../paths-service.js";
import { type PlanAliasRewrite, planAliasRewrites } from "./aliases.js";
import {
  type BlockFileDivergence,
  type BlockFileMigration,
  type BlockFileOutcome,
  KEEP_CHOICE_TEXT,
  type KeepChoice,
  planBlockFile,
} from "./block-file.js";
import {
  type HubMarkerRefusal,
  type HubMarkerRewrite,
  planHubMarkers,
  readHubFiles,
} from "./markers.js";

export type ConflictReason =
  | "bloques_divergentes"
  | "bloque_duplicado"
  | "claude_md_enlazado"
  | HubMarkerRefusal["reason"];

/** Something the migration deliberately left exactly as it found it. */
export interface MigrationConflict {
  /** The hub file that stays untouched. */
  subject: string;
  reason: ConflictReason;
  detail: string;
}

export interface HubMigrationPlan {
  hub: string;
  markers: HubMarkerRewrite[];
  /** Open plans whose source declarations still name the pre-29 alias. */
  aliases: PlanAliasRewrite[];
  /** The legacy CLAUDE.md mirror of the block, retired or stripped into AGENTS.md. */
  block_file: BlockFileMigration | null;
  /** Both mirrors declare different blocks: nothing is written until `--keep` names one. */
  block_divergence: BlockFileDivergence | null;
  conflicts: MigrationConflict[];
}

/** How many writes the plan holds. Zero means the hub is already current. */
export function pendingChanges(plan: HubMigrationPlan): number {
  return (
    plan.markers.length +
    plan.aliases.length +
    (plan.block_file === null ? 0 : 1) +
    // Not a write until `--keep` names a side, but a hub with two blocks is not current either.
    (plan.block_divergence === null ? 0 : 1)
  );
}

export async function planHubMigration(
  fs: FileSystemPort,
  paths: PathsService,
  /** The person's choice for a divergent CLAUDE.md / AGENTS.md pair. */
  keep?: KeepChoice,
): Promise<HubMigrationPlan> {
  const hub = await resolveHubRootFrom(fs, paths);
  const local = await readHubLocalConfig(fs, join(hub, `.${paths.namespace}`, "local.json"));
  const files = await readHubFiles(fs, hub);
  const markers = planMarkers(files, paths.blockMarkers(), local.config?.sources ?? {});
  const blockFile = await planLegacyMirror(fs, paths, hub, files, markers, keep);
  return {
    hub,
    markers: markers.rewrites,
    aliases: await planAliasRewrites(fs, hub),
    block_file: blockFile.kind === "migrate" ? blockFile.migration : null,
    block_divergence: blockFile.kind === "divergent" ? blockFile.divergence : null,
    conflicts: [...markers.conflicts, ...blockFileConflicts(hub, blockFile)],
  };
}

/** The mirror as the marker rename leaves it, so both steps of the migration agree on the bytes. */
async function planLegacyMirror(
  fs: FileSystemPort,
  paths: PathsService,
  hub: string,
  files: readonly { path: string; text: string }[],
  markers: { rewrites: HubMarkerRewrite[]; conflicts: MigrationConflict[] },
  keep: KeepChoice | undefined,
): Promise<BlockFileOutcome> {
  // A file the marker rename refused to touch is not touched by the mirror step either.
  const refused = new Set(markers.conflicts.map((conflict) => conflict.subject));
  if ([BLOCK_FILE, LEGACY_BLOCK_FILE].some((name) => refused.has(join(hub, name))))
    return { kind: "nothing" };
  const rewrites = markers.rewrites;
  const textOf = (name: string): string | null => {
    const path = join(hub, name);
    return (
      rewrites.find((rewrite) => rewrite.path === path)?.text ??
      files.find((file) => file.path === path)?.text ??
      null
    );
  };
  const agents = textOf(BLOCK_FILE);
  const claude = textOf(LEGACY_BLOCK_FILE);
  const link = await fs.lstat(join(hub, LEGACY_BLOCK_FILE));
  if (link?.isSymlink === true && claude?.includes(paths.blockMarkers().start) === true) {
    // A CLAUDE.md linked to AGENTS.md already reads it once; any other link is not ours to replace.
    if (claude === agents) return { kind: "nothing" };
    return {
      kind: "refused",
      path: join(hub, LEGACY_BLOCK_FILE),
      reason: "claude_md_enlazado",
      detail:
        "CLAUDE.md es un enlace simbólico a otro archivo: reemplazalo a mano por un CLAUDE.md con @AGENTS.md",
    };
  }
  const history = `.${paths.namespace}/HISTORY.md`;
  return planBlockFile(
    hub,
    { agents, claude },
    {
      markers: paths.blockMarkers(),
      ...((await fs.exists(join(hub, history))) ? { historicoPath: history } : {}),
    },
    keep,
  );
}

function blockFileConflicts(hub: string, outcome: BlockFileOutcome): MigrationConflict[] {
  if (outcome.kind === "divergent") return [divergenceConflict(hub, outcome.divergence)];
  if (outcome.kind === "refused")
    return [{ subject: outcome.path, reason: outcome.reason, detail: outcome.detail }];
  return [];
}

function divergenceConflict(hub: string, divergence: BlockFileDivergence): MigrationConflict {
  const side = (lines: string[]) => (lines.length === 0 ? "(nada)" : lines.join(" · "));
  const what = {
    order: "CLAUDE.md y AGENTS.md declaran las mismas líneas en otro orden.",
    "blank-lines": "CLAUDE.md y AGENTS.md difieren solo en líneas en blanco.",
    lines: `CLAUDE.md y AGENTS.md declaran bloques distintos. Solo en CLAUDE.md: ${side(divergence.only_claude)}. Solo en AGENTS.md: ${side(divergence.only_agents)}.`,
  }[divergence.difference];
  return {
    subject: join(hub, LEGACY_BLOCK_FILE),
    reason: "bloques_divergentes",
    detail: `${what} Elegí el que vale con ${KEEP_CHOICE_TEXT}`,
  };
}

function planMarkers(
  hubs: readonly { path: string; text: string }[],
  current: HubBlockMarkers,
  localSources: Readonly<Record<string, string>>,
): { rewrites: HubMarkerRewrite[]; conflicts: MigrationConflict[] } {
  const rewrites: HubMarkerRewrite[] = [];
  const conflicts: MigrationConflict[] = [];
  for (const hub of hubs) {
    const outcome = planHubMarkers(hub.path, hub.text, current, localSources);
    if (outcome.kind === "rewrite") rewrites.push(outcome.rewrite);
    if (outcome.kind === "refused") {
      conflicts.push({
        subject: hub.path,
        reason: outcome.refusal.reason,
        detail: outcome.refusal.detail,
      });
    }
  }
  return { rewrites, conflicts };
}
