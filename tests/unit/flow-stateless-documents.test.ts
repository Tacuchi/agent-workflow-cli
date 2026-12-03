// spec-new, spec-refine, plan-new y plan-refine corren por `aw flow read` y un
// `aw flow save` de una sola llamada sobre un hub temporal, sin crear
// `.workflow/sessions/`, `.flow-run.json` ni `.flow-attempts`, y cada recorrido
// deja en el diff del hub sólo el documento de su flujo. La gramática del plan
// y un estado previo no alcanzado salen como aviso y el documento se escribe.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const SPEC = [
  "# Spec NNN — Cupones",
  "",
  "## Requirement",
  "",
  "El carrito acepta un cupón.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] AC-01: un cupón vigente descuenta el total.",
  "",
].join("\n");

const plan = (spec: string, closure: string) =>
  [
    "# Plan PPP — cupones",
    "",
    `> Derived from ${spec}`,
    "> Límite de ejecución: checkout",
    "",
    "## Tasks",
    "",
    "### F1 — El carrito acepta un cupón",
    "> Estado: pendiente",
    "> Fuentes: app",
    "",
    "**Resultado:** el total baja con un cupón vigente.",
    "- [ ] T1.1 — aplicar el cupón _(fuentes: app)_",
    `**Validación de fase:** ${closure}`,
    "**Condición de salida:** `npx vitest run tests/cupon.test.ts` pasa.",
    "",
    "## Execution batches",
    "",
    "- B1 · isolated · F1",
    "",
    "## Validations",
    "",
    "- AC-01: `npx vitest run tests/cupon.test.ts` cubre el descuento.",
    "",
  ].join("\n");

