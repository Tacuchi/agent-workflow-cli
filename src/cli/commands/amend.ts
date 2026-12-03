/**
 * `aw doc amend`: the direct correction of a closed document's wording.
 *
 * A CROSS-CUTTING command, like `doc reseal` and `doc discard`: it opens no
 * AgentWorkflowFlow and creates no session. There is nothing for a run to direct —
 * one act reads, checks, writes and records — and giving it a journey would cost
 * the bundle a document per invocation for a change nobody disagrees about.
 *
 * What it does NOT do is decide that a correction is editorial. The structural
 * guards refuse what moves the contract: a spec's functional digest, or a plan's
 * header, graph, closing clauses and batches. The refinement stays the human's
 * act, and this command never starts one — it only names it when it refuses.
 *
 * Git holds the correction: undoing one is a new commit that reverts it, and
 * listing them is the document's log.
 */

import { type AmendCheck, type Amendment, amendDocument } from "../../application/amend-service.js";
import type { CommandResult } from "../../domain/types.js";
import type { ParsedArgs } from "../parser.js";
import type { CliCommand } from "../registry.js";
import { failSemantic } from "../render.js";
import type { CliContext } from "../types.js";

const USAGE =
  "uso: aw doc amend apply <spec|plan> --de <texto> --a <texto> [--check | --declaracion <motivo>]";

/** What git answers now that no ledger records the corrections. */
const GIT_ROUTES: Readonly<Record<string, { message: string; action: string }>> = {
  revert: {
    message:
      "aw doc amend revert se retiró: una corrección se deshace con un commit nuevo que la revierta",
    action: "git revert <commit de la corrección>",
  },
  list: {
    message:
      "aw doc amend list se retiró: las correcciones de un documento están en su historial de git",
    action: "git log -p -- <documento>",
  },
};

export interface AmendApplyOutput {
  action: "apply";
  status: "applied";
  amendment: Amendment;
  written: string[];
}

export type AmendOutput = AmendApplyOutput | (AmendCheck & { action: "check"; next: string });

function refuse(code: string, message: string, action: string): CommandResult<AmendOutput> {
  return failSemantic<AmendOutput>({ code, message, action });
}

export const amendCommand: CliCommand<AmendOutput> = {
  name: "doc amend",
  flags: {
    known: ["de", "a", "declaracion", "declaration"],
    actions: { apply: { known: ["check"] } },
  },
  help: {
    purpose:
      "Correct the wording of a closed spec or plan in one act, without opening a refinement.",
    flags: {
      de: { value: "<text>", effect: "apply only, required: the exact fragment to replace." },
      a: { value: "<text>", effect: "apply only, required: the replacement text." },
      declaracion: {
        value: "<reason>",
        effect: "apply only: declare that the correction changes no scope, criteria or rules.",
      },
      declaration: { value: "<reason>", effect: "Alias of --declaracion." },
    },
    actions: {
      apply: {
        purpose:
          "Replace one fragment of a closed document, or classify the replacement with --check.",
        args: "<spec|plan>",
        flags: {
          check: {
            effect:
              "Classify the replacement (wording, contract or open) without writing or recording.",
          },
        },
        output:
          "{action: apply, status: applied, amendment {id, document, origin, declaration, from, to, before_digest, after_digest}, written[]}; with --check: {action: check, status: checked, document, line, classification, reason, next, written: []}.",
        notes: [
          "Writing needs the declaration; checking does not. The write runs under the hub lock with the document's digest as compare-and-swap base. What touches the contract (a spec's functional content, a plan's header, phase/task graph, closing clauses or batches) is refused and the refinement is named instead.",
        ],
      },
    },
    notes: [
      "Cross-cutting: it opens no flow and stores no run state.",
      "No ledger records the corrections: undoing one is a new commit that reverts it (git revert), and the document's git log lists them. 'doc amend revert' and 'doc amend list' answer RENAMED with that route.",
    ],
  },

  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<AmendOutput>> {
    const action = args.rest[0];
    const route = action === undefined ? undefined : GIT_ROUTES[action];
    if (route !== undefined) return refuse("RENAMED", route.message, route.action);
    if (action !== "apply") return refuse("INVALID_INPUT", USAGE, USAGE);

    const target = args.rest[1];
    const from = args.values.get("de");
    const to = args.values.get("a");
    const declaration = args.values.get("declaracion") ?? args.values.get("declaration");
    if (target === undefined || from === undefined || to === undefined) {
      return refuse("INVALID_INPUT", USAGE, USAGE);
    }
    const applied = await amendDocument(ctx.fs, ctx.env, ctx.paths, {
      target,
      from,
      to,
      declaration: declaration ?? "",
      check: args.flags.has("--check"),
    });
    if (applied.status === "failed") {
      return refuse(applied.failure.code, applied.failure.message, applied.failure.action);
    }
    if (applied.status === "checked") {
      return { ok: true, data: { ...applied, action: "check", next: applied.action }, exitCode: 0 };
    }
    return {
      ok: true,
      data: {
        action: "apply",
        status: "applied",
        amendment: applied.amendment,
        written: applied.written,
      },
      exitCode: 0,
    };
  },

  renderHuman(result): string {
    if (!result.ok || result.data === undefined) return "";
    const data = result.data;
    if (data.action === "check") {
      return `${data.document}:${data.line} · ${data.classification}\n${data.reason}\nPropuesta: ${data.next}\nSin escrituras ni registro.`;
    }
    return [
      `Corregido ${data.amendment.document} · corrección ${data.amendment.id}`,
      `  de: ${preview(data.amendment.from)}`,
      `   a: ${preview(data.amendment.to)}`,
      `Declaración: ${data.amendment.declaration}`,
      `Escrito: ${data.written.join(", ")}`,
      "Para deshacerlo: un commit nuevo que revierta el de esta corrección (git revert).",
    ].join("\n");
  },
};

/** One line of a fragment, so a long correction stays readable in a terminal. */
function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 96 ? flat : `${flat.slice(0, 93)}…`;
}
