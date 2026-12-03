// Un bundle nuevo de export-scripts numera sus carpetas en orden de aplicación,
// espeja esa numeración en rollback/, se nombra NNN-<slug> y borra lo que
// consume. Mientras ningún pase lo registre como aplicado se corrige en su sitio
// y `export-scripts check` lo revalida; aplicado, orienta hacia un bundle nuevo.

import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ExportPrepared,
  applyExport,
  bundleUnit,
  checkBundle,
  prepareExport,
  validateExport,
} from "../../src/application/export-service.js";
import { PathsService } from "../../src/application/paths-service.js";
import { exportScriptsCommand } from "../../src/cli/commands/export.js";
import { commandHelpText } from "../../src/cli/help-groups.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { MemFs } from "../helpers/mem-fs.js";

const env = new FakeEnv("/home", "/cwd");
const paths = (): PathsService => new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
const DATE = "2026-07-29";
const SCRIPTS = "/cwd/docs/scripts";
const SLUG = "alta-clientes";
const BUNDLE = `docs/scripts/001-${SLUG}`;

const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

function withDrafts(): MemFs {
  const fs = new MemFs();
  fs.file(`${SCRIPTS}/pendientes/plan-007/01-tabla.sql`, "CREATE TABLE cliente (id int);\n");
  fs.file(`${SCRIPTS}/pendientes/plan-007/02-datos.sql`, "INSERT INTO cliente VALUES (1);\n");
  return fs;
}

async function prepare(fs: MemFs): Promise<ExportPrepared> {
  const result = await prepareExport(fs, env, paths(), "scripts", { date: DATE });
  if (!result.ok) throw new Error(result.failure.message);
  return result.value;
}

/** A bundle with tables and inserts: two categories, so `01-` and `02-`. */
function twoCategories(unit: string): Array<[string, string]> {
  return [
    [`${unit}/README.md`, "# Alta de clientes\n\nAplicar `0*/*.sql` en orden.\n"],
    [`${unit}/rollback/00-ROLLBACK.sql`, "DROP TABLE cliente;\n"],
    [`${unit}/01-ddl-tablas/01-cliente.sql`, "CREATE TABLE cliente (id int);\n"],
    [`${unit}/rollback/01-ddl-tablas/01-cliente.rollback.sql`, "DROP TABLE cliente;\n"],
    [`${unit}/02-inserts/01-clientes.sql`, "INSERT INTO cliente VALUES (1);\n"],
    [`${unit}/rollback/02-inserts/01-clientes.rollback.sql`, "DELETE FROM cliente;\n"],
  ];
}

function answer(
  prepared: ExportPrepared,
  files: Array<[string, string]>,
  over: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    version: 1,
    operation: "export-scripts",
    input_digest: prepared.request.input_digest,
    state: "proposed",
    scope: prepared.scope,
    slug: SLUG,
    decisions: { supersedes: [], requires: [] },
    artifacts: files.map(([path, content]) => ({ path, content })),
    ...over,
  });
}

async function publish(fs: MemFs): Promise<void> {
  const prepared = await prepare(fs);
  const raw = answer(prepared, twoCategories(bundleUnit(prepared, SLUG)));
  const validated = validateExport(raw, prepared);
  if (!validated.ok) throw new Error(validated.failure.message);
  const applied = await applyExport(fs, env, paths(), {
    raw,
    prepared,
    approval: validated.value.approval_digest,
  });
  if (!applied.ok) throw new Error(applied.failure.message);
}

/** Every file under the hub with its text: what "nothing else changed" compares. */
async function snapshot(fs: MemFs, under = "/cwd"): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!(await fs.exists(under))) return out;
  for (const entry of await fs.list(under)) {
    if (entry.type === "dir") for (const pair of await snapshot(fs, entry.path)) out.set(...pair);
    else out.set(entry.path, await fs.readText(entry.path));
  }
  return out;
}

