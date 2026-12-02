// `aw hub-tidy` ordena los documentos sueltos con aprobación (AC-07 a AC-11,
// AC-28): numera por primer commit, actualiza los enlaces vivos, lista los que
// no toca, archiva el SQL suelto y deja un commit que la frontera acepta.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyHubTidy,
  prepareHubTidy,
  validateHubTidy,
} from "../../src/application/hub-tidy-service.js";
import { PathsService } from "../../src/application/paths-service.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { MemFs } from "../helpers/mem-fs.js";

const SPEC =
  "---\nstatus: draft\n---\n# Spec 001 — x\n\nVer [notas](../notas.md) y `docs/notas.md`.\n";
const PLAN = "# Plan 001 — x\n\nBase: [notas](../notas.md).\n";

describe("aw hub-tidy sobre un hub real", () => {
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
  const prepare = () =>
    ok(hub.aw(["hub-tidy", "prepare"])).request as {
      input_digest: string;
      inventory: { items: Array<{ path: string; sql_destination?: string }> };
    };
  const answer = (digest: string, docs: Array<{ path: string; category: string; slug: string }>) =>
    JSON.stringify({
      version: 1,
      operation: "hub-tidy",
      input_digest: digest,
      state: "proposed",
      decisions: { docs },
    });

  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  it("un hub sin documentos sueltos responde con un inventario vacío", () => {
    expect(prepare().inventory.items).toEqual([]);
  });

  it("mueve y reenlaza lo aprobado; el plan no se toca y su enlace se lista", () => {
    write(
      "docs/notas.md",
      `# Notas\n\n${"Una línea de contenido que no cambia al mover el documento.\n".repeat(20)}\nVolver al [README](../README.md).\n`,
    );
    write("docs/specs/001-spec-x.md", SPEC);
    write("docs/plans/001-plan-x.md", PLAN);
    write("README.md", "# hub\n\n- [notas](docs/notas.md)\n");
    hub.checkpoint("material");

    const request = prepare();
    const raw = answer(request.input_digest, [
      { path: "docs/notas.md", category: "docs/reports", slug: "notas" },
    ]);
    const validated = ok(hub.aw(["hub-tidy", "validate"], raw));
    expect(hub.changed()).toEqual([]);
    const preview = validated.preview as {
      moves: Array<{ from: string; to: string; number: string }>;
      links_updated: Array<{ file: string }>;
      links_stale: Array<{ file: string; from: string }>;
    };
    expect(preview.moves).toEqual([
      expect.objectContaining({
        from: "docs/notas.md",
        to: "docs/reports/001-report-notas.md",
        number: "001",
      }),
    ]);
    expect(new Set(preview.links_updated.map((link) => link.file))).toEqual(
      new Set(["README.md", "docs/notas.md", "docs/specs/001-spec-x.md"]),
    );
    expect(preview.links_stale).toEqual([
      {
        file: "docs/plans/001-plan-x.md",
        from: "../notas.md",
        to: "../reports/001-report-notas.md",
      },
    ]);

    const applied = ok(
      hub.aw(["hub-tidy", "apply", "--approval", validated.approval_digest as string], raw),
    );
    expect(existsSync(join(hub.root, "docs/notas.md"))).toBe(false);
    expect(read("docs/reports/001-report-notas.md")).toContain("[README](../../README.md)");
    expect(read("docs/specs/001-spec-x.md")).toContain("[notas](../reports/001-report-notas.md)");
    expect(read("docs/specs/001-spec-x.md")).toContain("`docs/reports/001-report-notas.md`");
    expect(read("README.md")).toContain("(docs/reports/001-report-notas.md)");
    expect(read("docs/plans/001-plan-x.md")).toBe(PLAN);

    const commit = String(applied.next_commit);
    const paths = [...commit.matchAll(/--path (\S+)/g)].map((match) => match[1] as string);
    expect(paths).toContain("docs/notas.md");
    expect(paths).toContain("docs/reports/001-report-notas.md");
    const proposed = hub.aw([
      "flow",
      "propose-commit",
      "--source",
      "hub",
      "--message",
      "docs: orden",
      ...paths.flatMap((path) => ["--path", path]),
    ]);
    expect(proposed.status, JSON.stringify(proposed.json)).toBe(0);
    hub.git("add", "-A");
    expect(hub.git("status", "--porcelain")).toMatch(
      /R {2}docs\/notas\.md -> docs\/reports\/001-report-notas\.md/,
    );
  });

  it("el commit sugerido lleva el registro de publicaciones y deja el hub limpio", () => {
    write("docs/notas.md", "# Notas\n");
    hub.checkpoint("material");
    const request = prepare();
    const raw = answer(request.input_digest, [
      { path: "docs/notas.md", category: "docs/research", slug: "notas" },
    ]);
    const validated = ok(hub.aw(["hub-tidy", "validate"], raw));
    const applied = ok(
      hub.aw(["hub-tidy", "apply", "--approval", validated.approval_digest as string], raw),
    );
    const paths = [...String(applied.next_commit).matchAll(/--path (\S+)/g)].map(
      (match) => match[1] as string,
    );
    expect(paths).toContain(".workflow/publications.jsonl");
    const args = [
      "--source",
      "hub",
      "--message",
      "docs: orden",
      ...paths.flatMap((path) => ["--path", path]),
    ];
    const proposed = ok(hub.aw(["flow", "propose-commit", ...args]));
    ok(hub.aw(["flow", "commit", ...args, "--approval", proposed.approval as string]));
    expect(hub.changed()).toEqual([]);
  });

  it("numera en el orden del primer commit, después de lo publicado", () => {
    write("docs/reports/001-report-previo.md");
    const commitAt = (message: string, date: string) => {
      hub.git("add", "-A");
      hub.git("commit", "-q", "-m", message, "--date", date);
    };
    write("docs/reports/b.md");
    commitAt("b primero", "2026-01-01T10:00:00Z");
    write("docs/reports/a.md");
    commitAt("a después", "2026-02-01T10:00:00Z");
    write("docs/reports/c.md");
    const request = prepare();
    const validated = ok(
      hub.aw(
        ["hub-tidy", "validate"],
        answer(request.input_digest, [
          { path: "docs/reports/a.md", category: "docs/reports", slug: "a" },
          { path: "docs/reports/b.md", category: "docs/reports", slug: "b" },
          { path: "docs/reports/c.md", category: "docs/reports", slug: "c" },
        ]),
      ),
    );
    const moves = (validated.preview as { moves: Array<{ from: string; to: string }> }).moves;
    expect(moves.map((move) => [move.from, move.to])).toEqual([
      ["docs/reports/b.md", "docs/reports/002-report-b.md"],
      ["docs/reports/a.md", "docs/reports/003-report-a.md"],
      ["docs/reports/c.md", "docs/reports/004-report-c.md"],
    ]);
  });

  it("el SQL suelto va al archivo/ del bundle que lo registra, o a pendientes si cambió", () => {
    const bundle = "docs/scripts/001-export-scripts-2026-07-29";
    write(`${bundle}/01-ddl-tablas/01-t.sql`, "CREATE TABLE t ();\n");
    write("docs/scripts/igual.sql", "SELECT 1;\n");
    write("docs/scripts/editado.sql", "SELECT 2;\n");
    const digest = `sha256:${createHash("sha256").update("SELECT 1;\n").digest("hex")}`;
    const old = `sha256:${createHash("sha256").update("SELECT 0;\n").digest("hex")}`;
    write(
      `${bundle}/bundle.json`,
      JSON.stringify({
        supersedes: [],
        requires: [],
        origin: {
          standalone_sql: [
            { path: "docs/scripts/igual.sql", digest },
            { path: "docs/scripts/editado.sql", digest: old },
          ],
        },
      }),
    );
    hub.checkpoint("bundle");
    const items = prepare().inventory.items;
    expect(items).toContainEqual(
      expect.objectContaining({
        path: "docs/scripts/igual.sql",
        sql_destination: `${bundle}/archivo/igual.sql`,
      }),
    );
    expect(items).toContainEqual(
      expect.objectContaining({
        path: "docs/scripts/editado.sql",
        sql_destination: "docs/scripts/pendientes/sueltos/editado.sql",
      }),
    );
    const before = read(`${bundle}/01-ddl-tablas/01-t.sql`);
    const request = prepare();
    const raw = answer(request.input_digest, []);
    const validated = ok(hub.aw(["hub-tidy", "validate"], raw));
    ok(hub.aw(["hub-tidy", "apply", "--approval", validated.approval_digest as string], raw));
    expect(existsSync(join(hub.root, `${bundle}/archivo/igual.sql`))).toBe(true);
    expect(existsSync(join(hub.root, "docs/scripts/pendientes/sueltos/editado.sql"))).toBe(true);
    expect(read(`${bundle}/01-ddl-tablas/01-t.sql`)).toBe(before);
  });

  it("una carpeta declarada libre no se ofrece", () => {
    write("docs/varios/a.md");
    write(".workflow/skills.toml", '[docs]\nlibres = ["docs/varios"]\n');
    expect(prepare().inventory.items).toEqual([]);
  });

  it("un digest vencido no escribe nada", () => {
    write("docs/notas.md");
    hub.checkpoint("material");
    const request = prepare();
    const raw = answer(request.input_digest, [
      { path: "docs/notas.md", category: "docs/reports", slug: "notas" },
    ]);
    const validated = ok(hub.aw(["hub-tidy", "validate"], raw));
    write("docs/notas.md", "cambiado\n");
    const stale = hub.aw(
      ["hub-tidy", "apply", "--approval", validated.approval_digest as string],
      raw,
    );
    expect(stale.status).toBe(1);
    expect(existsSync(join(hub.root, "docs/notas.md"))).toBe(true);
    expect(existsSync(join(hub.root, "docs/reports"))).toBe(false);
  });

  it("rechaza una categoría que no es de entregables y un slug inválido", () => {
    write("docs/notas.md");
    const request = prepare();
    for (const [category, slug, needle] of [
      ["docs/specs", "x", "no es una categoría"],
      ["docs/reports", "Mal Slug", "minúsculas"],
    ]) {
      const result = hub.aw(
        ["hub-tidy", "validate"],
        answer(request.input_digest, [{ path: "docs/notas.md", category, slug }] as never),
      );
      expect(result.status).toBe(1);
      expect(JSON.stringify(result.json)).toContain(needle);
    }
  });
});

