import { describe, expect, it } from "vitest";
import { buildAgentWorkflowIndex } from "../../src/application/agent-workflow-index-service.js";
import { noteIndexPath, sealNote } from "../../src/application/decision-note-service.js";
import { functionalSpecDigest } from "../../src/application/parsers/spec-functional.js";
import { parseSpecRelation } from "../../src/application/parsers/spec-relation.js";
import { PathsService } from "../../src/application/paths-service.js";
import { type DecisionNote, NOTE_SCHEMA } from "../../src/domain/decision-note.js";
import { FLOW_RUN_STATE_FILE, serializeRunState } from "../../src/domain/flow/run-state.js";
import { baseDigest } from "../../src/domain/proposal.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { MemFs } from "../helpers/mem-fs.js";
import {
  OWING_PLAN,
  OWING_TEXT,
  seedExecutedPlanOwingCompensation,
} from "../helpers/plan-obligation-fixtures.js";
import { newRunState, withScope } from "../helpers/run-state-fixture.js";

const fakeEnv = new FakeEnv("/home", "/cwd");
const NOW = new Date(2026, 6, 29, 12, 0, 0);

function paths(): PathsService {
  return new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
}

function index(fs: MemFs) {
  return buildAgentWorkflowIndex(fs, fakeEnv, paths(), { now: NOW, sessions: "legacy" });
}

// ── spec→plan evidence ───────────────────────────────────────────────────────

describe("parseSpecRelation — level 1: the Derived from header", () => {
  it("reads the spec number out of the header blockquote", () => {
    const plan =
      "# Plan 009 — x\n\n> Derived from docs/specs/012-spec-x.md\n\n## Origin\n\n- nada\n";
    expect(parseSpecRelation(plan)).toEqual({
      status: "declared",
      number: "012",
      evidence: "derived-from",
    });
  });

  it("tolerates the backticked path older plans wrote", () => {
    const plan =
      "# Plan 001\n\n> Derived from `docs/specs/002-spec-retomar.md`\n\n## Origin\n\n- x\n";
    expect(parseSpecRelation(plan)).toMatchObject({ status: "declared", number: "002" });
  });

  it("ignores a Derived from that appears in the body, not the header", () => {
    const plan =
      "# Plan 004\n\n## Origin\n\n- nada\n\n## Notes\n\nDerived from docs/specs/007-spec-y.md\n";
    expect(parseSpecRelation(plan)).toEqual({ status: "absent" });
  });
});

describe("parseSpecRelation — level 2: an explicit path inside ## Origin", () => {
  it("resolves when the header carries no Derived from", () => {
    const plan = "# Plan 002\n\n## Origin\n\n- Spec: docs/specs/003-spec-minimality.md\n";
    expect(parseSpecRelation(plan)).toEqual({
      status: "declared",
      number: "003",
      evidence: "origin-path",
    });
  });

  it("never outranks the header declaration", () => {
    const plan =
      "# Plan 009\n\n> Derived from docs/specs/012-spec-x.md\n\n## Origin\n\n- ver docs/specs/003-spec-otra.md\n";
    expect(parseSpecRelation(plan)).toEqual({
      status: "declared",
      number: "012",
      evidence: "derived-from",
    });
  });
});

describe("parseSpecRelation — level 3: a Spec NNN reference inside ## Origin", () => {
  it("accepts an unambiguous reference as the weakest evidence", () => {
    const plan =
      "# Plan 008\n\n## Origin\n\nSpec 011 (`ready-for-plan`), refinada en la sesión 047.\n";
    expect(parseSpecRelation(plan)).toEqual({
      status: "declared",
      number: "011",
      evidence: "spec-reference",
    });
  });

  // The scoping that matters: plans routinely name sibling specs under
  // `## Dependencies` ("la spec 009 consumirá…"). That is not provenance.
  it("ignores a spec named outside ## Origin", () => {
    const plan =
      "# Plan 009\n\n## Origin\n\n- planificado a mano\n\n## Dependencies\n\n- la spec 009 consumirá esto\n";
    expect(parseSpecRelation(plan)).toEqual({ status: "absent" });
  });

  it("does not read a bare number as a spec reference", () => {
    const plan = "# Plan 009\n\n## Origin\n\nRefinada en la sesión 047, baseline 044.\n";
    expect(parseSpecRelation(plan)).toEqual({ status: "absent" });
  });
});

describe("parseSpecRelation — contradictions and silence", () => {
  it("reports ambiguous when the header names two different specs", () => {
    const plan =
      "# Plan\n\n> Derived from docs/specs/003-spec-a.md and docs/specs/004-spec-b.md\n\n## Origin\n\n- x\n";
    expect(parseSpecRelation(plan)).toEqual({
      status: "ambiguous",
      numbers: ["003", "004"],
      evidence: "derived-from",
    });
  });

  it("reports ambiguous when ## Origin names two different spec paths", () => {
    const plan = "# Plan\n\n## Origin\n\n- docs/specs/003-spec-a.md\n- docs/specs/009-spec-b.md\n";
    expect(parseSpecRelation(plan)).toMatchObject({ status: "ambiguous", evidence: "origin-path" });
  });

  it("collapses the same spec named twice into one declaration", () => {
    const plan =
      "# Plan\n\n## Origin\n\n- docs/specs/003-spec-a.md\n- otra vez docs/specs/003-spec-a.md\n";
    expect(parseSpecRelation(plan)).toMatchObject({ status: "declared", number: "003" });
  });

  // The whole reason this parser exists: the old association matched by slug.
  it("never infers a relation from a matching slug", () => {
    const plan = "# Plan foo\n\n## Origin\n\n- trabajo sobre foo\n";
    expect(parseSpecRelation(plan)).toEqual({ status: "absent" });
  });
});

