import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { runScheduled } from "../src/cron";
import { deleteFile } from "../src/lib/deleteFile";
import { withDefaults } from "../src/lib/env";
import { purgeUrls } from "../src/lib/purge";
import { call, fileRow, resetDb, seedFile, signIn, TEMPLATE_VARS } from "./helpers";

// A fresh Deploy-button deploy: one *.workers.dev host and the template's empty vars.
const HOST = "https://ss.someone.workers.dev";
const tpl = (path: string, init?: RequestInit, vars: Partial<Env> = {}) => call(`${HOST}${path}`, init, { ...TEMPLATE_VARS, ...vars });
const csp = (res: Response) => res.headers.get("content-security-policy")!;

function countingFetch() {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ success: true }));
  }) as typeof fetch;
  return { calls, impl };
}

beforeEach(resetDb);

describe("withDefaults", () => {
  it("fills every unset URL from the request origin", () => {
    const e = withDefaults({ ...env, ...TEMPLATE_VARS } as Env, HOST);
    expect([e.PUBLIC_BASE_URL, e.SHARE_BASE_URL, e.FILES_BASE_URL]).toEqual([HOST, HOST, HOST]);
    expect(e.OIDC_REDIRECT_URI).toBe(`${HOST}/auth/callback`);
    expect(e.DB).toBe(env.DB);
  });

  it("keeps configured values exactly (the production vars)", () => {
    const e = withDefaults(env, HOST);
    expect([e.PUBLIC_BASE_URL, e.SHARE_BASE_URL, e.FILES_BASE_URL, e.OIDC_REDIRECT_URI]).toEqual([
      env.PUBLIC_BASE_URL, env.SHARE_BASE_URL, env.FILES_BASE_URL, env.OIDC_REDIRECT_URI,
    ]);
  });

  it("files default to the share URL when only that is set", () => {
    const e = withDefaults({ ...env, ...TEMPLATE_VARS, SHARE_BASE_URL: "https://share.example" } as Env, HOST);
    expect(e.FILES_BASE_URL).toBe("https://share.example");
    expect(e.PUBLIC_BASE_URL).toBe(HOST);
  });
});

describe("template: one host, every URL from the request", () => {
  it("serves the landing page with its own origin's assets and no issuer in form-action", async () => {
    const res = await tpl("/");
    expect(res.status).toBe(200);
    expect(csp(res)).toContain(`style-src ${HOST}/ss.css ${HOST}/_design/`);
    expect(csp(res)).toContain("form-action 'self'; ");
    const html = await res.text();
    expect(html).toContain('<link rel="stylesheet" href="/ss.css"><link rel="stylesheet" href="/_design/theme.css">');
  });

  it("explains that sign-in is not set up yet instead of failing", async () => {
    const res = await tpl("/auth/login", { redirect: "manual" });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("OIDC_ISSUER");
  });

  it("sends the sign-in to the issuer with a callback on its own origin once OIDC_ISSUER is set", async () => {
    const res = await tpl("/auth/login", { redirect: "manual" }, { OIDC_ISSUER: "https://id.example" });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin).toBe("https://id.example");
    expect(to.searchParams.get("redirect_uri")).toBe(`${HOST}/auth/callback`);
  });

  it("accepts dashboard forms posted from its own origin (CSRF origin = request origin)", async () => {
    const s = await signIn();
    const res = await tpl("/dashboard/tokens", {
      method: "POST", body: new URLSearchParams({ csrf: s.csrf, label: "laptop" }),
      headers: { cookie: s.cookie, origin: HOST },
    });
    expect(res.status).toBe(200);
    const refused = await tpl("/dashboard/tokens", {
      method: "POST", body: new URLSearchParams({ csrf: s.csrf, label: "laptop" }),
      headers: { cookie: s.cookie, origin: "https://evil.example" },
    });
    expect(refused.status).toBe(403);
  });

  it("builds ShareX configs and share links on its own origin", async () => {
    await seedFile({ name: "Pub1.png" });
    const s = await signIn();
    const sxcu = JSON.parse(await (await tpl("/dashboard/sharex/files.sxcu", { headers: { cookie: s.cookie } })).text()) as { RequestURL: string };
    expect(sxcu.RequestURL).toBe(`${HOST}/api/upload`);
    expect(await (await tpl("/dashboard", { headers: { cookie: s.cookie } })).text()).toContain(`href="${HOST}/view/Pub1.png"`);
  });

  it("answers the share links on the same host", async () => {
    await seedFile({ name: "Pub1.png" });
    expect((await tpl("/u/Pub1.png", { redirect: "manual" })).headers.get("location")).toBe("/view/Pub1.png");
    const view = await tpl("/view/Pub1.png");
    expect(view.status).toBe(200);
    const html = await view.text();
    expect(html).toContain(`<img src="${HOST}/Pub1.png"`);
    expect(html).toContain(`<meta property="og:url" content="${HOST}/view/Pub1.png">`);
    expect(csp(view)).toContain(`img-src 'self' ${HOST} data:`);
  });
});

