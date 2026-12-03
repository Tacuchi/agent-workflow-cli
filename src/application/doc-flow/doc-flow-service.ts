import { join } from "node:path";
import { DEFAULT_CORE_DOCS_CANON } from "../../domain/docs-canon.js";
import { withSpecBaseline } from "../../domain/lineage.js";
import type { CliWarning } from "../../domain/types.js";
import type { FileSystemPort } from "../../ports/file-system.js";
import { parseMdSectionBilingual, scanMarkdown } from "../markdown.js";
import { readHubBlock } from "../parsers/hub-block.js";
import { type PlanStateValue, parsePlanStatus } from "../parsers/plan-status.js";
import type { PathsService } from "../paths-service.js";
import { resolveHubRootFrom } from "../paths-service.js";
import { planGrammarAtPublication } from "../plan-lint-service.js";
import { HUB_MIGRATE_COMMAND, validatePlanStatusContract } from "../plan-status-contract.js";
import { textDigest } from "./doc-digest.js";
import { publishNumbered } from "./numbering.js";

/** The four flows whose only durable effect is their own document. */
export const DOCUMENT_FLOWS = ["spec-new", "spec-refine", "plan-new", "plan-refine"] as const;

export type DocumentFlow = (typeof DOCUMENT_FLOWS)[number];

export function isDocumentFlow(value: string | undefined): value is DocumentFlow {
  return (DOCUMENT_FLOWS as readonly string[]).includes(value ?? "");
}

export interface DocFlowFailure {
  code: string;
  message: string;
  action: string;
}

/** A success carries the warnings of what the flow noticed and went on with. */
export type DocFlowResult<T> =
  | { ok: true; value: T; warnings: CliWarning[] }
  | { ok: false; failure: DocFlowFailure };

/** Where a document flow stands, derived on every call from the document alone. */
export interface DocFlowReading {
  flow: DocumentFlow | "plan-exec";
  /** Hub-relative document the flow reads (the spec for plan-new), `null` for spec-new. */
  doc: string | null;
  /** The document's own state field, as the position of the flow. */
  state: string | null;
  /** What the flow does next, in one line. */
  next: string;
  /** The folder a new document is published into, when the flow creates one. */
  destination: string | null;
}

export interface DocFlowSaveDryRun {
  status: "dry-run";
  flow: DocumentFlow;
  /** Where it would write; a new document shows its number as `NNN` until it is written. */
  target: string;
  /** The bytes it would write, with the state sealed by the CLI. */
  content: string;
  content_digest: string;
  state: string;
}

export interface DocFlowSaveApplied {
  status: "written";
  flow: DocumentFlow;
  path: string;
  digest: string;
  state: string;
}

interface Located {
  root: string;
  specDir: string;
  planDir: string;
}

async function locate(fs: FileSystemPort, paths: PathsService): Promise<DocFlowResult<Located>> {
  const root = await resolveHubRootFrom(fs, paths);
  return ok({ root, specDir: DEFAULT_CORE_DOCS_CANON.spec, planDir: DEFAULT_CORE_DOCS_CANON.plan });
}

/**
 * Reads where a document flow stands from the document's own state field.
 * A state the flow expects but the document has not reached yet is a warning:
 * the reading is still returned. Writes nothing.
 */
export async function readDocFlow(
  fs: FileSystemPort,
  paths: PathsService,
  input: { flow: DocumentFlow | "plan-exec"; doc?: string },
): Promise<DocFlowResult<DocFlowReading>> {
  const located = await locate(fs, paths);
  if (!located.ok) return located;
  const { root, specDir, planDir } = located.value;
  if (input.flow === "spec-new") {
    return ok({
      flow: input.flow,
      doc: null,
      state: null,
      next: "redactá la spec y guardala con 'aw flow save --flow spec-new --slug <slug>'",
      destination: specDir,
    });
  }
  if (input.doc === undefined) {
    return refuse(
      "DOC_FLOW_DOC_REQUIRED",
      `--flow ${input.flow} lee un documento y no llegó --doc`,
      `pasá --doc <ruta bajo ${input.flow.startsWith("spec") || input.flow === "plan-new" ? specDir : planDir}/>`,
    );
  }
  const absolute = join(root, input.doc);
  if (!(await fs.exists(absolute))) {
    return refuse("DOC_FLOW_DOC_ABSENT", `'${input.doc}' no existe`, "verificá la ruta");
  }
  const position = positionOf(input.flow, await fs.readText(absolute));
  if (!position.ok) return position;
  return ok(
    {
      flow: input.flow,
      doc: input.doc,
      state: position.value.state,
      next: position.value.next,
      destination: input.flow === "plan-new" ? planDir : null,
    },
    position.warnings,
  );
}