// ── the index ────────────────────────────────────────────────────────────────

function hub(): MemFs {
  const fs = new MemFs();
  fs.file("/cwd/.workflow/sessions/.keep", "");
  return fs;
}

const READY = "---\nstatus: ready-for-plan\n---\n\n# Spec\n";
const DRAFT = "---\nstatus: draft\n---\n\n# Spec\n";

describe("buildAgentWorkflowIndex — the spec→plan relation drives what is unplanned", () => {
  it("superseded elimina drafts y ready del pipeline sin alterar el baseline funcional", async () => {
    const fs = hub();
    const original = "---\nstatus: ready-for-plan\n---\n# Spec\n\n## Requirement\nUn resultado.\n";
    fs.file("/cwd/docs/specs/053-spec-vieja.md", original);
    fs.file("/cwd/docs/specs/054-spec-borrador.md", DRAFT);
    fs.file(
      "/cwd/docs/plans/053-plan-viejo.md",
      [
        "# Plan",
        "> Estado: open",
        "> Derived from docs/specs/053-spec-vieja.md",
        `> Baseline: docs/specs/053-spec-vieja.md@${functionalSpecDigest(original)}`,
        "## Tasks",
        "- [ ] T1",
      ].join("\n"),
    );
    const replaced = (text: string) =>
      text.replace(
        /status: (?:draft|ready-for-plan)/,
        "status: superseded\nsuperseded_by: docs/specs/055-spec-nueva.md",
      );
    fs.file("/cwd/docs/specs/053-spec-vieja.md", replaced(original));
    fs.file("/cwd/docs/specs/054-spec-borrador.md", replaced(DRAFT));
    const out = await index(fs);
    expect(out.specs.map((s) => [s.status, s.refined])).toEqual([
      ["superseded", false],
      ["superseded", false],
    ]);
    expect(out.pipeline.map((row) => row.kind)).toEqual(["plan-open"]);
    expect(out.specs[0]).toMatchObject({ superseded_by: "docs/specs/055-spec-nueva.md" });
    expect(out.plans[0]?.baseline.status).toBe("aligned");
  });
  it("ignores an old [docs] table and names the file that still declares it", async () => {
    const fs = hub();
    fs.file("/cwd/.workflow/skills.toml", '[docs]\nplan = "knowledge/plans"\n');
    fs.file("/cwd/docs/specs/001-spec-a.md", READY);
    fs.file("/cwd/docs/plans/001-plan-a.md", "# Plan\n\n## Tasks\n- [ ] T1\n");

    const out = await index(fs);
    expect(out.docs_table_ignored).toEqual(["/cwd/.workflow/skills.toml"]);
    expect(out.specs.map((spec) => spec.file)).toEqual(["docs/specs/001-spec-a.md"]);
    expect(out.plans.map((plan) => plan.file)).toEqual(["docs/plans/001-plan-a.md"]);
  });

  it("drops a spec from the pipeline once a plan proves it derives from it", async () => {
    const fs = hub();
    fs.file("/cwd/docs/specs/003-spec-a.md", READY);
    fs.file(
      "/cwd/docs/plans/001-plan-a.md",
      "# Plan\n\n> Estado: done\n> Derived from docs/specs/003-spec-a.md\n\n## Tasks\n- [x] T1\n",
    );
    const out = await index(fs);

    expect(out.plans[0]?.spec).toEqual({
      status: "resolved",
      number: "003",
      file: "docs/specs/003-spec-a.md",
      evidence: "derived-from",
    });
    expect(out.pipeline).toEqual([]);
  });

  it("keeps the spec pending when the plan proves nothing", async () => {
    const fs = hub();
    fs.file("/cwd/docs/specs/003-spec-a.md", READY);
    fs.file("/cwd/docs/plans/001-plan-a.md", "# Plan\n\n> Estado: done\n\n## Tasks\n- [x] T1\n");
    const out = await index(fs);

    expect(out.plans[0]?.spec).toEqual({ status: "unknown", reason: "no-evidence" });
    expect(out.pipeline.map((p) => p.kind)).toEqual(["spec-unplanned"]);
  });

  it("keeps the spec pending when the plan's evidence is ambiguous", async () => {
    const fs = hub();
    fs.file("/cwd/docs/specs/003-spec-a.md", READY);
    fs.file("/cwd/docs/specs/004-spec-b.md", READY);
    fs.file(
      "/cwd/docs/plans/001-plan-a.md",
      "# Plan\n\n> Estado: done\n\n## Origin\n\n- docs/specs/003-spec-a.md\n- docs/specs/004-spec-b.md\n\n## Tasks\n- [x] T1\n",
    );
    const out = await index(fs);

    expect(out.plans[0]?.spec).toMatchObject({ status: "ambiguous" });
    expect(out.pipeline.map((p) => p.number)).toEqual(["003", "004"]);
  });

  it("reports spec-not-found when the declared spec is not in the workspace", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/001-plan-a.md",
      "# Plan\n\n> Estado: done\n> Derived from docs/specs/099-spec-ghost.md\n\n## Tasks\n- [x] T1\n",
    );
    const out = await index(fs);
    expect(out.plans[0]?.spec).toEqual({ status: "unknown", reason: "spec-not-found" });
  });
});

