import { parseUnitPath, unitBranch } from "../domain/isolation-unit.js";
import type { EnvPort } from "../ports/env.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { GitPort, WorktreeEntry } from "../ports/git.js";
import { expectedWorkBranch, resolveSourceBranches } from "./branch-resolver.js";
import { readDocBranches } from "./doc-branch-ledger.js";
import { normalizePath } from "./multiroot/paths.js";
import { type HubFuente, readHubBlock, requireSourcePath } from "./parsers/hub-block.js";
import type { PathsService } from "./paths-service.js";
import { findOwningSource, hubUnitPaths } from "./unit-membership.js";

export interface CheckBranchInput {
  alias?: string;
  pathArg?: string;
  fileArg?: string;
}

/** An isolation unit, as the branch check reports it. */
export interface UnitRef {
  session: string;
  path: string;
  branch: string;
}

export interface CheckBranchOutput {
  match: boolean;
  reason?: string;
  alias?: string;
  path?: string;
  current_branch?: string | null;
  expected_work_branch?: string | null;
  expected_origin?: string;
  doc_branch_unreadable?: number;
  document?: string | null;
  identity_error?: string | null;
  dirty?: boolean | null;
  changed_files?: string[];
  is_repo?: boolean;
  error?: string | null;
  /** Base branch DECLARED for the source; null when the Fuentes cell is empty. */
  main_branch?: string | null;
  session_code?: string | null;
  work_branch?: string | null;
  /** The unit the checked file actually falls in; null when it is the checkout. */
  actual_unit?: UnitRef | null;
  /** The unit this flow is expected to edit in; null when none applies. */
  expected_unit?: UnitRef | null;
  /** The exact command that obtains the expected unit, when one is missing. */
  remedy?: string | null;
  /** Without a target: the verdict of every declared source, by alias. */
  sources?: CheckBranchOutput[];
}

export async function runCheckBranch(
  fs: FileSystemPort,
  _env: EnvPort,
  git: GitPort,
  paths: PathsService,
  input: CheckBranchInput,
): Promise<CheckBranchOutput> {
  const cwd = paths.hubDir();
  const block = await readHubBlock(fs, cwd, paths.blockMarkers());
  const sources = block?.fuentes ?? [];
  const untargeted =
    input.alias === undefined && input.pathArg === undefined && input.fileArg === undefined;
  if (untargeted) {
    // Without a target nothing was checked yet, so nothing may be claimed to
    // match: every declared source is checked, and none declared matches nothing.
    if (sources.length === 0) return { match: false, reason: "no_sources_declared" };
    const verdicts: CheckBranchOutput[] = [];
    for (const source of sources) {
      verdicts.push(await runCheckBranch(fs, _env, git, paths, { ...input, alias: source.alias }));
    }
    return {
      match: verdicts.every((verdict) => verdict.match),
      reason: "all_declared_sources",
      sources: verdicts,
    };
  }
  if (sources.length === 0) {
    return { match: true, reason: "no_sources_declared" };
  }

  const unitsRoot = await fs.realPath(paths.userUnitsDir());
  const target = resolveTarget(sources, input, unitsRoot);
  if (!target) {
    return { match: true, reason: "file_not_in_managed_source" };
  }
  let repo: string;
  try {
    repo = await requireSourcePath(fs, target);
  } catch (err) {
    return {
      match: false,
      alias: target.alias,
      reason: "SOURCE_PATH_MISSING",
      error: (err as Error).message,
    };
  }
  const located = { ...target, path: repo };

  // The isolation verdict comes FIRST, and only when the source actually has
  // units: with none, nobody is running isolated and the check is exactly the
  // one this hub had before the feature existed.
  const units = await unitsOf(fs, git, paths, unitsRoot, located);
  const file = input.fileArg ?? input.pathArg ?? null;
  const unit = file === null ? null : (units.find((u) => inside(file, u.path)) ?? null);
  if (unit !== null) {
    return {
      alias: located.alias,
      path: located.path,
      actual_unit: unit,
      expected_unit: null,
      match: true,
      reason: "inside_unit",
      work_branch: unit.branch,
    };
  }

  return checkoutVerdict(fs, git, paths, located, target, block);
}

async function checkoutVerdict(
  fs: FileSystemPort,
  git: GitPort,
  paths: PathsService,
  located: HubFuente & { path: string },
  target: HubFuente,
  block: Awaited<ReturnType<typeof readHubBlock>>,
): Promise<CheckBranchOutput> {
  // Expected work branch comes from the hub block working_branches for the
  // owning source.
  const ledger = await readDocBranches(fs, paths);
  const expected = expectedWorkBranch(located, block?.working_branches ?? {});
  const extra = {
    expected_origin: expected === null ? "none" : "registered",
    ...(ledger.unreadable > 0 ? { doc_branch_unreadable: ledger.unreadable } : {}),
    document: null,
    identity_error: null,
    remedy: null,
  };

  return checkoutBranchVerdict(fs, git, located, target, block, expected, extra);
}

