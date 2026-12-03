// Guardar un documento o publicar un bundle deja el hub limpio: ni
// `next-number --publish` ni `export-scripts` dejan archivos del modelo de sesiones
// ni un registro propio, así que el comando siguiente corre sin avisos de restos.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const DATE = "2026-07-29";

describe("next-number --publish y export-scripts dejan el hub utilizable", () => {
  let hub: DocFlowHub;
  beforeEach(() => {
    hub = docFlowHub();
    mkdirSync(join(hub.root, "docs/scripts"), { recursive: true });
    writeFileSync(join(hub.root, "docs/scripts/040-algo.sql"), "CREATE TABLE algo (id integer);\n");
    hub.checkpoint("material");
  });
  afterEach(() => hub.dispose());

  const ok = (result: { status: number | null; json: Record<string, unknown> }) => {
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    return dataOf(result.json);
  };

  const usable = () => {
    expect(hub.sessionResidue()).toEqual([]);
    const status = hub.aw(["status"]);
    expect(status.status, JSON.stringify(status.json)).toBe(0);
    expect(JSON.stringify(status.json)).not.toContain("HUB_SESSION_LEFTOVERS");
  };

  const publish = (folder: string, name: string, content: string) =>
    ok(hub.aw(["next-number", folder, "--publish", name], content));

  it("guardar en docs/ y export-scripts completo, sin restos ni registros", () => {
    publish("docs/research", "research-comparar-motores", "# A\n");
    usable();
    publish("docs/insumos", "notas", "# B\n");
    usable();

    const flags = ["--date", DATE];
    const prepared = ok(hub.aw(["export-scripts", "prepare", ...flags])).prepared as {
      unit: string;
      scope: unknown;
    };
    usable();
    const unit = prepared.unit.replace("<slug>", "tabla-algo");
    const raw = JSON.stringify({
      version: 1,
      operation: "export-scripts",
      state: "proposed",
      scope: prepared.scope,
      slug: "tabla-algo",
      decisions: { supersedes: [], requires: [] },
      artifacts: [
        { path: `${unit}/README.md`, content: "# Bundle\n\nqué contiene\n" },
        { path: `${unit}/rollback/00-ROLLBACK.sql`, content: "DROP TABLE algo;\n" },
        { path: `${unit}/01-ddl-tablas/01-algo.sql`, content: "CREATE TABLE algo (id integer);\n" },
        {
          path: `${unit}/rollback/01-ddl-tablas/01-algo.rollback.sql`,
          content: "DROP TABLE algo;\n",
        },
      ],
    });
    ok(hub.aw(["export-scripts", "apply", "--dry-run"], raw));
    usable();
    ok(hub.aw(["export-scripts", "apply"], raw));
    usable();

    expect(existsSync(join(hub.root, ".workflow/publications.jsonl"))).toBe(false);
    expect(existsSync(join(hub.root, unit, "bundle.json"))).toBe(true);
    expect(existsSync(join(hub.root, unit, ".aw-consumed"))).toBe(false);
  });

  it("un hub con sessions/ corre igual y recibe el aviso que nombra la limpieza", () => {
    mkdirSync(join(hub.root, ".workflow/sessions/001-x-quick"), { recursive: true });
    const status = hub.aw(["status"]);
    expect(status.status, JSON.stringify(status.json)).toBe(0);
    const warnings = dataOf(status.json).warnings as { code: string; action: string }[];
    expect(warnings).toContainEqual(
      expect.objectContaining({
        code: "HUB_SESSION_LEFTOVERS",
        action: expect.stringContaining("aw hub-migrate --documents"),
      }),
    );
  });
});