function positionOf(
  flow: Exclude<DocumentFlow, "spec-new"> | "plan-exec",
  text: string,
): DocFlowResult<{ state: string; next: string }> {
  if (flow === "plan-exec") return execPositionOf(text);
  if (flow === "spec-refine" || flow === "plan-new") return specPositionOf(flow, text);
  const status = parsePlanStatus(text);
  const refinable =
    status.declared === "draft" || status.declared === "ready" || status.declared === "absent";
  return ok(
    {
      state: status.declared === "absent" ? "draft" : status.declared,
      next: "reformá el plan y guardalo con 'aw flow save --flow plan-refine --doc <plan>'",
    },
    status.unmigrated !== null
      ? [unmigratedState(status.declared)]
      : refinable
        ? []
        : [
            {
              code: "DOC_FLOW_PLAN_NOT_REFINABLE",
              message: `el plan está ${status.declared}: plan-refine reforma un plan draft o ready`,
              action: "un plan en ejecución sigue con /w:plan-exec; uno cerrado, con un plan nuevo",
            },
          ],
  );
}

/** Where a spec flow stands; a closed spec is a warning and the reading goes on. */
function specPositionOf(
  flow: "spec-refine" | "plan-new",
  text: string,
): DocFlowResult<{ state: string; next: string }> {
  const status = specStatusOf(text);
  const closed = status === "abandoned" || status === "superseded";
  const warnings: CliWarning[] = closed
    ? [
        {
          code: "DOC_FLOW_SPEC_CLOSED",
          message: `la spec está ${status}: no se refina ni se planifica`,
          action: "elegí una spec vigente, o seguí si la persona lo decidió",
        },
      ]
    : flow === "plan-new"
      ? specReadiness(status)
      : [];
  return ok(
    {
      state: status,
      next:
        flow === "plan-new"
          ? "redactá el plan y guardalo con 'aw flow save --flow plan-new --doc <spec> --slug <slug>'"
          : "cerrá los huecos de la spec y guardala con 'aw flow save --flow spec-refine --doc <spec>'",
    },
    warnings,
  );
}

/** Where an execution stands: the plan's state and its own re-entry point. */
function execPositionOf(text: string): DocFlowResult<{ state: string; next: string }> {
  const status = parsePlanStatus(text);
  const executable = status.declared === "ready" || status.declared === "in-progress";
  return ok(
    {
      state: status.declared,
      next:
        status.next_step !== null
          ? `próximo paso ${status.next_step.text}`
          : "abrí el primer lote pendiente de '## Execution batches'",
    },
    status.unmigrated !== null
      ? [unmigratedState(status.declared)]
      : executable
        ? []
        : [
            {
              code: "DOC_FLOW_PLAN_NOT_EXECUTABLE",
              message: `el plan está ${status.declared}: se ejecuta un plan ready o in-progress`,
              action: "refinalo hasta ready con /w:plan-refine",
            },
          ],
  );
}

/** A plan still declaring a session-model state: read as it is, with the command that normalizes it. */
export function unmigratedState(declared: string): CliWarning {
  return {
    code: "PLAN_STATE_UNMIGRATED",
    message: `el plan declara un estado del modelo de sesiones ('${declared}')`,
    action: `normalizalo con '${HUB_MIGRATE_COMMAND}', o escribí el estado a mano en '> Estado:'`,
  };
}

