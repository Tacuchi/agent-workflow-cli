// Plan-exec sin estado guardado: el commit de rutas exactas sale en una llamada,
// el lote se cierra sobre el plan tal como está y sólo la salida de una
// validación pasa sus fases a validada. Lo que el CLI nota y deja seguir sale en
// warnings. Todo sobre un repo git temporal y el binario construido.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitCliAdapter } from "../../src/adapters/git-cli.js";
import { NodeFileSystem } from "../../src/adapters/node-file-system.js";
import { NodeProcess } from "../../src/adapters/node-process.js";
import { parseBatchEvidence } from "../../src/application/parsers/batch-evidence.js";
import { ensureUnit, planUnit } from "../../src/application/plan-run/units.js";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const PLAN = "docs/plans/012-plan-cupones.md";
const PLAN_TEXT = [
  "# Plan 012 — cupones",
  "",
  "> Standalone: prueba de ejecución",
  "> Estado: ready",
  "> Límite de ejecución: checkout",
  "",
  "## Tasks",
  "",
  "### F1 — El carrito acepta un cupón",
  "> Estado: pendiente",
  "> Fuentes: app",
  "",
  "**Resultado:** el total baja.",
  "- [ ] T1.1 — aplicar el cupón _(fuentes: app)_",
  "**Validación de fase:** `npx vitest run tests/cupon.test.ts` pasa.",
  "**Condición de salida:** `npx vitest run tests/cupon.test.ts` pasa.",
  "",
  "### F2 — El cupón vence",
  "> Estado: pendiente",
  "> Fuentes: app",
  "",
  "**Resultado:** un cupón vencido no descuenta.",
  "- [ ] T2.1 — vencer el cupón al cerrar el día _(fuentes: app)_",
  "**Validación de fase:** `npx vitest run tests/vence.test.ts` pasa.",
  "**Condición de salida:** `npx vitest run tests/vence.test.ts` pasa.",
  "",
  "## Execution batches",
  "",
  "- B1 · isolated · F1",
  "- B2 · isolated · F2",
  "",
  "## Validations",
  "",
  "- AC-01: `npx vitest run tests/cupon.test.ts` cubre el descuento.",
  "",
].join("\n");

