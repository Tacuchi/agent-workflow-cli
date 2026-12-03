// Un hub del modelo de sesiones sigue funcionando con un aviso, y
// `aw hub migrate --documents` borra sus restos y commitea en la misma llamada:
// conserva specs, planes, números y relaciones, y no inventa un estado.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const SPEC = "docs/specs/003-spec-cupones.md";

const plan = (number: string, state: string, boxes: string[]) =>
  [
    `# Plan ${number} — cupones`,
    "",
    `> Derived from ${SPEC}`,
    state,
    "",
    "## Tasks",
    "",
    ...boxes.map((box, index) => `- [${box}] T1.${index + 1} — paso ${index + 1}`),
    "",
  ].join("\n");

const PLANS: Record<string, string> = {
  "docs/plans/010-plan-cerrado.md": plan("010", "> Estado: done", ["x", "x"]),
  "docs/plans/011-plan-con-sufijo.md": plan("011", "> Estado: done — 2026-07-27 · sesión 123", [
    "x",
  ]),
  "docs/plans/012-plan-sin-avance.md": plan("012", "> Estado: open", [" ", " "]),
  "docs/plans/013-plan-con-avance.md": plan("013", "> Estado: open", ["x", " "]),
  "docs/plans/014-plan-contradictorio.md": plan("014", "> Estado: open", ["x", "x"]),
};

