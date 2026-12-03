import { describe, expect, it } from "vitest";
import { parseHubBlock } from "../../src/application/parsers/hub-block.js";
import { blockFromParsed, renderHubBlock } from "../../src/application/render/hub-block.js";

// Fidelity of the managed block: what a person writes inside it must neither be
// adopted as CLI data nor disappear when the block is rewritten (S029/AC-01,
// AC-02, AC-09). The block stays CLI property — these tests do not make it
// editable, they make its rewrite faithful.

const BASE = {
  proyecto: "X",
  fuentes: [{ alias: "core", path: "/p", main_branch: "main" }],
  stack: {},
  lastActivity: "2026-01-01 00:00",
} as const;

const NOTA = "- Nota: revisar el changelog antes del release";

/** parse → render, the round-trip every reconcile performs. */
function rewrite(block: string): string {
  const parsed = parseHubBlock(block);
  if (!parsed) throw new Error("expected parsed block");
  return blockFromParsed(parsed);
}

describe("project-block · el bloque no adopta lo ajeno (AC-01)", () => {
  it("una nota escrita DENTRO de la sección de ramas no se vuelve una rama de trabajo", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace("  - core: feature/x", `  - core: feature/x\n${NOTA}`);

    const parsed = parseHubBlock(dirty);
    expect(parsed?.working_branches).toEqual({ core: "feature/x" });
    expect(parsed?.preserved_lines).toEqual([{ slot: "status:working", text: NOTA }]);
  });

  it("y la reescritura NO la re-emite anidada bajo el encabezado de ramas", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace("  - core: feature/x", `  - core: feature/x\n${NOTA}`);

    const rewritten = rewrite(dirty);
    expect(rewritten).toContain(`\n${NOTA}`);
    expect(rewritten).not.toContain(`  ${NOTA}`);
  });

  it("una entrada anidada con un alias que ninguna fuente declara no entra como rama", () => {
    const clean = renderHubBlock({
      ...BASE,
      workingBranches: { core: "feature/x" },
      qaBranches: { core: "desarrollo" },
    });
    // `plugin` salió de la tabla de Fuentes: su entrada es un residuo del CLI.
    const stale = clean
      .replace("  - core: feature/x", "  - core: feature/x\n  - plugin: feature/b")
      .replace("  - core: desarrollo", "  - core: desarrollo\n  - plugin: qa/plugin");

    const parsed = parseHubBlock(stale);
    expect(parsed?.working_branches).toEqual({ core: "feature/x" });
    expect(parsed?.qa_branches).toEqual({ core: "desarrollo" });
    // No desaparece en silencio: la pérdida se declara.
    expect(parsed?.dropped_lines).toEqual(["  - plugin: feature/b", "  - plugin: qa/plugin"]);
    expect(rewrite(stale)).not.toContain("plugin");
  });

  it("un default con un rol inexistente tampoco se adopta, y se declara", () => {
    const clean = renderHubBlock({ ...BASE, defaultBranches: { principal: "main" } });
    const dirty = clean.replace("  - principal: main", "  - principal: main\n  - inventado: nope");

    const parsed = parseHubBlock(dirty);
    expect(parsed?.default_branches).toEqual({ principal: "main" });
    expect(parsed?.dropped_lines).toEqual(["  - inventado: nope"]);
  });
});

