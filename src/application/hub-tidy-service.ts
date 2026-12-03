import { posix } from "node:path";
import { leadingCorrelative, nextCorrelative } from "../domain/correlative.js";
import {
  DOCS_FOLDER,
  EXEMPT_FOLDERS,
  FIXED_FORMS,
  PENDING_FOLDER,
  SCRIPTS_FOLDER,
  within,
} from "../domain/docs-order.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { GitPort } from "../ports/git.js";
import { folderNumbering } from "./doc-flow/numbering.js";
import { withCwdLock } from "./lock-service.js";
import type { PathsService } from "./paths-service.js";
import { collectFilesByExt } from "./release-data/common.js";
import type { SemanticFailure, SemanticParse } from "./semantic-operation/protocol.js";
import { publishArtifacts } from "./semantic-operation/publish.js";
import { type UnsortedDoc, listUnsortedDocs } from "./unsorted-docs-service.js";

/**
 * `aw hub tidy`: puts the hub's loose documents in order, from what the CLI
 * computes alone.
 *
 * Two suggestions and nothing else: a document without a number gets the next
 * one of its own folder, in the order of its first commit; a folder of
 * documents at the hub root moves to `docs/<name>/`. Loose SQL of
 * `docs/scripts/` becomes a draft of `pendientes/`. Nothing changes category.
 * The view writes nothing; `--apply` does all of it or none of it, under the
 * hub lock, with the Markdown links that point at what moved updated.
 */

/** The work folder of `pendientes/` that receives loose SQL nobody registered. */
const LOOSE_WORK = "sueltos";

export interface TidyMove {
  from: string;
  to: string;
  kind: "file" | "dir";
  /** The number it takes in its folder; absent for a move to `docs/` or to `pendientes/`. */
  number?: string;
}

export interface TidyLink {
  file: string;
  from: string;
  to: string;
}

export interface TidyView {
  moves: TidyMove[];
  links_updated: TidyLink[];
  /** Links in documents `hub tidy` never edits: specs past draft, plans, notes. */
  links_stale: TidyLink[];
  /** Documents out of order the CLI has no suggestion for, with the reason. */
  untouched: Array<{ path: string; reason: string }>;
}

export interface TidyApplied {
  moved: Array<{ from: string; to: string }>;
  edited: string[];
}

interface TidyPlan extends TidyView {
  edits: Array<{ path: string; content: string }>;
}

/** What `aw hub tidy` would do, writing nothing; `only` limits it to those paths. */
export async function viewHubTidy(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
  only: readonly string[] = [],
): Promise<SemanticParse<TidyView>> {
  const plan = await planTidy(fs, paths, git, only);
  if (!plan.ok) return plan;
  const { edits: _edits, ...view } = plan.value;
  return { ok: true, value: view };
}

/** Every suggestion of the view, or only those under `only`: all of them or none. */
export async function applyHubTidy(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
  only: readonly string[] = [],
): Promise<SemanticParse<TidyView & TidyApplied>> {
  // Planned under the lock: the numbers and destinations it applies are the
  // ones nobody else can take before the moves land.
  const result = await withCwdLock(fs, paths, async (): Promise<SemanticParse<TidyPlan>> => {
    const plan = await planTidy(fs, paths, git, only);
    if (!plan.ok || plan.value.moves.length === 0) return plan;
    const published = await publishArtifacts(
      fs,
      paths.hubDir(),
      plan.value.edits.map((edit) => ({ ...edit, overwrite: true })),
      { moves: plan.value.moves.map(({ from, to }) => ({ from, to })) },
    );
    return published.ok ? plan : published;
  });
  if ("error" in result) {
    return failure("LOCK_BUSY", result.error, "esperá a que termine la otra operación");
  }
  if (!result.ok) return result;
  const { edits, ...view } = result.value;
  const moved = await expandMoves(fs, paths.hubDir(), view.moves);
  const edited = edits
    .map((edit) => view.moves.reduce((path, move) => remap(path, move), edit.path))
    .filter((path) => !moved.some((entry) => entry.to === path));
  return { ok: true, value: { ...view, moved, edited } };
}

// ── suggestions ─────────────────────────────────────────────────────────────

