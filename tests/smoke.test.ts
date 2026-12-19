import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { resetDb, signIn } from "./helpers";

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
  it("serves robots.txt on the app host", async () => {
    const res = await get("https://ss.nvld.dev/robots.txt");
    expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});

describe("root page", () => {
  it("signed out: a small landing page with a sign-in link on the whoami line, no dashboard button", async () => {
    const res = await get("https://ss.nvld.dev/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/<div class="d-section-cmd[^"]*">.*whoami.*<a [^>]*href="\/auth\/login"[^>]*>sign in<\/a><\/div>/);
    expect(html).not.toContain('href="/dashboard"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("signed in: goes straight to the dashboard", async () => {
    await resetDb();
    const { cookie } = await signIn();
    const res = await get("https://ss.nvld.dev/", { headers: { cookie }, redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("an unknown session cookie still gets the landing page", async () => {
    await resetDb();
    const res = await get("https://ss.nvld.dev/", { headers: { cookie: "__Host-ss_session=nope" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('href="/auth/login"');
  });
  it("is not served on the share host", async () => {
    expect((await get("https://nvld.dev/")).status).toBe(404);
  });
});

describe("CSP", () => {
  it("on the app host limits styles and fonts to its page assets", async () => {
    const csp = (await get("https://ss.nvld.dev/")).headers.get("content-security-policy")!;
    const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `))!;
    expect(directive("style-src").split(" ")).toEqual(expect.arrayContaining(["https://ss.nvld.dev/ss.css", "https://ss.nvld.dev/_design/"]));
    expect(directive("font-src").split(" ")).toContain("https://ss.nvld.dev/_design/");
    expect(directive("style-src")).not.toContain("'self'");
    expect(directive("font-src")).not.toContain("'self'");
  });

  it("with one host (local dev) lists its assets once", async () => {
    const { htmlResponse } = await import("../src/lib/http");
    const local = "http://localhost:18789";
    const csp = htmlResponse("<p>x</p>", 200, { ...env, PUBLIC_BASE_URL: local, SHARE_BASE_URL: local }).headers.get("content-security-policy")!;
    expect(csp).toContain(`style-src ${local}/ss.css ${local}/_design/;`);
    expect(csp).toContain(`font-src ${local}/_design/;`);
  });

  it("allows the origin of FILES_BASE_URL even when it has a path (a path source would match only that exact path)", async () => {
    const { htmlResponse } = await import("../src/lib/http");
    const res = htmlResponse("<p>x</p>", 200, { ...env, FILES_BASE_URL: "http://localhost:18790/f" });
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("img-src 'self' http://localhost:18790 data:");
    expect(csp).toContain("media-src 'self' http://localhost:18790;");
  });
});
