import { join } from "node:path";
import type { FileSystemPort } from "../../ports/file-system.js";
import type { GitPort } from "../../ports/git.js";
import { sessionModelLeftovers } from "../../runtime/hub-resolution.js";
import { withPlanState } from "../doc-flow/doc-flow-service.js";
import { withCwdLock } from "../lock-service.js";
import { scanMarkdown } from "../markdown.js";
import { parsePhases } from "../parsers/phases.js";
import { type PlanStateValue, isPlanStateValue, parsePlanStatus } from "../parsers/plan-status.js";
import { parseTasks } from "../parsers/tasks.js";
import type { PathsService } from "../paths-service.js";
import { commitPaths } from "../plan-run/commit-paths.js";

export type PlanMappingKind = "unchanged" | "deduced" | "needs-answer";

export interface PlanMapping {
  file: string;
  /** The `> Estado:` value as written, or `absent`. */
  from: string;
  /** The state it becomes; `null` while a person has to choose. */
  to: PlanStateValue | null;
  kind: PlanMappingKind;
  reason: string;
  /** The states a person may choose when `kind` is `needs-answer`. */
  choices: PlanStateValue[];
}

/**
 * The correspondence of a session-model state, deduced from each plan alone:
 * `open` with no box ticked is `ready`, `open` with some ticked is `in-progress`; `done` (with or
 * without its legacy suffix) stays `done` only when its boxes agree. Everything
 * else — `open` with every box ticked, `done` with open boxes, an unreadable
 * value — is left for the person: the migration never invents a state.
 */
export function mapPlanState(file: string, text: string): PlanMapping {
  const status = parsePlanStatus(text);
  const from = status.declared === "absent" ? "absent" : status.declared;
  const base = { file, from, choices: [] as PlanStateValue[] };
  if (status.unmigrated === null && isPlanStateValue(status.declared)) {
    return { ...base, to: status.declared, kind: "unchanged", reason: "ya usa el contrato nuevo" };
  }
  const answer = legacyMapping(status.declared, parseTasks(text), parsePhases(text));
  return answer.to !== null
    ? { ...base, to: answer.to, kind: "deduced", reason: answer.reason }
    : { ...base, to: null, kind: "needs-answer", reason: answer.reason, choices: answer.choices };
}

/** The correspondence for a session-model value; `to: null` leaves it to the person. */
function legacyMapping(
  declared: string,
  tasks: { total: number; closed: number },
  phases: { total: number; validated: number },
): { to: PlanStateValue | null; reason: string; choices: PlanStateValue[] } {
  const all = tasks.total > 0 && tasks.closed === tasks.total;
  const deduced = (to: PlanStateValue, reason: string) => ({ to, reason, choices: [] });
  const ask = (reason: string, choices: PlanStateValue[]) => ({ to: null, reason, choices });
  if (declared === "done") {
    const validated = phases.total === 0 || phases.validated === phases.total;
    return all && validated
      ? deduced("done", "done con todas sus casillas y fases")
      : ask("declara done pero quedan casillas o fases sin cerrar", ["done", "in-progress"]);
  }
  if (declared !== "open" && declared !== "absent") {
    return ask("el estado declarado no se puede leer", [
      "draft",
      "ready",
      "in-progress",
      "done",
      "abandoned",
    ]);
  }
  if (tasks.total === 0) return ask("no tiene tareas que digan su avance", ["draft", "ready"]);
  if (tasks.closed === 0) return deduced("ready", "open sin avance");
  if (!all) return deduced("in-progress", "open con avance");
  return ask("declara open pero tiene todas sus casillas marcadas", ["done", "in-progress"]);
}

