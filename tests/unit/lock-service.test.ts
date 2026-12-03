import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCK_TTL_MS,
  LockBusyError,
  acquireLock,
  isExpired,
  parseLock,
} from "../../src/application/lock-service.js";
import { MemFs } from "../helpers/mem-fs.js";

const LOCK_PATH = "/cwd/.workflow/.lock";

describe("acquireLock — happy path", () => {
  it("claims an empty path, writes JSON {pid, ts}, returns handle", async () => {
    const fs = new MemFs();
    const now = () => 1700000000000;
    const handle = await acquireLock(LOCK_PATH, fs, { pid: 42, now });

    expect(handle.path).toBe(LOCK_PATH);
    expect(handle.pid).toBe(42);
    expect(handle.ts).toBe(1700000000000);

    const raw = fs.writes.get(LOCK_PATH) ?? "";
    const parsed = JSON.parse(raw);
    expect(parsed.pid).toBe(42);
    expect(parsed.ts).toBe(new Date(1700000000000).toISOString());
  });

  it("uses default TTL of 5 minutes when ttlMs not provided", () => {
    expect(DEFAULT_LOCK_TTL_MS).toBe(5 * 60 * 1000);
  });
});

describe("acquireLock — concurrent acquire", () => {
  it("fails with LockBusyError if a fresh lock exists", async () => {
    const fs = new MemFs();
    const now1 = () => 1700000000000;
    await acquireLock(LOCK_PATH, fs, { pid: 100, now: now1 });

    const now2 = () => 1700000010000;
    await expect(acquireLock(LOCK_PATH, fs, { pid: 200, now: now2, waitMs: 0 })).rejects.toThrow(
      LockBusyError,
    );
  });

  it("LockBusyError exposes holder pid and timestamp", async () => {
    const fs = new MemFs();
    await acquireLock(LOCK_PATH, fs, { pid: 100, now: () => 1700000000000 });

    try {
      await acquireLock(LOCK_PATH, fs, { pid: 200, now: () => 1700000010000, waitMs: 0 });
      expect.fail("expected LockBusyError");
    } catch (err) {
      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder.pid).toBe(100);
      expect((err as LockBusyError).holder.ts).toBe(new Date(1700000000000).toISOString());
    }
  });
});

describe("acquireLock — stale lock steal", () => {
  it("steals a lock older than TTL", async () => {
    const fs = new MemFs();
    await acquireLock(LOCK_PATH, fs, { pid: 100, now: () => 1700000000000 });

    const sixMinutesLater = 1700000000000 + 6 * 60 * 1000;
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now: () => sixMinutesLater,
    });

    expect(handle.pid).toBe(200);
    const raw = fs.writes.get(LOCK_PATH) ?? "";
    expect(JSON.parse(raw).pid).toBe(200);
  });

  it("does not steal a lock at exactly TTL boundary", async () => {
    const fs = new MemFs();
    await acquireLock(LOCK_PATH, fs, { pid: 100, now: () => 1700000000000 });

    const exactlyTtl = 1700000000000 + DEFAULT_LOCK_TTL_MS;
    await expect(
      acquireLock(LOCK_PATH, fs, { pid: 200, now: () => exactlyTtl, waitMs: 0 }),
    ).rejects.toThrow(LockBusyError);
  });
});

describe("acquireLock — corrupt lock", () => {
  it("steals lock with malformed JSON", async () => {
    const fs = new MemFs();
    fs.file(LOCK_PATH, "not valid json {");
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now: () => 1700000000000,
    });
    expect(handle.pid).toBe(200);
  });

  it("steals lock with empty content (release marker)", async () => {
    const fs = new MemFs();
    fs.file(LOCK_PATH, "");
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now: () => 1700000000000,
    });
    expect(handle.pid).toBe(200);
  });

  it("steals lock with structurally invalid JSON (missing pid)", async () => {
    const fs = new MemFs();
    fs.file(LOCK_PATH, JSON.stringify({ ts: new Date().toISOString() }));
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now: () => 1700000000000,
    });
    expect(handle.pid).toBe(200);
  });
});

describe("release", () => {
  it("removes its lock, enabling the next exclusive acquire", async () => {
    const fs = new MemFs();
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 100,
      now: () => 1700000000000,
    });
    await handle.release();
    expect(await fs.exists(LOCK_PATH)).toBe(false);

    const next = await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now: () => 1700000010000,
    });
    expect(next.pid).toBe(200);
  });

  it("is idempotent on double release", async () => {
    const fs = new MemFs();
    const handle = await acquireLock(LOCK_PATH, fs, {
      pid: 100,
      now: () => 1700000000000,
    });
    await handle.release();
    await expect(handle.release()).resolves.toBeUndefined();
  });

  it("never removes a newer holder after its own lease was replaced", async () => {
    const fs = new MemFs();
    const now = () => 1700000000000;
    const first = await acquireLock(LOCK_PATH, fs, { pid: 100, now });

    // Model a stale takeover between the old holder's work and its eventual
    // finally block. The token makes an identical pid/timestamp distinguishable.
    await fs.remove(LOCK_PATH);
    const second = await acquireLock(LOCK_PATH, fs, { pid: 100, now });
    await first.release();

    const raw = await fs.readText(LOCK_PATH);
    expect(JSON.parse(raw).token).toBeDefined();
    await second.release();
  });
});

describe("parseLock", () => {
  it("returns null for empty content", () => {
    expect(parseLock("")).toBeNull();
  });
  it("returns null for invalid JSON", () => {
    expect(parseLock("not valid")).toBeNull();
  });
  it("returns null when pid is missing", () => {
    expect(parseLock(JSON.stringify({ ts: "x" }))).toBeNull();
  });
  it("returns null when ts is missing", () => {
    expect(parseLock(JSON.stringify({ pid: 1 }))).toBeNull();
  });
  it("returns content when valid", () => {
    const result = parseLock(JSON.stringify({ pid: 42, ts: "2026-01-01T00:00:00.000Z" }));
    expect(result).toEqual({ pid: 42, ts: "2026-01-01T00:00:00.000Z" });
  });
});

describe("isExpired", () => {
  it("returns false for fresh lock", () => {
    const lock = { pid: 1, ts: new Date(1700000000000).toISOString() };
    expect(isExpired(lock, 1700000000000 + 1000, 5 * 60 * 1000)).toBe(false);
  });
  it("returns true for stale lock", () => {
    const lock = { pid: 1, ts: new Date(1700000000000).toISOString() };
    expect(isExpired(lock, 1700000000000 + 6 * 60 * 1000, 5 * 60 * 1000)).toBe(true);
  });
  it("returns false at exactly TTL", () => {
    const lock = { pid: 1, ts: new Date(1700000000000).toISOString() };
    expect(isExpired(lock, 1700000000000 + 5 * 60 * 1000, 5 * 60 * 1000)).toBe(false);
  });
  it("returns true for unparseable timestamp", () => {
    const lock = { pid: 1, ts: "not-a-date" };
    expect(isExpired(lock, 1700000000000, 5 * 60 * 1000)).toBe(true);
  });
});
