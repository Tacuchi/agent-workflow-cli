import { createHash } from "node:crypto";
import { posix } from "node:path";
import { correlativeValue, formatCorrelative, leadingCorrelative } from "../domain/correlative.js";
import type { DocsLayout, NumberedCategory } from "../domain/docs-order.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { GitPort } from "../ports/git.js";
import { resolveDocsLayout } from "./docs-canon-service.js";
import { withCwdLock } from "./lock-service.js";
import type { PathsService } from "./paths-service.js";
import {
  appendPublications,
  publicationRows,
  publicationsLedgerFile,
  publishedCorrelatives,
} from "./publications-ledger.js";
import { listGraduatedBundles } from "./release-data/bundles.js";
import { collectFilesByExt } from "./release-data/common.js";
import {
  type SemanticFailure,
  type SemanticParse,
  type SemanticRequest,
  buildSemanticRequest,
  semanticDigest,
} from "./semantic-operation/protocol.js";
import { publishArtifacts } from "./semantic-operation/publish.js";
import { type UnsortedDoc, listUnsortedDocs } from "./unsorted-docs-service.js";

/**
 * `aw hub-tidy`: puts the hub's loose documents in order.
 *
 * Three stateless stages like `persist`: `prepare` lists what is out of order
 * and seals it; the agent answers a category and a slug per document; `validate`
 * shows every move with its number and every link it updates or leaves behind,
 * writing nothing; `apply` does all of it or none of it. The CLI owns numbering,
 * SQL destinations and link rewriting; the agent only classifies.
 */

const OPERATION = "hub-tidy";
/** Categories a loose document may be ordered into: the deliverable ones, never a spec or plan. */
const TIDY_INFIXES: readonly string[] = ["research", "report", "manual", "diagram"];
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** The work folder of `pendientes/` that receives loose SQL nobody registered. */
const LOOSE_WORK = "sueltos";

export interface TidyItem extends UnsortedDoc {
  digest: string;
  /** Unix seconds of its first commit; null when git never saw it. */
  first_commit: number | null;
  /** Set for SQL: where the CLI moves it, without asking. */
  sql_destination?: string;
  sql_reason?: "registrado" | "pendiente";
}

export interface TidyPrepared {
  request: SemanticRequest;
  items: TidyItem[];
  layout: DocsLayout;
}

export interface TidyMove {
  from: string;
  to: string;
  kind: "file" | "dir";
  number?: string;
  category?: string;
  reason?: string;
}

export interface TidyLink {
  file: string;
  from: string;
  to: string;
}

export interface TidyPreview {
  moves: TidyMove[];
  links_updated: TidyLink[];
  /** Links in documents `hub-tidy` never edits: specs past draft, plans, notes. */
  links_stale: TidyLink[];
  /** Documents left as they are because the answer did not order them. */
  untouched: string[];
}

export interface TidyValidation {
  preview: TidyPreview;
  approval_digest: string;
}

export interface TidyApplied {
  moved: Array<{ from: string; to: string }>;
  edited: string[];
}

interface TidyPlan extends TidyValidation {
  edits: Array<{ path: string; content: string }>;
}

// ── prepare ─────────────────────────────────────────────────────────────────

