import {
  type TidyApplied,
  type TidyView,
  applyHubTidy,
  viewHubTidy,
} from "../../application/hub-tidy-service.js";
import type { CommandResult } from "../../domain/types.js";
import { hubCommitPaths } from "../hub-commit-paths.js";
import type { ParsedArgs } from "../parser.js";
import type { CliCommand, HumanRenderContext } from "../registry.js";
import { fail, failSemantic } from "../render.js";
import type { CliContext } from "../types.js";

type HubTidyData =
  | ({ applied: false } & TidyView)
  | ({ applied: true; next_commit: string | null } & TidyView & TidyApplied);

/** The retired stages and what replaced each one. */
const RETIRED_STAGES: ReadonlyMap<string, string> = new Map([
  ["prepare", "aw hub-tidy"],
  ["validate", "aw hub-tidy"],
  ["apply", "aw hub-tidy --apply"],
]);

export const hubTidyCommand: CliCommand<HubTidyData> = {
  name: "hub-tidy",
  flags: {
    // `approval` stays known so `apply --approval` reaches its RENAMED answer.
    known: ["apply", "only", "approval"],
  },
  help: {
    purpose:
      "Put the hub's loose documents in order: number in its own folder what has no number, and move the folders of documents at the hub root into docs/. Without --apply it only shows what it would do.",
    flags: {
      apply: {
        effect:
          "Apply every suggestion under the hub lock, all or nothing, with the links updated.",
      },
      only: {
        value: "<ruta>",
        effect:
          "Limit the view and --apply to the suggestions at or under this hub path; repeatable.",
      },
      approval: {
        value: "<digest>",
        effect: "Retired with the apply stage: never read.",
      },
    },
    output:
      "{applied, moves[] {from, to, kind, number?}, links_updated[], links_stale[], untouched[] {path, reason}}; with --apply also moved[] {from, to}, edited[], next_commit (the hub commit of the moves and the updated links).",
    notes: [
      "The CLI computes every suggestion; nothing is asked of the agent. A document takes the next number of its own folder, in the order of its first commit and, without history, of its name; a spec or a plan keeps its NNN-spec-<slug>.md / NNN-plan-<slug>.md form. A folder at the hub root that is not hidden, not docs/, not a declared source checkout and not ignored by git moves to docs/<name>/. A loose SQL of docs/scripts goes to docs/scripts/pendientes/sueltos/. Nothing changes category.",
      "Links are updated in README.md, AGENTS.md, draft specs, the documents of docs/ and the moved ones; a spec past draft, a plan, a decision note or a script is never edited and its links are listed in links_stale.",
      "The stages prepare, validate and apply --approval are retired and answer RENAMED with their replacement.",
    ],
  },

  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<HubTidyData>> {
    const stage = args.rest[0];
    if (stage !== undefined) {
      const replacement = RETIRED_STAGES.get(stage);
      if (replacement === undefined) {
        return fail("ARGS_INVALID", "uso: aw hub-tidy [--apply] [--only <ruta>]");
      }
      return {
        ok: false,
        error: {
          code: "RENAMED",
          message: `aw hub-tidy ${stage} se retiró; usá ${replacement}`,
          details: { command: `hub-tidy ${stage}`, replacement },
        },
        exitCode: 1,
      };
    }
    const only = (args.valuesMulti.get("only") ?? []).map((path) => path.replace(/\/+$/, ""));
    if (!args.flags.has("--apply")) {
      const view = await viewHubTidy(ctx.fs, ctx.paths, ctx.git, only);
      if (!view.ok) return failSemantic(view.failure);
      return { ok: true, data: { applied: false, ...view.value }, exitCode: 0 };
    }
    const applied = await applyHubTidy(ctx.fs, ctx.paths, ctx.git, only);
    if (!applied.ok) return failSemantic(applied.failure);
    const paths = await hubCommitPaths(ctx, applied.value.edited, applied.value.moved);
    return {
      ok: true,
      data: {
        applied: true,
        ...applied.value,
        next_commit:
          paths.length === 0
            ? null
            : `aw flow propose-commit --source hub --message "<mensaje>" ${paths.map((path) => `--path ${path}`).join(" ")}`,
      },
      exitCode: 0,
    };
  },

  renderHuman(result: CommandResult<HubTidyData>, _context: HumanRenderContext): string {
    const data = result.data;
    if (data === undefined) return "";
    if (data.applied) {
      const lines = [
        `hub-tidy · ${data.moved.length} archivo(s) movido(s), ${data.edited.length} editado(s)`,
      ];
      if (data.next_commit !== null) lines.push(`  Para commitear: ${data.next_commit}`);
      return `${lines.join("\n")}\n`;
    }
    if (data.moves.length === 0 && data.untouched.length === 0) {
      return "hub-tidy · nada que ordenar\n";
    }
    return `${[
      `hub-tidy · ${data.moves.length} sugerencia(s) — nada se escribió`,
      ...data.moves.map((move) => `  Mueve      ${move.from} → ${move.to}`),
      ...data.links_updated.map((link) => `  Enlace     ${link.file}: ${link.from} → ${link.to}`),
      ...data.links_stale.map(
        (link) => `  Sin tocar  ${link.file}: ${link.from} (seguirá apuntando a la ruta vieja)`,
      ),
      ...data.untouched.map((item) => `  Queda      ${item.path} (${item.reason})`),
      ...(data.moves.length > 0 ? ["  Para aplicar: aw hub-tidy --apply"] : []),
    ].join("\n")}\n`;
  },
};
