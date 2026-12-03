import {
  type BundleCheck,
  type EnvironmentFilter,
  type ExportApplied,
  type ExportBase,
  type ExportCategory,
  type ExportPrepared,
  type ExportScope,
  type ExportSelection,
  type ExportValidation,
  applyExport,
  checkBundle,
  conflictingScopeFlags,
  prepareExport,
  readExportScope,
  validateExport,
} from "../../application/export-service.js";
import type { SemanticFailure } from "../../application/semantic-operation/protocol.js";
import type { CommandResult } from "../../domain/types.js";
import { readRequiredStdin } from "../context-id.js";
import { usageLine } from "../help-groups.js";
import { hubCommitPaths } from "../hub-commit-paths.js";
import { type ParsedArgs, flagValue } from "../parser.js";
import type { CliCommand, CommandFlags, CommandHelp, HumanRenderContext } from "../registry.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";

type ExportData =
  | { stage: "prepare"; prepared: ExportPrepared }
  | ({ stage: "validate" } & ExportValidation)
  | ({
      stage: "apply";
      next_commit?: string;
    } & ExportApplied)
  | ({ stage: "check"; action?: string } & BundleCheck);

const PURPOSES: Record<ExportCategory, string> = {
  diagrams:
    "Export a diagram dossier (README plus textual sources in any notation) to docs/diagrams.",
  manuals:
    "Export manuals to docs/manuals or [docs] manuals: an INDEX.md alone (complement), flat <slug>.md files or a numbered dossier.",
  reports: "Export one bounded report to docs/reports.",
  scripts:
    "Consolidate SQL into a docs/scripts bundle NNN-<slug>: category folders numbered in the order of application, mirrored under rollback/; check revalidates a published bundle. It NEVER executes SQL.",
};

/**
 * The answer envelope, published where an executor can read it WITHOUT running
 * the operation.
 *
 * Same reason as `aw flow`'s: the contract is enforced in
 * `semantic-operation/protocol.ts` and, until now, was documented nowhere — so
 * the only way to learn that the field is `state` and not `status` was to send
 * an answer without it and read `estado desconocido: undefined`, which names
 * the value and not the field. A contract only a failed attempt can teach
 * charges every executor the same tuition.
 *
 * Kept beside the command rather than in the doctrine bundle because the
 * bundle's context budget is a frozen gate and this is reference material: it
 * is read while composing an answer, not on every run.
 */
const ENVELOPE_NOTES = [
  "Envelope: one JSON object on stdin, fields at the TOP level. Required: version (the request's version), operation ('export-<category>', copied from the request), input_digest (the request's input_digest, verbatim), state (proposed | ambiguous | unsupported).",
  "proposed: artifacts [{path, content}], each path inside the request's allowed_destinations. scope: the request's scope copied VERBATIM, including scope.seal per key; it is the prepared scope (catalog too when requested), so validate and apply read it instead of re-deriving it and the scope flags need not be repeated. An added, removed or different key is rejected by name.",
  "ambiguous / unsupported: reason, why it cannot be decided or does not apply. Nothing is written.",
] as const;

/** export-scripts only: the bundle manifest is the CLI's, never an artifact. */
const SCRIPTS_ENVELOPE_NOTE =
  "scripts: slug (top level, [a-z0-9-], describes the bundle; every artifact path is inside docs/scripts/<next>-<slug>/) and decisions {supersedes: [names], requires: [names]}. The CLI generates bundle.json from those names, every source file and every bundle file, and includes it in the preview and the approval; never send it in artifacts.";

/**
 * The four exports are the same command with a different policy: same stages,
 * same validation, same authorization. Only the category changes, which is why
 * they are built here instead of copied four times.
 */
/**
 * The scope flags travel on every stage (a later stage refuses one that
 * contradicts the envelope); the approval and the overwrite only mean something
 * where the publication happens.
 */
function exportFlags(category: ExportCategory): CommandFlags {
  const scope = ["source", "date"];
  return {
    known: category === "scripts" ? [...scope, "from", "exclude", "environment"] : scope,
    repeatable: category === "scripts" ? ["exclude"] : [],
    actions: {
      apply: {
        known: category === "manuals" ? ["approval", "overwrite"] : ["approval"],
        required: ["approval"],
      },
      prepare: { known: [] },
      validate: { known: [] },
      ...(category === "scripts" ? { check: { known: [] } } : {}),
    },
  };
}

