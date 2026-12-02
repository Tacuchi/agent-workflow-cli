// export-scripts consume los borradores de docs/scripts/pendientes/ y el SQL
// legado de la raíz, y los mueve al archivo/ del bundle en el mismo acto que lo
// publica; un bundle superado que ningún pase registra también se archiva.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ExportPrepared,
  type ExportSelection,
  prepareExport,
  validateExport,
} from "../../src/application/export-service.js";
import { PathsService } from "../../src/application/paths-service.js";
import { listGraduatedBundles } from "../../src/application/release-data/bundles.js";
import { publishArtifacts } from "../../src/application/semantic-operation/publish.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { MemFs } from "../helpers/mem-fs.js";

const DATE = "2026-07-29";
const SCRIPTS = "/cwd/docs/scripts";
const OLD = "002-export-scripts-2026-07-03";
const env = new FakeEnv("/home", "/cwd");
const paths = (): PathsService => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");

async function prepare(fs: MemFs, selection: ExportSelection = {}): Promise<ExportPrepared> {
  const result = await prepareExport(fs, env, paths(), "scripts", { date: DATE, ...selection });
  if (!result.ok) throw new Error(result.failure.message);
  return result.value;
}

interface Inventory {
  pending: Array<{ name: string; files: string[] }>;
  standalone_sql: Array<{ name: string }>;
  unregistered_bundles: string[];
  pass_book_unreadable?: string;
  archive_moves: Array<{ from: string; to: string; kind: string }>;
  bundle_origin: { bundles: Array<{ files: Array<{ path: string }> }> };
}
const inventoryOf = (prepared: ExportPrepared) =>
  prepared.request.inventory as unknown as Inventory;

function answer(
  prepared: ExportPrepared,
  readme = "# Bundle\n\nAplicar `01-ddl-tablas/01-t.sql`.\n",
  supersedes: string[] = [],
): string {
  const unit = prepared.unit;
  return JSON.stringify({
    version: 1,
    operation: "export-scripts",
    input_digest: prepared.request.input_digest,
    state: "proposed",
    scope: prepared.scope,
    decisions: { supersedes, requires: [] },
    artifacts: [
      { path: `${unit}/README.md`, content: readme },
      { path: `${unit}/rollback/00-global/00-ROLLBACK.sql`, content: "DROP TABLE t;\n" },
      { path: `${unit}/01-ddl-tablas/01-t.sql`, content: "CREATE TABLE t ();\n" },
      { path: `${unit}/rollback/01-ddl-tablas/01-t.rollback.sql`, content: "DROP TABLE t;\n" },
    ],
  });
}

function withDrafts(): MemFs {
  const fs = new MemFs();
  fs.file(`${SCRIPTS}/pendientes/plan-001/01-a.sql`, "CREATE TABLE a ();\n");
  fs.file(`${SCRIPTS}/pendientes/plan-001/sub/02-b.sql`, "CREATE TABLE b ();\n");
  fs.file(`${SCRIPTS}/pendientes/quick-fix/01-c.sql`, "ALTER TABLE a ADD c int;\n");
  fs.file(`${SCRIPTS}/legado.sql`, "DELETE FROM tmp;\n");
  return fs;
}

