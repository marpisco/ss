import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteFile } from "../src/lib/deleteFile";
import { findAny } from "../src/db/files";
import { applyFileProtection } from "../src/lib/protection";
import { publicFileUrls, purgeUrls } from "../src/lib/purge";
import { call, fileRow, resetDb, seedFile, ZIPLINE_HASH } from "./helpers";

type Call = { url: string; method?: string; headers: Headers; body: unknown };
function fakeFetch(status = 200, success = true) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ success }), { status });
  }) as typeof fetch;
  return { calls, impl };
}
const NVLD_ZONE = "f3b5a69975691ca2f049061c94a5c0ac";
const MP_ZONE = "51a3802ed3eea2e77a1ab5f37c298b70";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

describe("purgeUrls", () => {
  it("posts the exact URL and token to the right zone", async () => {
    const f = fakeFetch();
    const ok = await purgeUrls(env, ["https://nvld.dev/Fjwdsg.png"], f.impl);
    expect(ok).toBe(true);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`https://api.cloudflare.com/client/v4/zones/${NVLD_ZONE}/purge_cache`);
    expect(f.calls[0]!.method).toBe("POST");
    expect(f.calls[0]!.headers.get("authorization")).toBe("Bearer test-purge");
    expect(f.calls[0]!.body).toEqual({ files: ["https://nvld.dev/Fjwdsg.png"] });
  });

  it("sends a scheme-less target as a prefix purge, in its own call", async () => {
    const f = fakeFetch();
    expect(await purgeUrls(env, ["https://nvld.dev/A.png", "nvld.dev/A.png"], f.impl)).toBe(true);
    expect(f.calls.map((c) => c.body)).toEqual([
      { files: ["https://nvld.dev/A.png"] },
      { prefixes: ["nvld.dev/A.png"] },
    ]);
    expect(f.calls.every((c) => c.url === `https://api.cloudflare.com/client/v4/zones/${NVLD_ZONE}/purge_cache`)).toBe(true);
  });

  it("sends every public URL to the one nvld.dev zone in a single call", async () => {
    const f = fakeFetch();
    await purgeUrls(env, publicFileUrls(env, "A.png"), f.impl);
    const byZone = Object.fromEntries(f.calls.map((c) => [c.url.split("/zones/")[1]!.split("/")[0], (c.body as { files: string[] }).files]));
    expect(byZone[NVLD_ZONE]).toEqual(["https://nvld.dev/A.png", "https://nvld.dev/view/A.png"]);
    expect(Object.keys(byZone)).toEqual([NVLD_ZONE]);
  });

  it("never throws: HTTP errors, success:false and network errors are false", async () => {
    expect(await purgeUrls(env, ["https://nvld.dev/a"], fakeFetch(500).impl)).toBe(false);
    expect(await purgeUrls(env, ["https://nvld.dev/a"], fakeFetch(200, false).impl)).toBe(false);
    expect(await purgeUrls(env, ["https://nvld.dev/a"], (async () => { throw new Error("net"); }) as typeof fetch)).toBe(false);
    expect(await purgeUrls(env, ["https://unknown.example/a"], fakeFetch().impl)).toBe(false);
  });
});

describe("purge failure logs", () => {
  const logged = () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    return () => spy.mock.calls.map((c) => String(c[0]));
  };

  it("logs each failed target with its URL and the status, never the token", async () => {
    const lines = logged();
    await purgeUrls(env, ["https://nvld.dev/A.png", "nvld.dev/A.png"], fakeFetch(500).impl);
    const out = lines();
    expect(out.map((l) => JSON.parse(l))).toEqual([
      { event: "purge_failed", target: "https://nvld.dev/A.png", status: 500 },
      { event: "purge_failed", target: "nvld.dev/A.png", status: 500 },
    ]);
    expect(out.join("\n")).not.toContain("test-purge");
  });

  it("logs network errors and targets outside the configured zones", async () => {
    const lines = logged();
    await purgeUrls(env, ["https://nvld.dev/B.png"], (async () => { throw new Error("net down"); }) as typeof fetch);
    await purgeUrls(env, ["https://unknown.example/C.png"], fakeFetch().impl);
    expect(lines().map((l) => JSON.parse(l))).toEqual([
      { event: "purge_failed", target: "https://nvld.dev/B.png", error: "Error: net down" },
      { event: "purge_failed", target: "https://unknown.example/C.png", error: "no_zone" },
    ]);
  });

  it("logs nothing when the purge works", async () => {
    const lines = logged();
    expect(await purgeUrls(env, ["https://nvld.dev/A.png"], fakeFetch().impl)).toBe(true);
    expect(lines()).toEqual([]);
  });
});

