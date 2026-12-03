import { describe, expect, it } from "vitest";
import { gateFlags } from "../../src/cli/commands/unknown-flags.js";
import { parseArgv } from "../../src/cli/parser.js";
import type { CliCommand } from "../../src/cli/registry.js";
import type { CliContext } from "../../src/cli/types.js";
import { dispatch } from "../helpers/dispatch.js";

/** A command that records whether it ran and what it read. */
function probe(): { command: CliCommand<{ name?: string }>; runs: number[] } {
  const runs: number[] = [];
  const command: CliCommand<{ name?: string }> = {
    name: "probe",
    flags: { known: ["name"], retired: ["old"], actions: { go: { known: ["fast"] } } },
    help: { purpose: "Probe.", actions: { go: { purpose: "Go." } } },
    async execute(args) {
      runs.push(1);
      return { ok: true, data: { name: args.values.get("name") }, exitCode: 0 };
    },
  } as CliCommand<{ name?: string }>;
  return { command, runs };
}

describe("una flag desconocida es un aviso y el acto se completa", () => {
  it("el comando corre entero y el aviso nombra la flag, lo que acepta y su uso", async () => {
    const { command, runs } = probe();
    const args = parseArgv(["probe", "go", "--name", "x", "--nmae", "y"]);

    const result = await dispatch(command, args, {} as CliContext);

    expect(runs).toHaveLength(1);
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({ name: "x" });
    expect(result.warnings).toEqual([
      {
        code: "UNKNOWN_FLAG",
        message:
          "--nmae no es un flag de este comando; acepta --fast, --name; se ignoró y el comando siguió",
        action: expect.stringContaining("aw probe go"),
      },
    ]);
  });

  it("las flags conocidas, de runtime y retiradas no avisan", () => {
    const { command } = probe();
    const args = parseArgv(["probe", "go", "--name", "x", "--fast", "--json", "--old"]);
    expect(gateFlags(command as CliCommand, args)).toEqual({ warnings: [] });
  });
});