describe("aw hub migrate --documents", () => {
  let hub: DocFlowHub;
  beforeEach(() => {
    hub = docFlowHub();
    writeFileSync(
      join(hub.root, SPEC),
      "---\nstatus: ready-for-plan\n---\n\n# Spec 003 — Cupones\n",
    );
    for (const [path, text] of Object.entries(PLANS)) writeFileSync(join(hub.root, path), text);
    const sessions = join(hub.root, ".workflow/sessions");
    mkdirSync(join(sessions, "281-modo-global-plan-exec"), { recursive: true });
    writeFileSync(join(sessions, "281-modo-global-plan-exec/SESSION.md"), "# SESSION\n");
    mkdirSync(join(sessions, "200-viejo-quick"), { recursive: true });
    writeFileSync(join(sessions, "200-viejo-quick/SESSION.md"), "# SESSION\n");
    writeFileSync(join(sessions, "200-viejo-quick/.closed"), "");
    writeFileSync(
      join(hub.root, ".workflow/HISTORY.md"),
      [
        "| 200 | viejo |",
        "",
        "## Publicaciones",
        "",
        "| Documento | Fecha | Comando |",
        "|-----------|-------|---------|",
        "| docs/research/007-research-borrado.md | 2026-05-02 | persist |",
        "",
      ].join("\n"),
    );
    mkdirSync(join(hub.root, ".workflow/compactions"), { recursive: true });
    writeFileSync(join(hub.root, ".workflow/compactions/plan-013.md"), "# compactación\n");
    writeFileSync(join(hub.root, ".workflow/claims.jsonl"), "{}\n");
    hub.checkpoint("hub del modelo de sesiones");
  });
  afterEach(() => hub.dispose());

  const read = (path: string) => readFileSync(join(hub.root, path), "utf8");
  const RESIDUE = [".workflow/sessions", ".workflow/HISTORY.md", ".workflow/claims.jsonl"];

  it("un hub con restos funciona: `status` avisa y nombra la limpieza, sin negarse", () => {
    const status = hub.aw(["status"]);
    expect(status.status, JSON.stringify(status.json)).toBe(0);
    const warnings = dataOf(status.json).warnings as { code: string; action: string }[];
    const leftovers = warnings.find((warning) => warning.code === "HUB_SESSION_LEFTOVERS");
    expect(leftovers?.action).toContain("aw hub migrate --documents");
    expect(JSON.stringify(status.json)).not.toContain("HUB_MIGRATION_REQUIRED");
    expect(hub.aw(["status", "--help"]).status).toBe(0);
    expect(hub.changed()).toEqual([]);
  });

  it("`--dry-run` dice qué borraría y qué planes reescribiría, sin escribir nada", () => {
    const result = hub.aw(["hub", "migrate", "--documents", "--dry-run"]);
    expect(result.status, JSON.stringify(result.json)).toBe(0);
    const view = dataOf(result.json);
    expect(view).toMatchObject({ written: false, commit: null });
    expect(view.removed).toEqual(RESIDUE);
    expect(view.open_runs).toEqual(["281-modo-global-plan-exec"]);
    expect((view.plans as { file: string; to: string }[]).map((p) => [p.file, p.to])).toEqual([
      ["docs/plans/011-plan-con-sufijo.md", "done"],
      ["docs/plans/012-plan-sin-avance.md", "ready"],
      ["docs/plans/013-plan-con-avance.md", "in-progress"],
    ]);
    expect((view.unresolved as { file: string }[]).map((p) => p.file)).toEqual([
      "docs/plans/014-plan-contradictorio.md",
    ]);
    expect(hub.changed()).toEqual([]);
    for (const path of RESIDUE) expect(existsSync(join(hub.root, path)), path).toBe(true);
  });

  it("borra los restos y commitea en una sola llamada; lo que no deduce lo deja y lo avisa", () => {
    const specBefore = read(SPEC);
    const ajeno = "docs/plans/010-plan-cerrado.md";
    writeFileSync(join(hub.root, ajeno), `${PLANS[ajeno]}\nnota sin commitear\n`);

    const applied = hub.aw(["hub", "migrate", "--documents"]);
    expect(applied.status, JSON.stringify(applied.json)).toBe(0);
    const data = dataOf(applied.json);
    expect(data.written).toBe(true);

    expect(read("docs/plans/011-plan-con-sufijo.md")).toMatch(
      /> Estado: done\n> Cierre: 2026-07-27/,
    );
    expect(read("docs/plans/012-plan-sin-avance.md")).toContain("> Estado: ready");
    expect(read("docs/plans/013-plan-con-avance.md")).toContain(
      "> Estado: in-progress\n> Próximo paso: T1.2 — paso 2",
    );
    // Lo que no se puede deducir queda como estaba, y el aviso dice qué elegir.
    expect(read("docs/plans/014-plan-contradictorio.md")).toBe(
      PLANS["docs/plans/014-plan-contradictorio.md"],
    );
    const warnings = data.warnings as { code: string; message: string }[];
    expect(warnings.map((warning) => warning.code)).toEqual(["PLAN_STATE_UNRESOLVED"]);
    expect(warnings[0]?.message).toContain("014-plan-contradictorio.md");
    for (const path of Object.keys(PLANS)) {
      expect(read(path)).toContain(`> Derived from ${SPEC}`);
    }
    expect(read(SPEC)).toBe(specBefore);
    for (const gone of RESIDUE) expect(existsSync(join(hub.root, gone)), gone).toBe(false);
    expect(existsSync(join(hub.root, ".workflow/compactions/plan-013.md"))).toBe(true);

    // Un único commit con lo que la limpieza tocó, y nada ajeno.
    const commit = data.commit as { message: string; paths: string[] };
    expect(hub.git("log", "-1", "--format=%s").trim()).toBe(commit.message);
    const committed = hub.git("show", "--name-only", "--format=", "HEAD").trim().split("\n");
    expect(committed).not.toContain(SPEC);
    expect(committed).not.toContain(ajeno);
    expect(committed).toContain("docs/plans/012-plan-sin-avance.md");
    expect(hub.changed()).toEqual([ajeno]);

    // Sin restos, `status` ya no avisa.
    const status = hub.aw(["status", "--detail"]);
    expect(status.status, JSON.stringify(status.json)).toBe(0);
    expect(JSON.stringify(status.json)).not.toContain("HUB_SESSION_LEFTOVERS");
    const plans = dataOf(status.json).plans as { number: string; declared_state: string }[];
    expect(
      plans.filter((p) => p.number !== "014").map((p) => [p.number, p.declared_state]),
    ).toEqual([
      ["010", "done"],
      ["011", "done"],
      ["012", "ready"],
      ["013", "in-progress"],
    ]);

    // Repetirla no tiene nada que hacer.
    const again = dataOf(hub.aw(["hub", "migrate", "--documents"]).json);
    expect(again).toMatchObject({ removed: [], plans: [], commit: null });
  });
});