function exportHelp(category: ExportCategory): CommandHelp {
  const envelope =
    category === "scripts" ? [...ENVELOPE_NOTES, SCRIPTS_ENVELOPE_NOTE] : ENVELOPE_NOTES;
  return {
    purpose: PURPOSES[category],
    flags: {
      source: { value: "<alias>", effect: "Only the material of this source." },
      date: {
        value: "<YYYY-MM-DD>",
        effect: "Day recorded in the bundle; defaults to today.",
      },
      ...(category === "scripts"
        ? {
            from: {
              value: "<hub|bundles>",
              effect:
                "Base of the material: hub (default) is the drafts of docs/scripts/pendientes/<work>/, the legacy loose SQL no bundle records with the same bytes and the bundles already published; bundles is only those bundles.",
            },
            exclude: {
              value: "<name>",
              effect:
                "Leave this piece out of the material, by its inventory name: a draft's work folder or one of its files' path.",
            },
            environment: {
              value: "<environment>",
              effect:
                "Destination environment: bundles the release book records as applied there drop out.",
            },
          }
        : {}),
    },
    notes: [
      "Stages: prepare returns the request; the agent answers it; validate checks the answer and returns the approval digest; apply publishes with that digest. Each stage rebuilds the request from the hub, so material that moved meanwhile makes the answer stale. It writes ONLY to its own folder.",
      ...(category === "scripts"
        ? [
            "Publishing deletes what the bundle consumed — the drafts of docs/scripts/pendientes/ and the legacy loose SQL — in the same act, or deletes nothing; bundle.json records each one with its digest. A superseded bundle stays where it is.",
            "A published bundle no pass of the release book records as applied is corrected in place: edit its files and run check. Once applied somewhere, the correction goes in a new bundle.",
          ]
        : []),
    ],
    actions: {
      prepare: {
        purpose:
          "Build the export request: destination, material inventory, contract and input digest; writes nothing.",
        output:
          '{stage: "prepare", prepared {category, request (the semantic request: version, operation, input_digest, scope, allowed_destinations, inventory, read_set, contract, metrics), dir, scope, next, unit, ...}}.',
      },
      validate: {
        purpose:
          "Check the answer envelope from stdin and return its preview and approval digest; writes nothing.",
        output:
          '{stage: "validate", preview {category, destination, files[] ({path, bytes}), overwrites, replacements?, mode?, removes[]? ({path, kind: draft|legacy-sql})}, approval_digest}.',
        notes: envelope,
      },
      apply: {
        purpose:
          "Publish the validated answer from stdin, approved by the digest validate returned.",
        flags: {
          approval: {
            value: "<digest>",
            effect: "The approval_digest validate returned; a flag, never inside the envelope.",
          },
          ...(category === "manuals"
            ? { overwrite: { effect: "Allow replacing an existing manual file; never implicit." } }
            : {}),
        },
        output:
          '{stage: "apply", category, written[], removed[]?, next_commit (the hub commit of what was written and deleted)}.',
        notes: ["The same envelope validate accepted goes on stdin again."],
      },
      ...(category === "scripts"
        ? {
            check: {
              purpose:
                "Revalidate a published bundle on disk, current or 34.0.1 layout, and rewrite its bundle.json with the digests of its files when no pass of the release book records it as applied; creates, moves and archives nothing else.",
              args: "<bundle>",
              output:
                '{stage: "check", bundle, generation (current|legacy), problems[], applied_in[], book_unreadable, manifest (updated|current|kept), action?}. Broken shape exits 1 and writes nothing; applied, or an unreadable book, names it and suggests a new bundle without writing.',
            },
          }
        : {}),
    },
  };
}

/** The error action of a malformed export invocation: its usage, generated from its contract. */
function usageAction(category: ExportCategory, stage?: string): { action: string } {
  const command = {
    name: `export-${category}`,
    flags: exportFlags(category),
    help: exportHelp(category),
  };
  return { action: `uso: \`${usageLine(command, stage)}\`` };
}