async function readPlans(
  fs: FileSystemPort,
  root: string,
): Promise<{ file: string; text: string }[]> {
  const dir = join(root, "docs", "plans");
  if (!(await fs.exists(dir))) return [];
  const out: { file: string; text: string }[] = [];
  for (const entry of await fs.list(dir)) {
    if (entry.type !== "file" || !/^\d{3,}-plan-.+\.md$/.test(entry.name)) continue;
    out.push({ file: `docs/plans/${entry.name}`, text: await fs.readText(entry.path) });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

async function activeSessions(fs: FileSystemPort, paths: PathsService): Promise<string[]> {
  const dir = join(paths.hubDir(), `.${paths.namespace}`, "sessions");
  if (!(await fs.exists(dir))) return [];
  const out: string[] = [];
  for (const entry of await fs.list(dir)) {
    if (entry.type !== "dir" || entry.name.startsWith(".")) continue;
    if (!(await fs.exists(join(entry.path, ".closed")))) out.push(entry.name);
  }
  return out.sort();
}

export interface SessionCleanup {
  action: "legacy-clean";
  /** Whether anything was written: false with `--dry-run`. */
  written: boolean;
  /** Hub-relative residue paths deleted (or that `--dry-run` would delete). */
  removed: string[];
  /** Session folders without `.closed`: deleted with the rest; their changes stay in git. */
  open_runs: string[];
  /** Plans whose session-model state was rewritten to the single state field. */
  plans: { file: string; from: string; to: PlanStateValue }[];
  /** Plans whose state could not be deduced: left as they are, for the person. */
  unresolved: { file: string; from: string; reason: string; choices: PlanStateValue[] }[];
  /** The one commit of the cleanup, or `null` when git had nothing to commit. */
  commit: { hash: string; message: string; paths: string[] } | null;
}

export type SessionCleanupResult =
  | { ok: true; value: SessionCleanup }
  | { ok: false; failure: { code: string; message: string; action: string } };

const CLEANUP_MESSAGE = "chore: limpia los restos del modelo de sesiones del hub";

/**
 * Deletes the session model's residue in one call: `sessions/`, `HISTORY.md`
 * and `claims.jsonl`, rewrites each plan whose session-model state deduces to
 * one value, and commits exactly those paths when git tracks them. A plan
 * whose state cannot be deduced stays as it is and is reported; nothing is
 * invented. With `dryRun` it only says what it would do.
 */
export async function cleanSessionResidue(
  fs: FileSystemPort,
  git: GitPort | undefined,
  paths: PathsService,
  options: { dryRun?: boolean } = {},
): Promise<SessionCleanupResult> {
  const root = paths.hubDir();
  const mappings = (await readPlans(fs, root)).map(({ file, text }) => ({
    mapping: mapPlanState(file, text),
    text,
  }));
  const rewrites = mappings.filter(({ mapping }) => mapping.kind === "deduced");
  const unresolved = mappings
    .filter(({ mapping }) => mapping.kind === "needs-answer")
    .map(({ mapping }) => ({
      file: mapping.file,
      from: mapping.from,
      reason: mapping.reason,
      choices: mapping.choices,
    }));
  const removed = await sessionModelLeftovers(fs, root, paths.namespace);
  const plans = rewrites.map(({ mapping }) => ({
    file: mapping.file,
    from: mapping.from,
    to: mapping.to as PlanStateValue,
  }));
  const base = {
    action: "legacy-clean" as const,
    removed,
    open_runs: await activeSessions(fs, paths),
    plans,
    unresolved,
  };
  if (options.dryRun === true)
    return { ok: true, value: { ...base, written: false, commit: null } };

  const cleaned = await withCwdLock(fs, paths, async () => {
    for (const { mapping, text } of rewrites) {
      await fs.writeText(
        join(root, mapping.file),
        normalizePlan(text, mapping.to as PlanStateValue),
      );
    }
    for (const rel of removed) await fs.remove(join(root, rel));
    const touched = [...rewrites.map(({ mapping }) => mapping.file), ...removed];
    return git === undefined ? null : await commitCleanup(git, fs, paths, touched);
  });
  if (cleaned !== null && "error" in cleaned) {
    return {
      ok: false,
      failure: {
        code: "LOCK_BUSY",
        message: cleaned.error,
        action: "esperá a que termine la operación en curso y reintentá",
      },
    };
  }
  return { ok: true, value: { ...base, written: true, commit: cleaned } };
}

/**
 * Commits the cleanup's own changes in the hub — the plans it rewrote and the
 * residue it deleted, nothing else the tree carries — or `null` when git has
 * nothing of those to commit.
 */
async function commitCleanup(
  git: GitPort,
  fs: FileSystemPort,
  paths: PathsService,
  touched: readonly string[],
): Promise<SessionCleanup["commit"]> {
  const root = paths.hubDir();
  if (!(await git.isGitRepo(root))) return null;
  const prefix = (await git.repoPrefix(root)) ?? "";
  const gitRoot = join(
    root,
    ...prefix
      .split("/")
      .filter(Boolean)
      .map(() => ".."),
  );
  const changed = (await git.dirtyPaths(gitRoot))
    .map((entry) => entry.path)
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
    .filter((path) => touched.some((rel) => path === rel || path.startsWith(`${rel}/`)));
  if (changed.length === 0) return null;
  const done = await commitPaths(git, fs, {
    source: "hub",
    checkout: root,
    prefix,
    message: CLEANUP_MESSAGE,
    paths: changed,
  });
  if (!done.ok) throw new Error(done.failure.message);
  return { hash: done.value.hash, message: done.value.message, paths: done.value.paths };
}

/** The single state value; a legacy suffix's date survives as `> Cierre:`. */
function normalizePlan(text: string, to: PlanStateValue): string {
  const status = parsePlanStatus(text);
  let out = withPlanState(text, to);
  const date = status.closure?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (to === "done" && date !== undefined && !/^>\s*Cierre\s*:/m.test(out)) {
    out = out.replace(/^(>\s*Estado\s*:\s*done)$/m, `$1\n> Cierre: ${date}`);
  }
  if (to === "in-progress" && parsePlanStatus(out).next_step === null) {
    const next = firstOpenTask(out);
    out = out.replace(/^(>\s*Estado\s*:\s*in-progress)$/m, `$1\n> Próximo paso: ${next}`);
  }
  return out;
}

function firstOpenTask(text: string): string {
  const { lines, fenced } = scanMarkdown(text);
  for (const [index, line] of lines.entries()) {
    if (fenced[index]) continue;
    const match = /^\s*[-*]\s*\[ \]\s+(.+)$/.exec(line);
    if (match?.[1]) return match[1].replace(/\s*_\([^)]*\)_\s*$/, "").trim();
  }
  return "validación final y cierre del plan";
}
