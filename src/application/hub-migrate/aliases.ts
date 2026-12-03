/**
 * The reserved source alias 29.0.0 renamed (`workspace` → `hub`), rewritten
 * only where it still runs: open plans.
 *
 * A closed plan is history and stays byte for byte as it was. An open plan
 * that kept `workspace` would stop passing `aw plan lint`.
 */

import { join, relative } from "node:path";
import { DEFAULT_CORE_DOCS_CANON } from "../../domain/docs-canon.js";
import type { FileSystemPort } from "../../ports/file-system.js";
import { parsePlanStatus } from "../parsers/plan-status.js";
import { sourceDeclarationLines } from "../source-boundary-policy.js";

const HUB_ALIAS = "hub";
const LEGACY_WORD = /(?<![\w-])workspace(?![\w-])/g;
// Same tolerance as the reader (source-boundary-policy): case, spacing around `:`.
const SOURCES_LINE = /^(\s*>\s*Fuentes\s*:)(.*)$/i;
const TASK_MARK = /(_\(\s*fuentes\s*:)([^)]*)(\)_)/gi;

export interface AliasLine {
  /** 1-based line number in the file as it is today. */
  line: number;
  before: string;
  after: string;
}

export interface PlanAliasRewrite {
  /** Absolute path of the open plan. */
  path: string;
  lines: AliasLine[];
  /** The exact bytes the file will hold. */
  text: string;
}

/** The same line with the legacy alias renamed inside its source declarations only. */
function rewriteAliasLine(raw: string): string {
  // A CRLF plan keeps its `\r`: `.` never matches it, so it is set aside first.
  const eol = raw.endsWith("\r") ? "\r" : "";
  const line = eol ? raw.slice(0, -1) : raw;
  const declared = SOURCES_LINE.exec(line);
  const head = declared
    ? `${declared[1]}${(declared[2] ?? "").replace(LEGACY_WORD, HUB_ALIAS)}`
    : line;
  const rewritten = head.replace(
    TASK_MARK,
    (_match, open: string, list: string, close: string) =>
      `${open}${list.replace(LEGACY_WORD, HUB_ALIAS)}${close}`,
  );
  return `${rewritten}${eol}`;
}

/** What an open plan needs, or `null` when it is closed or already says `hub`. */
export function planAliasRewrite(path: string, text: string): PlanAliasRewrite | null {
  if (parsePlanStatus(text).declared !== "open") return null;
  const lines = text.split("\n");
  const changed: AliasLine[] = [];
  for (const index of sourceDeclarationLines(text)) {
    const before = lines[index] ?? "";
    const after = rewriteAliasLine(before);
    if (after === before) continue;
    changed.push({ line: index + 1, before, after });
    lines[index] = after;
  }
  return changed.length === 0 ? null : { path, lines: changed, text: lines.join("\n") };
}

/** Every open plan of the hub whose source declarations still name `workspace`. */
export async function planAliasRewrites(
  fs: FileSystemPort,
  hub: string,
): Promise<PlanAliasRewrite[]> {
  const dir = join(hub, DEFAULT_CORE_DOCS_CANON.plan);
  if (!(await fs.exists(dir))) return [];
  const rewrites: PlanAliasRewrite[] = [];
  for (const entry of await fs.list(dir)) {
    if (entry.type !== "file" || !entry.name.endsWith(".md")) continue;
    const rewrite = planAliasRewrite(entry.path, await fs.readText(entry.path));
    if (rewrite !== null) rewrites.push(rewrite);
  }
  return rewrites;
}

/** `file:line` of each rewritten declaration, relative to the hub, for the preview. */
export function aliasLocations(hub: string, rewrites: readonly PlanAliasRewrite[]): string[] {
  return rewrites.flatMap((rewrite) =>
    rewrite.lines.map((line) => `${relative(hub, rewrite.path)}:${line.line}`),
  );
}