describe("buildAgentWorkflowIndex — pipeline order", () => {
  it("mantiene un plan done con pase cert pendiente hasta applied y exige el corte vinculado", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/074-plan-pase.md",
      [
        "# Plan 074",
        "> Estado: done",
        "## Tasks",
        "### F1 — entrega",
        "> Estado: validada",
        "> Fuentes: agent-workflow-cli",
        "- [x] T1 _(fuentes: agent-workflow-cli)_",
        "## Handoff operativo",
        "- Pase a CeRt: corte-1",
        "- [ ] traspaso legado",
      ].join("\n"),
    );
    const declared = {
      version: 1,
      at: "2026-09-27",
      event: "declared",
      pass: {
        version: "corte-1",
        sources: ["agent-workflow-cli"],
        plans: [{ kind: "plan", key: "074" }],
      },
    };
    const book = "/cwd/.workflow/release-passes.jsonl";
    const row = async () => (await index(fs)).pipeline.find((item) => item.number === "074");
    expect((await index(fs)).plans[0]).toMatchObject({ plan_state: "done", tasks_total: 1 });
    expect(await row()).toMatchObject({
      kind: "plan-pass",
      priority: 4,
      command: "aw release-pass declare --version corte-1 --sources agent-workflow-cli --plans 074",
    });
    expect((await row())?.detail.next).toContain("sin registrar");
    fs.file(book, `${JSON.stringify(declared)}\n`);
    expect(await row()).toMatchObject({
      kind: "plan-pass",
      command: "aw release-pass applied --version corte-1 --environment cert --detail <hecho>",
    });
    fs.file(
      book,
      [
        declared,
        {
          version: 1,
          at: "2026-09-27",
          event: "applied",
          pass_version: "corte-1",
          application: { environment: "cert", detail: "desplegado", at: "2026-09-27" },
        },
      ]
        .map(JSON.stringify)
        .join("\n"),
    );
    expect(await row()).toBeUndefined();
  });

  it("sugiere la versión que trae la prosa del pase, o la prosa entera citada como una palabra de shell", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/076-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a prod: npm 1.2.0 de cli, tras `aw doctor`.\n",
    );
    fs.file(
      "/cwd/docs/plans/077-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a prod: push de `main` y el plan 'b'.\n",
    );
    const rows = (await index(fs)).pipeline;
    expect(rows.find((item) => item.number === "076")?.command).toBe(
      "aw release-pass declare --version 1.2.0 --sources <alias> --plans 076",
    );
    expect(rows.find((item) => item.number === "077")?.command).toBe(
      "aw release-pass declare --version 'push de `main` y el plan '\\''b'\\''.' --sources <alias> --plans 077",
    );
  });

  it("salda un pase escrito en prosa con el pase del libro que nombra su versión y vincula el plan", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/078-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a prod: npm 30.0.0 de cli con este plan cerrado; después de la 29.0.0.\n",
    );
    const declared = (version: string, key: string) => ({
      version: 1,
      at: "2026-10-02",
      event: "declared",
      pass: { version, sources: ["cli"], plans: [{ kind: "plan", key }] },
    });
    const arrived = (version: string) => ({
      version: 1,
      at: "2026-10-02",
      event: "arrived",
      pass_version: version,
      arrival: { source: "cli", kind: "published-version", detail: version, at: "2026-10-02" },
    });
    const book = "/cwd/.workflow/release-passes.jsonl";
    const row = async () => (await index(fs)).pipeline.find((item) => item.number === "078");
    // Passes that do not link this plan never settle it, whatever their name.
    fs.file(
      book,
      [declared("29.0.0", "079"), declared("30.0.0", "079")]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    expect((await row())?.command).toContain("declare --version 30.0.0");
    fs.file(book, [declared("30.0.0", "078")].map((r) => JSON.stringify(r)).join("\n"));
    expect((await row())?.command).toContain("arrived --version 30.0.0 --source <alias>");
    fs.file(
      book,
      [declared("29.0.0", "078"), declared("30.0.0", "078"), arrived("30.0.0")]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    expect(await row()).toBeUndefined();
  });

  it("salda un pase en prosa sin versión con el pase del libro que vincula el plan", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/080-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a prod: publicar la versión menor en npm con la receta habitual.\n",
    );
    fs.file(
      "/cwd/docs/plans/081-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a prod: corte-1\n",
    );
    const declared = (version: string, key: string) => ({
      version: 1,
      at: "2026-11-14",
      event: "declared",
      pass: { version, sources: ["cli"], plans: [{ kind: "plan", key }] },
    });
    const arrived = (version: string) => ({
      version: 1,
      at: "2026-11-14",
      event: "arrived",
      pass_version: version,
      arrival: { source: "cli", kind: "published-version", detail: version, at: "2026-11-14" },
    });
    const book = "/cwd/.workflow/release-passes.jsonl";
    const row = async (number: string) =>
      (await index(fs)).pipeline.find((item) => item.number === number);
    const write = (...records: unknown[]) =>
      fs.file(book, records.map((r) => JSON.stringify(r)).join("\n"));

    // Un pase que no vincula el plan no lo salda.
    write(declared("31.1.0", "079"), arrived("31.1.0"));
    expect((await row("080"))?.detail.next).toContain("sin registrar");
    // Vinculado con --plans pero sin llegar: pendiente, por su nombre del libro.
    write(declared("31.1.0", "080"));
    expect((await row("080"))?.command).toContain("arrived --version 31.1.0 --source <alias>");
    // Llegado: el plan sale del tablero.
    write(declared("31.1.0", "080"), arrived("31.1.0"));
    expect(await row("080")).toBeUndefined();
    // Una línea que nombra su pase con una sola palabra sigue exigiendo ese nombre.
    write(declared("corte-9", "081"), arrived("corte-9"));
    expect((await row("081"))?.detail.next).toContain("sin registrar");
  });

  it("un pase a PROD sólo se salda al llegar el pase vinculado a producción", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/plans/075-plan-pase.md",
      "# Plan\n> Estado: done\n## Tasks\n- [x] T1\n## Handoff operativo\n- Pase a PROD: corte-2\n",
    );
    const declared = {
      version: 1,
      at: "2026-09-27",
      event: "declared",
      pass: {
        version: "corte-2",
        sources: ["cli"],
        plans: [{ kind: "plan", key: "075" }],
      },
    };
    const book = "/cwd/.workflow/release-passes.jsonl";
    fs.file(
      book,
      [
        declared,
        {
          version: 1,
          at: "2026-09-27",
          event: "applied",
          pass_version: "corte-2",
          application: { environment: "prod", detail: "SQL", at: "2026-09-27" },
        },
      ]
        .map(JSON.stringify)
        .join("\n"),
    );
    expect((await index(fs)).pipeline.find((item) => item.number === "075")?.kind).toBe(
      "plan-pass",
    );
    fs.file(
      book,
      [
        declared,
        {
          version: 1,
          at: "2026-09-27",
          event: "arrived",
          pass_version: "corte-2",
          arrival: { source: "cli", kind: "deployment", detail: "desplegado", at: "2026-09-27" },
        },
      ]
        .map(JSON.stringify)
        .join("\n"),
    );
    expect((await index(fs)).pipeline.find((item) => item.number === "075")).toBeUndefined();
  });
  // La cuarta clase salió del pipeline de trabajo del usuario: la mecánica de
  // sesión la maneja el agent-workflow central, así que un checkpoint suelto se reporta
  // como aviso y deja de competir con un plan abierto por la atención de alguien.
  it("puts a started plan ahead of an untouched one", async () => {
    const fs = hub();
    fs.file("/cwd/docs/plans/002-plan-untouched.md", "# Plan\n\n## Tasks\n- [ ] T1\n- [ ] T2\n");
    fs.file("/cwd/docs/plans/008-plan-started.md", "# Plan\n\n## Tasks\n- [x] T1\n- [ ] T2\n");

    const out = await index(fs);
    // 008 outranks 002 despite the higher number: progress beats numbering.
    expect(out.pipeline.map((p) => p.number)).toEqual(["008", "002"]);
    expect(out.pipeline[0]?.started).toBe(true);
  });

  it("leaves same-priority candidates tied instead of breaking by date", async () => {
    const fs = hub();
    fs.file("/cwd/docs/specs/001-spec-vieja.md", DRAFT, new Date(2020, 0, 1));
    fs.file("/cwd/docs/specs/002-spec-nueva.md", DRAFT, new Date(2026, 6, 28));

    const out = await index(fs);
    expect(out.pipeline).toHaveLength(2);
    expect(new Set(out.pipeline.map((p) => p.priority))).toEqual(new Set([1]));
  });

  it("excludes a done plan and keeps an inconsistent one", async () => {
    const fs = hub();
    fs.file("/cwd/docs/plans/001-plan-done.md", "# Plan\n\n> Estado: done\n\n## Tasks\n- [x] T1\n");
    fs.file(
      "/cwd/docs/plans/002-plan-inconsistent.md",
      "# Plan\n\n> Estado: done\n\n## Tasks\n- [x] T1\n- [ ] T2\n",
    );

    const out = await index(fs);
    expect(out.plans.map((p) => p.plan_state)).toEqual(["done", "inconsistent"]);
    expect(out.pipeline.map((p) => p.number)).toEqual(["002"]);
  });

  it("ignores a closed session even when it holds a checkpoint", async () => {
    const fs = hub();
    fs.file(
      "/cwd/.workflow/sessions/012-cerrada-quick/SESSION.md",
      "# SESSION\n\n## Objective\nx\n",
    );
    fs.file(
      "/cwd/.workflow/sessions/012-cerrada-quick/CHECKPOINT.md",
      "# CHECKPOINT\n\n## Completed\n- x\n",
    );
    fs.file("/cwd/.workflow/sessions/012-cerrada-quick/.closed", "");

    const out = await index(fs);
    expect(out.pipeline).toEqual([]);
  });
});

