import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, fileRow, OWNER, resetDb, signIn } from "./helpers";

const APP = "https://ss.nvld.dev";
const SHARE = "https://nvld.dev";
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
let session: { cookie: string; csrf: string };

type UploadOpts = { csrf?: string | null; origin?: string | null; cookie?: string | null; headers?: Record<string, string> };

/** The page's upload request: raw body, CSRF token in a header, Origin of the app. */
function upload(body: Uint8Array | string, o: UploadOpts = {}): Promise<Response> {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const headers: Record<string, string> = { "content-length": String(bytes.length), "x-filename": "shot.png", ...o.headers };
  if (o.csrf !== null) headers["x-csrf-token"] = o.csrf ?? session.csrf;
  if (o.origin !== null) headers.origin = o.origin ?? APP;
  if (o.cookie !== null) headers.cookie = o.cookie ?? session.cookie;
  return call(`${APP}/dashboard/upload`, { method: "POST", body: bytes, headers, redirect: "manual" });
}
const rows = async () => (await env.DB.prepare("SELECT * FROM files").all<Record<string, unknown>>()).results;
const keys = async (b: R2Bucket) => (await b.list()).objects.map((o) => o.key);

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const k of await keys(b)) await b.delete(k);
  session = await signIn();
  vi.spyOn(globalThis, "fetch").mockImplementation((async () => new Response(JSON.stringify({ success: true }))) as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

describe("refused", () => {
  it("401 without a session: JSON, not a redirect, and nothing stored", async () => {
    const res = await upload(png, { cookie: null });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "signed_out" });
    expect(await rows()).toHaveLength(0);
  });

  it("403 with a wrong or missing CSRF token", async () => {
    for (const csrf of ["wrong", null]) {
      const res = await upload(png, { csrf });
      expect(res.status, String(csrf)).toBe(403);
      expect(await res.json()).toEqual({ error: "refused" });
    }
    expect(await rows()).toHaveLength(0);
    expect(await keys(env.FILES)).toHaveLength(0);
  });

  it("403 when Origin is missing or is not the app origin", async () => {
    for (const origin of [null, "https://nvld.dev", "https://evil.example", "null"]) {
      expect((await upload(png, { origin })).status, String(origin)).toBe(403);
    }
    expect(await rows()).toHaveLength(0);
  });

  it("only POST", async () => {
    const res = await call(`${APP}/dashboard/upload`, { headers: { cookie: session.cookie } });
    expect(res.status).toBe(404);
  });

  it("is not served on the share host", async () => {
    const res = await call(`${SHARE}/dashboard/upload`, {
      method: "POST", body: png, headers: { cookie: session.cookie, "x-csrf-token": session.csrf, origin: APP },
    });
    expect(res.status).toBe(404);
  });

  it("X-Protected other than 1 is a 400, never a silent public upload", async () => {
    const res = await upload(png, { headers: { "x-protected": "true" } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad_protected_header" });
    expect(await rows()).toHaveLength(0);
  });
});

describe("limits, same as /api/upload", () => {
  it("413 over 100 MB before the body is read", async () => {
    const body = new ReadableStream({ pull() { throw new Error("body was read"); } });
    const res = await call(`${APP}/dashboard/upload`, {
      method: "POST", body, duplex: "half",
      headers: { cookie: session.cookie, "x-csrf-token": session.csrf, origin: APP, "content-length": String(100 * 1024 * 1024 + 1) },
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
    expect(await rows()).toHaveLength(0);
  });

  it("411 without a length, 400 for an empty body", async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(png); c.close(); } });
    const chunked = await call(`${APP}/dashboard/upload`, {
      method: "POST", body, duplex: "half", headers: { cookie: session.cookie, "x-csrf-token": session.csrf, origin: APP },
    } as RequestInit);
    expect(chunked.status).toBe(411);
    expect((await upload("")).status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it("random name with the extension of X-Filename; html is stored as text/plain", async () => {
    const res = await upload("<script>1</script>", { headers: { "x-filename": "page.html", "x-protected": "1" } });
    const { name } = (await res.json()) as { name: string };
    expect(name).toMatch(/^[A-Za-z0-9]{6}\.html$/);
    expect((await env.PRIVATE.head(name))!.httpMetadata?.contentType).toBe("text/plain; charset=utf-8");
    expect(await fileRow(name)).toMatchObject({ type: "text/plain; charset=utf-8", original_name: "page.html" });
  });

  it("a percent-encoded X-Filename keeps its UTF-8 original name", async () => {
    const res = await upload(png, { headers: { "x-filename": "caf%C3%A9.png" } });
    const { name } = (await res.json()) as { name: string };
    expect((await fileRow(name))!.original_name).toBe("café.png");
  });

  it("a row that disappears during a protected upload discards the private object", async () => {
    const realPut = env.PRIVATE.put.bind(env.PRIVATE);
    (env.PRIVATE as { put: unknown }).put = async (...args: Parameters<R2Bucket["put"]>) => {
      await env.DB.prepare("DELETE FROM files").run();
      return realPut(...args);
    };
    try {
      const res = await upload(png, { headers: { "x-protected": "1" } });
      expect(res.status).toBe(500);
    } finally {
      (env.PRIVATE as { put: unknown }).put = realPut;
    }
    expect(await keys(env.PRIVATE)).toHaveLength(0);
    expect(await keys(env.FILES)).toHaveLength(0);
  });
});

describe("public upload", () => {
  it("without X-Protected the file goes to ss-files like a ShareX upload", async () => {
    const res = await upload(png, { headers: { "content-type": "image/png" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { name: string; url: string; private: boolean };
    expect(body.name).toMatch(/^[A-Za-z0-9]{6}\.png$/);
    expect(body.url).toBe(`${SHARE}/u/${body.name}`);
    expect(body.private).toBe(false);
    const obj = await env.FILES.get(body.name);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(png);
    expect(obj!.httpMetadata?.cacheControl).toBe("public, max-age=86400");
    expect(await keys(env.PRIVATE)).toHaveLength(0);
    expect(await fileRow(body.name)).toMatchObject({ status: "ready", private: 0, size: png.length, owner_id: OWNER, original_name: "shot.png" });
  });
});

describe("protected upload", () => {
  it("lands in ss-private only, as a ready private row with no password and no limit yet", async () => {
    const res = await upload(png, { headers: { "x-protected": "1" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; url: string; private: boolean };
    expect(body.private).toBe(true);
    expect(body.url).toBe(`${SHARE}/u/${body.name}`);
    expect(await keys(env.FILES)).toHaveLength(0);
    const obj = await env.PRIVATE.get(body.name);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(png);
    expect(obj!.httpMetadata?.cacheControl).toBeUndefined();
    expect(await fileRow(body.name)).toMatchObject({ status: "ready", private: 1, password_hash: null, max_views: null });
  });

  it("is unreachable on the share host until protection is set, and never touches a cache", async () => {
    const { name } = (await (await upload(png, { headers: { "x-protected": "1" } })).json()) as { name: string };
    for (const p of [`/view/${name}`, `/view/${name}/file`]) {
      const res = await call(`${SHARE}${p}`, { redirect: "manual" });
      expect(res.status, p).toBe(404);
    }
    expect((await call(`${SHARE}/view/${name}`, { method: "POST", body: new URLSearchParams({ password: "x" }), redirect: "manual" })).status).toBe(404);
    expect(await caches.default.match(new Request(`${SHARE}/view/${name}`))).toBeUndefined();
    expect(await env.FILES.head(name)).toBeNull();
    expect((await fileRow(name))!.views).toBe(0);
  });

  it("the owner can still open it from the dashboard", async () => {
    const { name } = (await (await upload(png, { headers: { "x-protected": "1" } })).json()) as { name: string };
    const res = await call(`${APP}/dashboard/files/${name}/content`, { headers: { cookie: session.cookie } });
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
  });
});

/** The page's second request: a form POST with the protection, so the password stays in the body. */
function protect(name: string, fields: Record<string, string>, o: { csrf?: string; cookie?: string | null } = {}): Promise<Response> {
  const body = new URLSearchParams({ csrf: o.csrf ?? session.csrf, ...fields });
  const headers: Record<string, string> = { origin: APP };
  if (o.cookie !== null) headers.cookie = o.cookie ?? session.cookie;
  return call(`${APP}/dashboard/files/${encodeURIComponent(name)}/protect`, { method: "POST", body, headers, redirect: "manual" });
}
async function sealedUpload(body: Uint8Array | string = png): Promise<string> {
  const res = await upload(body, { headers: { "x-protected": "1" } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { name: string }).name;
}
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

describe("protection after a protected upload", () => {
  it("a password makes the file reachable through the existing unlock flow, and only with that password", async () => {
    const name = await sealedUpload("SECRET BYTES");
    const res = await protect(name, { password: "hunter2", password_confirm: "hunter2", max_views: "" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ access: "password" });
    const row = (await fileRow(name))!;
    expect(row).toMatchObject({ private: 1, max_views: null });
    expect(String(row.password_hash)).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    expect(await keys(env.FILES)).toHaveLength(0);

    const locked = await call(`${SHARE}/view/${name}`);
    expect(locked.status).toBe(200);
    expect(await locked.text()).toContain("is protected by a password");
    const wrong = await call(`${SHARE}/view/${name}`, { method: "POST", body: new URLSearchParams({ password: "nope" }), redirect: "manual" });
    expect(wrong.status).toBe(401);
    const right = await call(`${SHARE}/view/${name}`, { method: "POST", body: new URLSearchParams({ password: "hunter2" }), redirect: "manual" });
    expect(right.status).toBe(303);
    const page = await call(`${SHARE}/view/${name}`, { headers: { cookie: cookieOf(right) } });
    expect(page.status).toBe(200);
    const file = await call(`${SHARE}/view/${name}/file`, { headers: { cookie: cookieOf(page) } });
    expect(await file.text()).toBe("SECRET BYTES");
  });

  it("a view limit alone works: the file opens that many times, then answers 404", async () => {
    const name = await sealedUpload();
    const res = await protect(name, { password: "", password_confirm: "", max_views: "2" });
    expect(await res.json()).toEqual({ access: "limit 0/2" });
    expect(await fileRow(name)).toMatchObject({ private: 1, password_hash: null, max_views: 2 });
    expect((await call(`${SHARE}/view/${name}`)).status).toBe(200);
    expect((await call(`${SHARE}/view/${name}`)).status).toBe(200);
    expect((await call(`${SHARE}/view/${name}`)).status).toBe(404);
  });

  it("a password and a limit together", async () => {
    const name = await sealedUpload();
    const res = await protect(name, { password: "pw", password_confirm: "pw", max_views: "5" });
    expect(await res.json()).toEqual({ access: "password + limit 0/5" });
    expect(await fileRow(name)).toMatchObject({ private: 1, max_views: 5 });
  });

  it.each([
    ["mismatched passwords", { password: "abc", password_confirm: "abd", max_views: "" }, "the two passwords do not match"],
    ["a password over 1024 characters", { password: "x".repeat(1025), password_confirm: "x".repeat(1025), max_views: "" }, "that password is too long"],
    ["a limit of 0", { password: "", password_confirm: "", max_views: "0" }, "the view limit must be a whole number of 1 or more"],
    ["a fractional limit", { password: "", password_confirm: "", max_views: "2.5" }, "the view limit must be a whole number of 1 or more"],
    ["nothing at all", { password: "", password_confirm: "", max_views: "" }, "enter a password or a view limit"],
  ])("refuses %s and the file stays private and unreachable", async (_label, fields, error) => {
    const name = await sealedUpload();
    const res = await protect(name, fields);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(await fileRow(name)).toMatchObject({ private: 1, password_hash: null, max_views: null });
    expect(await keys(env.FILES)).toHaveLength(0);
    expect((await call(`${SHARE}/view/${name}`)).status).toBe(404);
  });

  it("needs the CSRF token and a session, and answers JSON a script can read", async () => {
    const name = await sealedUpload();
    const bad = await protect(name, { password: "pw", password_confirm: "pw" }, { csrf: "wrong" });
    expect(bad.status).toBe(403);
    expect(await bad.json()).toEqual({ error: "refused" });
    const out = await protect(name, { password: "pw", password_confirm: "pw" }, { cookie: null });
    expect(out.status).toBe(401);
    expect(await out.json()).toEqual({ error: "signed_out" });
    expect(await fileRow(name)).toMatchObject({ password_hash: null });
  });

  it("another owner's file is a 404", async () => {
    const name = await sealedUpload();
    const other = await signIn("usr_OTHER");
    const res = await call(`${APP}/dashboard/files/${name}/protect`, {
      method: "POST", headers: { cookie: other.cookie, origin: APP },
      body: new URLSearchParams({ csrf: other.csrf, password: "pw", password_confirm: "pw" }),
    });
    expect(res.status).toBe(404);
    expect(await fileRow(name)).toMatchObject({ password_hash: null });
  });

  it("the password never shows up in a log line, a header or a URL of the flow", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    }
    const secret = "correct-horse-battery-staple";
    const res = await upload(png, { headers: { "x-protected": "1" } });
    const { name, url } = (await res.json()) as { name: string; url: string };
    const prot = await protect(name, { password: secret, password_confirm: secret, max_views: "" });
    expect(prot.status).toBe(200);
    for (const r of [res, prot]) for (const [, v] of r.headers) expect(v).not.toContain(secret);
    expect(url).not.toContain(secret);
    expect(JSON.stringify(await prot.clone().json())).not.toContain(secret);
    expect(lines.join("\n")).not.toContain(secret);
  });
});

describe("the files page", () => {
  const page = () => call(`${APP}/dashboard`, { headers: { cookie: session.cookie } });

  it("has a $ upload section: multiple file input in a drop zone, password, confirmation, view limit, upload button, results", async () => {
    const html = await (await page()).text();
    expect(html).toMatch(/<span class="d-section-sign">\$<\/span> upload<\/div>/);
    expect(html).toMatch(/<form id="ss-upload"[^>]* data-max-bytes="671088640000" data-part-bytes="67108864"/);
    expect(html).toContain("up to 625 GiB each");
    expect(html).toMatch(/<input [^>]*type="file"[^>]*multiple/);
    expect(html).toContain('class="ss-drop"');
    for (const name of ["password", "password_confirm", "max_views"]) expect(html).toContain(`name="${name}"`);
    expect(html).toContain(`<input type="hidden" name="csrf" value="${session.csrf}">`);
    expect(html).toMatch(/<button class="d-btn d-btn--primary" type="submit">upload<\/button>/);
    expect(html).toContain('<ul id="ss-upload-results" class="ss-results" aria-live="polite"></ul>');
    expect(html).toContain('<script src="/ss-upload.js" defer></script>');
  });

  it("without script the form stays hidden, and a native submit would POST, so a password can never end up in a URL", async () => {
    const html = await (await page()).text();
    const form = /<form id="ss-upload"[^>]*>/.exec(html)![0];
    expect(form).toContain('method="post"');
    expect(form).toContain('action="/dashboard/upload"');
    expect(form).toContain(" hidden");
    expect(html).toContain("<noscript>");
  });

  it("only the files page may run that one script and call its own origin", async () => {
    const csp = (await page()).headers.get("content-security-policy")!;
    expect(csp).toContain("script-src https://ss.nvld.dev/ss-upload.js;");
    expect(csp).toContain("connect-src 'self';");
    for (const p of ["/dashboard/links", "/dashboard/tokens"]) {
      const other = (await call(`${APP}${p}`, { headers: { cookie: session.cookie } })).headers.get("content-security-policy")!;
      expect(other, p).not.toContain("script-src");
    }
    expect((await call(`${APP}/`)).headers.get("content-security-policy")).not.toContain("script-src");
  });

  it("a sealed upload is listed as private, not public", async () => {
    await sealedUpload();
    const html = await (await page()).text();
    expect(html).toMatch(/<td data-label="access">private<\/td>/);
    expect(html).not.toMatch(/<td data-label="access">public<\/td>/);
  });
});

describe("the upload script", () => {
  const script = async () => (await env.ASSETS.fetch("https://ss.nvld.dev/ss-upload.js")).text();

  it("is served as a static asset", async () => {
    const res = await env.ASSETS.fetch("https://ss.nvld.dev/ss-upload.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
  });

  it("only sends the CSRF token, the file name and type, the protected flag and a chunked upload's size as headers", async () => {
    const names = [...(await script()).matchAll(/setRequestHeader\("([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(names)).toEqual(new Set(["x-csrf-token", "x-filename", "x-protected", "x-upload-size", "content-type"]));
    expect(await script()).not.toMatch(/headers\s*:/);
  });

  it("takes the size limit in its message from the page's hint", async () => {
    const js = await script();
    expect(js).not.toMatch(/\d+ [KMG]iB/);
    expect(js).toContain("the upload expired, start it again");
  });

  it("puts only the upload name and chunk number in a query", async () => {
    const queries = [...(await script()).matchAll(/withQuery\("[^"]+", \{([^}]*)\}/g)].map((m) => m[1]!.trim());
    expect(queries).toEqual(["name, part: n", "name", "name"]);
  });

  it("sends the password only in the body of the protect form POST, never in a URL", async () => {
    const js = await script();
    expect(js).toMatch(/new URLSearchParams\(\{ csrf, password: p\.password, password_confirm: p\.confirm, max_views: p\.limit \}\)/);
    expect(js).toContain('fetch(`/dashboard/files/${encodeURIComponent(name)}/protect`, { method: "POST", body })');
    for (const line of js.split("\n").filter((l) => /\/dashboard\//.test(l))) expect(line, line).not.toMatch(/password|\?/);
  });
});
