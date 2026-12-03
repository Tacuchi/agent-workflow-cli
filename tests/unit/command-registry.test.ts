import { describe, expect, it } from "vitest";
import { resolveCommandPath, topLevelNames } from "../../src/cli/command-tree.js";
import { ALL_COMMANDS } from "../../src/cli/commands/index.js";
import { INTENTS, groupCommands } from "../../src/cli/help-groups.js";
import { parseArgv } from "../../src/cli/parser.js";
import { renamedInvocation } from "../../src/cli/renamed.js";

// The public surface is whatever `ALL_COMMANDS` registers: every guard below
// derives from it instead of keeping a second list of names to drift from.

const NAMES = ALL_COMMANDS.map((command) => command.name);
const TOP = topLevelNames(NAMES);

/** Every name retired in favour of another form, top-level and subcommand alike. */
const RETIRED = [
  "workspace-init",
  "workspace-move",
  "workspace-migrate",
  "project-md-upsert",
  "persist",
  "flow propose-commit",
  "export-scripts validate",
  "sources",
  "add-source",
  "remove-source",
  "set-working-branch",
  "set-qa-branch",
  "set-exception-branch",
  "set-edit-mode",
  "set-pipeline",
  "discard",
  "amend",
  "reseal",
  "settle",
  "doc-branch",
  "plugin-doctor",
  "host-doctor",
  "visibility",
  "context-budget",
  "context-plan",
  "attach-multiroot",
  "detach-multiroot",
  "hub-init",
  "hub-move",
  "hub-tidy",
  "hub-compact",
  "hub-block",
  "hub-migrate",
];

describe("el registro de comandos", () => {
  it("cada nombre aparece una sola vez", () => {
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });

  it("cada comando declara su propósito en la ayuda", () => {
    for (const command of ALL_COMMANDS) {
      expect(command.help.purpose.trim().length, command.name).toBeGreaterThan(0);
    }
  });

  it("cada comando cae en un grupo con nombre de la ayuda, ninguno en «Other»", () => {
    const groups = groupCommands([...TOP]);
    expect(groups.find((group) => group.name === "Other")).toBeUndefined();
    expect(groups.flatMap((group) => group.commands).sort()).toEqual([...TOP].sort());
  });

  it("ningún comando registrado responde con el rechazo de un nombre retirado", () => {
    for (const name of NAMES) {
      expect(renamedInvocation(parseArgv(name.split(" "))), name).toBeNull();
    }
  });

  it("cada intención de la ayuda apunta a un comando registrado", () => {
    for (const { intent, command } of INTENTS) {
      const [name] = command.split(" ");
      expect(NAMES, intent).toContain(name);
    }
  });

  it("cada reemplazo que nombra un nombre retirado existe en el registro", () => {
    const names = new Set(NAMES);
    for (const retired of RETIRED) {
      const refusal = renamedInvocation(parseArgv(retired.split(" ")));
      expect(refusal?.code, retired).toBe("RENAMED");
      const replacement = String(refusal?.details?.replacement ?? "");
      const [first = "", ...rest] = replacement
        .replace(/^aw /, "")
        .split(" ")
        .filter((word) => !word.startsWith("-") && !word.startsWith("<"));
      expect(names.has(resolveCommandPath(first, rest, names).name), retired).toBe(true);
    }
  });

  it("ningún nombre retirado de primer nivel sigue en la ayuda", () => {
    for (const retired of RETIRED.filter((name) => !name.includes(" "))) {
      expect(TOP, retired).not.toContain(retired);
    }
  });
});
