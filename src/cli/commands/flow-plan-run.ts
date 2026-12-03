import { localDateIso } from "../../application/dates.js";
import { readHubBlock } from "../../application/parsers/hub-block.js";
import { resolveHubRootFrom } from "../../application/paths-service.js";
import { resolveCheckout } from "../../application/plan-run/checkout.js";
import { type CommitDone, commitPaths } from "../../application/plan-run/commit-paths.js";
import { type PathChange, deliverableViolations } from "../../application/plan-run/deliverables.js";
import {
  type BatchClosed,
  type BatchEvidenceInput,
  type BatchValidation,
  type PlanFinished,
  closeBatchInPlan,
  finishPlan,
} from "../../application/plan-run/plan-batch.js";
import {
  type EnsuredUnit,
  type IsolationUnit,
  ensureUnit,
  planUnit,
  quickUnit,
} from "../../application/plan-run/units.js";
import { publicationsLedgerHubPath } from "../../application/publications-ledger.js";
import { hubKey, unitsRoot } from "../../domain/isolation-unit.js";
import type { CliWarning, CommandResult } from "../../domain/types.js";
import type { GitPort } from "../../ports/git.js";
import { readRequiredStdin } from "../context-id.js";
import { type ParsedArgs, flagValue } from "../parser.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";
import { ignoredFlagWarnings, withWarnings } from "../warnings.js";

export const PLAN_RUN_VERBS = ["commit", "close-batch", "finish", "unit"] as const;

export type PlanRunVerb = (typeof PLAN_RUN_VERBS)[number];

export type PlanRunVerbResult = CommitDone | BatchClosed | PlanFinished | EnsuredUnit;

export function isPlanRunVerb(value: string | undefined): value is PlanRunVerb {
  return (PLAN_RUN_VERBS as readonly string[]).includes(value ?? "");
}

/**
 * The execution verbs, without stored state: a commit of exact paths in one
 * call, and a batch or plan closed in the plan as it stands on disk. QUICK uses
 * only the commit: git is its whole record.
 */
export async function planRunVerb(
  verb: PlanRunVerb,
  args: ParsedArgs,
  ctx: CliContext,
  stdin: () => Promise<string> = () => readRequiredStdin(),
): Promise<CommandResult<PlanRunVerbResult>> {
  if (verb === "commit") return commitVerb(args, ctx);
  if (verb === "unit") return unitVerb(args, ctx);
  const ignored = ignoredFlagWarnings(args, ["read-digest"]);
  return withWarnings(await closeVerb(verb, args, ctx, stdin), ignored);
}

async function closeVerb(
  verb: "close-batch" | "finish",
  args: ParsedArgs,
  ctx: CliContext,
  stdin: () => Promise<string>,
): Promise<CommandResult<PlanRunVerbResult>> {
  const plan = args.values.get("plan");
  if (plan === undefined) {
    return fail(
      "ARGS_INVALID",
      `aw flow ${verb} necesita --plan`,
      `uso: aw flow ${verb} --plan <ruta> < sobre.json`,
    );
  }
  let body: {
    validations?: BatchValidation[];
    evidence?: BatchEvidenceInput;
    commits?: Record<string, string>;
  };
  try {
    body = JSON.parse(await stdin()) as typeof body;
  } catch {
    return fail(
      "ARGS_INVALID",
      "el sobre de stdin no es JSON",
      "mandá {validations, evidence, commits} por stdin",
    );
  }
  const root = await resolveHubRootFrom(ctx.fs, ctx.paths);
  if (verb === "finish") {
    const done = await finishPlan(ctx.fs, root, {
      plan,
      validations: body.validations ?? [],
      date: localDateIso(new Date()),
    });
    return done.ok
      ? withWarnings({ ok: true, data: done.value, exitCode: 0 }, done.warnings)
      : fail(done.failure.code, done.failure.message, done.failure.action);
  }
  const batch = args.values.get("batch");
  if (batch === undefined || body.evidence === undefined) {
    return fail(
      "ARGS_INVALID",
      "close-batch necesita --batch y evidence en el sobre",
      "uso: aw flow close-batch --plan <ruta> --batch Bn < sobre.json",
    );
  }
  const closed = await closeBatchInPlan(ctx.fs, root, {
    plan,
    batch,
    validations: body.validations ?? [],
    evidence: body.evidence,
    commits: body.commits ?? {},
  });
  return closed.ok
    ? withWarnings({ ok: true, data: closed.value, exitCode: 0 }, closed.warnings)
    : fail(closed.failure.code, closed.failure.message, closed.failure.action);
}

