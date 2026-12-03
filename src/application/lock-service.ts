import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { FileSystemPort } from "../ports/file-system.js";
import type { PathsService } from "./paths-service.js";

export interface LockFileContent {
  pid: number;
  ts: string;
  /**
   * Identifies one acquisition by one process.  `pid` and `ts` alone can repeat
   * when a process releases and re-acquires a lock within the same millisecond;
   * a late release must never remove that newer holder.
   */
  token?: string;
}

export interface LockHandle {
  path: string;
  pid: number;
  ts: number;
  release: () => Promise<void>;
}

export interface LockOptions {
  ttlMs?: number;
  pid?: number;
  now?: () => number;
  /**
   * Total budget to WAIT for a lock another holder is actively using before a
   * `LockBusyError`. Absent, it is {@link DEFAULT_LOCK_WAIT_MS}: a hub busy with
   * another command for a few seconds is not a reason to fail this one. An
   * explicit value always wins, `0` included (fail on the spot).
   */
  waitMs?: number;
  /** Poll step while waiting for a busy lock. */
  waitStepMs?: number;
  /** How a wait step passes. Injected so a test spends no real time waiting. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Retained for source compatibility. Releases now always remove their own
   * lock rather than writing the historical empty marker: a marker let two
   * waiters each clear the path after a third had acquired it.
   */
  removeOnRelease?: boolean;
}

export class LockBusyError extends Error {
  /** The code a command that lets this error through answers with. */
  readonly code = "LOCK_BUSY";

  constructor(
    public lockPath: string,
    public holder: LockFileContent,
    /** How long this acquisition waited before giving up. */
    public waitedMs = 0,
  ) {
    super(lockBusyMessage(holder, waitedMs));
    this.name = "LockBusyError";
  }
}

/** Cause and next action of a busy lock, in the words every caller reports. */
function lockBusyMessage(holder: LockFileContent, waitedMs: number): string {
  const waited = waitedMs > 0 ? ` y siguió ocupado tras esperar ${seconds(waitedMs)} s` : "";
  return `el hub está ocupado por otro proceso (pid ${holder.pid} desde ${holder.ts})${waited}; reintentá cuando termine (un candado abandonado vence a los 5 min)`;
}

function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

export const DEFAULT_LOCK_TTL_MS = 5 * 60 * 1000;

/** How long an acquisition waits for a live holder when its caller does not say. */
export const DEFAULT_LOCK_WAIT_MS = 10_000;

const MAX_CLAIM_RETRIES = 3;

const DEFAULT_WAIT_STEP_MS = 15;

/**
 * Serializes the small read/create/cleanup window for callers in this Node
 * process. The filesystem lock remains the inter-process arbiter for live
 * holders; this queue closes the same-process window where multiple async
 * callers observed and cleared the same released marker.
 */
const localLockTails = new Map<string, Promise<void>>();

async function underLocalLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const previous = localLockTails.get(path) ?? Promise.resolve();
  let release: (() => void) | undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  localLockTails.set(path, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release?.();
    if (localLockTails.get(path) === tail) localLockTails.delete(path);
  }
}

type AcquisitionStep =
  | { kind: "acquired" }
  | { kind: "held"; holder: LockFileContent }
  | { kind: "retry"; lastSeen: LockFileContent | null };

async function tryAcquireStep(
  fs: FileSystemPort,
  lockPath: string,
  serialized: string,
  nowMs: number,
  ttlMs: number,
): Promise<AcquisitionStep> {
  return await underLocalLock(lockPath, async () => {
    const result = await fs.writeTextExclusive(lockPath, serialized);
    if (result.created) return { kind: "acquired" };

    const slot = await readSlot(fs, lockPath, nowMs, ttlMs);
    if (slot.held) return { kind: "held", holder: slot.holder };

    // A missing path is already available for a fresh exclusive create. Do not
    // remove it: another process can have acquired it between the failed create
    // and the read. Free legacy/stale contents are cleared while the local queue
    // owns the inspection, then the next loop creates afresh.
    if (slot.present) await fs.remove(lockPath);
    return { kind: "retry", lastSeen: slot.holder };
  });
}

interface LockRequest {
  ttlMs: number;
  pid: number;
  now: () => number;
  ts: number;
  waitMs: number;
  waitStepMs: number;
  sleep: (ms: number) => Promise<void>;
}

function lockRequest(options: LockOptions): LockRequest {
  const now = options.now ?? Date.now;
  return {
    ttlMs: options.ttlMs ?? DEFAULT_LOCK_TTL_MS,
    pid: options.pid ?? process.pid,
    now,
    ts: now(),
    waitMs: options.waitMs ?? DEFAULT_LOCK_WAIT_MS,
    waitStepMs: options.waitStepMs ?? DEFAULT_WAIT_STEP_MS,
    sleep: options.sleep ?? sleep,
  };
}

function serializedLock(request: LockRequest): string {
  return JSON.stringify({
    pid: request.pid,
    ts: new Date(request.ts).toISOString(),
    token: randomUUID(),
  } satisfies LockFileContent);
}