async function checkoutBranchVerdict(
  fs: FileSystemPort,
  git: GitPort,
  located: HubFuente & { path: string },
  target: HubFuente,
  block: Awaited<ReturnType<typeof readHubBlock>>,
  expected: string | null,
  extra: Partial<CheckBranchOutput>,
): Promise<CheckBranchOutput> {
  const repo = located.path;
  const current = (await git.currentBranch(repo)) ?? null;
  const dev = resolveSourceBranches(located, block).dev;
  if (current === dev && current !== expected) {
    return {
      match: false,
      reason: "on_development_branch",
      alias: located.alias,
      path: repo,
      current_branch: current,
      expected_work_branch: expected,
      ...extra,
      is_repo: true,
    };
  }
  if (
    current &&
    current !== resolveSourceBranches(located, block).prod &&
    block?.exception_branches?.[located.alias] === current
  ) {
    return {
      match: true,
      reason: "exception_branch",
      alias: located.alias,
      path: repo,
      current_branch: current,
      expected_work_branch: expected,
      ...extra,
      is_repo: true,
    };
  }
  if (expected === null) {
    return {
      match: true,
      reason: "no_expected_branch_declared",
      alias: located.alias,
      path: repo,
      ...extra,
    };
  }

  // Live git status
  if (!(await fs.exists(repo))) {
    return {
      ...located,
      match: false,
      expected_work_branch: expected,
      ...extra,
      current_branch: null,
      dirty: null,
      changed_files: [],
      is_repo: false,
      error: `Path does not exist: ${target.path}`,
      session_code: null,
      work_branch: expected,
    };
  }
  if (!(await git.isGitRepo(repo))) {
    return {
      ...located,
      match: false,
      expected_work_branch: expected,
      ...extra,
      current_branch: null,
      dirty: null,
      changed_files: [],
      is_repo: false,
      error: "Not a git repository",
      session_code: null,
      work_branch: expected,
    };
  }

  const match = current === expected;
  return {
    ...located,
    expected_work_branch: expected,
    ...extra,
    current_branch: current,
    match,
    ...(await treeState(git, repo)),
    is_repo: true,
    error: null,
    session_code: null,
    work_branch: expected,
  };
}

/** Units of `source` that belong to THIS hub, read from git itself. */
async function unitsOf(
  fs: FileSystemPort,
  git: GitPort,
  paths: PathsService,
  unitsRoot: string,
  source: HubFuente,
): Promise<UnitRef[]> {
  let trees: WorktreeEntry[];
  try {
    if (source.path === null) return [];
    trees = await git.worktreeList(source.path);
  } catch {
    // A source whose trees cannot be listed answers "no units", which lands on
    // the pre-existing branch check — the conservative side: it never invents a
    // block out of a failed read.
    return [];
  }
  const owns = await hubUnitPaths(fs, paths, unitsRoot);
  const refs: UnitRef[] = [];
  for (const tree of trees) {
    if (tree.main) continue;
    const identity = parseUnitPath(unitsRoot, tree.path);
    if (identity === null || identity.alias !== source.alias) continue;
    if (!owns(tree.path)) continue;
    refs.push({
      session: identity.session,
      path: tree.path,
      branch: tree.branch ?? unitBranch(identity.session),
    });
  }
  return refs;
}

async function treeState(
  git: GitPort,
  repoPath: string,
): Promise<{ dirty: boolean; changed_files: string[] }> {
  let changed: string[] = [];
  try {
    changed = await git.changedFiles(repoPath);
  } catch {
    changed = [];
  }
  return { dirty: changed.length > 0, changed_files: changed };
}

function inside(file: string, dir: string): boolean {
  const f = normalizePath(file);
  const d = normalizePath(dir);
  return f === d || f.startsWith(`${d}/`);
}

function resolveTarget(
  sources: HubFuente[],
  input: CheckBranchInput,
  unitsRoot: string,
): HubFuente | null {
  if (input.alias) {
    return sources.find((s) => s.alias === input.alias) ?? null;
  }
  if (input.pathArg) {
    return (
      sources.find((s) => s.path === input.pathArg) ??
      findOwningSource(sources, input.pathArg, unitsRoot)
    );
  }
  if (input.fileArg) {
    return findOwningSource(sources, input.fileArg, unitsRoot);
  }
  return null;
}
