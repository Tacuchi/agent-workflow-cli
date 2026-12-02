// La frontera del commit del hub: acepta las formas ordenadas de docs/, exige
// número a lo nuevo, manda el SQL nuevo a pendientes y acepta retirar lo que el
// orden desplaza, nunca una spec, un plan ni un archivo propio del hub.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const BUNDLE = "docs/scripts/001-export-scripts-2026-07-29";

describe("frontera del commit del hub", () => {
  let hub: DocFlowHub;
  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(hub.root, path)), { recursive: true });
    writeFileSync(join(hub.root, path), text);
  };
  const propose = (...paths: string[]) =>
    hub.aw([
      "flow",
      "propose-commit",
      "--source",
      "hub",
      "--message",
      "docs: orden",
      ...paths.flatMap((path) => ["--path", path]),
    ]);
  const accepted = (...paths: string[]) => {
    const result = propose(...paths);
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    return dataOf(result.json);
  };
  const refusal = (...paths: string[]) => {
    const result = propose(...paths);
    expect(result.status).toBe(1);
    const error = result.json.error as { code: string; message: string };
    expect(error.code).toBe("DELIVERABLE_OUTSIDE_DOCS");
    return error.message;
  };

  beforeEach(() => {
    hub = docFlowHub();
    write("docs/specs/001-spec-x.md", "# Spec 001 — x\n");
    write("docs/research/001-research-x.md", "# Research 001 — x\n");
    write("docs/reports/viejo.md", "# viejo\n");
    write("docs/scripts/viejo.sql", "SELECT 1;\n");
    write("docs/notas.md", "# notas\n");
    write("README.md", "# hub\n");
    hub.checkpoint("hub anterior");
  });
  afterEach(() => hub.dispose());

  it("acepta un bundle completo, pendientes, research y entregables numerados", () => {
    const paths = [
      `${BUNDLE}/README.md`,
      `${BUNDLE}/bundle.json`,
      `${BUNDLE}/01-ddl-tablas/01-t.sql`,
      `${BUNDLE}/archivo/plan-001/01-t.sql`,
      "docs/scripts/pendientes/plan-002/01-u.sql",
      "docs/research/002-research-y.md",
      "docs/reports/001-report-cierre.md",
      "docs/reports/002-report-carpeta/index.md",
      "docs/manuals/001-manual-uso.md",
      "docs/diagrams/001-diagram-flujo.svg",
      "docs/diagrams/002-diagram-varios/a.mmd",
    ];
    for (const path of paths) write(path);
    expect(accepted(...paths).paths).toHaveLength(paths.length);
  });

  it("rechaza un documento nuevo sin número nombrando la forma esperada", () => {
    write("docs/reports/notas-sueltas.md");
    expect(refusal("docs/reports/notas-sueltas.md")).toContain(
      "docs/reports/NNN-report-<slug>.md o la carpeta docs/reports/NNN-report-<slug>/",
    );
    write("docs/manuals/guia.md");
    expect(refusal("docs/manuals/guia.md")).toContain("docs/manuals/NNN-manual-<slug>.md");
    write("docs/plans/plan-suelto.md");
    expect(refusal("docs/plans/plan-suelto.md")).toContain("docs/plans/NNN-plan-<slug>.md");
  });

  it("rechaza un SQL nuevo en la raíz de docs/scripts/ y nombra pendientes", () => {
    write("docs/scripts/nuevo.sql", "SELECT 2;\n");
    expect(refusal("docs/scripts/nuevo.sql")).toContain(
      "docs/scripts/pendientes/<trabajo>/<archivo>.sql",
    );
  });

  it("acepta editar un documento ya versionado sin número, el SQL legado y el README del hub", () => {
    write("docs/reports/viejo.md", "# viejo editado\n");
    write("docs/scripts/viejo.sql", "SELECT 3;\n");
    write("README.md", "# hub editado\n");
    accepted("docs/reports/viejo.md", "docs/scripts/viejo.sql", "README.md");
  });

  it("acepta retirar lo que el orden desplaza y rechaza retirar specs, planes y lo numerado", () => {
    rmSync(join(hub.root, "docs/scripts/viejo.sql"));
    rmSync(join(hub.root, "docs/notas.md"));
    rmSync(join(hub.root, "docs/reports/viejo.md"));
    accepted("docs/scripts/viejo.sql", "docs/notas.md", "docs/reports/viejo.md");

    rmSync(join(hub.root, "docs/specs/001-spec-x.md"));
    expect(refusal("docs/specs/001-spec-x.md")).toContain("una spec o un plan no se retiran");
    rmSync(join(hub.root, "docs/research/001-research-x.md"));
    expect(refusal("docs/research/001-research-x.md")).toContain("solo se retira");
    rmSync(join(hub.root, "CLAUDE.md"));
    expect(refusal("CLAUDE.md")).toContain("archivo propio del hub");
  });

  it("retirar lo que está sin número en docs/specs se acepta; una spec numerada no", () => {
    write("docs/specs/notas.md", "# notas\n");
    hub.checkpoint("nota suelta");
    rmSync(join(hub.root, "docs/specs/notas.md"));
    write("docs/research/002-research-notas.md", "# notas\n");
    accepted("docs/specs/notas.md", "docs/research/002-research-notas.md");
  });

  it("con el canon reubicado y una carpeta libre, lo nuevo se juzga donde el hub lo tiene", () => {
    write(
      ".workflow/skills.toml",
      '[docs]\nmanuals = "docs/guias"\nlibres = ["docs/notas-libres"]\n',
    );
    write("docs/guias/001-manual-uso.md");
    write("docs/notas-libres/cualquiera.md");
    accepted("docs/guias/001-manual-uso.md", "docs/notas-libres/cualquiera.md");
    write("docs/guias/suelto.md");
    expect(refusal("docs/guias/suelto.md")).toContain("docs/guias/NNN-manual-<slug>.md");
  });

  it("el registro de publicaciones viaja con el acto; ningún otro archivo de .workflow", () => {
    const ledger = ".workflow/publications.jsonl";
    write(ledger, '{"document":"docs/research/002-research-y.md"}\n');
    write("docs/research/002-research-y.md", "# Research 002 — y\n");
    accepted(ledger, "docs/research/002-research-y.md");
    write(".workflow/otro.json", "{}\n");
    expect(refusal(".workflow/otro.json")).toContain("fuera de");
    hub.checkpoint("con registro");
    rmSync(join(hub.root, ledger));
    expect(refusal(ledger)).toContain(ledger);
  });

  it("un commit de spec o plan se acepta igual que antes", () => {
    write("docs/specs/002-spec-y.md", "# Spec 002 — y\n");
    write("docs/plans/001-plan-y.md", "# Plan 001 — y\n");
    write("docs/specs/001-spec-x.md", "# Spec 001 — x editada\n");
    accepted("docs/specs/002-spec-y.md", "docs/plans/001-plan-y.md", "docs/specs/001-spec-x.md");
  });
});

describe("aw next-number numera reportes, manuales y diagramas", () => {
  let hub: DocFlowHub;
  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  it.each([
    ["docs/reports", "report-cierre.md"],
    ["docs/manuals", "manual-uso.md"],
    ["docs/diagrams", "diagram-flujo.md"],
  ])("%s publica NNN-<tipo>-<slug> y una carpeta toma el número siguiente", (dir, name) => {
    const next = (args: string[], stdin?: string) =>
      hub.aw(["next-number", dir, ...args], stdin).json;
    expect(next(["--publish", name], "# Doc\n").published_path).toBe(`${dir}/001-${name}`);
    const [type] = name.split("-");
    mkdirSync(join(hub.root, dir, `${next([]).next}-${type}-varios`));
    expect(next([]).next).toBe("003");
  });
});
