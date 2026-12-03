import {
  type DocFlowReading,
  type DocFlowSaveApplied,
  type DocFlowSaveDryRun,
  type DocumentFlow,
  isDocumentFlow,
  readDocFlow,
  saveDocFlow,
} from "../../application/doc-flow/doc-flow-service.js";
import { unsortedNotice } from "../../application/unsorted-docs-service.js";
import type { CommandResult } from "../../domain/types.js";
import { readRequiredStdin } from "../context-id.js";
import type { ParsedArgs } from "../parser.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";
import { ignoredFlagWarnings, withWarnings } from "../warnings.js";

export type DocumentVerbResult = DocFlowReading | DocFlowSaveDryRun | DocFlowSaveApplied;

/** Flags an earlier two-step save required; still accepted, ignored with a warning. */
export const RETIRED_SAVE_FLAGS = ["read-digest", "approval"] as const;

/** `aw flow read` / `aw flow save`: the document flows, without stored state. */
export async function documentVerb(
  verb: "read" | "save",
  args: ParsedArgs,
  ctx: CliContext,
  stdin: () => Promise<string> = () => readRequiredStdin(),
): Promise<CommandResult<DocumentVerbResult>> {
  const flow = args.values.get("flow");
  const doc = args.values.get("doc");
  if (verb === "read" && (flow === "plan-exec" || isDocumentFlow(flow))) {
    return readVerb(ctx, flow, doc);
  }
  if (!isDocumentFlow(flow)) {
    return fail(
      "ARGS_INVALID",
      `aw flow ${verb} necesita --flow spec-new | spec-refine | plan-new | plan-refine`,
      `uso: aw flow ${verb} --flow <flow> [--doc <ruta>]`,
    );
  }
  const content = await stdin();
  if (content.trim() === "") {
    return fail(
      "ARGS_INVALID",
      "aw flow save lee el documento completo por stdin y llegó vacío",
      "pasá el Markdown por stdin",
    );
  }
  const slug = args.values.get("slug");
  const saved = await saveDocFlow(ctx.fs, ctx.paths, {
    flow,
    content,
    dry_run: args.flags.has("--dry-run"),
    ...(doc !== undefined ? { doc } : {}),
    ...(slug !== undefined ? { slug } : {}),
  });
  const ignored = ignoredFlagWarnings(args, RETIRED_SAVE_FLAGS);
  return saved.ok
    ? withWarnings({ ok: true, data: saved.value, exitCode: 0 }, [...ignored, ...saved.warnings])
    : withWarnings(fail(saved.failure.code, saved.failure.message, saved.failure.action), ignored);
}

async function readVerb(
  ctx: CliContext,
  flow: DocumentFlow | "plan-exec",
  doc: string | undefined,
): Promise<CommandResult<DocumentVerbResult>> {
  const read = await readDocFlow(ctx.fs, ctx.paths, {
    flow,
    ...(doc !== undefined ? { doc } : {}),
  });
  if (!read.ok) return fail(read.failure.code, read.failure.message, read.failure.action);
  const unsorted = await unsortedNotice(ctx.fs, ctx.paths, ctx.git);
  return withWarnings(
    { ok: true, data: { ...read.value, ...unsorted }, exitCode: 0 },
    read.warnings,
  );
}

function fail<T>(code: string, message: string, action: string): CommandResult<T> {
  return failSemantic<T>({ code, message, action });
}

/** Human projection of a document verb's result, `null` for anything else. */
export function renderDocumentHuman(data: object): string | null {
  if ("destination" in data && "next" in data) {
    const read = data as DocFlowReading;
    const unsorted = (data as { unsorted_docs?: { count: number; next: string } }).unsorted_docs;
    const notice =
      unsorted === undefined
        ? ""
        : `documentos sin ordenar: ${unsorted.count} → ${unsorted.next} (ofrecelo una vez en este flujo)\n`;
    return `${read.flow} · ${read.doc ?? "documento nuevo"} · estado ${read.state ?? "—"}\n${read.next}\n${notice}`;
  }
  if ("status" in data && (data as DocFlowSaveDryRun).status === "dry-run") {
    const dry = data as DocFlowSaveDryRun;
    return `sin escribir: ${dry.target} quedaría así (estado ${dry.state})\n\n${dry.content.trimEnd()}\n`;
  }
  const run = renderPlanRunHuman(data);
  if (run !== null) return run;
  if ("status" in data && (data as DocFlowSaveApplied).status === "written") {
    const written = data as DocFlowSaveApplied;
    return `escrito ${written.path} (estado ${written.state})\n`;
  }
  return null;
}

function renderPlanRunHuman(data: object): string | null {
  const value = data as Record<string, unknown>;
  if ("hash" in value) {
    return `commit ${String(value.hash)} en ${String(value.checkout)} (${(value.paths as unknown[]).length} ruta(s))\n`;
  }
  if ("batch" in value && "next_step" in value) {
    if (value.written === false) return `lote ${String(value.batch)}: nada escrito\n`;
    const validated = value.validated === true ? "validado" : "sin validar";
    return `lote ${String(value.batch)} cerrado (${validated}) · próximo paso ${String(value.next_step)}\n`;
  }
  if ("written" in value && "plan" in value) {
    const note = value.written === true ? "" : " (nada escrito)";
    return `plan ${String(value.plan)} ${String(value.state)}${note}\n`;
  }
  return null;
}