export async function prepareHubTidy(
  fs: FileSystemPort,
  paths: PathsService,
  git: GitPort | undefined,
): Promise<SemanticParse<TidyPrepared>> {
  const resolved = await resolveDocsLayout(fs, paths);
  if (!resolved.ok) {
    return failure(
      "DOCS_CANON_INVALID",
      resolved.error,
      "corregí la sección [docs] de la configuración",
    );
  }
  const root = paths.hubDir();
  const layout = resolved.layout;
  const registered = await registeredSql(fs, paths);
  const items: TidyItem[] = [];
  for (const doc of await listUnsortedDocs(fs, root, layout)) {
    const digest = await unitDigest(fs, root, doc);
    const item: TidyItem = {
      ...doc,
      digest,
      first_commit: (await git?.firstCommitTime?.(root, doc.path).catch(() => null)) ?? null,
    };
    if (doc.kind === "file" && doc.path.endsWith(".sql") && within(doc.path, layout.scripts)) {
      const bundle = registered.get(`${doc.path}\u0000${digest}`);
      const name = posix.basename(doc.path);
      item.sql_destination =
        bundle === undefined
          ? `${layout.scripts}/pendientes/${LOOSE_WORK}/${name}`
          : `${bundle}/archivo/${name}`;
      item.sql_reason = bundle === undefined ? "pendiente" : "registrado";
    }
    items.push(item);
  }
  const request = buildSemanticRequest({
    operation: OPERATION,
    inputs: { layout, items },
    contract: CONTRACT,
    inventory: {
      items,
      categories: tidyCategories(layout).map((category) => ({
        category: category.folder,
        extensions: category.extensions,
      })),
    },
    allowedDestinations: tidyCategories(layout).map((category) => category.folder),
    limits: { max_artifacts: 0, max_artifact_bytes: 0 },
    readSet: items.map((item) => item.path),
    readSetBytes: 0,
    sealed: "la lista de documentos sin ordenar, su contenido y el canon de [docs]",
  });
  return { ok: true, value: { request, items, layout } };
}

const CONTRACT = [
  'Respondé {version: 1, operation: "hub-tidy", input_digest, state: "proposed", decisions: {docs: [{path, category, slug}]}}.',
  "Un elemento por documento de inventory.items que quieras ordenar; el que no nombres queda como está.",
  "category es una de inventory.categories; slug en minúsculas con guiones. Un archivo necesita una extensión que la categoría acepte.",
  "Los SQL ya traen su destino (sql_destination): no se nombran. El número lo asigna el CLI, en el orden del primer commit.",
].join(" ");

function tidyCategories(layout: DocsLayout): NumberedCategory[] {
  return layout.categories.filter((category) => TIDY_INFIXES.includes(category.infix));
}

/** `<path>\0<digest>` → the bundle folder whose manifest registers that SQL. */
async function registeredSql(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const bundle of await listGraduatedBundles(fs, paths.hubDir(), paths)) {
    const folder = posix.relative(
      paths.hubDir().split("\\").join("/"),
      bundle.path.split("\\").join("/"),
    );
    for (const file of bundle.origin_registered ?? [])
      out.set(`${file.path}\u0000${file.digest}`, folder);
  }
  return out;
}

async function unitDigest(fs: FileSystemPort, root: string, doc: UnsortedDoc): Promise<string> {
  const absolute = posix.join(root, doc.path);
  if (doc.kind === "file") return await bytesDigest(fs, absolute);
  const files: Record<string, string> = {};
  for (const file of (await collectFilesByExt(fs, absolute, "")).sort()) {
    files[posix.relative(absolute, file)] = await bytesDigest(fs, file);
  }
  return `sha256:${semanticDigest(files)}`;
}

async function bytesDigest(fs: FileSystemPort, path: string): Promise<string> {
  return `sha256:${createHash("sha256")
    .update(await fs.readBytes(path))
    .digest("hex")}`;
}

// ── validate ────────────────────────────────────────────────────────────────

interface Decision {
  path: string;
  category: string;
  slug: string;
}

export async function validateHubTidy(
  fs: FileSystemPort,
  paths: PathsService,
  raw: string,
  prepared: TidyPrepared,
): Promise<SemanticParse<TidyValidation>> {
  const plan = await planTidy(fs, paths, raw, prepared);
  if (!plan.ok) return plan;
  return {
    ok: true,
    value: { preview: plan.value.preview, approval_digest: plan.value.approval_digest },
  };
}

