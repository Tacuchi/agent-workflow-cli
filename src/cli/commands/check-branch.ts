import { runCheckBranch } from "../../application/check-branch-service.js";
import { unsortedNotice } from "../../application/unsorted-docs-service.js";
import type { CommandResult } from "../../domain/types.js";
import { type ParsedArgs, flagValue } from "../parser.js";
import type { CliCommand } from "../registry.js";
import type { CliContext } from "../types.js";

export const checkBranchCommand: CliCommand = {
  name: "check-branch",
  flags: { known: ["source", "path", "file", "strict"] },
  help: {
    purpose:
      "Check that a source is on its expected working branch, or that a file falls in this flow's isolation unit.",
    flags: {
      source: { value: "<alias>", effect: "Source to check." },
      path: { value: "<path>", effect: "Source path, or a path inside it, to check." },
      file: { value: "<path>", effect: "File about to be edited; resolves its source and unit." },
      strict: { effect: "Exit 2 when the branch or unit does not match." },
    },
    output:
      "{match, reason?, alias?, path?, current_branch?, expected_work_branch?, expected_origin?, main_branch?, session_code?, work_branch?, document?, dirty?, changed_files[]?, is_repo?, error?, actual_unit?, expected_unit?, remedy?, sources[]?, unsorted_docs? {count, next}}.",
    exit_codes: { "2": "With --strict, match is false." },
    notes: [
      "Read-only.",
      "Without --source, --path or --file it checks every declared source: sources[] holds one verdict per alias and match is true only if all match; with no source declared, match is false with reason no_sources_declared.",
    ],
  },
  async execute(args: ParsedArgs, ctx: CliContext): Promise<CommandResult> {
    const alias = flagValue(args, "source");
    // `path` is multi-value in the parser (multiroot) → read it via flagValue.
    const pathArg = flagValue(args, "path");
    const fileArg = args.values.get("file");
    const strict = args.flags.has("--strict");

    const input: Parameters<typeof runCheckBranch>[4] = {};
    if (alias !== undefined) input.alias = alias;
    if (pathArg !== undefined) input.pathArg = pathArg;
    if (fileArg !== undefined) input.fileArg = fileArg;

    const data = await runCheckBranch(ctx.fs, ctx.env, ctx.git, ctx.paths, input);
    const exit: 0 | 1 | 2 = strict && data.match === false ? 2 : 0;
    // A notice, never a verdict: it does not touch match nor the exit code.
    return {
      ok: true,
      data: { ...data, ...(await unsortedNotice(ctx.fs, ctx.paths, ctx.git)) },
      exitCode: exit,
    };
  },
};