describe("project-block · el bloque no borra lo ajeno (AC-02)", () => {
  it("conserva una nota escrita ANTES del encabezado de ramas, en su lugar", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace(
      "- Ramas de trabajo actuales:",
      `${NOTA}\n- Ramas de trabajo actuales:`,
    );

    const rewritten = rewrite(dirty);
    expect(rewritten).toContain(`${NOTA}\n- Ramas de trabajo actuales:`);
  });

  it("traslada las notas de los slots legacy de actividad e historial al final de Status", () => {
    const clean = renderHubBlock({ ...BASE, historicoPath: ".workflow/HISTORY.md" }).replace(
      "- Histórico:",
      `- Última actividad: 2026-01-01 00:00\n${NOTA}\n- Histórico:`,
    );
    const rewritten = rewrite(clean);
    expect(rewritten).not.toContain("Última actividad:");
    expect(rewritten).not.toContain("- Histórico:");
    expect(rewritten).toContain(NOTA);
    expect(rewrite(rewritten)).toBe(rewritten);
  });

  it("conserva una nota escrita DESPUÉS de «Histórico»", () => {
    const clean = renderHubBlock({ ...BASE, historicoPath: ".workflow/HISTORY.md" });
    const dirty = clean.replace(
      "- Histórico: `.workflow/HISTORY.md`",
      `- Histórico: \`.workflow/HISTORY.md\`\n${NOTA}`,
    );
    expect(rewrite(dirty)).toContain(NOTA);
    expect(rewrite(dirty)).not.toContain("- Histórico:");
  });

  it("conserva notas en las secciones Fuentes y Stack", () => {
    const clean = renderHubBlock({ ...BASE, stack: { language: "TypeScript" } });
    const dirty = clean
      .replace(
        "| core | /p | main |",
        "| core | /p | main |\n\nLas rutas son locales a mi máquina.",
      )
      .replace("- Lenguaje: TypeScript", "- Lenguaje: TypeScript\n- Infra: k8s");

    const rewritten = rewrite(dirty);
    expect(rewritten).toContain("Las rutas son locales a mi máquina.");
    expect(rewritten).toContain("- Infra: k8s");
    // Y la nota de Stack no se cuela como parte del stack detectado.
    expect(parseHubBlock(dirty)?.stack).toEqual({ language: "TypeScript" });
  });

  it("no duplica los placeholders que el propio render emite", () => {
    const empty = renderHubBlock({ proyecto: "", fuentes: [], stack: {} });
    const rewritten = rewrite(empty);
    expect(rewritten.split("Sin fuentes declaradas")).toHaveLength(2);
    expect(rewritten.split("Stack sin detectar")).toHaveLength(2);
    expect(parseHubBlock(empty)?.preserved_lines).toBeUndefined();
  });
});

