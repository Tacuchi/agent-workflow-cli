import { redactSensitiveText } from "../domain/redaction.js";
import type { CliWarning, CommandResult } from "../domain/types.js";
import type { ParsedArgs } from "./parser.js";

/**
 * Adds warnings to a result without touching its outcome or exit code. An
 * empty list leaves the result as it was, so callers can pass whatever they
 * collected.
 */
export function withWarnings<T>(
  result: CommandResult<T>,
  warnings: readonly CliWarning[],
): CommandResult<T> {
  if (warnings.length === 0) return result;
  return { ...result, warnings: [...(result.warnings ?? []), ...warnings] };
}

/**
 * One warning per flag a caller still passes although the command no longer
 * reads it: the act goes on as if it had not been passed.
 */
export function ignoredFlagWarnings(args: ParsedArgs, names: readonly string[]): CliWarning[] {
  return names
    .filter((name) => args.values.has(name) || args.flags.has(`--${name}`))
    .map((name) => ({
      code: "FLAG_IGNORED",
      message: `--${name} ya no hace falta: el comando actúa en una sola llamada y lo ignoró`,
      action: `quitá --${name} de la invocación`,
    }));
}

/** The warnings block of the human output, or `""` when there are none. */
export function renderHumanWarnings(warnings: readonly CliWarning[] | undefined): string {
  if (warnings === undefined || warnings.length === 0) return "";
  const lines = ["Avisos:"];
  for (const warning of warnings) {
    lines.push(`- ${warning.code}: ${redactSensitiveText(warning.message)}`);
    if (warning.action !== undefined)
      lines.push(`  Acción: ${redactSensitiveText(warning.action)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Warnings as the JSON payload carries them, with sensitive text redacted. */
export function redactWarnings(warnings: readonly CliWarning[]): CliWarning[] {
  return warnings.map((warning) => ({
    code: warning.code,
    message: redactSensitiveText(warning.message),
    ...(warning.action === undefined ? {} : { action: redactSensitiveText(warning.action) }),
  }));
}