/** The warning a plan-new owes when its spec has not reached ready-for-plan. */
function specReadiness(status: string): CliWarning[] {
  if (status === "ready-for-plan") return [];
  return [
    {
      code: "DOC_FLOW_SPEC_NOT_READY",
      message: `la spec está ${status}: plan-new parte de una spec ready-for-plan`,
      action: "refinala con /w:spec-refine, o seguí si la persona lo decidió",
    },
  ];
}

/**
 * Saves a document flow's result in one call: the CLI seals the state and
 * writes only the flow's document. With `dry_run` it returns what it would
 * write and writes nothing. Plan grammar and a spec not yet ready are warnings.
 */
export async function saveDocFlow(
  fs: FileSystemPort,
  paths: PathsService,
  input: {
    flow: DocumentFlow;
    doc?: string;
    slug?: string;
    content: string;
    dry_run?: boolean;
  },
): Promise<DocFlowResult<DocFlowSaveDryRun | DocFlowSaveApplied>> {
  const located = await locate(fs, paths);
  if (!located.ok) return located;
  const { root, specDir, planDir } = located.value;
  const shape = checkSaveShape(input);
  if (shape !== null) return { ok: false, failure: shape };
  const read = input.doc === undefined ? null : join(root, input.doc);
  if (read !== null && !(await fs.exists(read))) {
    return refuse("DOC_FLOW_DOC_ABSENT", `'${input.doc}' no existe`, "verificá la ruta");
  }
  const creates = input.flow === "spec-new" || input.flow === "plan-new";
  const sealed = await sealContent(fs, paths, { root, specDir }, input.flow, input.content);
  const warnings =
    input.flow === "plan-new" && read !== null
      ? [...specReadiness(specStatusOf(await fs.readText(read))), ...sealed.warnings]
      : sealed.warnings;
  const kind = input.flow.startsWith("spec") ? "spec" : "plan";
  const dir = kind === "spec" ? specDir : planDir;
  const { content, state } = sealed;
  if (input.dry_run === true) {
    const target = creates ? `${dir}/NNN-${kind}-${input.slug}.md` : (input.doc as string);
    const content_digest = textDigest(content);
    return ok(
      { status: "dry-run", flow: input.flow, target, content, content_digest, state },
      warnings,
    );
  }
  if (!creates) {
    await fs.writeText(join(root, input.doc as string), content);
    const path = input.doc as string;
    return ok(
      { status: "written", flow: input.flow, path, digest: textDigest(content), state },
      warnings,
    );
  }
  const published = await publishNumbered(fs, join(root, dir), kind, input.slug as string, (n) =>
    numbered(content, n),
  );
  return ok(
    {
      status: "written",
      flow: input.flow,
      path: `${dir}/${published.path.split("/").at(-1)}`,
      digest: textDigest(numbered(content, published.number)),
      state,
    },
    warnings,
  );
}

/** What a save needs before anything is read: the slug of a new document, the read one's path. */
function checkSaveShape(input: {
  flow: DocumentFlow;
  doc?: string;
  slug?: string;
}): DocFlowFailure | null {
  const creates = input.flow === "spec-new" || input.flow === "plan-new";
  if (creates && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug ?? "")) {
    return {
      code: "DOC_FLOW_SLUG_INVALID",
      message: `--flow ${input.flow} publica un documento nuevo y necesita --slug en kebab-case`,
      action: "pasá --slug <slug>",
    };
  }
  if (input.flow !== "spec-new" && input.doc === undefined) {
    return {
      code: "DOC_FLOW_DOC_REQUIRED",
      message: "falta --doc",
      action: "pasá la ruta que leíste",
    };
  }
  return null;
}

/**
 * The CLI seals the state the flow promises; the author never writes it. What
 * the plan grammar finds is returned as warnings next to the sealed bytes.
 */
