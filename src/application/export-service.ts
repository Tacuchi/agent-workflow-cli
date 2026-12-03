import { createHash } from "node:crypto";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { isCorrelative, leadingCorrelative, sameCorrelative } from "../domain/correlative.js";
import { SCRIPTS_FOLDER } from "../domain/docs-order.js";
import { baseDigest } from "../domain/proposal.js";
import { FOLDER_RESERVATION_MARKER, reservationMarker } from "../domain/reservation.js";
import type { EnvPort } from "../ports/env.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { localDateIso } from "./dates.js";
import { runNextNumber } from "./dev-only-services.js";
import { folderNumbering } from "./doc-flow/numbering.js";
import { withCwdLock } from "./lock-service.js";
import type { PathsService } from "./paths-service.js";
import {
  appendPublications,
  publicationRows,
  publicationsLedgerFile,
} from "./publications-ledger.js";
import { type ReleaseDataInput, runReleaseData } from "./release-data-service.js";
import type { GraduatedBundle, PendingWork, StandaloneSql } from "./release-data/bundles.js";
import { bundleFiles, listGraduatedBundles, listPendingWork } from "./release-data/bundles.js";
import { derivePasses, readReleasePasses } from "./release-pass-ledger.js";
import {
  type SemanticArtifact,
  type SemanticFailure,
  type SemanticParse,
  type SemanticRequest,
  approvalDigest,
  buildSemanticRequest,
  parseSemanticResponse,
  readEnvelopeScope,
  semanticDigest,
} from "./semantic-operation/protocol.js";
import { type PublishableArtifact, publishArtifacts } from "./semantic-operation/publish.js";

/**
 * The four `export-*` commands, over one protocol.
 *
 * They differ only in their **policy**: which folder they own, what a valid
 * dossier looks like there, and whether anything may be overwritten. Corpus
 * selection, numbering, validation, authorization and the atomic publication
 * are shared and belong to the CLI — the AI only synthesizes the documents.
 *
 * Each export writes into exactly ONE `docs/` folder. A dossier is published as
 * a unit: a failure halfway through leaves zero final files.
 */

export type ExportCategory = "diagrams" | "manuals" | "reports" | "scripts";

export const EXPORT_CATEGORIES: readonly ExportCategory[] = [
  "diagrams",
  "manuals",
  "reports",
  "scripts",
];

interface CategoryPolicy {
  /** The single folder this export may write. */
  dir: string;
  /** `dossier` = a numbered directory of files; `document` = one numbered file. */
  shape: "dossier" | "document";
  /** Files that MUST be present in a dossier. */
  required: string[];
  /** Allowed extensions inside the destination. */
  extensions: string[];
  /** A file NAME, directly under the category folder, this export may replace. */
  overwritable?: string;
  /** The SQL bundle layout: category folders, paired rollbacks and a global rollback. */
  layout?: "scripts";
  contract: string;
}

/** A policy whose overwritable file is spelled as a hub-relative path. */
interface ResolvedPolicy extends Omit<CategoryPolicy, "overwritable"> {
  /** Full hub-relative path of the overwritable file, or null. */
  overwritable: string | null;
}

/**
 * The SQL categories, in the order a bundle applies them. A bundle numbers the
 * folders of the categories it carries consecutively in this order.
 */
const SCRIPT_CATEGORY_ORDER = [
  "ddl-tablas",
  "ddl-funciones",
  "migracion",
  "inserts",
  "grants",
] as const;

/**
 * The two generations of bundle layout `check` recognizes. `legacy` gave every
 * category a fixed number (`04-inserts` even alone) and kept the global
 * rollback under `rollback/00-global/`; `current` numbers only the categories
 * present and keeps it at the root of `rollback/`.
 */
export type ScriptsGeneration = "current" | "legacy";

const GLOBAL_ROLLBACK: Record<ScriptsGeneration, string> = {
  current: "rollback/00-ROLLBACK.sql",
  legacy: "rollback/00-global/00-ROLLBACK.sql",
};

/**
 * The generated contract for `export-scripts`, also mirrored by its direct
 * command guide; a parity test checks its semantic anchors on both surfaces.
 */
export const SCRIPTS_FINAL_STATE_CONTRACT = `Un dossier con README.md y ${GLOBAL_ROLLBACK.current} obligatorios. Forwards NN-<nombre>.sql en carpetas NN-<categoría>/ numeradas en orden de aplicación, consecutivas desde 01 y sólo para las categorías presentes, en este orden: ${SCRIPT_CATEGORY_ORDER.join(", ")} (un bundle con tablas e inserts usa 01-ddl-tablas/ y 02-inserts/). Los forwards se numeran desde 01 dentro de cada carpeta; por cada forward, rollback/NN-<categoría>/NN-<nombre>.rollback.sql con el mismo número de carpeta. Ningún .sql en la raíz ni directamente en rollback/ salvo 00-ROLLBACK.sql. El CLI NUNCA ejecuta SQL. El bundle publica el ESTADO FINAL NETO de la secuencia, no una réplica por borrador: lo que nace y muere dentro de la secuencia se omite; lo migrado va directo a su forma final; lo que el contexto declara retirado se omite aunque ningún script lo elimine. 00-ROLLBACK.sql invierte ese ESTADO FINAL en orden seguro para las dependencias, no el reverso literal de los forwards. Reconciliá contra el código además de los borradores y la base. Excluí identidades concretas y semillas de prueba; conservá sólo objetos compartidos y necesarios para el estado final. Un bundle previo que entra al origen es MATERIAL A RECONCILIAR, no historia intocable: dos bundles que se contradicen publican el estado final neto resultante, nunca su suma cronológica. Lo que el bundle consume (los borradores de pendientes/ y el SQL suelto) se borra al publicar y queda registrado en bundle.json con su digest.`;

const POLICIES: Record<ExportCategory, CategoryPolicy> = {
  diagrams: {
    dir: "docs/diagrams",
    shape: "dossier",
    required: ["README.md"],
    extensions: [".md", ".dsl", ".puml", ".mmd", ".dot"],
    contract:
      "Un dossier con README.md obligatorio y diagramas en Markdown o fuente textual (.dsl/.puml/.mmd/.dot), sin notación obligatoria.",
  },
  manuals: {
    dir: "docs/manuals",
    shape: "dossier",
    required: ["README.md"],
    extensions: [".md"],
    // The only file an export may replace, and only with an explicit approval.
    overwritable: "INDEX.md",
    contract:
      "Un dossier con README.md obligatorio y los manuales en Markdown. Podés incluir el INDEX.md de la categoría para actualizar el índice: es el ÚNICO archivo sobrescribible y exige aprobación explícita.",
  },
  reports: {
    dir: "docs/reports",
    shape: "document",
    required: [],
    extensions: [".md"],
    contract:
      "UN informe en Markdown que declare su audiencia y su acotación en las primeras líneas.",
  },
  scripts: {
    dir: SCRIPTS_FOLDER,
    shape: "dossier",
    required: ["README.md", GLOBAL_ROLLBACK.current],
    extensions: [".sql", ".md", ".json"],
    layout: "scripts",
    contract: SCRIPTS_FINAL_STATE_CONTRACT,
  },
};

const FORWARD_MAX_BYTES = 512 * 1024;
const LIMITS = { max_artifacts: 64, max_artifact_bytes: 4 * 1024 * 1024 };
/** What names a new bundle after its number: lowercase words joined by hyphens. */
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CATEGORY_FOLDER_RE = new RegExp(`^(\\d{2})-(${SCRIPT_CATEGORY_ORDER.join("|")})$`);
const FORWARD_RE = /^(\d{2})-(?!.*\.rollback\.sql$)[^/]+\.sql$/;

/**
 * Everything `prepare` resolved about WHICH work this export covers and HOW its
 * unit is named — the whole of what a later stage would otherwise re-derive.
 *
 * It travels inside the request and comes back verbatim in the answer, which is
 * what lets `validate` and `apply` rebuild the same preparation. `date` and
 * `next` belong here for the same reason the filters do: they are not hub
 * state (the day is the clock's, and the real number is minted inside the lock
 * anyway), but the unit's name is built from them, so re-deriving them at a
 * later stage renames the destination the answer was written against.
 */
export interface ExportScope {
  reservationOwner?: string;
  reservationMaterialDigest?: string;
  source?: string;
  /** The base the material starts from. Absent = `hub`. */
  from?: ExportBase;
  /** Pieces the invocation subtracted by name, as the inventory spells them. */
  exclude?: string[];
  /** The destination environment. What already ran there drops out of the material. */
  environment?: string;
  /** The day that names the unit. */
  date: string;
  /** Number assigned to the unit; apply writes exactly this number. */
  next: string;
  /** Per-key seals for the scope fields above; travels with the envelope. */
  seal?: Record<string, string>;
}

/**
 * Which base the material starts from: `hub` (the default) is the drafts of
 * `docs/scripts/pendientes/`, the legacy loose SQL no bundle registers and the
 * bundles already published; `bundles` is only those bundles.
 */
export type ExportBase = "bundles" | "hub";

const EXPORT_BASES: readonly ExportBase[] = ["hub", "bundles"];

/** Where one piece of the material actually came from — the base resolves into these. */
export type MaterialOrigin = "pending" | "standalone-sql" | "bundles";

/**
 * A piece the composition left out, and WHY.
 *
 * The reason is the whole point of listing it: an exclusion the invocation
 * asked for and one the release book imposed look identical in the resulting
 * bundle, and only the first is something the person can take back.
 */
export interface ExcludedPiece {
  origin: MaterialOrigin;
  name: string;
  path: string;
  /** `manual` = the invocation named it · `applied` = the book says it already ran. */
  reason: "manual" | "applied";
}

/**
 * What the destination environment took out of the material, and what the book
 * had to say about it.
 *
 * `no-record` is reported as itself and never as "nothing was applied": a book
 * that says nothing about an environment is a book nobody told about it, and
 * reading its silence as "nothing ran there" is exactly how SQL that already ran
 * would be handed to an operator a second time.
 *
 * `scanned` is the other half of that honesty. The filter can only look at
 * bundles — a draft was never delivered, so it cannot have run — and a zero here says the filter had nothing to look at rather than
 * letting an empty exclusion list read as "nothing was applied".
 */
