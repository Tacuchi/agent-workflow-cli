// Los únicos rechazos de política que quedan, cada uno disparado de verdad
// sobre un hub temporal con el binario construido: nombran su causa y una
// acción siguiente, y no tocan nada. Lo que antes también rechazaba sale como
// aviso y el acto termina. Los errores de uso (un argumento que falta, una
// entrada ilegible) no son política y no entran en este inventario.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

const PLAN = "docs/plans/012-plan-cupones.md";
const PLAN_TEXT = [
  "# Plan 012 — cupones",
  "",
  "> Standalone: prueba de rechazos",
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
  "## Execution batches",
  "",
  "- B1 · isolated · F1",
  "",
  "## Validations",
  "",
  "- AC-01: `npx vitest run tests/cupon.test.ts` cubre el descuento.",
  "",
].join("\n");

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

type Json = Record<string, unknown>;

interface Refusal {
  /** What the person tried, in words. */
  attempt: string;
  code: string;
  /** Runs the attempt against the fixture. */
  run: () => { status: number | null; json: Json };
  /** A fragment of the message that names the cause. */
  cause: string;
  /** Where this refusal carries its next action, and a fragment of it. */
  action: (json: Json) => string | undefined;
  actionNames: string;
}

/** The next action of a hybrid failure: `data.action`, as every `failSemantic` carries it. */
const dataAction = (json: Json) => dataOf(json).action as string | undefined;
const messageOf = (json: Json) => (json.error as { message: string }).message;

