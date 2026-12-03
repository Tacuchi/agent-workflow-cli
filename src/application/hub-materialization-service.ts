import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DirEntry, FileStat, FileSystemPort, LinkStat } from "../ports/file-system.js";
import {
  agentWorkflowMarkerContent,
  isAgentWorkflowRoot,
} from "../runtime/agent-workflow-marker.js";
import { HubResolutionError, repositoryRoot } from "../runtime/hub-resolution.js";
import { type DeclaringHub, declaringHubs, hubsFile, readHubs } from "./hub-registry.js";
import { acquireLock } from "./lock-service.js";
import type { PathsService } from "./paths-service.js";
import { migrateRetiredNames } from "./retired-name-migration.js";

/** Machine-local runtime paths which must never become project history. */
export function runtimeGitignoreEntries(namespace: string): string[] {
  return [
    `.${namespace}/sessions/`,
    `.${namespace}/.lock`,
    `.${namespace}/processes.json`,
    `.${namespace}/launch/`,
    `.${namespace}/local.json`,
    `.${namespace}/renumber-pending.json`,
    "docs/logs/",
  ];
}

export const RUNTIME_GITIGNORE_HEADER =
  "# agent-workflow runtime (machine-specific — do not commit)";

export const VISIBILITY_GITIGNORE = [".claude/settings.local.json*", ".codex/config.toml*"];

export interface MaterializationEffect {
  kind: "gitignore" | "sessions" | "marker";
  path: string;
  status: "created" | "updated" | "existing" | "skipped";
}

/** Every observable effect of one first-write materialization. */
export interface AgentWorkflowMaterialization {
  root: string;
  namespace: string;
  materialized: boolean;
  effects: MaterializationEffect[];
}

/**
 * A filesystem boundary for command dispatch.
 *
 * Most mutations are deliberately implemented in small domain services rather
 * than funnelled through one giant command switch.  That is good for their
 * local contracts, but it used to leave a hole: a direct writer such as
 * `next-number --publish` could create `docs/` before the agent-workflow runtime had
 * a canonical marker.  This adapter closes that hole without making reads (or
 * invalid command paths that never write) materialize a hub.
 *
 * It uses the underlying filesystem to materialize, never itself, so the
 * materializer's lock and marker writes cannot recursively re-enter the guard.
 * The first successful hub-scoped write retains its receipt for the CLI
 * dispatcher to expose alongside the command result.
 */
export class MaterializingHubFileSystem implements FileSystemPort {
  private receipt: AgentWorkflowMaterialization | undefined;
  private materializing: Promise<AgentWorkflowMaterialization> | undefined;
  private readonly root: string;

  constructor(
    private readonly delegate: FileSystemPort,
    private readonly paths: PathsService,
  ) {
    this.root = resolve(paths.hubDir());
  }

  /** The materialization this dispatch caused, if its command wrote locally. */
  materialization(): AgentWorkflowMaterialization | undefined {
    return this.receipt;
  }

  /**
   * Reuse the same operation when a service explicitly asks to materialize.
   * This is what keeps service-level callers and the dispatcher guard from
   * racing each other or turning a newly-created receipt into an "existing"
   * one.
   */
  async ensureMaterialized(): Promise<AgentWorkflowMaterialization> {
    if (this.receipt !== undefined) return this.receipt;
    if (this.materializing !== undefined) {
      this.receipt = await this.materializing;
      return this.receipt;
    }
    const materializing = ensureAgentWorkflowMaterialized(this.delegate, this.paths);
    this.materializing = materializing;
    try {
      this.receipt = await materializing;
      return this.receipt;
    } finally {
      if (this.materializing === materializing) this.materializing = undefined;
    }
  }

  async readText(path: string): Promise<string> {
    return await this.delegate.readText(path);
  }

  async readBytes(path: string): Promise<Uint8Array> {
    return await this.delegate.readBytes(path);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.beforeHubMutation(to);
    await this.delegate.rename(from, to);
  }