describe("el material de export-scripts: borradores, SQL legado y archivo/", () => {
  it("junta los borradores por trabajo y archiva cada uno conservando su carpeta", async () => {
    const prepared = await prepare(withDrafts());
    const inventory = inventoryOf(prepared);
    expect(inventory.pending.map((work) => work.name)).toEqual(["plan-001", "quick-fix"]);
    expect(inventory.standalone_sql.map((file) => file.name)).toEqual(["legado.sql"]);
    const archive = `${prepared.unit}/archivo`;
    expect(inventory.archive_moves).toEqual([
      {
        from: "docs/scripts/pendientes/plan-001/01-a.sql",
        to: `${archive}/plan-001/01-a.sql`,
        kind: "draft",
      },
      {
        from: "docs/scripts/pendientes/plan-001/sub/02-b.sql",
        to: `${archive}/plan-001/sub/02-b.sql`,
        kind: "draft",
      },
      {
        from: "docs/scripts/pendientes/quick-fix/01-c.sql",
        to: `${archive}/quick-fix/01-c.sql`,
        kind: "draft",
      },
      { from: "docs/scripts/legado.sql", to: `${archive}/legado.sql`, kind: "legacy-sql" },
    ]);
  });

  it("--exclude con el nombre de un trabajo lo deja en pendientes", async () => {
    const inventory = inventoryOf(await prepare(withDrafts(), { exclude: ["quick-fix"] }));
    expect(inventory.pending.map((work) => work.name)).toEqual(["plan-001"]);
    expect(inventory.archive_moves.map((move) => move.from)).not.toContain(
      "docs/scripts/pendientes/quick-fix/01-c.sql",
    );
  });

  it("el SQL de la raíz que un bundle ya registró con los mismos bytes no vuelve a entrar", async () => {
    const fs = withDrafts();
    const first = await prepare(fs);
    const digest = (
      first.bundleOrigin as { standalone_sql: Array<{ path: string; digest: string }> }
    ).standalone_sql[0]?.digest;
    fs.file(`${SCRIPTS}/${OLD}/01-ddl-tablas/01-x.sql`, "SELECT 1;\n");
    fs.file(
      `${SCRIPTS}/${OLD}/bundle.json`,
      JSON.stringify({
        supersedes: [],
        requires: [],
        origin: { standalone_sql: [{ path: "docs/scripts/legado.sql", digest }] },
      }),
    );
    expect(inventoryOf(await prepare(fs)).standalone_sql).toEqual([]);

    fs.file(`${SCRIPTS}/legado.sql`, "DELETE FROM tmp WHERE id = 1;\n");
    expect(inventoryOf(await prepare(fs)).standalone_sql.map((f) => f.name)).toEqual([
      "legado.sql",
    ]);
  });

  it("lo que registraba un bundle archivado dentro de otro sigue registrado", async () => {
    const fs = withDrafts();
    const first = await prepare(fs);
    const digest = (
      first.bundleOrigin as { standalone_sql: Array<{ path: string; digest: string }> }
    ).standalone_sql[0]?.digest;
    const NEW = "003-export-scripts-2026-07-10";
    fs.file(`${SCRIPTS}/${NEW}/01-ddl-tablas/01-y.sql`, "SELECT 2;\n");
    fs.file(
      `${SCRIPTS}/${NEW}/bundle.json`,
      JSON.stringify({ supersedes: [OLD], requires: [], origin: { standalone_sql: [] } }),
    );
    fs.file(`${SCRIPTS}/${NEW}/archivo/${OLD}/01-ddl-tablas/01-x.sql`, "SELECT 1;\n");
    fs.file(
      `${SCRIPTS}/${NEW}/archivo/${OLD}/bundle.json`,
      JSON.stringify({
        supersedes: [],
        requires: [],
        origin: { standalone_sql: [{ path: "docs/scripts/legado.sql", digest }] },
      }),
    );
    expect(inventoryOf(await prepare(fs)).standalone_sql).toEqual([]);
  });

  it("un manifiesto viejo, sin digests ni pendientes, se sigue leyendo", async () => {
    const fs = withDrafts();
    fs.file(`${SCRIPTS}/${OLD}/01-x.sql`, "SELECT 1;\n");
    fs.file(
      `${SCRIPTS}/${OLD}/bundle.json`,
      JSON.stringify({
        supersedes: [],
        requires: [],
        origin: { sessions: [], standalone_sql: [{ path: "docs/scripts/legado.sql" }] },
      }),
    );
    const [bundle] = await listGraduatedBundles(fs, "/cwd", paths());
    expect(bundle?.metadata).toBe("present");
    expect(bundle?.origin_registered).toEqual([]);
    expect(inventoryOf(await prepare(fs)).standalone_sql.map((f) => f.name)).toEqual([
      "legado.sql",
    ]);
  });

  it("archivo/ de un bundle no cuenta como forward ni entra como material", async () => {
    const fs = new MemFs();
    fs.file(`${SCRIPTS}/${OLD}/01-ddl-tablas/01-x.sql`, "SELECT 1;\n");
    fs.file(`${SCRIPTS}/${OLD}/archivo/plan-001/01-a.sql`, "CREATE TABLE a ();\n");
    const [bundle] = await listGraduatedBundles(fs, "/cwd", paths());
    expect(bundle?.forward_count).toBe(1);
    const files = inventoryOf(await prepare(fs)).bundle_origin.bundles.flatMap((b) =>
      b.files.map((file) => file.path),
    );
    expect(files).toEqual(["01-ddl-tablas/01-x.sql"]);
  });

  it.each([
    [
      "cita un archivo de archivo/",
      "Ver `archivo/plan-001/01-a.sql`.",
      "lo archivado no se aplica",
    ],
    ["recomienda */*.sql", "Aplicar `*/*.sql` en orden.", "también alcanza archivo/"],
  ])("la guía que %s se rechaza", async (_case, line, needle) => {
    const prepared = await prepare(withDrafts());
    const result = validateExport(answer(prepared, `# Bundle\n\n${line}\n`), prepared);
    if (result.ok) throw new Error("expected a rejection");
    expect(result.failure.message).toContain(needle);
  });

  it("la guía que recomienda 0*/*.sql pasa", async () => {
    const prepared = await prepare(withDrafts());
    const result = validateExport(answer(prepared, "# Bundle\n\nAplicar `0*/*.sql`.\n"), prepared);
    expect(result.ok, result.ok ? "" : result.failure.message).toBe(true);
  });
});