async function planTidy(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
  only: readonly string[],
): Promise<SemanticParse<TidyPlan>> {
  const root = paths.hubDir();
  const all = await listUnsortedDocs(fs, paths, git);
  const unknown = only.find((path) => !all.some((item) => within(item.path, path)));
  if (unknown !== undefined) {
    return failure(
      "TIDY_ONLY_UNKNOWN",
      `'${unknown}' no es ni contiene un documento sin ordenar`,
      "corré aw hub tidy sin --only para ver las rutas que ofrece",
    );
  }
  const items =
    only.length === 0 ? all : all.filter((item) => only.some((path) => within(item.path, path)));
  const untouched: TidyView["untouched"] = [];
  const candidates: TidyMove[] = [];
  const toNumber: UnsortedDoc[] = [];
  for (const item of items) {
    if (isRootFolder(item)) candidates.push(rootFolderMove(item));
    else if (within(item.path, SCRIPTS_FOLDER)) {
      const move = scriptMove(item);
      if (move === null) untouched.push({ path: item.path, reason: item.expected });
      else candidates.push(move);
    } else toNumber.push(item);
  }
  candidates.push(...(await numberMoves(fs, paths, git, toNumber)));
  const moves = await freeTargets(fs, root, candidates, untouched);
  const links = await rewriteLinks(fs, root, moves);
  return {
    ok: true,
    value: {
      moves,
      links_updated: links.updated,
      links_stale: links.stale,
      untouched: untouched.sort((left, right) => left.path.localeCompare(right.path)),
      edits: links.edits,
    },
  };
}

function isRootFolder(item: UnsortedDoc): boolean {
  return item.kind === "dir" && !item.path.includes("/");
}

function rootFolderMove(item: UnsortedDoc): TidyMove {
  return { from: item.path, to: `${DOCS_FOLDER}/${item.path}`, kind: "dir" };
}

/**
 * Loose SQL becomes a draft of `pendientes/sueltos/`, and a loose folder a work
 * of `pendientes/` of its own, so its drafts stay material of the next export.
 */
function scriptMove(item: UnsortedDoc): TidyMove | null {
  const name = posix.basename(item.path);
  if (item.kind === "dir") {
    const work = slugOf(name) || LOOSE_WORK;
    return { from: item.path, to: `${PENDING_FOLDER}/${work}`, kind: "dir" };
  }
  if (!item.path.endsWith(".sql")) return null;
  return { from: item.path, to: `${PENDING_FOLDER}/${LOOSE_WORK}/${name}`, kind: "file" };
}

/**
 * Each document takes the next number of the folder it is in (loose Markdown of
 * the hub root, that of `docs/`), in the order of its first commit and, without
 * history, of its name. A spec or a plan keeps its `NNN-<form>-<slug>.md` form
 * and a number it already carries.
 */
async function numberMoves(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
  items: readonly UnsortedDoc[],
): Promise<TidyMove[]> {
  const byFolder = new Map<string, UnsortedDoc[]>();
  for (const item of items) {
    const folder = item.path.includes("/") ? posix.dirname(item.path) : DOCS_FOLDER;
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), item]);
  }
  const moves: TidyMove[] = [];
  for (const [folder, docs] of byFolder) {
    let next = (await folderNumbering(fs, paths, folder)).next;
    for (const item of await byFirstCommit(git, paths.hubDir(), docs)) {
      const own = leadingCorrelative(posix.basename(item.path));
      const number = own ?? next;
      if (own === null) next = nextCorrelative(next);
      moves.push({
        from: item.path,
        to: `${folder}/${numberedName(folder, item, number)}`,
        kind: item.kind,
        number,
      });
    }
  }
  return moves;
}

async function byFirstCommit(
  git: GitPort | undefined,
  root: string,
  items: readonly UnsortedDoc[],
): Promise<UnsortedDoc[]> {
  const dated: Array<{ item: UnsortedDoc; at: number }> = [];
  for (const item of items) {
    const at = await git?.firstCommitTime?.(root, item.path).catch(() => null);
    dated.push({ item, at: at ?? Number.MAX_SAFE_INTEGER });
  }
  return dated
    .sort((left, right) => left.at - right.at || left.item.path.localeCompare(right.item.path))
    .map((entry) => entry.item);
}

