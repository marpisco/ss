import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runScheduled } from "../src/cron";
import { findAny } from "../src/db/files";
import { deleteFile } from "../src/lib/deleteFile";
import { applyFileProtection, copyObject } from "../src/lib/protection";
import { call, fileRow, resetDb, seedFile, signIn, ZIPLINE_HASH } from "./helpers";

const NOW = 10_000_000;
const HOUR = 3600_000;
const SS = "https://ss.nvld.dev";
const PROTECTED = { passwordHash: ZIPLINE_HASH, maxViews: null };

const keys = async (b: R2Bucket) => (await b.list()).objects.map((o) => o.key);
const markBusy = (name: string, since: number) =>
  env.DB.prepare("UPDATE files SET busy_since=? WHERE name=?").bind(since, name).run();
const busySince = async (name: string) => (await fileRow(name))?.busy_since ?? null;

/** Holds the next put on a bucket until `release()`; `reached` resolves when the put is waiting. */
function holdNextPut(bucket: R2Bucket) {
  const realPut = bucket.put.bind(bucket);
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const reachedP = new Promise<void>((r) => (reached = r));
  (bucket as { put: unknown }).put = async (...args: Parameters<R2Bucket["put"]>) => {
    (bucket as { put: unknown }).put = realPut;
    reached();
    await gate;
    return realPut(...args);
  };
  return { reached: reachedP, release, restore: () => ((bucket as { put: unknown }).put = realPut) };
}

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const o of (await b.list()).objects) await b.delete(o.key);
  vi.spyOn(globalThis, "fetch").mockImplementation((async () => new Response(JSON.stringify({ success: true }))) as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

describe("delete during a protection move (issue #1)", () => {
  it("a delete interleaved with make-private is refused, and the retry leaves no object in either bucket", async () => {
    await seedFile({ name: "Race1.png" });
    const file = (await findAny(env.DB, "Race1.png"))!;
    const hold = holdNextPut(env.PRIVATE);
    try {
      const move = applyFileProtection(env, file, PROTECTED, NOW);
      await hold.reached; // the copy into ss-private is under way
      expect(await deleteFile(env, "Race1.png", NOW)).toBe("busy");
      hold.release();
      expect(await move).toBe("done");
    } finally {
      hold.restore();
    }
    // consistent after the move: the row is protected, the bytes live only in ss-private, the mark is cleared
    expect(await fileRow("Race1.png")).toMatchObject({ private: 1, busy_since: null });
    expect(await keys(env.FILES)).toEqual([]);
    expect(await keys(env.PRIVATE)).toEqual(["Race1.png"]);

    expect(await deleteFile(env, "Race1.png", NOW)).toBe("deleted");
    expect(await fileRow("Race1.png")).toBeNull();
    expect(await keys(env.FILES)).toEqual([]);
    expect(await keys(env.PRIVATE)).toEqual([]);
  });

  it("a move is refused while a delete holds the file", async () => {
    await seedFile({ name: "Race2.png" });
    const file = (await findAny(env.DB, "Race2.png"))!;
    const realDelete = env.FILES.delete.bind(env.FILES);
    let moveResult: string | undefined;
    (env.FILES as { delete: unknown }).delete = async (k: string) => {
      (env.FILES as { delete: unknown }).delete = realDelete; // once: the move below may delete too
      moveResult = await applyFileProtection(env, file, PROTECTED, NOW); // runs while the delete holds the file
      return realDelete(k);
    };
    try {
      expect(await deleteFile(env, "Race2.png", NOW)).toBe("deleted");
    } finally {
      (env.FILES as { delete: unknown }).delete = realDelete;
    }
    expect(moveResult).toBe("busy");
    expect(await fileRow("Race2.png")).toBeNull();
    expect(await keys(env.FILES)).toEqual([]);
    expect(await keys(env.PRIVATE)).toEqual([]);
  });
});

describe("the busy mark", () => {
  it("refuses a second move, a protection change and a delete while a move holds it, touching nothing", async () => {
    await seedFile({ name: "Held1.png" });
    const file = (await findAny(env.DB, "Held1.png"))!;
    await markBusy("Held1.png", NOW);
    expect(await applyFileProtection(env, file, PROTECTED, NOW)).toBe("busy");
    expect(await applyFileProtection(env, file, { passwordHash: null, maxViews: null }, NOW)).toBe("busy");
    expect(await deleteFile(env, "Held1.png", NOW)).toBe("busy");
    expect(await fileRow("Held1.png")).toMatchObject({ private: 0, password_hash: null, busy_since: NOW });
    expect(await keys(env.FILES)).toEqual(["Held1.png"]);
    expect(await keys(env.PRIVATE)).toEqual([]);
  });

  it("refuses a move planned from a stale row that another move already flipped", async () => {
    await seedFile({ name: "Stale1.png" });
    const stale = (await findAny(env.DB, "Stale1.png"))!;
    expect(await applyFileProtection(env, stale, PROTECTED, NOW)).toBe("done");
    expect(await applyFileProtection(env, stale, PROTECTED, NOW)).toBe("busy"); // still thinks it is public
    expect(await keys(env.FILES)).toEqual([]);
    expect(await keys(env.PRIVATE)).toEqual(["Stale1.png"]);
  });

  it("a move that fails half-way puts the file back where its row says and clears the mark", async () => {
    await seedFile({ name: "Fail1.png" });
    const file = (await findAny(env.DB, "Fail1.png"))!;
    const realPut = env.PRIVATE.put.bind(env.PRIVATE);
    (env.PRIVATE as { put: unknown }).put = async () => {
      throw new Error("r2 down");
    };
    try {
      await expect(applyFileProtection(env, file, PROTECTED, NOW)).rejects.toThrow("r2 down");
    } finally {
      (env.PRIVATE as { put: unknown }).put = realPut;
    }
    expect(await fileRow("Fail1.png")).toMatchObject({ private: 0, busy_since: null });
    expect(await keys(env.FILES)).toEqual(["Fail1.png"]);
  });

  it("a delete that fails clears the mark and stays retryable", async () => {
    await seedFile({ name: "Fail2.png" });
    const realDelete = env.FILES.delete.bind(env.FILES);
    (env.FILES as { delete: unknown }).delete = async () => {
      throw new Error("r2 down");
    };
    try {
      await expect(deleteFile(env, "Fail2.png", NOW)).rejects.toThrow("r2 down");
    } finally {
      (env.FILES as { delete: unknown }).delete = realDelete;
    }
    expect(await busySince("Fail2.png")).toBeNull();
    expect(await deleteFile(env, "Fail2.png", NOW)).toBe("deleted");
  });
});

describe("dashboard while the file is busy", () => {
  let session: { cookie: string; csrf: string };
  const post = (path: string, fields: Record<string, string> = {}) => {
    const body = new URLSearchParams({ ...fields, csrf: session.csrf });
    return call(`${SS}${path}`, { method: "POST", body, headers: { cookie: session.cookie }, redirect: "manual" });
  };

  beforeEach(async () => {
    session = await signIn();
  });

  it("delete, make private, make public and protection answer 409 with a try-again notice", async () => {
    await seedFile({ name: "A.png" });
    await seedFile({ name: "B.png", passwordHash: ZIPLINE_HASH });
    await markBusy("A.png", NOW);
    await markBusy("B.png", NOW);
    const tries: [string, Record<string, string>][] = [
      ["/dashboard/files/A.png/delete", {}],
      ["/dashboard/files/A.png/make-private", { password: "hunter2", password_confirm: "hunter2" }],
      ["/dashboard/files/B.png/make-public", {}],
      ["/dashboard/files/A.png/protection", { action: "save", max_views: "3" }],
    ];
    for (const [path, fields] of tries) {
      const res = await post(path, fields);
      expect(res.status, path).toBe(409);
      expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      expect(await res.text(), path).toContain("the file is busy, try again in a moment");
    }
    expect(await fileRow("A.png")).toMatchObject({ private: 0, max_views: null });
    expect(await fileRow("B.png")).toMatchObject({ private: 1 });
  });

  it("the upload page's protect step answers 409 JSON", async () => {
    await seedFile({ name: "Up1.png", noObject: true });
    await env.DB.prepare("UPDATE files SET private=1 WHERE name='Up1.png'").run();
    await env.PRIVATE.put("Up1.png", "data");
    await markBusy("Up1.png", NOW);
    const res = await post("/dashboard/files/Up1.png/protect", { max_views: "2" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "the file is busy, try again in a moment" });
  });
});

describe("cron settles moves left half-way", () => {
  it("rolls back a public-to-private move that crashed after the copy, before the row changed", async () => {
    await seedFile({ name: "Crash1.png" });
    await env.PRIVATE.put("Crash1.png", "data");
    await markBusy("Crash1.png", NOW - 2 * HOUR);
    const r = await runScheduled(env, NOW);
    expect(r.settled).toBe(1);
    expect(await fileRow("Crash1.png")).toMatchObject({ private: 0, busy_since: null });
    expect(await keys(env.FILES)).toEqual(["Crash1.png"]);
    expect(await keys(env.PRIVATE)).toEqual([]);
  });

  it("finishes a public-to-private move that crashed after the row changed, before the source was deleted", async () => {
    await seedFile({ name: "Crash2.png", passwordHash: ZIPLINE_HASH });
    await env.FILES.put("Crash2.png", "data");
    await markBusy("Crash2.png", NOW - 2 * HOUR);
    const r = await runScheduled(env, NOW);
    expect(r.settled).toBe(1);
    expect(await fileRow("Crash2.png")).toMatchObject({ private: 1, busy_since: null });
    expect(await keys(env.FILES)).toEqual([]);
    expect(await keys(env.PRIVATE)).toEqual(["Crash2.png"]);
  });

  it("never deletes the only copy: one in the wrong bucket is moved to where the row says", async () => {
    await seedFile({ name: "Crash3.png", noObject: true });
    await env.PRIVATE.put("Crash3.png", "only copy");
    await markBusy("Crash3.png", NOW - 2 * HOUR);
    await runScheduled(env, NOW);
    expect(await fileRow("Crash3.png")).toMatchObject({ private: 0, busy_since: null });
    expect(await (await env.FILES.get("Crash3.png"))!.text()).toBe("only copy");
    expect(await keys(env.PRIVATE)).toEqual([]);
  });

  it("leaves a mark younger than an hour alone", async () => {
    await seedFile({ name: "Young1.png" });
    await env.PRIVATE.put("Young1.png", "data");
    await markBusy("Young1.png", NOW - HOUR + 1000);
    expect((await runScheduled(env, NOW)).settled).toBe(0);
    expect(await busySince("Young1.png")).toBe(NOW - HOUR + 1000);
    expect(await keys(env.FILES)).toEqual(["Young1.png"]);
    expect(await keys(env.PRIVATE)).toEqual(["Young1.png"]);
  });

  it("ignores objects with no row (an import uploads objects hours before their rows)", async () => {
    await env.FILES.put("Import1.png", "data");
    await env.PRIVATE.put("Import2.png", "data");
    await seedFile({ name: "Crash4.png" });
    await env.PRIVATE.put("Crash4.png", "data");
    await markBusy("Crash4.png", NOW - 2 * HOUR);
    await runScheduled(env, NOW);
    expect((await keys(env.FILES)).sort()).toEqual(["Crash4.png", "Import1.png"]);
    expect(await keys(env.PRIVATE)).toEqual(["Import2.png"]);
  });

  it("an expired file held by a move is skipped by the expiry and stays", async () => {
    await seedFile({ name: "Exp1.png", deletesAt: NOW - 1 });
    await markBusy("Exp1.png", NOW - 1000);
    const r = await runScheduled(env, NOW);
    expect(r.expired).toBe(0);
    expect(await fileRow("Exp1.png")).not.toBeNull();
    expect(await keys(env.FILES)).toEqual(["Exp1.png"]);
  });
});

describe("copying an object too large for one put", () => {
  const MiB = 1024 * 1024;
  const LIMITS = { single: 5 * MiB, part: 5 * MiB };
  const big = Uint8Array.from({ length: 11 * MiB }, (_, i) => i % 251);
  const seed = () => env.FILES.put("Big1.zip", big, {
    httpMetadata: { contentType: "application/zip", contentDisposition: 'inline; filename="b.zip"' },
  });
  const hash = async (b: ArrayBuffer | Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));

  it("copies it in parts with the same bytes and metadata", async () => {
    await seed();
    await copyObject(env.FILES, env.PRIVATE, "Big1.zip", "public, max-age=1", LIMITS);
    const obj = (await env.PRIVATE.get("Big1.zip"))!;
    expect(obj.etag).toMatch(/-3$/);
    expect(obj.httpMetadata).toMatchObject({
      contentType: "application/zip", contentDisposition: 'inline; filename="b.zip"', cacheControl: "public, max-age=1",
    });
    expect(await hash(await obj.arrayBuffer())).toEqual(await hash(big));
  });

  it("aborts the target upload when a part fails and leaves the source", async () => {
    await seed();
    let aborted = false;
    const to = {
      createMultipartUpload: async (key: string, o?: R2MultipartOptions) => {
        const real = await env.PRIVATE.createMultipartUpload(key, o);
        return {
          uploadPart: async () => { throw new Error("r2 down"); },
          abort: async () => { aborted = true; await real.abort(); },
          complete: real.complete.bind(real),
        };
      },
    } as unknown as R2Bucket;
    await expect(copyObject(env.FILES, to, "Big1.zip", undefined, LIMITS)).rejects.toThrow("r2 down");
    expect(aborted).toBe(true);
    expect((await env.FILES.head("Big1.zip"))!.size).toBe(big.length);
    expect(await env.PRIVATE.head("Big1.zip")).toBeNull();
  });
});
