import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCK_WAIT_MS,
  LockBusyError,
  type LockHandle,
  acquireLock,
  withCwdLock,
} from "../../src/application/lock-service.js";
import type { PathsService } from "../../src/application/paths-service.js";
import { MemFs } from "../helpers/mem-fs.js";

const LOCK_PATH = "/cwd/.workflow/.lock";
const now = () => 1700000000000;

/** A wait that spends no real time, and lets the test act between steps. */
function fakeSleep(onStep: (step: number) => Promise<void> | void = () => {}) {
  const slept: number[] = [];
  const sleep = async (ms: number) => {
    slept.push(ms);
    await onStep(slept.length);
  };
  return { slept, sleep };
}

async function heldByAnother(fs: MemFs): Promise<LockHandle> {
  return await acquireLock(LOCK_PATH, fs, { pid: 100, now });
}

describe("el candado espera un tiempo acotado antes de responder ocupado", () => {
  it("sin waitMs espera la espera por defecto y luego responde LOCK_BUSY con causa y acción", async () => {
    const fs = new MemFs();
    await heldByAnother(fs);
    const { slept, sleep } = fakeSleep();

    const error = await acquireLock(LOCK_PATH, fs, { pid: 200, now, sleep }).catch((e) => e);

    expect(DEFAULT_LOCK_WAIT_MS).toBe(10_000);
    expect(error).toBeInstanceOf(LockBusyError);
    const busy = error as LockBusyError;
    expect(busy.code).toBe("LOCK_BUSY");
    expect(busy.waitedMs).toBeGreaterThanOrEqual(DEFAULT_LOCK_WAIT_MS);
    expect(slept.reduce((total, ms) => total + ms, 0)).toBe(busy.waitedMs);
    expect(busy.message).toContain("pid 100");
    expect(busy.message).toContain("tras esperar 10 s");
    expect(busy.message).toContain("reintentá cuando termine");
  });

  it("adquiere en cuanto el otro proceso libera, antes de vencer la espera", async () => {
    const fs = new MemFs();
    const other = await heldByAnother(fs);
    const { slept, sleep } = fakeSleep(async (step) => {
      if (step === 3) await other.release();
    });

    const handle = await acquireLock(LOCK_PATH, fs, { pid: 200, now, sleep });

    expect(handle.pid).toBe(200);
    expect(slept).toHaveLength(3);
    expect(JSON.parse(await fs.readText(LOCK_PATH)).pid).toBe(200);
  });

  it("un waitMs explícito manda: 0 falla en el acto y uno corto vence antes", async () => {
    const fs = new MemFs();
    await heldByAnother(fs);
    const immediate = fakeSleep();
    await expect(
      acquireLock(LOCK_PATH, fs, { pid: 200, now, waitMs: 0, sleep: immediate.sleep }),
    ).rejects.toThrow(LockBusyError);
    expect(immediate.slept).toEqual([]);

    const short = fakeSleep();
    const error = (await acquireLock(LOCK_PATH, fs, {
      pid: 200,
      now,
      waitMs: 45,
      waitStepMs: 15,
      sleep: short.sleep,
    }).catch((e) => e)) as LockBusyError;
    expect(error.waitedMs).toBe(45);
    expect(short.slept).toEqual([15, 15, 15]);
  });

  it("withCwdLock espera, y al vencer devuelve la causa para responder LOCK_BUSY", async () => {
    const fs = new MemFs();
    await heldByAnother(fs);
    const paths = { cwdLockFile: () => LOCK_PATH } as PathsService;
    let ran = false;

    const busy = await withCwdLock(
      fs,
      paths,
      async () => {
        ran = true;
      },
      { waitMs: 30, now },
    );

    expect(ran).toBe(false);
    expect(busy).toEqual({ error: expect.stringContaining("el hub está ocupado") });
  });
});