describe("deleteFile", () => {
  it("removes object and row and purges the files and view URLs", async () => {
    await seedFile({ name: "Fjwdsg.png" });
    const f = fakeFetch();
    expect(await deleteFile(env, "Fjwdsg.png", 5000, f.impl)).toBe("deleted");
    expect(await env.FILES.head("Fjwdsg.png")).toBeNull();
    expect(await fileRow("Fjwdsg.png")).toBeNull();
    const purged = f.calls.flatMap((c) => (c.body as { files?: string[] }).files ?? []).sort();
    expect(purged).toEqual(["https://nvld.dev/Fjwdsg.png", "https://nvld.dev/view/Fjwdsg.png"]);
  });

  it("also purges nvld.dev/<name> by prefix, so ?query variants of the bytes go too", async () => {
    await seedFile({ name: "Fjwdsg.png" });
    const f = fakeFetch();
    await deleteFile(env, "Fjwdsg.png", 5000, f.impl);
    const prefixCalls = f.calls.filter((c) => "prefixes" in (c.body as object));
    expect(prefixCalls).toHaveLength(1);
    expect(prefixCalls[0]!.url).toContain(NVLD_ZONE);
    expect(prefixCalls[0]!.body).toEqual({ prefixes: ["nvld.dev/Fjwdsg.png"] });
  });

  it("a protected file is removed from ss-private and nothing is purged", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const f = fakeFetch();
    expect(await deleteFile(env, "Sec1.png", 5000, f.impl)).toBe("deleted");
    expect(await env.PRIVATE.head("Sec1.png")).toBeNull();
    expect(f.calls).toHaveLength(0);
  });

  it("a failed purge does not fail the delete and queues every URL for retry", async () => {
    await seedFile({ name: "Fjwdsg.png" });
    expect(await deleteFile(env, "Fjwdsg.png", 5000, fakeFetch(500).impl)).toBe("deleted");
    const q = await env.DB.prepare("SELECT url FROM pending_purges ORDER BY url").all<{ url: string }>();
    expect(q.results.map((r) => r.url)).toEqual([
      "https://nvld.dev/Fjwdsg.png", "https://nvld.dev/view/Fjwdsg.png", "nvld.dev/Fjwdsg.png",
    ]);
  });

  it("a missing name returns missing and calls nothing", async () => {
    const f = fakeFetch();
    expect(await deleteFile(env, "Nope.png", 5000, f.impl)).toBe("missing");
    expect(f.calls).toHaveLength(0);
  });

  it("drops the locally cached view page", async () => {
    await seedFile({ name: "Pub1.png" });
    await call("https://nvld.dev/view/Pub1.png");
    expect(await caches.default.match(new Request("https://nvld.dev/view/Pub1.png"))).toBeTruthy();
    await deleteFile(env, "Pub1.png", 5000, fakeFetch().impl);
    expect(await caches.default.match(new Request("https://nvld.dev/view/Pub1.png"))).toBeUndefined();
  });

  // /view/%50ub1.png routes to Pub1.png: it must share the canonical cache entry, the one the purge drops.
  const VARIANT = "https://nvld.dev/view/%50ub1.png";

  it("a percent-encoded /view variant is not served from cache after a delete", async () => {
    await seedFile({ name: "Pub1.png" });
    expect((await call(VARIANT)).status).toBe(200);
    expect((await call(VARIANT)).headers.get("x-ss-cache")).toBe("hit");
    await deleteFile(env, "Pub1.png", 5000, fakeFetch().impl);
    const after = await call(VARIANT);
    expect(after.headers.get("x-ss-cache")).toBeNull();
    expect(after.status).toBe(404);
  });

  it("a percent-encoded /view variant is not served from cache after the file is protected", async () => {
    vi.stubGlobal("fetch", fakeFetch().impl);
    try {
      await seedFile({ name: "Pub1.png" });
      expect((await call(VARIANT)).status).toBe(200);
      const file = (await findAny(env.DB, "Pub1.png"))!;
      expect(await applyFileProtection(env, file, { passwordHash: ZIPLINE_HASH, maxViews: null }, 5000)).toBe("done");
      const after = await call(VARIANT);
      expect(after.headers.get("x-ss-cache")).toBeNull();
      expect(after.headers.get("cache-control")).toBe("private, no-store");
      expect(await after.text()).toContain("protected by a password");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
