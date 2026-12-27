import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markReady } from "../src/db/files";
import { addPendingPurge } from "../src/db/sessions";
import { runScheduled } from "../src/cron";
import { fileRow, resetDb, seedFile } from "./helpers";

const NOW = 10_000_000;
type Call = { url: string; files: string[]; prefixes: string[] };
let calls: Call[];
let failPurge: boolean;

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const o of (await b.list()).objects) await b.delete(o.key);
  calls = [];
  failPurge = false;
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), files: JSON.parse(String(init?.body)).files ?? [], prefixes: JSON.parse(String(init?.body)).prefixes ?? [] });
    return new Response(JSON.stringify({ success: !failPurge }), { status: failPurge ? 500 : 200 });
  }) as typeof fetch);
});

describe("runScheduled", () => {
  it("deletes files past deletesAt (object, row, purge of the exact URL) and keeps future ones", async () => {
    await seedFile({ name: "Gone1.png", deletesAt: NOW - 1 });
    await seedFile({ name: "Stay1.png", deletesAt: NOW + 1000 });
    await seedFile({ name: "Stay2.png" });
    const r = await runScheduled(env, NOW);
    expect(r.expired).toBe(1);
    expect(await fileRow("Gone1.png")).toBeNull();
    expect(await env.FILES.head("Gone1.png")).toBeNull();
    expect(calls.flatMap((c) => c.files)).toContain("https://nvld.dev/Gone1.png");
    expect(await fileRow("Stay1.png")).not.toBeNull();
    expect(await fileRow("Stay2.png")).not.toBeNull();
  });

  it("removes a stale pending row and its half-written object, keeps a fresh pending row", async () => {
    await seedFile({ name: "Half1.png", status: "pending", createdAt: NOW - 2 * 3600_000 });
    await seedFile({ name: "Fresh1.png", status: "pending", createdAt: NOW - 1000 });
    const r = await runScheduled(env, NOW);
    expect(r.stale).toBe(1);
    expect(await fileRow("Half1.png")).toBeNull();
    expect(await env.FILES.head("Half1.png")).toBeNull();
    expect(await fileRow("Fresh1.png")).not.toBeNull();
    expect(await env.FILES.head("Fresh1.png")).not.toBeNull();
  });

  it("a stale pending dashboard upload to ss-private loses its half-written private object too", async () => {
    await seedFile({ name: "Half2.png", status: "pending", createdAt: NOW - 2 * 3600_000, noObject: true });
    await env.DB.prepare("UPDATE files SET private=1 WHERE name='Half2.png'").run();
    await env.PRIVATE.put("Half2.png", "partial");
    const r = await runScheduled(env, NOW);
    expect(r.stale).toBe(1);
    expect(await fileRow("Half2.png")).toBeNull();
    expect(await env.PRIVATE.head("Half2.png")).toBeNull();
  });

  it("leaves a stale pending upload alone, row and object, when it turns ready after the sweep listed it", async () => {
    await seedFile({ name: "Slow1.png", status: "pending", createdAt: NOW - 2 * 3600_000, noObject: true });
    const db = env.DB;
    // the upload finishes (object stored, row marked ready) right after the sweep read the stale pending rows
    const racedDb = new Proxy(db, { get(t, p) {
      if (p !== "prepare") { const v = Reflect.get(t, p); return typeof v === "function" ? v.bind(t) : v; }
      return (sql: string) => {
        const stmt = db.prepare(sql);
        if (!sql.startsWith("SELECT name FROM files WHERE status='pending'")) return stmt;
        return { bind: (...args: unknown[]) => {
          const bound = stmt.bind(...args);
          return { all: async () => {
            const r = await bound.all();
            await env.FILES.put("Slow1.png", "bytes");
            expect(await markReady(db, "Slow1.png", 5)).toBe(true);
            return r;
          } };
        } };
      };
    } });
    const r = await runScheduled({ ...env, DB: racedDb } as Env, NOW);
    expect(r.stale).toBe(0);
    expect(await fileRow("Slow1.png")).toMatchObject({ status: "ready" });
    expect(await env.FILES.head("Slow1.png")).not.toBeNull();
  });

  it("an upload that finishes while the sweep removes it cannot be marked ready, so it keeps no object either", async () => {
    await seedFile({ name: "Slow2.png", status: "pending", createdAt: NOW - 2 * 3600_000, noObject: true });
    const realDelete = env.FILES.delete.bind(env.FILES);
    let ready: boolean | undefined;
    (env.FILES as { delete: unknown }).delete = async (k: string) => {
      if (k === "Slow2.png" && ready === undefined) {
        await env.FILES.put("Slow2.png", "bytes");
        ready = await markReady(env.DB, "Slow2.png", 5); // false makes storeUpload discard its object
      }
      return realDelete(k);
    };
    try {
      expect((await runScheduled(env, NOW)).stale).toBe(1);
    } finally {
      (env.FILES as { delete: unknown }).delete = realDelete;
    }
    expect(ready).toBe(false);
    expect(await fileRow("Slow2.png")).toBeNull();
    expect(await env.FILES.head("Slow2.png")).toBeNull();
  });

  it("a sweep delete that fails after another one ran keeps the claim, so the upload cannot end ready without its object", async () => {
    await seedFile({ name: "Half3.png", status: "pending", createdAt: NOW - 2 * 3600_000 }); // put and head already passed
    const realDelete = env.PRIVATE.delete.bind(env.PRIVATE);
    (env.PRIVATE as { delete: unknown }).delete = async () => { throw new Error("r2 down"); };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await runScheduled(env, NOW)).stale).toBe(0);
    } finally {
      (env.PRIVATE as { delete: unknown }).delete = realDelete;
    }
    expect(await env.FILES.head("Half3.png")).toBeNull(); // the public delete ran
    expect(await markReady(env.DB, "Half3.png", 5)).toBe(false); // the upload's last step is refused
    expect(await fileRow("Half3.png")).toMatchObject({ status: "pending", busy_since: NOW });
  });

  it("a claimed stale row left busy is released by the stuck-busy step an hour later and swept in that same run", async () => {
    await seedFile({ name: "Half4.png", status: "pending", createdAt: NOW - 2 * 3600_000 });
    await env.DB.prepare("UPDATE files SET busy_since=? WHERE name=?").bind(NOW, "Half4.png").run();
    expect(await runScheduled(env, NOW + 1000)).toMatchObject({ settled: 0, stale: 0 });
    expect(await fileRow("Half4.png")).not.toBeNull();
    expect(await runScheduled(env, NOW + 2 * 3600_000)).toMatchObject({ settled: 1, stale: 1 });
    expect(await fileRow("Half4.png")).toBeNull();
    expect(await env.FILES.head("Half4.png")).toBeNull();
  });

  async function seedChunked(name: string, lastPartAt: number): Promise<R2MultipartUpload> {
    await seedFile({ name, status: "pending", createdAt: NOW - 2 * 3600_000, noObject: true });
    const upload = await env.FILES.createMultipartUpload(name);
    await env.DB.prepare("UPDATE files SET upload_id=?, last_part_at=? WHERE name=?").bind(upload.uploadId, lastPartAt, name).run();
    return upload;
  }

  it("keeps a long upload that had a chunk recently", async () => {
    const upload = await seedChunked("Long1.zip", NOW - 10 * 60_000);
    expect((await runScheduled(env, NOW)).stale).toBe(0);
    expect(await fileRow("Long1.zip")).toMatchObject({ status: "pending", busy_since: null });
    await upload.uploadPart(1, "still open");
  });

  it("an hour after the last chunk it removes the row and aborts the multipart upload", async () => {
    const upload = await seedChunked("Long2.zip", NOW - 61 * 60_000);
    expect((await runScheduled(env, NOW)).stale).toBe(1);
    expect(await fileRow("Long2.zip")).toBeNull();
    await expect(upload.uploadPart(1, "late")).rejects.toThrow();
  });

  it("retries queued purges: clears them on success, keeps them on failure", async () => {
    await addPendingPurge(env.DB, "https://nvld.dev/A.png", 1);
    failPurge = true;
    expect((await runScheduled(env, NOW)).purged).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pending_purges").first<{ n: number }>())!.n).toBe(1);
    failPurge = false;
    expect((await runScheduled(env, NOW)).purged).toBe(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pending_purges").first<{ n: number }>())!.n).toBe(0);
  });

  it("retries a queued prefix purge as a prefix purge", async () => {
    await addPendingPurge(env.DB, "nvld.dev/A.png", 1);
    expect((await runScheduled(env, NOW)).purged).toBe(1);
    expect(calls).toEqual([expect.objectContaining({ files: [], prefixes: ["nvld.dev/A.png"] })]);
  });

  it("one failing delete does not stop the others", async () => {
    await seedFile({ name: "Bad1.png", deletesAt: NOW - 5 });
    await seedFile({ name: "Good1.png", deletesAt: NOW - 4 });
    const realDelete = env.FILES.delete.bind(env.FILES);
    (env.FILES as { delete: unknown }).delete = async (k: string) => {
      if (k === "Bad1.png") throw new Error("r2 down");
      return realDelete(k);
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = await runScheduled(env, NOW);
      expect(r.expired).toBe(1);
    } finally {
      (env.FILES as { delete: unknown }).delete = realDelete;
    }
    expect(await fileRow("Good1.png")).toBeNull();
    expect(await fileRow("Bad1.png")).not.toBeNull(); // stays retryable
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0]![0]))).toMatchObject({ event: "cron_failed", name: "Bad1.png" });
  });

  it("sweeps expired sessions and flows", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sessions VALUES ('h','o','e','n','c','t',1,5)"),
      env.DB.prepare("INSERT INTO oidc_flows (state, nonce, code_verifier, created_at, expires_at) VALUES ('s','n','v',1,5)"),
    ]);
    await runScheduled(env, NOW);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<{ n: number }>())!.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM oidc_flows").first<{ n: number }>())!.n).toBe(0);
  });
});