function exportCommand(category: ExportCategory): CliCommand<ExportData> {
  return {
    name: `export-${category}`,
    flags: exportFlags(category),
    help: exportHelp(category),

    async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<ExportData>> {
      const stage = args.rest[0];
      if (stage === "check") return await runCheck(category, args, ctx);
      if (stage !== "prepare" && stage !== "validate" && stage !== "apply") {
        return unknownStage(category);
      }

      // stdin FIRST on the later stages: the answer carries the scope its
      // proposal was written against, and rebuilding the request without it is
      // what used to reject a perfectly current answer as stale.
      const raw = stage === "prepare" ? "" : await readRequiredStdin();
      const scope = resolveStageScope(stage, raw, args);
      if (!scope.ok) return failSemantic(scope.failure);

      // Each stage rebuilds the request from the hub: stateless, and the
      // material digest is what detects a draft that moved meanwhile.
      const prepared = await prepareExport(ctx.fs, ctx.env, ctx.paths, category, scope.selection);
      if (!prepared.ok) return failSemantic(prepared.failure);

      if (stage === "prepare") {
        return { ok: true, data: { stage: "prepare", prepared: prepared.value }, exitCode: 0 };
      }
      return stage === "validate"
        ? runValidate(raw, prepared.value)
        : await runApply(args, ctx, raw, prepared.value);
    },

    renderHuman(result: CommandResult<ExportData>, context: HumanRenderContext): string {
      const data = result.data;
      if (data === undefined) return "";
      if (data.stage === "prepare") return renderPrepare(category, data.prepared, context);
      if (data.stage === "validate") {
        return renderValidatedExport(category, data);
      }
      if (data.stage === "check") return renderCheck(data);
      const lines = [
        `export-${category} · publicados ${data.written.length} archivo(s):`,
        ...data.written.map((w) => `  ${w}`),
      ];
      if (data.next_commit) lines.push(`  Para commitear: ${data.next_commit}`);
      return `${lines.join("\n")}\n`;
    },
  };
}

function unknownStage(category: ExportCategory): CommandResult<ExportData> {
  const check = category === "scripts" ? " | check <bundle>" : "";
  return failSemantic({
    code: "ARGS_INVALID",
    message: `uso: aw export-${category} prepare | validate | apply --approval <digest>${check}`,
    ...usageAction(category),
  });
}

/**
 * What `prepare` resolved, for a person: where it publishes, what the material
 * came from, and what it left out.
 *
 * The exclusions are listed one by one with their reason, because an exclusion
 * somebody asked for and one the release book imposed look identical in the
 * resulting bundle and only the first is something the person can take back.
 * A name that subtracted nothing is printed too: it is the only place a typo in
 * `--exclude` becomes visible before the bundle carries the piece anyway.
 */
function renderPrepare(
  category: ExportCategory,
  prepared: ExportPrepared,
  context: HumanRenderContext,
): string {
  const request = prepared.request;
  const inventory = request.inventory as {
    origins?: string[];
    excluded?: Array<{ name: string; reason: string }>;
    exclude_unmatched?: string[];
    environment?: EnvironmentFilter | null;
    bundle_warnings?: Array<{ code: string; bundle: string; detail: string }>;
    consumed?: Array<{ path: string }>;
  };
  const lines = [
    `export-${category} · prepare (${request.metrics.request_bytes} B)`,
    `  Destino    ${prepared.unit}`,
    `  Origen     ${(inventory.origins ?? []).join(" + ")}`,
    `  Material   ${request.read_set.length} pieza(s)`,
    `  Digest     ${request.input_digest.slice(0, 12)}…`,
    ...(inventory.environment
      ? [`  Ambiente   ${describeEnvironment(inventory.environment)}`]
      : []),
    ...(inventory.excluded ?? []).map((piece) => `  Fuera      ${piece.name} (${piece.reason})`),
    ...(inventory.exclude_unmatched ?? []).map(
      (name) => `  Sin efecto ${name} (--exclude no encontró ninguna pieza con ese nombre)`,
    ),
    ...(inventory.bundle_warnings ?? []).map(
      (warning) => `  ${warning.code} ${warning.bundle}: ${warning.detail}`,
    ),
    ...(inventory.consumed ?? []).map((file) => `  Consume    ${file.path} (se borra al publicar)`),
  ];
  if (context.detail) lines.push("", request.contract);
  return `${lines.join("\n")}\n`;
}