async function sealContent(
  fs: FileSystemPort,
  paths: PathsService,
  { root, specDir }: { root: string; specDir: string },
  flow: DocumentFlow,
  content: string,
): Promise<{ content: string; state: string; warnings: CliWarning[] }> {
  if (flow === "spec-new" || flow === "spec-refine") {
    const state = flow === "spec-new" ? "draft" : "ready-for-plan";
    return { content: withSpecStatus(content, state), state, warnings: [] };
  }
  const state: PlanStateValue = hasOpenQuestions(content) ? "draft" : "ready";
  let text = withPlanState(content, state);
  const block = await readHubBlock(fs, root, paths.blockMarkers()).catch(() => null);
  const declared = block === null ? null : block.fuentes.map((source) => source.alias);
  const grammar = await planGrammarAtPublication(fs, root, text, declared, specDir, paths);
  const failures = [...grammar.failures, ...validatePlanStatusContract(text)];
  if (grammar.seal.status === "sealed") text = withSpecBaseline(text, grammar.seal.baseline);
  const warnings =
    failures.length === 0
      ? []
      : [
          {
            code: "DOC_FLOW_PLAN_GRAMMAR",
            message: failures.map((failure) => `${failure.code}: ${failure.message}`).join(" · "),
            action: "corregí el plan y volvé a guardarlo; 'aw plan lint' lista la gramática entera",
          },
        ];
  return { content: text, state, warnings };
}

function numbered(content: string, number: string): string {
  const lines = content.split("\n");
  const title = lines.findIndex((line) => /^#\s/.test(line));
  if (title >= 0) lines[title] = (lines[title] ?? "").replace(/\b(NNN|PPP)\b/, number);
  return lines.join("\n");
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

export function specStatusOf(text: string): string {
  const match = FRONTMATTER.exec(text);
  const line = (match?.[1] ?? "").split(/\r?\n/).find((entry) => /^status\s*:/.test(entry));
  return line?.split(":")[1]?.trim() || "draft";
}

function withSpecStatus(content: string, status: string): string {
  const match = FRONTMATTER.exec(content);
  if (match === null) return `---\nstatus: ${status}\n---\n\n${content}`;
  const lines = (match[1] ?? "").split(/\r?\n/);
  const at = lines.findIndex((line) => /^status\s*:/.test(line));
  if (at >= 0) lines[at] = `status: ${status}`;
  else lines.push(`status: ${status}`);
  return `---\n${lines.join("\n")}\n---${match[2] ?? "\n"}${content.slice(match[0].length)}`;
}

/** Writes `> Estado: <state>` under the title, replacing the one there or adding it. */
export function withPlanState(content: string, state: string): string {
  const scanned = scanMarkdown(content);
  const [title, ...rest] = scanned.headings;
  const end = (title?.level === 1 ? rest[0] : title)?.line ?? scanned.lines.length;
  const lines = [...scanned.lines];
  const at = lines.findIndex(
    (line, index) => index < end && !scanned.fenced[index] && /^>\s*Estado\s*:/.test(line),
  );
  if (at >= 0) {
    lines[at] = `> Estado: ${state}`;
    return lines.join("\n");
  }
  const start = title?.level === 1 ? title.line + 1 : 0;
  let last = -1;
  for (let index = start; index < end; index += 1) {
    if (/^>/.test(lines[index] ?? "")) last = index;
  }
  if (last >= 0) lines.splice(last + 1, 0, `> Estado: ${state}`);
  else lines.splice(start, 0, "", `> Estado: ${state}`);
  return lines.join("\n");
}

function hasOpenQuestions(content: string): boolean {
  const section = parseMdSectionBilingual(content, "Open questions") ?? "";
  return /^\s*[-*]\s+\S/m.test(section) && !/^\s*[-*]\s+(ninguna|none)\b/im.test(section);
}

function ok<T>(value: T, warnings: CliWarning[] = []): DocFlowResult<T> {
  return { ok: true, value, warnings };
}

function refuse<T>(code: string, message: string, action: string): DocFlowResult<T> {
  return { ok: false, failure: { code, message, action } };
}
