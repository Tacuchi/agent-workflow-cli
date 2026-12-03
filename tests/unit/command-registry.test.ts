import { describe, expect, it } from "vitest";
import { ALL_COMMANDS } from "../../src/cli/commands/index.js";
import { INTENTS, groupCommands } from "../../src/cli/help-groups.js";
import { parseArgv } from "../../src/cli/parser.js";
import { renamedInvocation } from "../../src/cli/renamed.js";

// The public surface is whatever `ALL_COMMANDS` registers: every guard below
// derives from it instead of keeping a second list of names to drift from.

const NAMES = ALL_COMMANDS.map((command) => command.name);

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
    const groups = groupCommands([...NAMES]);
    expect(groups.find((group) => group.name === "Other")).toBeUndefined();
    expect(groups.flatMap((group) => group.commands).sort()).toEqual([...NAMES].sort());
  });

  it("ningún comando registrado responde con el rechazo de un nombre retirado", () => {
    for (const name of NAMES) {
      expect(renamedInvocation(parseArgv([name])), name).toBeNull();
    }
  });

  it("cada intención de la ayuda apunta a un comando registrado", () => {
    for (const { intent, command } of INTENTS) {
      const [name] = command.split(" ");
      expect(NAMES, intent).toContain(name);
    }
  });

  it("cada reemplazo que nombra un nombre retirado existe en el registro", () => {
    for (const retired of ["workspace-init", "workspace-move", "persist", "flow propose-commit"]) {
      const refusal = renamedInvocation(parseArgv(retired.split(" ")));
      expect(refusal?.code, retired).toBe("RENAMED");
      const replacement = String(refusal?.details?.replacement ?? "");
      const [name] = replacement.replace(/^aw /, "").split(" ");
      expect(NAMES, retired).toContain(name);
    }
  });
});