function numberedName(folder: string, item: UnsortedDoc, number: string): string {
  const name = posix.basename(item.path);
  const form = FIXED_FORMS.get(folder);
  if (form !== undefined && item.kind === "file" && name.endsWith(".md")) {
    const stem = name
      .slice(0, -".md".length)
      .replace(/^\d{3,}-/, "")
      .replace(new RegExp(`^${form}-`), "");
    return `${number}-${form}-${slugOf(stem) || "documento"}.md`;
  }
  return `${number}-${name}`;
}

/** Lowercase ASCII with dashes: what a spec slug or a work folder accepts. */
function slugOf(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The moves whose destination is free; the rest are left untouched with the reason. */
async function freeTargets(
  fs: FileSystemPort,
  root: string,
  candidates: readonly TidyMove[],
  untouched: TidyView["untouched"],
): Promise<TidyMove[]> {
  const taken = new Set<string>();
  const moves: TidyMove[] = [];
  for (const move of candidates) {
    if (taken.has(move.to) || (await fs.exists(posix.join(root, move.to)))) {
      untouched.push({ path: move.from, reason: `${move.to} ya existe` });
      continue;
    }
    taken.add(move.to);
    moves.push(move);
  }
  return moves;
}

/** Each moved folder spelled as the files it carried, so a commit can name them. */
async function expandMoves(
  fs: FileSystemPort,
  root: string,
  moves: readonly TidyMove[],
): Promise<Array<{ from: string; to: string }>> {
  const moved: Array<{ from: string; to: string }> = [];
  for (const move of moves) {
    if (move.kind === "file") {
      moved.push({ from: move.from, to: move.to });
      continue;
    }
    const dir = posix.join(root, move.to);
    for (const file of (await collectFilesByExt(fs, dir, "")).sort()) {
      const inside = posix.relative(dir, file.split("\\").join("/"));
      moved.push({ from: `${move.from}/${inside}`, to: `${move.to}/${inside}` });
    }
  }
  return moved;
}

// ── links ───────────────────────────────────────────────────────────────────

/** Folders whose documents keep their own bytes: their links are only listed. */
const FROZEN_FOLDERS: readonly string[] = ["docs/plans", SCRIPTS_FOLDER, ...EXEMPT_FOLDERS];

/** Documents whose links `hub tidy` updates; everything else only gets listed. */
function isLive(path: string, text: string): boolean {
  if (path === "README.md" || path === "AGENTS.md") return true;
  if (!within(path, DOCS_FOLDER)) return false;
  if (FROZEN_FOLDERS.some((folder) => within(path, folder))) return false;
  if (within(path, "docs/specs")) return /^status:\s*draft\s*$/m.test(frontmatter(text));
  return true;
}

function frontmatter(text: string): string {
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  return match?.[1] ?? "";
}

async function rewriteLinks(
  fs: FileSystemPort,
  root: string,
  moves: readonly TidyMove[],
): Promise<{
  updated: TidyLink[];
  stale: TidyLink[];
  edits: Array<{ path: string; content: string }>;
}> {
  const mapPath = (path: string): string | null => {
    for (const move of moves) {
      const next = remap(path, move);
      if (next !== path) return next;
    }
    return null;
  };
  const updated: TidyLink[] = [];
  const stale: TidyLink[] = [];
  const edits: Array<{ path: string; content: string }> = [];
  for (const path of await markdownFiles(fs, root, moves)) {
    const text = await fs.readText(posix.join(root, path));
    const moved = mapPath(path);
    const found: TidyLink[] = [];
    const content = await relinkDocument(fs, root, { path, moved, text }, mapPath, found);
    if (found.length === 0) continue;
    if (moved !== null || isLive(path, text)) {
      updated.push(...found);
      edits.push({ path, content });
    } else {
      stale.push(...found);
    }
  }
  return { updated, stale, edits };
}

async function relinkDocument(
  fs: FileSystemPort,
  root: string,
  doc: { path: string; moved: string | null; text: string },
  mapPath: (path: string) => string | null,
  found: TidyLink[],
): Promise<string> {
  const exists = async (target: string) =>
    mapPath(target) !== null || (await fs.exists(posix.join(root, target)));
  const rewrite = async (whole: string, head: string, raw: string, tail: string) => {
    const angled = raw.startsWith("<") && raw.endsWith(">");
    const target = angled ? raw.slice(1, -1) : raw;
    const next = await relink(doc.path, doc.moved ?? doc.path, target, mapPath, exists);
    if (next === null) return whole;
    found.push({ file: doc.path, from: target, to: next });
    return `${head}${angled ? `<${next}>` : next}${tail}`;
  };
  const inline = await replaceAsync(doc.text, LINK, rewrite);
  const rewritten = await replaceAsync(inline, REFERENCE, rewrite);
  // A hub path named outside a link — in a code span or bare between `<…>` —
  // reads from the hub root, so it moves with its document.
  const hubPath = (open: string, close: string) => (whole: string, target: string) => {
    const next = mapPath(target);
    if (next === null) return whole;
    found.push({ file: doc.path, from: target, to: next });
    return `${open}${next}${close}`;
  };
  return rewritten.replace(CODE_PATH, hubPath("`", "`")).replace(ANGLE_PATH, hubPath("<", ">"));
}

/** `[x](target)`, `[x](<target>)` and `[x](target "title")`. */
const LINK = /(\[[^\]]*\]\()(<[^>\n]+>|[^)\s]+)((?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\))/g;
/** A reference definition: `[x]: target` or `[x]: <target> "title"`. */
const REFERENCE = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]+>|\S+)()/gm;
const CODE_PATH = /`((?:docs\/)?[^`\s]+\.[a-z0-9]+)`/g;
/**
 * A bare `<path>`: not a CommonMark link (it has no scheme), yet a reader
 * follows it. The `<…>` destination of a link or a reference is not bare: its
 * target resolves from the document, and LINK/REFERENCE already handled it.
 */
const ANGLE_PATH = /(?<!\]\(|\]:[ \t]*)<([^<>\s:`]+\.[a-z0-9]+)>/g;

