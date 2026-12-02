// El aviso de documentos sin ordenar: qué cuenta y qué no (AC-03, AC-04), la
// clave `[docs] libres` (AC-12) y las superficies que lo muestran sin cambiar
// su código de salida (AC-02, AC-05, AC-06).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveDocsLayout } from "../../src/application/docs-canon-service.js";
import { PathsService } from "../../src/application/paths-service.js";
import { findUnsortedDocs } from "../../src/application/unsorted-docs-service.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { MemFs } from "../helpers/mem-fs.js";

const paths = (): PathsService => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
const TOML = "/cwd/.workflow/skills.toml";

async function unsorted(fs: MemFs): Promise<string[]> {
  return ((await findUnsortedDocs(fs, paths()))?.items ?? []).map((item) => item.path);
}

describe("qué cuenta como documento sin ordenar", () => {
  it("cuenta cada caso de AC-03, una vez por archivo o carpeta", async () => {
    const fs = new MemFs();
    for (const path of [
      "notas.md",
      "docs/suelto.md",
      "docs/reports/cierre.md",
      "docs/manuals/guia/index.md",
      "docs/manuals/guia/paso.md",
      "docs/varios/a.md",
      "docs/varios/b.md",
      "docs/scripts/viejo.sql",
      "docs/scripts/pendientes/suelto.sql",
      "docs/specs/borrador.md",
    ]) {
      fs.file(`/cwd/${path}`, "x\n");
    }
    expect(await unsorted(fs)).toEqual([
      "docs/manuals/guia",
      "docs/reports/cierre.md",
      "docs/scripts/pendientes/suelto.sql",
      "docs/scripts/viejo.sql",
      "docs/specs/borrador.md",
      "docs/suelto.md",
      "docs/varios",
      "notas.md",
    ]);
  });

  it("no cuenta lo ordenado, lo propio del hub ni las carpetas con contrato propio", async () => {
    const fs = new MemFs();
    for (const path of [
      "AGENTS.md",
      "README.md",
      "CLAUDE.md",
      "GEMINI.md",
      "package.json",
      "docs/specs/001-spec-x.md",
      "docs/plans/001-plan-x.md",
      "docs/research/001-research-x.md",
      "docs/reports/001-report-x.md",
      "docs/reports/002-report-y/index.md",
      "docs/reports/README.md",
      "docs/manuals/INDEX.md",
      "docs/diagrams/001-diagram-flujo.svg",
      "docs/scripts/README.md",
      "docs/scripts/001-export-scripts-2026-07-29/01-ddl-tablas/01-t.sql",
      "docs/scripts/002-session003-legado/01-t.sql",
      "docs/scripts/pendientes/plan-001/01-a.sql",
      "docs/decisions/S001-AC-01.md",
      "docs/tools/nota.md",
      "docs/context/libre.md",
      ".workflow/state.json",
    ]) {
      fs.file(`/cwd/${path}`, "x\n");
    }
    expect(await findUnsortedDocs(fs, paths())).toBeNull();
  });

  it("una carpeta declarada libre en [docs] no se reporta ni se numera", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/varios/a.md", "x\n");
    fs.file("/cwd/docs/otros/b.md", "x\n");
    fs.file(TOML, '[docs]\nlibres = ["docs/varios"]\n');
    expect(await unsorted(fs)).toEqual(["docs/otros"]);
  });

  it("con el canon reubicado, la categoría se lee donde el hub la tiene", async () => {
    const fs = new MemFs();
    fs.file(TOML, '[docs]\nmanuals = "documentacion/manuales"\n');
    fs.file("/cwd/documentacion/manuales/001-manual-uso.md", "x\n");
    fs.file("/cwd/documentacion/manuales/guia.md", "x\n");
    fs.file("/cwd/docs/manuals/viejo.md", "x\n");
    const found = await findUnsortedDocs(fs, paths());
    expect(found?.items).toEqual([
      expect.objectContaining({ path: "docs/manuals", kind: "dir" }),
      {
        path: "documentacion/manuales/guia.md",
        kind: "file",
        expected:
          "documentacion/manuales/NNN-manual-<slug>.md o la carpeta documentacion/manuales/NNN-manual-<slug>/",
      },
    ]);
  });

  it.each([
    ['libres = "docs/varios"', "lista de rutas"],
    ['libres = ["notas"]', "no es una carpeta de docs/"],
    ['libres = ["docs/.oculta"]', "no es una carpeta de docs/"],
    ['libres = ["docs/reports"]', "se cruza con la categoría"],
    ['libres = ["docs"]', "no es una carpeta de docs/"],
  ])("rechaza [docs] %s", async (line, needle) => {
    const fs = new MemFs();
    fs.file(TOML, `[docs]\n${line}\n`);
    const result = await resolveDocsLayout(fs, paths());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(needle);
    expect(await findUnsortedDocs(fs, paths())).toBeNull();
  });
});

describe("las superficies avisan sin cambiar el código de salida", () => {
  let hub: DocFlowHub;
  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(hub.root, path)), { recursive: true });
    writeFileSync(join(hub.root, path), text);
  };
  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  it("un hub sin documentos sueltos no muestra nada nuevo", () => {
    for (const args of [["status"], ["resume"], ["check-branch"]]) {
      const result = hub.aw(args);
      expect(JSON.stringify(result.json)).not.toContain("unsorted");
    }
  });

  it("status, resume, flow read y check-branch traen el conteo y nombran aw hub-tidy", () => {
    write("docs/notas.md");
    write("docs/reports/cierre.md");

    const status = hub.aw(["status"]);
    expect(status.status).toBe(0);
    const notices = dataOf(status.json).notices as Array<{
      kind: string;
      message: string;
      next: string;
    }>;
    expect(notices).toContainEqual({
      kind: "unsorted-docs",
      message: "2 documento(s) sin ordenar en el hub",
      next: "aw hub-tidy",
    });

    const resume = hub.aw(["resume"]);
    expect(resume.status).toBe(0);
    expect(dataOf(resume.json).unsorted_docs).toEqual({ count: 2, next: "aw hub-tidy" });

    const read = hub.aw(["flow", "read", "--flow", "spec-new"]);
    expect(read.status).toBe(0);
    expect(dataOf(read.json).unsorted_docs).toEqual({ count: 2, next: "aw hub-tidy" });

    const branch = hub.aw(["check-branch"]);
    expect(branch.status).toBe(0);
    expect(dataOf(branch.json).unsorted_docs).toEqual({ count: 2, next: "aw hub-tidy" });
  });

  it("la vista humana de status y resume nombra el conteo y el comando", () => {
    write("docs/notas.md");
    const status = hub.awText(["status"]);
    expect(status).toContain("Documentos sin ordenar (1)");
    expect(status).toContain("→ aw hub-tidy");
    expect(hub.awText(["resume"])).toContain("Documentos sin ordenar: 1 → aw hub-tidy");
  });
});
