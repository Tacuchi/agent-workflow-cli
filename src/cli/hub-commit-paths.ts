import type { CliContext } from "./types.js";

/**
 * What the hub commit of a publishing act carries: what it wrote, and the
 * origin of each move and each deletion git was tracking.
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
    return [
      ...destinations,
      ...[...moved.map((move) => move.from), ...removed].filter((path) =>
        dirty.has(`${prefix}${path}`),
      ),
    ];
  } catch {
    return destinations;
  }
}
