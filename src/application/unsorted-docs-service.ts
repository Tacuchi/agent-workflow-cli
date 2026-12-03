import { join, posix } from "node:path";
import {
  DOCS_FOLDER,
  EXEMPT_FOLDERS,
  NUMBER_IN_FOLDER,
  PENDING_FOLDER,
  SCRIPTS_FOLDER,
  classifyHubPath,
  isNumbered,
  within,
} from "../domain/docs-order.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { GitPort } from "../ports/git.js";
import { readHubBlock } from "./parsers/hub-block.js";
import { parseToml } from "./parsers/toml.js";
import type { PathsService } from "./paths-service.js";

/**
 * The documents of a hub that are out of order, one per unit: a loose file, an
 * unnumbered folder judged as a whole, or a folder of documents at the hub root.
 *
 * Read from the folders themselves, with the same classification the commit
 * boundary uses, so the count the board shows is exactly what `aw hub tidy`
 * offers to order.
 *
 * The first level of `docs/` is free: an unnumbered folder there is a folder of
 * documents, and what it holds gets numbered. Deeper, an unnumbered folder that
 * holds numbered entries only groups them; one that holds none is a unit of
 * its own and takes the number itself.
 */

export const TIDY_COMMAND = "aw hub tidy";

export interface UnsortedDoc {
  /** Hub-relative path of the file or folder. */
  path: string;
  kind: "file" | "dir";
  /** Where or how it should live. */
  expected: string;
}

export interface UnsortedDocs {
  count: number;
  items: UnsortedDoc[];
  next: typeof TIDY_COMMAND;
}

/** Null when the hub has nothing to order. */
export async function findUnsortedDocs(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
): Promise<UnsortedDocs | null> {
  const items = await listUnsortedDocs(fs, paths, git);
  return items.length === 0 ? null : { count: items.length, items, next: TIDY_COMMAND };
}

/** `{unsorted_docs: {count, next}}` for a reading surface, or nothing when all is in order. */
export async function unsortedNotice(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
): Promise<{ unsorted_docs?: { count: number; next: string } }> {
  try {
    const found = await findUnsortedDocs(fs, paths, git);
    return found === null ? {} : { unsorted_docs: { count: found.count, next: found.next } };
  } catch {
    return {};
  }
}

/**
 * The config files that still declare a `[docs]` table. It used to move
 * categories and free folders; it is no longer read, and saying so keeps a hub
 * from believing it still holds.
 */