/**
 * What the environment filter did, said so it cannot be misread.
 *
 * "No record" and "nothing was applied" are different answers and only one of
 * them is a fact about the world, so the line says which one it is — and when
 * the material held no bundle to look at, it says that instead of letting an
 * empty exclusion list pass for a verdict.
 */
function describeEnvironment(filter: EnvironmentFilter): string {
  if (filter.axis === "no-record") {
    return `${filter.name} — el libro de pases no registra ninguna aplicación en este ambiente (no es lo mismo que nada aplicado)`;
  }
  if (filter.scanned === 0) {
    return `${filter.name} — no había bundles en el material: un borrador nunca puede constar aplicado`;
  }
  return `${filter.name} — ${filter.excluded} de ${filter.scanned} bundle(s) quedan fuera por constar aplicados`;
}

type StageScope =
  | { ok: true; selection: ExportSelection }
  | { ok: false; failure: SemanticFailure };

/**
 * What this stage should prepare over: the scope the answer echoes when there
 * is one, the invocation's own flags otherwise.
 */
function resolveStageScope(stage: string, raw: string, args: ParsedArgs): StageScope {
  const flags = selection(args);
  if (stage === "prepare") return { ok: true, selection: flags };

  const echoed = readExportScope(raw);
  if (!echoed.ok) return echoed;
  if (echoed.value === null) return { ok: true, selection: flags };

  const conflicts = conflictingScopeFlags(echoed.value, flags);
  if (conflicts.length > 0) {
    return {
      ok: false,
      failure: {
        code: "EXPORT_SCOPE_CONFLICT",
        message: `${conflicts.join(" y ")} contradice(n) el alcance con el que se preparó (${describeScope(echoed.value)})`,
        action: `quitá los flags de alcance en ${stage}: el sobre ya trae el alcance de la preparación`,
      },
    };
  }
  return { ok: true, selection: echoed.value };
}

function describeScope(scope: ExportScope): string {
  const parts = [
    ...(scope.source === undefined ? [] : [`--source ${scope.source}`]),
    ...(scope.from === undefined ? [] : [`--from ${scope.from}`]),
    ...(scope.exclude ?? []).map((name) => `--exclude ${name}`),
    ...(scope.environment === undefined ? [] : [`--environment ${scope.environment}`]),
    `--date ${scope.date}`,
  ];
  return parts.join(" ");
}

function runValidate(raw: string, prepared: ExportPrepared): CommandResult<ExportData> {
  const result = validateExport(raw, prepared);
  if (!result.ok) return failSemantic(result.failure);
  return { ok: true, data: { stage: "validate", ...result.value }, exitCode: 0 };
}

async function runApply(
  args: ParsedArgs,
  ctx: CliContext,
  raw: string,
  prepared: ExportPrepared,
): Promise<CommandResult<ExportData>> {
  const approval = args.values.get("approval");
  if (approval === undefined) {
    return failSemantic({
      code: "ARGS_INVALID",
      message: "apply exige --approval <digest>: el que devolvió validate",
      ...usageAction(prepared.category, "apply"),
    });
  }
  const result = await applyExport(ctx.fs, ctx.env, ctx.paths, {
    raw,
    prepared,
    approval,
    // Replacing the category's overwritable file is never implicit.
    allowOverwrite: args.flags.has("--overwrite"),
  });
  if (!result.ok) return failSemantic(result.failure);
  // The bundle travels in the hub's commit with every deletion of the act,
  // when git was tracking the deleted file.
  const paths = (await hubCommitPaths(ctx, result.value.written, [], result.value.removed ?? []))
    .map((path) => `--path ${path}`)
    .join(" ");
  return {
    ok: true,
    data: {
      stage: "apply",
      ...result.value,
      next_commit: `aw flow propose-commit --source hub --message "<mensaje>" ${paths}`,
    },
    exitCode: 0,
  };
}

function selection(args: ParsedArgs): ExportSelection {
  // `source` is a MULTI_VALUE flag: `values.get` would silently miss it.
  const source = flagValue(args, "source");
  const date = args.values.get("date");
  const from = args.values.get("from");
  // `--exclude` is repeatable, so ALL its occurrences count: `flagValue` returns
  // the last one and would leave the rest inside the bundle.
  const exclude = (args.valuesMulti.get("exclude") ?? [])
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const environment = args.values.get("environment");
  return {
    ...(source !== undefined ? { source } : {}),
    ...(date !== undefined ? { date } : {}),
    ...(from !== undefined ? { from: from as ExportBase } : {}),
    ...(exclude.length > 0 ? { exclude } : {}),
    ...(environment !== undefined ? { environment } : {}),
  };
}