  async writeText(path: string, content: string): Promise<void> {
    await this.beforeHubMutation(path);
    await this.delegate.writeText(path, content);
  }

  async appendText(path: string, content: string): Promise<void> {
    await this.beforeHubMutation(path);
    await this.delegate.appendText(path, content);
  }

  async writeTextExclusive(path: string, content: string): Promise<{ created: boolean }> {
    await this.beforeHubMutation(path);
    return await this.delegate.writeTextExclusive(path, content);
  }

  async publishTextExclusive(path: string, content: string): Promise<{ created: boolean }> {
    await this.beforeHubMutation(path);
    return await this.delegate.publishTextExclusive(path, content);
  }
  async publishBytesExclusive(path: string, content: Uint8Array): Promise<{ created: boolean }> {
    await this.beforeHubMutation(path);
    return await this.delegate.publishBytesExclusive(path, content);
  }

  async remove(path: string): Promise<void> {
    await this.beforeHubMutation(path);
    await this.delegate.remove(path);
  }

  async exists(path: string): Promise<boolean> {
    return await this.delegate.exists(path);
  }

  async list(path: string): Promise<DirEntry[]> {
    return await this.delegate.list(path);
  }

  async mkdirp(path: string): Promise<void> {
    await this.beforeHubMutation(path);
    await this.delegate.mkdirp(path);
  }

  async stat(path: string): Promise<FileStat> {
    return await this.delegate.stat(path);
  }

  async symlink(target: string, path: string): Promise<void> {
    await this.beforeHubMutation(path);
    await this.delegate.symlink(target, path);
  }

  async lstat(path: string): Promise<LinkStat | null> {
    return await this.delegate.lstat(path);
  }

  async realPath(path: string): Promise<string> {
    return await this.delegate.realPath(path);
  }

  private async beforeHubMutation(path: string): Promise<void> {
    if (!this.isHubPath(path) || this.receipt !== undefined) return;
    await this.ensureMaterialized();
  }

  private isHubPath(path: string): boolean {
    const candidate = resolve(path);
    // `relative` is the containment primitive rather than a string prefix:
    // Node uses `\\` on Windows, while a literal `"/"` would leave every
    // nested hub write unguarded there. It also handles `root === "/"`
    // without constructing the accidental prefix `"//"`.
    const fromRoot = relative(this.root, candidate);
    return (
      fromRoot.length === 0 ||
      (!fromRoot.startsWith(`..${sep}`) && fromRoot !== ".." && !isAbsolute(fromRoot))
    );
  }
}

