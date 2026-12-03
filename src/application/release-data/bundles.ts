import { basename, join } from "node:path";
import {
  CORRELATIVE_SOURCE,
  compareCorrelatives,
  sameCorrelative,
} from "../../domain/correlative.js";
import { FOLDER_RESERVATION_MARKER } from "../../domain/reservation.js";
import type { FileSystemPort } from "../../ports/file-system.js";
import type { PathsService } from "../paths-service.js";
import { collectFilesByExt, getDocsDir, sessionCorrelative } from "./common.js";
import { isRollbackSql } from "./rollback.js";

export interface GraduatedBundle {
  nnn: string;
  /** Legacy per-session bundles carry the origin session; export-scripts bundles don't. */
  session_code: string | null;
  slug: string;
  /**
   * `named` = NNN-<slug>, how export-scripts names a bundle now · `export` =
   * NNN-export-scripts-YYYY-MM-DD, how it named one until 34.0.1 · `legacy` =
   * old NNN-sessionNNN-slug.
   */
  kind: "export" | "legacy" | "named";
  path: string;
  forward_count: number;
  rollback_count: number;
  metadata?: "present" | "absent";
  supersedes?: string[];
  requires?: string[];
  superseded_by?: string[];
  origin_standalone_sql?: string[];
  /** Every consumed SQL the manifest records, by original path, with its byte digest. */
  origin_registered?: RegisteredOrigin[];
}

/** One SQL a bundle consumed, as its manifest records it. */
export interface RegisteredOrigin {
  path: string;
  digest: string;
}

/**
 * Where a bundle published up to 34.0.1 kept what it consumed; never part of
 * what it applies. A bundle published now deletes what it consumes instead.
 */
const BUNDLE_ARCHIVE_DIR = "archivo";

/** The files of a bundle with this extension, leaving out the `archivo/` of an older one. */
export async function bundleFiles(
  fs: FileSystemPort,
  bundlePath: string,
  ext: string,
): Promise<string[]> {
  const archive = join(bundlePath, BUNDLE_ARCHIVE_DIR);
  return (await collectFilesByExt(fs, bundlePath, ext)).filter(
    (path) =>
      path !== archive && !path.startsWith(`${archive}/`) && !path.startsWith(`${archive}\\`),
  );
}

/** How export-scripts named a bundle up to 34.0.1; it names one `NNN-<slug>` now. */
const MODERN_BUNDLE_RE = new RegExp(
  `^(${CORRELATIVE_SOURCE})-(export-scripts-\\d{4}-\\d{2}-\\d{2})$`,
);
/** Pre-redesign per-session graduation naming. */
const LEGACY_BUNDLE_RE = new RegExp(
  `^(${CORRELATIVE_SOURCE})-session(${CORRELATIVE_SOURCE})-(.+)$`,
);

export async function listGraduatedBundles(
  fs: FileSystemPort,
  cwd: string,
  paths: PathsService,
  options: { sessionCode?: string; sourceAlias?: string } = {},
): Promise<GraduatedBundle[]> {
  let docsDir: string;
  try {
    docsDir = await getDocsDir(fs, cwd, paths, options.sourceAlias);
  } catch {
    return [];
  }
  const scriptsDir = join(docsDir, "scripts");
  if (!(await fs.exists(scriptsDir))) return [];

  const targetCode = sessionCorrelative(options.sessionCode);
  const dirEntries = (await fs.list(scriptsDir))
    .filter((e) => e.type === "dir")
    .sort(compareBundleEntries);

  const bundles: GraduatedBundle[] = [];
  for (const entry of dirEntries) {
    const bundle = await readGraduatedBundle(fs, entry, targetCode);
    if (bundle !== null) bundles.push(bundle);
  }
  linkSupersededBundles(bundles);
  return bundles;
}

