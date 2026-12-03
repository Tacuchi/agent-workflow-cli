/**
 * The command tree: a registered name with a space (`hub tidy`) is reached
 * through the group its first words spell (`hub`). A group that is not itself
 * a command runs nothing; it only lists its subcommands.
 *
 * Pure over the names it is given, so the parser, the dispatcher and the help
 * all read the same tree without importing the commands themselves.
 */

/** The line `aw --help` shows for each name that only gathers subcommands. */
export const GROUP_PURPOSES: ReadonlyMap<string, string> = new Map([
  [
    "source",
    "Declare and adjust the hub's sources: list, add, remove, and set a branch, the edit mode or the pipeline.",
  ],
  [
    "source set",
    "Set one property of a declared source: its working, QA or exception branch, its edit mode or its pipeline.",
  ],
  [
    "doc",
    "Maintain a spec or plan in place: discard, amend, reseal, settle, or record its branch.",
  ],
  ["context", "Measure what a command costs to load and resolve the documents it has to read."],
  ["multiroot", "Register or remove multi-root paths in the hosts' settings."],
  ["hub", "Create, move, tidy, compact, write the block of, or migrate the hub."],
]);

/** Every proper prefix of a registered name: the groups the tree has. */
export function groupsOf(names: Iterable<string>): Set<string> {
  const groups = new Set<string>();
  for (const name of names) {
    const words = name.split(" ");
    for (let i = 1; i < words.length; i += 1) groups.add(words.slice(0, i).join(" "));
  }
  return groups;
}

/**
 * The name an invocation runs and how many positionals after the command it
 * took: the longest registered name its leading words spell. A group with an
 * unknown or missing subcommand comes back as the group itself.
 */
export function resolveCommandPath(
  command: string,
  rest: readonly string[],
  names: ReadonlySet<string>,
): { name: string; depth: number } {
  const groups = groupsOf(names);
  let best = { name: command, depth: 0 };
  let path = command;
  for (let i = 0; i < rest.length && groups.has(path); i += 1) {
    path = `${path} ${rest[i]}`;
    if (names.has(path)) best = { name: path, depth: i + 1 };
  }
  // A group that is not a command stops at the deepest group reached, so its
  // answer can list the right subcommands.
  if (best.depth === 0 && !names.has(command)) {
    let group = command;
    for (let i = 0; i < rest.length && groups.has(`${group} ${rest[i]}`); i += 1) {
      group = `${group} ${rest[i]}`;
    }
    return { name: group, depth: group.split(" ").length - 1 };
  }
  return best;
}

/** The first word of every name, in registration order: what `aw --help` lists. */
export function topLevelNames(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => name.split(" ")[0] as string))];
}

/** The direct children of `group`, each as its full name, in registration order. */
export function childrenOf(group: string, names: readonly string[]): string[] {
  const depth = group.split(" ").length;
  const children = names
    .filter((name) => name.startsWith(`${group} `))
    .map((name) =>
      name
        .split(" ")
        .slice(0, depth + 1)
        .join(" "),
    );
  return [...new Set(children)];
}