// ── per-item detail: derived once, in one order ──────────────────────────────

/**
 * The precedence a pending item's `next` follows, one case per link.
 *
 * The chain used to live in `resume-service`, which computed it for the head of
 * the pipeline and its ties only — so `status`, which lists them all, said
 * nothing. Moving it here is the point of the change, and its order is the part
 * that must survive the move: a plan holding both a blocked phase and a pending
 * reconciliation still reports the blocked phase, and one whose baseline nobody
 * can prove is never told to "continue with the first unvalidated phase".
 */

const D_SPEC = "docs/specs/033-spec-detalle.md";
const D_PLAN = "docs/plans/032-plan-detalle.md";

const D_SPEC_TEXT = [
  "---",
  "status: ready-for-plan",
  "---",
  "",
  "# Spec 033 — detalle",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] S033/AC-01 — una.",
  "- [ ] S033/AC-02 — otra.",
  "",
].join("\n");

const D_DIGEST = `sha256:${baseDigest(D_SPEC_TEXT)}`;

/** A plan over two phases, with whatever header lines and phase states the case needs. */
function detailPlan(
  options: {
    header?: readonly string[];
    f1?: string;
    f2?: string;
    design?: boolean;
  } = {},
): string {
  const lines = [
    "# Plan 032 — detalle",
    "",
    `> Derived from ${D_SPEC}`,
    ...(options.header ?? [`> Baseline: ${D_SPEC}@${D_DIGEST}`, "> Estado: open"]),
    "> Límite de ejecución: checkout",
    "",
  ];
  if (options.design === true) {
    lines.push(
      "## Design references",
      "",
      "- package: `DES-001@r2`",
      "  baseline_hint: `docs/designs/999-design-inexistente`",
      `  digest: \`sha256:${"2".repeat(64)}\``,
      "",
    );
  }
  lines.push(
    "## Tasks",
    "",
    "### F1 — la primera",
    `> Estado: ${options.f1 ?? "validada"}`,
    ...(options.f1 === "bloqueada" ? ["> Bloqueo: falta aplicar la migración 014"] : []),
    "",
    "- [x] T1.1 — hecho _(fuentes: hub)_",
    "",
    "### F2 — la segunda",
    `> Estado: ${options.f2 ?? "pendiente"}`,
    "",
    `- [${options.f2 === "validada" ? "x" : " "}] T2.1 — queda _(fuentes: hub)_`,
    "",
  );
  return lines.join("\n");
}