async function readBundleManifest(
  fs: FileSystemPort,
  path: string,
): Promise<{
  supersedes: string[];
  requires: string[];
  standalone: string[];
  registered: RegisteredOrigin[];
} | null> {
  if (!(await fs.exists(path))) return null;
  try {
    const value: unknown = JSON.parse(await fs.readText(path));
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as Record<string, unknown>;
    if (
      ![candidate.supersedes, candidate.requires].every(
        (items) => Array.isArray(items) && items.every((item) => typeof item === "string"),
      )
    )
      return null;
    const origin = candidate.origin as { standalone_sql?: unknown; pending?: unknown } | undefined;
    const standalone = originFiles(origin?.standalone_sql);
    return {
      supersedes: candidate.supersedes as string[],
      requires: candidate.requires as string[],
      standalone: standalone.map((file) => file.path),
      registered: [...standalone, ...originFiles(origin?.pending)].filter(
        (file): file is RegisteredOrigin => file.digest !== undefined,
      ),
    };
  } catch {
    return null;
  }
}

function originFiles(value: unknown): { path: string; digest?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file: { path?: unknown; digest?: unknown }) =>
    typeof file?.path === "string"
      ? [{ path: file.path, ...(typeof file.digest === "string" ? { digest: file.digest } : {}) }]
      : [],
  );
}

function compareBundleEntries(
  left: { name: string; path: string },
  right: { name: string; path: string },
): number {
  const leftNumber = parseBundleName(left.name)?.nnn;
  const rightNumber = parseBundleName(right.name)?.nnn;
  if (leftNumber !== undefined && rightNumber !== undefined) {
    return compareCorrelatives(leftNumber, rightNumber) || left.name.localeCompare(right.name);
  }
  return left.name.localeCompare(right.name);
}

function parseBundleName(
  name: string,
): Pick<GraduatedBundle, "nnn" | "session_code" | "slug" | "kind"> | null {
  const modern = name.match(MODERN_BUNDLE_RE);
  if (modern?.[1] && modern[2]) {
    return { nnn: modern[1], session_code: null, slug: modern[2], kind: "export" };
  }
  const legacy = name.match(LEGACY_BUNDLE_RE);
  if (legacy?.[1] && legacy[2] && legacy[3]) {
    return { nnn: legacy[1], session_code: legacy[2], slug: legacy[3], kind: "legacy" };
  }
  const named = name.match(new RegExp(`^(${CORRELATIVE_SOURCE})-(.+)$`));
  if (named?.[1] && named[2])
    return { nnn: named[1], session_code: null, slug: named[2], kind: "named" };
  return null;
}

export interface StandaloneSql {
  name: string;
  path: string;
  size: number | null;
  is_rollback: boolean;
}

/**
 * Loose SQL files at the top level of docs/scripts (outside any bundle dir) —
 * the "source B" of export-scripts, listed deterministically so the skill does
 * not have to walk the filesystem itself.
 */
export async function listStandaloneSql(
  fs: FileSystemPort,
  cwd: string,
  paths: PathsService,
  options: { sourceAlias?: string } = {},
): Promise<StandaloneSql[]> {
  let docsDir: string;
  try {
    docsDir = await getDocsDir(fs, cwd, paths, options.sourceAlias);
  } catch {
    return [];
  }
  const scriptsDir = join(docsDir, "scripts");
  if (!(await fs.exists(scriptsDir))) return [];

  const files = (await fs.list(scriptsDir))
    .filter((e) => e.type === "file" && e.name.endsWith(".sql"))
    .sort((a, b) => a.name.localeCompare(b.name));

  const items: StandaloneSql[] = [];
  for (const f of files) {
    let size: number | null = null;
    try {
      size = (await fs.stat(f.path)).size;
    } catch {
      // best-effort: unreadable size never drops the listing
    }
    items.push({
      name: f.name,
      path: f.path,
      size,
      // Case-insensitive: covers both x.rollback.sql and the house 00-ROLLBACK.sql.
      is_rollback: isRollbackSql(f.path),
    });
  }
  return items;
}