/** True only for the canonical marker; a bare `.<ns>/` is not a hub. */
export async function hasCanonicalSessionsMarker(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<boolean> {
  // The documents model recognizes a hub by its marker; an old hub of the
  // session model still by its `sessions/` folder (spec 066).
  try {
    if (await fs.exists(paths.cwdMarkerFile())) return true;
    return (await fs.stat(paths.cwdSessionsDir())).type === "dir";
  } catch {
    return false;
  }
}

/**
 * Materialize the minimum runtime state exactly once, under the hub lock.
 *
 * The lock itself may temporarily create `.<ns>/`, but it deliberately does not
 * create the canonical `sessions/` marker.  The marker is created last, after
 * the optional Git ignore block, so every reader either sees an implicit root or
 * a fully usable materialized agent-workflow directory.
 */
export async function ensureAgentWorkflowMaterialized(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<AgentWorkflowMaterialization> {
  // Services may receive the dispatcher guard directly. Delegate back to it so
  // their explicit materialization participates in the same receipt rather
  // than recursively intercepting the lock's own writes.
  if (fs instanceof MaterializingHubFileSystem) return await fs.ensureMaterialized();
  const root = paths.hubDir();
  const base = {
    root,
    namespace: paths.namespace,
  };
  await validateMaterializationRoot(fs, paths, root);
  await migrateRetiredNames(fs, paths);

  if (await hasCanonicalSessionsMarker(fs, paths)) {
    // An old sessions-only hub acquires its marker only after the source guard.
    const adopted = await adoptMarker(fs, paths);
    return {
      ...base,
      materialized: false,
      effects: [
        { kind: "marker", path: paths.cwdMarkerFile(), status: adopted },
        ...(await legacySessionsEffect(fs, paths)),
      ],
    };
  }

  // Remove the lock atomically on release.  Leaving the legacy empty lock file
  // behind would make a virgin first write create more runtime state than the
  // materialization contract declares.
  const lock = await acquireLock(paths.cwdLockFile(), fs, {
    removeOnRelease: true,
    // Two first writes are one logical materialization race, not a reason for a
    // caller to retry a command that has not yet done any work of its own.
    waitMs: 1_000,
    waitStepMs: 5,
  });
  try {
    if (await hasCanonicalSessionsMarker(fs, paths)) {
      const adopted = await adoptMarker(fs, paths);
      return {
        ...base,
        materialized: false,
        effects: [
          { kind: "marker", path: paths.cwdMarkerFile(), status: adopted },
          ...(await legacySessionsEffect(fs, paths)),
        ],
      };
    }

    const effects: MaterializationEffect[] = [];
    const git = await belongsToGit(fs, root);
    if (git) {
      const gitignore = join(root, ".gitignore");
      const before = await gitignoreEffectStatus(
        fs,
        root,
        runtimeGitignoreEntries(paths.namespace),
      );
      const changed = await appendGitignoreEntries(
        fs,
        root,
        RUNTIME_GITIGNORE_HEADER,
        runtimeGitignoreEntries(paths.namespace),
      );
      effects.push({
        kind: "gitignore",
        path: gitignore,
        // The lock makes `before` authoritative. Keep the defensive fallback
        // for an unusual filesystem that reports a changed write after a
        // concurrent/manual rewrite.
        status: changed ? (before === "existing" ? "updated" : before) : "existing",
      });
    } else {
      effects.push({ kind: "gitignore", path: join(root, ".gitignore"), status: "skipped" });
    }

    // `acquireLock` created the parent `.<ns>/` if necessary.  The mark goes
    // first and `sessions/` last, so a reader either sees an implicit root or a
    // directory already recognizable as agent-workflow's own.
    // The marker is the whole materialization: the documents model writes no
    // `sessions/` folder (spec 066, AC-01).
    await fs.writeText(paths.cwdMarkerFile(), agentWorkflowMarkerContent(paths.namespace));
    effects.push({ kind: "marker", path: paths.cwdMarkerFile(), status: "created" });
    return { ...base, materialized: true, effects };
  } finally {
    await lock.release();
  }
}

/** Preview the same receipt without creating a lock, marker or .gitignore. */
export async function previewAgentWorkflowMaterialization(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<AgentWorkflowMaterialization> {
  const root = paths.hubDir();
  const sessions = await hasCanonicalSessionsMarker(fs, paths);
  const marked = await fs.exists(paths.cwdMarkerFile());
  const git = await belongsToGit(fs, root);
  const gitignore = join(root, ".gitignore");
  return {
    root,
    namespace: paths.namespace,
    materialized: !sessions,
    effects: [
      {
        kind: "gitignore",
        path: gitignore,
        status: !git
          ? "skipped"
          : await gitignoreEffectStatus(fs, root, runtimeGitignoreEntries(paths.namespace)),
      },
      { kind: "marker", path: paths.cwdMarkerFile(), status: marked ? "existing" : "created" },
      ...(await legacySessionsEffect(fs, paths)),
    ],
  };
}

/** Reconcile the same ignore policy on an existing hub during `hub init`. */
export async function reconcileRuntimeGitignore(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<MaterializationEffect> {
  const root = paths.hubDir();
  const file = join(root, ".gitignore");
  if (!(await belongsToGit(fs, root))) return { kind: "gitignore", path: file, status: "skipped" };
  const entries = runtimeGitignoreEntries(paths.namespace);
  const before = await gitignoreEffectStatus(fs, root, entries);
  const changed = await appendGitignoreEntries(fs, root, RUNTIME_GITIGNORE_HEADER, entries);
  return {
    kind: "gitignore",
    path: file,
    status: changed ? before : "existing",
  };
}

/**
 * Give an already-materialized hub the mark it predates, once.
 *
 * Writing it is the whole migration: there is no command to run and no state to
 * convert, because the mark says nothing the directory did not already mean.
 */
/** The `sessions/` folder of an old hub, reported only when it is really there. */
async function legacySessionsEffect(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<MaterializationEffect[]> {
  try {
    if ((await fs.stat(paths.cwdSessionsDir())).type !== "dir") return [];
  } catch {
    return [];
  }
  return [{ kind: "sessions", path: paths.cwdSessionsDir(), status: "existing" }];
}

async function adoptMarker(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<MaterializationEffect["status"]> {
  if (await fs.exists(paths.cwdMarkerFile())) return "existing";
  try {
    await fs.writeText(paths.cwdMarkerFile(), agentWorkflowMarkerContent(paths.namespace));
    return "created";
  } catch {
    // A hub whose runtime directory is read-only still resolves through
    // the legacy reading, so this is a missed upgrade and never a failed write.
    return "skipped";
  }
}

/** The receipt status a runtime gitignore operation would have, without writing. */
async function gitignoreEffectStatus(
  fs: FileSystemPort,
  hub: string,
  entries: readonly string[],
): Promise<Extract<MaterializationEffect["status"], "created" | "updated" | "existing">> {
  const file = join(hub, ".gitignore");
  if (!(await fs.exists(file))) return "created";
  let text: string;
  try {
    text = await fs.readText(file);
  } catch {
    // A file that disappeared/read-failed after exists is going to be created
    // by the write path; preview the conservative effect rather than claiming
    // it was already complete.
    return "created";
  }
  const present = new Set(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
  return entries.every((entry) => present.has(entry)) ? "existing" : "updated";
}

/**
 * Check Git membership without using it as a hub-root heuristic.  A
 * nested implicit agent-workflow remains rooted at its invoked cwd; Git only decides
 * whether that root's own `.gitignore` should receive the runtime block.
 */
export async function belongsToGit(fs: FileSystemPort, start: string): Promise<boolean> {
  let dir = start;
  while (true) {
    if (await fs.exists(join(dir, ".git"))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/**
 * Add missing entries beneath one owned block, preserving user lines and EOL.
 * Returns whether this call wrote the file.
 */
export async function appendGitignoreEntries(
  fs: FileSystemPort,
  hub: string,
  header: string,
  entries: readonly string[],
): Promise<boolean> {
  const file = join(hub, ".gitignore");
  const existing = (await fs.exists(file)) ? await fs.readText(file) : "";
  const lines = existing.split(/\r?\n/);
  const present = new Set(lines.map((line) => line.trim()).filter((line) => line.length > 0));
  const missing = entries.filter((entry) => !present.has(entry));
  if (missing.length === 0) return false;

  const headerIdx = lines.findIndex((line) => line.trim() === header);
  if (headerIdx >= 0) {
    let end = headerIdx + 1;
    while (end < lines.length && (lines[end] ?? "").trim().length > 0) end++;
    lines.splice(end, 0, ...missing);
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    await fs.writeText(file, lines.join(eol));
    return true;
  }

  const block = `${header}\n${missing.join("\n")}\n`;
  const body = existing.replace(/\s+$/, "");
  await fs.writeText(file, body.length === 0 ? block : `${body}\n\n${block}`);
  return true;
}

/**
 * Whether a declared source owns `root`, which shares its git repository.
 *
 * Sharing the repository is not enough: a sibling hub of a monorepo, whose
 * neighbour declares its own folder (`.`), must still be able to materialize.
 * So both are placed relative to the top of their own worktree, which also
 * covers the copy of a source in a linked worktree. The root is owned when it
 * falls inside the source, or when it contains one: a marker above a source
 * would win the walk-up from it. The exception is a source that is the folder
 * of the hub declaring it, whose own marker answers that walk-up first.
 */
async function claimsRoot(
  fs: FileSystemPort,
  hub: DeclaringHub,
  root: string,
  namespace: string,
): Promise<boolean> {
  const source = await canonicalPath(fs, hub.path);
  const [rootTop, sourceTop] = [await repositoryRoot(root), await repositoryRoot(source)];
  // A root or a source that cannot be placed in a worktree is owned: fail closed.
  if (rootTop === null || sourceTop === null) return true;
  const rootInRepo = relative(rootTop, root);
  const sourceInRepo = relative(sourceTop, source);
  if (within(sourceInRepo, rootInRepo)) return true;
  if (!within(rootInRepo, sourceInRepo)) return false;
  // The exception holds only where that hub's marker is actually there: in a
  // linked worktree its copy may have none, and then the root would win.
  const ownFolder = source === (await canonicalPath(fs, hub.root));
  return !(ownFolder && (await isAgentWorkflowRoot(fs, join(rootTop, sourceInRepo), namespace)));
}

/** Whether repository-relative `inner` is `outer` or below it. */
function within(outer: string, inner: string): boolean {
  const rest = relative(join(sep, outer), join(sep, inner));
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
}

/**
 * The real path of `path` even when it does not exist yet: the deepest existing
 * ancestor is resolved (symlinks, case on a case-insensitive volume) and the
 * missing tail is put back. A root about to be created is judged where it lands.
 */
async function canonicalPath(fs: FileSystemPort, path: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(path);
  while (true) {
    // The port answers a missing path with its raw spelling instead of failing,
    // so existence is asked first: only an existing ancestor has a real path.
    if (await fs.exists(current)) return join(await fs.realPath(current), ...missing.reverse());
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    missing.push(basename(current));
    current = parent;
  }
}

async function validateMaterializationRoot(
  fs: FileSystemPort,
  paths: PathsService,
  root: string,
): Promise<void> {
  const home = typeof paths.userRoot === "function" ? dirname(paths.userRoot()) : homedir();
  if (resolve(root) === resolve(home) && resolve(root) === resolve(homedir()))
    throw new HubResolutionError("HUB_INVALID", "$HOME no es un hub.");
  const fromUnits =
    typeof paths.userUnitsDir === "function" ? relative(paths.userUnitsDir(), root) : null;
  if (
    fromUnits !== null &&
    (fromUnits === "" ||
      (fromUnits !== ".." && !fromUnits.startsWith(`..${sep}`) && !isAbsolute(fromUnits)))
  ) {
    throw new HubResolutionError(
      "HUB_IN_SOURCE",
      `${root} cae dentro de una unidad; indica --hub <ruta> del hub.`,
    );
  }
  // Guard every writer, including commands that create their own PathsService.
  // Inability to consult the registry must never result in a new hub.
  const marked = await fs.exists(paths.cwdMarkerFile());
  if (!marked && typeof paths.userRoot === "function")
    await readHubs(hubsFile(home, paths.namespace));
  // The real path, not the spelling: a symlink to a source sits outside its repository.
  const canonical = await canonicalPath(fs, root);
  const repo =
    !marked && typeof paths.userRoot === "function" ? await repositoryRoot(canonical) : null;
  if (repo !== null) {
    const claimants = await declaringHubs(fs, home, paths.namespace, repo);
    const claimed = await Promise.all(
      claimants.map(
        (hub) => hub.root !== canonical && claimsRoot(fs, hub, canonical, paths.namespace),
      ),
    );
    if (claimed.some(Boolean)) {
      throw new HubResolutionError(
        "HUB_IN_SOURCE",
        `${root} pertenece a una fuente declarada; usa --hub <ruta> del hub.`,
      );
    }
  }
}