async function planTidy(
  fs: FileSystemPort,
  paths: PathsService,
  raw: string,
  prepared: TidyPrepared,
): Promise<SemanticParse<TidyPlan>> {
  const decisions = readDecisions(raw, prepared);
  if (!decisions.ok) return decisions;
  const moves = await assignMoves(fs, paths, prepared, decisions.value);
  if (!moves.ok) return moves;
  const links = await rewriteLinks(fs, paths.hubDir(), moves.value);
  const decided = new Set(moves.value.map((move) => move.from));
  const preview: TidyPreview = {
    moves: moves.value,
    links_updated: links.updated,
    links_stale: links.stale,
    untouched: prepared.items.map((item) => item.path).filter((path) => !decided.has(path)),
  };
  const approval_digest = semanticDigest({
    operation: OPERATION,
    input_digest: prepared.request.input_digest,
    moves: moves.value.map(({ from, to }) => ({ from, to })),
    edits: links.edits.map((edit) => ({ path: edit.path, digest: semanticDigest(edit.content) })),
  });
  return { ok: true, value: { preview, approval_digest, edits: links.edits } };
}

function readDecisions(raw: string, prepared: TidyPrepared): SemanticParse<Decision[]> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return failure(
      "SEMANTIC_RESPONSE_INVALID",
      "la respuesta no es JSON válido",
      "reenviá la respuesta como un único objeto JSON",
    );
  }
  const envelope = (value ?? {}) as Record<string, unknown>;
  if (envelope.operation !== OPERATION) {
    return failure(
      "SEMANTIC_RESPONSE_INVALID",
      `operation tiene que ser '${OPERATION}'`,
      "respondé según el contract de prepare",
    );
  }
  if (envelope.input_digest !== prepared.request.input_digest) {
    return failure(
      "SEMANTIC_STALE",
      `el hub cambió desde prepare: ${prepared.request.sealed ?? ""}`,
      "volvé a correr aw hub-tidy prepare y respondé sobre el inventario nuevo",
    );
  }
  if (envelope.state !== "proposed") {
    return failure(
      "SEMANTIC_RESPONSE_INVALID",
      "state tiene que ser 'proposed'",
      "respondé según el contract de prepare",
    );
  }
  const docs = (envelope.decisions as { docs?: unknown } | undefined)?.docs ?? [];
  if (!Array.isArray(docs)) {
    return failure(
      "SEMANTIC_RESPONSE_INVALID",
      "decisions.docs tiene que ser una lista",
      "respondé según el contract de prepare",
    );
  }
  const out: Decision[] = [];
  for (const entry of docs as Array<Record<string, unknown>>) {
    const problem = decisionProblem(entry, prepared, out);
    if (problem !== null) return failure("TIDY_DECISION_INVALID", problem, "corregí esa decisión");
    out.push({
      path: entry.path as string,
      category: entry.category as string,
      slug: entry.slug as string,
    });
  }
  return { ok: true, value: out };
}

function decisionProblem(
  entry: Record<string, unknown>,
  prepared: TidyPrepared,
  seen: readonly Decision[],
): string | null {
  const { path, category, slug } = entry;
  if (typeof path !== "string" || typeof category !== "string" || typeof slug !== "string") {
    return "cada decisión necesita path, category y slug de texto";
  }
  const item = prepared.items.find((candidate) => candidate.path === path);
  if (item === undefined) return `'${path}' no está entre los documentos sin ordenar`;
  if (item.sql_destination !== undefined) return `'${path}' es SQL: su destino lo fija el CLI`;
  if (seen.some((decision) => decision.path === path)) return `'${path}' aparece dos veces`;
  const target = tidyCategories(prepared.layout).find((entry) => entry.folder === category);
  if (target === undefined) return `'${category}' no es una categoría de inventory.categories`;
  if (!SLUG.test(slug)) return `slug '${slug}' no está en minúsculas con guiones`;
  if (item.kind === "file" && !target.extensions.some((ext) => path.endsWith(ext))) {
    return `'${path}' no tiene una extensión que ${category} acepte (${target.extensions.join(", ")})`;
  }
  return null;
}