async function waitForLock(
  fs: FileSystemPort,
  lockPath: string,
  serialized: string,
  request: LockRequest,
): Promise<LockHandle> {
  let lastSeen: LockFileContent | null = null;
  // Two budgets, and conflating them breaks either one. `steals` bounds how often
  // a competing claimer may take the slot we just cleared — the fail-fast caller's
  // only bound. The wait budget bounds how long a WAITING caller sits on a holder
  // that is alive and working, and while there is budget left, contention is not a
  // steal: N claimers queueing on one released marker would otherwise burn three
  // attempts each and all report "busy" over a lock nobody holds.
  const wait = { spentMs: 0 };
  let steals = 0;
  while (steals < MAX_CLAIM_RETRIES) {
    const step = await tryAcquireStep(fs, lockPath, serialized, request.now(), request.ttlMs);
    if (step.kind === "acquired") {
      return makeHandle(fs, lockPath, request.pid, request.ts, serialized);
    }

    if (step.kind === "held") {
      if (await keepWaiting(request, wait, request.waitStepMs)) continue;
      throw new LockBusyError(lockPath, step.holder, wait.spentMs);
    }
    if (step.lastSeen !== null) lastSeen = step.lastSeen;

    // Stale, release marker, corrupt or already gone: the local section either
    // cleared the old content or observed an already-free path. Yield before
    // retrying so a just-released in-process holder cannot be starved.
    if (await keepWaiting(request, wait, 0)) continue;
    steals++;
  }

  // Exceeded retries — another claimer kept stealing the slot. Surface as busy.
  throw new LockBusyError(
    lockPath,
    lastSeen ?? { pid: 0, ts: new Date(request.ts).toISOString() },
    wait.spentMs,
  );
}

export async function acquireLock(
  lockPath: string,
  fs: FileSystemPort,
  options: LockOptions = {},
): Promise<LockHandle> {
  const request = lockRequest(options);
  await fs.mkdirp(dirname(lockPath));
  return await waitForLock(fs, lockPath, serializedLock(request), request);
}

/** A live holder, or a slot free for the taking (stale, released, corrupt, gone). */
type Slot =
  | { held: true; holder: LockFileContent }
  | { held: false; holder: LockFileContent | null; present: boolean };

async function readSlot(
  fs: FileSystemPort,
  lockPath: string,
  nowMs: number,
  ttlMs: number,
): Promise<Slot> {
  let raw: string;
  try {
    raw = await fs.readText(lockPath);
  } catch {
    // Removed between the EEXIST and this read: the slot is free again.
    return { held: false, holder: null, present: false };
  }
  const existing = parseLock(raw);
  if (existing !== null && !isExpired(existing, nowMs, ttlMs)) {
    return { held: true, holder: existing };
  }
  return { held: false, holder: existing, present: true };
}

/**
 * Whether there is still wait budget, sleeping `stepMs` before the next attempt.
 *
 * The budget is spent by the steps slept, not read off `now`: `now` dates the
 * lock and may be a fixed clock, and a wait measured against it would never end.
 * `stepMs: 0` still yields to the event loop, which is what lets the in-process
 * holder actually reach its `release()` instead of being starved by a tight
 * retry loop in the same tick, and it still spends a millisecond of budget.
 */
async function keepWaiting(
  request: LockRequest,
  wait: { spentMs: number },
  stepMs: number,
): Promise<boolean> {
  if (wait.spentMs >= request.waitMs) return false;
  await request.sleep(stepMs);
  wait.spentMs += Math.max(stepMs, 1);
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeHandle(
  fs: FileSystemPort,
  lockPath: string,
  pid: number,
  ts: number,
  serialized: string,
): LockHandle {
  let released = false;
  return {
    path: lockPath,
    pid,
    ts,
    release: async () => {
      if (released) return;
      released = true;
      try {
        await underLocalLock(lockPath, async () => {
          let current: string;
          try {
            current = await fs.readText(lockPath);
          } catch {
            return;
          }
          // A stale holder may wake up after a new process acquired the same
          // pathname. It can only release the bytes it created itself.
          if (current === serialized) await fs.remove(lockPath);
        });
      } catch {
        // Best effort: a stale lock can still be recovered after its TTL.
      }
    },
  };
}

/**
 * Acquire the cwd-level lock, run `fn`, release in finally. Centralizes the
 * acquire/try/release pattern of every command that writes the hub.
 *
 * A live holder is waited for (see {@link LockOptions.waitMs}); if it is still
 * there when the wait runs out, returns `{ error }` with its cause and what to
 * do, for the caller to answer `LOCK_BUSY`. Other errors propagate.
 */
export async function withCwdLock<T>(
  fs: FileSystemPort,
  paths: PathsService,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T | { error: string }> {
  let lock: LockHandle;
  try {
    lock = await acquireLock(paths.cwdLockFile(), fs, options);
  } catch (err) {
    if (err instanceof LockBusyError) return { error: err.message };
    throw err;
  }
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}

export function parseLock(raw: string): LockFileContent | null {
  if (raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "pid" in parsed &&
      "ts" in parsed &&
      typeof (parsed as { pid: unknown }).pid === "number" &&
      typeof (parsed as { ts: unknown }).ts === "string"
    ) {
      return parsed as LockFileContent;
    }
    return null;
  } catch {
    return null;
  }
}

export function isExpired(lock: LockFileContent, nowMs: number, ttlMs: number): boolean {
  const lockTime = Date.parse(lock.ts);
  if (Number.isNaN(lockTime)) return true;
  return nowMs - lockTime > ttlMs;
}
