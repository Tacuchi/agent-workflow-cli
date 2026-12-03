// Un commit se hace en una llamada en el worktree elegido con --checkout, sin
// reasignar la ruta declarada de la fuente; un checkout borrado o ajeno se
// rechaza con su causa. Repo git temporal y el binario construido.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DocFlowHub, dataOf, docFlowHub } from "../helpers/doc-flow-hub.js";

describe("commit en el checkout elegido", () => {
  let hub: DocFlowHub;
  let app: string;
  let feature: string;
  let declaredBlock: string;
  const gitIn = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  const commitArgs = (checkout?: string) => [
    "--source",
    "app",
    ...(checkout === undefined ? [] : ["--checkout", checkout]),
    "--message",
    "feat: aplica el cupón",
    "--path",
    "cupon.ts",
  ];
  const codeOf = (json: Record<string, unknown>) => (json.error as { code: string }).code;

  beforeEach(() => {
    hub = docFlowHub();
    app = join(hub.root, "..", "app");
    mkdirSync(app);
    gitIn(app, "init", "-q", "-b", "main");
    gitIn(app, "config", "user.email", "t@example.invalid");
    gitIn(app, "config", "user.name", "t");
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 0;\n");
    gitIn(app, "add", ".");
    gitIn(app, "commit", "-q", "-m", "base");
    feature = join(hub.root, "..", "wt-feature");
    gitIn(app, "worktree", "add", "-q", "-b", "feature/ejemplo", feature);
    declaredBlock = readFileSync(join(hub.root, "CLAUDE.md"), "utf8");
  });
  afterEach(() => hub.dispose());

  it("un cambio presente sólo en un worktree manual se commitea allí", () => {
    writeFileSync(join(feature, "cupon.ts"), "export const descuento = 10;\n");
    const mainHead = gitIn(app, "rev-parse", "HEAD");

    // El checkout declarado está limpio: sin --checkout no hay nada que commitear.
    expect(codeOf(hub.aw(["flow", "commit", ...commitArgs()]).json)).toBe("COMMIT_PATH_UNCHANGED");

    const committed = hub.aw(["flow", "commit", ...commitArgs(feature)]);
    expect(committed.status, JSON.stringify(committed.json)).toBe(0);
    expect(dataOf(committed.json)).toMatchObject({
      source: "app",
      checkout: realpathSync(feature),
      branch: "feature/ejemplo",
      paths: ["cupon.ts"],
    });
    expect(gitIn(feature, "log", "-1", "--format=%s")).toBe("feat: aplica el cupón");
    expect(gitIn(app, "rev-parse", "HEAD")).toBe(mainHead);
    // La fuente conserva su ruta configurada.
    expect(readFileSync(join(hub.root, "CLAUDE.md"), "utf8")).toBe(declaredBlock);
    expect(hub.changed()).toEqual([]);
  });

  it("sin --checkout commitea en la ruta declarada", () => {
    writeFileSync(join(app, "cupon.ts"), "export const descuento = 5;\n");
    const committed = hub.aw(["flow", "commit", ...commitArgs()]);
    expect(committed.status, JSON.stringify(committed.json)).toBe(0);
    expect(dataOf(committed.json)).toMatchObject({
      checkout: app,
      message: "feat: aplica el cupón",
      branch: "main",
      hash: gitIn(app, "rev-parse", "HEAD"),
    });
    expect(gitIn(app, "log", "-1", "--format=%s")).toBe("feat: aplica el cupón");
  });

  it("un checkout borrado o un clon aparte se rechazan con su causa, sin mover ningún HEAD", () => {
    writeFileSync(join(feature, "cupon.ts"), "export const descuento = 10;\n");
    const heads = () => [
      gitIn(app, "rev-parse", "HEAD"),
      gitIn(app, "rev-parse", "feature/ejemplo"),
    ];
    const before = heads();

    rmSync(feature, { recursive: true, force: true });
    const gone = hub.aw(["flow", "commit", ...commitArgs(feature)]);
    expect(gone.status).toBe(1);
    expect(codeOf(gone.json)).toBe("CHECKOUT_MISSING");
    expect(dataOf(gone.json).action).toBeTruthy();
    expect(heads()).toEqual(before);

    const clone = join(hub.root, "..", "clon");
    execFileSync("git", ["clone", "-q", app, clone], { stdio: "pipe" });
    writeFileSync(join(clone, "cupon.ts"), "export const descuento = 20;\n");
    const cloneHead = gitIn(clone, "rev-parse", "HEAD");
    expect(codeOf(hub.aw(["flow", "commit", ...commitArgs(clone)]).json)).toBe(
      "CHECKOUT_NOT_OF_SOURCE",
    );
    expect(gitIn(clone, "rev-parse", "HEAD")).toBe(cloneHead);
    expect(heads()).toEqual(before);

    // El hub se resuelve por su raíz: --checkout no aplica.
    const hubChoice = hub.aw([
      "flow",
      "commit",
      "--source",
      "hub",
      "--checkout",
      clone,
      "--message",
      "docs: x",
      "--path",
      "docs/plans/001-plan-x.md",
    ]);
    expect(codeOf(hubChoice.json)).toBe("ARGS_INVALID");
  });
});
