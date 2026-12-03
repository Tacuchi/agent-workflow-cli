// Un hub anidado dentro de un repositorio mayor commitea sus entregables con
// rutas relativas al hub y rechaza la forma con prefijo nombrando la esperada.
// Repo git temporal y el binario construido.

import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const PLAN = "docs/plans/001-plan-ejemplo.md";
const PREFIX = "projects/ejemplo/";

describe("commit del hub anidado con rutas relativas al hub", () => {
  let hub: DocFlowHub;
  const hubArgs = (...paths: string[]) => [
    "--source",
    "hub",
    "--message",
    "docs: plan 001",
    ...paths.flatMap((path) => ["--path", path]),
  ];
  const codeOf = (json: Record<string, unknown>) => (json.error as { code: string }).code;

  beforeEach(() => {
    hub = docFlowHub({ nested: "projects/ejemplo" });
    writeFileSync(join(hub.root, PLAN), "# Plan 001 — ejemplo\n");
    // Un cambio ajeno del repositorio mayor, fuera del hub.
    writeFileSync(join(hub.root, "..", "..", "README.md"), "otro proyecto\n");
  });
  afterEach(() => hub.dispose());

  it("commitea docs/... en una llamada y deja fuera los cambios ajenos", () => {
    const committed = hub.aw(["flow", "commit", ...hubArgs(PLAN)]);
    expect(committed.status, JSON.stringify(committed.json)).toBe(0);
    expect(dataOf(committed.json)).toMatchObject({
      source: "hub",
      checkout: realpathSync(hub.root),
      paths: [PLAN],
    });
    expect(dataOf(committed.json).warnings).toBeUndefined();
    expect(hub.git("show", "--name-only", "--format=", "HEAD").trim()).toBe(`${PREFIX}${PLAN}`);
    // porcelain spells paths from the repository root, not from the hub.
    expect(hub.git("status", "--porcelain", "--", "../../README.md").trim()).toBe("?? README.md");
  });

  it("rechaza la ruta con el prefijo nombrando la forma esperada", () => {
    const prefixed = hub.aw(["flow", "commit", ...hubArgs(`${PREFIX}${PLAN}`)]);
    expect(codeOf(prefixed.json)).toBe("HUB_PATH_PREFIXED");
    expect((prefixed.json.error as { message: string }).message).toContain(`se espera '${PLAN}'`);
    expect(dataOf(prefixed.json).action).toContain(`'${PLAN}'`);
  });

  it("un archivo fuera de docs/ sale como aviso y el commit lo lleva igual", () => {
    writeFileSync(join(hub.root, "notas.md"), "x\n");
    const outside = hub.aw(["flow", "commit", ...hubArgs(PLAN, "notas.md")]);
    expect(outside.status, JSON.stringify(outside.json)).toBe(0);
    const warnings = dataOf(outside.json).warnings as { code: string; message: string }[];
    expect(warnings.map((warning) => warning.code)).toEqual(["DELIVERABLE_OUTSIDE_DOCS"]);
    expect(warnings[0]?.message).toContain("notas.md");
    expect(hub.git("show", "--name-only", "--format=", "HEAD").trim().split("\n").sort()).toEqual([
      `${PREFIX}${PLAN}`,
      `${PREFIX}notas.md`,
    ]);
  });
});
