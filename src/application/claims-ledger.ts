/**
 * The durable trace of a reservation's whole life — and the only place it lives.
 *
 * A claim used to leave exactly one artifact: the marker file itself. That made
 * the reservation visible while it existed and completely unaccountable once it
 * did not. Nothing recorded who had claimed a correlative, why it went away, or
 * whether it had ever been published — so a released number was
 * indistinguishable from one that never existed, and a recovery had no evidence
 * to stand on.
 *
 * This ledger is append-only and lives under `.workflow/`, deliberately OUTSIDE
 * `docs/`: the corpus is for documents somebody published, and a reservation's
 * history is not one. Putting it in `docs/` would make the trace itself look like
 * a spec or a plan, which is the confusion the whole change exists to end.
 *
 * It answers three different questions with one file, which is why there is one
 * file and not three:
 *   - **what happened** — the audit trail, still readable after the session's
 *     folder is gone, because a session is deleted and its history should not be;
 *   - **which correlatives came back** — a number released and never published is
 *     eligible again, and only this record knows the difference;
 *   - **what may no longer be published** — a revocation is a durable fence, and
 *     a fence that lives in memory is not one.
 *
 * Append-only is load-bearing for the third: a record that can be rewritten is a
 * fence somebody can lift, and the revocation has to be irrevocable to be worth
 * anything.
 */

import { join } from "node:path";
import { reservationOwnerOf } from "../domain/reservation.js";
import { checkSafeRelativePath } from "../domain/safe-path.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { withCwdLock } from "./lock-service.js";
import type { PathsService } from "./paths-service.js";

/** Read only by the migration of session-model hubs, which still hold it. */
const LEDGER_FILE = "claims.jsonl";
const LEDGER_VERSION = 1;
const CLAIM_EVENTS = new Set<ClaimEventKind>([
  "claimed",
  "published",
  "released",
  "revoked",
  "transfer-intent",
  "transfer-confirmed",
  "transfer-cancelled",
]);

/**
 * What happened to a claim.
 *
 * `published` and `released` are both terminal and they are NOT the same fact:
 * a published correlative is spent forever, a released one is eligible again.
 * Collapsing them would either lose numbers or hand out a number that is holding
 * a document.
 */
type ClaimEventKind =
  | "claimed"
  | "published"
  | "released"
  | "revoked"
  | "transfer-intent"
  | "transfer-confirmed"
  | "transfer-cancelled";

export interface ClaimTransfer {
  id: string;
  marker: string;
  number: string;
  from: string;
  to: string;
}

/**
 * What makes two records the same slot.
 *
 * The owner is part of the identity, not a detail of it: two sessions may claim
 * the same NAME in the same category, and they are different reservations. This
 * is also the granularity a revocation is scoped to — the claim, never the
 * session, so revoking one leaves the owner's other reservations alone.
 */
export interface ClaimIdentity {
  /** The `docs/<category>` the slot lives in — `plans`, `specs`, … */
  category: string;
  correlative: string;
  /** The rest of the filename after `<NNN>-`. */
  name: string;
  /** The session folder that owns it. */
  owner: string;
}

export interface ClaimEvent {
  version: number;
  /** ISO instant, so the order of two records on one claim is readable. */
  at: string;
  event: ClaimEventKind;
  claim: ClaimIdentity;
  /** Present on the three write-ahead transfer events; immutable once appended. */
  transfer?: ClaimTransfer;
  /** Why — recorded for every event a reader would otherwise have to guess about. */
  cause?: string;
}

/** The identity as one comparable string. Order is fixed so it is stable. */
export function claimKey(claim: ClaimIdentity): string {
  return `${claim.category}/${claim.correlative}-${claim.name}@${claim.owner}`;
}

export function ledgerPath(paths: PathsService): string {
  return join(paths.cwdRoot(), LEDGER_FILE);
}

/**
 * Add one record. Append-only by construction: there is no update and no delete.
 *
 * Two callers, two different guarantees, and the difference is worth stating
 * rather than glossing:
 *
 * - the **claim** appends inside the hub lock that mints the slot, so the
 *   reservation and its record cannot separate;
 * - the **release** at session close does NOT hold that lock — the close's
 *   reservation sweep is deliberately outside it and non-fatal — so its record
 *   is ordered by `O_APPEND` alone.
 *
 * That is sufficient here only because a record is one short line: `O_APPEND`
 * makes a single small write atomic, so two processes appending cannot interleave
 * halves of a record. It would stop being sufficient the day a record grew past a
 * pipe buffer, which is the reason a record is one line and not a pretty-printed
 * object.
 */
export async function appendClaimEvent(
  fs: FileSystemPort,
  paths: PathsService,
  event: Omit<ClaimEvent, "version">,
): Promise<void> {
  const record: ClaimEvent = { version: LEDGER_VERSION, ...event };
  await fs.appendText(ledgerPath(paths), `${JSON.stringify(record)}\n`);
}

interface LedgerRead {
  events: ClaimEvent[];
  /**
   * Lines that did not parse, kept as a COUNT rather than dropped silently.
   *
   * A ledger nobody can fully read is not an empty ledger, and the difference
   * decides whether a recovery may proceed: reporting "no revocation found" from
   * a file with unreadable lines would lift a fence by accident.
   */
  unreadable: number;
}