async function relink(
  docOld: string,
  docNew: string,
  target: string,
  mapPath: (path: string) => string | null,
  exists: (path: string) => Promise<boolean>,
): Promise<string | null> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#") || target.startsWith("/")) {
    return null;
  }
  const [bare = "", ...fragment] = target.split("#");
  const suffix = fragment.length > 0 ? `#${fragment.join("#")}` : "";
  const absolute = posix.normalize(posix.join(posix.dirname(docOld), bare));
  if (absolute.startsWith("..")) return null;
  const mapped = mapPath(absolute);
  if (mapped === null && docOld === docNew) return null;
  if (!(await exists(absolute))) return null;
  const relative = posix.relative(posix.dirname(docNew), mapped ?? absolute) || ".";
  // A folder link keeps its trailing slash: `posix.relative` drops it, and the
  // link would read as changed when it points at the same place.
  const slash = bare.endsWith("/") && !relative.endsWith("/") ? "/" : "";
  const next = `${relative}${slash}${suffix}`;
  return next === target ? null : next;
}

async function replaceAsync(
  text: string,
  pattern: RegExp,
  replace: (whole: string, head: string, target: string, tail: string) => Promise<string>,
): Promise<string> {
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(
      text.slice(last, match.index),
      await replace(match[0], match[1] ?? "", match[2] ?? "", match[3] ?? ""),
    );
    last = (match.index ?? 0) + match[0].length;
  }
  parts.push(text.slice(last));
  return parts.join("");
}

/** Every Markdown file a link could live in: the hub root, `docs/` and the folders that move. */
async function markdownFiles(
  fs: FileSystemPort,
  root: string,
  moves: readonly TidyMove[],
): Promise<string[]> {
  const out = new Set<string>();
  for (const entry of await fs.list(root)) {
    if (entry.type === "file" && entry.name.endsWith(".md")) out.add(entry.name);
  }
  const rootFolders = moves.filter((move) => !move.from.includes("/")).map((move) => move.from);
  for (const folder of [DOCS_FOLDER, ...rootFolders]) {
    const dir = posix.join(root, folder);
    if (!(await fs.exists(dir))) continue;
    for (const file of await collectFilesByExt(fs, dir, ".md")) {
      out.add(posix.relative(root, file.split("\\").join("/")));
    }
  }
  return [...out].filter((path) => !path.split("/").some((part) => part.startsWith("."))).sort();
}

function remap(path: string, move: TidyMove): string {
  if (path === move.from) return move.to;
  if (move.kind === "dir" && path.startsWith(`${move.from}/`)) {
    return `${move.to}${path.slice(move.from.length)}`;
  }
  return path;
}

function failure<T>(code: string, message: string, action: string): SemanticParse<T> {
  const value: SemanticFailure = { code, message, action };
  return { ok: false, failure: value };
}
