import { access, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type DeclaringHub,
  declaringHubs,
  gitCommonDirectory,
  isEphemeralRoot,
  legacyDeclaringHubs,
  registerHub,
  systemTempRoots,
} from "../application/hub-registry.js";
import { legacyBlockFiles } from "../application/parsers/hub-block.js";
import { PathsService } from "../application/paths-service.js";
import { hubUnitPaths } from "../application/unit-membership.js";
import { parseUnitPath } from "../domain/isolation-unit.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { isAgentWorkflowRoot } from "./agent-workflow-marker.js";
import type { AgentWorkflowDirectory } from "./namespace-resolver.js";

export class HubResolutionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly roots: string[] = [],
    /** The exact command that unblocks it, when no retry over `roots` does. */
    public readonly action?: string,
  ) {
    super(message);
  }
}

export const HUB_MIGRATE_ACTION = "aw hub migrate --apply";

/** The refusal a hub whose block still wears pre-29 markers earns. */
export function hubMigrationRequired(root: string, files: readonly string[]): HubResolutionError {
  return new HubResolutionError(
    "HUB_MIGRATION_REQUIRED",
    `El hub ${root} tiene el bloque con marcadores anteriores a 29.0.0 (${files.join(", ")}); ejecutá ${HUB_MIGRATE_ACTION} en el hub`,
    [],
    HUB_MIGRATE_ACTION,
  );
}

/** The command that deletes what the session model left in a hub. */
export const HUB_SESSIONS_MIGRATE_ACTION = "aw hub migrate --documents";

/**
 * What the session model left in a hub, as hub-relative paths. Nothing reads
 * them any more. `compactions/` is not here: the documents model writes it too.
 */
export function sessionModelResidue(namespace: string): string[] {
  return [`.${namespace}/sessions`, `.${namespace}/HISTORY.md`, `.${namespace}/claims.jsonl`];
}

