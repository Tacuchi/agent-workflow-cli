import { join } from "node:path";
import type { CliWarning } from "../../domain/types.js";
import type { FileSystemPort } from "../../ports/file-system.js";
import { textDigest } from "../doc-flow/doc-digest.js";
import { withPlanState } from "../doc-flow/doc-flow-service.js";
import { scanMarkdown } from "../markdown.js";
import { BATCH_EVIDENCE_HEADING, BATCH_EVIDENCE_MAX_LINES } from "../parsers/batch-evidence.js";
import { parseExecutionBatches } from "../parsers/execution-batches.js";
import { parsePhases } from "../parsers/phases.js";
import { parsePlanStatus } from "../parsers/plan-status.js";
import { HUB_MIGRATE_COMMAND } from "../plan-status-contract.js";

/** One validation the batch ran: only its real output credits it. */
export interface BatchValidation {
  command: string;
  passed: boolean;
  /** The command's real output, or its summary line; never a claim about it. */
  output: string;
}

export interface BatchEvidenceInput {
  validated: string;
  failed?: string;
  pending?: string;
  external?: string;
}

export interface PlanRunFailure {
  code: string;
  message: string;
  action: string;
}

export type PlanRunResult<T> =
  | { ok: true; value: T; warnings: CliWarning[] }
  | { ok: false; failure: PlanRunFailure };

export interface BatchClosed {
  plan: string;
  batch: string;
  phases: number[];
  /** Whether its phases became `validada`: only a declared validation's output credits them. */
  validated: boolean;
  /** `false` when the plan was already closed and there was nothing to do. */
  written: boolean;
  /** The plan's state after the call. */
  state: string;
  next_step: string | null;
  digest: string;
}

export interface PlanFinished {
  plan: string;
  /** `done` when it closed; otherwise the state it keeps. */
  state: string;
  /** `false` when phases are pending or the plan was already closed. */
  written: boolean;
  digest: string;
}

/** States after which a plan no longer runs: closing anything in it has nothing to do. */
const CLOSED_PLAN_STATES: ReadonlySet<string> = new Set(["done", "abandoned"]);

/**
 * Closes one batch in the plan as it stands on disk: it flips the batch's
 * boxes, leaves the plan `in-progress` with its rewritten `> Próximo paso:` and
 * writes the batch's evidence group with the commit hash of each source,
 * replacing the one a previous close left. Its phases become `validada` only
 * when a validation's output credits them; without one the rest is written and
 * a warning says so. A validation declared failed refuses; a closed plan is a
 * warning and nothing is written.
 */