describe("hub-tidy apply es todo o nada", () => {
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
    const prepared = await prepareHubTidy(fs, paths, undefined);
    if (!prepared.ok) throw new Error(prepared.failure.message);
    const raw = JSON.stringify({
      version: 1,
      operation: "hub-tidy",
      input_digest: prepared.value.request.input_digest,
      state: "proposed",
      decisions: {
        docs: [
          { path: "docs/a.md", category: "docs/reports", slug: "a" },
          { path: "docs/b.md", category: "docs/reports", slug: "b" },
        ],
      },
    });
    const validated = await validateHubTidy(fs, paths, raw, prepared.value);
    if (!validated.ok) throw new Error(validated.failure.message);
    const applied = await applyHubTidy(fs, paths, {
      raw,
      prepared: prepared.value,
      approval: validated.value.approval_digest,
    });
    expect(applied.ok).toBe(false);
    expect(await fs.exists("/cwd/docs/a.md")).toBe(true);
    expect(await fs.exists("/cwd/docs/b.md")).toBe(true);
    expect(await fs.exists("/cwd/docs/reports/001-report-a.md")).toBe(false);
    expect(await fs.readText("/cwd/README.md")).toBe("[a](docs/a.md) [b](docs/b.md)\n");
  });
});

describe("hub-tidy · regresiones de la revisión", () => {
  const paths = () => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
  async function plan(fs: MemFs, docs: Array<{ path: string; category: string; slug: string }>) {
    const prepared = await prepareHubTidy(fs, paths(), undefined);
    if (!prepared.ok) throw new Error(prepared.failure.message);
    const raw = JSON.stringify({
      version: 1,
      operation: "hub-tidy",
      input_digest: prepared.value.request.input_digest,
      state: "proposed",
      decisions: { docs },
    });
    const validated = await validateHubTidy(fs, paths(), raw, prepared.value);
    if (!validated.ok) throw new Error(validated.failure.message);
    return { prepared: prepared.value, raw, validated: validated.value };
  }

  it("dos SQL sueltos con el mismo nombre no se pisan", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/scripts/foo.sql", "-- ROOT\n");
    fs.file("/cwd/docs/scripts/pendientes/foo.sql", "-- PENDIENTES\n");
    const { prepared, raw, validated } = await plan(fs, []);
    const targets = validated.preview.moves.map((move) => move.to).sort();
    expect(targets).toEqual([
      "docs/scripts/pendientes/sueltos/foo-2.sql",
      "docs/scripts/pendientes/sueltos/foo.sql",
    ]);
    const applied = await applyHubTidy(fs, paths(), {
      raw,
      prepared,
      approval: validated.approval_digest,
    });
    expect(applied.ok).toBe(true);
    const contents = await Promise.all(targets.map((t) => fs.readText(`/cwd/${t}`)));
    expect(contents.sort()).toEqual(["-- PENDIENTES\n", "-- ROOT\n"]);
  });

  it("una carpeta suelta de docs/scripts pasa a ser un trabajo de pendientes", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/scripts/Hot_Fix/01-a.sql", "SELECT 1;\n");
    const { validated } = await plan(fs, []);
    expect(validated.preview.moves).toEqual([
      expect.objectContaining({
        from: "docs/scripts/Hot_Fix",
        to: "docs/scripts/pendientes/hot-fix",
        kind: "dir",
      }),
    ]);
  });

  it("actualiza enlaces de referencia, con título y entre <…>", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/notas.md", "# Notas\n\n[a]: specs/001-spec-a.md\n");
    fs.file("/cwd/docs/specs/001-spec-a.md", "# a\n");
    fs.file(
      "/cwd/docs/reports/001-report-r.md",
      '[n]: ../notas.md\n\n[x](../notas.md "título") y [y](<../notas.md>)\n',
    );
    const { validated } = await plan(fs, [
      { path: "docs/notas.md", category: "docs/research", slug: "notas" },
    ]);
    const edits = validated.preview.links_updated.map((link) => `${link.file}:${link.to}`);
    expect(edits).toEqual(
      expect.arrayContaining([
        "docs/notas.md:../specs/001-spec-a.md",
        "docs/reports/001-report-r.md:../research/001-research-notas.md",
      ]),
    );
    expect(
      validated.preview.links_updated.filter(
        (link) => link.file === "docs/reports/001-report-r.md",
      ),
    ).toHaveLength(3);
  });

  it("una ruta suelta entre <…> se reescribe en un documento vivo y se lista en uno que no", async () => {
    const fs = new MemFs();
    fs.file("/cwd/notas.md", "# Notas\n");
    fs.file("/cwd/README.md", "# hub\n\n- <notas.md>\n");
    fs.file("/cwd/docs/plans/001-plan-p.md", "# p\n\nVer <notas.md>.\n");
    fs.file("/cwd/docs/reports/001-report-r.md", "[y](<notas.md>)\n\n[n]: <notas.md>\n");
    fs.file("/cwd/docs/reports/notas.md", "# otra\n");
    const { prepared, raw, validated } = await plan(fs, [
      { path: "notas.md", category: "docs/research", slug: "notas" },
      { path: "docs/reports/notas.md", category: "docs/reports", slug: "otra" },
    ]);
    expect(validated.preview.links_stale).toEqual([
      {
        file: "docs/plans/001-plan-p.md",
        from: "notas.md",
        to: "docs/research/001-research-notas.md",
      },
    ]);
    const applied = await applyHubTidy(fs, paths(), {
      raw,
      prepared,
      approval: validated.approval_digest,
    });
    expect(applied.ok).toBe(true);
    expect(await fs.readText("/cwd/README.md")).toBe(
      "# hub\n\n- <docs/research/001-research-notas.md>\n",
    );
    // A link's `<…>` destination resolves from its document, never from the hub root.
    expect(await fs.readText("/cwd/docs/reports/001-report-r.md")).toBe(
      "[y](<002-report-otra.md>)\n\n[n]: <002-report-otra.md>\n",
    );
  });

  it("un documento con número en su categoría lo conserva", async () => {
    const fs = new MemFs();
    fs.file("/cwd/docs/reports/012-informe-cierre.md", "# cierre\n");
    fs.file("/cwd/docs/reports/015-report-otro.md", "# otro\n");
    const { validated } = await plan(fs, [
      { path: "docs/reports/012-informe-cierre.md", category: "docs/reports", slug: "cierre" },
    ]);
    expect(validated.preview.moves.map((move) => move.to)).toEqual([
      "docs/reports/012-report-cierre.md",
    ]);
  });

  it("con el canon reubicado, los enlaces de la categoría movida se actualizan", async () => {
    const fs = new MemFs();
    fs.file("/cwd/.workflow/skills.toml", '[docs]\nmanuals = "docs/guias"\n');
    fs.file("/cwd/docs/notas.md", "# notas\n");
    fs.file("/cwd/docs/guias/001-manual-x.md", "[n](../notas.md)\n");
    const { validated } = await plan(fs, [
      { path: "docs/notas.md", category: "docs/guias", slug: "notas" },
    ]);
    expect(validated.preview.moves.map((move) => move.to)).toEqual([
      "docs/guias/002-manual-notas.md",
    ]);
    expect(validated.preview.links_updated).toEqual([
      { file: "docs/guias/001-manual-x.md", from: "../notas.md", to: "002-manual-notas.md" },
    ]);
    expect(validated.preview.links_stale).toEqual([]);
  });
});