describe("flujos de documento sin sesión", () => {
  let hub: DocFlowHub;
  beforeEach(() => {
    hub = docFlowHub();
  });
  afterEach(() => hub.dispose());

  const codes = (json: Record<string, unknown>) =>
    ((dataOf(json).warnings ?? []) as { code: string }[]).map((warning) => warning.code);

  /** read, then one save: the approval lives in the conversation. */
  const save = (flow: string, content: string, extra: string[] = []) => {
    const doc = extra.includes("--doc") ? extra[extra.indexOf("--doc") + 1] : undefined;
    const read = hub.aw(["flow", "read", "--flow", flow, ...(doc ? ["--doc", doc] : [])]);
    expect(read.status, JSON.stringify(read.json)).toBe(0);
    expect(dataOf(read.json).read_digest).toBeUndefined();
    const written = hub.aw(["flow", "save", "--flow", flow, ...extra], content);
    expect(written.status, JSON.stringify(written.json)).toBe(0);
    expect(dataOf(written.json).status).toBe("written");
    return dataOf(written.json);
  };

  it("recorre spec-new, spec-refine, plan-new y plan-refine dejando sólo su documento", () => {
    const created = save("spec-new", SPEC, ["--slug", "cupones"]);
    expect(created).toMatchObject({ path: "docs/specs/001-spec-cupones.md", state: "draft" });
    expect(hub.changed()).toEqual(["docs/specs/001-spec-cupones.md"]);
    const specPath = "docs/specs/001-spec-cupones.md";
    expect(readFileSync(join(hub.root, specPath), "utf8")).toContain("# Spec 001 — Cupones");
    hub.checkpoint("spec-new");

    const refined = save(
      "spec-refine",
      readFileSync(join(hub.root, specPath), "utf8").replace(
        "descuenta el total",
        "descuenta el 10% del total",
      ),
      ["--doc", specPath],
    );
    expect(refined).toMatchObject({ path: specPath, state: "ready-for-plan" });
    expect(hub.changed()).toEqual([specPath]);
    expect(readFileSync(join(hub.root, specPath), "utf8")).toMatch(
      /^---\nstatus: ready-for-plan\n---/,
    );
    hub.checkpoint("spec-refine");

    const planned = save("plan-new", plan(specPath, "`npx vitest run tests/cupon.test.ts` pasa."), [
      "--doc",
      specPath,
      "--slug",
      "cupones",
    ]);
    expect(planned).toMatchObject({ path: "docs/plans/001-plan-cupones.md", state: "ready" });
    expect(hub.changed()).toEqual(["docs/plans/001-plan-cupones.md"]);
    const planText = readFileSync(join(hub.root, "docs/plans/001-plan-cupones.md"), "utf8");
    expect(planText).toContain("# Plan 001 — cupones");
    expect(planText).toContain("> Estado: ready");
    expect(planText).toMatch(/> Baseline: docs\/specs\/001-spec-cupones\.md@sha256:/);
    hub.checkpoint("plan-new");

    const planPath = "docs/plans/001-plan-cupones.md";
    const reshaped = save(
      "plan-refine",
      planText.replace("aplicar el cupón", "aplicar el cupón vigente"),
      ["--doc", planPath],
    );
    expect(reshaped).toMatchObject({ path: planPath, state: "ready" });
    expect(hub.changed()).toEqual([planPath]);

    expect(hub.sessionResidue()).toEqual([]);
  });

  it("--dry-run muestra lo que escribiría sin escribir nada", () => {
    const dry = hub.aw(
      ["flow", "save", "--flow", "spec-new", "--slug", "cupones", "--dry-run"],
      SPEC,
    );
    expect(dry.status, JSON.stringify(dry.json)).toBe(0);
    expect(dataOf(dry.json)).toMatchObject({
      status: "dry-run",
      target: "docs/specs/NNN-spec-cupones.md",
      state: "draft",
    });
    expect(dataOf(dry.json).content).toMatch(/^---\nstatus: draft\n---/);
    expect(hub.changed()).toEqual([]);
    const human = hub.awText(
      ["flow", "save", "--flow", "spec-new", "--slug", "x", "--dry-run"],
      SPEC,
    );
    expect(human).toContain("sin escribir: docs/specs/NNN-spec-x.md quedaría así (estado draft)");
    expect(human).toContain("# Spec NNN — Cupones");
    expect(hub.changed()).toEqual([]);
  });

  it("la gramática del plan y una spec sin refinar avisan, y el plan se escribe", () => {
    const created = save("spec-new", SPEC, ["--slug", "cupones"]);
    hub.checkpoint("spec");
    const specPath = created.path as string;

    const read = hub.aw(["flow", "read", "--flow", "plan-new", "--doc", specPath]);
    expect(read.status, JSON.stringify(read.json)).toBe(0);
    expect(codes(read.json)).toEqual(["DOC_FLOW_SPEC_NOT_READY"]);

    const written = hub.aw(
      ["flow", "save", "--flow", "plan-new", "--doc", specPath, "--slug", "cupones"],
      plan(specPath, "la rúbrica queda verde."),
    );
    expect(written.status, JSON.stringify(written.json)).toBe(0);
    expect(codes(written.json).sort()).toEqual([
      "DOC_FLOW_PLAN_GRAMMAR",
      "DOC_FLOW_SPEC_NOT_READY",
    ]);
    expect(dataOf(written.json).path).toBe("docs/plans/001-plan-cupones.md");
    expect(hub.changed()).toEqual(["docs/plans/001-plan-cupones.md"]);
    expect(hub.sessionResidue()).toEqual([]);
  });

  it("un --read-digest o un --approval sobrante se ignora con aviso", () => {
    const written = hub.aw(
      [
        "flow",
        "save",
        "--flow",
        "spec-new",
        "--slug",
        "cupones",
        "--read-digest",
        "absent",
        "--approval",
        "sha256:x",
      ],
      SPEC,
    );
    expect(written.status, JSON.stringify(written.json)).toBe(0);
    expect(codes(written.json)).toEqual(["FLAG_IGNORED", "FLAG_IGNORED"]);
    expect(hub.changed()).toEqual(["docs/specs/001-spec-cupones.md"]);
  });

  it("plan-exec sobre un plan draft se lee con aviso", () => {
    const path = "docs/plans/003-plan-borrador.md";
    writeFileSync(join(hub.root, path), "# Plan 003 — borrador\n\n> Estado: draft\n\n## Tasks\n");
    const read = hub.aw(["flow", "read", "--flow", "plan-exec", "--doc", path]);
    expect(read.status, JSON.stringify(read.json)).toBe(0);
    expect(dataOf(read.json).state).toBe("draft");
    expect(codes(read.json)).toEqual(["DOC_FLOW_PLAN_NOT_EXECUTABLE"]);
  });

  it("una spec cerrada y un plan en ejecución se leen con aviso", () => {
    const spec = "docs/specs/004-spec-vieja.md";
    writeFileSync(join(hub.root, spec), "---\nstatus: abandoned\n---\n\n# Spec 004 — vieja\n");
    for (const flow of ["spec-refine", "plan-new"]) {
      const read = hub.aw(["flow", "read", "--flow", flow, "--doc", spec]);
      expect(read.status, JSON.stringify(read.json)).toBe(0);
      expect(dataOf(read.json).state).toBe("abandoned");
      expect(codes(read.json)).toEqual(["DOC_FLOW_SPEC_CLOSED"]);
    }
    const path = "docs/plans/005-plan-en-curso.md";
    writeFileSync(
      join(hub.root, path),
      "# Plan 005 — en curso\n\n> Estado: in-progress\n\n## Tasks\n",
    );
    const read = hub.aw(["flow", "read", "--flow", "plan-refine", "--doc", path]);
    expect(read.status, JSON.stringify(read.json)).toBe(0);
    expect(dataOf(read.json).state).toBe("in-progress");
    expect(codes(read.json)).toEqual(["DOC_FLOW_PLAN_NOT_REFINABLE"]);
  });

  it("un plan con estado del modelo de sesiones se lee igual, con el aviso que lo normaliza", () => {
    const path = "docs/plans/007-plan-viejo.md";
    writeFileSync(join(hub.root, path), "# Plan 007 — viejo\n\n> Estado: open\n\n## Tasks\n");
    const read = hub.aw(["flow", "read", "--flow", "plan-refine", "--doc", path]);
    expect(read.status, JSON.stringify(read.json)).toBe(0);
    expect(codes(read.json)).toEqual(["PLAN_STATE_UNMIGRATED"]);
    expect(JSON.stringify(read.json)).toContain("aw hub migrate --documents");
  });
});