/** The workspace of a single spec and a single plan, plus optional extra files. */
function detailHub(planText: string, specText = D_SPEC_TEXT): MemFs {
  const fs = new MemFs({ lenient: true });
  fs.file("/cwd/.workflow/sessions/.keep", "");
  fs.file(`/cwd/${D_SPEC}`, specText);
  fs.file(`/cwd/${D_PLAN}`, planText);
  return fs;
}

/** The pending note chain the reconciliation link needs, written where the index reads it. */
function seedObligation(fs: MemFs, planText: string): void {
  const chain = {
    schema: "agent-workflow.decision-index/v1" as const,
    spec: { path: D_SPEC, number: "033" },
    notes: [] as DecisionNote[],
  };
  const note = sealNote(chain, {
    schema: NOTE_SCHEMA,
    lineage: {
      // Una nota pinea el digest FUNCIONAL, que es el que el tablero reporta
      // para un plan alineado — incluso cuando su sello es el legado exacto.
      spec: { path: D_SPEC, number: "033", digest: functionalSpecDigest(D_SPEC_TEXT) },
      plan: { path: D_PLAN, number: "032", digest: `sha256:${baseDigest(planText)}` },
      execution: { session: "134-x", phase: "F1" },
    },
    decision: "F1 ya no satisface el contrato",
    reason: "la afirmación que probaba cambió",
    supersedes_assertions: ["S033/AC-01"],
    supersedes_note: null,
    scope: "functional",
    consumers: [D_PLAN],
    evidence_preserved: ["F1/T1.1 como historia"],
    evidence_invalidated: ["F1/T1.1 como prueba"],
    obligations: [{ text: "revalidar F1", kind: "compensation", declared: true }],
    resume_point: "F1/T1.1",
    date: "2026-07-29",
  });
  fs.file(
    `/cwd/${noteIndexPath("docs/decisions", "033", "detalle")}`,
    JSON.stringify({ ...chain, notes: [note] }),
  );
}

/** The detail of the plan item, which is the only pending item in these fixtures. */
async function planItem(fs: MemFs) {
  const out = await index(fs);
  const item = out.pipeline.find((p) => p.file === D_PLAN);
  if (item === undefined)
    throw new Error(`el plan no está en el pipeline: ${JSON.stringify(out.pipeline)}`);
  return item;
}

