/**
 * The record a publication leaves in the hub, with no flow to leave it.
 *
 * `export-*` and `persist` write into `docs/` outside any directed run. What
 * they published is kept here so a number published and later deleted is never
 * handed out again: the disk alone cannot tell a deleted document from a number
 * that never existed.
 *
 * One JSON line per published path in `.<ns>/publications.jsonl`, next to the
 * release-pass ledger. Append-only, because what it records is that something
 * was published on a day — a fact a later publication does not undo.
 */

import { basename, join, posix } from "node:path";
import { leadingCorrelative } from "../domain/correlative.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { localDateIso } from "./dates.js";
import type { PathsService } from "./paths-service.js";

const LEDGER_FILE = "publications.jsonl";
const LEDGER_VERSION = 1;

/** The hub's publications ledger. */
export function publicationsLedgerFile(paths: PathsService): string {
  return join(paths.cwdRoot(), LEDGER_FILE);
}

/** The ledger as the hub's commits name it: relative to the hub, with `/`. */
export function publicationsLedgerHubPath(paths: PathsService): string {
  return posix.relative(
    paths.hubDir().split("\\").join("/"),
    publicationsLedgerFile(paths).split("\\").join("/"),
  );
}

export interface PublicationRow {
  /** Path inside the hub, as the publication wrote it. */
  document: string;
  date: string;
  /** The command that published it: `persist`, `export-manuals`, … */
  command: string;
}

/** Numbers already published in this destination, including deleted artifacts. */
export async function publishedCorrelatives(
  fs: FileSystemPort,
  ledgerFile: string,
  directory: string,
): Promise<Set<string>> {
  const result = new Set<string>();
  const prefix = `${directory.replace(/\\/g, "/").replace(/\/$/, "")}/`;
  for (const row of await readPublications(fs, ledgerFile)) {
    const path = row.document.replace(/\\/g, "/");
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length).split("/")[0];
    const number = leadingCorrelative(basename(name ?? ""));
    if (number !== null) result.add(number);
  }
  return result;
}

/** Every readable row, oldest first. A missing ledger reads as empty. */
export async function readPublications(
  fs: FileSystemPort,
  ledgerFile: string,
): Promise<PublicationRow[]> {
  if (!(await fs.exists(ledgerFile))) return [];
  const rows: PublicationRow[] = [];
  for (const line of (await fs.readText(ledgerFile)).split("\n")) {
    const row = parseRow(line.trim());
    if (row !== null) rows.push(row);
  }
  return rows;
}

export function publicationRows(
  written: readonly string[],
  command: string,
  now: Date = new Date(),
): PublicationRow[] {
  const date = localDateIso(now);
  return written.map((document) => ({ document, date, command }));
}

/**
 * Add the rows that are not there yet, in one append.
 *
 * Idempotent on the whole row: re-applying the same publication the same day
 * adds nothing, while publishing the same document again another day is a new
 * fact and gets its own line.
 */
export async function appendPublications(
  fs: FileSystemPort,
  ledgerFile: string,
  rows: readonly PublicationRow[],
): Promise<{ appended: string[] }> {
  if (rows.length === 0) return { appended: [] };
  const present = new Set((await readPublications(fs, ledgerFile)).map(keyOf));
  const missing: PublicationRow[] = [];
  for (const row of rows) {
    if (present.has(keyOf(row))) continue;
    present.add(keyOf(row));
    missing.push(row);
  }
  if (missing.length === 0) return { appended: [] };
  await fs.appendText(ledgerFile, missing.map((row) => `${render(row)}\n`).join(""));
  return { appended: missing.map((row) => row.document) };
}

/**
 * The rows of the `## Publicaciones` table a session-model `HISTORY.md` kept.
 *
 * Read only by the migration that retires that file, so the guarantee it held
 * survives in the ledger that replaces it.
 */
export function publicationsFromHistory(text: string): PublicationRow[] {
  const section = text.split("## Publicaciones")[1]?.split(/\n## /)[0] ?? "";
  const rows: PublicationRow[] = [];
  for (const line of section.split("\n")) {
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    const [document, date, command] = cells;
    if (cells.length !== 3 || document === undefined || date === undefined) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || command === undefined) continue;
    rows.push({ document: document.replace(/\\/g, "/"), date, command });
  }
  return rows;
}

function keyOf(row: PublicationRow): string {
  return `${row.document}\u0000${row.date}\u0000${row.command}`;
}

function render(row: PublicationRow): string {
  return JSON.stringify({ version: LEDGER_VERSION, ...row });
}

function parseRow(line: string): PublicationRow | null {
  if (line.length === 0) return null;
  try {
    const value = JSON.parse(line) as Partial<PublicationRow>;
    if (
      typeof value.document !== "string" ||
      typeof value.date !== "string" ||
      typeof value.command !== "string"
    ) {
      return null;
    }
    return { document: value.document, date: value.date, command: value.command };
  } catch {
    return null;
  }
}
