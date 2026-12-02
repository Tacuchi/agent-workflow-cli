import { join } from "node:path";
import { type DocsLayout, classifyHubPath, isContainerFolder } from "../domain/docs-order.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { resolveDocsLayout } from "./docs-canon-service.js";
import type { PathsService } from "./paths-service.js";

/**
 * The documents of a hub that are out of order, one per unit: a loose file, or
 * a folder judged as a whole (an unnumbered unit, a folder outside the canon).
 *
 * Read from the folders themselves, with the same classification the commit
 * boundary and `aw hub-tidy` use, so the count the board shows is exactly what
 * `hub-tidy` will offer to order.
 */

export const TIDY_COMMAND = "aw hub-tidy";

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

/**
 * Null when the hub has nothing to order or the layout cannot be resolved: an
 * invalid `[docs]` already has its own notice, and a guess here would count
 * against a canon the hub does not have.
 */
export async function findUnsortedDocs(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<UnsortedDocs | null> {
  const resolved = await resolveDocsLayout(fs, paths);
  if (!resolved.ok) return null;
  const items = await listUnsortedDocs(fs, paths.hubDir(), resolved.layout);
  return items.length === 0 ? null : { count: items.length, items, next: TIDY_COMMAND };
}

/** `{unsorted_docs: {count, next}}` for a reading surface, or nothing when all is in order. */
export async function unsortedNotice(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<{ unsorted_docs?: { count: number; next: string } }> {
  try {
    const found = await findUnsortedDocs(fs, paths);
    return found === null ? {} : { unsorted_docs: { count: found.count, next: found.next } };
  } catch {
    return {};
  }
}

/** Every unsorted unit under `root`, in path order. Never throws on an unreadable folder. */
export async function listUnsortedDocs(
  fs: FileSystemPort,
  root: string,
  layout: DocsLayout,
): Promise<UnsortedDoc[]> {
  const items: UnsortedDoc[] = [];
  for (const entry of await entries(fs, root)) {
    if (entry.type !== "file") continue;
    const order = classifyHubPath(entry.name, layout);
    if (order.kind === "unsorted") {
      items.push({ path: entry.name, kind: "file", expected: order.expected });
    }
  }
  const starts = ["docs", ...outsideDocs(layout)];
  for (const start of starts) await walk(fs, root, start, layout, items);
  return items.sort((left, right) => left.path.localeCompare(right.path));
}

/** Relocated categories that live outside `docs/`: walked from their own folder. */
function outsideDocs(layout: DocsLayout): string[] {
  return [...layout.categories.map((category) => category.folder), layout.scripts].filter(
    (folder) => folder !== "docs" && !folder.startsWith("docs/"),
  );
}

async function walk(
  fs: FileSystemPort,
  root: string,
  folder: string,
  layout: DocsLayout,
  items: UnsortedDoc[],
): Promise<void> {
  for (const entry of await entries(fs, join(root, folder))) {
    const path = `${folder}/${entry.name}`;
    if (entry.type === "dir" && isContainerFolder(path, layout)) {
      await walk(fs, root, path, layout, items);
      continue;
    }
    // A folder is judged as a unit by what a file inside it would be; `.sql`
    // so a work folder of `pendientes/` reads as the drafts it holds.
    const order = classifyHubPath(entry.type === "dir" ? `${path}/_.sql` : path, layout);
    if (order.kind === "unsorted") {
      items.push({ path, kind: entry.type === "dir" ? "dir" : "file", expected: order.expected });
    }
  }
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
