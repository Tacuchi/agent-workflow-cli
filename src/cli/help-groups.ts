import { GROUP_PURPOSES, childrenOf, topLevelNames } from "./command-tree.js";
import type { FlagContract } from "./commands/unknown-flags.js";
import type { CliCommand, FlagHelp, HelpContract } from "./registry.js";

// Help grouping for `aw --help`: the top-level names by family, so an agent
// scans by intent instead of one long alphabetical list. A name with
// subcommands (`hub`, `source`) is listed once; its own help lists the rest.
//
// Adding a new top-level command? Append it to the matching group below. Any
// registered name NOT listed here falls into the catch-all "Other" section —
// the registry guard test fails if that happens, so every name has a real home.

export interface CommandGroup {
  name: string;
  commands: string[];
}

/** The group `aw --help` leaves out unless `--all` asks for it: commands for agent-workflow's own development. */
const DEV_ONLY_GROUP = "Dev-only";

const GROUPS: readonly CommandGroup[] = [
  {
    name: "Hub / Sources / Documents",
    commands: ["source", "doc", "doctor", "context", "multiroot", "hub"],
  },
  {
    name: "Hubs / Branches",
    commands: ["hubs", "git-flow", "merge-state", "check-branch"],
  },
  {
    name: "Reading",
    commands: ["status", "resume", "host-memory", "stack", "skills"],
  },
  {
    name: "Orchestration",
    commands: ["flow", "next-number", "cut-intent", "release-pass", "plan"],
  },
  {
    name: "Exports / Tools",
    commands: ["export-scripts", "code-scan", "self"],
  },
  { name: DEV_ONLY_GROUP, commands: ["harness", "profiles", "logs"] },
];

export function groupCommands(allCommands: string[]): CommandGroup[] {
  const allSet = new Set(allCommands);
  const seen = new Set<string>();
  const out: CommandGroup[] = [];
  for (const group of GROUPS) {
    const present = group.commands.filter((c) => allSet.has(c));
    if (present.length === 0) continue;
    for (const c of present) seen.add(c);
    out.push({ name: group.name, commands: present });
  }
  const other = allCommands.filter((c) => !seen.has(c));
  if (other.length > 0) out.push({ name: "Other", commands: other });
  return out;
}

/**
 * Renders the grouped command list for `aw --help`. With a name→purpose map each
 * line is `name  <purpose>`, whole and column-aligned; without it, names alone.
 */
export function renderGroupedCommandLines(
  allCommands: string[],
  purposes?: ReadonlyMap<string, string>,
): string[] {
  const groups = groupCommands(allCommands);
  const nameWidth = purposes ? Math.max(0, ...allCommands.map((c) => c.length)) : 0;
  const lines: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g) continue;
    lines.push(`${g.name}:`);
    for (const c of g.commands) {
      const purpose = purposes?.get(c);
      lines.push(purpose ? `  ${c.padEnd(nameWidth)}  ${purpose}` : `  ${c}`);
    }
    if (i < groups.length - 1) lines.push("");
  }
  return lines;
}

/**
 * One command per intent an agent arrives with: the first thing `aw --help`
 * answers. Each command is the one whose purpose declares that intent; the
 * others that look alike are its variants, not a second answer.
 */
export const INTENTS: readonly { intent: string; command: string }[] = [
  { intent: "what to resume", command: "resume" },
  { intent: "what is pending", command: "status" },
  { intent: "number or publish a document", command: "next-number" },
  { intent: "diagnose the installation", command: "doctor" },
  { intent: "consolidate SQL", command: "export-scripts" },
  { intent: "read where a flow stands", command: "flow read" },
];

/**
 * The contract every command shares, declared once here and never repeated in a
 * command's own help, which only states where it differs.
 */
const COMMON_CONTRACT = [
  "Common contract (every command; its own --help says only where it differs):",
  "  Success  in JSON, stdout is the command's data itself, with no ok wrapper; its shape is in",
  "           aw <command> --help.",
  "  Error    {ok: false, error: {code, message, details?}, data?}; data.action names the",
  "           next step when the CLI knows one.",
  "  Exit 0   success.",
  "  Exit 1   error; in JSON the error envelope is on stdout.",
  "  Exit 2   a condition the command declares in its own help (a merge conflict, a stdio",
  "           transport failure).",
  "  Format   --format human|json: human by default in a terminal, JSON in a pipe; --json is",
  "           --format json. A command without a human projection prints JSON in every mode.",
];