describe("un bundle superado se archiva solo si ningún pase lo registra", () => {
  function withOld(): MemFs {
    const fs = withDrafts();
    fs.file(`${SCRIPTS}/${OLD}/01-ddl-tablas/01-x.sql`, "SELECT 1;\n");
    return fs;
  }
  const linked = (fs: MemFs, extra = "") =>
    fs.file(
      "/cwd/.workflow/release-passes.jsonl",
      `${[
        {
          version: 1,
          at: DATE,
          event: "declared",
          pass: { version: "v1", sources: ["cli"], plans: [] },
        },
        {
          version: 1,
          at: DATE,
          event: "linked",
          pass_version: "v1",
          artifact: `docs/scripts/${OLD}`,
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n")}\n${extra}`,
    );
  const bundleMoves = (fs: MemFs) =>
    prepare(fs).then((prepared) => {
      const result = validateExport(answer(prepared, undefined, [OLD]), prepared);
      if (!result.ok) throw new Error(result.failure.message);
      return (result.value.preview.moves ?? []).filter((move) => move.kind === "bundle");
    });

  it("sin registro, superarlo lo mueve al archivo/ del nuevo", async () => {
    const fs = withOld();
    const prepared = await prepare(fs);
    expect(inventoryOf(prepared).unregistered_bundles).toEqual([OLD]);
    expect(await bundleMoves(fs)).toEqual([
      {
        from: `docs/scripts/${OLD}`,
        to: `${prepared.unit}/archivo/${OLD}`,
        kind: "bundle",
        registered: false,
      },
    ]);
  });

  it("un bundle enlazado a un pase se queda donde está", async () => {
    const fs = withOld();
    linked(fs);
    expect(inventoryOf(await prepare(fs)).unregistered_bundles).toEqual([]);
    expect(await bundleMoves(fs)).toEqual([]);
  });

  it("un libro de pases ilegible no archiva ningún bundle y lo avisa", async () => {
    const fs = withOld();
    linked(fs, "{no es json\n");
    const inventory = inventoryOf(await prepare(fs));
    expect(inventory.unregistered_bundles).toEqual([]);
    expect(inventory.pass_book_unreadable).toContain("ningún bundle superado se archiva");
    expect(await bundleMoves(fs)).toEqual([]);
  });

  it("las mudanzas entran en el digest de aprobación", async () => {
    const prepared = await prepare(withOld());
    const plain = validateExport(answer(prepared), prepared);
    const moving = validateExport(answer(prepared, undefined, [OLD]), prepared);
    if (!plain.ok || !moving.ok) throw new Error("expected both to validate");
    expect(moving.value.approval_digest).not.toBe(plain.value.approval_digest);
  });
});