export interface EnvironmentFilter {
  name: string;
  axis: "applied" | "no-record";
  scanned: number;
  excluded: number;
}

/** A scope not yet resolved: whatever the invocation declared, if anything. */
export type ExportSelection = Partial<ExportScope>;

export interface ExportPrepared {
  category: ExportCategory;
  request: SemanticRequest;
  /** The folder the category publishes to. */
  dir: string;
  /** The scope this preparation resolved — echoed by the answer, never re-derived. */
  scope: ExportScope;
  /** Approved number, never reassigned by apply. */
  next: string;
  /**
   * Where the answer writes. For scripts it is `<dir>/<next>-<slug>`, spelled
   * with the literal `<slug>`: the answer names the bundle, see {@link bundleUnit}.
   */
  unit: string;
  /** Scripts only: the folder `prepare` reserved for the number until apply publishes. */
  reservation?: string;
  /** CLI-derived origin for a scripts manifest; absent for other categories. */
  bundleOrigin?: BundleOrigin;
  availableBundles?: string[];
  /** What publishing the bundle deletes: the drafts and legacy SQL it consumes. */
  consumed?: ConsumedFile[];
  reservationOwner?: string;
  reservationMaterialDigest?: string;
  existingManuals?: string[];
}

interface OriginFile {
  path: string;
  digest: string;
}
interface BundleOrigin {
  pending: OriginFile[];
  standalone_sql: OriginFile[];
  bundles: Array<{ bundle: string; files: OriginFile[] }>;
}

/** A SQL the bundle consumes: publishing deletes it, and `bundle.json` keeps its digest. */
export interface ConsumedFile {
  path: string;
  kind: "draft" | "legacy-sql";
}

export interface ExportPreview {
  category: ExportCategory;
  destination: string;
  files: Array<{ path: string; bytes: number }>;
  /** Present when the proposal replaces the category's overwritable file. */
  overwrites: string | null;
  replacements?: string[];
  mode?: "complement" | "flat" | "regenerate";
  /** What publishing deletes, because the bundle consumed it. */
  removes?: ConsumedFile[];
}

export interface ExportValidation {
  preview: ExportPreview;
  approval_digest: string;
}

export interface ExportApplied {
  category: ExportCategory;
  written: string[];
  /** Every consumed file the publication deleted. */
  removed?: string[];
}

// ── prepare ──────────────────────────────────────────────────────────────────

export async function prepareExport(
  fs: FileSystemPort,
  env: EnvPort,
  paths: PathsService,
  category: ExportCategory,
  selection: ExportSelection = {},
  // Injected so the midnight boundary is testable: a preparation that outlives
  // the day used to rename its own destination on the next stage.
  now: () => Date = () => new Date(),
): Promise<SemanticParse<ExportPrepared>> {
  const policy = resolvePolicy(category);
  const existingManuals = await listExistingManuals(fs, paths, category, policy.dir);
  const resolved = await resolveMaterial(fs, env, paths, category, selection);
  if (!resolved.ok) return resolved;
  const material = resolved.value;

  // Pinned when the answer echoed them, derived only on a first preparation:
  // re-deriving either at `validate` renames the very unit the answer wrote to,
  // and neither is hub state that a stale check should be defending.
  const date = selection.date ?? localDateIso(now());
  // Rejected HERE and not only when the envelope comes back: `prepare` used to
  // accept any string, mint `…-export-manuals-lunes` and let the composer be
  // blamed at `validate` for a scope it had copied verbatim, exactly as asked.
  // The invocation that supplied it is the one that can fix it.
  if (!DATE_RE.test(date)) {
    return {
      ok: false,
      failure: {
        code: "EXPORT_SCOPE_INVALID",
        message: `--date '${date}' no tiene la forma YYYY-MM-DD`,
        action: "repetí la invocación con una fecha YYYY-MM-DD, o sin --date para usar la de hoy",
      },
    };
  }
  const scriptsMaterial = category === "scripts" ? await sqlMaterial(fs, paths, material) : null;
  const reservationOwner = await exportReservationOwner(
    category,
    policy.dir,
    date,
    selection,
    scriptsMaterial,
  );
  if ("failure" in reservationOwner) return { ok: false, failure: reservationOwner.failure };
  const owner = selection.reservationOwner ?? reservationOwner.owner;
  const materialDigest = selection.reservationMaterialDigest ?? semanticDigest(scriptsMaterial);
  const marker = owner === null ? null : reservationMarker(owner, materialDigest);
  // The reserved folder holds the number until apply publishes the bundle under
  // the name the answer gives it; it is never the bundle itself.
  const reservationName = `export-scripts-${date}`;
  async function checkReservation(): Promise<SemanticParse<never> | null> {
    if (category === "scripts" && selection.next !== undefined) {
      const markerPath = join(
        paths.hubDir(),
        policy.dir,
        `${selection.next}-${reservationName}`,
        FOLDER_RESERVATION_MARKER,
      );
      if (!(await fs.exists(markerPath)) || (await fs.readText(markerPath)) !== marker) {
        return {
          ok: false,
          failure: {
            code: "EXPORT_NUMBER_TAKEN",
            message: `la reserva ${selection.next} no está intacta`,
            action: "volvé a correr prepare sobre el material vigente",
          },
        };
      }
    }
    return null;
  }
  const reservationFailure = await checkReservation();
  if (reservationFailure !== null) return reservationFailure;
  async function reserveExportNumber(): Promise<string> {
    return (
      selection.next ??
      (
        await runNextNumber(fs, env, paths, {
          directory: policy.dir,
          ...(owner === null
            ? { dryRun: true }
            : {
                claim: {
                  name: reservationName,
                  owner,
                  folder: true,
                  material: materialDigest,
                },
              }),
        })
      ).next
    );
  }
  const next = await reserveExportNumber();
  const unit = unitOf(policy, category, next, date);
  const scope = buildExportScope(selection, owner, materialDigest, date, next);

  scope.seal = Object.fromEntries(
    Object.entries(scope).map(([key, value]) => [key, baseDigest(JSON.stringify(value))]),
  );

  const consumed = category === "scripts" ? consumedFiles(paths, material) : [];

  async function buildInventory() {
    const bundleOrigin =
      category === "scripts" ? await manifestOrigin(fs, paths, material) : undefined;
    const availableBundles =
      category === "scripts"
        ? (await listGraduatedBundles(fs, paths.hubDir(), paths)).map((bundle) =>
            basename(bundle.path),
          )
        : undefined;
    const bundleWarnings =
      category === "scripts" && selection.environment !== undefined
        ? await environmentWarnings(fs, paths, selection.environment, material.bundles)
        : [];

    const inventory = {
      category,
      destination: unit,
      shape: policy.shape,
      required: policy.required,
      extensions: policy.extensions,
      overwritable: policy.overwritable,
      // What the material was composed from, and what stayed in and out of it —
      // declared BEFORE anything is composed, which is the only moment at which
      // the person can still disagree with the origin.
      origins: material.origins,
      pending: material.pending.map((work) => ({
        name: work.name,
        files: work.files.map((file) => hubRelative(paths, file)),
      })),
      bundles: material.bundles,
      standalone_sql: material.standalone,
      excluded: material.excluded,
      exclude_unmatched: material.unmatched,
      environment: material.environment,
      ...(bundleOrigin === undefined
        ? {}
        : {
            bundle_origin: bundleOrigin,
            available_bundles: availableBundles,
            consumed,
            bundle_warnings: bundleWarnings,
          }),
      date,
    };

    return { inventory, bundleOrigin, availableBundles };
  }
  const { inventory, bundleOrigin, availableBundles } = await buildInventory();

  function buildExportRequest() {
    const readSet = materialPaths(material);
    return buildSemanticRequest({
      operation: `export-${category}`,
      // What the seal defends is hub state: the MATERIAL the scope covers —
      // drafts, loose SQL and previously published bundles alike, since any of
      // them appearing or changing changes what the dossier should have contained
      // — and the folder this hub publishes to. The scope rides along so an
      // altered echo cannot pass as the original one.
      inputs: {
        ...(scriptsMaterial === null
          ? {
              bundles: material.bundles,
              standalone: material.standalone,
            }
          : { sql: scriptsMaterial }),
        dir: policy.dir,
        ...(category === "manuals" ? { existing_manuals: existingManuals } : {}),
        scope,
        hub: paths.hubDir(),
      },
      sealed: "el material del alcance o el destino declarado de la categoría",
      scope,
      contract: `${policy.contract} Cada pieza divisible (incluidos forwards) admite ${FORWARD_MAX_BYTES} B y se divide en más archivos; un informe, README.md, RUNBOOK.md o ${GLOBAL_ROLLBACK.current} admite hasta ${LIMITS.max_artifact_bytes} B. Respondé artifacts con paths dentro de ${unit}${policy.overwritable === null ? "" : ` (o exactamente ${policy.overwritable})`}. El NNN aprobado es el número publicado: nunca se reasigna en apply. Copiá 'scope' TAL CUAL, incluido scope.seal, en tu respuesta.${category === "scripts" ? " Declará 'slug' en la raíz de la respuesta: minúsculas, dígitos y guiones, describe el contenido del bundle y reemplaza <slug> en cada path. Declará decisions.supersedes y decisions.requires como listas de nombres de bundles existentes; NO incluyas bundle.json: lo genera el CLI con los digests del origen y de cada archivo del bundle, y lo sella en validate." : ""}`,
      inventory,
      allowedDestinations: [
        // A bundle's folder is named by the answer, so its exact unit is
        // checked once the slug is known, in validate.
        category === "scripts" ? policy.dir : unit,
        ...(category === "manuals"
          ? [policy.dir]
          : policy.overwritable === null
            ? []
            : [policy.overwritable]),
      ],
      limits: LIMITS,
      readSet,
      readSetBytes: readSet.length,
    });
  }
  const request = buildExportRequest();

  function preparedResult(): SemanticParse<ExportPrepared> {
    return {
      ok: true,
      value: {
        category,
        request,
        dir: policy.dir,
        scope,
        next,
        unit,
        ...(category === "manuals" ? { existingManuals } : {}),
        ...(bundleOrigin === undefined
          ? {}
          : {
              reservation: `${policy.dir}/${next}-${reservationName}`,
              bundleOrigin,
              availableBundles: availableBundles ?? [],
              consumed,
              reservationOwner: owner ?? "",
              reservationMaterialDigest: materialDigest,
            }),
      },
    };
  }
  return preparedResult();
}