export async function closeBatchInPlan(
  fs: FileSystemPort,
  root: string,
  input: {
    plan: string;
    batch: string;
    validations: readonly BatchValidation[];
    evidence: BatchEvidenceInput;
    /** Commit hash per source alias, as the commit returned it. */
    commits: Readonly<Record<string, string>>;
  },
): Promise<PlanRunResult<BatchClosed>> {
  const absolute = join(root, input.plan);
  const credit = creditOf(input.validations);
  if ("failure" in credit) return { ok: false, failure: credit.failure };
  const warnings = [...credit.warnings];
  const text = await fs.readText(absolute);
  const status = parsePlanStatus(text);
  if (status.unmigrated !== null) {
    return refuse(
      "HUB_MIGRATION_REQUIRED",
      "el plan usa el estado del modelo de sesiones",
      `migrá el hub con '${HUB_MIGRATE_COMMAND}'`,
    );
  }
  if (CLOSED_PLAN_STATES.has(status.declared)) {
    warnings.push(closedPlanWarning(status.declared));
    return {
      ok: true,
      value: {
        plan: input.plan,
        batch: input.batch,
        phases: [],
        validated: false,
        written: false,
        state: status.declared,
        next_step: null,
        digest: textDigest(text),
      },
      warnings,
    };
  }
  if (status.declared !== "ready" && status.declared !== "in-progress") {
    warnings.push({
      code: "DOC_FLOW_PLAN_NOT_EXECUTABLE",
      message: `el plan está ${status.declared}: se ejecuta un plan ready o in-progress; el lote se cerró igual`,
      action: "refinalo hasta ready con /w:plan-refine",
    });
  }
  const batches = parseExecutionBatches(text);
  const row = batches.rows.find((entry) => entry.id === input.batch);
  if (row === undefined) {
    return refuse(
      "PLAN_RUN_BATCH_UNKNOWN",
      `el plan no declara el lote ${input.batch}`,
      "usá un lote de '## Execution batches'",
    );
  }
  const phases = parsePhases(text).items.filter((phase) => row.phases.includes(phase.n));
  if (phases.some((phase) => phase.state === "validada")) {
    warnings.push({
      code: "PLAN_RUN_BATCH_CLOSED",
      message: `el lote ${input.batch} ya estaba validado: se volvió a cerrar y su evidencia reemplazó la anterior`,
      action: "seguí con el próximo lote pendiente",
    });
  }
  const long = evidenceLines(input.evidence);
  if (long > BATCH_EVIDENCE_MAX_LINES) {
    warnings.push({
      code: "PLAN_BATCH_EVIDENCE_TOO_LONG",
      message: `la evidencia del lote trae ${long} líneas; el tope es ${BATCH_EVIDENCE_MAX_LINES}: se escribió completa, una línea por etiqueta`,
      action: "la próxima vez resumí cada línea sin pegar logs",
    });
  }
  const group = evidenceGroup(input.batch, input.commits, input.evidence);
  const marked = markPhases(text, new Set(row.phases), credit.credited);
  const next = nextStepOf(marked);
  let written = withPlanState(marked, "in-progress");
  written = withNextStep(written, next);
  written = withEvidence(written, input.batch, group);
  await fs.writeText(absolute, written);
  return {
    ok: true,
    value: {
      plan: input.plan,
      batch: input.batch,
      phases: row.phases,
      validated: credit.credited,
      written: true,
      state: "in-progress",
      next_step: next,
      digest: textDigest(written),
    },
    warnings,
  };
}

/**
 * Closes the plan as it stands once every phase is `validada`: `> Estado:
 * done`, the next step removed, `> Cierre:` dated. A final validation declared
 * failed refuses. Everything else is a warning: no validation declared, a plan
 * not yet `in-progress` (it closes anyway), pending phases (it stays as it is)
 * and a plan already closed (nothing to do).
 */
export async function finishPlan(
  fs: FileSystemPort,
  root: string,
  input: {
    plan: string;
    validations: readonly BatchValidation[];
    date: string;
  },
): Promise<PlanRunResult<PlanFinished>> {
  const absolute = join(root, input.plan);
  const credit = creditOf(input.validations);
  if ("failure" in credit) return { ok: false, failure: credit.failure };
  const warnings = [...credit.warnings];
  const text = await fs.readText(absolute);
  const declared = parsePlanStatus(text).declared;
  const unchanged = (state: string) => ({
    ok: true as const,
    value: { plan: input.plan, state, written: false, digest: textDigest(text) },
    warnings,
  });
  if (CLOSED_PLAN_STATES.has(declared)) {
    warnings.push(closedPlanWarning(declared));
    return unchanged(declared);
  }
  const pending = parsePhases(text).items.filter((phase) => phase.state !== "validada");
  if (pending.length > 0) {
    warnings.push({
      code: "PLAN_RUN_PHASES_PENDING",
      message: `quedan fases sin validar: ${pending.map((phase) => `F${phase.n}`).join(", ")}; el plan no se cerró`,
      action: "cerrá sus lotes con la salida de sus validaciones y volvé a correr finish",
    });
    return unchanged(declared);
  }
  if (declared !== "in-progress") {
    warnings.push({
      code: "PLAN_RUN_STATE_INVALID",
      message: `el plan estaba ${declared}: se cierra un plan in-progress; se cerró igual`,
      action: "revisá que sus lotes se hayan ejecutado de verdad",
    });
  }
  const written = withClosure(withNextStep(withPlanState(text, "done"), null), input.date);
  await fs.writeText(absolute, written);
  return {
    ok: true,
    value: { plan: input.plan, state: "done", written: true, digest: textDigest(written) },
    warnings,
  };
}

