import { describe, expect, it } from "vitest";
import { PathsService } from "../../src/application/paths-service.js";
import {
  listGraduatedBundles,
  listStandaloneSql,
  runReleaseData,
} from "../../src/application/release-data-service.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { MemFs as FakeFs } from "../helpers/mem-fs.js";

const ns = normalizeNamespace("workflow");
const paths = new PathsService(ns, "/home/u", "/cwd");
describe("listGraduatedBundles + listStandaloneSql (F7)", () => {
  const scripts = "/cwd/docs/scripts";

  function scriptsFs(): FakeFs {
    const modern = `${scripts}/002-export-scripts-2026-07-03`;
    const legacy = `${scripts}/001-session003-fix-indices`;
    return new FakeFs({ lenient: true })
      .file(`${modern}/01-alter.sql`, "ALTER TABLE t ADD c int;")
      .file(`${modern}/00-ROLLBACK.sql`, "ALTER TABLE t DROP COLUMN c;")
      .file(`${legacy}/01-fix.sql`, "CREATE INDEX ix ON t(c);")
      .file(`${legacy}/01-fix.rollback.sql`, "DROP INDEX ix;")
      .file(`${scripts}/suelto-limpieza.sql`, "DELETE FROM tmp;")
      .file(`${scripts}/suelto-limpieza-rollback.sql`, "-- restore tmp")
      .file(`${scripts}/notas.md`, "# no sql")
      .dir(`${scripts}/cualquier-otra-carpeta`);
  }

  it("reconoce el naming moderno NNN-export-scripts-YYYY-MM-DD y el legacy NNN-sessionNNN-slug", async () => {
    const bundles = await listGraduatedBundles(scriptsFs(), "/cwd", paths);
    expect(bundles).toHaveLength(2);
    const legacy = bundles.find((b) => b.kind === "legacy");
    const modern = bundles.find((b) => b.kind === "export");
    expect(legacy).toMatchObject({
      nnn: "001",
      session_code: "003",
      slug: "fix-indices",
      forward_count: 1,
      rollback_count: 1,
    });
    expect(modern).toMatchObject({
      nnn: "002",
      session_code: null,
      slug: "export-scripts-2026-07-03",
      forward_count: 1,
      rollback_count: 1, // 00-ROLLBACK.sql counts as rollback (modern naming)
    });
  });

  it("clasifica el layout nuevo sin perder los bundles planos ya publicados", async () => {
    const fs = scriptsFs();
    const fresh = `${scripts}/003-export-scripts-2026-07-29`;
    fs.file(`${fresh}/01-ddl-tablas/01-crea.sql`, "CREATE TABLE t (id int);");
    fs.file(`${fresh}/rollback/01-ddl-tablas/01-crea.rollback.sql`, "DROP TABLE t;");
    fs.file(`${fresh}/rollback/00-global/00-ROLLBACK.sql`, "DROP TABLE t;");
    const result = await listGraduatedBundles(fs, "/cwd", paths);
    expect(
      result.map((bundle) => [bundle.nnn, bundle.forward_count, bundle.rollback_count]),
    ).toEqual([
      ["001", 1, 1],
      ["002", 1, 1],
      ["003", 1, 2],
    ]);
  });

  it("incluye un NNN-<nombre> con SQL y señala el bundle que otro supera", async () => {
    const fs = scriptsFs();
    const named = `${scripts}/003-retiro-hinovill`;
    const newer = `${scripts}/004-export-scripts-2026-08-01`;
    fs.file(`${named}/01-ddl-tablas/01-legacy.sql`, "CREATE TABLE t (id int);");
    fs.file(`${newer}/01-ddl-tablas/01-new.sql`, "CREATE TABLE t (id bigint);");
    fs.file(
      `${newer}/bundle.json`,
      JSON.stringify({
        supersedes: ["003-retiro-hinovill"],
        requires: [],
        origin: {
          standalone_sql: [{ path: "docs/scripts/suelto-limpieza.sql", digest: "sha256:abc" }],
        },
      }),
    );
    const bundles = await listGraduatedBundles(fs, "/cwd", paths);
    expect(bundles.find((bundle) => bundle.nnn === "003")).toMatchObject({
      kind: "named",
      metadata: "absent",
      superseded_by: ["004-export-scripts-2026-08-01"],
    });
    expect(bundles.find((bundle) => bundle.nnn === "004")).toMatchObject({
      metadata: "present",
      supersedes: ["003-retiro-hinovill"],
      origin_standalone_sql: ["docs/scripts/suelto-limpieza.sql"],
    });
    fs.dir(`${scripts}/005-export-scripts-2026-08-02`);
    expect(
      (await listGraduatedBundles(fs, "/cwd", paths)).some((bundle) => bundle.nnn === "005"),
    ).toBe(false);
  });

  it("el filtro por sessionCode aplica solo a bundles legacy (los modernos son cross-session)", async () => {
    const bundles = await listGraduatedBundles(scriptsFs(), "/cwd", paths, { sessionCode: "003" });
    expect(bundles).toHaveLength(1);
    expect(bundles[0]?.kind).toBe("legacy");
  });

  it("listStandaloneSql: solo .sql top-level, con is_rollback y size; ignora dirs y no-sql", async () => {
    const items = await listStandaloneSql(scriptsFs(), "/cwd", paths);
    expect(items.map((i) => i.name)).toEqual([
      "suelto-limpieza-rollback.sql",
      "suelto-limpieza.sql",
    ]);
    expect(items.find((i) => i.name === "suelto-limpieza.sql")).toMatchObject({
      is_rollback: false,
    });
    expect(items.find((i) => i.name === "suelto-limpieza-rollback.sql")).toMatchObject({
      is_rollback: true,
    });
    expect(items.every((i) => typeof i.size === "number")).toBe(true);
  });

  it("is_rollback es case-insensitive (convención de casa 00-ROLLBACK.sql)", async () => {
    const fs = new FakeFs({ lenient: true }).file(`${scripts}/005-ROLLBACK.sql`, "-- restore");
    const items = await listStandaloneSql(fs, "/cwd", paths);
    expect(items[0]).toMatchObject({ name: "005-ROLLBACK.sql", is_rollback: true });
  });

  it("runReleaseData: alias desconocido devuelve {error} (el comando lo mapea a INVALID_INPUT exit 1)", async () => {
    const fs = new FakeFs({ lenient: true });
    const result = await runReleaseData(fs, new FakeEnv("/home/u", "/cwd"), paths, {
      sourceAlias: "fantasma",
    });
    expect("error" in result).toBe(true);
  });

  it("runReleaseData: --standalone-sql agrega standalone_sql al payload", async () => {
    const result = await runReleaseData(scriptsFs(), new FakeEnv("/home/u", "/cwd"), paths, {
      includeStandaloneSql: true,
    });
    if ("error" in result) throw new Error(result.error);
    expect(result.standalone_sql).toHaveLength(2);
  });
});
