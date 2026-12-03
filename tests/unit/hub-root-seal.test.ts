import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PathsService } from "../../src/application/paths-service.js";
import {
  preparationMismatch,
  recordPreparation,
} from "../../src/application/preparation-receipts.js";
import { agentWorkflowMarkerContent } from "../../src/runtime/agent-workflow-marker.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";
import { NodeFileSystem } from "../helpers/real-fs.js";

let root: string | null = null;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

it("un recibo de preparación nombra la raíz ajena sin autorizar el apply ahí", async () => {
  root = await mkdtemp(join(tmpdir(), "aw-seal-"));
  const home = join(root, "home");
  const hubA = join(root, "hub-a");
  const hubB = join(root, "hub-b");
  await Promise.all([home, hubA, hubB].map((path) => mkdir(path)));
  const fs = new NodeFileSystem();
  const namespace = normalizeNamespace("workflow");
  const a = new PathsService(namespace, home, hubA);
  const b = new PathsService(namespace, home, hubB);
  await recordPreparation(fs, a, "persist", "sello-aprobado");
  expect(await preparationMismatch(a, "persist", "sello-aprobado")).toBeNull();
  expect(await preparationMismatch(b, "persist", "sello-aprobado")).toContain(
    `preparado en ${hubA}; hub actual ${hubB}`,
  );
  expect(await preparationMismatch(b, "persist", "sello-desconocido")).toBeNull();
});

it("export-scripts validado en A no aplica en B aun si ambos tienen lo mismo", async () => {
  const hub = docFlowHub();
  try {
    await mkdir(join(hub.root, "docs/scripts"), { recursive: true });
    await writeFile(
      join(hub.root, "docs/scripts/040-algo.sql"),
      "CREATE TABLE algo (id integer);\n",
    );
    hub.checkpoint("material");
    const hubB = join(hub.root, "..", "hub-b");
    await mkdir(join(hubB, ".workflow"), { recursive: true });
    await writeFile(
      join(hubB, ".workflow", "agent-workflow.json"),
      agentWorkflowMarkerContent("workflow"),
    );
    const flags = ["--date", "2026-07-29"];
    const prepared = dataOf(hub.aw(["export-scripts", "prepare", ...flags]).json).prepared as {
      unit: string;
      scope: unknown;
      request: { input_digest: string };
    };
    const unit = prepared.unit.replace("<slug>", "tabla-algo");
    const raw = JSON.stringify({
      version: 1,
      operation: "export-scripts",
      input_digest: prepared.request.input_digest,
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
    const validated = hub.aw(["export-scripts", "validate", ...flags], raw);
    expect(validated.status, JSON.stringify(validated.json)).toBe(0);
    const approval = dataOf(validated.json).approval_digest as string;
    const refusal = hub.aw(
      ["export-scripts", "apply", ...flags, "--approval", approval, "--hub", hubB],
      raw,
    );
    expect(refusal.status).not.toBe(0);
    expect(JSON.stringify(refusal.json)).toContain("HUB_MISMATCH");
    expect(JSON.stringify(refusal.json)).toContain(hubB);
    await expect(new NodeFileSystem().exists(join(hubB, "docs"))).resolves.toBe(false);
  } finally {
    hub.dispose();
  }
});
