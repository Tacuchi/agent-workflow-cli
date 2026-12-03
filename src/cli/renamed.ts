import type { ParsedArgs } from "./parser.js";
import type { ErrorEnvelope } from "./render.js";

/**
 * Names 29.0.0 retired without an alias, each with its replacement.
 *
 * The cut is clean on purpose: answering the old spelling would keep a second
 * name for the hub alive. Refusing it with the replacement is what keeps a
 * script or a host written for 28.x from failing in silence.
 */
export const RENAMED_COMMANDS: ReadonlyMap<string, string> = new Map([
  ["workspace-init", "hub init"],
  ["workspace-move", "hub move"],
  ["workspace-commit", "hub-commit"],
  ["workspace-migrate", "hub migrate"],
  ["project-md-upsert", "hub block"],
  ["session-resume", "session-load"],
  ["resume-summary", "hook post-compact"],
  ["auto-compact-on-close", "hook session-end"],
]);

/**
 * Commands retired later in favour of another command's form, most of them
 * gathered under a group (`hub-tidy` is `hub tidy`). Same clean cut, same
 * answer: the old name refuses, names its replacement and runs nothing,
 * whatever subcommand follows it.
 */
export const RETIRED_COMMANDS: ReadonlyMap<string, string> = new Map([
  ["persist", "next-number <carpeta> --publish <nombre>"],
  ["sources", "source list"],
  ["add-source", "source add"],
  ["remove-source", "source remove"],
  ["set-working-branch", "source set working-branch"],
  ["set-qa-branch", "source set qa-branch"],
  ["set-exception-branch", "source set exception-branch"],
  ["set-edit-mode", "source set edit-mode"],
  ["set-pipeline", "source set pipeline"],
  ["discard", "doc discard"],
  ["amend", "doc amend"],
  ["reseal", "doc reseal"],
  ["settle", "doc settle"],
  ["doc-branch", "doc branch"],
  ["plugin-doctor", "doctor plugin"],
  ["host-doctor", "doctor host"],
  ["visibility", "doctor visibility"],
  ["context-budget", "context budget"],
  ["context-plan", "context plan"],
  ["attach-multiroot", "multiroot attach"],
  ["detach-multiroot", "multiroot detach"],
  ["hub-init", "hub init"],
  ["hub-move", "hub move"],
  ["hub-tidy", "hub tidy"],
  ["hub-compact", "hub compact"],
  ["hub-block", "hub block"],
  ["hub-migrate", "hub migrate"],
]);

/**
 * Subcommands retired in favour of another form of their command, keyed by
 * `<command> <subcommand>` as typed. Same clean cut: the old spelling runs
 * nothing and names its replacement. One row per retired subcommand.
 */
export const RETIRED_SUBCOMMANDS: ReadonlyMap<string, string> = new Map([
  ["flow propose-commit", "flow commit"],
  ["export-scripts validate", "export-scripts apply --dry-run"],
]);

const RENAMED_FLAGS: ReadonlyMap<string, string> = new Map([
  ["workspace", "hub"],
  ["proyecto", "nombre"],
]);

/** Every flag name the invocation carried, whichever map the parser routed it to. */
function passedFlagNames(parsed: ParsedArgs): Set<string> {
  const names = new Set([...parsed.values.keys(), ...parsed.valuesMulti.keys()]);
  for (const token of parsed.flags) names.add(token.replace(/^--?/, ""));
  return names;
}

function renamed(kind: "command" | "flag", name: string, replacement: string): ErrorEnvelope {
  const [old, now] = kind === "command" ? [name, replacement] : [`--${name}`, `--${replacement}`];
  return {
    code: "RENAMED",
    message: `${old} se renombró a ${now} en 29.0.0; usá ${now}`,
    details: { [kind]: old, replacement: now },
  };
}

/**
 * The refusal an invocation that spells a retired name earns, or `null`.
 *
 * Read from the parsed argv alone, before the hub is resolved: past that point
 * the answer depends on the directory and `hubs.json` has already been written.
 */
export function renamedInvocation(parsed: ParsedArgs): ErrorEnvelope | null {
  const subcommand = retiredSubcommand(parsed);
  if (subcommand !== null) return subcommand;
  const retired = parsed.command === undefined ? undefined : RETIRED_COMMANDS.get(parsed.command);
  if (parsed.command !== undefined && retired !== undefined) {
    return {
      code: "RENAMED",
      message: `${parsed.command} se retiró; usá ${retired}`,
      details: { command: parsed.command, replacement: retired },
    };
  }
  const command = parsed.command === undefined ? undefined : RENAMED_COMMANDS.get(parsed.command);
  if (parsed.command !== undefined && command !== undefined)
    return renamed("command", parsed.command, command);
  const flags = passedFlagNames(parsed);
  for (const [name, replacement] of RENAMED_FLAGS)
    if (flags.has(name)) return renamed("flag", name, replacement);
  return null;
}

function retiredSubcommand(parsed: ParsedArgs): ErrorEnvelope | null {
  const [verb] = parsed.rest;
  if (parsed.command === undefined || verb === undefined) return null;
  const typed = `${parsed.command} ${verb}`;
  const replacement = RETIRED_SUBCOMMANDS.get(typed);
  if (replacement === undefined) return null;
  return {
    code: "RENAMED",
    message: `aw ${typed} se retiró; usá aw ${replacement}`,
    details: { command: typed, replacement },
  };
}