/** Where an answer writes: a bundle spells its slug as `<slug>` until the answer names it. */
function unitOf(policy: ResolvedPolicy, category: ExportCategory, next: string, date: string) {
  if (policy.shape === "document") return policy.dir;
  return category === "scripts"
    ? `${policy.dir}/${next}-<slug>`
    : `${policy.dir}/${next}-export-${category}-${date}`;
}

/** The folder a bundle publishes to, once its answer named it. */
export function bundleUnit(prepared: ExportPrepared, slug: string): string {
  return `${prepared.dir}/${prepared.next}-${slug}`;
}

async function exportReservationOwner(
  category: ExportCategory,
  dir: string,
  date: string,
  selection: ExportSelection,
  sql: unknown,
): Promise<{ owner: string | null } | { failure: SemanticFailure }> {
  if (category !== "scripts") return { owner: null };
  return {
    owner: `operation-${semanticDigest({
      category,
      dir,
      date,
      sql,
      selection: {
        source: selection.source,
        from: selection.from,
        exclude: selection.exclude,
        environment: selection.environment,
        date,
      },
    })}`,
  };
}

async function manifestOrigin(
  fs: FileSystemPort,
  paths: PathsService,
  material: ComposedMaterial,
): Promise<BundleOrigin> {
  const consumed = async (absolute: string): Promise<OriginFile> => ({
    path: hubRelative(paths, absolute),
    digest: await byteDigest(fs, absolute),
  });
  const pending = await Promise.all(
    material.pending.flatMap((work) => work.files).map((file) => consumed(file)),
  );
  const standalone_sql = await Promise.all(material.standalone.map((file) => consumed(file.path)));
  const bundles: BundleOrigin["bundles"] = [];
  for (const bundle of material.bundles) {
    const files = await Promise.all(
      (await bundleFiles(fs, bundle.path, "")).map(async (path) => ({
        path: relative(bundle.path, path).split(sep).join("/"),
        digest: await byteDigest(fs, path),
      })),
    );
    bundles.push({
      bundle: basename(bundle.path),
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
    });
  }
  const byPath = (a: OriginFile, b: OriginFile) => a.path.localeCompare(b.path);
  return { pending: pending.sort(byPath), standalone_sql: standalone_sql.sort(byPath), bundles };
}

async function byteDigest(fs: FileSystemPort, path: string): Promise<string> {
  return `sha256:${createHash("sha256")
    .update(await fs.readBytes(path))
    .digest("hex")}`;
}

function hubRelative(paths: PathsService, absolute: string): string {
  return relative(paths.hubDir(), absolute).split(sep).join("/");
}

/** What publishing the bundle deletes: every draft and legacy loose SQL it consumes. */
function consumedFiles(paths: PathsService, material: ComposedMaterial): ConsumedFile[] {
  return [
    ...material.pending.flatMap((work) =>
      work.files.map((file) => ({ path: hubRelative(paths, file), kind: "draft" as const })),
    ),
    ...material.standalone.map((file) => ({
      path: hubRelative(paths, file.path),
      kind: "legacy-sql" as const,
    })),
  ];
}

async function sqlMaterial(
  fs: FileSystemPort,
  paths: PathsService,
  material: ComposedMaterial,
): Promise<unknown[]> {
  const entries: Array<{ origin: string; path: string; digest: string }> = [];
  for (const work of material.pending) {
    for (const file of work.files) {
      entries.push({
        origin: `pendientes/${work.name}`,
        path: hubRelative(paths, file),
        digest: baseDigest(await fs.readText(file)),
      });
    }
  }
  for (const file of material.standalone) {
    entries.push({
      origin: "standalone-sql",
      path: file.path,
      digest: baseDigest(await fs.readText(file.path)),
    });
  }
  for (const bundle of material.bundles) {
    for (const file of await bundleFiles(fs, bundle.path, "")) {
      entries.push({
        origin: basename(bundle.path),
        path: relative(bundle.path, file).split(sep).join("/"),
        digest: await byteDigest(fs, file),
      });
    }
  }
  return entries.sort((a, b) => `${a.origin}/${a.path}`.localeCompare(`${b.origin}/${b.path}`));
}

/** The category's policy, with its overwritable file spelled as a hub-relative path. */
function resolvePolicy(category: ExportCategory): ResolvedPolicy {
  const { overwritable, ...base } = POLICIES[category];
  return {
    ...base,
    overwritable: overwritable === undefined ? null : `${base.dir}/${overwritable}`,
  };
}

// ── the material, composed ───────────────────────────────────────────────────

/** The material a preparation starts from, already composed and already subtracted. */
interface ComposedMaterial {
  origins: MaterialOrigin[];
  pending: PendingWork[];
  bundles: GraduatedBundle[];
  standalone: StandaloneSql[];
  excluded: ExcludedPiece[];
  /** Names `--exclude` gave that matched no piece of this material. */
  unmatched: string[];
  /** Present only when the invocation named a destination environment. */
  environment: EnvironmentFilter | null;
}

/** The material of a category that no longer composes any (spec 066). */
function emptyMaterial(): ComposedMaterial {
  return {
    origins: [],
    pending: [],
    bundles: [],
    standalone: [],
    excluded: [],
    unmatched: [],
    environment: null,
  };
}

/**
 * The composable origin belongs to the SQL bundle and to nothing else.
 *
 * The other three categories publish documents an author writes; there is no
 * previous manual to re-consolidate and no environment a diagram ran against.
 * Accepting the flags there would answer a question those categories never ask.
 */
function checkComposableSelection(
  category: ExportCategory,
  selection: ExportSelection,
): SemanticFailure | null {
  // Belonging comes FIRST: telling a category that does not compose its origin
  // which bases exist would send it to fix a value that was never going to be
  // read, and it would be rejected again on the next invocation.
  const named = (["from", "exclude", "environment"] as const).filter(
    (key) => selection[key] !== undefined,
  );
  if (category !== "scripts" && named.length > 0) {
    return {
      code: "EXPORT_SCOPE_INVALID",
      message: `${named.map((k) => `--${k}`).join(", ")} es del bundle de SQL: export-${category} no compone material`,
      action: "quitá esos flags, o usá aw export-scripts si lo que querés componer es el bundle",
    };
  }
  // Rejected HERE and not when the base is read, for the same reason a malformed
  // `--date` is: the invocation that supplied it is the one that can fix it, and
  // an unknown base silently read as one of the three would compose a different
  // origin than the one that was asked for.
  if (selection.from !== undefined && !EXPORT_BASES.includes(selection.from)) {
    return {
      code: "EXPORT_SCOPE_INVALID",
      message: `--from '${selection.from}' no es una base: ${EXPORT_BASES.join(", ")}`,
      action:
        "repetí la invocación con una de las dos bases, o sin --from para partir de docs/scripts/",
    };
  }
  return null;
}

/**
 * The material this preparation covers, or the reason there is none.
 *
 * The three ways it can fail — a base that is not one, an origin this category
 * does not compose, and an origin that came back empty — answer the same
 * question and travel together, so `prepare` reads as the sequence it is.
 */
async function resolveMaterial(
  fs: FileSystemPort,
  env: EnvPort,
  paths: PathsService,
  category: ExportCategory,
  selection: ExportSelection,
): Promise<SemanticParse<ComposedMaterial>> {
  const invalid = checkComposableSelection(category, selection);
  if (invalid !== null) return { ok: false, failure: invalid };
  const material = await composeMaterial(fs, env, paths, selection, category);
  if ("error" in material) {
    return {
      ok: false,
      failure: {
        code: "EXPORT_CORPUS_UNAVAILABLE",
        message: material.error,
        action: "revisá el hub y el filtro --source",
      },
    };
  }
  if (materialCount(material) === 0) return { ok: false, failure: emptyOrigin(material) };
  return { ok: true, value: material };
}

/**
 * Why the origin came back empty — and "everything already ran" is its own answer.
 *
 * Proposing a bundle with nothing in it would be the wrong outcome twice over:
 * there is nothing to deliver, and the reason there is nothing is good news the
 * person asked for. Folding it into the generic empty corpus would send them
 * looking for a filter to widen.
 */
function emptyOrigin(material: ComposedMaterial): SemanticFailure {
  const applied = material.excluded.filter((item) => item.reason === "applied");
  if (applied.length > 0 && material.environment !== null) {
    return {
      code: "EXPORT_ORIGIN_ALREADY_APPLIED",
      message: `todo el material que quedaba en el origen ya consta aplicado en '${material.environment.name}': no hay nada que consolidar`,
      action: `nada que hacer; si igual querés reconsolidarlo, repetí la invocación sin --environment ${material.environment.name}`,
    };
  }
  return {
    code: "EXPORT_CORPUS_EMPTY",
    message: `ningún material del origen (${material.origins.join(", ")}) coincide con los filtros`,
    action:
      "quitá --exclude, probá otro --from, o revisá que haya borradores en docs/scripts/pendientes/<trabajo>/",
  };
}

/**
 * The material of this preparation: a base brings, the exclusions subtract.
 *
 * Both halves in one place, because "where did this come from" and "why is this
 * not here" are the two questions `prepare` has to answer together — and the
 * listings the bases read are the ones `release-data` already produces, walked
 * once by it rather than twice by this.
 */