/** `aw flow commit`: exact paths of one source, committed in one call. */
async function commitVerb(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<CommandResult<PlanRunVerbResult>> {
  const alias = flagValue(args, "source");
  const message = args.values.get("message");
  const paths = args.valuesMulti.get("path") ?? [];
  const chosen = args.values.get("checkout");
  if (alias === undefined || message === undefined || ctx.git === undefined) {
    return fail(
      "ARGS_INVALID",
      "aw flow commit necesita --source, --message y al menos un --path",
      "uso: aw flow commit --source <alias> [--checkout <ruta>] --message <mensaje> --path <ruta>...",
    );
  }
  if (alias === "hub" && chosen !== undefined) {
    return fail(
      "ARGS_INVALID",
      "--checkout no aplica al hub: el hub se resuelve por su raíz",
      "quitá --checkout o nombrá una fuente declarada",
    );
  }
  const root = await resolveHubRootFrom(ctx.fs, ctx.paths);
  const block = await readHubBlock(ctx.fs, root, ctx.paths.blockMarkers());
  const repo =
    alias === "hub" ? root : block?.fuentes.find((source) => source.alias === alias)?.path;
  if (repo === undefined || repo === null) {
    return fail(
      "SOURCE_PATH_MISSING",
      `la fuente '${alias}' no resuelve a una ruta`,
      "declarala con 'aw add-source'",
    );
  }
  const where =
    alias === "hub"
      ? await hubWhere(ctx.git, root, paths, [publicationsLedgerHubPath(ctx.paths)])
      : await sourceWhere(ctx, alias, repo, chosen);
  if (!where.ok) return fail(where.failure.code, where.failure.message, where.failure.action);
  const { checkout, prefix, warnings } = where.value;
  const ignored = ignoredFlagWarnings(args, ["approval"]);
  const committed = await commitPaths(ctx.git, ctx.fs, {
    source: alias,
    checkout,
    prefix,
    message,
    paths,
  });
  return withWarnings(
    committed.ok
      ? { ok: true, data: committed.value, exitCode: 0 }
      : fail(committed.failure.code, committed.failure.message, committed.failure.action),
    [...ignored, ...warnings],
  );
}

type Where =
  | { ok: true; value: { checkout: string; prefix: string; warnings: CliWarning[] } }
  | { ok: false; failure: { code: string; message: string; action: string } };

/**
 * The hub commits at its root with hub-relative paths; inside a bigger
 * repository git spells them with the hub's prefix, and a path already carrying
 * it is refused: it names a file that is not there. What the commit carries
 * outside `docs/` is a warning, and the commit carries it.
 */
async function hubWhere(
  git: GitPort,
  root: string,
  paths: readonly string[],
  records: readonly string[],
): Promise<Where> {
  const prefix = (await git.repoPrefix(root)) ?? "";
  const prefixed = prefix === "" ? [] : paths.filter((path) => path.startsWith(prefix));
  if (prefixed.length > 0) {
    return refused(
      "HUB_PATH_PREFIXED",
      prefixed
        .map(
          (path) =>
            `'${path}' trae el prefijo '${prefix}' del repositorio que contiene al hub; se espera '${path.slice(prefix.length)}'`,
        )
        .join(" · "),
      `nombrá las rutas relativas al hub: ${prefixed.map((path) => `'${path.slice(prefix.length)}'`).join(", ")}`,
    );
  }
  const violations = deliverableViolations(
    await hubChanges(git, root, prefix, paths),
    new Set(records),
  );
  const warnings = violations.map((item) => ({
    code: item.kind === "outside" ? "DELIVERABLE_OUTSIDE_DOCS" : "DELIVERABLE_REMOVAL",
    message: `${item.path}: ${item.reason}; el commit lo lleva igual`,
    action:
      item.kind === "outside"
        ? "si no era parte del entregable, movelo a docs/ o sacalo con un commit nuevo"
        : "si no querías retirarlo, restauralo con un commit nuevo",
  }));
  return { ok: true, value: { checkout: root, prefix, warnings } };
}

/** A source commits in its declared path, or in the worktree of it chosen with --checkout. */
async function sourceWhere(
  ctx: CliContext,
  alias: string,
  declared: string,
  chosen: string | undefined,
): Promise<Where> {
  const resolved = await resolveCheckout(ctx.fs, ctx.git as GitPort, { alias, declared, chosen });
  return resolved.ok
    ? { ok: true, value: { checkout: resolved.value, prefix: "", warnings: [] } }
    : resolved;
}

/** Whether each hub path is new, edited or removed against HEAD; git spells them from its root. */
async function hubChanges(
  git: GitPort,
  root: string,
  prefix: string,
  paths: readonly string[],
): Promise<{ path: string; change: PathChange }[]> {
  const changes = await git.localChanges(root);
  return paths.map((path) => {
    const spelled = `${prefix}${path}`;
    const own = changes.find((entry) => entry.path === spelled);
    if (own === undefined) {
      const moved = changes.some((entry) => entry.from === spelled);
      return { path, change: moved ? "removed" : "edited" };
    }
    if (own.from !== null || own.head_mode === null) return { path, change: "new" };
    return { path, change: own.worktree_mode === null ? "removed" : "edited" };
  });
}

function refused(code: string, message: string, action: string): Where {
  return { ok: false, failure: { code, message, action } };
}

const QUICK_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * `aw flow unit`: the isolation unit of one batch of one plan, or of one QUICK,
 * in one source (spec 066, T4.4; spec 067, ID04-ID05). It starts from the
 * source's main branch or the base named with --from.
 */
async function unitVerb(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<CommandResult<PlanRunVerbResult>> {
  const alias = flagValue(args, "source");
  const plan = args.values.get("plan");
  const batch = args.values.get("batch");
  const quick = args.values.get("quick");
  const from = args.values.get("from");
  const forPlan = plan !== undefined && batch !== undefined && quick === undefined;
  const forQuick = quick !== undefined && plan === undefined && batch === undefined;
  if (alias === undefined || !(forPlan || forQuick) || ctx.git === undefined) {
    return fail(
      "ARGS_INVALID",
      "aw flow unit necesita --source y, o bien --plan con --batch, o bien --quick",
      "uso: aw flow unit --source <alias> (--plan <PPP> --batch <Bn> | --quick <slug>) [--from <ref>]",
    );
  }
  if (quick !== undefined && !QUICK_SLUG.test(quick)) {
    return fail(
      "ARGS_INVALID",
      `el slug '${quick}' de --quick no está en kebab-case`,
      "usá minúsculas, dígitos y guiones, como 'corrige-login'",
    );
  }
  const root = await resolveHubRootFrom(ctx.fs, ctx.paths);
  const block = await readHubBlock(ctx.fs, root, ctx.paths.blockMarkers());
  const source = block?.fuentes.find((entry) => entry.alias === alias);
  if (source?.path === undefined || source.path === null) {
    return fail(
      "SOURCE_PATH_MISSING",
      `la fuente '${alias}' no resuelve a una ruta`,
      "declarala con 'aw add-source'",
    );
  }
  if (from !== undefined && (await ctx.git.refValue(source.path, from)) === null) {
    return fail(
      "UNIT_BASE_MISSING",
      `la base '${from}' no existe en ${source.path}`,
      "nombrá una rama local o una referencia remota ya traída con 'git fetch'",
    );
  }
  const identity = {
    worktreesRoot: await ctx.fs
      .realPath(unitsRoot(ctx.paths.userRoot()))
      .catch(() => unitsRoot(ctx.paths.userRoot())),
    hubKey: hubKey(root),
    alias,
  };
  const unit: IsolationUnit =
    quick !== undefined
      ? quickUnit({ ...identity, slug: quick })
      : planUnit({ ...identity, plan: plan as string, batch: batch as string });
  const ensured = await ensureUnit(ctx.fs, ctx.git, source.path, unit, from ?? source.main_branch);
  return { ok: true, data: ensured, exitCode: 0 };
}

function fail<T>(code: string, message: string, action: string): CommandResult<T> {
  return failSemantic<T>({ code, message, action });
}