describe("plan-exec sin sesión: commit en una llamada, cierre de lote y estados del plan", () => {
  let hub: DocFlowHub;
  let app: string;
  const appGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

  beforeEach(() => {
    hub = docFlowHub();
    app = join(hub.root, "..", "app");
    mkdirSync(app);
    appGit("init", "-q", "-b", "main");
    appGit("config", "user.email", "t@example.invalid");
    appGit("config", "user.name", "t");
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 0;\n");
    writeFileSync(join(app, "otro.ts"), "export const otro = 0;\n");
    appGit("add", ".");
    appGit("commit", "-q", "-m", "base");
    writeFileSync(join(hub.root, PLAN), PLAN_TEXT);
    hub.checkpoint("plan");
  });
  afterEach(() => hub.dispose());

  const commitArgs = (message: string, ...paths: string[]) => [
    "--source",
    "app",
    "--message",
    message,
    ...(paths.length > 0 ? paths : ["cupon.ts"]).flatMap((path) => ["--path", path]),
  ];
  const closeBatch = (batch: string, body: unknown, extra: string[] = []) =>
    hub.aw(
      ["flow", "close-batch", "--plan", PLAN, "--batch", batch, ...extra],
      JSON.stringify(body),
    );
  const commits = () => appGit("rev-list", "--count", "HEAD").trim();
  const codeOf = (json: Record<string, unknown>) => (json.error as { code: string }).code;
  const warningCodes = (json: Record<string, unknown>) =>
    ((dataOf(json).warnings ?? json.warnings ?? []) as { code: string }[]).map((w) => w.code);
  const passing = (command: string) => [{ command, passed: true, output: "Tests 3 passed (3)" }];

  it("commitea rutas exactas en una llamada, con un mensaje de varias líneas", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 10;\n");
    writeFileSync(join(app, "otro.ts"), "export const otro = 1;\n");
    const done = hub.aw(["flow", "commit", ...commitArgs("feat: aplica el cupón\n\nCon tope.")]);
    expect(done.status, JSON.stringify(done.json)).toBe(0);
    const data = dataOf(done.json);
    expect(data.paths).toEqual(["cupon.ts"]);
    expect(data.branch).toBe("main");
    expect(data.warnings).toBeUndefined();
    expect(commits()).toBe("2");
    expect(appGit("log", "-1", "--format=%B").trim()).toBe("feat: aplica el cupón\n\nCon tope.");
    // Sólo la ruta nombrada: el resto del árbol queda como estaba.
    expect(appGit("status", "--porcelain").trim()).toBe("M otro.ts");
  });

  it("rechaza una ruta inexistente y una sin cambios sin commitear nada", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 10;\n");
    const missing = hub.aw([
      "flow",
      "commit",
      ...commitArgs("feat: x", "cupon.ts", "no-existe.ts"),
    ]);
    expect(missing.status).toBe(1);
    expect(codeOf(missing.json)).toBe("COMMIT_PATH_MISSING");
    expect((dataOf(missing.json) as { action?: string }).action).toBeTruthy();
    const unchanged = hub.aw(["flow", "commit", ...commitArgs("feat: x", "cupon.ts", "otro.ts")]);
    expect(unchanged.status).toBe(1);
    expect(codeOf(unchanged.json)).toBe("COMMIT_PATH_UNCHANGED");
    expect(commits()).toBe("1");

    // Un rechazo lleva sus avisos junto al error, en el mismo sobre.
    const both = hub.aw(["flow", "commit", ...commitArgs("feat: x", "otro.ts"), "--approval", "x"]);
    expect(both.status).toBe(1);
    expect(both.json).toMatchObject({
      ok: false,
      error: { code: "COMMIT_PATH_UNCHANGED" },
      warnings: [{ code: "FLAG_IGNORED" }],
    });
  });

  it("un --approval sobrante se ignora con aviso y propose-commit responde RENAMED", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 10;\n");
    const renamed = hub.aw(["flow", "propose-commit", ...commitArgs("feat: cupón")]);
    expect(renamed.status).toBe(1);
    expect(codeOf(renamed.json)).toBe("RENAMED");
    expect(JSON.stringify(renamed.json)).toContain("flow commit");
    expect(commits()).toBe("1");

    const done = hub.aw(["flow", "commit", ...commitArgs("feat: cupón"), "--approval", "sha256:x"]);
    expect(done.status, JSON.stringify(done.json)).toBe(0);
    expect(warningCodes(done.json)).toEqual(["FLAG_IGNORED"]);
    expect(commits()).toBe("2");
  });

  it("cierra lotes sobre el plan tal como está, con casillas marcadas a mano y sin digest de lectura", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 10;\n");
    const hash = dataOf(hub.aw(["flow", "commit", ...commitArgs("feat: cupón")]).json)
      .hash as string;
    const evidence = {
      validated: "vitest cupon.test.ts 3/3",
      external: "despliegue sin comprobar",
    };

    const failing = closeBatch("B1", {
      validations: [
        { command: "npx vitest run tests/cupon.test.ts", passed: false, output: "1 failed" },
      ],
      evidence,
      commits: { app: hash },
    });
    expect(failing.status).toBe(1);
    expect(codeOf(failing.json)).toBe("PLAN_RUN_VALIDATION_FAILED");
    expect(readFileSync(join(hub.root, PLAN), "utf8")).toBe(PLAN_TEXT);

    const closed = closeBatch(
      "B1",
      {
        validations: passing("npx vitest run tests/cupon.test.ts"),
        evidence,
        commits: { app: hash },
      },
      ["--read-digest", "sha256:viejo"],
    );
    expect(closed.status, JSON.stringify(closed.json)).toBe(0);
    expect(warningCodes(closed.json)).toEqual(["FLAG_IGNORED"]);
    expect(dataOf(closed.json).validated).toBe(true);
    const text = readFileSync(join(hub.root, PLAN), "utf8");
    expect(text).toContain(
      "> Estado: in-progress\n> Próximo paso: T2.1 — vencer el cupón al cerrar el día",
    );
    expect(text).toContain("- [x] T1.1 — aplicar el cupón");
    expect(text).toContain("- [ ] T2.1");
    const evidenceRead = parseBatchEvidence(text);
    expect(evidenceRead.problems).toEqual([]);
    expect(evidenceRead.groups).toHaveLength(1);
    expect(evidenceRead.groups[0]?.lines).toBeLessThanOrEqual(5);
    expect(evidenceRead.groups[0]?.commits).toBe(`app ${hash.slice(0, 12)}`);
    // El plan cerrado por el CLI pasa su propio lint.
    const lint = hub.aw(["plan", "lint", PLAN]);
    expect((dataOf(lint.json).violations as unknown[]) ?? []).toEqual([]);

    // La persona marca la casilla a mano: el cierre lee el plan como quedó.
    writeFileSync(
      join(hub.root, PLAN),
      readFileSync(join(hub.root, PLAN), "utf8").replace("- [ ] T2.1", "- [x] T2.1"),
    );
    const second = closeBatch("B2", {
      validations: passing("npx vitest run tests/vence.test.ts"),
      evidence: { validated: "vitest vence.test.ts 2/2" },
      commits: {},
    });
    expect(second.status, JSON.stringify(second.json)).toBe(0);
    const finished = hub.aw(
      ["flow", "finish", "--plan", PLAN, "--read-digest", "sha256:viejo"],
      JSON.stringify({ validations: passing("npm test") }),
    );
    expect(finished.status, JSON.stringify(finished.json)).toBe(0);
    expect(warningCodes(finished.json)).toEqual(["FLAG_IGNORED"]);
    const final = readFileSync(join(hub.root, PLAN), "utf8");
    expect(final).toMatch(/> Estado: done\n> Cierre: \d{4}-\d{2}-\d{2}/);
    expect(final).not.toContain("Próximo paso");

    // Ningún recorrido dejó archivos fuera de las fuentes, el plan y docs/.
    expect(hub.changed()).toEqual([PLAN]);
    expect(hub.sessionResidue()).toEqual([]);
  });

  it("sin validación declarada el lote se escribe con aviso y sus fases no pasan a validada", () => {
    const silent = closeBatch("B1", {
      validations: [{ command: "npx vitest run tests/cupon.test.ts", passed: true, output: "" }],
      evidence: { validated: "afirmado sin salida" },
      commits: {},
    });
    expect(silent.status, JSON.stringify(silent.json)).toBe(0);
    expect(warningCodes(silent.json)).toEqual(["PLAN_RUN_VALIDATION_MISSING"]);
    expect(dataOf(silent.json).validated).toBe(false);
    const text = readFileSync(join(hub.root, PLAN), "utf8");
    expect(text).toContain("- [x] T1.1 — aplicar el cupón");
    expect(text).toContain("### F1 — El carrito acepta un cupón\n> Estado: pendiente");
    expect(text).toContain("> Estado: in-progress");
    expect(parseBatchEvidence(text).groups).toHaveLength(1);

    // Sin la fase validada, el plan no se sella done: aviso y queda como está.
    const before = readFileSync(join(hub.root, PLAN), "utf8");
    const finish = hub.aw(["flow", "finish", "--plan", PLAN], JSON.stringify({ validations: [] }));
    expect(finish.status, JSON.stringify(finish.json)).toBe(0);
    expect(warningCodes(finish.json)).toEqual([
      "PLAN_RUN_VALIDATION_MISSING",
      "PLAN_RUN_PHASES_PENDING",
    ]);
    expect(dataOf(finish.json)).toMatchObject({ state: "in-progress", written: false });
    expect(JSON.stringify(finish.json)).toContain("F1, F2");
    expect(readFileSync(join(hub.root, PLAN), "utf8")).toBe(before);
  });

  it("un lote ya validado se vuelve a cerrar con aviso y su evidencia reemplaza la anterior", () => {
    const body = (validated: string) => ({
      validations: passing("npx vitest run tests/cupon.test.ts"),
      evidence: { validated },
      commits: {},
    });
    expect(closeBatch("B1", body("primera corrida")).status).toBe(0);
    const again = closeBatch("B1", body("segunda corrida"));
    expect(again.status, JSON.stringify(again.json)).toBe(0);
    expect(warningCodes(again.json)).toEqual(["PLAN_RUN_BATCH_CLOSED"]);
    const text = readFileSync(join(hub.root, PLAN), "utf8");
    const evidence = parseBatchEvidence(text);
    expect(evidence.problems).toEqual([]);
    expect(evidence.groups).toHaveLength(1);
    expect(text).toContain("  - Validado: segunda corrida");
    expect(text).not.toContain("primera corrida");
  });

  it("un plan cerrado no se toca: close-batch y finish avisan y no escriben", () => {
    const closed = PLAN_TEXT.replace("> Estado: ready", "> Estado: done");
    writeFileSync(join(hub.root, PLAN), closed);
    const batch = closeBatch("B1", {
      validations: passing("npx vitest run tests/cupon.test.ts"),
      evidence: { validated: "x" },
      commits: {},
    });
    expect(batch.status, JSON.stringify(batch.json)).toBe(0);
    expect(warningCodes(batch.json)).toEqual(["PLAN_RUN_STATE_INVALID"]);
    expect(dataOf(batch.json)).toMatchObject({ written: false, state: "done" });
    const finish = hub.aw(
      ["flow", "finish", "--plan", PLAN],
      JSON.stringify({ validations: passing("npm test") }),
    );
    expect(finish.status, JSON.stringify(finish.json)).toBe(0);
    expect(warningCodes(finish.json)).toEqual(["PLAN_RUN_STATE_INVALID"]);
    expect(dataOf(finish.json)).toMatchObject({ written: false, state: "done" });
    expect(readFileSync(join(hub.root, PLAN), "utf8")).toBe(closed);
  });

  it("finish sobre un plan ready con todas sus fases validadas lo cierra con aviso", () => {
    writeFileSync(
      join(hub.root, PLAN),
      PLAN_TEXT.replaceAll("> Estado: pendiente", "> Estado: validada"),
    );
    const finished = hub.aw(
      ["flow", "finish", "--plan", PLAN],
      JSON.stringify({ validations: passing("npm test") }),
    );
    expect(finished.status, JSON.stringify(finished.json)).toBe(0);
    expect(warningCodes(finished.json)).toEqual(["PLAN_RUN_STATE_INVALID"]);
    expect(dataOf(finished.json)).toMatchObject({ state: "done", written: true });
    expect(readFileSync(join(hub.root, PLAN), "utf8")).toMatch(/> Estado: done\n> Cierre: /);
  });

  it("la evidencia larga se escribe completa con aviso y un plan draft se cierra con aviso", () => {
    writeFileSync(join(hub.root, PLAN), PLAN_TEXT.replace("> Estado: ready", "> Estado: draft"));
    const closed = closeBatch("B1", {
      validations: passing("npx vitest run tests/cupon.test.ts"),
      evidence: {
        validated: "vitest 3/3\nlint verde\nbuild verde",
        pending: "revisar textos\nrevisar ayuda",
      },
      commits: {},
    });
    expect(closed.status, JSON.stringify(closed.json)).toBe(0);
    expect(warningCodes(closed.json).sort()).toEqual([
      "DOC_FLOW_PLAN_NOT_EXECUTABLE",
      "PLAN_BATCH_EVIDENCE_TOO_LONG",
    ]);
    const text = readFileSync(join(hub.root, PLAN), "utf8");
    expect(text).toContain("  - Validado: vitest 3/3 lint verde build verde");
    expect(text).toContain("  - Pendiente: revisar textos revisar ayuda");
    expect(text).toContain("### F1 — El carrito acepta un cupón\n> Estado: validada");
  });

  it("finish sin validación declarada cierra el plan con aviso", () => {
    writeFileSync(
      join(hub.root, PLAN),
      PLAN_TEXT.replace("> Estado: ready", "> Estado: in-progress").replaceAll(
        "> Estado: pendiente",
        "> Estado: validada",
      ),
    );
    const finished = hub.aw(["flow", "finish", "--plan", PLAN], JSON.stringify({}));
    expect(finished.status, JSON.stringify(finished.json)).toBe(0);
    expect(warningCodes(finished.json)).toEqual(["PLAN_RUN_VALIDATION_MISSING"]);
    expect(readFileSync(join(hub.root, PLAN), "utf8")).toMatch(/> Estado: done\n> Cierre: /);
  });

  it("los avisos salen también en la salida humana sin cambiar el código de salida", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 10;\n");
    const text = hub.awText(["flow", "commit", ...commitArgs("feat: cupón"), "--approval", "x"]);
    expect(text).toMatch(/^commit [0-9a-f]{40} en /);
    expect(text).toContain("Avisos:\n- FLAG_IGNORED: --approval ya no hace falta");
    expect(text).toContain("  Acción: quitá --approval");
    expect(commits()).toBe("2");
  });

  it("las unidades se identifican por plan y lote, sin sesión", async () => {
    const git = new GitCliAdapter(new NodeProcess());
    const unit = planUnit({
      worktreesRoot: join(tmpdir(), `aw-units-${process.pid}-${Date.now()}`),
      hubKey: "hub-1234",
      alias: "app",
      plan: "012",
      batch: "B1",
    });
    expect(unit.branch).toBe("aw/hub-1234/plan-012-b1");
    const first = await ensureUnit(new NodeFileSystem(), git, app, unit, "main");
    expect(first.created).toBe(true);
    const again = await ensureUnit(new NodeFileSystem(), git, app, unit, "main");
    expect(again.created).toBe(false);
    appGit("worktree", "remove", "--force", unit.path);
  });
});
