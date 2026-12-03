// La frontera del commit del hub: lleva sin aviso lo nuevo en cualquier carpeta
// de docs/, con o sin número, y retirar lo que el orden desplaza. Lo nuevo fuera
// de docs/ y retirar una spec, un plan o un archivo propio del hub salen como
// aviso, y el commit los lleva igual.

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
  const commit = (...paths: string[]) =>
    hub.aw([
      "flow",
      "commit",
      "--source",
      "hub",
      "--message",
      "docs: orden",
      ...paths.flatMap((path) => ["--path", path]),
    ]);
  const committed = () => hub.git("show", "--name-only", "--format=", "HEAD").trim();
  const accepted = (...paths: string[]) => {
    const result = commit(...paths);
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    expect(dataOf(result.json).warnings).toBeUndefined();
    return dataOf(result.json);
  };
  /** Committed anyway, with one warning per path; returns the warnings' text. */
  const warned = (code: string, ...paths: string[]) => {
    const result = commit(...paths);
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    const warnings = dataOf(result.json).warnings as { code: string; message: string }[];
    expect(warnings.map((warning) => warning.code)).toEqual(paths.map(() => code));
    expect(committed().split("\n").sort()).toEqual([...paths].sort());
    return warnings.map((warning) => warning.message).join(" · ");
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

  it("acepta un documento nuevo en cualquier carpeta de docs/, con o sin número", () => {
    const paths = [
      "docs/insumos/acta.md",
      "docs/insumos/capturas/pantalla.png",
      "docs/bitacora/001-inicio.md",
      "docs/reports/notas-sueltas.md",
      "docs/scripts/nuevo.sql",
    ];
    for (const path of paths) write(path);
    expect(accepted(...paths).paths).toHaveLength(paths.length);
  });

  it("lo nuevo fuera de docs/ sale como aviso y se commitea", () => {
    write("insumos/acta.md");
    expect(warned("DELIVERABLE_OUTSIDE_DOCS", "insumos/acta.md")).toContain("fuera de docs/");
  });

  it("acepta editar un documento ya versionado sin número, el SQL legado y el README del hub", () => {
    write("docs/reports/viejo.md", "# viejo editado\n");
    write("docs/scripts/viejo.sql", "SELECT 3;\n");
    write("README.md", "# hub editado\n");
    accepted("docs/reports/viejo.md", "docs/scripts/viejo.sql", "README.md");
  });

  it("acepta retirar lo que el orden desplaza y avisa al retirar specs, planes y lo numerado", () => {
    rmSync(join(hub.root, "docs/scripts/viejo.sql"));
    rmSync(join(hub.root, "docs/notas.md"));
    rmSync(join(hub.root, "docs/reports/viejo.md"));
    accepted("docs/scripts/viejo.sql", "docs/notas.md", "docs/reports/viejo.md");

    rmSync(join(hub.root, "docs/specs/001-spec-x.md"));
    expect(warned("DELIVERABLE_REMOVAL", "docs/specs/001-spec-x.md")).toContain(
      "una spec o un plan no se retiran",
    );
    rmSync(join(hub.root, "docs/research/001-research-x.md"));
    expect(warned("DELIVERABLE_REMOVAL", "docs/research/001-research-x.md")).toContain(
      "solo se retira",
    );
    rmSync(join(hub.root, "CLAUDE.md"));
    expect(warned("DELIVERABLE_REMOVAL", "CLAUDE.md")).toContain("archivo propio del hub");
  });

  it("retirar lo que está sin número en docs/specs se acepta; una spec numerada no", () => {
    write("docs/specs/notas.md", "# notas\n");
    hub.checkpoint("nota suelta");
    rmSync(join(hub.root, "docs/specs/notas.md"));
    write("docs/research/002-research-notas.md", "# notas\n");
    accepted("docs/specs/notas.md", "docs/research/002-research-notas.md");
  });

  it("una tabla [docs] vieja se ignora: no cambia lo que se acepta", () => {
    write(".workflow/skills.toml", '[docs]\nmanuals = "knowledge/guias"\nlibres = ["docs/x"]\n');
    write("docs/guias/suelto.md");
    accepted("docs/guias/suelto.md");
    write("knowledge/guias/001-manual-uso.md");
    expect(warned("DELIVERABLE_OUTSIDE_DOCS", "knowledge/guias/001-manual-uso.md")).toContain(
      "fuera de docs/",
    );
  });

  it("el registro de publicaciones viaja con el acto; ningún otro archivo de .workflow", () => {
    const ledger = ".workflow/publications.jsonl";
    write(ledger, '{"document":"docs/research/002-research-y.md"}\n');
    write("docs/research/002-research-y.md", "# Research 002 — y\n");
    accepted(ledger, "docs/research/002-research-y.md");
    write(".workflow/otro.json", "{}\n");
    expect(warned("DELIVERABLE_OUTSIDE_DOCS", ".workflow/otro.json")).toContain("fuera de");
    rmSync(join(hub.root, ledger));
    expect(warned("DELIVERABLE_REMOVAL", ledger)).toContain(ledger);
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