describe("inventario de rechazos: sólo la política rechaza, con causa y acción", () => {
  let hub: DocFlowHub;
  let app: string;
  const appGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString().trim();
  const commit = (paths: string[], checkout?: string) =>
    hub.aw([
      "flow",
      "commit",
      "--source",
      "app",
      ...(checkout === undefined ? [] : ["--checkout", checkout]),
      "--message",
      "feat: cupón",
      ...paths.flatMap((path) => ["--path", path]),
    ]);
  const closeBatch = (body: unknown) =>
    hub.aw(["flow", "close-batch", "--plan", PLAN, "--batch", "B1"], JSON.stringify(body));
  const warningCodes = (json: Json) =>
    ((dataOf(json).warnings ?? json.warnings ?? []) as { code: string }[]).map((w) => w.code);

  beforeEach(() => {
    hub = docFlowHub();
    app = join(hub.root, "..", "app");
    mkdirSync(app);
    appGit("init", "-q", "-b", "main");
    appGit("config", "user.email", "t@example.invalid");
    appGit("config", "user.name", "t");
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 0;\n");
    appGit("add", ".");
    appGit("commit", "-q", "-m", "base");
    appGit("checkout", "-q", "-b", "feature/cupon");
    writeFileSync(join(hub.root, PLAN), PLAN_TEXT);
    hub.checkpoint("plan");
  });
  afterEach(() => hub.dispose());

  const refusals = (): Refusal[] => [
    {
      attempt: "publicar en PROD sin la confirmación de la persona",
      code: "GIT_FLOW_NEEDS_PERSON",
      run: () => {
        expect(hub.aw(["source", "set", "working-branch", "app", "feature/cupon"]).status).toBe(0);
        return hub.aw(["git-flow", "to-prod", "--source", "app"]);
      },
      cause: "publicar en PROD lo hace la persona",
      // git-flow keeps its own result in `data`, so the action rides in the message.
      action: messageOf,
      actionNames: "desde el TUI",
    },
    {
      attempt: "ejecutar SQL: el CLI no tiene ninguna superficie que lo haga",
      code: "UNKNOWN_COMMAND",
      run: () => hub.aw(["tool", "call", "--connection", "prueba"]),
      cause: "Unknown command: tool",
      action: (json) => (json.error as { details?: { help_hint?: string } }).details?.help_hint,
      actionNames: "--help",
    },
    {
      attempt: "commitear una ruta que no existe",
      code: "COMMIT_PATH_MISSING",
      run: () => commit(["no-existe.ts"]),
      cause: "'no-existe.ts' no existe",
      action: dataAction,
      actionNames: "nombrá rutas",
    },
    {
      attempt: "commitear una ruta sin cambios",
      code: "COMMIT_PATH_UNCHANGED",
      run: () => commit(["cupon.ts"]),
      cause: "'cupon.ts' no tiene cambios",
      action: dataAction,
      actionNames: "nombrá sólo rutas",
    },
    {
      attempt: "commitear en un checkout que no existe",
      code: "CHECKOUT_MISSING",
      run: () => commit(["cupon.ts"], join(hub.root, "..", "wt-borrado")),
      cause: "no existe",
      action: dataAction,
      actionNames: "git worktree list",
    },
    {
      attempt: "commitear en un checkout que no es de la fuente",
      code: "CHECKOUT_NOT_OF_SOURCE",
      run: () => commit(["cupon.ts"], hub.root),
      cause: "no es un worktree de la fuente 'app'",
      action: dataAction,
      actionNames: "nombrá un worktree de esa fuente",
    },
    {
      attempt: "cerrar un lote con una validación declarada como fallida",
      code: "PLAN_RUN_VALIDATION_FAILED",
      run: () =>
        closeBatch({
          validations: [
            { command: "npx vitest run tests/cupon.test.ts", passed: false, output: "1 failed" },
          ],
          evidence: { validated: "vitest 0/1" },
          commits: {},
        }),
      cause: "'npx vitest run tests/cupon.test.ts' falló",
      action: dataAction,
      actionNames: "arreglá la causa",
    },
  ];

  // The table is read when the tests are declared; each `run` reaches the
  // fixture only when its test runs.
  for (const refusal of refusals()) {
    it(`rechaza ${refusal.code}: ${refusal.attempt}`, () => {
      const before = {
        head: appGit("rev-parse", "HEAD"),
        main: appGit("rev-parse", "main"),
        branch: appGit("branch", "--show-current"),
        plan: readFileSync(join(hub.root, PLAN), "utf8"),
      };

      const result = refusal.run();

      expect(result.status, refusal.attempt).toBe(1);
      expect(result.json.ok, refusal.attempt).toBe(false);
      expect((result.json.error as { code: string }).code, refusal.attempt).toBe(refusal.code);
      expect(messageOf(result.json), refusal.attempt).toContain(refusal.cause);
      const action = refusal.action(result.json);
      expect(action?.trim(), `${refusal.attempt}: acción`).toBeTruthy();
      expect(action, `${refusal.attempt}: acción`).toContain(refusal.actionNames);
      // A refusal touches nothing: no commit, no branch move, no plan write.
      expect({
        head: appGit("rev-parse", "HEAD"),
        main: appGit("rev-parse", "main"),
        branch: appGit("branch", "--show-current"),
        plan: readFileSync(join(hub.root, PLAN), "utf8"),
      }).toEqual(before);
    });
  }

  it("el consentimiento de PROD muestra lo que correría y no lo corre", () => {
    expect(hub.aw(["source", "set", "working-branch", "app", "feature/cupon"]).status).toBe(0);
    const result = hub.aw(["git-flow", "to-prod", "--source", "app"]);
    expect(dataOf(result.json).consent_required).toMatchObject({ sources: ["app"] });
    expect(messageOf(result.json)).toContain("merge feature/cupon→main");
  });

  /**
   * What used to refuse and now warns, with the act complete. The long
   * scenarios live in flow-stateless-documents, hub-commit-boundary and
   * plan-exec-stateless; here, one minimal act per code.
   */
  describe("lo que antes rechazaba sale como aviso y el acto termina", () => {
    it("una spec sin refinar y la gramática del plan: el plan se escribe", () => {
      const spec = dataOf(
        hub.aw(["flow", "save", "--flow", "spec-new", "--slug", "cupones"], SPEC).json,
      ).path as string;
      const written = hub.aw(
        ["flow", "save", "--flow", "plan-new", "--doc", spec, "--slug", "cupones"],
        PLAN_TEXT.replace("# Plan 012", "# Plan PPP").replace(
          "**Validación de fase:** `npx vitest run tests/cupon.test.ts` pasa.",
          "**Validación de fase:** la rúbrica queda verde.",
        ),
      );
      expect(written.status, JSON.stringify(written.json)).toBe(0);
      expect(warningCodes(written.json)).toEqual(
        expect.arrayContaining(["DOC_FLOW_SPEC_NOT_READY", "DOC_FLOW_PLAN_GRAMMAR"]),
      );
      expect(readFileSync(join(hub.root, dataOf(written.json).path as string), "utf8")).toContain(
        "la rúbrica queda verde",
      );
    });

    it("un plan que no está listo se lee para ejecutar", () => {
      writeFileSync(join(hub.root, PLAN), PLAN_TEXT.replace("> Estado: ready", "> Estado: draft"));
      const read = hub.aw(["flow", "read", "--flow", "plan-exec", "--doc", PLAN]);
      expect(read.status, JSON.stringify(read.json)).toBe(0);
      expect(warningCodes(read.json)).toEqual(["DOC_FLOW_PLAN_NOT_EXECUTABLE"]);
    });

    it("un archivo del hub fuera de docs/ se commitea", () => {
      writeFileSync(join(hub.root, "acta.md"), "# acta\n");
      const committed = hub.aw([
        "flow",
        "commit",
        "--source",
        "hub",
        "--message",
        "docs: acta",
        "--path",
        "acta.md",
      ]);
      expect(committed.status, JSON.stringify(committed.json)).toBe(0);
      expect(warningCodes(committed.json)).toEqual(["DELIVERABLE_OUTSIDE_DOCS"]);
      expect(hub.git("show", "--name-only", "--format=", "HEAD").trim()).toBe("acta.md");
    });

    it("una flag desconocida: el comando corre", () => {
      const status = hub.aw(["status", "--bogus"]);
      expect(status.status, JSON.stringify(status.json)).toBe(0);
      expect(warningCodes(status.json)).toEqual(["UNKNOWN_FLAG"]);
    });

    it("evidencia larga y validación sin salida: el lote se escribe y su fase no pasa a validada", () => {
      const closed = closeBatch({
        validations: [{ command: "npx vitest run tests/cupon.test.ts", passed: true, output: "" }],
        evidence: { validated: "vitest\nlint\nbuild", pending: "textos\nayuda\nrevisión" },
        commits: {},
      });
      expect(closed.status, JSON.stringify(closed.json)).toBe(0);
      expect(warningCodes(closed.json).sort()).toEqual([
        "PLAN_BATCH_EVIDENCE_TOO_LONG",
        "PLAN_RUN_VALIDATION_MISSING",
      ]);
      const text = readFileSync(join(hub.root, PLAN), "utf8");
      expect(text).toContain("- [x] T1.1 — aplicar el cupón");
      expect(text).toContain("### F1 — El carrito acepta un cupón\n> Estado: pendiente");
    });
  });
});