describe("derivePipeline — cada eslabón de la precedencia, en su orden", () => {
  it("1 · una referencia histórica design no desplaza el bloqueo funcional", async () => {
    const item = await planItem(detailHub(detailPlan({ design: true, f1: "bloqueada" })));
    expect(item.detail.next).toBe("BLOQUEADA F1 — falta aplicar la migración 014");
    expect(item.detail.obligation).toBe(true);
  });

  it("2 · una fase bloqueada gana a la reconciliación pendiente y bloquea el route", async () => {
    const text = detailPlan({ f1: "bloqueada" });
    const fs = detailHub(text);
    seedObligation(fs, text);

    const item = await planItem(fs);
    expect(item.detail.next).toBe("BLOQUEADA F1 — falta aplicar la migración 014");
    expect(item.detail.obligation).toBe(true);
    expect(item.action).toMatchObject({
      kind: "blocked",
      command: null,
      code: "PLAN_PHASE_BLOCKED",
    });
  });

  it("2b · una fase bloqueada sin motivo declarado lo dice así", async () => {
    const text = detailPlan({ f1: "bloqueada" }).replace(
      "> Bloqueo: falta aplicar la migración 014\n",
      "",
    );
    const item = await planItem(detailHub(text));
    expect(item.detail.next).toBe("BLOQUEADA F1 — sin motivo declarado");
  });

  it("3 · la reconciliación pendiente gana al plan inconsistente, con salida ejecutable", async () => {
    // `done` con una fase pendiente es justo lo que hace `inconsistent`: si la
    // obligación no ganara, el tablero mandaría a reparar un plan que no está roto.
    const text = detailPlan({ header: [`> Baseline: ${D_SPEC}@${D_DIGEST}`, "> Estado: done"] });
    const fs = detailHub(text);
    seedObligation(fs, text);

    const item = await planItem(fs);
    expect(item.detail.next).toContain("COMPENSACIÓN VIGENTE por DEC-001 — revalidar F1");
    // El punto es el del plan HOY. La nota dijo F1/T1.1 y F1 está validada: ese
    // punto queda en el detalle de la obligación y no se ofrece como destino.
    expect(item.detail.next).toContain("retomá en F2 — la segunda");
    expect(item.detail.next).not.toContain("F1/T1.1");
    expect(item.detail.obligation).toBe(true);
    // Y nunca `command: null` por reconciliación: sin corrida abierta sobre el
    // plan, la salida es el comando que lo salda.
    expect(item.action).toEqual({
      kind: "continue",
      command: `aw settle prepare ${D_PLAN}`,
      mode: "settlement",
    });
    expect(item.command).toBe(`aw settle prepare ${D_PLAN}`);
  });

  it("4 · un legacy inconsistente sigue ejecutable en modo compatible, sin afirmar baseline", async () => {
    const item = await planItem(detailHub(detailPlan({ header: ["> Estado: done"] })));
    expect(item.detail.next).toBe(
      "el plan se declara done pero sus contadores no lo respaldan: reconciliar las tareas y fases acreditadas desde plan-exec",
    );
    expect(item.detail.obligation).toBe(false);
    expect(item.detail.warning?.code).toBe("BASELINE_LEGACY_UNSEALED");
    expect(item.action).toEqual({
      kind: "continue",
      command: `/w:plan-exec ${D_PLAN}`,
      mode: "compatible",
    });
  });

  it("5 · un baseline sin sello es warning de compatibilidad, no bloqueo", async () => {
    const item = await planItem(
      detailHub(detailPlan({ header: ["> Estado: open"], f2: "validada" })),
    );
    expect(item.detail.next).toBe("todo ejecutado: falta la validación final y el cierre");
    expect(item.detail.obligation).toBe(false);
    expect(item.detail.warning?.message).toContain("SIN SELLO DE BASELINE");
    expect(item.action).toMatchObject({ kind: "continue", mode: "compatible" });
  });

  it("5b · un baseline divergente entrega exactamente a plan-refine", async () => {
    const item = await planItem(detailHub(detailPlan(), D_SPEC_TEXT.replace("una.", "una,")));
    expect(item.detail.next).toContain("BASELINE DIVERGENTE");
    expect(item.detail.obligation).toBe(true);
    expect(item.action).toEqual({
      kind: "handoff",
      command: `/w:plan-refine ${D_PLAN}`,
      destination: "plan-refine",
      code: "BASELINE_DIVERGENT",
    });
  });

  it("5c · baseline malformado o spec ausente siempre bloquean, incluso si el plan es inconsistente", async () => {
    const malformed = await planItem(
      detailHub(
        detailPlan({
          header: [`> Baseline: ${D_SPEC}@no-es-un-sello`, "> Estado: done"],
        }),
      ),
    );
    expect(malformed.action).toMatchObject({
      kind: "blocked",
      command: null,
      code: "BASELINE_MALFORMED",
    });

    const missingSpec = await planItem(
      detailHub(
        detailPlan({
          header: [
            "> Derived from docs/specs/999-spec-ausente.md",
            "> Baseline: docs/specs/999-spec-ausente.md@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "> Estado: done",
          ],
        }),
      ),
    );
    expect(missingSpec.action).toMatchObject({
      kind: "blocked",
      command: null,
      code: "BASELINE_SPEC_ABSENT",
    });
  });

  it("6 · con todo validado y el sello alineado, lo que falta es la validación final", async () => {
    const item = await planItem(detailHub(detailPlan({ f2: "validada" })));
    expect(item.detail.next).toBe("todo ejecutado: falta la validación final y el cierre");
    expect(item.detail.obligation).toBe(false);
    expect(item.detail.progress).toBe("tareas 2/2 · fases 2/2");
  });

  it("7 · y si queda fase por validar, el paso es continuar por ella", async () => {
    const item = await planItem(detailHub(detailPlan()));
    expect(item.detail.next).toBe("continuar por la primera fase no validada");
    expect(item.detail.obligation).toBe(false);
  });
});

