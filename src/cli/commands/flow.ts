import type { CommandResult } from "../../domain/types.js";
import type { ParsedArgs } from "../parser.js";
import type { CliCommand } from "../registry.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";
import {
  type DocumentVerbResult,
  RETIRED_SAVE_FLAGS,
  documentVerb,
  renderDocumentHuman,
} from "./flow-documents.js";
import {
  PLAN_RUN_VERBS,
  type PlanRunVerbResult,
  isPlanRunVerb,
  planRunVerb,
} from "./flow-plan-run.js";

type FlowResult = DocumentVerbResult | PlanRunVerbResult;

const VERBS = ["read", "save", ...PLAN_RUN_VERBS] as const;

/**
 * `aw flow`: every call derives its position from the spec or plan and from
 * git; nothing is kept between turns. The person approves in the conversation
 * and each write is one call.
 */
export const flowCommand: CliCommand<FlowResult> = {
  name: "flow",
  flags: {
    known: ["flow"],
    actions: {
      read: { known: ["doc"] },
      save: { known: ["doc", "slug", "dry-run"], retired: [...RETIRED_SAVE_FLAGS] },
      commit: {
        known: ["source", "checkout", "message", "path"],
        retired: ["approval"],
        repeatable: ["path"],
      },
      "close-batch": { known: ["plan", "batch"], retired: ["read-digest"] },
      finish: { known: ["plan"], retired: ["read-digest"] },
      unit: { known: ["plan", "batch", "quick", "source", "from"] },
    },
  },
  help: {
    purpose:
      "Drive SPEC, PLAN and QUICK without stored state: read where a document stands, save it, commit exact paths and close a batch or the plan in the plan itself, each in one call.",
    flags: {
      flow: {
        value: "<flow>",
        effect: "read/save: spec-new, spec-refine, plan-new, plan-refine; read also plan-exec.",
      },
    },
    notes: [
      "Nothing is kept between calls: each one derives its position from the document's state field, its boxes and git. The person approves in the conversation; no digest travels between calls.",
      "What the command notices and goes on with comes back in warnings (JSON) or under Avisos: (human); the exit code stays 0. --approval and --read-digest, required by the former two-step form, are ignored with a FLAG_IGNORED warning.",
      "aw flow propose-commit was retired: it answers RENAMED and names aw flow commit.",
    ],
    actions: {
      read: {
        purpose:
          "Read where a document flow stands from the document alone. Writes nothing. A state the flow does not expect is a warning and the reading goes on: DOC_FLOW_SPEC_NOT_READY (plan-new), DOC_FLOW_SPEC_CLOSED (spec-refine, plan-new), DOC_FLOW_PLAN_NOT_REFINABLE (plan-refine), DOC_FLOW_PLAN_NOT_EXECUTABLE (plan-exec).",
        flags: {
          doc: {
            value: "<path>",
            effect: "Hub-relative spec or plan the flow reads; spec-new takes none.",
          },
        },
        output: "{flow, doc, state, next, destination, unsorted_docs? {count, next}, warnings?}.",
      },
      save: {
        purpose:
          "Save a document flow's result from stdin in one call, writing only the flow's document; --dry-run shows what it would write and writes nothing.",
        flags: {
          doc: { value: "<path>", effect: "The document read; plan-new reads its spec." },
          slug: { value: "<slug>", effect: "Slug of the new document (spec-new, plan-new)." },
          "dry-run": { effect: "Return the sealed bytes and their target without writing." },
        },
        output:
          "Written {status: written, flow, path, digest, state, warnings?}; with --dry-run {status: dry-run, flow, target, content, content_digest, state, warnings?}.",
        notes: [
          "The CLI seals the state: spec-new draft, spec-refine ready-for-plan, plan-new and plan-refine ready (draft while Open questions remain). New documents take the next correlative of their folder by exclusive creation.",
          "Plan grammar problems (DOC_FLOW_PLAN_GRAMMAR) and a plan-new from a spec not ready-for-plan (DOC_FLOW_SPEC_NOT_READY) are warnings: the document is written. 'aw plan lint' lists the full grammar.",
        ],
      },
      commit: {
        purpose:
          "Commit exact paths of one source in one call, once the person approved them in the conversation. Every path must exist and carry uncommitted changes; nothing else is staged.",
        flags: {
          source: { value: "<alias>", effect: "Source alias, or hub." },
          checkout: {
            value: "<path>",
            effect:
              "A worktree of the source to commit in instead of its declared path, for this call only; refused for hub.",
          },
          message: { value: "<text>", effect: "Commit message; several lines are accepted." },
          path: {
            value: "<path>",
            effect: "Path relative to the checkout (to the hub for hub) to commit; repeatable.",
          },
        },
        output: "{source, checkout, branch, hash, message, paths[], warnings?}.",
        notes: [
          "QUICK and plan-exec commit the same way: git is QUICK's only record.",
          "COMMIT_PATH_MISSING: a path does not exist. COMMIT_PATH_UNCHANGED: a path has nothing to commit. CHECKOUT_MISSING: the chosen checkout does not exist. CHECKOUT_NOT_OF_SOURCE: it is not in 'git worktree list' of the source. None of them commits anything, and none falls back to the declared path.",
          "In the hub, a path outside docs/ (DELIVERABLE_OUTSIDE_DOCS) or a removal of a spec, a plan or a hub file (DELIVERABLE_REMOVAL) is a warning: the commit carries it.",
          "A hub nested in a bigger repository takes hub-relative paths; a path carrying the repository prefix is refused with HUB_PATH_PREFIXED.",
        ],
      },
      "close-batch": {
        purpose:
          "Close one batch in the plan as it stands, boxes marked by hand included: boxes, phase states, next step and the evidence lines with the commit hashes.",
        flags: {
          plan: { value: "<path>", effect: "Hub-relative plan." },
          batch: { value: "<Bn>", effect: "The batch of ## Execution batches." },
        },
        output: "{plan, batch, phases[], validated, written, state, next_step, digest, warnings?}.",
        notes: [
          "stdin: {validations [{command, passed, output}], evidence {validated, failed?, pending?, external?}, commits {alias: hash}}.",
          "Only a validation's real output credits the phases: with none, or one without output, the rest is written, the phases stay as they were (validated: false) and PLAN_RUN_VALIDATION_MISSING comes as a warning. A validation declared passed: false refuses with PLAN_RUN_VALIDATION_FAILED and writes nothing.",
          "Evidence over five lines is written whole, one line per label, with PLAN_BATCH_EVIDENCE_TOO_LONG as a warning; a draft plan is closed with DOC_FLOW_PLAN_NOT_EXECUTABLE as a warning.",
          "A batch already validated is closed again with PLAN_RUN_BATCH_CLOSED as a warning, and its new evidence group replaces the old one. A plan done or abandoned writes nothing: PLAN_RUN_STATE_INVALID as a warning, written: false.",
        ],
      },
      finish: {
        purpose:
          "Close the plan as it stands after its final validation, once every phase is validada: > Estado: done, the next step removed and > Cierre: dated.",
        flags: {
          plan: { value: "<path>", effect: "Hub-relative plan." },
        },
        output: "{plan, state, written, digest, warnings?}.",
        notes: [
          "stdin: {validations [{command, passed, output}]}. A validation declared passed: false refuses with PLAN_RUN_VALIDATION_FAILED; none declared is a PLAN_RUN_VALIDATION_MISSING warning and the plan closes.",
          "Warnings, never refusals: phases not yet validada (PLAN_RUN_PHASES_PENDING) leave the plan as it is, written: false; a plan not yet in-progress (PLAN_RUN_STATE_INVALID) closes anyway; a plan done or abandoned (PLAN_RUN_STATE_INVALID) writes nothing.",
        ],
      },
      unit: {
        purpose:
          "Create, or find again, the isolation unit of one batch of one plan, or of one QUICK, in one source: a worktree on branch aw/<hub>/plan-<PPP>-<bn> or aw/<hub>/quick-<slug>, with no upstream.",
        flags: {
          plan: { value: "<PPP>", effect: "Plan number; goes with --batch." },
          batch: { value: "<Bn>", effect: "Batch of the plan." },
          quick: {
            value: "<slug>",
            effect: "A QUICK's kebab-case slug, instead of --plan/--batch.",
          },
          source: { value: "<alias>", effect: "Source the unit edits." },
          from: {
            value: "<ref>",
            effect:
              "Base of a new unit: a local branch or a fetched remote ref; default the source's main branch. UNIT_BASE_MISSING when git does not know it.",
          },
        },
        output: "{created, base, unit {alias, plan, batch | quick, branch, path}}.",
        notes: [
          "Named by plan and batch, or by the QUICK's slug, so after a crash git alone finds the unit again; a unit found again keeps its base (base: null).",
          "Commit in it with 'aw flow commit', passing the unit's path as --checkout.",
        ],
      },
    },
  },

  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<FlowResult>> {
    const head = args.rest[0];
    if (head === "read" || head === "save") return documentVerb(head, args, ctx);
    if (isPlanRunVerb(head)) return planRunVerb(head, args, ctx);
    const usage = `uso: aw flow ${VERBS.join(" | ")}`;
    return failSemantic({ code: "ARGS_INVALID", message: usage, action: usage });
  },

  renderHuman(result: CommandResult<FlowResult>): string {
    if (result.data === undefined) return "";
    return renderDocumentHuman(result.data) ?? `${JSON.stringify(result.data, null, 2)}\n`;
  },
};