/** The warning for a plan that already closed: there is nothing left to write. */
function closedPlanWarning(state: string): CliWarning {
  return {
    code: "PLAN_RUN_STATE_INVALID",
    message: `el plan está ${state}: ya no se ejecuta y no se escribió nada`,
    action: "abrí un plan nuevo para el trabajo que falte",
  };
}

/**
 * What the validations credit. A validation declared failed refuses; one that
 * brings no output, or none at all, credits nothing and is a warning.
 */
function creditOf(
  validations: readonly BatchValidation[],
): { failure: PlanRunFailure } | { credited: boolean; warnings: CliWarning[] } {
  const failed = validations.find((entry) => !entry.passed);
  if (failed !== undefined) {
    return {
      failure: {
        code: "PLAN_RUN_VALIDATION_FAILED",
        message: `'${failed.command}' falló: el lote no se acredita`,
        action: "arreglá la causa y volvé a correr la validación",
      },
    };
  }
  const missing = "sin la salida real de una validación nada pasa a validada";
  if (validations.length === 0) {
    return {
      credited: false,
      warnings: [
        {
          code: "PLAN_RUN_VALIDATION_MISSING",
          message: `no llegó ninguna validación: ${missing}`,
          action: "corré las validaciones y mandá su salida real en validations",
        },
      ],
    };
  }
  const silent = validations.filter((entry) => entry.output.trim() === "");
  return {
    credited: silent.length === 0,
    warnings: silent.map((entry) => ({
      code: "PLAN_RUN_VALIDATION_MISSING",
      message: `'${entry.command}' no trae su salida: ${missing}`,
      action: "mandá la salida real del comando, no una afirmación",
    })),
  };
}

/** Lines the evidence brings, head row included, before each entry is folded to one. */
function evidenceLines(evidence: BatchEvidenceInput): number {
  const entries = [evidence.validated, evidence.failed, evidence.pending, evidence.external];
  return entries.reduce(
    (total, value) => total + (value ?? "").split("\n").filter((line) => line.trim() !== "").length,
    1,
  );
}

function evidenceGroup(
  batch: string,
  commits: Readonly<Record<string, string>>,
  evidence: BatchEvidenceInput,
): string[] {
  const hashes = Object.entries(commits).map(([alias, hash]) => `${alias} ${hash.slice(0, 12)}`);
  const lines = [`- ${batch} · ${hashes.length > 0 ? hashes.join(" · ") : "sin commit"}`];
  const entries: [string, string | undefined][] = [
    ["Validado", evidence.validated],
    ["Fallido", evidence.failed],
    ["Pendiente", evidence.pending],
    ["Externo sin comprobar", evidence.external],
  ];
  for (const [label, value] of entries) {
    const text = value?.replace(/\s+/g, " ").trim();
    if (text) lines.push(`  - ${label}: ${text}`);
  }
  return lines;
}

/** Flips every box of the given phases and, when credited, marks them `validada`. */
function markPhases(text: string, phases: ReadonlySet<number>, credited: boolean): string {
  const { lines, fenced, headings } = scanMarkdown(text);
  const owner = phaseOfLines(lines.length, headings);
  return lines
    .map((line, index) => {
      const phase = owner[index];
      if (fenced[index] || phase === null || phase === undefined || !phases.has(phase)) return line;
      if (/^>\s*Estado\s*:/.test(line)) return credited ? "> Estado: validada" : line;
      return line.replace(/^(\s*[-*]\s*)\[ \]/, "$1[x]");
    })
    .join("\n");
}