function book(fs: MemFs, rows: unknown[], extra = ""): void {
  fs.file(
    "/cwd/.workflow/release-passes.jsonl",
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n${extra}`,
  );
}

const declared = {
  version: 1,
  at: "2026-08-01T10:00:00.000Z",
  event: "declared",
  pass: { version: "v1", sources: ["cli"], plans: [] },
};
const linked = (artifact: string) => ({
  version: 1,
  at: "2026-08-01T11:00:00.000Z",
  event: "linked",
  pass_version: "v1",
  artifact,
});
const applied = (environment: string) => ({
  version: 1,
  at: "2026-08-02T09:00:00.000Z",
  event: "applied",
  pass_version: "v1",
  application: { environment, detail: "corrido por el DBA", at: "2026-08-02" },
});

describe("un bundle nuevo: carpetas en orden de aplicación, rollback espejo y nombre con slug", () => {
  it("con dos categorías publica 01-/02- también en rollback/, borra lo consumido y lo registra", async () => {
    const fs = withDrafts();
    await publish(fs);

    const files = [...(await snapshot(fs, `/cwd/${BUNDLE}`)).keys()].map((path) =>
      path.slice(`/cwd/${BUNDLE}/`.length),
    );
    expect(files.sort()).toEqual([
      "01-ddl-tablas/01-cliente.sql",
      "02-inserts/01-clientes.sql",
      "README.md",
      "bundle.json",
      "rollback/00-ROLLBACK.sql",
      "rollback/01-ddl-tablas/01-cliente.rollback.sql",
      "rollback/02-inserts/01-clientes.rollback.sql",
    ]);
    // What it consumed left pendientes/, and nothing was archived anywhere.
    expect(await fs.exists(`${SCRIPTS}/pendientes`)).toBe(false);
    expect([...(await snapshot(fs)).keys()].some((path) => path.includes("/archivo/"))).toBe(false);
    // Only the bundle remains: the reserved folder went with its marker.
    expect((await fs.list(SCRIPTS)).map((entry) => entry.name)).toEqual([`001-${SLUG}`]);

    const manifest = JSON.parse(await fs.readText(`/cwd/${BUNDLE}/bundle.json`));
    expect(manifest.origin.pending).toEqual([
      {
        path: "docs/scripts/pendientes/plan-007/01-tabla.sql",
        digest: sha256("CREATE TABLE cliente (id int);\n"),
      },
      {
        path: "docs/scripts/pendientes/plan-007/02-datos.sql",
        digest: sha256("INSERT INTO cliente VALUES (1);\n"),
      },
    ]);
    expect(manifest.files).toContainEqual({
      path: "02-inserts/01-clientes.sql",
      digest: sha256("INSERT INTO cliente VALUES (1);\n"),
    });
  });

  it("rechaza la numeración fija, el rollback global de antes y una carpeta repetida", async () => {
    const prepared = await prepare(withDrafts());
    const unit = bundleUnit(prepared, SLUG);
    const fixed = twoCategories(unit).map(
      ([path, content]) => [path.replace("02-inserts", "04-inserts"), content] as [string, string],
    );
    const gap = validateExport(answer(prepared, fixed), prepared);
    if (gap.ok) throw new Error("expected a gap to be rejected");
    expect(gap.failure.message).toContain("son 01-ddl-tablas, 02-inserts");

    const oldGlobal = twoCategories(unit).map(
      ([path, content]) =>
        [
          path.replace("rollback/00-ROLLBACK.sql", "rollback/00-global/00-ROLLBACK.sql"),
          content,
        ] as [string, string],
    );
    const global = validateExport(answer(prepared, oldGlobal), prepared);
    if (global.ok) throw new Error("expected the old global rollback to be rejected");
    expect(global.failure.message).toContain("falta 'rollback/00-ROLLBACK.sql'");
  });

  it("el slug es de la respuesta: falta, forma inválida o un path con otro nombre se rechazan", async () => {
    const prepared = await prepare(withDrafts());
    const files = twoCategories(bundleUnit(prepared, SLUG));
    for (const slug of [undefined, "Alta Clientes", "alta_clientes"]) {
      const result = validateExport(answer(prepared, files, { slug }), prepared);
      if (result.ok) throw new Error(`expected slug ${String(slug)} to be rejected`);
      expect(result.failure.code).toBe("EXPORT_SLUG_INVALID");
      expect(result.failure.action).toContain("slug");
    }
    const elsewhere = validateExport(answer(prepared, files, { slug: "otro-nombre" }), prepared);
    if (elsewhere.ok) throw new Error("expected paths outside the named bundle to be rejected");
    expect(elsewhere.failure.message).toContain("001-otro-nombre/");
  });
});

describe("export-scripts check: corregir en su sitio mientras nada lo registre aplicado", () => {
  it("recién publicado, bundle.json ya refleja sus archivos", async () => {
    const fs = withDrafts();
    await publish(fs);
    const result = await checkBundle(fs, paths(), "001");
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value).toMatchObject({
      bundle: BUNDLE,
      generation: "current",
      problems: [],
      manifest: "current",
    });
  });

  it("un script corregido en su sitio: mismo bundle, bundle.json actualizado y nada creado ni archivado", async () => {
    const fs = withDrafts();
    await publish(fs);
    const corrected = "INSERT INTO cliente VALUES (1), (2);\n";
    fs.file(`/cwd/${BUNDLE}/02-inserts/01-clientes.sql`, corrected);
    const before = await snapshot(fs);

    const result = await checkBundle(fs, paths(), BUNDLE);
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.manifest).toBe("updated");
    expect(result.value.bundle).toBe(BUNDLE);

    const after = await snapshot(fs);
    // The only change in the whole hub is the manifest.
    const changed = [...after.keys()].filter((path) => after.get(path) !== before.get(path));
    expect(changed).toEqual([`/cwd/${BUNDLE}/bundle.json`]);
    expect([...before.keys()].filter((path) => !after.has(path))).toEqual([]);
    const manifest = JSON.parse(after.get(`/cwd/${BUNDLE}/bundle.json`) ?? "{}");
    expect(manifest.files).toContainEqual({
      path: "02-inserts/01-clientes.sql",
      digest: sha256(corrected),
    });
    // What it consumed is still recorded as it was.
    expect(manifest.origin.pending).toHaveLength(2);
  });

  it("un pase que sólo lo enlazó, sin aplicarlo, todavía deja corregirlo", async () => {
    const fs = withDrafts();
    await publish(fs);
    book(fs, [declared, linked(BUNDLE)]);
    fs.file(`/cwd/${BUNDLE}/README.md`, "# Alta de clientes\n\nRevisado.\n");
    const result = await checkBundle(fs, paths(), "001");
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.applied_in).toEqual([]);
    expect(result.value.manifest).toBe("updated");
  });

  it("aplicado en un entorno: lo nombra y no escribe nada", async () => {
    const fs = withDrafts();
    await publish(fs);
    book(fs, [declared, linked(BUNDLE), applied("certificación")]);
    fs.file(`/cwd/${BUNDLE}/02-inserts/01-clientes.sql`, "INSERT INTO cliente VALUES (9);\n");
    const before = await snapshot(fs);

    const result = await checkBundle(fs, paths(), "001");
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.applied_in).toEqual(["certificación"]);
    expect(result.value.manifest).toBe("kept");
    expect(await snapshot(fs)).toEqual(before);
  });

  it("un libro de pases ilegible cuenta como aplicado: no reescribe bundle.json", async () => {
    const fs = withDrafts();
    await publish(fs);
    book(fs, [declared], "{no es json\n");
    fs.file(`/cwd/${BUNDLE}/02-inserts/01-clientes.sql`, "INSERT INTO cliente VALUES (9);\n");
    const before = await snapshot(fs);

    const result = await checkBundle(fs, paths(), BUNDLE);
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.book_unreadable).toBe(true);
    expect(result.value.manifest).toBe("kept");
    expect(await snapshot(fs)).toEqual(before);
  });

  it("una forma rota se reporta entera y no escribe nada", async () => {
    const fs = withDrafts();
    await publish(fs);
    await fs.remove(`/cwd/${BUNDLE}/rollback/02-inserts/01-clientes.rollback.sql`);
    fs.file(`/cwd/${BUNDLE}/02-inserts/03-mas.sql`, "INSERT INTO cliente VALUES (3);\n");
    const before = await snapshot(fs);

    const result = await checkBundle(fs, paths(), "001");
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.manifest).toBe("kept");
    expect(result.value.problems.join("\n")).toContain(
      "falta 'rollback/02-inserts/01-clientes.rollback.sql'",
    );
    expect(result.value.problems.join("\n")).toContain("no continua desde 01 en 02-inserts");
    expect(await snapshot(fs)).toEqual(before);
  });

  it("un bundle que no existe es un error de uso que lista los que hay", async () => {
    const fs = withDrafts();
    await publish(fs);
    const result = await checkBundle(fs, paths(), "007");
    if (result.ok) throw new Error("expected an unknown bundle to fail");
    expect(result.failure.code).toBe("EXPORT_BUNDLE_NOT_FOUND");
    expect(result.failure.action).toContain(`001-${SLUG}`);
  });
});

describe("export-scripts check acepta un bundle publicado con 34.0.1", () => {
  const LEGACY = "docs/scripts/003-export-scripts-2026-07-10";

  function legacyBundle(): MemFs {
    const fs = new MemFs();
    const root = `/cwd/${LEGACY}`;
    fs.file(`${root}/README.md`, "# Bundle\n\nAplicar `01-ddl-tablas/01-t.sql` y luego inserts.\n");
    fs.file(`${root}/rollback/00-global/00-ROLLBACK.sql`, "DROP TABLE t;\n");
    fs.file(`${root}/01-ddl-tablas/01-t.sql`, "CREATE TABLE t (id int);\n");
    fs.file(`${root}/rollback/01-ddl-tablas/01-t.rollback.sql`, "DROP TABLE t;\n");
    fs.file(`${root}/04-inserts/01-d.sql`, "INSERT INTO t VALUES (1);\n");
    fs.file(`${root}/rollback/04-inserts/01-d.rollback.sql`, "DELETE FROM t;\n");
    fs.file(`${root}/archivo/plan-001/01-a.sql`, "CREATE TABLE t ();\n");
    fs.file(
      `${root}/bundle.json`,
      `${JSON.stringify(
        {
          version: 1,
          supersedes: [],
          requires: [],
          origin: {
            pending: [
              {
                path: "docs/scripts/pendientes/plan-001/01-a.sql",
                archived: `${LEGACY}/archivo/plan-001/01-a.sql`,
                digest: sha256("CREATE TABLE t ();\n"),
              },
            ],
            standalone_sql: [],
            bundles: [],
          },
        },
        null,
        2,
      )}\n`,
    );
    return fs;
  }

  it("pasa sin cambios en sus scripts; sólo bundle.json suma los digests de sus archivos", async () => {
    const fs = legacyBundle();
    const before = await snapshot(fs);
    const result = await checkBundle(fs, paths(), LEGACY);
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value).toMatchObject({ generation: "legacy", problems: [], manifest: "updated" });

    const after = await snapshot(fs);
    for (const [path, bytes] of before) {
      if (!path.endsWith("/bundle.json")) expect(after.get(path), path).toBe(bytes);
    }
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    const manifest = JSON.parse(after.get(`/cwd/${LEGACY}/bundle.json`) ?? "{}");
    // archivo/ is not part of the bundle; the old origin is kept as it was.
    expect(manifest.files.map((file: { path: string }) => file.path)).not.toContain(
      "archivo/plan-001/01-a.sql",
    );
    expect(manifest.origin.pending[0].archived).toBe(`${LEGACY}/archivo/plan-001/01-a.sql`);
  });

  it("la numeración fija de 34.0.1 se revalida como tal: un número cambiado es un problema", async () => {
    const fs = legacyBundle();
    const root = `/cwd/${LEGACY}`;
    await fs.remove(`${root}/04-inserts/01-d.sql`);
    fs.file(`${root}/02-inserts/01-d.sql`, "INSERT INTO t VALUES (1);\n");
    const result = await checkBundle(fs, paths(), "003");
    if (!result.ok) throw new Error(result.failure.message);
    expect(result.value.problems.join("\n")).toContain("02-inserts/01-d.sql");
    expect(result.value.manifest).toBe("kept");
  });
});

describe("export-scripts check en la ayuda del comando", () => {
  it("la ayuda publica check con su argumento", () => {
    const help = commandHelpText(exportScriptsCommand, "check");
    expect(help).toContain("aw export-scripts check <bundle>");
    expect(commandHelpText(exportScriptsCommand)).toContain("check");
  });
});

describe("aw export-scripts check en un hub real", () => {
  let hub: DocFlowHub;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(hub.root, path)), { recursive: true });
    writeFileSync(join(hub.root, path), text);
  };
  beforeEach(() => {
    hub = docFlowHub();
    write("docs/scripts/pendientes/plan-007/01-tabla.sql", "CREATE TABLE cliente (id int);\n");
    hub.checkpoint("material");
    const prepared = dataOf(hub.aw(["export-scripts", "prepare", "--date", DATE]).json)
      .prepared as unknown as ExportPrepared;
    const raw = answer(prepared, twoCategories(bundleUnit(prepared, SLUG)));
    const validated = dataOf(hub.aw(["export-scripts", "validate"], raw).json);
    const published = hub.aw(
      ["export-scripts", "apply", "--approval", validated.approval_digest as string],
      raw,
    );
    expect(published.status, JSON.stringify(published.json)).toBe(0);
  });
  afterEach(() => hub.dispose());

  it("corregido en su sitio responde 0 y actualiza bundle.json; roto responde 1 y no escribe", () => {
    write(`${BUNDLE}/02-inserts/01-clientes.sql`, "INSERT INTO cliente VALUES (2);\n");
    const fixed = hub.aw(["export-scripts", "check", "001"]);
    expect(fixed.status, JSON.stringify(fixed.json)).toBe(0);
    expect(dataOf(fixed.json)).toMatchObject({
      stage: "check",
      bundle: BUNDLE,
      manifest: "updated",
    });

    rmSync(join(hub.root, BUNDLE, "rollback/00-ROLLBACK.sql"));
    const broken = hub.aw(["export-scripts", "check", BUNDLE]);
    expect(broken.status).toBe(1);
    expect((broken.json.error as { code: string }).code).toBe("EXPORT_BUNDLE_SHAPE_INVALID");
    expect(dataOf(broken.json).action).toContain(`aw export-scripts check ${BUNDLE}`);
  });

  it("aplicado en un entorno lo nombra y sugiere un bundle nuevo, sin escribir", () => {
    write(
      ".workflow/release-passes.jsonl",
      `${[declared, linked(BUNDLE), applied("producción")].map((row) => JSON.stringify(row)).join("\n")}\n`,
    );
    write(`${BUNDLE}/02-inserts/01-clientes.sql`, "INSERT INTO cliente VALUES (2);\n");
    const result = hub.aw(["export-scripts", "check", "001"]);
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    const data = dataOf(result.json);
    expect(data).toMatchObject({ applied_in: ["producción"], manifest: "kept" });
    expect(data.action).toContain("producción");
    expect(data.action).toContain("bundle nuevo");
  });

  it("sin bundle es un error de uso", () => {
    const result = hub.aw(["export-scripts", "check"]);
    expect(result.status).toBe(1);
    expect((result.json.error as { code: string }).code).toBe("ARGS_INVALID");
  });
});