async function composeMaterial(
  fs: FileSystemPort,
  env: EnvPort,
  paths: PathsService,
  selection: ExportSelection,
  category: ExportCategory,
): Promise<ComposedMaterial | { error: string }> {
  // `hub` is the default: the drafts of `pendientes/`, the legacy loose SQL no
  // bundle registers with the same bytes, and the bundles already published.
  // The other categories compose nothing.
  if (category !== "scripts") return emptyMaterial();
  const base = selection.from ?? "hub";
  const input: ReleaseDataInput = {
    includeClosed: false,
    skipSessions: true,
    includeGraduated: true,
    includeStandaloneSql: base === "hub",
    ...(selection.source !== undefined ? { sourceAlias: selection.source } : {}),
  };
  const data = await runReleaseData(fs, env, paths, input);
  if ("error" in data) return { error: data.error };

  const bundles = data.graduated_bundles ?? [];
  const pendingWork =
    base === "hub"
      ? await listPendingWork(fs, paths.hubDir(), paths, {
          ...(selection.source !== undefined ? { sourceAlias: selection.source } : {}),
        })
      : [];
  const standalone =
    base === "hub" ? await unregisteredSql(fs, paths, data.standalone_sql ?? [], bundles) : [];
  const origins: MaterialOrigin[] = [
    ...(base === "hub" ? (["pending", "standalone-sql"] as const) : []),
    "bundles",
  ];

  // A draft is named by its work folder; one of its files, by its path.
  const named = new Set(selection.exclude ?? []);
  const manual: ExcludedPiece[] = [
    ...pendingWork.map((w) => piece("pending", w.name, w.path)),
    ...pendingWork.flatMap((w) =>
      w.files.map((file) => piece("pending", hubRelative(paths, file), file)),
    ),
    ...standalone.map((f) => piece("standalone-sql", f.name, f.path)),
    ...bundles.map((b) => piece("bundles", bundleName(b), b.path)),
  ]
    .filter((item) => named.has(item.name))
    .map((item) => ({ ...item, reason: "manual" as const }));

  // A name that subtracted nothing is DECLARED, not rejected: the base or the
  // filters may have left that piece out already, and refusing an invocation
  // whose intent is served would be hostile. But a typo looks identical from
  // here, and staying silent would ship the very material the person believed
  // they had taken out — which is the failure this whole command exists against.
  const matched = new Set(manual.map((item) => item.name));
  const unmatched = [...named].filter((name) => !matched.has(name));

  // The environment subtracts from what the manual exclusions already left, and
  // by the SAME road: both are exclusions of pieces and differ only in the
  // reason the inventory declares.
  const kept = bundles.filter((b) => !named.has(bundleName(b)));
  const environment = await filterByEnvironment(fs, paths, selection.environment, kept);
  const excluded = [...manual, ...environment.excluded];
  const out = new Set(excluded.map((item) => item.name));
  const pending = pendingWork
    .filter((w) => !out.has(w.name))
    .map((w) => ({ ...w, files: w.files.filter((file) => !out.has(hubRelative(paths, file))) }))
    .filter((w) => w.files.length > 0);

  return {
    origins,
    pending,
    bundles: bundles.filter((b) => !out.has(bundleName(b))),
    standalone: standalone.filter((f) => !out.has(f.name)),
    excluded,
    unmatched,
    environment: environment.filter,
  };
}

/** Loose SQL of the root that no published bundle records with these same bytes. */
async function unregisteredSql(
  fs: FileSystemPort,
  paths: PathsService,
  loose: readonly StandaloneSql[],
  bundles: readonly GraduatedBundle[],
): Promise<StandaloneSql[]> {
  const registered = new Set(
    bundles.flatMap((bundle) =>
      (bundle.origin_registered ?? []).map((file) => `${file.path}\u0000${file.digest}`),
    ),
  );
  const out: StandaloneSql[] = [];
  for (const file of loose) {
    const key = `${hubRelative(paths, file.path)}\u0000${await byteDigest(fs, file.path)}`;
    if (!registered.has(key)) out.push(file);
  }
  return out;
}

/**
 * Which of these bundles the book says already ran against this environment.
 *
 * The chain adds no new piece: a pass LINKS the bundle by hub-relative
 * path and that same pass has an application for the environment. One record is
 * enough — a bundle linked to two passes where only one ran there did run, and
 * demanding unanimity would re-deliver SQL that is already in place, which is
 * the error this filter exists to prevent.
 */
async function filterByEnvironment(
  fs: FileSystemPort,
  paths: PathsService,
  environment: string | undefined,
  bundles: readonly GraduatedBundle[],
): Promise<{ excluded: ExcludedPiece[]; filter: EnvironmentFilter | null }> {
  if (environment === undefined) return { excluded: [], filter: null };
  const passes = derivePasses((await readReleasePasses(fs, paths)).events);
  const there = passes.filter(
    (derived) =>
      derived.application.axis === "applied" &&
      derived.application.environments.includes(environment),
  );
  // Both sides normalized to `/`: the book stores the path a person typed and
  // this one comes from the filesystem, so on Windows the same bundle would be
  // `docs/scripts/…` in one and `docs\\scripts\\…` in the other and nothing would
  // ever match — every bundle would read as pending and be delivered twice.
  const linked = new Set(there.flatMap((derived) => derived.artifacts).map(slashed));
  const excluded = bundles
    .filter((bundle) => linked.has(slashed(relative(paths.hubDir(), bundle.path))))
    .map((bundle) => ({
      ...piece("bundles", bundleName(bundle), bundle.path),
      reason: "applied" as const,
    }));
  return {
    excluded,
    filter: {
      name: environment,
      axis: there.length === 0 ? "no-record" : "applied",
      scanned: bundles.length,
      excluded: excluded.length,
    },
  };
}

async function environmentWarnings(
  fs: FileSystemPort,
  paths: PathsService,
  environment: string,
  bundles: readonly GraduatedBundle[],
): Promise<Array<{ code: string; bundle: string; detail: string }>> {
  const passes = derivePasses((await readReleasePasses(fs, paths)).events);
  const recorded = new Set(
    passes
      .filter(
        (pass) =>
          pass.application.axis === "applied" &&
          pass.application.environments.includes(environment),
      )
      .flatMap((pass) =>
        pass.artifacts.map((artifact) => basename(artifact.replaceAll("\\", "/"))),
      ),
  );
  const warnings: Array<{ code: string; bundle: string; detail: string }> = [];
  for (const bundle of bundles) {
    const name = basename(bundle.path);
    for (const newer of bundle.superseded_by ?? []) {
      warnings.push({ code: "BUNDLE_SUPERSEDED", bundle: name, detail: `superado por ${newer}` });
    }
    for (const requirement of bundle.requires ?? []) {
      if (!recorded.has(requirement))
        warnings.push({
          code: "BUNDLE_REQUIRES_UNRECORDED",
          bundle: name,
          detail: `${requirement} no consta aplicado en ${environment}`,
        });
    }
  }
  return warnings;
}

/** One spelling for a path that two different producers wrote. */
function slashed(path: string): string {
  return path.split(sep).join("/");
}

/** What names a bundle in `--exclude` and in the inventory: its directory. */
function bundleName(bundle: GraduatedBundle): string {
  return basename(bundle.path);
}

function piece(origin: MaterialOrigin, name: string, path: string): Omit<ExcludedPiece, "reason"> {
  return { origin, name, path };
}

/** How many pieces stayed in. Zero is an empty origin, whatever the base was. */
function materialCount(material: ComposedMaterial): number {
  return material.pending.length + material.bundles.length + material.standalone.length;
}

/** Everything the composer has to read, across the three origins. */
function materialPaths(material: ComposedMaterial): string[] {
  return [
    ...material.pending.flatMap((w) => w.files),
    ...material.standalone.map((f) => f.path),
    ...material.bundles.map((b) => b.path),
  ];
}

// ── the scope, travelling between stages ─────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * The scope an answer echoes back, so `validate` and `apply` rebuild the
 * preparation the answer was written against.
 *
 * Three outcomes and no fourth: a scope that is there and well formed, no scope
 * at all (an answer written before this field existed — the invocation's own
 * flags still decide, exactly as they did), and a scope that is there but
 * malformed, which is a rejection. Reading a broken echo as "no echo" would
 * quietly export a different corpus than the one that was approved.
 */
export function readExportScope(raw: string): SemanticParse<ExportScope | null> {
  const echoed = readEnvelopeScope(raw);
  if (echoed === undefined || echoed === null) return { ok: true, value: null };
  if (typeof echoed !== "object" || Array.isArray(echoed)) return malformedScope("no es un objeto");

  const scope = echoed as Record<string, unknown>;
  const why = scopeShapeError(scope);
  if (why !== null) return malformedScope(why);
  return {
    ok: true,
    value: scopeFromRecord(scope),
  };
}