export async function ignoredDocsTables(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<string[]> {
  const out: string[] = [];
  for (const path of [paths.userSkillsToml(), paths.cwdSkillsToml()]) {
    try {
      if (!(await fs.exists(path))) continue;
      const parsed = parseToml(await fs.readText(path)) as Record<string, unknown>;
      if (parsed.docs !== undefined) out.push(path);
    } catch {
      // An unreadable config has its own notices; this one only reports a table it read.
    }
  }
  return out;
}

/**
 * Every unsorted unit of the hub, in path order, leaving out what git ignores.
 * Never throws on an unreadable folder.
 */
export async function listUnsortedDocs(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
): Promise<UnsortedDoc[]> {
  const root = paths.hubDir();
  const items: UnsortedDoc[] = [];
  for (const entry of await entries(fs, root)) {
    if (entry.type === "file") judge(entry.name, "file", items);
  }
  items.push(...(await rootFolders(fs, paths, git)));
  for (const entry of await entries(fs, join(root, DOCS_FOLDER))) {
    const path = `${DOCS_FOLDER}/${entry.name}`;
    if (entry.type === "file") judge(path, "file", items);
    else if (path === SCRIPTS_FOLDER) await walkScripts(fs, root, path, items);
    else if (!EXEMPT_FOLDERS.includes(path) && !isNumbered(entry.name)) {
      await walkFolder(fs, root, path, items);
    }
  }
  const kept: UnsortedDoc[] = [];
  for (const item of items) {
    if (!(await ignoredDoc(git, root, item))) kept.push(item);
  }
  return kept.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * A document git ignores is not the hub's to order: a log, a cache. Without git,
 * or when it cannot answer, the document is offered, as it was before.
 */
async function ignoredDoc(
  git: GitPort | undefined,
  root: string,
  item: UnsortedDoc,
): Promise<boolean> {
  if (git?.ignoredInSource === undefined) return false;
  try {
    return await git.ignoredInSource(root, item.kind === "dir" ? `${item.path}/` : item.path);
  } catch {
    return false;
  }
}

/**
 * The folders of documents at the hub root: not hidden, not `docs/`, not a
 * declared source checkout (nor holding one) and not ignored by git. Without
 * git none is offered: what git ignores cannot be told apart from a document.
 */
async function rootFolders(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
): Promise<UnsortedDoc[]> {
  if (git?.ignoredInSource === undefined) return [];
  const root = paths.hubDir();
  const checkouts = await checkoutsUnder(fs, paths);
  const out: UnsortedDoc[] = [];
  for (const entry of await entries(fs, root)) {
    if (entry.type !== "dir" || entry.name === DOCS_FOLDER) continue;
    if (checkouts.some((checkout) => within(checkout, entry.name))) continue;
    if (await isIgnored(git, root, entry.name)) continue;
    out.push({ path: entry.name, kind: "dir", expected: `${DOCS_FOLDER}/${entry.name}/` });
  }
  return out;
}

/** Hub-relative paths of the declared source checkouts. */
async function checkoutsUnder(fs: FileSystemPort, paths: PathsService): Promise<string[]> {
  const root = slashes(paths.hubDir());
  const block = await readHubBlock(fs, paths.hubDir(), paths.blockMarkers()).catch(() => null);
  return (block?.fuentes ?? [])
    .map((source) => source.path)
    .filter((path): path is string => path !== null)
    .map((path) => posix.relative(root, slashes(path)));
}

async function isIgnored(git: GitPort, root: string, name: string): Promise<boolean> {
  try {
    return (await git.ignoredInSource?.(root, `${name}/`)) === true;
  } catch {
    // Not a repository, or git could not answer: never offer what cannot be told apart.
    return true;
  }
}

/** A folder of documents: each entry is numbered, groups numbered ones, or is out of order. */
async function walkFolder(
  fs: FileSystemPort,
  root: string,
  folder: string,
  items: UnsortedDoc[],
): Promise<void> {
  for (const entry of await entries(fs, join(root, folder))) {
    const path = `${folder}/${entry.name}`;
    if (entry.type === "file") judge(path, "file", items);
    else if (isNumbered(entry.name)) continue;
    else if (await holdsNumbered(fs, join(root, path))) await walkFolder(fs, root, path, items);
    else items.push({ path, kind: "dir", expected: NUMBER_IN_FOLDER });
  }
}

/** `docs/scripts/`: bundles and the work folders of `pendientes/`, each judged as a unit. */
async function walkScripts(
  fs: FileSystemPort,
  root: string,
  folder: string,
  items: UnsortedDoc[],
): Promise<void> {
  for (const entry of await entries(fs, join(root, folder))) {
    const path = `${folder}/${entry.name}`;
    if (entry.type === "dir" && path === PENDING_FOLDER) {
      await walkScripts(fs, root, path, items);
      continue;
    }
    // A folder is judged by what a file inside it would be; `.sql` so a work
    // folder of `pendientes/` reads as the drafts it holds.
    judge(entry.type === "dir" ? `${path}/_.sql` : path, entry.type, items, path);
  }
}

function judge(classified: string, kind: "file" | "dir", items: UnsortedDoc[], path = classified) {
  const order = classifyHubPath(classified);
  if (order.kind === "unsorted") items.push({ path, kind, expected: order.expected });
}

async function holdsNumbered(fs: FileSystemPort, dir: string): Promise<boolean> {
  for (const entry of await entries(fs, dir)) {
    if (isNumbered(entry.name)) return true;
    if (entry.type === "dir" && (await holdsNumbered(fs, join(dir, entry.name)))) return true;
  }
  return false;
}

function slashes(path: string): string {
  return path.split("\\").join("/");
}

async function entries(
  fs: FileSystemPort,
  dir: string,
): Promise<Array<{ name: string; type: "file" | "dir" }>> {
  try {
    if (!(await fs.exists(dir))) return [];
    return (await fs.list(dir))
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => ({ name: entry.name, type: entry.type === "dir" ? "dir" : "file" }));
  } catch {
    return [];
  }
}
