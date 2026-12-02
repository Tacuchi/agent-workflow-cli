import {
  type TidyApplied,
  type TidyValidation,
  applyHubTidy,
  prepareHubTidy,
  validateHubTidy,
} from "../../application/hub-tidy-service.js";
import type { SemanticRequest } from "../../application/semantic-operation/protocol.js";
import type { CommandResult } from "../../domain/types.js";
import { readRequiredStdin } from "../context-id.js";
import type { ParsedArgs } from "../parser.js";
import type { CliCommand, HumanRenderContext } from "../registry.js";
import { fail, failSemantic } from "../render.js";
import type { CliContext } from "../types.js";

type HubTidyData =
  | { stage: "prepare"; request: SemanticRequest }
  | ({ stage: "validate" } & TidyValidation)
  | ({ stage: "apply"; next_commit: string | null } & TidyApplied);

export const hubTidyCommand: CliCommand<HubTidyData> = {
  name: "hub-tidy",
  flags: {
    known: ["approval"],
    actions: { prepare: { known: [] }, validate: { known: [] }, apply: { known: [] } },
  },
  help: {
    purpose:
      "Put the hub's loose documents in order: each one into its category with the next number, its links updated, all or nothing.",
    flags: {
      approval: {
        value: "<digest>",
        effect: "apply only, required: the approval_digest validate returned.",
      },
    },
    actions: {
      prepare: {
        purpose:
          "List every unsorted document with its digest and first commit; SQL comes with its destination already set.",
        output:
          "{stage: prepare, request {operation, input_digest, contract, inventory {items[], categories[]}, allowed_destinations[], sealed}}. Read-only.",
      },
      validate: {
        purpose:
          "Check the category and slug the agent chose per document and show every move, without writing.",
        output:
          "{stage: validate, preview {moves[] {from, to, kind, number?, category?, reason?}, links_updated[], links_stale[], untouched[]}, approval_digest}. Writes nothing.",
      },
      apply: {
        purpose: "Move and relink exactly what validate showed, or nothing.",
        output:
          "{stage: apply, moved[] {from, to}, edited[], next_commit (the hub commit of the moves and the updated links)}.",
      },
    },
    notes: [
      "Numbers follow the first commit of each document and skip every number the publications ledger already holds. Links are updated in README.md, AGENTS.md, draft specs, research, reports, manuals, diagrams and the moved documents; a spec past draft, a plan or a decision note is never edited and its links are listed in links_stale. A loose SQL goes to the archivo/ of the bundle that registers it with the same bytes, else to docs/scripts/pendientes/sueltos/.",
    ],
  },

  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult<HubTidyData>> {
    const stage = args.rest[0];
    if (stage !== "prepare" && stage !== "validate" && stage !== "apply") {
      return fail(
        "ARGS_INVALID",
        "uso: aw hub-tidy prepare | validate | apply --approval <digest>",
      );
    }
    const prepared = await prepareHubTidy(ctx.fs, ctx.paths, ctx.git);
    if (!prepared.ok) return failSemantic(prepared.failure);
    if (stage === "prepare") {
      return { ok: true, data: { stage, request: prepared.value.request }, exitCode: 0 };
    }
    const raw = await readRequiredStdin();
    if (stage === "validate") {
      const validated = await validateHubTidy(ctx.fs, ctx.paths, raw, prepared.value);
      if (!validated.ok) return failSemantic(validated.failure);
      return { ok: true, data: { stage, ...validated.value }, exitCode: 0 };
    }
    const approval = args.values.get("approval");
    if (approval === undefined) {
      return fail(
        "ARGS_INVALID",
        "apply exige --approval <digest>: el que devolvió validate y aprobó el usuario",
      );
    }
    const applied = await applyHubTidy(ctx.fs, ctx.paths, {
      raw,
      prepared: prepared.value,
      approval,
    });
    if (!applied.ok) return failSemantic(applied.failure);
    const paths = await commitPaths(ctx, applied.value);
    return {
      ok: true,
      data: {
        stage,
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
    if (data.stage === "prepare") {
      const items = (data.request.inventory as { items: Array<{ path: string; expected: string }> })
        .items;
      if (items.length === 0) return "hub-tidy · nada que ordenar\n";
      return `${[
        `hub-tidy · ${items.length} documento(s) sin ordenar`,
        ...items.map((item) => `  ${item.path}  → ${item.expected}`),
      ].join("\n")}\n`;
    }
    if (data.stage === "validate") {
      const { preview } = data;
      return `${[
        "hub-tidy · vista previa — falta tu aprobación",
        ...preview.moves.map(
          (move) =>
            `  Mueve      ${move.from} → ${move.to}${move.reason ? ` (${move.reason})` : ""}`,
        ),
        ...preview.links_updated.map(
          (link) => `  Enlace     ${link.file}: ${link.from} → ${link.to}`,
        ),
        ...preview.links_stale.map(
          (link) => `  Sin tocar  ${link.file}: ${link.from} (seguirá apuntando a la ruta vieja)`,
        ),
        ...preview.untouched.map((path) => `  Queda      ${path}`),
        `  Aprobación aw hub-tidy apply --approval ${data.approval_digest}`,
      ].join("\n")}\n`;
    }
    const lines = [
      `hub-tidy · ${data.moved.length} archivo(s) movido(s), ${data.edited.length} editado(s)`,
    ];
    if (data.next_commit !== null) lines.push(`  Para commitear: ${data.next_commit}`);
    return `${lines.join("\n")}\n`;
  },
};

/** What the hub commit carries: destinations, edited documents and the sources git tracked. */
async function commitPaths(ctx: CliContext, applied: TidyApplied): Promise<string[]> {
  const written = [...applied.moved.map((move) => move.to), ...applied.edited];
  if (applied.moved.length === 0) return written;
  try {
    const root = ctx.paths.hubDir();
    const prefix = (await ctx.git.repoPrefix(root)) ?? "";
    const dirty = new Set((await ctx.git.dirtyPaths(root)).map((entry) => entry.path));
    return [
      ...written,
      ...applied.moved.map((move) => move.from).filter((path) => dirty.has(`${prefix}${path}`)),
    ];
  } catch {
    return written;
  }
}