describe("derivePipeline — de una spec pendiente se dice su status y sus preguntas", () => {
  it("y nada que exija correr el motor del refine", async () => {
    const fs = hub();
    fs.file(
      "/cwd/docs/specs/015-spec-borrador.md",
      "---\nstatus: draft\n---\n\n# Spec\n\n## Open questions\n\n- ¿una?\n- ¿dos?\n",
    );

    const out = await index(fs);
    expect(out.pipeline[0]?.detail).toEqual({
      objective: "spec 015 — borrador",
      progress: "status draft, 2 pregunta(s) abierta(s)",
      next: "refinar hasta ready-for-plan",
      obligation: false,
    });
    // El tablero muestra UNA línea por ítem, así que el status y la cuenta de
    // preguntas que AC-05 le debe a una spec viajan en el título que ya imprime.
    expect(out.pipeline[0]?.summary).toBe("spec 015 — draft · 2 pregunta(s) abierta(s)");
  });

  it("una spec refinada y sin plan dice que le falta generarlo", async () => {
    const fs = hub();
    fs.file("/cwd/docs/specs/016-spec-lista.md", READY);

    const out = await index(fs);
    expect(out.pipeline[0]).toMatchObject({
      kind: "spec-unplanned",
      summary: "spec 016 — ready-for-plan · 0 pregunta(s) abierta(s)",
      detail: {
        progress: "status ready-for-plan, 0 pregunta(s) abierta(s)",
        next: "generar su plan",
        obligation: false,
      },
    });
  });
});

// ── the loose session leaves the pipeline and becomes a notice ───────────────

describe("buildAgentWorkflowIndex — una sesión suelta es un aviso, no trabajo del usuario", () => {
  it("una sesión con documento asociado no es suelta", async () => {
    const fs = hub();
    fs.file(
      "/cwd/.workflow/sessions/014-x-plan-exec/SESSION.md",
      "# SESSION\n\n## Objective\nejecutar\n\n## Origin\n- docs/plans/005-plan-x.md\n",
    );
    fs.file(
      "/cwd/.workflow/sessions/014-x-plan-exec/CHECKPOINT.md",
      "# CHECKPOINT\n\n## Completed\n- x\n",
    );

    const out = await index(fs);
    expect(out.loose_sessions).toEqual([]);
  });
});

// Una cadena de decisiones ILEGIBLE no es «sin obligaciones» (plan 042 · F1).
//
// El código decía esto mismo en un comentario y hacía lo contrario: caía a lista
// vacía, así que un índice corrupto se leía como pizarra limpia y dejaba cerrar
// un plan sobre compensación que nadie podía leer. Se reporta como lo que es —
// trabajo debido — y su acción es repararlo, porque repararlo ES el trabajo.

describe("una cadena ilegible deja el plan sin cerrar, nombrando el archivo", () => {
  const seedUnreadable = (fs: MemFs): void => {
    fs.file(`/cwd/${noteIndexPath("docs/decisions", "033", "detalle")}`, "{ esto no es json");
  };
  /** Un plan CERRADO: todas sus casillas, sus dos fases validadas y su cierre. */
  const donePlan = (): string =>
    detailPlan({
      f2: "validada",
      header: [
        `> Baseline: ${D_SPEC}@${D_DIGEST}`,
        "> Estado: done",
        "> Cierre: 2026-07-29 · sesión 134",
      ],
    });

  it("el plan cerrado deja de leerse cerrable y su pendiente nombra el índice", async () => {
    const text = donePlan();
    const fs = detailHub(text);
    seedUnreadable(fs);

    const out = await index(fs);
    const plan = out.plans.find((p) => p.file === D_PLAN);

    expect(plan?.reconciliation?.closable).toBe(false);
    expect(plan?.reconciliation?.pending[0]?.text).toContain("NOTE_INDEX_UNREADABLE");
    expect(plan?.reconciliation?.pending[0]?.text).toContain(
      noteIndexPath("docs/decisions", "033", "detalle"),
    );
    // Una pendiente fabricada no tiene punto que ninguna nota haya declarado, y
    // decirlo así es lo que impide que se lea como uno. La reparación viaja en
    // su propio campo, que es el que las salidas nombran.
    expect(plan?.reconciliation?.pending[0]?.declared_point).toBe(
      "sin nota: la pendiente la fabrica la composición",
    );
    expect(plan?.reconciliation?.pending[0]?.repair).toContain("reparalo a mano");
    // El documento dice `done` y el contrato no se puede leer: eso es `inconsistent`.
    expect(plan?.plan_state).toBe("inconsistent");
  });

  it("y una cadena legible sobre el mismo plan lo deja cerrar", async () => {
    const text = donePlan();
    const fs = detailHub(text);

    const plan = (await index(fs)).plans.find((p) => p.file === D_PLAN);

    expect(plan?.reconciliation?.closable).toBe(true);
    expect(plan?.plan_state).toBe("done");
  });
});