/** The session-model residue a hub still holds, as hub-relative paths that exist. */
export async function sessionModelLeftovers(
  fs: FileSystemPort,
  root: string,
  namespace: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const rel of sessionModelResidue(namespace)) {
    if (await fs.exists(join(root, rel))) out.push(rel);
  }
  return out;
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/** Real repository boundary, not the common git directory shared with its units. */
export async function repositoryRoot(from: string): Promise<string | null> {
  let dir = resolve(from);
  while (true) {
    try {
      await stat(join(dir, ".git"));
      return dir;
    } catch {
      /* ancestor search */
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function resolveHubDirectory(
  fs: FileSystemPort,
  directory: AgentWorkflowDirectory,
  cwd: string,
  home: string,
  explicit?: string,
): Promise<AgentWorkflowDirectory> {
  const repo = await repositoryRoot(cwd);
  if (explicit !== undefined) return resolveExplicitHub(fs, directory, cwd, home, explicit, repo);

  // A marker above the git boundary (particularly ~/.workflow) is not the
  // source's own hub. A marker within the repository wins over claims.
  if (
    directory.materialized &&
    directory.root !== home &&
    (repo === null || contains(repo, directory.root))
  )
    return { ...directory, root: await realpath(directory.root) };
  if (repo !== null && (await gitCommonDirectory(repo)) !== null) {
    const resolved = await resolveDeclaredHub(fs, directory, home, repo, cwd);
    if (resolved !== null) return resolved;
  }
  if (cwd === home)
    throw new HubResolutionError("HUB_INVALID", "$HOME no es un hub; indica --hub <ruta>.");
  if (directory.root === home) {
    if (repo !== null)
      throw new HubResolutionError(
        "HUB_UNRESOLVED",
        `No hay hub registrado para ${repo}; indica --hub o ejecuta aw en el hub.`,
      );
    return { ...directory, root: cwd, materialized: false };
  }
  return { ...directory, root: directory.materialized ? directory.root : cwd };
}

export async function registerResolvedHub(
  fs: FileSystemPort,
  home: string,
  directory: AgentWorkflowDirectory,
): Promise<string | null> {
  if (
    directory.root === home ||
    !(await isAgentWorkflowRoot(fs, directory.root, directory.namespace))
  )
    return null;
  try {
    await access(directory.root);
    // Only an explicit `hub init` or `hubs scan --apply` registers a throwaway copy.
    if (isEphemeralRoot(await realpath(directory.root), await systemTempRoots())) return null;
    await registerHub(
      fs,
      new PathsService(directory.namespace, home, directory.root),
      directory.root,
    );
    return null;
  } catch (error) {
    return `No se pudo registrar el hub ${directory.root}: ${String(error)}`;
  }
}

async function resolveExplicitHub(
  fs: FileSystemPort,
  directory: AgentWorkflowDirectory,
  cwd: string,
  home: string,
  explicit: string,
  repo: string | null,
): Promise<AgentWorkflowDirectory> {
  const namespace = directory.namespace;
  const root = resolve(cwd, explicit);
  try {
    if (!(await stat(root)).isDirectory()) throw new Error("no es directorio");
  } catch {
    throw new HubResolutionError("HUB_INVALID", `El hub ${root} no existe.`);
  }
  const marked = await isAgentWorkflowRoot(fs, root, namespace);
  if (
    root === home ||
    contains(join(home, `.${namespace}`, "worktrees"), root) ||
    (repo !== null && contains(repo, root) && root !== repo && !marked)
  ) {
    throw new HubResolutionError("HUB_INVALID", `La carpeta ${root} no es una raíz de hub válida.`);
  }
  const hubs =
    marked || (await repositoryRoot(root)) === null
      ? []
      : await matchingHubs(
          fs,
          await declaringHubs(fs, home, namespace, root),
          home,
          namespace,
          root,
        );
  const otherHubs = [...new Set(hubs.map((hub) => hub.root).filter((hub) => hub !== root))];
  if (otherHubs.length > 0) {
    throw new HubResolutionError(
      "HUB_INVALID",
      `${root} es una fuente declarada; indica la raíz del hub, no la fuente.`,
      otherHubs,
    );
  }
  let parent = dirname(root);
  while (parent !== dirname(parent)) {
    if (parent !== home && (await isAgentWorkflowRoot(fs, parent, namespace))) {
      throw new HubResolutionError(
        "HUB_INVALID",
        `${root} está dentro del hub ${parent}; --hub nombra la raíz exacta.`,
        [parent],
      );
    }
    parent = dirname(parent);
  }
  return { ...directory, root: await realpath(root), materialized: marked };
}

async function resolveDeclaredHub(
  fs: FileSystemPort,
  directory: AgentWorkflowDirectory,
  home: string,
  repo: string,
  cwd: string,
): Promise<AgentWorkflowDirectory | null> {
  const namespace = directory.namespace;
  const hubs = await matchingHubs(
    fs,
    await declaringHubs(fs, home, namespace, repo),
    home,
    namespace,
    cwd,
  );
  const first = hubs[0];
  if (hubs.length === 1 && first) return { ...directory, root: first.root, materialized: true };
  if (hubs.length > 1) {
    const roots = [...new Set(hubs.map((hub) => hub.root))];
    if (roots.length === 1 && roots[0]) return { ...directory, root: roots[0], materialized: true };
    throw new HubResolutionError(
      "HUB_AMBIGUOUS",
      `El checkout es fuente de ${roots.join(", ")}; indica --hub <ruta>.`,
      roots,
    );
  }
  const legacy = await matchingHubs(
    fs,
    await legacyDeclaringHubs(fs, home, namespace, repo),
    home,
    namespace,
    cwd,
  );
  if (legacy[0] !== undefined)
    throw hubMigrationRequired(legacy[0].root, await legacyBlockFiles(fs, legacy[0].root));
  if (directory.root === home || (await isAgentWorkflowRoot(fs, home, namespace)))
    throw new HubResolutionError(
      "HUB_UNRESOLVED",
      `No hay hub registrado para ${repo}; indica --hub o ejecuta aw en el hub.`,
    );
  return null;
}

/** Shared Git identity supplies candidates; only a source path, its copy in a linked
 * checkout or its own unit belongs. */
async function matchingHubs(
  fs: FileSystemPort,
  hubs: DeclaringHub[],
  home: string,
  namespace: AgentWorkflowDirectory["namespace"],
  from: string,
): Promise<DeclaringHub[]> {
  const cwd = await realpath(from);
  const units = join(home, `.${namespace}`, "worktrees");
  const unitsRoot = await realpath(units).catch(() => units);
  const unit = parseUnitPath(unitsRoot, cwd);
  const matches = await Promise.all(
    hubs.map(async (hub) => {
      const source = await realpath(hub.path);
      if (contains(source, cwd)) return true;
      if (!contains(unitsRoot, cwd)) return await isLinkedCopy(source, cwd);
      if (unit === null || unit.alias !== hub.alias) return false;
      const owns = await hubUnitPaths(fs, new PathsService(namespace, home, hub.root), unitsRoot);
      return owns(cwd);
    }),
  );
  return hubs.filter((_, index) => matches[index]);
}

/** Whether `cwd` sits, in another checkout of the same repository, where `source` sits in its own. */
async function isLinkedCopy(source: string, cwd: string): Promise<boolean> {
  const [sourceTop, cwdTop] = await Promise.all([repositoryRoot(source), repositoryRoot(cwd)]);
  if (sourceTop === null || cwdTop === null || sourceTop === cwdTop) return false;
  return contains(join(cwdTop, relative(sourceTop, source)), cwd);
}
