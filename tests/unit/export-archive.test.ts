// export-scripts consume los borradores de docs/scripts/pendientes/ y el SQL
// legado de la raíz: los borra en el mismo acto que publica el bundle y su
// bundle.json los registra con su digest. Un bundle superado se queda donde está,
// y el archivo/ de un bundle publicado hasta 34.0.1 se sigue leyendo.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ExportPrepared,
  type ExportSelection,
  bundleUnit,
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
const SLUG = "tablas-base";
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
  consumed: Array<{ path: string; kind: string }>;
  bundle_origin: { bundles: Array<{ files: Array<{ path: string }> }> };
}
const inventoryOf = (prepared: ExportPrepared) =>
  prepared.request.inventory as unknown as Inventory;

function answer(
  prepared: ExportPrepared,
  readme = "# Bundle\n\nAplicar `01-ddl-tablas/01-t.sql`.\n",
  supersedes: string[] = [],
): string {
  const unit = bundleUnit(prepared, SLUG);
  return JSON.stringify({
    version: 1,
    operation: "export-scripts",
    state: "proposed",
    scope: prepared.scope,
    slug: SLUG,
    decisions: { supersedes, requires: [] },
    artifacts: [
      { path: `${unit}/README.md`, content: readme },
      { path: `${unit}/rollback/00-ROLLBACK.sql`, content: "DROP TABLE t;\n" },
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

describe("el material de export-scripts: borradores y SQL legado", () => {
  it("junta los borradores por trabajo y declara cada archivo que publicar borra", async () => {
    const prepared = await prepare(withDrafts());
    const inventory = inventoryOf(prepared);
    expect(inventory.pending.map((work) => work.name)).toEqual(["plan-001", "quick-fix"]);
    expect(inventory.standalone_sql.map((file) => file.name)).toEqual(["legado.sql"]);
    expect(inventory.consumed).toEqual([
      { path: "docs/scripts/pendientes/plan-001/01-a.sql", kind: "draft" },
      { path: "docs/scripts/pendientes/plan-001/sub/02-b.sql", kind: "draft" },
      { path: "docs/scripts/pendientes/quick-fix/01-c.sql", kind: "draft" },
      { path: "docs/scripts/legado.sql", kind: "legacy-sql" },
    ]);
    const validated = validateExport(answer(prepared), prepared);
    if (!validated.ok) throw new Error(validated.failure.message);
    expect(validated.value.preview.removes).toEqual(inventory.consumed);
  });

  it("--exclude con el nombre de un trabajo lo deja en pendientes", async () => {
    const inventory = inventoryOf(await prepare(withDrafts(), { exclude: ["quick-fix"] }));
    expect(inventory.pending.map((work) => work.name)).toEqual(["plan-001"]);
    expect(inventory.consumed.map((file) => file.path)).not.toContain(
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
});

describe("un bundle superado se queda donde está", () => {
  it("superarlo lo declara en bundle.json y no mueve ni borra nada del superado", async () => {
    const fs = withDrafts();
    fs.file(`${SCRIPTS}/${OLD}/01-ddl-tablas/01-x.sql`, "SELECT 1;\n");
    const prepared = await prepare(fs);
    const result = validateExport(answer(prepared, undefined, [OLD]), prepared);
    if (!result.ok) throw new Error(result.failure.message);
    expect((result.value.preview.removes ?? []).map((file) => file.path)).not.toContain(
      `docs/scripts/${OLD}`,
    );
    expect(
      (result.value.preview.removes ?? []).some((file) =>
        file.path.startsWith(`docs/scripts/${OLD}`),
      ),
    ).toBe(false);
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

  it("apply escribe en una sola llamada: borra lo consumido, sin archivo/, y el commit lleva el bundle y los borrados", () => {
    const flags = ["--date", DATE];
    const prepared = ok(hub.aw(["export-scripts", "prepare", ...flags]))
      .prepared as unknown as ExportPrepared;
    const raw = answer(prepared);
    const result = hub.aw(["export-scripts", "apply"], raw);
    const applied = ok(result);
    expect(result.json.warnings ?? []).toEqual([]);
    const unit = bundleUnit(prepared, SLUG);
    expect(unit).toBe("docs/scripts/001-tablas-base");
    expect(existsSync(join(hub.root, unit, "archivo"))).toBe(false);
    expect(existsSync(join(hub.root, unit, ".aw-consumed"))).toBe(false);
    expect(existsSync(join(hub.root, "docs/scripts/legado.sql"))).toBe(false);
    expect(existsSync(join(hub.root, "docs/scripts/pendientes"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(hub.root, unit, "bundle.json"), "utf8"));
    expect(manifest.origin.pending).toMatchObject([
      { path: "docs/scripts/pendientes/plan-001/01-a.sql" },
    ]);
    expect(manifest.origin.standalone_sql).toMatchObject([{ path: "docs/scripts/legado.sql" }]);
    expect(applied.removed).toEqual([
      "docs/scripts/pendientes/plan-001/01-a.sql",
      "docs/scripts/legado.sql",
    ]);

    const commit = applied.next_commit as string;
    for (const path of [
      `${unit}/README.md`,
      `${unit}/bundle.json`,
      "docs/scripts/pendientes/plan-001/01-a.sql",
      "docs/scripts/legado.sql",
    ]) {
      expect(commit).toContain(path);
    }
    expect(commit).toContain("aw flow commit --source hub");
    expect(commit).not.toContain("archivo/");
    expect(commit).not.toMatch(/sesi[oó]n/i);
  });

  it("--dry-run muestra lo que escribiría y borraría, y no escribe nada", () => {
    const prepared = ok(hub.aw(["export-scripts", "prepare", "--date", DATE]))
      .prepared as unknown as ExportPrepared;
    const preview = ok(hub.aw(["export-scripts", "apply", "--dry-run"], answer(prepared)));
    expect(preview.dry_run).toBe(true);
    const unit = bundleUnit(prepared, SLUG);
    const shown = preview.preview as {
      destination: string;
      files: Array<{ path: string }>;
      removes: Array<{ path: string }>;
    };
    expect(shown.destination).toBe(unit);
    expect(shown.files.map((file) => file.path)).toContain(`${unit}/bundle.json`);
    expect(shown.removes.map((file) => file.path)).toEqual([
      "docs/scripts/pendientes/plan-001/01-a.sql",
      "docs/scripts/legado.sql",
    ]);
    expect(existsSync(join(hub.root, unit))).toBe(false);
    expect(existsSync(join(hub.root, "docs/scripts/legado.sql"))).toBe(true);
  });

  it("un --approval y un input_digest sobrantes se ignoran con aviso y el bundle se publica", () => {
    const prepared = ok(hub.aw(["export-scripts", "prepare", "--date", DATE]))
      .prepared as unknown as ExportPrepared;
    const raw = JSON.stringify({
      ...JSON.parse(answer(prepared)),
      input_digest: prepared.request.input_digest,
    });
    const result = hub.aw(["export-scripts", "apply", "--approval", "abc123"], raw);
    const applied = ok(result);
    expect((applied.written as string[]).length).toBeGreaterThan(0);
    expect(existsSync(join(hub.root, bundleUnit(prepared, SLUG), "bundle.json"))).toBe(true);
    const warnings = result.json.warnings as Array<{ code: string; message: string }>;
    expect(warnings.map((warning) => warning.code).sort()).toEqual([
      "FLAG_IGNORED",
      "INPUT_DIGEST_IGNORED",
    ]);
    expect(warnings.find((warning) => warning.code === "FLAG_IGNORED")?.message).toContain(
      "--approval",
    );
  });

  it("validate responde con su reemplazo y no ejecuta nada", () => {
    const prepared = ok(hub.aw(["export-scripts", "prepare", "--date", DATE]))
      .prepared as unknown as ExportPrepared;
    const result = hub.aw(["export-scripts", "validate"], answer(prepared));
    expect(result.status).toBe(1);
    const error = result.json.error as { code: string; message: string };
    expect(error.code).toBe("RENAMED");
    expect(error.message).toContain("export-scripts apply --dry-run");
    expect(existsSync(join(hub.root, bundleUnit(prepared, SLUG)))).toBe(false);
  });
});