/** Every record, oldest first. A missing ledger reads as empty, never as an error. */
export async function readClaimEvents(
  fs: FileSystemPort,
  paths: PathsService,
  options: { lockHeld?: boolean; skipRenumberRecovery?: boolean } = {},
): Promise<LedgerRead> {
  if (!options.skipRenumberRecovery) {
    try {
      const { recoverRenumberJournal } = await import("./hub-migrate/apply.js");
      await recoverRenumberJournal(fs, paths, options.lockHeld === true);
    } catch {
      const raw = await readClaimEventsRaw(fs, paths);
      return { ...raw, unreadable: raw.unreadable + 1 };
    }
  }
  const read = await readClaimEventsRaw(fs, paths);
  if (pendingClaimTransfers(read.events).length === 0) return read;
  const settled = () => settleClaimTransfers(fs, paths);
  if (options.lockHeld) return settled();
  const result = await withCwdLock(fs, paths, settled, { waitMs: 2000 });
  if ("error" in result) {
    // No claim is reported as settled until its terminal row is durable.
    return { ...read, unreadable: read.unreadable + 1 };
  }
  return result;
}

/** Raw reader for a caller already holding the hub lock. */
export async function readClaimEventsRaw(
  fs: FileSystemPort,
  paths: PathsService,
): Promise<LedgerRead> {
  const path = ledgerPath(paths);
  if (!(await fs.exists(path))) return { events: [], unreadable: 0 };
  const raw = await fs.readText(path);
  const events: ClaimEvent[] = [];
  let unreadable = 0;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const parsed = parseEvent(trimmed);
    if (parsed === null) unreadable += 1;
    else events.push(parsed);
  }
  return { events, unreadable };
}

export function pendingClaimTransfers(events: readonly ClaimEvent[]): ClaimEvent[] {
  const pending = new Map<string, ClaimEvent>();
  for (const event of events) {
    const id = event.transfer?.id;
    if (!id) continue;
    if (event.event === "transfer-intent") pending.set(id, event);
    if (event.event === "transfer-confirmed" || event.event === "transfer-cancelled")
      pending.delete(id);
  }
  return [...pending.values()];
}

function parseEvent(line: string): ClaimEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<ClaimEvent>;
  const claim = candidate.claim;
  if (
    candidate.version !== LEDGER_VERSION ||
    typeof candidate.at !== "string" ||
    typeof candidate.event !== "string" ||
    !CLAIM_EVENTS.has(candidate.event as ClaimEventKind) ||
    typeof claim !== "object" ||
    claim === null ||
    typeof claim.category !== "string" ||
    typeof claim.correlative !== "string" ||
    typeof claim.name !== "string" ||
    typeof claim.owner !== "string"
  ) {
    return null;
  }
  if (
    (candidate.event === "transfer-intent" ||
      candidate.event === "transfer-confirmed" ||
      candidate.event === "transfer-cancelled") &&
    (typeof candidate.transfer?.id !== "string" ||
      typeof candidate.transfer.marker !== "string" ||
      typeof candidate.transfer.number !== "string" ||
      typeof candidate.transfer.from !== "string" ||
      typeof candidate.transfer.to !== "string" ||
      candidate.transfer.number !== claim.correlative ||
      candidate.transfer.from !== claim.owner)
  )
    return null;
  return value as ClaimEvent;
}

/** A slot's identity without its owner: what a file on disk can be matched by. */
interface SlotIdentity {
  category: string;
  correlative: string;
  name: string;
}

function sameSlot(claim: ClaimIdentity, slot: SlotIdentity): boolean {
  return (
    claim.category === slot.category &&
    claim.correlative === slot.correlative &&
    claim.name === slot.name
  );
}

/**
 * The owner whose claim on this slot is still open, or `null`.
 *
 * Lets a file that is no longer its own intact marker — emptied by an editor, a
 * `> file`, a checkout — still be attributed to the session that reserved it.
 * Without this the same file reads as ownerless, and freeing it would give the
 * correlative back with no fence for the owner that is still holding it.
 */
export function openOwnerOfSlot(
  events: readonly ClaimEvent[],
  slot: SlotIdentity,
): ClaimIdentity | null {
  let open: ClaimIdentity | null = null;
  for (const event of events) {
    if (!sameSlot(event.claim, slot)) continue;
    if (event.event === "claimed") open = event.claim;
    else if (event.event === "transfer-confirmed" && event.transfer)
      open = { ...event.claim, owner: event.transfer.to };
    else if (
      (event.event === "published" || event.event === "released" || event.event === "revoked") &&
      open?.owner === event.claim.owner
    )
      open = null;
  }
  return open;
}

async function settleClaimTransfers(fs: FileSystemPort, paths: PathsService): Promise<LedgerRead> {
  const current = await readClaimEventsRaw(fs, paths);
  for (const intent of pendingClaimTransfers(current.events)) {
    if (!(await settleClaimTransfer(fs, paths, intent))) {
      return { ...current, unreadable: current.unreadable + 1 };
    }
  }
  return readClaimEventsRaw(fs, paths);
}

async function settleClaimTransfer(
  fs: FileSystemPort,
  paths: PathsService,
  intent: ClaimEvent,
): Promise<boolean> {
  const transfer = intent.transfer;
  if (!transfer) return true;
  const safe = checkSafeRelativePath(transfer.marker);
  if (!safe.ok || !safe.path.startsWith("docs/")) {
    return false;
  }
  const path = join(paths.hubDir(), safe.path);
  if (!(await fs.exists(path))) return false;
  const owner = reservationOwnerOf(await fs.readText(path));
  if (owner !== transfer.from && owner !== transfer.to) {
    return false;
  }
  await appendClaimEvent(fs, paths, {
    at: new Date().toISOString(),
    event: owner === transfer.to ? "transfer-confirmed" : "transfer-cancelled",
    claim: intent.claim,
    transfer,
    cause: owner === transfer.to ? "marcador ya transferido" : "marcador aún del dueño anterior",
  });
  return true;
}
