import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("smoke", () => {
  it("answers 404 for an unknown path on the ss host", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://ss.nvld.dev/nope"), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });
});

async function get(url: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("global headers", () => {
  it("sends X-Robots-Tag and security headers on an error page", async () => {
    const res = await get("https://ss.nvld.dev/nope");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("serves robots.txt on both hosts", async () => {
    for (const host of ["ss.nvld.dev", "cdn.marcopisco.com"]) {
      const res = await get(`https://${host}/robots.txt`);
      expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });
});