/** The `### Fn` phase each line belongs to; heading lines themselves belong to none. */
function phaseOfLines(
  count: number,
  headings: readonly { line: number; level: number; title: string }[],
): (number | null)[] {
  const owner: (number | null)[] = new Array(count).fill(null);
  const ordered = [...headings].sort((a, b) => a.line - b.line);
  for (const [index, heading] of ordered.entries()) {
    const match = heading.level === 3 ? /^F(\d+)\b/.exec(heading.title) : null;
    if (!match?.[1]) continue;
    const end = ordered.slice(index + 1).find((next) => next.level <= 3)?.line ?? count;
    for (let line = heading.line + 1; line < end; line += 1) owner[line] = Number(match[1]);
  }
  return owner;
}

/** The first open task left, as `Tn.m — <text>`, or the final validation. */
function nextStepOf(text: string): string {
  const { lines, fenced, headings } = scanMarkdown(text);
  const tasks = headings.find(
    (heading) => heading.level === 2 && /^tasks$/i.test(heading.title.trim()),
  );
  const end =
    headings.find(
      (heading) => heading.level === 2 && tasks !== undefined && heading.line > tasks.line,
    )?.line ?? lines.length;
  for (let index = (tasks?.line ?? 0) + 1; index < end; index += 1) {
    if (fenced[index]) continue;
    const match = /^\s*[-*]\s*\[ \]\s+(.+)$/.exec(lines[index] ?? "");
    if (match?.[1]) return match[1].replace(/\s*_\([^)]*\)_\s*$/, "").trim();
  }
  return "validación final y cierre del plan";
}

function withNextStep(text: string, next: string | null): string {
  const { lines } = scanMarkdown(text);
  const out = lines.filter((line) => !/^>\s*Pr[oó]ximo paso\s*:/.test(line));
  if (next === null) return out.join("\n");
  const at = out.findIndex((line) => /^>\s*Estado\s*:/.test(line));
  out.splice(at + 1, 0, `> Próximo paso: ${next}`);
  return out.join("\n");
}

function withClosure(text: string, date: string): string {
  const { lines } = scanMarkdown(text);
  const out = lines.filter((line) => !/^>\s*Cierre\s*:/.test(line));
  const at = out.findIndex((line) => /^>\s*Estado\s*:/.test(line));
  out.splice(at + 1, 0, `> Cierre: ${date}`);
  return out.join("\n");
}

/**
 * Writes the batch's group in `## Evidencia de lotes`, creating the section at
 * the end: a group the batch already has is replaced, otherwise it is appended.
 */
function withEvidence(text: string, batch: string, group: readonly string[]): string {
  const { lines, headings } = scanMarkdown(text);
  const heading = headings.find(
    (entry) => entry.level === 2 && entry.title.trim() === BATCH_EVIDENCE_HEADING,
  );
  const out = [...lines];
  if (heading === undefined) {
    while (out.length > 0 && (out.at(-1) ?? "").trim() === "") out.pop();
    return [...out, "", `## ${BATCH_EVIDENCE_HEADING}`, "", ...group, ""].join("\n");
  }
  const next = headings.find((entry) => entry.level <= 2 && entry.line > heading.line);
  const end = next?.line ?? out.length;
  const own = ownGroup(out, heading.line + 1, end, batch);
  if (own !== null) {
    out.splice(own.start, own.end - own.start, ...group);
    return out.join("\n");
  }
  let at = end;
  while (at > heading.line + 1 && (out[at - 1] ?? "").trim() === "") at -= 1;
  out.splice(at, 0, ...group);
  return out.join("\n");
}

/** The lines of the batch's existing group between `from` and `to`: its head row and sub-bullets. */
function ownGroup(
  lines: readonly string[],
  from: number,
  to: number,
  batch: string,
): { start: number; end: number } | null {
  const head = new RegExp(`^-\\s+${batch}\\s*·`);
  const start = lines.findIndex((line, index) => index >= from && index < to && head.test(line));
  if (start < 0) return null;
  let end = start + 1;
  while (end < to && /^\s+-\s/.test(lines[end] ?? "")) end += 1;
  return { start, end };
}

function refuse<T>(code: string, message: string, action: string): PlanRunResult<T> {
  return { ok: false, failure: { code, message, action } };
}