/** Why this echo is not the scope `prepare` emitted, or `null` when it is. */
function scopeShapeError(scope: Record<string, unknown>): string | null {
  const allowed = [
    "reservationOwner",
    "reservationMaterialDigest",
    "source",
    "from",
    "exclude",
    "environment",
    "date",
    "next",
    "seal",
  ];
  const unknown = Object.keys(scope).find((key) => !allowed.includes(key));
  if (unknown !== undefined) return `'${unknown}' no es una clave de scope`;
  const sealError = scopeSealError(scope);
  if (sealError !== null) return sealError;
  if (typeof scope.date !== "string" || !DATE_RE.test(scope.date)) {
    return "'date' tiene que ser YYYY-MM-DD";
  }
  if (typeof scope.next !== "string" || !isCorrelative(scope.next)) {
    return "'next' tiene que ser el correlativo de 3 dígitos";
  }
  if (scope.exclude !== undefined && !isStringArray(scope.exclude)) {
    return "'exclude' tiene que ser una lista de nombres de texto";
  }
  if (scope.from !== undefined && !EXPORT_BASES.includes(scope.from as ExportBase)) {
    return `'from' tiene que ser ${EXPORT_BASES.join(", ")}`;
  }
  return scopeTextFieldError(scope);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function malformedScope(why: string): SemanticParse<ExportScope | null> {
  return {
    ok: false,
    failure: {
      code: "EXPORT_SCOPE_MISMATCH",
      message: `el 'scope' del sobre no tiene la forma que prepare emitió: ${why}`,
      action: "copiá el 'scope' del request TAL CUAL, sin reescribirlo",
    },
  };
}

/**
 * Scope flags the invocation repeated that CONTRADICT the echoed scope.
 *
 * Repeating them is still supported and still works — that is what every
 * existing invocation does. Repeating them with a different value is not the
 * same thing: one of the two answers is not the one the proposal was written
 * against, and picking either in silence hides which.
 */
export function conflictingScopeFlags(echoed: ExportScope, flags: ExportSelection): string[] {
  const same = (a: string[] | undefined, b: string[] | undefined): boolean =>
    (a ?? []).join(",") === (b ?? []).join(",");
  const conflicts: string[] = [];
  if (flags.exclude !== undefined && !same(flags.exclude, echoed.exclude)) {
    conflicts.push("--exclude");
  }
  for (const [flag, key] of [
    ["--source", "source"],
    ["--date", "date"],
    ["--from", "from"],
    ["--environment", "environment"],
  ] as const) {
    if (flags[key] !== undefined && flags[key] !== echoed[key]) conflicts.push(flag);
  }
  return conflicts;
}

// ── validate ─────────────────────────────────────────────────────────────────

export function validateExport(
  raw: string,
  prepared: ExportPrepared,
): SemanticParse<ExportValidation> {
  const scopeFailure = validateEchoedScope(raw, prepared);
  if (scopeFailure !== null) return scopeFailure;
  const parsed = parseSemanticResponse(raw, prepared.request);
  if (!parsed.ok) return parsed;
  const unit = answerUnit(raw, prepared);
  if (!unit.ok) return unit;

  const assembled = assembleExportArtifacts(parsed.value, prepared, unit.value);
  if (!assembled.ok) return assembled;
  const removes = prepared.consumed ?? [];

  const policy = resolvePolicy(prepared.category);
  const artifacts = assembled.value;
  const inUnit = artifacts.filter((a) => a.path !== policy.overwritable);
  const manual =
    prepared.category === "manuals" ? manualShape(artifacts, policy, unit.value) : null;
  const replacements =
    manual === null
      ? []
      : artifacts
          .filter((artifact) => (prepared.existingManuals ?? []).includes(artifact.path))
          .map((artifact) => artifact.path);
  function overwrittenPath(): string | null {
    return manual === null
      ? artifacts.some((a) => a.path === policy.overwritable)
        ? policy.overwritable
        : null
      : replacements.includes(policy.overwritable ?? "")
        ? policy.overwritable
        : null;
  }
  const overwrites = overwrittenPath();
  const shape = manual === null ? checkShape(inUnit, policy, unit.value) : manual.failure;
  if (shape !== null) return { ok: false, failure: shape };
  if (invalidReportPath(policy, inUnit, prepared.next)) {
    return {
      ok: false,
      failure: reject(`el informe debe estar en ${policy.dir}/${prepared.next}-<slug>.md`),
    };
  }

  return {
    ok: true,
    value: {
      preview: {
        category: prepared.category,
        destination: manual !== null && manual.mode !== "regenerate" ? policy.dir : unit.value,
        files: artifacts.map((a) => ({
          path: a.path,
          bytes: Buffer.byteLength(a.content, "utf8"),
        })),
        overwrites,
        ...(manual === null ? {} : { mode: manual.mode, replacements }),
        ...(removes.length === 0 ? {} : { removes }),
      },
      approval_digest: approvalDigest({ ...parsed.value, artifacts }),
    },
  };
}

/**
 * The folder this answer publishes to. A bundle is named by the answer's
 * `slug`, so a missing or malformed one is the answer's to fix.
 */
function answerUnit(raw: string, prepared: ExportPrepared): SemanticParse<string> {
  if (prepared.category !== "scripts") return { ok: true, value: prepared.unit };
  const slug = envelopeSlug(raw);
  if (typeof slug === "string" && SLUG_RE.test(slug)) {
    return { ok: true, value: bundleUnit(prepared, slug) };
  }
  return {
    ok: false,
    failure: {
      code: "EXPORT_SLUG_INVALID",
      message:
        slug === undefined
          ? "falta 'slug' en la respuesta: es lo que nombra el bundle después de su número"
          : `'slug' ${JSON.stringify(slug)} no tiene la forma [a-z0-9-]: minúsculas, dígitos y guiones`,
      action: `agregá 'slug' en la raíz de la respuesta (por ejemplo "alta-clientes") y escribí cada path dentro de ${prepared.dir}/${prepared.next}-<slug>/ con ese mismo slug`,
    },
  };
}

/** The `slug` an answer declares at its top level; `undefined` when it declares none. */
function envelopeSlug(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).slug
      : undefined;
  } catch {
    return undefined;
  }
}

function manualShape(
  artifacts: readonly SemanticArtifact[],
  policy: ResolvedPolicy,
  unit: string,
): { mode: "complement" | "flat" | "regenerate"; failure: SemanticFailure | null } {
  const files = artifacts.filter((artifact) => artifact.path !== policy.overwritable);
  if (files.length === 0) return { mode: "complement", failure: null };
  const direct = files.every((artifact) => {
    const name = artifact.path.slice(policy.dir.length + 1);
    return (
      artifact.path.startsWith(`${policy.dir}/`) &&
      !name.includes("/") &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)
    );
  });
  if (direct) return { mode: "flat", failure: null };
  if (files.every((artifact) => artifact.path.startsWith(`${unit}/`))) {
    return { mode: "regenerate", failure: checkShape(files, policy, unit) };
  }
  return {
    mode: "flat",
    failure: reject(
      "manuals admite sólo INDEX.md, archivos <slug>.md planos o un dossier numerado",
    ),
  };
}

function assembleExportArtifacts(
  response: { artifacts?: SemanticArtifact[]; decisions?: Record<string, unknown> },
  prepared: ExportPrepared,
  unit: string,
): SemanticParse<SemanticArtifact[]> {
  const artifacts = response.artifacts ?? [];
  if (prepared.category !== "scripts") return { ok: true, value: artifacts };
  const outside = artifacts.filter((a) => !a.path.startsWith(`${unit}/`)).map((a) => a.path);
  if (outside.length > 0) {
    return {
      ok: false,
      failure: reject(
        `${outside.join(", ")} cae(n) fuera de ${unit}/: cada path usa el número y el slug de la respuesta`,
      ),
    };
  }
  if (artifacts.some((a) => a.path === `${unit}/bundle.json`)) {
    return {
      ok: false,
      failure: reject("bundle.json lo genera el CLI; no lo incluyas en artifacts"),
    };
  }
  const decisions = readBundleDecisions(response, prepared, unit);
  if (!decisions.ok) return decisions;
  const lists = decisions.value;
  const overlap = lists.supersedes.filter((name) => lists.requires.includes(name));
  if (overlap.length > 0)
    return {
      ok: false,
      failure: reject(`no se puede superar y requerir el mismo bundle: ${overlap.join(", ")}`),
    };
  const manifest = {
    version: 1,
    supersedes: lists.supersedes,
    requires: lists.requires,
    origin: prepared.bundleOrigin ?? { pending: [], standalone_sql: [], bundles: [] },
    files: bundleFileDigests(
      artifacts.map((a) => ({
        path: a.path.slice(unit.length + 1),
        bytes: Buffer.from(a.content, "utf8"),
      })),
    ),
  };
  return {
    ok: true,
    value: [...artifacts, { path: `${unit}/bundle.json`, content: manifestText(manifest) }],
  };
}