/** One work's drafts in `docs/scripts/pendientes/<work>/`. */
export interface PendingWork {
  /** The work folder's name: what names the piece and what `--exclude` takes. */
  name: string;
  path: string;
  /** Its `.sql` files, sorted. */
  files: string[];
}

/** The drafts waiting in `docs/scripts/pendientes/`, one piece per work folder. */
export async function listPendingWork(
  fs: FileSystemPort,
  cwd: string,
  paths: PathsService,
  options: { sourceAlias?: string } = {},
): Promise<PendingWork[]> {
  let docsDir: string;
  try {
    docsDir = await getDocsDir(fs, cwd, paths, options.sourceAlias);
  } catch {
    return [];
  }
  const pending = join(docsDir, "scripts", "pendientes");
  if (!(await fs.exists(pending))) return [];
  const works: PendingWork[] = [];
  for (const entry of (await fs.list(pending)).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.type !== "dir") continue;
    const files = (await collectFilesByExt(fs, entry.path, ".sql")).sort();
    if (files.length > 0) works.push({ name: entry.name, path: entry.path, files });
  }
  return works;
}

/**
 * What the bundles archived inside this one had registered: up to 34.0.1 a
 * superseded bundle moved into `archivo/` stopped being listed on its own, and
 * without this the SQL it had consolidated would read as unregistered and ship twice.
 */
async function archivedRegistrations(
  fs: FileSystemPort,
  bundlePath: string,
): Promise<RegisteredOrigin[]> {
  const archive = join(bundlePath, BUNDLE_ARCHIVE_DIR);
  if (!(await fs.exists(archive))) return [];
  const out: RegisteredOrigin[] = [];
  for (const entry of await fs.list(archive)) {
    if (entry.type !== "dir") continue;
    const manifest = await readBundleManifest(fs, join(entry.path, "bundle.json"));
    if (manifest !== null) out.push(...manifest.registered);
    out.push(...(await archivedRegistrations(fs, entry.path)));
  }
  return out;
}

function linkSupersededBundles(bundles: GraduatedBundle[]): void {
  for (const bundle of bundles) {
    for (const name of bundle.supersedes ?? []) {
      const older = bundles.find((other) => other !== bundle && basename(other.path) === name);
      older?.superseded_by?.push(basename(bundle.path));
    }
  }
}

async function readGraduatedBundle(
  fs: FileSystemPort,
  entry: { path: string; name: string },
  targetCode: string | null,
): Promise<GraduatedBundle | null> {
  if (await fs.exists(join(entry.path, FOLDER_RESERVATION_MARKER))) return null;
  const parsed = parseBundleName(entry.name);
  if (!parsed) return null;
  // The session filter only applies to legacy bundles (modern ones are cross-session).
  if (
    targetCode !== null &&
    (parsed.session_code === null || !sameCorrelative(parsed.session_code, targetCode))
  ) {
    return null;
  }
  const sqlFiles = await bundleFiles(fs, entry.path, ".sql");
  if (sqlFiles.length === 0) return null; // a reserved folder with just a marker is not a bundle
  const rollback = sqlFiles.filter(isRollbackSql);
  const forward = sqlFiles.filter((f) => !isRollbackSql(f));
  const manifest = await readBundleManifest(fs, join(entry.path, "bundle.json"));
  const inherited = await archivedRegistrations(fs, entry.path);
  return {
    ...parsed,
    path: entry.path,
    forward_count: forward.length,
    rollback_count: rollback.length,
    metadata: manifest === null ? "absent" : "present",
    ...(manifest === null
      ? {}
      : {
          supersedes: manifest.supersedes,
          requires: manifest.requires,
          origin_standalone_sql: manifest.standalone,
          origin_registered: [...manifest.registered, ...inherited],
        }),
    superseded_by: [],
  };
}
