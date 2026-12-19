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

describe("root page", () => {
  it("shows a small landing page with a link to the dashboard, not a 404", async () => {
    const res = await get("https://ss.nvld.dev/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('href="/dashboard"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("is not served on the cdn host", async () => {
    expect((await get("https://cdn.marcopisco.com/")).status).toBe(404);
  });
});

describe("CSP", () => {
  it("allows the origin of FILES_BASE_URL even when it has a path (a path source would match only that exact path)", async () => {
    const { htmlResponse } = await import("../src/lib/http");
    const res = htmlResponse("<p>x</p>", 200, { ...env, FILES_BASE_URL: "http://localhost:18790/f" });
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("img-src 'self' http://localhost:18790 data:");
    expect(csp).toContain("media-src 'self' http://localhost:18790;");
  });
});