/** What a help renderer reads of a command: its name, contracts and projections. */
export type HelpSubject = Pick<CliCommand, "name" | "help" | "flags"> &
  Partial<Pick<CliCommand, "renderHuman" | "renderRawJson">>;

interface HelpScope {
  contract: FlagContract;
  help: Readonly<Record<string, FlagHelp>>;
}

/** The flag scopes one invocation reads: the command's own, plus its action's. */
function scopesOf(command: HelpSubject, action?: string): HelpScope[] {
  const scopes: HelpScope[] = [{ contract: command.flags, help: command.help.flags ?? {} }];
  const own = action === undefined ? undefined : command.flags.actions?.[action];
  if (own !== undefined) {
    scopes.push({ contract: own, help: command.help.actions?.[action as string]?.flags ?? {} });
  }
  return scopes;
}

function flagToken(name: string, help: FlagHelp | undefined): string {
  return help?.value === undefined ? `--${name}` : `--${name} ${help.value}`;
}

/**
 * The usage line, generated from the flag contract: a required flag bare, an
 * exclusive group in parentheses, anything else in brackets. It names exactly
 * the flags the dispatcher accepts for that invocation.
 */
export function usageLine(command: HelpSubject, action?: string): string {
  const selected = action !== undefined && command.flags.actions?.[action] !== undefined;
  const head = [`aw ${command.name}`];
  if (selected) head.push(action as string);
  else if (command.flags.actions !== undefined) head.push("<action>");
  const args = selected ? command.help.actions?.[action as string]?.args : command.help.args;
  if (args !== undefined) head.push(args);
  const parts: string[] = [];
  for (const { contract, help } of scopesOf(command, selected ? action : undefined)) {
    parts.push(...scopeUsage({ contract, help }));
  }
  return [...head, ...parts].join(" ");
}

function flagModifiers(contract: FlagContract, name: string): string {
  const modifiers = [
    contract.required?.includes(name) ? "required" : "",
    contract.exclusive?.some((group) => group.includes(name)) ? "exclusive" : "",
    contract.repeatable?.includes(name) ? "repeatable" : "",
  ].filter(Boolean);
  return modifiers.length === 0 ? "" : ` (${modifiers.join(", ")})`;
}

function flagLines(command: HelpSubject, action?: string): string[] {
  const rows: [string, string][] = [];
  const groups: string[] = [];
  for (const { contract, help } of scopesOf(command, action)) {
    for (const name of contract.known) {
      const entry = help[name];
      rows.push([flagToken(name, entry), `${entry?.effect ?? ""}${flagModifiers(contract, name)}`]);
    }
    for (const group of contract.exclusive ?? []) {
      groups.push(`  exactly one of: ${group.map((name) => `--${name}`).join(" | ")}`);
    }
  }
  if (rows.length === 0) return [];
  const width = Math.max(...rows.map(([token]) => token.length));
  return [
    "",
    "Flags:",
    ...rows.map(([token, effect]) => `  ${token.padEnd(width)}  ${effect}`),
    ...groups,
  ];
}

function outputLines(command: HelpSubject, contract: HelpContract): string[] {
  const lines: string[] = [""];
  if (contract.output !== undefined) lines.push(`Output (JSON data): ${contract.output}`);
  lines.push(
    command.renderRawJson !== undefined
      ? "Output format: this command keeps its own protocol instead of the common envelope."
      : command.renderHuman !== undefined
        ? "Human output: yes (--format human, the default in a terminal)."
        : "Human output: no; the output is JSON in every mode.",
  );
  for (const [code, meaning] of Object.entries(contract.exit_codes ?? {})) {
    lines.push(`Exit ${code}: ${meaning}`);
  }
  return lines;
}

/**
 * The help of `aw <command> [<action>] --help`, derived from the command's help
 * contract and from the same flag contract the dispatcher enforces.
 */
export function commandHelpText(command: HelpSubject, action?: string): string {
  const actions = command.help.actions ?? {};
  const selected =
    action !== undefined && command.flags.actions?.[action] !== undefined ? action : undefined;
  const contract = selected === undefined ? command.help : (actions[selected] ?? command.help);
  const lines = [
    `aw ${command.name}${selected === undefined ? "" : ` ${selected}`}`,
    "",
    contract.purpose,
    "",
    `Usage: ${usageLine(command, selected)}`,
  ];
  if (selected === undefined && Object.keys(actions).length > 0) {
    const width = Math.max(...Object.keys(actions).map((name) => name.length));
    lines.push("", "Actions (aw <command> <action> --help for each):");
    for (const [name, own] of Object.entries(actions)) {
      lines.push(`  ${name.padEnd(width)}  ${own.purpose}`);
    }
  }
  lines.push(...flagLines(command, selected), ...outputLines(command, contract));
  for (const note of contract.notes ?? []) lines.push("", note);
  return `${lines.join("\n")}\n`;
}

