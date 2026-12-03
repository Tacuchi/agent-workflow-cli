// Los comandos agrupados se alcanzan por su grupo (`aw hub tidy`), el grupo a
// secas sólo lista sus subcomandos, y cada uno corre el mismo manejador de
// siempre. Se recorre con el binario construido, sobre un hub temporal.

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const SPEC = "docs/specs/041-spec-ceremonia.md";
const SKILL_ROOT = resolve(__dirname, "..", "..", "skills", "w");

describe("los grupos de comandos", () => {
  let hub: DocFlowHub;
  const ok = (args: string[]) => {
    const result = hub.aw(args);
    expect(result.status, `${args.join(" ")}: ${JSON.stringify(result.json)}`).toBe(0);
    return dataOf(result.json);
  };

  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  it("aw source list lee las fuentes declaradas", () => {
    expect(JSON.stringify(ok(["source", "list"]))).toContain('"app"');
  });

  it("aw hub tidy muestra la vista sin escribir", () => {
    expect(ok(["hub", "tidy"])).toMatchObject({ applied: false });
    expect(hub.changed()).toEqual([]);
  });

  it("aw context plan resuelve el read-set de quick", () => {
    const data = ok(["context", "plan", "--command", "quick", "--root", SKILL_ROOT]);
    expect(JSON.stringify(data)).toContain("commands/quick.md");
  });

  it("aw doc amend apply --check clasifica sin escribir", () => {
    writeFileSync(
      join(hub.root, SPEC),
      [
        "---",
        "status: ready-for-plan",
        "---",
        "",
        "# Spec 041 — ceremonia",
        "",
        "## Requirement",
        "Que la compuerta juzge por referente y no por vocabulario.",
        "",
      ].join("\n"),
    );
    hub.checkpoint("spec");
    const data = ok(["doc", "amend", "apply", "--check", SPEC, "--de", "juzge", "--a", "juzgue"]);
    expect(data).toMatchObject({ status: "checked", written: [] });
    expect(hub.changed()).toEqual([]);
  });

  it("aw doctor host corre el doctor de dependencias, aparte del agregado", () => {
    expect(ok(["doctor", "host"])).toHaveProperty("findings");
  });

  it("aw multiroot attach --dry-run no escribe la configuración de los hosts", () => {
    expect(ok(["multiroot", "attach", "--path", hub.root, "--dry-run"])).toMatchObject({
      dry_run: true,
    });
  });

  it("un grupo sin subcomando es error de uso y nombra los subcomandos", () => {
    const result = hub.aw(["hub"]);
    expect(result.status).toBe(1);
    expect(result.json).toMatchObject({
      ok: false,
      error: {
        code: "ARGS_INVALID",
        details: { subcommands: ["init", "move", "tidy", "compact", "block", "migrate"] },
      },
    });
  });

  it("un subcomando desconocido no ejecuta nada", () => {
    const result = hub.aw(["source", "set", "branch", "app", "x"]);
    expect(result.status).toBe(1);
    expect(result.json).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_COMMAND", details: { command: "source set branch" } },
    });
    expect(hub.changed()).toEqual([]);
  });

  it("la ayuda de un grupo lista sus subcomandos, y la de doctor también los suyos", () => {
    const group = hub.awText(["source", "set", "--help"]);
    expect(group).toContain("Usage: aw source set <subcommand>");
    for (const name of [
      "working-branch",
      "qa-branch",
      "exception-branch",
      "edit-mode",
      "pipeline",
    ]) {
      expect(group).toMatch(new RegExp(`^ {2}${name} `, "m"));
    }
    const doctor = hub.awText(["doctor", "--help"]);
    expect(doctor).toContain("Usage: aw doctor");
    for (const name of ["plugin", "host", "visibility"]) {
      expect(doctor).toMatch(new RegExp(`^ {2}${name} `, "m"));
    }
    expect(hub.awText(["hub", "tidy", "--help"])).toContain("Usage: aw hub tidy");
  });
});
