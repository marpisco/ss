import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/lib/password";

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
});