export const exportScriptsCommand = exportCommand("scripts");

function renderValidatedExport(
  category: ExportCategory,
  data: Extract<ExportData, { stage: "validate" }>,
): string {
  const lines = [
    `export-${category} · propuesta validada — falta tu aprobación`,
    `  Destino    ${data.preview.destination}`,
  ];
  for (const file of data.preview.files) lines.push(`    ${file.path} (${file.bytes} B)`);
  for (const file of data.preview.removes ?? []) {
    lines.push(`  Borra      ${file.path} — consumido, queda en bundle.json con su digest`);
  }
  for (const path of data.preview.replacements ??
    (data.preview.overwrites === null ? [] : [data.preview.overwrites])) {
    lines.push(`  REEMPLAZA  ${path} — exige --overwrite`);
  }
  lines.push(`  Aprobación aw export-${category} apply --approval ${data.approval_digest}`, "");
  return lines.join("\n");
}

/**
 * `check <bundle>`: a published bundle revalidated where it lies. A broken
 * shape is the one outcome that fails; an applied bundle, or a book that cannot
 * say, is answered with where the correction goes instead.
 */
async function runCheck(
  category: ExportCategory,
  args: ParsedArgs,
  ctx: CliContext,
): Promise<CommandResult<ExportData>> {
  if (category !== "scripts") return unknownStage(category);
  const ref = args.rest[1];
  if (ref === undefined || args.rest.length > 2) {
    return failSemantic({
      code: "ARGS_INVALID",
      message: "check recibe un bundle: su número o su ruta",
      ...usageAction("scripts", "check"),
    });
  }
  const result = await checkBundle(ctx.fs, ctx.paths, ref);
  if (!result.ok) return failSemantic(result.failure);
  const check = result.value;
  const action = checkAction(check);
  const data: ExportData = { stage: "check", ...check, ...(action === null ? {} : { action }) };
  if (check.problems.length === 0) return { ok: true, data, exitCode: 0 };
  return {
    ok: false,
    error: {
      code: "EXPORT_BUNDLE_SHAPE_INVALID",
      message: `${check.bundle} no tiene la forma de un bundle: ${check.problems.join("; ")}`,
    },
    data,
    exitCode: 1,
  };
}

/** Where the person goes from what `check` found; null when the bundle is in order. */
function checkAction(check: BundleCheck): string | null {
  if (check.book_unreadable) {
    return `el libro de pases tiene líneas ilegibles y ${check.bundle} cuenta como aplicado, así que bundle.json no se reescribe: publicá la corrección en un bundle nuevo con aw export-scripts prepare, o arreglá el libro y volvé a correr check`;
  }
  if (check.applied_in.length > 0) {
    return `${check.bundle} consta aplicado en ${check.applied_in.join(", ")}: lo que corrió ahí es lo que el bundle decía entonces; publicá la corrección en un bundle nuevo con aw export-scripts prepare`;
  }
  if (check.problems.length > 0) {
    return `corregí esos archivos en su sitio y volvé a correr aw export-scripts check ${check.bundle}`;
  }
  return null;
}

function renderCheck(data: Extract<ExportData, { stage: "check" }>): string {
  const manifest = {
    updated: "actualizado con los digests de sus archivos",
    current: "ya refleja sus archivos",
    kept: "sin cambios",
  }[data.manifest];
  const lines = [
    `export-scripts · check ${data.bundle} (forma ${data.generation === "legacy" ? "34.0.1" : "actual"})`,
    ...data.problems.map((problem) => `  Problema   ${problem}`),
    ...(data.applied_in.length === 0 ? [] : [`  Aplicado   ${data.applied_in.join(", ")}`]),
    ...(data.book_unreadable ? ["  Libro      con líneas ilegibles: cuenta como aplicado"] : []),
    `  bundle.json ${manifest}`,
    ...(data.action === undefined ? [] : [`  Siguiente  ${data.action}`]),
  ];
  return `${lines.join("\n")}\n`;
}