/** What the global help reads of a command. */
export type GlobalHelpEntry = { name: string; help: { purpose: string } };

function aligned(rows: readonly [string, string][]): string[] {
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`);
}

/**
 * The global `aw --help` body, pure so the output flags it documents can be
 * tested. `main.ts` only writes it.
 */
export function globalHelpText(
  commands: readonly GlobalHelpEntry[],
  defaultNamespace: string,
  options: { all?: boolean } = {},
): string {
  const all = options.all === true;
  const purposes = new Map(commands.map((command) => [command.name, command.help.purpose]));
  for (const [group, purpose] of GROUP_PURPOSES)
    if (!purposes.has(group)) purposes.set(group, purpose);
  const devOnly = new Set(GROUPS.find((group) => group.name === DEV_ONLY_GROUP)?.commands ?? []);
  const agentFacing = topLevelNames(commands.map((c) => c.name)).filter(
    (name) => all || !devOnly.has(name),
  );
  const lines = [
    "aw — agent-workflow runtime CLI",
    "",
    "Usage:",
    "  aw [--namespace <name>] [--hub <path>] <command> [<action>] [args...]",
    "     [--plugin-root <path>] [--plugin-version <semver>] [--compat <range>]",
    "  aw <command> [<action>] --help   its purpose, flags, output shape and exit codes",
    "",
    "By intent:",
    ...aligned(INTENTS.map(({ intent, command }) => [intent, `aw ${command}`])),
    "",
    ...COMMON_CONTRACT,
    "",
    "Output flags (any command):",
    "  --detail             wider human projection (implies human)",
    "  --ascii              human output, help and hook notices in ASCII only; AW_ASCII=1 sets",
    "                       it for every invocation. Refused with an explicit --json/--format json",
    "",
    "Namespace resolution order: --namespace flag > AW_NAMESPACE env > nearest",
    "ancestor marker (.<ns>/agent-workflow.json) > ~/.config/agent-workflow/namespace >",
    `default '${defaultNamespace}'. --hub selects an explicit hub. Without`,
    "a marker, a directory outside a git checkout is an implicit root; inside",
    "an unclaimed checkout, specify --hub or initialize a hub.",
    "",
    "Commands:",
    "",
    ...renderGroupedCommandLines(agentFacing, purposes),
    ...(all ? [] : ["", "aw --help --all also lists the dev-only commands."]),
    "",
    "Aliases:",
    "  agent-workflow      long name of `aw`",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/** What a name's subcommands are for, each on its own line; empty when it has none. */
export function subcommandLines(name: string, commands: readonly GlobalHelpEntry[]): string[] {
  const names = commands.map((command) => command.name);
  const children = childrenOf(name, names);
  if (children.length === 0) return [];
  const purposes = new Map(commands.map((command) => [command.name, command.help.purpose]));
  const rows = children.map((child): [string, string] => [
    child.slice(name.length + 1),
    purposes.get(child) ?? GROUP_PURPOSES.get(child) ?? "",
  ]);
  return ["", `Subcommands (aw ${name} <subcommand> --help for each):`, ...aligned(rows)];
}

/** The help of a name that only gathers subcommands, such as `aw hub --help`. */
export function groupHelpText(name: string, commands: readonly GlobalHelpEntry[]): string {
  const lines = [
    `aw ${name}`,
    "",
    GROUP_PURPOSES.get(name) ?? "",
    "",
    `Usage: aw ${name} <subcommand> [args...]`,
    ...subcommandLines(name, commands),
  ];
  return `${lines.join("\n")}\n`;
}

function scopeUsage({ contract, help }: HelpScope): string[] {
  const parts: string[] = [];
  const grouped = new Set((contract.exclusive ?? []).flat());
  for (const group of contract.exclusive ?? []) {
    parts.push(`(${group.map((name) => flagToken(name, help[name])).join(" | ")})`);
  }
  for (const name of contract.known) {
    if (grouped.has(name)) continue;
    const token = flagToken(name, help[name]);
    const repeat = contract.repeatable?.includes(name) ? "..." : "";
    parts.push(contract.required?.includes(name) ? `${token}${repeat}` : `[${token}]${repeat}`);
  }
  return parts;
}
