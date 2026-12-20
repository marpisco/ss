import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { makeUnlockCookie, makeViewGrant } from "../src/lib/unlock";
import { call, configuredLimiter, fileRow, linkRow, resetDb, seedFile, seedLink, ZIPLINE_HASH, ZIPLINE_PASSWORD } from "./helpers";

// share links live on nvld.dev; the app host only redirects them (see tests/share-host.test.ts)
const SS = "https://nvld.dev";
const APP = "https://ss.nvld.dev";
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
const unlockWith = (name: string, password = ZIPLINE_PASSWORD) =>
  call(`${SS}/view/${name}`, { method: "POST", body: new URLSearchParams({ password }), redirect: "manual" });

beforeEach(resetDb);

describe("/u, and no /raw or /r", () => {
  it("/u/<name> 302s to /view/<name> with no-store for a public file", async () => {
    await seedFile({ name: "Pub1.png" });
    const res = await call(`${SS}/u/Pub1.png`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/view/Pub1.png");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("/u/<name> also leads to /view for a protected file (the password form lives there)", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    expect((await call(`${SS}/u/Sec1.png`, { redirect: "manual" })).status).toBe(302);
  });

  it("is a clean 404 for a pending file and an unknown name, at every step", async () => {
    await seedFile({ name: "Pend1.png", status: "pending" });
    for (const p of ["/u/Pend1.png", "/view/Pend1.png", "/raw/Pend1.png", "/r/Pend1.png", "/u/Nope.png", "/view/Nope.png", "/raw/Nope.png"]) {
      expect((await call(`${SS}${p}`, { redirect: "manual" })).status, p).toBe(404);
    }
  });

  it("/raw and /r are 404 on both hosts, HEAD too: old Zipline links move by a Cloudflare redirect rule, not the Worker", async () => {
    await seedFile({ name: "Pub1.png" });
    for (const host of [APP, SS]) {
      for (const [p, m] of [["/raw/Pub1.png", "GET"], ["/r/Pub1.png", "GET"], ["/raw/Pub1.png", "HEAD"]] as const) {
        const res = await call(`${host}${p}`, { method: m, redirect: "manual" });
        expect(res.status, `${m} ${host}${p}`).toBe(404);
        expect(res.headers.get("location")).toBeNull();
      }
    }
  });

  it("/raw never exposes a protected file", async () => {
    await seedFile({ name: "Sec1.png", maxViews: 3 });
    expect((await call(`${SS}/raw/Sec1.png`, { redirect: "manual" })).status).toBe(404);
    expect((await call(`${SS}/r/Sec1.png`, { redirect: "manual" })).status).toBe(404);
  });

  it("names with odd bytes or case are 404, never 500", async () => {
    await seedFile({ name: "Pub1.png" });
    for (const p of ["/view/..%2Fx", "/raw/a%00b", "/view/pub1.png", "/view/Pub1.png/", "/u/%E0%A4%A", "/view/%22%3E"]) {
      const s = (await call(`${SS}${p}`, { redirect: "manual" })).status;
      expect(s, p).toBe(404);
    }
  });
});

describe("/go", () => {
  it("302s by code and by vanity, counts, and is no-store", async () => {
    await seedLink({ code: "abc123", vanity: "docs" });
    for (const k of ["abc123", "docs"]) {
      const res = await call(`${SS}/go/${k}`, { redirect: "manual" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("https://example.com/x");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect((await linkRow("abc123"))?.views).toBe(2);
  });

  it("disabled link is 404; a link at its view limit is 404", async () => {
    await seedLink({ code: "off111", enabled: false });
    await seedLink({ code: "lim111", maxViews: 1, views: 1 });
    expect((await call(`${SS}/go/off111`, { redirect: "manual" })).status).toBe(404);
    expect((await call(`${SS}/go/lim111`, { redirect: "manual" })).status).toBe(404);
  });

  it("a link with only a view limit redirects and counts until the limit", async () => {
    await seedLink({ code: "lim222", maxViews: 1 });
    expect((await call(`${SS}/go/lim222`, { redirect: "manual" })).status).toBe(302);
    expect((await call(`${SS}/go/lim222`, { redirect: "manual" })).status).toBe(404);
  });

  it("HEAD on a view-limited link never gives the destination and counts nothing", async () => {
    await seedLink({ code: "lim333", maxViews: 1 });
    await seedLink({ code: "lim444", maxViews: 1, views: 1 });
    const fresh = await call(`${SS}/go/lim333`, { method: "HEAD", redirect: "manual" });
    expect(fresh.status).toBe(405);
    expect(fresh.headers.get("location")).toBeNull();
    expect(fresh.headers.get("allow")).toBe("GET, POST");
    const usedUp = await call(`${SS}/go/lim444`, { method: "HEAD", redirect: "manual" });
    expect(usedUp.status).toBe(404);
    expect(usedUp.headers.get("location")).toBeNull();
    expect((await linkRow("lim333"))?.views).toBe(0);
    expect((await linkRow("lim444"))?.views).toBe(1);
    // GET still works once for the fresh one
    expect((await call(`${SS}/go/lim333`, { redirect: "manual" })).status).toBe(302);
  });

  it("a password link shows the form, then redirects after the right password", async () => {
    await seedLink({ code: "pw1234", passwordHash: ZIPLINE_HASH });
    const form = await call(`${SS}/go/pw1234`, { redirect: "manual" });
    expect(form.status).toBe(200);
    expect(await form.text()).toContain('type="password"');
    const bad = await call(`${SS}/go/pw1234`, { method: "POST", body: new URLSearchParams({ password: "nope" }), redirect: "manual" });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("set-cookie")).toBeNull();
    const ok = await call(`${SS}/go/pw1234`, { method: "POST", body: new URLSearchParams({ password: ZIPLINE_PASSWORD }), redirect: "manual" });
    expect(ok.status).toBe(303);
    const cookie = ok.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    const open = await call(`${SS}/go/pw1234`, { headers: { cookie: cookie.split(";")[0]! }, redirect: "manual" });
    expect(open.status).toBe(302);
    expect(open.headers.get("location")).toBe("https://example.com/x");
    expect((await linkRow("pw1234"))?.views).toBe(1);
  });
});

describe("/view page", () => {
  it("counts exactly one view per load; /raw and /u do not count", async () => {
    await seedFile({ name: "Pub1.png" });
    await call(`${SS}/view/Pub1.png`);
    await call(`${SS}/view/Pub1.png`);
    await call(`${SS}/raw/Pub1.png`, { redirect: "manual" });
    await call(`${SS}/u/Pub1.png`, { redirect: "manual" });
    expect((await fileRow("Pub1.png"))?.views).toBe(2);
  });

  it("image: <img> on nvld.dev and OpenGraph/Twitter tags", async () => {
    await seedFile({ name: "Pub1.png" });
    const res = await call(`${SS}/view/Pub1.png`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<img src="https://nvld.dev/Pub1.png"');
    expect(html).toContain('<meta property="og:image" content="https://nvld.dev/Pub1.png">');
    expect(html).toContain('<meta property="og:url" content="https://nvld.dev/view/Pub1.png">');
    expect(html).toContain('<meta property="twitter:card" content="summary_large_image">');
    expect(html).toContain('<link rel="stylesheet" href="/_design/');
  });

  it("video and audio use controls and og:video / og:audio", async () => {
    await seedFile({ name: "Vid1.webm", type: "video/webm" });
    await seedFile({ name: "Aud1.mp3", type: "audio/mpeg" });
    const v = await (await call(`${SS}/view/Vid1.webm`)).text();
    expect(v).toContain("<video controls");
    expect(v).toContain('property="og:video"');
    expect(v).toContain('content="video/webm"');
    const a = await (await call(`${SS}/view/Aud1.mp3`)).text();
    expect(a).toContain("<audio controls");
    expect(a).toContain('property="og:audio"');
  });

  it("a file with no preview still shows name and download link", async () => {
    await seedFile({ name: "Big1.zip", type: "application/zip" });
    const html = await (await call(`${SS}/view/Big1.zip`)).text();
    expect(html).toContain("download");
    expect(html).not.toContain("<img");
  });

  it("text: escaped preview, and a truncated notice over 64 KiB", async () => {
    await seedFile({ name: "Txt1.txt", type: "text/plain; charset=utf-8", body: "<script>alert(1)</script>" });
    const html = await (await call(`${SS}/view/Txt1.txt`)).text();
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    await resetDb();
    await seedFile({ name: "Txt1.txt", type: "text/plain; charset=utf-8", body: "a".repeat(70000) });
    const big = await (await call(`${SS}/view/Txt1.txt`)).text();
    expect(big).toContain("preview truncated");
    expect(big.length).toBeLessThan(80000);
  });

  it("escapes the original name", async () => {
    await seedFile({ name: "Pub1.png", originalName: '"><img src=x onerror=1>.png' });
    const html = await (await call(`${SS}/view/Pub1.png`)).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=1&gt;");
  });

  it("caches the rendered public page: second load skips rendering but still counts", async () => {
    await seedFile({ name: "Pub1.png" });
    const first = await call(`${SS}/view/Pub1.png`);
    expect(first.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=600");
    expect(first.headers.get("x-ss-cache")).toBe("miss");
    const firstHtml = await first.text();
    // change the row behind the cache: a hit must still show the cached page
    await env.DB.prepare("UPDATE files SET original_name='changed.png' WHERE name='Pub1.png'").run();
    const second = await call(`${SS}/view/Pub1.png?utm=1`);
    expect(second.headers.get("x-ss-cache")).toBe("hit");
    expect(await second.text()).toBe(firstHtml);
    expect((await fileRow("Pub1.png"))?.views).toBe(2);
  });

  it("a text file's view page holds the preview, so it is never cached", async () => {
    await seedFile({ name: "Txt1.txt", type: "text/plain; charset=utf-8", body: "hello" });
    const first = await call(`${SS}/view/Txt1.txt`);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(await caches.default.match(new Request(`${SS}/view/Txt1.txt`))).toBeUndefined();
    expect((await call(`${SS}/view/Txt1.txt`)).headers.get("x-ss-cache")).toBe("miss");
    expect((await fileRow("Txt1.txt"))?.views).toBe(2);
  });

  it("does not count HEAD requests", async () => {
    await seedFile({ name: "Pub1.png" });
    await call(`${SS}/view/Pub1.png`, { method: "HEAD" });
    expect((await fileRow("Pub1.png"))?.views).toBe(0);
  });

  it("a never-imported old name is a clean 404", async () => {
    expect((await call(`${SS}/u/Old999.png`, { redirect: "manual" })).status).toBe(404);
  });
});

describe("protected files", () => {
  it("password: form first, no preview leak, never cached", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH, originalName: "secret-name.png" });
    const res = await call(`${SS}/view/Sec1.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const html = await res.text();
    expect(html).toContain('type="password"');
    expect(html).not.toContain("secret-name.png");
    expect((await fileRow("Sec1.png"))?.views).toBe(0);
  });

  it("wrong password: form with error, no cookie; right password: cookie, then the page and the bytes", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH, body: "SECRETBYTES" });
    const bad = await call(`${SS}/view/Sec1.png`, { method: "POST", body: new URLSearchParams({ password: "nope" }) });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("set-cookie")).toBeNull();
    expect(await bad.text()).toContain("wrong password");
    const ok = await call(`${SS}/view/Sec1.png`, { method: "POST", body: new URLSearchParams({ password: ZIPLINE_PASSWORD }), redirect: "manual" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/view/Sec1.png");
    const setCookie = ok.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Max-Age=3600/);
    const cookie = setCookie.split(";")[0]!;
    const page = await call(`${SS}/view/Sec1.png`, { headers: { cookie } });
    const grant = cookieOf(page);
    const html = await page.text();
    expect(html).toContain('src="/view/Sec1.png/file"');
    expect(html).not.toContain("og:image");
    expect((await fileRow("Sec1.png"))?.views).toBe(1);
    const file = await call(`${SS}/view/Sec1.png/file`, { headers: { cookie: grant } });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("SECRETBYTES");
    expect(file.headers.get("cache-control")).toBe("private, no-store");
    expect(file.headers.get("content-security-policy")).toBe("sandbox");
  });

  it("/view/<name>/file of a file that is public now 303s to its public bytes, never cached (protection can come back)", async () => {
    await seedFile({ name: "Pub1.png" });
    const res = await call(`${SS}/view/Pub1.png/file`, { redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://nvld.dev/Pub1.png");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the cookie for file A does not open file B", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    await seedFile({ name: "Sec2.png", passwordHash: ZIPLINE_HASH });
    const ok = await call(`${SS}/view/Sec1.png`, { method: "POST", body: new URLSearchParams({ password: ZIPLINE_PASSWORD }), redirect: "manual" });
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    const b = await call(`${SS}/view/Sec2.png/file`, { headers: { cookie }, redirect: "manual" });
    expect(b.status).toBe(303);
    const bPage = await call(`${SS}/view/Sec2.png`, { headers: { cookie } });
    expect(await bPage.text()).toContain('type="password"');
  });

  it("a forged or expired cookie opens nothing", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const ok = await call(`${SS}/view/Sec1.png`, { method: "POST", body: new URLSearchParams({ password: ZIPLINE_PASSWORD }), redirect: "manual" });
    const [name] = ok.headers.get("set-cookie")!.split(";")[0]!.split("=");
    const forged = `${name}=${Math.floor(Date.now() / 1000) + 3600}.AAAA`;
    expect((await call(`${SS}/view/Sec1.png/file`, { headers: { cookie: forged }, redirect: "manual" })).status).toBe(303);
    const expired = `${name}=1.AAAA`;
    expect((await call(`${SS}/view/Sec1.png/file`, { headers: { cookie: expired }, redirect: "manual" })).status).toBe(303);
  });

  it("changing the password invalidates old cookies and grants", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const cookie = cookieOf(await unlockWith("Sec1.png"));
    const grant = cookieOf(await call(`${SS}/view/Sec1.png`, { headers: { cookie } }));
    await env.DB.prepare("UPDATE files SET password_hash=? WHERE name='Sec1.png'").bind(ZIPLINE_HASH.replace("dTa5", "dTa6")).run();
    expect(await (await call(`${SS}/view/Sec1.png`, { headers: { cookie } })).text()).toContain('type="password"');
    expect((await call(`${SS}/view/Sec1.png/file`, { headers: { cookie: grant }, redirect: "manual" })).status).toBe(303);
  });

  it("rate limits password attempts: 429 after 5 per minute for one IP and file", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    // In-memory limiter (the limit configured in wrangler.jsonc) so this test checks what the Worker does with the binding's answer,
    // not the wall-clock minute the real binding counts in.
    const PASSWORD_LIMITER = configuredLimiter("PASSWORD_LIMITER");
    const post = (ip: string) => call(`${SS}/view/Sec1.png`, {
      method: "POST", body: new URLSearchParams({ password: "nope" }), headers: { "cf-connecting-ip": ip },
    }, { PASSWORD_LIMITER });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await post("203.0.113.9")).status);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    expect((await post("203.0.113.10")).status).toBe(401);
    // the per-IP budget is per file: the limited address can still try another file
    await seedFile({ name: "Sec2.png", passwordHash: ZIPLINE_HASH });
    const otherFile = await call(`${SS}/view/Sec2.png`, {
      method: "POST", body: new URLSearchParams({ password: "nope" }), headers: { "cf-connecting-ip": "203.0.113.9" },
    }, { PASSWORD_LIMITER });
    expect(otherFile.status).toBe(401);
  });

  it("rate limits per target as well: 20 attempts per minute on one file, whatever the address", async () => {
    await seedFile({ name: "Tgt1.png", passwordHash: ZIPLINE_HASH });
    // no password field: refused before argon2, so the test stays fast; the limiters still count it
    // in-memory limiters at the limits configured in wrangler.jsonc (see configuredLimiter)
    const limiters = { PASSWORD_LIMITER: configuredLimiter("PASSWORD_LIMITER"), PASSWORD_TARGET_LIMITER: configuredLimiter("PASSWORD_TARGET_LIMITER") };
    const attempt = (i: number) => call(`${SS}/view/Tgt1.png`, {
      method: "POST", body: new URLSearchParams({}), headers: { "cf-connecting-ip": `192.0.2.${i}` },
    }, limiters);
    const statuses: number[] = [];
    for (let i = 1; i <= 21; i++) statuses.push((await attempt(i)).status);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401));
    expect(statuses[20]).toBe(429);
    // the target budget is per file: another file, from a fresh address, still has all of its own
    await seedFile({ name: "Tgt2.png", passwordHash: ZIPLINE_HASH });
    const otherFile = await call(`${SS}/view/Tgt2.png`, {
      method: "POST", body: new URLSearchParams({}), headers: { "cf-connecting-ip": "192.0.2.200" },
    }, limiters);
    expect(otherFile.status).toBe(401);
  });

  it("keys IPv6 addresses by their /64", async () => {
    await seedFile({ name: "Six1.png", passwordHash: ZIPLINE_HASH });
    const limiters = { PASSWORD_LIMITER: configuredLimiter("PASSWORD_LIMITER") };
    const attempt = (ip: string) => call(`${SS}/view/Six1.png`, {
      method: "POST", body: new URLSearchParams({}), headers: { "cf-connecting-ip": ip },
    }, limiters);
    const statuses: number[] = [];
    for (const ip of ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:0db8:0001:0002:0:0:0:3", "2001:db8:1:2:aaaa::4", "2001:db8:1:2::5"]) {
      statuses.push((await attempt(ip)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401]);
    expect((await attempt("2001:db8:1:2:ffff:ffff:ffff:ffff")).status).toBe(429);
    expect((await attempt("2001:db8:1:3::1")).status).toBe(401);
  });

  it("view limit only: opens without a password, counts per load, 404 at the limit, bytes still reachable inside the visit", async () => {
    await seedFile({ name: "Lim1.png", maxViews: 2, body: "LIMBYTES" });
    const first = await call(`${SS}/view/Lim1.png`);
    expect(first.status).toBe(200);
    expect(first.headers.get("set-cookie")).toMatch(/^__Host-ss_g_.*Max-Age=300/);
    const cookie = cookieOf(first);
    expect((await call(`${SS}/view/Lim1.png/file`, { headers: { cookie } })).status).toBe(200);
    expect((await call(`${SS}/view/Lim1.png`)).status).toBe(200);
    expect((await call(`${SS}/view/Lim1.png`)).status).toBe(404);
    expect((await fileRow("Lim1.png"))?.views).toBe(2);
    expect((await call(`${SS}/view/Lim1.png/file`, { redirect: "manual" })).status).toBe(303);
  });

  it("serves Range from the private bucket", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH, body: "0123456789" });
    const cookie = cookieOf(await unlockWith("Sec1.png"));
    const grant = cookieOf(await call(`${SS}/view/Sec1.png`, { headers: { cookie } }));
    const res = await call(`${SS}/view/Sec1.png/file`, { headers: { cookie: grant, range: "bytes=2-5" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await res.text()).toBe("2345");
  });

  it("password + limit: the password alone never opens /file; only the counted view's grant does", async () => {
    await seedFile({ name: "Pl1.png", passwordHash: ZIPLINE_HASH, maxViews: 2, body: "PLBYTES" });
    const unlock = cookieOf(await unlockWith("Pl1.png"));
    expect((await call(`${SS}/view/Pl1.png/file`, { headers: { cookie: unlock }, redirect: "manual" })).status).toBe(303);
    expect((await fileRow("Pl1.png"))?.views).toBe(0);
    const page = await call(`${SS}/view/Pl1.png`, { headers: { cookie: unlock } });
    expect(page.status).toBe(200);
    expect((await fileRow("Pl1.png"))?.views).toBe(1);
    const file = await call(`${SS}/view/Pl1.png/file`, { headers: { cookie: cookieOf(page) } });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("PLBYTES");
    // a second password POST renews the unlock cookie but counts nothing and opens no bytes
    const again = cookieOf(await unlockWith("Pl1.png"));
    expect((await fileRow("Pl1.png"))?.views).toBe(1);
    expect((await call(`${SS}/view/Pl1.png/file`, { headers: { cookie: again }, redirect: "manual" })).status).toBe(303);
  });

  it("limit only: no 1 h unlock cookie; /file without the grant is refused", async () => {
    await seedFile({ name: "Lim2.png", maxViews: 5 });
    const page = await call(`${SS}/view/Lim2.png`);
    expect(page.headers.get("set-cookie")).not.toMatch(/__Host-ss_u_/);
    expect(page.headers.get("set-cookie")).not.toMatch(/Max-Age=3600/);
    expect((await call(`${SS}/view/Lim2.png/file`, { redirect: "manual" })).status).toBe(303);
  });

  it("a grant for file A does not open file B", async () => {
    await seedFile({ name: "GrA.png", maxViews: 5 });
    await seedFile({ name: "GrB.png", maxViews: 5 });
    const a = cookieOf(await call(`${SS}/view/GrA.png`));
    const b = cookieOf(await call(`${SS}/view/GrB.png`));
    expect((await call(`${SS}/view/GrB.png/file`, { headers: { cookie: a }, redirect: "manual" })).status).toBe(303);
    const aValueUnderBName = `${b.split("=")[0]}=${a.split("=").slice(1).join("=")}`;
    expect((await call(`${SS}/view/GrB.png/file`, { headers: { cookie: aValueUnderBName }, redirect: "manual" })).status).toBe(303);
    expect((await call(`${SS}/view/GrB.png/file`, { headers: { cookie: b } })).status).toBe(200);
  });

  it("an expired grant opens nothing", async () => {
    await seedFile({ name: "Exp1.png", maxViews: 5 });
    const target = { kind: "f", key: "Exp1.png", passwordHash: null } as const;
    const stale = (await makeViewGrant(env, target, Date.now() - 10 * 60 * 1000)).split(";")[0]!;
    expect((await call(`${SS}/view/Exp1.png/file`, { headers: { cookie: stale }, redirect: "manual" })).status).toBe(303);
    const fresh = (await makeViewGrant(env, target, Date.now())).split(";")[0]!;
    expect((await call(`${SS}/view/Exp1.png/file`, { headers: { cookie: fresh } })).status).toBe(200);
  });

  it("unlock cookies and grants are signed with UNLOCK_SECRET, nothing else", async () => {
    await seedFile({ name: "Us1.png", passwordHash: ZIPLINE_HASH });
    const target = { kind: "f", key: "Us1.png", passwordHash: ZIPLINE_HASH } as const;
    // an own property on a child object: assigning through the env proxy would change the real binding
    const otherSecret = Object.create(env, { UNLOCK_SECRET: { value: "not-the-unlock-secret" } }) as Env;
    expect(env.UNLOCK_SECRET).not.toBe(otherSecret.UNLOCK_SECRET);
    const grant = (await makeViewGrant(otherSecret, target, Date.now())).split(";")[0]!;
    expect((await call(`${SS}/view/Us1.png/file`, { headers: { cookie: grant }, redirect: "manual" })).status).toBe(303);
    const unlock = (await makeUnlockCookie(otherSecret, target, Date.now())).split(";")[0]!;
    expect(await (await call(`${SS}/view/Us1.png`, { headers: { cookie: unlock } })).text()).toContain('type="password"');
  });

  it("/file is refused once views exceed max_views, even with a valid grant", async () => {
    await seedFile({ name: "Over1.png", maxViews: 1 });
    const grant = cookieOf(await call(`${SS}/view/Over1.png`));
    await env.DB.prepare("UPDATE files SET views=2 WHERE name='Over1.png'").run();
    expect((await call(`${SS}/view/Over1.png/file`, { headers: { cookie: grant }, redirect: "manual" })).status).toBe(404);
  });

  it("a protected file is never reachable through the public bucket paths", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    expect(await env.FILES.head("Sec1.png")).toBeNull();
    expect(await env.PRIVATE.head("Sec1.png")).not.toBeNull();
  });
});