describe("template: the Worker serves public files at /<name>", () => {
  it("with the public bucket's headers: day cache, noindex, sandboxed, never sniffed", async () => {
    await seedFile({ name: "Pub1.png", body: "PNGBYTES" });
    const res = await tpl("/Pub1.png");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("PNGBYTES");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="x"');
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("etag")).toBeTruthy();
  });

  it("answers Range requests (video seeking) with 206 and HEAD with no body", async () => {
    await seedFile({ name: "Vid1.webm", type: "video/webm", body: "0123456789" });
    const part = await tpl("/Vid1.webm", { headers: { range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    const head = await tpl("/Vid1.webm", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("10");
    expect(await head.text()).toBe("");
  });

  it("never serves a protected, pending or unknown file", async () => {
    await seedFile({ name: "Sec1.png", maxViews: 3 });
    await seedFile({ name: "Pend1.png", status: "pending" });
    for (const p of ["/Sec1.png", "/Pend1.png", "/Nope.png"]) {
      const res = await tpl(p);
      expect(res.status, p).toBe(404);
      expect(res.headers.get("cache-control"), p).toBe("private, no-store");
    }
  });

  it("is off when a files host is configured (production): /<name> is 404", async () => {
    await seedFile({ name: "Pub1.png" });
    expect((await call("https://nvld.dev/Pub1.png")).status).toBe(404);
    expect((await call("https://ss.nvld.dev/Pub1.png")).status).toBe(404);
  });
});

describe("template: no PURGE_ZONES, no purge", () => {
  it("purgeUrls is a no-op that succeeds without calling the API", async () => {
    const f = countingFetch();
    expect(await purgeUrls({ ...env, PURGE_ZONES: "" }, ["https://ss.someone.workers.dev/A.png"], f.impl)).toBe(true);
    expect(f.calls).toEqual([]);
  });

  it("deleting a public file calls no API and queues nothing", async () => {
    await seedFile({ name: "Pub1.png" });
    const f = countingFetch();
    const e = withDefaults({ ...env, ...TEMPLATE_VARS } as Env, HOST);
    expect(await deleteFile(e, "Pub1.png", Date.now(), f.impl)).toBe("deleted");
    expect(f.calls).toEqual([]);
    expect(await fileRow("Pub1.png")).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pending_purges").first<{ n: number }>())!.n).toBe(0);
  });

  it("the hourly job expires files with the URL vars unset (no request, no hosts) and queues nothing", async () => {
    await seedFile({ name: "Gone1.png", deletesAt: 1000 });
    const r = await runScheduled({ ...env, ...TEMPLATE_VARS } as Env, 5000);
    expect(r.expired).toBe(1);
    expect(await env.FILES.head("Gone1.png")).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pending_purges").first<{ n: number }>())!.n).toBe(0);
  });
});
