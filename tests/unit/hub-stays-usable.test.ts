// Guardar un documento o publicar un bundle deja el hub utilizable: ni `persist`
// ni `export-scripts` dejan archivos del modelo de sesiones, así que el comando
// siguiente corre sin HUB_MIGRATION_REQUIRED.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const DATE = "2026-07-29";

describe("persist y export-scripts dejan el hub utilizable", () => {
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
    expect(JSON.stringify(status.json)).not.toContain("HUB_MIGRATION_REQUIRED");
  };

  const persist = (decisions: Record<string, unknown>, path: string, content: string) => {
    const request = ok(hub.aw(["persist", "prepare"])).request as Record<string, unknown>;
    const raw = JSON.stringify({
      version: 1,
      operation: "persist",
      input_digest: request.input_digest,
      state: "proposed",
      decisions,
      artifacts: [{ path, content }],
    });
    const approval = ok(hub.aw(["persist", "validate"], raw)).approval_digest as string;
    return ok(hub.aw(["persist", "apply", "--approval", approval], raw));
  };

  it("persist nuevo y de actualización, y export-scripts completo, sin HUB_MIGRATION_REQUIRED", () => {
    const target = "docs/research/001-research-comparar-motores.md";
    persist({ category: "research", slug: "comparar-motores", mode: "new" }, target, "# A\n");
    usable();

    const request = ok(hub.aw(["persist", "prepare"])).request as {
      inventory: { categories: { research: { docs: { digest: string }[] } } };
    };
    const [current] = request.inventory.categories.research.docs;
    persist(
      {
        category: "research",
        slug: "comparar-motores",
        mode: "update",
        target,
        target_digest: current?.digest,
      },
      target,
      "# A\n\neditado\n",
    );
    usable();

    const flags = ["--date", DATE];
    const prepared = ok(hub.aw(["export-scripts", "prepare", ...flags])).prepared as {
      unit: string;
      scope: unknown;
      request: { input_digest: string };
    };
    usable();
    const unit = prepared.unit;
    const raw = JSON.stringify({
      version: 1,
      operation: "export-scripts",
      input_digest: prepared.request.input_digest,
      state: "proposed",
      scope: prepared.scope,
      decisions: { supersedes: [], requires: [] },
      artifacts: [
        { path: `${unit}/README.md`, content: "# Bundle\n\nqué contiene\n" },
        { path: `${unit}/rollback/00-global/00-ROLLBACK.sql`, content: "DROP TABLE algo;\n" },
        { path: `${unit}/01-ddl-tablas/01-algo.sql`, content: "CREATE TABLE algo (id integer);\n" },
        {
          path: `${unit}/rollback/01-ddl-tablas/01-algo.rollback.sql`,
          content: "DROP TABLE algo;\n",
        },
      ],
    });
    const validated = ok(hub.aw(["export-scripts", "validate", ...flags], raw));
    usable();
    ok(
      hub.aw(
        ["export-scripts", "apply", ...flags, "--approval", validated.approval_digest as string],
        raw,
      ),
    );
    usable();

    const ledger = readFileSync(join(hub.root, ".workflow/publications.jsonl"), "utf8");
    expect(ledger).toContain(target);
    expect(ledger).toContain(`${unit}/bundle.json`);
    expect(existsSync(join(hub.root, unit, ".aw-reservation"))).toBe(false);
  });

  it("un hub con sessions/ sigue recibiendo HUB_MIGRATION_REQUIRED", () => {
    mkdirSync(join(hub.root, ".workflow/sessions/001-x-quick"), { recursive: true });
    const status = hub.aw(["status"]);
    expect(status.status).toBe(1);
    expect((status.json.error as { code: string }).code).toBe("HUB_MIGRATION_REQUIRED");
  });
});
