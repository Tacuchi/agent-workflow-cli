// El aviso de documentos sin ordenar: cualquier carpeta de docs/ vale y lo que
// cuenta es el número; las carpetas de documentos de la raíz se ofrecen para
// docs/; una tabla [docs] vieja se ignora; y las superficies lo muestran sin
// cambiar su código de salida.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PathsService } from "../../src/application/paths-service.js";
import { findUnsortedDocs } from "../../src/application/unsorted-docs-service.js";
import type { GitPort } from "../../src/ports/git.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { MemFs } from "../helpers/mem-fs.js";

const paths = (): PathsService => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");

async function unsorted(fs: MemFs, git?: GitPort): Promise<string[]> {
  return ((await findUnsortedDocs(fs, paths(), git))?.items ?? []).map((item) => item.path);
}

describe("qué cuenta como documento sin ordenar", () => {
  it("cuenta lo que no tiene número, una vez por archivo o por unidad", async () => {
    const fs = new MemFs();
    for (const path of [
      "notas.md",
      "docs/suelto.md",
      "docs/reports/cierre.md",
      "docs/manuals/guia/index.md",
      "docs/manuals/guia/paso.md",
      "docs/varios/a.md",
      "docs/varios/b.md",
      "docs/insumos/grupo/001-a.md",
      "docs/insumos/grupo/b.md",
      "docs/scripts/viejo.sql",
      "docs/scripts/pendientes/suelto.sql",
      "docs/specs/borrador.md",
      "docs/specs/007-borrador.md",
    ]) {
      fs.file(`/cwd/${path}`, "x\n");
    }
    expect(await unsorted(fs)).toEqual([
      "docs/insumos/grupo/b.md",
      "docs/manuals/guia",
      "docs/reports/cierre.md",
      "docs/scripts/pendientes/suelto.sql",
      "docs/scripts/viejo.sql",
      "docs/specs/007-borrador.md",
      "docs/specs/borrador.md",
      "docs/suelto.md",
      "docs/varios/a.md",
      "docs/varios/b.md",
      "notas.md",
    ]);
  });

  it("cualquier carpeta de docs/ vale: lo numerado está en orden donde esté", async () => {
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
      "docs/insumos/001-acta.md",
      "docs/insumos/002-capturas/pantalla.png",
      "docs/insumos/README.md",
      "docs/bitacora/2026/001-enero.md",
      "docs/001-unidad/notas.md",
      "docs/INDEX.md",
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
    expect(await findUnsortedDocs(fs, paths(), undefined)).toBeNull();
  });

  it("una tabla [docs] vieja se ignora: ni libera ni reubica carpetas", async () => {
    const fs = new MemFs();
    fs.file("/cwd/.workflow/skills.toml", '[docs]\nlibres = ["docs/varios"]\nmanuals = "x/y"\n');
    fs.file("/cwd/docs/varios/a.md", "x\n");
    fs.file("/cwd/docs/guias/001-manual-uso.md", "x\n");
    expect(await unsorted(fs)).toEqual(["docs/varios/a.md"]);
  });

  it("ofrece las carpetas de la raíz salvo las ocultas, docs/, las fuentes y las ignoradas", async () => {
    const fs = new MemFs();
    fs.file(
      "/cwd/CLAUDE.md",
      [
        "<!-- WORKFLOW-HUB-START -->",
        "## Fuentes",
        "",
        "| Alias | Path | Rama principal |",
        "|---|---|---|",
        "| app | /cwd/repos/app | main |",
        "",
        "<!-- WORKFLOW-HUB-END -->",
        "",
      ].join("\n"),
    );
    for (const path of [
      "insumos/acta.md",
      "repos/app/README.md",
      "tmp/cache.bin",
      ".oculta/x.md",
      "docs/001-x.md",
    ]) {
      fs.file(`/cwd/${path}`, "x\n");
    }
    const git = {
      ignoredInSource: async (_root: string, path: string) => path === "tmp/",
    } as unknown as GitPort;
    const found = await findUnsortedDocs(fs, paths(), git);
    expect(found?.items).toEqual([{ path: "insumos", kind: "dir", expected: "docs/insumos/" }]);
    // Sin git no se distingue lo ignorado de un documento: no se ofrece ninguna.
    expect(await unsorted(fs)).toEqual([]);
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

  it("guardar en docs/insumos/ o en otra carpeta nueva no da aviso por la carpeta", () => {
    write("docs/insumos/001-acta.md");
    write("docs/entrevistas/001-cliente.md");
    for (const args of [["status"], ["resume"], ["check-branch"]]) {
      const result = hub.aw(args);
      expect(result.status).toBe(0);
      expect(JSON.stringify(result.json)).not.toContain("unsorted");
    }
  });

  it("status, resume, flow read y check-branch traen el conteo y nombran aw hub tidy", () => {
    write("docs/notas.md");
    write("insumos/acta.md");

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
      next: "aw hub tidy",
    });

    const resume = hub.aw(["resume"]);
    expect(resume.status).toBe(0);
    expect(dataOf(resume.json).unsorted_docs).toEqual({ count: 2, next: "aw hub tidy" });

    const read = hub.aw(["flow", "read", "--flow", "spec-new"]);
    expect(read.status).toBe(0);
    expect(dataOf(read.json).unsorted_docs).toEqual({ count: 2, next: "aw hub tidy" });

    const branch = hub.aw(["check-branch"]);
    expect(branch.status).toBe(0);
    expect(dataOf(branch.json).unsorted_docs).toEqual({ count: 2, next: "aw hub tidy" });
  });

  it("status avisa que una tabla [docs] vieja ya no se lee", () => {
    write(".workflow/skills.toml", '[docs]\nlibres = ["docs/varios"]\n');
    const status = hub.aw(["status"]);
    expect(status.status).toBe(0);
    const notices = dataOf(status.json).notices as Array<{ kind: string; next: string }>;
    expect(notices).toContainEqual(
      expect.objectContaining({ kind: "docs-canon", next: "borrá la tabla [docs] de ese archivo" }),
    );
  });

  it("la vista humana de status y resume nombra el conteo y el comando", () => {
    write("docs/notas.md");
    const status = hub.awText(["status"]);
    expect(status).toContain("Documentos sin ordenar (1)");
    expect(status).toContain("→ aw hub tidy");
    expect(hub.awText(["resume"])).toContain("Documentos sin ordenar: 1 → aw hub tidy");
  });
});