/** Numbers each decided document in the order of its first commit, after what is taken. */
async function assignMoves(
  fs: FileSystemPort,
  paths: PathsService,
  prepared: TidyPrepared,
  decisions: readonly Decision[],
): Promise<SemanticParse<TidyMove[]>> {
  const moves: TidyMove[] = prepared.items
    .filter((item) => item.sql_destination !== undefined)
    .map((item) => ({
      from: item.path,
      to: item.sql_destination as string,
      kind: item.kind,
      reason: item.sql_reason as string,
    }));
  const categories = tidyCategories(prepared.layout);
  for (const category of categories) {
    const chosen = decisions
      .filter((decision) => decision.category === category.folder)
      .map((decision) => ({
        decision,
        item: prepared.items.find((item) => item.path === decision.path) as TidyItem,
      }))
      .sort(
        (left, right) =>
          (left.item.first_commit ?? Number.MAX_SAFE_INTEGER) -
            (right.item.first_commit ?? Number.MAX_SAFE_INTEGER) ||
          left.item.path.localeCompare(right.item.path),
      );
    let next = await highestTaken(fs, paths, category.folder);
    for (const { decision, item } of chosen) {
      next += 1n;
      const number = formatCorrelative(next);
      const name = `${number}-${category.infix}-${decision.slug}`;
      const ext =
        item.kind === "file" ? category.extensions.find((e) => item.path.endsWith(e)) : "";
      moves.push({
        from: item.path,
        to: `${category.folder}/${name}${ext ?? ""}`,
        kind: item.kind,
        number,
        category: category.folder,
      });
    }
  }
  for (const move of moves) {
    if (await fs.exists(posix.join(paths.hubDir(), move.to))) {
      return failure(
        "TIDY_TARGET_EXISTS",
        `'${move.to}' ya existe: ${move.from} no puede ocupar su lugar`,
        "renombrá o retirá ese destino y volvé a correr prepare",
      );
    }
  }
  return { ok: true, value: moves };
}

async function highestTaken(
  fs: FileSystemPort,
  paths: PathsService,
  folder: string,
): Promise<bigint> {
  const taken = new Set(await publishedCorrelatives(fs, publicationsLedgerFile(paths), folder));
  const dir = posix.join(paths.hubDir(), folder);
  if (await fs.exists(dir)) {
    for (const entry of await fs.list(dir)) {
      const number = leadingCorrelative(entry.name);
      if (number !== null) taken.add(number);
    }
  }
  let max = 0n;
  for (const number of taken) {
    const value = correlativeValue(number);
    if (value !== null && value > max) max = value;
  }
  return max;
}

// ── links ───────────────────────────────────────────────────────────────────

/** Documents whose links `hub-tidy` updates; everything else only gets listed. */
function isLive(path: string, text: string): boolean {
  if (path === "README.md" || path === "AGENTS.md") return true;
  if (path.startsWith("docs/specs/")) return /^status:\s*draft\s*$/m.test(frontmatter(text));
  return ["docs/research/", "docs/reports/", "docs/manuals/", "docs/diagrams/"].some((folder) =>
    path.startsWith(folder),
  );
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
      if (path === move.from) return move.to;
      if (move.kind === "dir" && path.startsWith(`${move.from}/`)) {
        return `${move.to}${path.slice(move.from.length)}`;
      }
    }
    return null;
  };
  const updated: TidyLink[] = [];
  const stale: TidyLink[] = [];
  const edits: Array<{ path: string; content: string }> = [];
  for (const path of await markdownFiles(fs, root)) {
    const text = await fs.readText(posix.join(root, path));
    const moved = mapPath(path);
    const live = moved !== null || isLive(path, text);
    const found: TidyLink[] = [];
    const exists = async (target: string) =>
      mapPath(target) !== null || (await fs.exists(posix.join(root, target)));
    const rewritten = await replaceAsync(text, LINK, async (whole, label, target) => {
      const next = await relink(path, moved ?? path, target, mapPath, exists);
      if (next === null) return whole;
      found.push({ file: path, from: target, to: next });
      return `${label}${next})`;
    });
    const spans = rewritten.replace(CODE_PATH, (whole, target: string) => {
      const next = mapPath(target);
      if (next === null) return whole;
      found.push({ file: path, from: target, to: next });
      return `\`${next}\``;
    });
    if (found.length === 0) continue;
    if (live) {
      updated.push(...found);
      edits.push({ path, content: spans });
    } else {
      stale.push(...found);
    }
  }
  return { updated, stale, edits };
}

