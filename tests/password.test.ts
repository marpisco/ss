import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, withArgon2Lock } from "../src/lib/password";

// Made with hash-wasm (a different implementation) using Zipline's parameters: argon2id m=65536 t=3 p=4.
const ZIPLINE_STYLE = "$argon2id$v=19$m=65536,t=3,p=4$dTa5NzHGVMUNfneDlTPp7A$9RJPRKnR4L/l7DdizEQwyDCADWzeslb5dymj3RZMNU8";

describe("password", () => {
  it("verifies a Zipline-format argon2id PHC hash and refuses a wrong password", async () => {
    expect(await verifyPassword("zipline-pass", ZIPLINE_STYLE)).toBe(true);
    expect(await verifyPassword("wrong", ZIPLINE_STYLE)).toBe(false);
  });
  it("hashes with Zipline's parameters and verifies its own output", async () => {
    const h = await hashPassword("s3cret");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    expect(await verifyPassword("s3cret", h)).toBe(true);
    expect(await verifyPassword("s3cret!", h)).toBe(false);
  });
  it("returns false for garbage instead of throwing", async () => {
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
  });
  it("one verification stays well inside limits.cpu_ms (1000); measured ~400 ms wall", async () => {
    const t0 = performance.now();
    await verifyPassword("zipline-pass", ZIPLINE_STYLE);
    const ms = performance.now() - t0;
    console.log(`argon2 verify wall ms: ${Math.round(ms)}`);
    expect(ms, `verify took ${ms}ms`).toBeLessThan(900);
  });

  describe("one argon2 at a time per isolate (64 MiB each, 128 MB limit)", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    async function waitsForLock(work: () => Promise<unknown>): Promise<void> {
      let release!: () => void;
      const held = withArgon2Lock(() => new Promise<void>((r) => { release = r; }));
      let done = false;
      const pending = work().then(() => { done = true; });
      await sleep(1200); // one argon2 run takes ~400 ms here
      expect(done).toBe(false);
      release();
      await held;
      await pending;
      expect(done).toBe(true);
    }
    it("a verify waits while another argon2 run holds the lock", () => waitsForLock(() => verifyPassword("zipline-pass", ZIPLINE_STYLE)));
    it("a hash waits while another argon2 run holds the lock", () => waitsForLock(() => hashPassword("s3cret")));
    it("two concurrent calls run one after the other, and a failure does not jam the queue", async () => {
      const log: string[] = [];
      const job = (id: string, fail = false) => withArgon2Lock(async () => {
        log.push(`start ${id}`);
        await sleep(20);
        log.push(`end ${id}`);
        if (fail) throw new Error(id);
      });
      const results = await Promise.allSettled([job("a", true), job("b")]);
      expect(log).toEqual(["start a", "end a", "start b", "end b"]);
      expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    });
  });
});
