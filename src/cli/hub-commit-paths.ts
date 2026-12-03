import { publicationsLedgerHubPath } from "../application/publications-ledger.js";
import type { CliContext } from "./types.js";

/**
 * What the hub commit of a publishing act carries: what it wrote, the origin
 * of each move and each deletion git was tracking, and the publications ledger
 * when the act left it changed. Without the ledger the commit leaves the hub dirty, and the next
 * act's numbering rests on a file no commit records.
 */
export async function hubCommitPaths(
  ctx: CliContext,
  written: readonly string[],
  moved: ReadonlyArray<{ from: string; to: string }>,
  removed: readonly string[] = [],
): Promise<string[]> {
  const destinations = [...written, ...moved.map((move) => move.to)];
  const root = ctx.paths.hubDir();
  try {
    const prefix = (await ctx.git.repoPrefix(root)) ?? "";
    const dirty = new Set((await ctx.git.dirtyPaths(root)).map((entry) => entry.path));
    const ledger = publicationsLedgerHubPath(ctx.paths);
    return [
      ...destinations,
      ...[...moved.map((move) => move.from), ...removed].filter((path) =>
        dirty.has(`${prefix}${path}`),
      ),
      ...(dirty.has(`${prefix}${ledger}`) ? [ledger] : []),
    ];
  } catch {
    return destinations;
  }
}