describe("publicar y mudar es un solo acto", () => {
  it("si una mudanza falla a mitad, vuelve todo: escrituras y mudanzas", async () => {
    const fs = new MemFs();
    fs.file("/r/a.sql", "A");
    fs.file("/r/c.sql", "C");
    const result = await publishArtifacts(fs, "/r", [{ path: "out/README.md", content: "x" }], {
      moves: [
        { from: "a.sql", to: "out/archivo/a.sql" },
        { from: "falta.sql", to: "out/archivo/falta.sql" },
        { from: "c.sql", to: "out/archivo/c.sql" },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.code).toBe("PUBLISH_SOURCE_MISSING");
    expect(await fs.exists("/r/a.sql")).toBe(true);
    expect(await fs.exists("/r/c.sql")).toBe(true);
    expect(await fs.exists("/r/out/archivo/a.sql")).toBe(false);
    expect(await fs.exists("/r/out/README.md")).toBe(false);
  });

  it("dos mudanzas al mismo destino se rechazan antes de mover nada", async () => {
    const fs = new MemFs();
    fs.file("/r/a.sql", "A");
    fs.file("/r/b.sql", "B");
    const result = await publishArtifacts(fs, "/r", [], {
      moves: [
        { from: "a.sql", to: "out/x.sql" },
        { from: "b.sql", to: "out/x.sql" },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.code).toBe("PUBLISH_TARGET_EXISTS");
    expect(await fs.readText("/r/a.sql")).toBe("A");
    expect(await fs.readText("/r/b.sql")).toBe("B");
  });

  it("si el registro final falla, también vuelve todo y el error sube", async () => {
    const fs = new MemFs();
    fs.file("/r/a.sql", "A");
    await expect(
      publishArtifacts(fs, "/r", [{ path: "out/README.md", content: "x" }], {
        moves: [{ from: "a.sql", to: "out/archivo/a.sql" }],
        finish: async () => {
          throw new Error("registro caído");
        },
      }),
    ).rejects.toThrow("registro caído");
    expect(await fs.exists("/r/a.sql")).toBe(true);
    expect(await fs.exists("/r/out/archivo/a.sql")).toBe(false);
    expect(await fs.exists("/r/out/README.md")).toBe(false);
  });
});

describe("export-scripts apply en un hub real", () => {
  let hub: DocFlowHub;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(hub.root, path)), { recursive: true });
    writeFileSync(join(hub.root, path), text);
  };
  const ok = (result: { status: number | null; json: Record<string, unknown> }) => {
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    return dataOf(result.json);
  };
  beforeEach(() => {
    hub = docFlowHub();
    write("docs/scripts/pendientes/plan-001/01-a.sql", "CREATE TABLE a ();\n");
    write("docs/scripts/legado.sql", "DELETE FROM tmp;\n");
    hub.checkpoint("material");
  });
  afterEach(() => hub.dispose());

  it("mueve lo consumido a archivo/, vacía pendientes y el commit lleva origen y destino", () => {
    const flags = ["--date", DATE];
    const prepared = ok(hub.aw(["export-scripts", "prepare", ...flags]))
      .prepared as unknown as ExportPrepared;
    const raw = answer(prepared);
    const validated = ok(hub.aw(["export-scripts", "validate", ...flags], raw));
    const applied = ok(
      hub.aw(
        ["export-scripts", "apply", ...flags, "--approval", validated.approval_digest as string],
        raw,
      ),
    );
    const unit = prepared.unit;
    expect(readFileSync(join(hub.root, unit, "archivo/plan-001/01-a.sql"), "utf8")).toBe(
      "CREATE TABLE a ();\n",
    );
    expect(existsSync(join(hub.root, unit, "archivo/legado.sql"))).toBe(true);
    expect(existsSync(join(hub.root, "docs/scripts/legado.sql"))).toBe(false);
    expect(existsSync(join(hub.root, "docs/scripts/pendientes"))).toBe(false);

    const commit = JSON.stringify(applied);
    for (const path of [
      `${unit}/archivo/plan-001/01-a.sql`,
      `${unit}/archivo/legado.sql`,
      "docs/scripts/pendientes/plan-001/01-a.sql",
      "docs/scripts/legado.sql",
    ]) {
      expect(commit).toContain(path);
    }
    expect(commit).not.toMatch(/sesi[oó]n/i);
  });
});
