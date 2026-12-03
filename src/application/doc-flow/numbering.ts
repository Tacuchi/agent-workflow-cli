import { isAbsolute, join, relative } from "node:path";
import {
  formatCorrelative,
  leadingCorrelative,
  maxCorrelative,
  nextCorrelative,
} from "../../domain/correlative.js";
import { SCRIPTS_FOLDER } from "../../domain/docs-order.js";
import type { FileSystemPort } from "../../ports/file-system.js";
import type { PathsService } from "../paths-service.js";
import { readReleasePasses } from "../release-pass-ledger.js";

const MAX_ATTEMPTS = 50;

/** Stamp only the first H1; references and lineage retain their own numbers. */
export function stampDocumentTitle(
  content: string,
  number: string,
  prefixUnnumbered = false,
): string {
  return content.replace(/^#[ \t]+[^\r\n]*/m, (title) => {
    const numbered = /^(#[ \t]+[\p{L}\p{M}]+[ \t]+)(?:NNN|PPP|\d+)(?=[ \t]*(?:[—–-][ \t]+.*)?$)/u;
    if (numbered.test(title)) return title.replace(numbered, `$1${number}`);
    return prefixUnnumbered
      ? title.replace(/^#[ \t]+(?:\d{3,}[ \t]+[—–-][ \t]*)?/, `# ${number} — `)
      : title;
  });
}

/** The highest correlative of `NNN-<kind>-*.md` in a folder, `0` when there is none. */
export async function highestCorrelative(
  fs: FileSystemPort,
  dir: string,
  kind: "spec" | "plan",
): Promise<number> {
  if (!(await fs.exists(dir))) return 0;
  const pattern = new RegExp(`^(\\d{3,})-${kind}-.+\\.md$`);
  let highest = 0;
  for (const entry of await fs.list(dir)) {
    const match = entry.type === "file" ? pattern.exec(entry.name) : null;
    if (match?.[1]) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

/**
 * Publishes a new numbered document by exclusive creation (spec 066, T3.2).
 *
 * The number is the next one `docs/` shows; if another instance published it
 * first, the exclusive create fails and the next number is tried. No ledger, no
 * claim and no HISTORY row: the folder is the only record of what is taken.
 */
export async function publishNumbered(
  fs: FileSystemPort,
  dir: string,
  kind: "spec" | "plan",
  slug: string,
  content: (number: string) => string,
): Promise<{ number: string; path: string }> {
  await fs.mkdirp(dir);
  let next = (await highestCorrelative(fs, dir, kind)) + 1;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1, next += 1) {
    const number = String(next).padStart(3, "0");
    const path = join(dir, `${number}-${kind}-${slug}.md`);
    if ((await fs.publishTextExclusive(path, content(number))).created) return { number, path };
  }
  throw new Error(`no se pudo publicar un ${kind} nuevo en ${dir}: correlativos ocupados`);
}

export interface FolderNumbering {
  /** Whether the folder exists. */
  exists: boolean;
  /** Every entry name of the folder, sorted. */
  entries: string[];
  /** Numbers held by bundles the release-pass ledger links, on disk or not. */
  linked: string[];
  /** The highest number taken, `null` when none is. */
  highest: string | null;
  next: string;
}

/**
 * The next number of one folder of the hub, at any depth: the highest `NNN-`
 * entry it holds, plus one. For `docs/scripts/` the bundles the release-pass
 * ledger links count too, so a bundle that left its folder keeps its number.
 *
 * The one reading every numbered write shares, so a query and the write that
 * follows it answer the same number for the same folder.
 */
export async function folderNumbering(
  fs: FileSystemPort,
  paths: PathsService,
  directory: string,
): Promise<FolderNumbering> {
  const root = paths.hubDir();
  const target = isAbsolute(directory) ? directory : join(root, directory);
  const exists = await fs.exists(target);
  const entries = exists
    ? (await fs.list(target)).map((entry) => entry.name).sort((a, b) => a.localeCompare(b))
    : [];
  const linked =
    slashes(relative(root, target)) === SCRIPTS_FOLDER ? await linkedBundles(fs, paths) : [];
  const taken = entries.map(leadingCorrelative).filter((n): n is string => n !== null);
  const highest = maxCorrelative([...taken, ...linked]);
  return {
    exists,
    entries,
    linked,
    highest,
    next: highest === null ? formatCorrelative(1) : nextCorrelative(highest),
  };
}

/** Numbers of the bundles the release-pass ledger links under `docs/scripts/`. */
async function linkedBundles(fs: FileSystemPort, paths: PathsService): Promise<string[]> {
  const numbers: string[] = [];
  for (const event of (await readReleasePasses(fs, paths)).events) {
    if (event.event !== "linked") continue;
    const artifact = slashes(event.artifact);
    if (!artifact.startsWith(`${SCRIPTS_FOLDER}/`)) continue;
    const number = leadingCorrelative(
      artifact.slice(SCRIPTS_FOLDER.length + 1).split("/")[0] ?? "",
    );
    if (number !== null) numbers.push(number);
  }
  return numbers;
}

function slashes(path: string): string {
  return path.split("\\").join("/");
}