/** What `bundle.json` records of the bundle's own files: each one's byte digest, by path. */
function bundleFileDigests(
  files: ReadonlyArray<{ path: string; bytes: Uint8Array }>,
): OriginFile[] {
  return files
    .filter((file) => file.path !== "bundle.json")
    .map((file) => ({
      path: file.path,
      digest: `sha256:${createHash("sha256").update(file.bytes).digest("hex")}`,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function manifestText(manifest: unknown): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function checkShape(
  artifacts: SemanticArtifact[],
  policy: ResolvedPolicy,
  unit: string,
): SemanticFailure | null {
  if (artifacts.length === 0) return reject("la propuesta no trae ningún artefacto del dossier");
  if (policy.shape === "document" && artifacts.length > 1) {
    return reject(`esta categoría publica UN documento y llegaron ${artifacts.length}`);
  }

  const names = artifacts.map((a) => a.path.slice(unit.length + 1));
  for (const artifact of artifacts) {
    const failure = checkArtifactShape(artifact, policy, unit);
    if (failure !== null) return failure;
  }
  if (policy.layout === "scripts") {
    const failures = scriptsStructureFailures(artifacts, unit, "current");
    return failures.length === 0 ? null : reject(failures.join("; "));
  }
  for (const required of policy.required) {
    if (!names.includes(required)) return reject(`falta '${required}' en el dossier`);
  }
  return null;
}

/** Every structural error of a bundle together, including broken citations in its guides. */
function scriptsStructureFailures(
  artifacts: readonly SemanticArtifact[],
  unit: string,
  generation: ScriptsGeneration,
): string[] {
  const names = new Set(artifacts.map((a) => a.path.slice(unit.length + 1)));
  // The CLI generates this file; agents must not supply it.
  names.add("bundle.json");
  return [
    ...["README.md", GLOBAL_ROLLBACK[generation]]
      .filter((required) => !names.has(required))
      .map((required) => `falta '${required}' en el dossier`),
    ...scriptLayoutFailures(names, generation),
    ...scriptCitationFailures(artifacts, unit, names),
  ];
}

function scriptLayoutFailures(names: ReadonlySet<string>, generation: ScriptsGeneration): string[] {
  const failures: string[] = [];
  const forwards = new Set<string>();
  const reverses = new Set<string>();
  for (const name of names) {
    const classified = classifyScriptPath(name, generation);
    if (classified.kind === "forward") forwards.add(name);
    if (classified.kind === "reverse") reverses.add(classified.forward);
    if (classified.kind === "invalid") failures.push(classified.why);
  }
  if (forwards.size === 0) failures.push("el bundle no trae ningún forward NN-<nombre>.sql");
  for (const forward of forwards) {
    const inverse = `rollback/${forward.replace(/\.sql$/, ".rollback.sql")}`;
    if (!names.has(inverse)) failures.push(`falta '${inverse}' para '${forward}'`);
  }
  for (const reverse of reverses) {
    if (!forwards.has(reverse)) failures.push(`rollback huérfano para '${reverse}'`);
  }
  return [
    ...failures,
    ...folderSequenceFailures(forwards, generation),
    ...scriptNumberingFailures(forwards),
  ];
}

/**
 * A category folder of this generation: `legacy` fixed each category's number,
 * `current` takes any two digits and leaves the sequence to
 * {@link folderSequenceFailures}.
 */
function isCategoryFolder(folder: string, generation: ScriptsGeneration): boolean {
  const match = CATEGORY_FOLDER_RE.exec(folder);
  if (match === null) return false;
  if (generation === "current") return true;
  const category = match[2] as (typeof SCRIPT_CATEGORY_ORDER)[number];
  return Number(match[1]) === SCRIPT_CATEGORY_ORDER.indexOf(category) + 1;
}

function classifyScriptPath(
  path: string,
  generation: ScriptsGeneration,
):
  | { kind: "forward" | "other" }
  | { kind: "reverse"; forward: string }
  | { kind: "invalid"; why: string } {
  if (!path.endsWith(".sql") || path === GLOBAL_ROLLBACK[generation]) return { kind: "other" };
  if (path.startsWith("rollback/")) {
    const match = /^rollback\/([^/]+)\/(\d{2}-[^/]+)\.rollback\.sql$/.exec(path);
    return match?.[1] !== undefined && isCategoryFolder(match[1], generation)
      ? { kind: "reverse", forward: `${match[1]}/${match[2]}.sql` }
      : { kind: "invalid", why: `'${path}' no es un rollback acoplado válido` };
  }
  const [folder, filename, extra] = path.split("/");
  if (
    extra === undefined &&
    filename !== undefined &&
    folder !== undefined &&
    isCategoryFolder(folder, generation) &&
    FORWARD_RE.test(filename)
  )
    return { kind: "forward" };
  return {
    kind: "invalid",
    why: `'${path}' no es un forward NN-<nombre>.sql en una carpeta de categoría`,
  };
}

/**
 * The category folders of a current bundle, numbered 01.. in the order of
 * application with no gap and no category twice.
 */
function folderSequenceFailures(
  forwards: ReadonlySet<string>,
  generation: ScriptsGeneration,
): string[] {
  if (generation === "legacy") return [];
  const folders = [...new Set([...forwards].map((name) => name.split("/")[0] ?? ""))];
  const categoryOf = (folder: string) => folder.slice(3) as (typeof SCRIPT_CATEGORY_ORDER)[number];
  const categories = folders.map(categoryOf);
  const repeated = categories.filter((category, i) => categories.indexOf(category) !== i);
  if (repeated.length > 0) {
    return [`la categoría ${[...new Set(repeated)].join(", ")} ocupa más de una carpeta`];
  }
  const present = [...folders].sort();
  const expected = SCRIPT_CATEGORY_ORDER.filter((category) => categories.includes(category)).map(
    (category, i) => `${String(i + 1).padStart(2, "0")}-${category}`,
  );
  if (present.join(",") === expected.join(",")) return [];
  return [
    `carpetas de categoría ${present.join(", ")}: en orden de aplicación, consecutivas desde 01, son ${expected.join(", ")}`,
  ];
}

function scriptNumberingFailures(forwards: ReadonlySet<string>): string[] {
  const failures: string[] = [];
  const folders = [...new Set([...forwards].map((name) => name.split("/")[0] ?? ""))].sort();
  for (const folder of folders) {
    const numbers = [...forwards]
      .filter((name) => name.startsWith(`${folder}/`))
      .map((name) => Number.parseInt(name.slice(folder.length + 1, folder.length + 3), 10))
      .sort((a, b) => a - b);
    if (numbers.some((n, i) => n !== i + 1))
      failures.push(
        `numeración de forwards no continua desde 01 en ${folder}: ${numbers.join(", ")}`,
      );
  }
  return failures;
}

function scriptCitationFailures(
  artifacts: readonly SemanticArtifact[],
  unit: string,
  names: ReadonlySet<string>,
): string[] {
  const failures: string[] = [];
  for (const artifact of artifacts) {
    const name = artifact.path.slice(unit.length + 1);
    if (name !== "README.md" && !/(^|\/)RUNBOOK\.md$/i.test(name)) continue;
    for (const citation of citedBundleFiles(artifact.content)) {
      if (!names.has(citation))
        failures.push(`${name} cita '${citation}' que no existe en el bundle`);
    }
  }
  return failures;
}

function citedBundleFiles(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/`([^`]+)`|\[[^\]]+\]\(([^)]+)\)/g)) {
    const raw = match[1] ?? match[2] ?? "";
    if (/(?:^|\/)\d{3,}-[^/]+\//.test(raw)) continue; // another bundle is not an internal citation
    for (const token of raw.split(/\s+/)) {
      const candidate = token
        .trim()
        .replace(/^['"`]+|['"`,;]+$/g, "")
        .replace(/^\.\//, "");
      if (/^(?:[\w-]+\/)*[\w.-]+\.(?:sql|md|json)$/i.test(candidate)) names.add(candidate);
    }
  }
  return [...names];
}

// ── apply ────────────────────────────────────────────────────────────────────

export interface ExportApplyInput {
  raw: string;
  prepared: ExportPrepared;
  approval: string;
  /** Explicit authorization to replace the category's overwritable file. */
  allowOverwrite?: boolean;
}

export async function applyExport(
  fs: FileSystemPort,
  _env: EnvPort,
  paths: PathsService,
  input: ExportApplyInput,
): Promise<SemanticParse<ExportApplied>> {
  const validated = validateExport(input.raw, input.prepared);
  if (!validated.ok) return validated;
  if (validated.value.approval_digest !== input.approval) {
    return {
      ok: false,
      failure: {
        code: "APPROVAL_MISMATCH",
        message: "el approval digest no corresponde a esta propuesta",
        action: "volvé a correr validate y aprobá el digest que devuelve",
      },
    };
  }
  const replacing =
    validated.value.preview.replacements ??
    (validated.value.preview.overwrites === null ? [] : [validated.value.preview.overwrites]);
  if (replacing.length > 0 && input.allowOverwrite !== true) {
    return {
      ok: false,
      failure: {
        code: "OVERWRITE_NOT_AUTHORIZED",
        message: `la propuesta reemplaza ${replacing.join(", ")}`,
        action: "confirmá con --overwrite si querés reemplazarlo, o quitalo de la propuesta",
      },
    };
  }

  const parsed = parseSemanticResponse(input.raw, input.prepared.request);
  if (!parsed.ok) return parsed;
  const unit = answerUnit(input.raw, input.prepared);
  if (!unit.ok) return unit;
  const assembled = assembleExportArtifacts(parsed.value, input.prepared, unit.value);
  if (!assembled.ok) return assembled;

  const preview = validated.value.preview;
  const policy = resolvePolicy(input.prepared.category);
  const reservation = input.prepared.reservation ?? null;
  const result = await withCwdLock(fs, paths, async () => {
    const folderMarker =
      reservation === null ? null : join(paths.hubDir(), reservation, FOLDER_RESERVATION_MARKER);
    const lost = await reservationLost(fs, folderMarker, input.prepared);
    if (lost !== null) return lost;
    const numberFailure = await numberTaken(fs, paths, {
      dir: policy.dir,
      mode: preview.mode,
      number: input.prepared.next,
      // The reserved folder and the bundle it becomes are this operation's own.
      own: reservation === null ? [] : [basename(reservation), basename(unit.value)],
    });
    if (numberFailure !== null) return numberFailure;
    const artifacts = assembled.value.map((artifact) => ({
      ...artifact,
      overwrite: input.allowOverwrite === true && replacing.includes(artifact.path),
    }));
    // Whole dossier or nothing: `publishArtifacts` restores every previous
    // state on the first failure.
    const alreadyWritten = folderMarker !== null && (await allWritten(fs, paths, artifacts));
    const written = artifacts.map((artifact) => artifact.path);
    // Under the SAME lock as the write, and inside the same act: a record that
    // fails undoes the writes and the deletions, so a retry finds the material intact.
    const record = () => recordExportPublication(fs, paths, input.prepared, written);
    const removes = alreadyWritten || reservation === null ? [] : (preview.removes ?? []);
    // What the bundle consumed is deleted by moving it aside inside the act and
    // dropping it once the act stands: a failure puts every file back.
    const moves = removes.map((file) => ({
      from: file.path,
      to: `${reservation}/${CONSUMED_ASIDE}/${file.path}`,
    }));
    const published = await publishOnce(fs, paths, { artifacts, moves, alreadyWritten, record });
    if (published !== null) return published;
    await releaseReservation(fs, paths, reservation, unit.value);
    await pruneEmptySources(fs, paths, removes);
    return { ok: true as const, value: { written, removed: removes.map((file) => file.path) } };
  });

  if ("error" in result) {
    return {
      ok: false,
      failure: {
        code: "LOCK_BUSY",
        message: result.error,
        action: "esperá a que termine la otra operación y volvé a aplicar",
      },
    };
  }
  if (!result.ok) return result;
  return {
    ok: true,
    value: {
      category: input.prepared.category,
      written: result.value.written,
      ...(result.value.removed.length === 0 ? {} : { removed: result.value.removed }),
    },
  };
}

/** Where, inside its reservation, an act keeps what it consumed until the act stands. */
const CONSUMED_ASIDE = ".aw-consumed";

/**
 * Writes, moves and records in one act; a retry whose bytes are already in
 * place only records. Null on success, the failure otherwise.
 */
async function publishOnce(
  fs: FileSystemPort,
  paths: PathsService,
  input: {
    artifacts: PublishableArtifact[];
    moves: ReadonlyArray<{ from: string; to: string }>;
    alreadyWritten: boolean;
    record: () => Promise<void>;
  },
): Promise<SemanticParse<never> | null> {
  if (input.alreadyWritten) {
    await input.record();
    return null;
  }
  const published = await publishArtifacts(fs, paths.hubDir(), input.artifacts, {
    overwrite: false,
    moves: input.moves,
    finish: input.record,
  });
  return published.ok ? null : published;
}

/**
 * The reservation, once the bundle stands: what was set aside is dropped, the
 * marker goes, and the reserved folder too unless it is the bundle itself.
 */
async function releaseReservation(
  fs: FileSystemPort,
  paths: PathsService,
  reservation: string | null,
  unit: string,
): Promise<void> {
  if (reservation === null) return;
  const folder = join(paths.hubDir(), reservation);
  await removeTree(fs, join(folder, CONSUMED_ASIDE));
  await fs.remove(join(folder, FOLDER_RESERVATION_MARKER));
  if (reservation !== unit && (await fs.exists(folder)) && (await fs.list(folder)).length === 0) {
    await fs.remove(folder);
  }
}

async function removeTree(fs: FileSystemPort, dir: string): Promise<void> {
  if (!(await fs.exists(dir))) return;
  for (const entry of await fs.list(dir)) {
    if (entry.type === "dir") await removeTree(fs, entry.path);
    else await fs.remove(entry.path);
  }
  await fs.remove(dir);
}

/** A failure when the folder's reservation no longer belongs to this operation. */
async function reservationLost(
  fs: FileSystemPort,
  folderMarker: string | null,
  prepared: ExportPrepared,
): Promise<SemanticParse<never> | null> {
  if (folderMarker === null) return null;
  const expected =
    prepared.reservationOwner === undefined
      ? null
      : reservationMarker(prepared.reservationOwner, prepared.reservationMaterialDigest);
  if ((await fs.exists(folderMarker)) && (await fs.readText(folderMarker)) === expected) {
    return null;
  }
  return {
    ok: false as const,
    failure: {
      code: "EXPORT_NUMBER_TAKEN",
      message: `la reserva ${prepared.next} ya no pertenece a esta operación`,
      action: "volvé a correr prepare",
    },
  };
}

/**
 * Why this publication's number can no longer be used, or null when it still can.
 * Read exactly as `aw next-number` reads the folder: its entries plus, for
 * `docs/scripts/`, the bundles the release-pass ledger links.
 */
async function numberTaken(
  fs: FileSystemPort,
  paths: PathsService,
  input: {
    dir: string;
    mode: string | undefined;
    number: string | undefined;
    /** Folder names under `dir` that carry the number and belong to this operation. */
    own: readonly string[];
  },
): Promise<SemanticParse<never> | null> {
  const number = input.number;
  if (number === undefined || input.mode === "complement" || input.mode === "flat") return null;
  const folder = await folderNumbering(fs, paths, input.dir);
  const occupant = folder.entries.find((name) => {
    const found = leadingCorrelative(name);
    return found !== null && sameCorrelative(found, number) && !input.own.includes(name);
  });
  if (occupant === undefined && !folder.linked.some((n) => sameCorrelative(n, number))) {
    return null;
  }
  return {
    ok: false as const,
    failure: {
      code: "EXPORT_NUMBER_TAKEN",
      message: `el correlativo ${number} ya está ocupado por '${occupant ?? "un bundle enlazado en el libro de pases"}'`,
      action: "volvé a correr prepare y validate con un número nuevo",
    },
  };
}

/** Whether every artifact is already on disk with these exact bytes (a retried apply). */
async function allWritten(
  fs: FileSystemPort,
  paths: PathsService,
  artifacts: readonly SemanticArtifact[],
): Promise<boolean> {
  const same = await Promise.all(
    artifacts.map(async (artifact) => {
      try {
        return (await fs.readText(join(paths.hubDir(), artifact.path))) === artifact.content;
      } catch {
        return false;
      }
    }),
  );
  return same.every(Boolean);
}

/** The work folders a publication emptied under `pendientes/` go too: best effort. */
async function pruneEmptySources(
  fs: FileSystemPort,
  paths: PathsService,
  removed: readonly ConsumedFile[],
): Promise<void> {
  const pending = join(paths.hubDir(), "docs", "scripts", "pendientes");
  const dirs = new Set(
    removed.filter((file) => file.kind === "draft").map((file) => join(paths.hubDir(), file.path)),
  );
  for (const file of dirs) {
    let dir = join(file, "..");
    while (dir.startsWith(`${pending}${sep}`) || dir === pending) {
      try {
        if (!(await fs.exists(dir)) || (await fs.list(dir)).length > 0) break;
        await fs.remove(dir);
      } catch {
        break;
      }
      if (dir === pending) break;
      dir = join(dir, "..");
    }
  }
}

function reject(message: string): SemanticFailure {
  return {
    code: "EXPORT_SHAPE_INVALID",
    message,
    action: "corregí la propuesta según el 'contract' del request y reenviala",
  };
}

function scopeFromRecord(scope: Record<string, unknown>): ExportScope {
  return {
    ...(scope.reservationOwner !== undefined
      ? { reservationOwner: scope.reservationOwner as string }
      : {}),
    ...(scope.reservationMaterialDigest !== undefined
      ? { reservationMaterialDigest: scope.reservationMaterialDigest as string }
      : {}),
    ...(scope.source !== undefined ? { source: scope.source as string } : {}),
    ...(scope.from !== undefined ? { from: scope.from as ExportBase } : {}),
    ...(scope.exclude !== undefined ? { exclude: scope.exclude as string[] } : {}),
    ...(scope.environment !== undefined ? { environment: scope.environment as string } : {}),
    date: scope.date as string,
    next: scope.next as string,
    ...(scope.seal !== undefined ? { seal: scope.seal as Record<string, string> } : {}),
  };
}

function scopeSealError(scope: Record<string, unknown>): string | null {
  if (scope.seal !== undefined) {
    if (typeof scope.seal !== "object" || scope.seal === null || Array.isArray(scope.seal))
      return "'seal' debe contener los sellos por clave";
    const seals = scope.seal as Record<string, unknown>;
    for (const key of new Set([
      ...Object.keys(scope).filter((k) => k !== "seal"),
      ...Object.keys(seals),
    ])) {
      if (
        !(key in scope) ||
        typeof seals[key] !== "string" ||
        seals[key] !== baseDigest(JSON.stringify(scope[key]))
      )
        return `'${key}' no coincide con scope.seal`;
    }
  }
  return null;
}

function validateEchoedScope(raw: string, prepared: ExportPrepared): SemanticParse<never> | null {
  const echoed = readExportScope(raw);
  if (!echoed.ok) return echoed;
  if (echoed.value === null && prepared.scope.seal !== undefined) {
    return {
      ok: false,
      failure: {
        code: "EXPORT_SCOPE_MISMATCH",
        message: "falta 'scope' en el sobre",
        action: "copiá el scope completo del request",
      },
    };
  }
  if (echoed.value !== null) {
    const keys = new Set([...Object.keys(prepared.scope), ...Object.keys(echoed.value)]);
    for (const key of keys) {
      if (
        JSON.stringify(prepared.scope[key as keyof ExportScope]) !==
        JSON.stringify(echoed.value[key as keyof ExportScope])
      ) {
        return {
          ok: false,
          failure: {
            code: "EXPORT_SCOPE_MISMATCH",
            message: `el alcance cambió en '${key}'`,
            action: "copiá scope y scope.seal del request original sin modificar ninguna clave",
          },
        };
      }
    }
  }
  return null;
}

function readBundleDecisions(
  response: { decisions?: Record<string, unknown> },
  prepared: ExportPrepared,
  unit: string,
): SemanticParse<Record<"supersedes" | "requires", string[]>> {
  const decisions = response.decisions ?? {};
  const bundles = new Set(prepared.availableBundles ?? []);
  const lists: Record<"supersedes" | "requires", string[]> = { supersedes: [], requires: [] };
  for (const key of ["supersedes", "requires"] as const) {
    const value = decisions[key];
    if (!Array.isArray(value) || !value.every((name) => typeof name === "string")) {
      return {
        ok: false,
        failure: reject(`decisions.${key} debe ser una lista de nombres de bundles`),
      };
    }
    const names = value as string[];
    if (names.includes(basename(unit)))
      return { ok: false, failure: reject(`${key} incluye el bundle que se está publicando`) };
    const missing = names.filter((name) => !bundles.has(name));
    if (missing.length > 0)
      return {
        ok: false,
        failure: reject(`${key}: bundle(s) inexistente(s): ${missing.join(", ")}`),
      };
    if (new Set(names).size !== names.length)
      return { ok: false, failure: reject(`${key} repite un bundle`) };
    lists[key] = [...names].sort();
  }
  return { ok: true, value: lists };
}

function checkArtifactShape(
  artifact: SemanticArtifact,
  policy: ResolvedPolicy,
  unit: string,
): SemanticFailure | null {
  const name = artifact.path.slice(unit.length + 1);
  const indivisible =
    policy.shape === "document" ||
    ["README.md", "RUNBOOK.md", "00-ROLLBACK.sql", ...Object.values(GLOBAL_ROLLBACK)].includes(
      name,
    );
  const bytes = Buffer.byteLength(artifact.content, "utf8");
  if (!indivisible && bytes > FORWARD_MAX_BYTES) {
    return {
      code: "EXPORT_LIMIT_EXCEEDED",
      message: `'${artifact.path}' pesa ${bytes} B y el máximo por pieza divisible es ${FORWARD_MAX_BYTES} B`,
      action: "partí el forward en archivos NN-<nombre>.sql consecutivos y repetí validate",
    };
  }
  if (!policy.extensions.some((ext) => artifact.path.endsWith(ext))) {
    return reject(
      `'${artifact.path}' no usa una extensión permitida (${policy.extensions.join(", ")})`,
    );
  }
  if (artifact.content.trim().length === 0) {
    return reject(`'${artifact.path}' está vacío`);
  }
  return null;
}

function buildExportScope(
  selection: ExportSelection,
  owner: string | null,
  materialDigest: string,
  date: string,
  next: string,
): ExportScope {
  return {
    ...(owner === null
      ? {}
      : { reservationOwner: owner, reservationMaterialDigest: materialDigest }),
    ...(selection.source !== undefined ? { source: selection.source } : {}),
    ...(selection.from !== undefined ? { from: selection.from } : {}),
    ...(selection.exclude !== undefined ? { exclude: selection.exclude } : {}),
    ...(selection.environment !== undefined ? { environment: selection.environment } : {}),
    date,
    next,
  };
}

async function listExistingManuals(
  fs: FileSystemPort,
  paths: PathsService,
  category: ExportCategory,
  dir: string,
): Promise<string[]> {
  return category === "manuals" && (await fs.exists(join(paths.hubDir(), dir)))
    ? (await fs.list(join(paths.hubDir(), dir)))
        .filter((entry) => entry.type === "file" && entry.name.endsWith(".md"))
        .map((entry) => `${dir}/${entry.name}`)
    : [];
}

function scopeTextFieldError(scope: Record<string, unknown>): string | null {
  for (const key of [
    "source",
    "environment",
    "reservationOwner",
    "reservationMaterialDigest",
  ] as const) {
    if (scope[key] !== undefined && typeof scope[key] !== "string") {
      return `'${key}' tiene que ser texto`;
    }
  }
  return null;
}

function invalidReportPath(
  policy: ResolvedPolicy,
  inUnit: SemanticArtifact[],
  next: string,
): boolean {
  return (
    policy.shape === "document" &&
    !(
      inUnit[0]?.path.startsWith(`${policy.dir}/${next}-`) &&
      /^[^/]+\.md$/.test(inUnit[0].path.slice(`${policy.dir}/${next}-`.length))
    )
  );
}

async function recordExportPublication(
  fs: FileSystemPort,
  paths: PathsService,
  prepared: ExportPrepared,
  written: string[],
): Promise<void> {
  await appendPublications(
    fs,
    publicationsLedgerFile(paths),
    publicationRows(written, `export-${prepared.category}`),
  );
}

// ── check: a published bundle, revalidated where it lies ─────────────────────

/** What `check` found in a published bundle and what it did with its manifest. */
export interface BundleCheck {
  /** Hub-relative path of the bundle. */
  bundle: string;
  generation: ScriptsGeneration;
  /** Every shape problem, each one its cause; empty when the shape holds. */
  problems: string[];
  /** Environments where a pass that links this bundle recorded it as applied. */
  applied_in: string[];
  /** The pass book has unreadable lines, so the bundle counts as applied. */
  book_unreadable: boolean;
  /** `updated` = rewritten · `current` = already matched the files · `kept` = not written. */
  manifest: "updated" | "current" | "kept";
}

/**
 * Revalidate a published bundle on disk with the same shape rules a new one
 * passes, and bring its `bundle.json` up to date with the files as they are now.
 *
 * Correcting in place is only for a bundle no environment ran: once a pass
 * records it as applied, what ran there is what the bundle said then, and the
 * correction belongs in a new bundle. An unreadable book cannot say it did not
 * run, so it counts as applied. Nothing else is created, moved or archived.
 */
export async function checkBundle(
  fs: FileSystemPort,
  paths: PathsService,
  ref: string,
): Promise<SemanticParse<BundleCheck>> {
  const located = await locateBundle(fs, paths, ref);
  if (!located.ok) return located;
  const absolute = located.value;
  const bundle = hubRelative(paths, absolute);
  const files = await bundleDiskFiles(fs, absolute);
  const generation: ScriptsGeneration = files.some((file) => file.name === GLOBAL_ROLLBACK.legacy)
    ? "legacy"
    : "current";
  const artifacts = await Promise.all(
    files
      .filter((file) => file.name !== "bundle.json")
      .map(async (file) => ({
        path: `${bundle}/${file.name}`,
        content: await fs.readText(file.absolute),
      })),
  );
  const manifestPath = join(absolute, "bundle.json");
  const manifest = await readManifest(fs, manifestPath);
  const problems = [
    ...bundleProblems(artifacts, bundle, generation),
    ...("why" in manifest ? [manifest.why] : []),
  ];
  const ledger = await appliedEnvironments(fs, paths, bundle);
  const found = {
    bundle,
    generation,
    problems,
    applied_in: ledger.environments,
    book_unreadable: ledger.unreadable,
  };
  if (
    problems.length > 0 ||
    ledger.unreadable ||
    ledger.environments.length > 0 ||
    "why" in manifest
  ) {
    return { ok: true, value: { ...found, manifest: "kept" } };
  }
  const digests = bundleFileDigests(
    await Promise.all(
      files.map(async (file) => ({ path: file.name, bytes: await fs.readBytes(file.absolute) })),
    ),
  );
  const text = manifestText({ ...manifest.value, files: digests });
  const written = await withCwdLock(fs, paths, async () => {
    if ((await fs.exists(manifestPath)) && (await fs.readText(manifestPath)) === text) {
      return "current" as const;
    }
    await fs.writeText(manifestPath, text);
    return "updated" as const;
  });
  if (typeof written !== "string") {
    return {
      ok: false,
      failure: {
        code: "LOCK_BUSY",
        message: written.error,
        action: "esperá a que termine la otra operación y volvé a correr check",
      },
    };
  }
  return { ok: true, value: { ...found, manifest: written } };
}

/** Every problem of a bundle's files at once, so one pass of corrections fixes them all. */
function bundleProblems(
  artifacts: readonly SemanticArtifact[],
  unit: string,
  generation: ScriptsGeneration,
): string[] {
  const policy = resolvePolicy("scripts");
  return [
    ...artifacts.flatMap((artifact) => {
      const failure = checkArtifactShape(artifact, policy, unit);
      return failure === null ? [] : [failure.message];
    }),
    ...scriptsStructureFailures(artifacts, unit, generation),
  ];
}

/**
 * The bundle a reference names: its number, or its path from the hub or from
 * `docs/scripts/`. A folder that still holds a reservation is not published yet.
 */
async function locateBundle(
  fs: FileSystemPort,
  paths: PathsService,
  ref: string,
): Promise<SemanticParse<string>> {
  const root = join(paths.hubDir(), SCRIPTS_FOLDER);
  const folders = (await fs.exists(root))
    ? (await fs.list(root)).filter((entry) => entry.type === "dir")
    : [];
  const published: string[] = [];
  for (const folder of folders) {
    if (leadingCorrelative(folder.name) === null) continue;
    if (!(await fs.exists(join(folder.path, FOLDER_RESERVATION_MARKER)))) {
      published.push(folder.name);
    }
  }
  const clean = ref.trim().replace(/[\\/]+$/, "");
  const matches = /^\d+$/.test(clean)
    ? published.filter((name) => sameCorrelative(leadingCorrelative(name) ?? "", clean))
    : published.filter((name) =>
        [isAbsolute(clean) ? clean : join(paths.hubDir(), clean), join(root, clean)].includes(
          join(root, name),
        ),
      );
  if (matches.length === 1 && matches[0] !== undefined) {
    return { ok: true, value: join(root, matches[0]) };
  }
  return {
    ok: false,
    failure: {
      code: matches.length === 0 ? "EXPORT_BUNDLE_NOT_FOUND" : "EXPORT_BUNDLE_AMBIGUOUS",
      message:
        matches.length === 0
          ? `'${ref}' no es un bundle publicado de ${SCRIPTS_FOLDER}/`
          : `'${ref}' nombra más de un bundle: ${matches.join(", ")}`,
      action:
        published.length === 0
          ? `no hay bundles publicados en ${SCRIPTS_FOLDER}/`
          : `nombrá el bundle por su ruta o su número; hay: ${published.join(", ")}`,
    },
  };
}

/** A bundle's files by their path inside it, without a 34.0.1 `archivo/` or hidden files. */
async function bundleDiskFiles(
  fs: FileSystemPort,
  absolute: string,
): Promise<Array<{ name: string; absolute: string }>> {
  return (await bundleFiles(fs, absolute, ""))
    .map((path) => ({ name: relative(absolute, path).split(sep).join("/"), absolute: path }))
    .filter((file) => !file.name.split("/").some((segment) => segment.startsWith(".")))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The manifest `check` rewrites, everything but `files` kept as it was. A
 * bundle without one gets an empty origin; one that cannot be read is a
 * problem, never something to overwrite.
 */
async function readManifest(
  fs: FileSystemPort,
  path: string,
): Promise<{ value: Record<string, unknown> } | { why: string }> {
  if (!(await fs.exists(path))) {
    return {
      value: {
        version: 1,
        supersedes: [],
        requires: [],
        origin: { pending: [], standalone_sql: [], bundles: [] },
      },
    };
  }
  try {
    const value: unknown = JSON.parse(await fs.readText(path));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return { value: value as Record<string, unknown> };
    }
  } catch {
    // reported below
  }
  return { why: "bundle.json no es un objeto JSON legible: corregilo o borralo para regenerarlo" };
}

/**
 * Where the pass book says this bundle ran: a pass that links the bundle, or a
 * file inside it, and recorded an application. An unreadable book answers
 * nothing, and the caller treats that as applied.
 */
async function appliedEnvironments(
  fs: FileSystemPort,
  paths: PathsService,
  bundle: string,
): Promise<{ unreadable: boolean; environments: string[] }> {
  const read = await readReleasePasses(fs, paths);
  if (read.unreadable > 0) return { unreadable: true, environments: [] };
  const linksBundle = (artifact: string) => {
    const clean = slashed(artifact.replaceAll("\\", "/")).replace(/\/+$/, "");
    return clean === bundle || clean.startsWith(`${bundle}/`);
  };
  const environments = derivePasses(read.events)
    .filter((pass) => pass.applications.length > 0 && pass.artifacts.some(linksBundle))
    .flatMap((pass) => pass.applications.map((application) => application.environment));
  return { unreadable: false, environments: [...new Set(environments)] };
}