describe("project-block · idempotencia y compatibilidad (AC-09, AC-10)", () => {
  it("una tabla heredada de cuatro columnas se lee, declara la edición manual y se reescribe con tres", () => {
    const clean = renderHubBlock({
      ...BASE,
      workingBranches: { core: "feature/real" },
    });
    expect(clean).toContain(
      "| Alias | Path | Rama principal |\n|---|---|---|\n| core | /p | main |\n",
    );
    const legacy = clean.replace(
      "| Alias | Path | Rama principal |\n|---|---|---|\n| core | /p | main |",
      "| Alias | Path | Rama principal | Rama de trabajo |\n|---|---|---|---|\n| core | /p | main | main |",
    );
    expect(parseHubBlock(legacy)?.working_branches).toEqual({ core: "feature/real" });
    expect(parseHubBlock(legacy)?.dropped_lines).toEqual(["| core | /p | main | main |"]);
    const rewritten = rewrite(legacy);
    expect(rewritten).toBe(clean);
    expect(rewritten).not.toContain("Rama de trabajo |");
  });

  it("la nota de rutas (local) aparece solo si una fuente la usa, una vez, y la reescritura es un punto fijo", () => {
    const withoutLocal = renderHubBlock(BASE);
    expect(withoutLocal).not.toContain("Rutas `(local)`");
    const withLocal = renderHubBlock({
      ...BASE,
      fuentes: [
        ...BASE.fuentes,
        { alias: "app", path: "/q", declared_path: "(local)", main_branch: null },
      ],
    });
    expect(withLocal).toContain(
      "| app | (local) |  |\n\nRutas `(local)`: viven en `.workflow/local.json` de cada máquina; `aw source list` las muestra.",
    );
    expect(rewrite(withLocal)).toBe(withLocal);
    expect(rewrite(rewrite(withLocal)).match(/Rutas `\(local\)`/g)).toHaveLength(1);
  });

  it("la sección agent-workflow orienta con punteros, conserva la nota de una persona y no se duplica", () => {
    const clean = renderHubBlock(BASE);
    expect(clean).toContain(
      "## agent-workflow\n\n- Estado y pendientes: `aw status`; cómo retomar: `aw resume`.\n- `docs/` es la zona permanente: specs, planes y entregables.\n- `.workflow/` es interno del CLI: no se edita a mano.\n",
    );
    expect(clean).not.toContain("sessions/");
    const noted = clean.replace("no se edita a mano.\n", `no se edita a mano.\n${NOTA}\n`);
    expect(parseHubBlock(noted)?.preserved_lines).toEqual([{ slot: "agent-workflow", text: NOTA }]);
    expect(rewrite(noted)).toBe(noted);
    expect(rewrite(noted).match(/## agent-workflow/g)).toHaveLength(1);
  });

  it("un bloque anterior a la 35 suelta la línea de sesiones al reescribirse, sin tomarla por nota", () => {
    const clean = renderHubBlock(BASE);
    const old = clean.replace(
      "- `.workflow/` es interno del CLI",
      "- `.workflow/sessions/` es interno del CLI",
    );
    expect(old).toContain("sessions/");
    expect(parseHubBlock(old)?.preserved_lines ?? []).toEqual([]);
    expect(rewrite(old)).toBe(clean);
  });

  it("un bloque limpio no gana campos nuevos ni cambia al reescribirse", () => {
    const clean = renderHubBlock({
      ...BASE,
      defaultBranches: { principal: "main" },
      workingBranches: { core: "feature/x" },
      qaBranches: { core: "desarrollo" },
    });
    const parsed = parseHubBlock(clean);
    expect(parsed).not.toHaveProperty("preserved_lines");
    expect(parsed).not.toHaveProperty("dropped_lines");
    expect(rewrite(clean)).toBe(clean);
  });

  it("un bloque con notas ajenas es un punto fijo: la segunda reescritura no cambia nada", () => {
    const clean = renderHubBlock({
      ...BASE,
      workingBranches: { core: "feature/x" },
      qaBranches: { core: "desarrollo" },
      historicoPath: ".workflow/HISTORY.md",
    });
    const dirty = clean
      .replace("- Ramas de trabajo actuales:", `${NOTA}\n- Ramas de trabajo actuales:`)
      .replace("  - core: feature/x", "  - core: feature/x\n- Otra nota: pendiente")
      .replace("- Histórico:", "- Recordatorio: avisar al equipo\n- Histórico:");

    const once = rewrite(dirty);
    const twice = rewrite(once);
    expect(twice).toBe(once);
    for (const nota of [NOTA, "- Otra nota: pendiente", "- Recordatorio: avisar al equipo"]) {
      expect(once).toContain(nota);
    }
  });
});

describe("project-block · una sección propia dentro del bloque sobrevive (AC-02)", () => {
  // Las cuatro secciones del bloque se leen POR NOMBRE, así que todo lo que
  // viviera bajo otro `##` era invisible para el parser y simplemente no volvía
  // — y un `##` es la forma más natural en que una persona agrega contenido
  // propio a un bloque Markdown.
  const NOTAS = ["## Notas", "", "Esto lo escribí yo y me importa."].join("\n");

  it("se conserva y vuelve completa, encabezado incluido", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace(
      "<!-- WORKFLOW-HUB-END -->",
      `${NOTAS}\n\n<!-- WORKFLOW-HUB-END -->`,
    );

    const parsed = parseHubBlock(dirty);
    expect(parsed?.preserved_lines).toEqual([
      { slot: "trailing", text: "## Notas" },
      { slot: "trailing", text: "" },
      { slot: "trailing", text: "Esto lo escribí yo y me importa." },
    ]);
    expect(rewrite(dirty)).toContain("Esto lo escribí yo y me importa.");
  });

  it("también cuando está EN MEDIO de las secciones que el bloque sí posee", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace("## Status", `${NOTAS}\n\n## Status`);
    const rewritten = rewrite(dirty);
    expect(rewritten).toContain("## Notas");
    expect(rewritten).toContain("Esto lo escribí yo y me importa.");
    // Y lo que el bloque sí posee sigue en su lugar.
    expect(rewritten).toContain("  - core: feature/x");
  });

  it("y la segunda reescritura no la mueve ni la duplica", () => {
    const clean = renderHubBlock({ ...BASE, workingBranches: { core: "feature/x" } });
    const dirty = clean.replace(
      "<!-- WORKFLOW-HUB-END -->",
      `${NOTAS}\n\n<!-- WORKFLOW-HUB-END -->`,
    );
    const once = rewrite(dirty);
    expect(rewrite(once)).toBe(once);
    expect(once.match(/## Notas/g)).toHaveLength(1);
  });
});

it("Pipeline es sección propia después de Status y conserva una nota sin adoptarla", () => {
  const block = renderHubBlock({ ...BASE, pipeline: { core: { build: "npm run build" } } });
  const annotated = block.replace(
    "- core: build `npm run build`",
    "- core: build `npm run build`\nNota del equipo",
  );
  expect(annotated.indexOf("## Pipeline")).toBeGreaterThan(annotated.indexOf("## Status"));
  expect(parseHubBlock(annotated)?.preserved_lines).toContainEqual({
    slot: "pipeline",
    text: "Nota del equipo",
  });
  expect(rewrite(annotated)).toContain("- core: build `npm run build`\nNota del equipo");
});