// F4 · T4.2 — la fila de un plan con compensación vigente. Salía `blocked` con
// `command: null`, que es un rechazo sin salida: el tablero decía que no se
// puede y no decía por dónde. Lo que se fija es que la salida existe siempre y
// que es la correcta de las dos según haya o no una corrida abierta.
describe("el ítem de un plan con compensación vigente siempre trae comando", () => {
  const OWING_SESSION = "144-deuda-plan-exec";

  function owing(): MemFs {
    const fs = new MemFs();
    fs.file("/cwd/.workflow/sessions/.keep", "");
    seedExecutedPlanOwingCompensation(fs);
    return fs;
  }

  /** Una sesión activa con una corrida de `plan-exec` fija sobre este plan. */
  function withOpenRun(fs: MemFs, folder = OWING_SESSION): MemFs {
    fs.file(
      `/cwd/.workflow/sessions/${folder}/SESSION.md`,
      "# SESSION\n\n## Objective\nejecutar\n\n## Type\nexec\n",
    );
    const run = withScope(newRunState("plan-exec", folder), {
      plan: OWING_PLAN,
      sources: ["hub"],
    });
    fs.file(`/cwd/.workflow/sessions/${folder}/${FLOW_RUN_STATE_FILE}`, serializeRunState(run));
    return fs;
  }

  async function owingItem(fs: MemFs) {
    const out = await index(fs);
    const item = out.pipeline.find((row) => row.file === OWING_PLAN);
    if (item === undefined) throw new Error("el plan no está en el pipeline");
    return item;
  }

  it("sin corrida abierta el comando es el que salda el plan", async () => {
    const item = await owingItem(owing());

    expect(item.detail.next).toContain("COMPENSACIÓN VIGENTE por DEC-001");
    expect(item.detail.next).toContain(OWING_TEXT);
    expect(item.detail.obligation).toBe(true);
    expect(item.command).toBe(`aw settle prepare ${OWING_PLAN}`);
    expect(item.action.kind).toBe("continue");
  });

  it("una sesión abierta de OTRO flujo no se vuelve la dueña del plan", async () => {
    const fs = owing();
    fs.file(
      "/cwd/.workflow/sessions/900-otra-cosa-quick/SESSION.md",
      "# SESSION\n\n## Objective\notra cosa\n\n## Type\nquick\n",
    );
    fs.file(
      `/cwd/.workflow/sessions/900-otra-cosa-quick/${FLOW_RUN_STATE_FILE}`,
      serializeRunState(newRunState("quick", "900-otra-cosa-quick")),
    );

    const out = await index(fs);
    const plan = out.plans.find((p) => p.file === OWING_PLAN);
    const item = out.pipeline.find((row) => row.file === OWING_PLAN);

    // Ninguna corrida de otro flujo fija un plan, así que ninguna lo tiene: el
    // tablero mandaba a adoptar la corrida de un tercero para saldar este plan.
    expect(plan?.holding_run).toBeNull();
    expect(item?.command).toBe(`aw settle prepare ${OWING_PLAN}`);
  });

  it("con la cadena ilegible el tablero nombra la reparación, no una fase", async () => {
    const fs = owing();
    // La cadena del linaje, corrompida: el contrato no compone, así que la
    // pendiente es la propia negativa y el plan no es cerrable.
    fs.file(`/cwd/${noteIndexPath("docs/decisions", "043", "deuda")}`, "{ esto no es json");

    const out = await index(fs);
    const plan = out.plans.find((row) => row.file === OWING_PLAN);
    const item = out.pipeline.find((row) => row.file === OWING_PLAN);

    expect(plan?.contract).toBeNull();
    expect(plan?.reconciliation?.closable).toBe(false);
    expect(item?.detail.next).toContain("LINAJE ILEGIBLE");
    // La frase que sirve: reparar el índice. Antes de esta prueba el tablero
    // decía «retomá en el cierre del plan» sobre un JSON roto.
    expect(item?.detail.next).toContain("reparalo a mano");
    expect(item?.detail.next).not.toContain("retomá en");
    // Y la fila sigue siendo una salida, no un bloqueo sin comando: un contrato
    // que no compone tiene una reparación, y una reparación es algo que se hace.
    expect(item?.action.kind).toBe("continue");
    expect(item?.command).not.toBeNull();
  });

  it("ninguna fila del tablero queda sin comando por reconciliación", async () => {
    for (const fs of [owing(), withOpenRun(owing())]) {
      const out = await index(fs);
      for (const item of out.pipeline) {
        // Ningún código de bloqueo del tablero habla de reconciliación: la
        // situación dejó de ser un bloqueo y pasó a ser una salida.
        const blocked = item.action.kind === "blocked" ? item.action.code : "";
        expect(blocked).not.toContain("RECONCILIATION");
      }
      const item = out.pipeline.find((row) => row.file === OWING_PLAN);
      expect(item?.command).not.toBeNull();
    }
  });
});
