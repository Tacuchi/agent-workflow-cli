// `aw hub tidy` calcula solo sus sugerencias: numerar en su carpeta lo que no
// tiene número, por primer commit, y llevar a docs/ las carpetas de documentos
// de la raíz. La vista no escribe; --apply aplica todo o nada con los enlaces
// actualizados; los pasos viejos responden RENAMED.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyHubTidy, viewHubTidy } from "../../src/application/hub-tidy-service.js";
import { PathsService } from "../../src/application/paths-service.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { MemFs } from "../helpers/mem-fs.js";

interface Move {
  from: string;
  to: string;
  kind: string;
  number?: string;
}

describe("aw hub tidy sobre un hub real", () => {
  let hub: DocFlowHub;
  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(hub.root, path)), { recursive: true });
    writeFileSync(join(hub.root, path), text);
  };
  const read = (path: string) => readFileSync(join(hub.root, path), "utf8");
  const ok = (result: { status: number | null; json: Record<string, unknown> }) => {
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    return dataOf(result.json);
  };
  const view = (...args: string[]) => ok(hub.aw(["hub", "tidy", ...args]));
  const moves = (data: Record<string, unknown>) => data.moves as Move[];
  const commitPaths = (data: Record<string, unknown>) =>
    [...String(data.next_commit).matchAll(/--path (\S+)/g)].map((match) => match[1] as string);

  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  it("un hub en orden no tiene sugerencias", () => {
    write("docs/insumos/001-acta.md");
    const data = view();
    expect(data.applied).toBe(false);
    expect(data.moves).toEqual([]);
    expect(data.untouched).toEqual([]);
  });

  it("lo que git ignora en docs/ no se numera", () => {
    write(".gitignore", "docs/logs/\n");
    write("docs/logs/cli.log", "x\n");
    write("docs/notas.md", "# notas\n");
    hub.checkpoint("logs ignorados");
    expect(moves(view()).map((move) => move.from)).toEqual(["docs/notas.md"]);
  });

  it("un enlace a una carpeta que viaja con su documento conserva la barra final", () => {
    write("docs/referencias/guias/README.md", "# guías\n\n- [core](core/) y [uso](core/uso.md)\n");
    write("docs/referencias/guias/core/uso.md", "# uso\n");
    hub.checkpoint("guías");
    const data = view("--apply");
    expect(moves(data).map((move) => move.to)).toEqual(["docs/referencias/001-guias"]);
    expect(data.links_updated).toEqual([]);
    expect(read("docs/referencias/001-guias/README.md")).toBe(
      "# guías\n\n- [core](core/) y [uso](core/uso.md)\n",
    );
  });

  it("insumos en la raíz: la vista no escribe y --apply la lleva a docs/insumos/", () => {
    write("insumos/acta.md", "# Acta\n\nVolver al [README](../README.md).\n");
    write("insumos/001-previo.md", "# Previo\n");
    write("README.md", "# hub\n\n- [acta](insumos/acta.md)\n");
    hub.checkpoint("insumos sueltos");

    expect(moves(view())).toEqual([{ from: "insumos", to: "docs/insumos", kind: "dir" }]);
    expect(hub.changed()).toEqual([]);

    const applied = view("--apply");
    expect(applied.applied).toBe(true);
    expect(existsSync(join(hub.root, "insumos"))).toBe(false);
    expect(read("docs/insumos/acta.md")).toContain("[README](../../README.md)");
    expect(read("docs/insumos/001-previo.md")).toBe("# Previo\n");
    expect(read("README.md")).toContain("(docs/insumos/acta.md)");

    const paths = commitPaths(applied);
    expect(paths).toEqual(
      expect.arrayContaining(["insumos/acta.md", "docs/insumos/acta.md", "README.md"]),
    );
    const committed = hub.aw([
      "flow",
      "commit",
      "--source",
      "hub",
      "--message",
      "docs: orden",
      ...paths.flatMap((path) => ["--path", path]),
    ]);
    expect(committed.status, JSON.stringify(committed.json)).toBe(0);

    // Ya en docs/, lo que no tiene número se numera en su carpeta, después de lo tomado.
    expect(moves(view())).toEqual([
      { from: "docs/insumos/acta.md", to: "docs/insumos/002-acta.md", kind: "file", number: "002" },
    ]);
  });

  it("numera en su carpeta en el orden del primer commit; sin historia, por nombre", () => {
    write("docs/reports/001-report-previo.md");
    const commitAt = (message: string, date: string) => {
      hub.git("add", "-A");
      hub.git("commit", "-q", "-m", message, "--date", date);
    };
    write("docs/reports/b.md");
    commitAt("b primero", "2026-01-01T10:00:00Z");
    write("docs/reports/a.md");
    commitAt("a después", "2026-02-01T10:00:00Z");
    write("docs/reports/d.md");
    write("docs/reports/c.md");
    expect(moves(view()).map((move) => [move.from, move.to])).toEqual([
      ["docs/reports/b.md", "docs/reports/002-b.md"],
      ["docs/reports/a.md", "docs/reports/003-a.md"],
      ["docs/reports/c.md", "docs/reports/004-c.md"],
      ["docs/reports/d.md", "docs/reports/005-d.md"],
    ]);
  });

  it("una spec sin número toma la forma de spec; una con número lo conserva", () => {
    write("docs/specs/003-spec-x.md");
    write("docs/specs/Idea Nueva.md");
    write("docs/specs/007-borrador.md");
    expect(moves(view()).map((move) => move.to)).toEqual([
      "docs/specs/007-spec-borrador.md",
      "docs/specs/008-spec-idea-nueva.md",
    ]);
  });

  it("--only limita lo aplicado y numera solo lo elegido", () => {
    write("docs/notas/a.md");
    write("docs/notas/b.md");
    hub.checkpoint("notas");
    const applied = view("--apply", "--only", "docs/notas/b.md");
    expect(moves(applied).map((move) => move.to)).toEqual(["docs/notas/001-b.md"]);
    expect(existsSync(join(hub.root, "docs/notas/a.md"))).toBe(true);
    expect(existsSync(join(hub.root, "docs/notas/001-b.md"))).toBe(true);

    const unknown = hub.aw(["hub", "tidy", "--only", "docs/otra.md"]);
    expect(unknown.status).toBe(1);
    expect((unknown.json.error as { code: string }).code).toBe("TIDY_ONLY_UNKNOWN");
  });

  it("un destino ocupado queda sin tocar, con la razón", () => {
    write("insumos/acta.md");
    write("docs/insumos/001-otra.md");
    const data = view();
    expect(data.moves).toEqual([]);
    expect(data.untouched).toEqual([{ path: "insumos", reason: "docs/insumos ya existe" }]);
  });

  it.each([
    [["prepare"], "aw hub tidy"],
    [["validate"], "aw hub tidy"],
    [["apply", "--approval", "abc"], "aw hub tidy --apply"],
  ])("el paso viejo %j no ejecuta y responde RENAMED", (args, replacement) => {
    write("docs/notas.md");
    const result = hub.aw(["hub", "tidy", ...args]);
    expect(result.status).toBe(1);
    const error = result.json.error as { code: string; details: { replacement: string } };
    expect(error.code).toBe("RENAMED");
    expect(error.details.replacement).toBe(replacement);
    expect(existsSync(join(hub.root, "docs/notas.md"))).toBe(true);
  });
});

