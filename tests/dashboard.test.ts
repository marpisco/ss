import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "../src/lib/password";
import { call, fileRow, linkRow, OWNER, resetDb, seedFile, seedLink, signIn, ZIPLINE_HASH } from "./helpers";

const SS = "https://ss.nvld.dev";
let session: { cookie: string; csrf: string };
let purgeCalls: { url: string; body: { files?: string[]; prefixes?: string[] } }[];

const get = (path: string, headers: Record<string, string> = {}) => call(`${SS}${path}`, { headers: { cookie: session.cookie, ...headers }, redirect: "manual" });
const post = (path: string, fields: Record<string, string> = {}, o: { csrf?: string | null; cookie?: string } = {}) => {
  const body = new URLSearchParams(fields);
  if (o.csrf !== null) body.set("csrf", o.csrf ?? session.csrf);
  return call(`${SS}${path}`, { method: "POST", body, headers: { cookie: o.cookie ?? session.cookie }, redirect: "manual" });
};

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const o of (await b.list()).objects) await b.delete(o.key);
  session = await signIn();
  purgeCalls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    purgeCalls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ success: true }));
  }) as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

describe("access", () => {
  it("redirects to /auth/login without a session, for GET and every POST route", async () => {
    await seedFile({ name: "A.png" });
    await seedLink({ code: "abc123" });
    const g = await call(`${SS}/dashboard`, { redirect: "manual" });
    expect(g.status).toBe(302);
    expect(g.headers.get("location")).toBe("/auth/login");
    for (const p of ["/dashboard/files/A.png/delete", "/dashboard/files/A.png/protection", "/dashboard/files/A.png/make-private", "/dashboard/files/A.png/make-public", "/dashboard/links", "/dashboard/links/1/delete", "/dashboard/links/1/protection", "/dashboard/tokens", "/dashboard/tokens/x/revoke"]) {
      const r = await call(`${SS}${p}`, { method: "POST", body: new URLSearchParams({ csrf: "csrf-token" }), redirect: "manual" });
      expect(r.status, p).toBe(302);
      expect(r.headers.get("location"), p).toBe("/auth/login");
    }
    expect((await call(`${SS}/dashboard/files/A.png/content`, { redirect: "manual" })).status).toBe(302);
    expect(await fileRow("A.png")).not.toBeNull();
  });

  it("a broken percent-encoding in a file path is a 404, not a 500", async () => {
    for (const p of ["/dashboard/files/%E0%A4%A", "/dashboard/files/%E0%A4%A/content", "/dashboard/files/%/delete"]) {
      const r = p.endsWith("/delete") ? await post(p) : await get(p);
      expect(r.status, p).toBe(404);
    }
  });

  it("every dashboard response is private, no-store", async () => {
    expect((await get("/dashboard")).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("files", () => {
  it("shows the empty list, not a 500, for a page number far beyond SQLite's integer range", async () => {
    await seedFile({ name: "A.png" });
    for (const page of ["99999999999999999999", "184467440737095516"]) {
      const r = await get(`/dashboard?page=${page}`);
      expect(r.status, page).toBe(200);
      expect(await r.text(), page).toContain("no files yet");
    }
  });

  it("lists only the owner's files, public and protected, newest first, and filters with ?q=", async () => {
    await seedFile({ name: "Old1.png", createdAt: 1000, originalName: "alpha.png" });
    await seedFile({ name: "New1.png", createdAt: 3000, originalName: "beta.png", passwordHash: ZIPLINE_HASH });
    await seedFile({ name: "Other.png", ownerId: "usr_OTHER", originalName: "gamma.png" });
    const html = await (await get("/dashboard")).text();
    expect(html.indexOf("New1.png")).toBeGreaterThan(-1);
    expect(html.indexOf("New1.png")).toBeLessThan(html.indexOf("Old1.png"));
    expect(html).not.toContain("Other.png");
    expect(html).toContain("password");
    const filtered = await (await get("/dashboard?q=alpha")).text();
    expect(filtered).toContain("Old1.png");
    expect(filtered).not.toContain("New1.png");
    expect(await (await get("/dashboard?q=zzz")).text()).toContain("no files");
  });

  it("escapes the search input and file names", async () => {
    await seedFile({ name: "A.png", originalName: '"><img src=x onerror=1>.png' });
    const html = await (await get('/dashboard?q="><script>1</script>')).text();
    expect(html).not.toContain("<script>1</script>");
    const all = await (await get("/dashboard")).text();
    expect(all).not.toContain("<img src=x");
    expect(all).toContain("&lt;img src=x onerror=1&gt;");
  });

  it("delete removes the file via deleteFile and needs CSRF", async () => {
    await seedFile({ name: "A.png" });
    expect((await post("/dashboard/files/A.png/delete", {}, { csrf: "wrong" })).status).toBe(403);
    expect(await fileRow("A.png")).not.toBeNull();
    expect((await post("/dashboard/files/A.png/delete", {}, { csrf: null })).status).toBe(403);
    const ok = await post("/dashboard/files/A.png/delete");
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/dashboard");
    expect(await fileRow("A.png")).toBeNull();
    expect(await env.FILES.head("A.png")).toBeNull();
    expect(purgeCalls.flatMap((c) => c.body.files ?? [])).toContain("https://nvld.dev/A.png");
  });

  it("another owner's file cannot be opened, deleted or protected", async () => {
    await seedFile({ name: "Theirs.png", ownerId: "usr_OTHER" });
    expect((await get("/dashboard/files/Theirs.png/content")).status).toBe(404);
    expect((await get("/dashboard/files/Theirs.png")).status).toBe(404);
    expect((await post("/dashboard/files/Theirs.png/delete")).status).toBe(404);
    expect((await post("/dashboard/files/Theirs.png/protection", { password: "x" })).status).toBe(404);
    expect(await fileRow("Theirs.png")).not.toBeNull();
  });

  it("content streams a protected file to its owner, sandboxed, and html is never served as html", async () => {
    await seedFile({ name: "Priv.txt", type: "text/plain; charset=utf-8", body: "<script>1</script>", passwordHash: ZIPLINE_HASH });
    const res = await get("/dashboard/files/Priv.txt/content");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<script>1</script>");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("content works for public files too, and honours Range", async () => {
    await seedFile({ name: "A.png", body: "0123456789" });
    const res = await get("/dashboard/files/A.png/content", { range: "bytes=0-3" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(await res.text()).toBe("0123");
  });
});

describe("protection from the dashboard", () => {
  it("setting a password on a public file moves it to ss-private, stores an argon2 hash and purges", async () => {
    await seedFile({ name: "A.png", body: "BYTES" });
    const res = await post("/dashboard/files/A.png/protection", { action: "save", password: "hunter2" });
    expect(res.status).toBe(303);
    expect(await env.FILES.head("A.png")).toBeNull();
    expect(await (await env.PRIVATE.get("A.png"))!.text()).toBe("BYTES");
    const row = (await fileRow("A.png"))!;
    expect(row.private).toBe(1);
    expect(String(row.password_hash)).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    expect(await verifyPassword("hunter2", String(row.password_hash))).toBe(true);
    expect(purgeCalls.flatMap((c) => c.body.files ?? [])).toContain("https://nvld.dev/A.png");
    expect((await call(`${SS}/raw/A.png`, { redirect: "manual" })).status).toBe(404);
  });

  it("setting only a view limit protects the file too", async () => {
    await seedFile({ name: "A.png" });
    await post("/dashboard/files/A.png/protection", { action: "save", max_views: "3" });
    const row = (await fileRow("A.png"))!;
    expect(row).toMatchObject({ private: 1, max_views: 3, password_hash: null });
    expect(await env.FILES.head("A.png")).toBeNull();
  });

  it("removing the last protection moves the object back to ss-files with the public cache header", async () => {
    await seedFile({ name: "A.png", passwordHash: ZIPLINE_HASH, body: "BYTES" });
    await post("/dashboard/files/A.png/protection", { action: "remove_password" });
    expect(await env.PRIVATE.head("A.png")).toBeNull();
    const obj = await env.FILES.head("A.png");
    expect(obj?.httpMetadata?.cacheControl).toBe("public, max-age=86400");
    expect(await fileRow("A.png")).toMatchObject({ private: 0, password_hash: null });
  });

  it("removing the password keeps a view limit protecting the file", async () => {
    await seedFile({ name: "A.png", passwordHash: ZIPLINE_HASH, maxViews: 5 });
    await post("/dashboard/files/A.png/protection", { action: "remove_password" });
    expect(await fileRow("A.png")).toMatchObject({ private: 1, password_hash: null, max_views: 5 });
    expect(await env.PRIVATE.head("A.png")).not.toBeNull();
    await post("/dashboard/files/A.png/protection", { action: "remove_limit" });
    expect(await fileRow("A.png")).toMatchObject({ private: 0, max_views: null });
    expect(await env.FILES.head("A.png")).not.toBeNull();
  });

  it("an invalid view limit is refused and changes nothing", async () => {
    await seedFile({ name: "A.png" });
    const res = await post("/dashboard/files/A.png/protection", { action: "save", max_views: "-2" });
    expect(res.status).toBe(400);
    expect(await fileRow("A.png")).toMatchObject({ private: 0 });
  });

  it("the detail page needs no secret in the HTML: it shows state, never the hash", async () => {
    await seedFile({ name: "A.png", passwordHash: ZIPLINE_HASH });
    const html = await (await get("/dashboard/files/A.png")).text();
    expect(html).not.toContain("argon2");
    expect(html).toContain("remove password");
  });
});

describe("make private and make public", () => {
  it("make private without a password, or with a mismatched confirmation, is refused and moves nothing", async () => {
    await seedFile({ name: "A.png" });
    expect((await post("/dashboard/files/A.png/make-private", { password: "", password_confirm: "" })).status).toBe(400);
    expect((await post("/dashboard/files/A.png/make-private", { password: "abc", password_confirm: "abd" })).status).toBe(400);
    expect(await env.FILES.head("A.png")).not.toBeNull();
    expect(await fileRow("A.png")).toMatchObject({ private: 0, password_hash: null });
    expect(purgeCalls).toHaveLength(0);
  });

  it("make private sets the argon2id password, moves the object to ss-private and purges the public URLs", async () => {
    await seedFile({ name: "A.png", body: "BYTES" });
    const res = await post("/dashboard/files/A.png/make-private", { password: "hunter2", password_confirm: "hunter2" });
    expect(res.status).toBe(303);
    expect(await env.FILES.head("A.png")).toBeNull();
    expect(await (await env.PRIVATE.get("A.png"))!.text()).toBe("BYTES");
    const row = (await fileRow("A.png"))!;
    expect(row.private).toBe(1);
    expect(String(row.password_hash)).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    expect(await verifyPassword("hunter2", String(row.password_hash))).toBe(true);
    expect(purgeCalls.flatMap((c) => c.body.files ?? []).sort()).toEqual([
      "https://nvld.dev/A.png", "https://nvld.dev/view/A.png",
    ]);
  });

  it("make public removes password and view limit and moves the object back", async () => {
    await seedFile({ name: "A.png", passwordHash: ZIPLINE_HASH, maxViews: 4, body: "BYTES" });
    expect((await post("/dashboard/files/A.png/make-public")).status).toBe(303);
    expect(await env.PRIVATE.head("A.png")).toBeNull();
    expect((await env.FILES.head("A.png"))?.httpMetadata?.cacheControl).toBe("public, max-age=86400");
    expect(await fileRow("A.png")).toMatchObject({ private: 0, password_hash: null, max_views: null });
  });

  it("make public purges the public URLs too, so cached 404s from the private time go away", async () => {
    await seedFile({ name: "A.png", passwordHash: ZIPLINE_HASH, body: "BYTES" });
    expect((await post("/dashboard/files/A.png/make-public")).status).toBe(303);
    expect(purgeCalls.flatMap((c) => c.body.files ?? []).sort()).toEqual([
      "https://nvld.dev/A.png", "https://nvld.dev/view/A.png",
    ]);
    expect(purgeCalls.flatMap((c) => c.body.prefixes ?? [])).toEqual(["nvld.dev/A.png"]);
  });

  it("both need CSRF and the owner", async () => {
    await seedFile({ name: "A.png" });
    await seedFile({ name: "B.png", passwordHash: ZIPLINE_HASH });
    await seedFile({ name: "Theirs.png", ownerId: "usr_OTHER" });
    expect((await post("/dashboard/files/A.png/make-private", { password: "x", password_confirm: "x" }, { csrf: "wrong" })).status).toBe(403);
    expect((await post("/dashboard/files/B.png/make-public", {}, { csrf: "wrong" })).status).toBe(403);
    expect(await fileRow("A.png")).toMatchObject({ private: 0 });
    expect(await fileRow("B.png")).toMatchObject({ private: 1 });
    expect((await post("/dashboard/files/Theirs.png/make-private", { password: "x", password_confirm: "x" })).status).toBe(404);
    expect((await post("/dashboard/files/Theirs.png/make-public")).status).toBe(404);
  });

  it("the detail page offers the matching action", async () => {
    await seedFile({ name: "A.png" });
    await seedFile({ name: "B.png", passwordHash: ZIPLINE_HASH });
    expect(await (await get("/dashboard/files/A.png")).text()).toContain("make private");
    const b = await (await get("/dashboard/files/B.png")).text();
    expect(b).toContain("make public");
    expect(b).not.toContain("make private");
  });
});

describe("rows", () => {
  it("each file row has open, edit and delete in that order, as buttons", async () => {
    await seedFile({ name: "A.png" });
    const html = await (await get("/dashboard")).text();
    const open = html.indexOf('class="d-btn d-btn--ghost" href="https://nvld.dev/view/A.png"');
    const edit = html.indexOf('href="/dashboard/files/A.png">edit');
    const del = html.indexOf(">delete</button>");
    expect(open).toBeGreaterThan(-1);
    expect(edit).toBeGreaterThan(open);
    expect(del).toBeGreaterThan(edit);
  });
  it("no window chrome anywhere", async () => {
    const html = await (await get("/dashboard")).text();
    expect(html).not.toContain("d-window");
  });
});

describe("links", () => {
  it("rejects a vanity the router cannot serve (leading - or _) and keeps a servable one", async () => {
    for (const vanity of ["-promo", "_promo", "a.b", "a".repeat(65)]) {
      const r = await post("/dashboard/links", { destination: "https://example.com/x", vanity });
      expect(r.status, vanity).toBe(400);
      expect(await r.text(), vanity).toContain("the vanity may only use letters, digits, - and _");
    }
    expect((await post("/dashboard/links", { destination: "https://example.com/x", vanity: "p-r_o1" })).status).toBe(303);
    expect((await call("https://nvld.dev/go/p-r_o1", { redirect: "manual" })).status).toBe(302);
  });

  it("creates a link with a vanity; rejects javascript: and a colliding vanity", async () => {
    expect((await post("/dashboard/links", { destination: "https://example.com/x", vanity: "docs" })).status).toBe(303);
    expect((await call(`https://nvld.dev/go/docs`, { redirect: "manual" })).headers.get("location")).toBe("https://example.com/x");
    expect((await post("/dashboard/links", { destination: "javascript:alert(1)" })).status).toBe(400);
    expect((await post("/dashboard/links", { destination: "https://example.com/y", vanity: "docs" })).status).toBe(409);
    expect((await post("/dashboard/links", { destination: "https://example.com/y", vanity: "bad vanity!" })).status).toBe(400);
  });

  it("lists and deletes only the owner's links", async () => {
    await seedLink({ code: "abc123" });
    await env.DB.prepare("INSERT INTO links (code, destination, owner_id, created_at) VALUES ('zzzzzz','https://o.test','usr_OTHER',1)").run();
    const html = await (await get("/dashboard/links")).text();
    expect(html).toContain("abc123");
    expect(html).not.toContain("zzzzzz");
    const other = (await env.DB.prepare("SELECT id FROM links WHERE code='zzzzzz'").first<{ id: number }>())!.id;
    expect((await post(`/dashboard/links/${other}/delete`)).status).toBe(404);
    const mine = (await env.DB.prepare("SELECT id FROM links WHERE code='abc123'").first<{ id: number }>())!.id;
    expect((await post(`/dashboard/links/${mine}/delete`)).status).toBe(303);
    expect(await linkRow("abc123")).toBeNull();
  });

  it("link rows have open, edit, delete and the edit page shows the protection form", async () => {
    await seedLink({ code: "abc123", vanity: "docs" });
    const id = (await env.DB.prepare("SELECT id FROM links").first<{ id: number }>())!.id;
    const list = await (await get("/dashboard/links")).text();
    expect(list).toContain(`href="https://nvld.dev/go/docs">open`);
    expect(list).toContain(`href="/dashboard/links/${id}">edit`);
    const detail = await get(`/dashboard/links/${id}`);
    expect(detail.status).toBe(200);
    expect(await detail.text()).toContain('name="max_views"');
    expect((await get("/dashboard/links/99999")).status).toBe(404);
  });

  it("sets and removes a password and a view limit on a link", async () => {
    await seedLink({ code: "abc123" });
    const id = (await env.DB.prepare("SELECT id FROM links").first<{ id: number }>())!.id;
    await post(`/dashboard/links/${id}/protection`, { action: "save", password: "pw", max_views: "2" });
    const row = (await linkRow("abc123"))!;
    expect(row).toMatchObject({ private: 1, max_views: 2 });
    expect(await verifyPassword("pw", String(row.password_hash))).toBe(true);
    await post(`/dashboard/links/${id}/protection`, { action: "remove_password" });
    await post(`/dashboard/links/${id}/protection`, { action: "remove_limit" });
    expect(await linkRow("abc123")).toMatchObject({ private: 0, password_hash: null, max_views: null });
  });
});

describe("tokens", () => {
  it("shows a new token once, stores only its SHA-256, and the token then uploads", async () => {
    const res = await post("/dashboard/tokens", { label: "laptop" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const html = await res.text();
    const token = html.match(/ssu_[A-Za-z0-9_-]{43}/)![0];
    const rows = (await env.DB.prepare("SELECT * FROM upload_tokens").all<Record<string, string>>()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(html).toContain("data:application/json");
    expect(decodeURIComponent(html)).toContain(`"authorization": "${token}"`);
    expect(await (await get("/dashboard/tokens")).text()).not.toContain(token);
    const up = await call(`${SS}/api/upload`, { method: "POST", body: "hi", headers: { authorization: token, "content-length": "2", "x-filename": "a.txt" } });
    expect(up.status).toBe(200);
  });

  it("revoking a token stops uploads", async () => {
    const html = await (await post("/dashboard/tokens", { label: "x" })).text();
    const token = html.match(/ssu_[A-Za-z0-9_-]{43}/)![0];
    const id = (await env.DB.prepare("SELECT id FROM upload_tokens").first<{ id: string }>())!.id;
    expect((await post(`/dashboard/tokens/${id}/revoke`)).status).toBe(303);
    const up = await call(`${SS}/api/upload`, { method: "POST", body: "hi", headers: { authorization: token, "content-length": "2" } });
    expect(up.status).toBe(401);
  });

  it("refuses an empty label", async () => {
    expect((await post("/dashboard/tokens", { label: "  " })).status).toBe(400);
  });
});

describe("sharex configs", () => {
  it("serve downloads with the placeholder token", async () => {
    for (const [p, name] of [["/dashboard/sharex/files.sxcu", "files"], ["/dashboard/sharex/links.sxcu", "links"]]) {
      const res = await get(p!);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain(`ss-${name}.sxcu`);
      const j = JSON.parse(await res.text()) as { Headers: Record<string, string> };
      expect(j.Headers.authorization).toBe("PASTE_YOUR_UPLOAD_TOKEN");
    }
  });
});

describe("nav", () => {
  it("the page carries a sign-out form with the CSRF token", async () => {
    const html = await (await get("/dashboard")).text();
    expect(html).toContain('action="/auth/logout"');
    expect(html).toContain('name="csrf" value="csrf-token"');
    expect(OWNER).toBeTruthy();
  });
});