const LINK = /(\[[^\]]*\]\()([^)\s]+)\)/g;
const CODE_PATH = /`((?:docs\/)?[^`\s]+\.[a-z0-9]+)`/g;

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
  const next = `${posix.relative(posix.dirname(docNew), mapped ?? absolute) || "."}${suffix}`;
  return next === target ? null : next;
}

async function replaceAsync(
  text: string,
  pattern: RegExp,
  replace: (whole: string, label: string, target: string) => Promise<string>,
): Promise<string> {
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(
      text.slice(last, match.index),
      await replace(match[0], match[1] ?? "", match[2] ?? ""),
    );
    last = (match.index ?? 0) + match[0].length;
  }
  parts.push(text.slice(last));
  return parts.join("");
}

/** Every Markdown file a link could live in: the hub root and `docs/`. */
async function markdownFiles(fs: FileSystemPort, root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.list(root)) {
    if (entry.type === "file" && entry.name.endsWith(".md")) out.push(entry.name);
  }
  const docs = posix.join(root, "docs");
  if (await fs.exists(docs)) {
    for (const file of await collectFilesByExt(fs, docs, ".md")) {
      out.push(posix.relative(root, file.split("\\").join("/")));
    }
  }
  return out.filter((path) => !path.split("/").some((part) => part.startsWith("."))).sort();
}

// ── apply ───────────────────────────────────────────────────────────────────

export async function applyHubTidy(
  fs: FileSystemPort,
  paths: PathsService,
  input: { raw: string; prepared: TidyPrepared; approval: string },
): Promise<SemanticParse<TidyApplied>> {
  const plan = await planTidy(fs, paths, input.raw, input.prepared);
  if (!plan.ok) return plan;
  if (plan.value.approval_digest !== input.approval) {
    return failure(
      "APPROVAL_MISMATCH",
      "la aprobación no corresponde a esta vista previa: el hub o la respuesta cambiaron",
      "volvé a correr validate y aprobá el digest nuevo",
    );
  }
  const moves = plan.value.preview.moves;
  if (moves.length === 0) return { ok: true, value: { moved: [], edited: [] } };
  const result = await withCwdLock(fs, paths, async () => {
    const numbered = moves.filter((move) => move.number !== undefined).map((move) => move.to);
    const published = await publishArtifacts(
      fs,
      paths.hubDir(),
      plan.value.edits.map((edit) => ({ ...edit, overwrite: true })),
      {
        moves: moves.map(({ from, to }) => ({ from, to })),
        finish: async () => {
          await appendPublications(
            fs,
            publicationsLedgerFile(paths),
            publicationRows(numbered, OPERATION),
          );
        },
      },
    );
    return published;
  });
  if ("error" in result) {
    return failure("LOCK_BUSY", result.error, "esperá a que termine la otra operación");
  }
  if (!result.ok) return result;
  const moved: Array<{ from: string; to: string }> = [];
  for (const move of moves) {
    if (move.kind === "file") {
      moved.push({ from: move.from, to: move.to });
      continue;
    }
    const dir = posix.join(paths.hubDir(), move.to);
    for (const file of (await collectFilesByExt(fs, dir, "")).sort()) {
      const inside = posix.relative(dir, file.split("\\").join("/"));
      moved.push({ from: `${move.from}/${inside}`, to: `${move.to}/${inside}` });
    }
  }
  const edited = plan.value.edits
    .map((edit) => moves.reduce((path, move) => remap(path, move), edit.path))
    .filter((path) => !moved.some((entry) => entry.to === path));
  return { ok: true, value: { moved, edited } };
}

function remap(path: string, move: TidyMove): string {
  if (path === move.from) return move.to;
  if (move.kind === "dir" && path.startsWith(`${move.from}/`)) {
    return `${move.to}${path.slice(move.from.length)}`;
  }
  return path;
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

function failure<T>(code: string, message: string, action: string): SemanticParse<T> {
  const value: SemanticFailure = { code, message, action };
  return { ok: false, failure: value };
}