describe("hub-tidy --apply es todo o nada", () => {
  it("si un movimiento falla a mitad, nada queda movido ni editado", async () => {
    class FailingFs extends MemFs {
      renames = 0;
      override async rename(from: string, to: string): Promise<void> {
        this.renames += 1;
        if (this.renames === 2) throw new Error("disco lleno");
        await super.rename(from, to);
      }
    }
    const fs = new FailingFs();
    fs.file("/cwd/docs/a.md", "# a\n");
    fs.file("/cwd/docs/b.md", "# b\n");
    fs.file("/cwd/README.md", "[a](docs/a.md) [b](docs/b.md)\n");
    const paths = new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
    const applied = await applyHubTidy(fs, paths, undefined);
    expect(applied.ok).toBe(false);
    expect(await fs.exists("/cwd/docs/a.md")).toBe(true);
    expect(await fs.exists("/cwd/docs/b.md")).toBe(true);
    expect(await fs.exists("/cwd/docs/001-a.md")).toBe(false);
    expect(await fs.readText("/cwd/README.md")).toBe("[a](docs/a.md) [b](docs/b.md)\n");
  });
});

describe("hub-tidy · SQL suelto y enlaces", () => {
  const paths = () => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
  async function tidyView(fs: MemFs) {
    const result = await viewHubTidy(fs, paths(), undefined);
    if (!result.ok) throw new Error(result.failure.message);
    return result.value;
  }

  it("el SQL suelto va a pendientes/sueltos y una carpeta suelta es un trabajo", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/scripts/foo.sql", "-- ROOT\n");
    fs.file("/cwd/docs/scripts/Hot_Fix/01-a.sql", "SELECT 1;\n");
    fs.file("/cwd/docs/scripts/notas.txt", "x\n");
    const value = await tidyView(fs);
    expect(value.moves).toEqual([
      { from: "docs/scripts/foo.sql", to: "docs/scripts/pendientes/sueltos/foo.sql", kind: "file" },
      { from: "docs/scripts/Hot_Fix", to: "docs/scripts/pendientes/hot-fix", kind: "dir" },
    ]);
    expect(value.untouched.map((item) => item.path)).toEqual(["docs/scripts/notas.txt"]);
  });

  it("actualiza enlaces de referencia, con título y entre <…>", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/notas.md", "# Notas\n\n[a]: specs/001-spec-a.md\n");
    fs.file("/cwd/docs/specs/001-spec-a.md", "# a\n");
    fs.file(
      "/cwd/docs/reports/001-report-r.md",
      '[n]: ../notas.md\n\n[x](../notas.md "título") y [y](<../notas.md>)\n',
    );
    const value = await tidyView(fs);
    expect(value.moves.map((move) => move.to)).toEqual(["docs/001-notas.md"]);
    expect(
      value.links_updated.filter((link) => link.file === "docs/reports/001-report-r.md"),
    ).toHaveLength(3);
    expect(value.links_updated).toContainEqual({
      file: "docs/reports/001-report-r.md",
      from: "../notas.md",
      to: "../001-notas.md",
    });
  });

  it("una ruta suelta entre <…> se reescribe en un documento vivo y se lista en uno que no", async () => {
    const fs = new MemFs();
    fs.file("/cwd/notas.md", "# Notas\n");
    fs.file("/cwd/README.md", "# hub\n\n- <notas.md>\n");
    fs.file("/cwd/docs/plans/001-plan-p.md", "# p\n\nVer <notas.md>.\n");
    fs.file("/cwd/docs/reports/001-report-r.md", "[y](<notas.md>)\n\n[n]: <notas.md>\n");
    fs.file("/cwd/docs/reports/notas.md", "# otra\n");
    const value = await tidyView(fs);
    expect(value.links_stale).toEqual([
      { file: "docs/plans/001-plan-p.md", from: "notas.md", to: "docs/001-notas.md" },
    ]);
    const applied = await applyHubTidy(fs, paths(), undefined);
    expect(applied.ok).toBe(true);
    expect(await fs.readText("/cwd/README.md")).toBe("# hub\n\n- <docs/001-notas.md>\n");
    // A link's `<…>` destination resolves from its document, never from the hub root.
    expect(await fs.readText("/cwd/docs/reports/001-report-r.md")).toBe(
      "[y](<002-notas.md>)\n\n[n]: <002-notas.md>\n",
    );
  });
});
