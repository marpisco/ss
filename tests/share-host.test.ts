import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import files from "./fixtures/export/files.json";
import { planImport, type ExportFile } from "../src/import/plan";
import { isReservedName } from "../src/lib/names";
import { reserveUniqueName } from "../src/routes/upload";
import { call, resetDb, seedFile, seedLink, signIn, ZIPLINE_HASH, ZIPLINE_PASSWORD } from "./helpers";

const NV = "https://nvld.dev";
const APP = "https://ss.nvld.dev";

beforeEach(resetDb);

describe("share host nvld.dev", () => {
  it("serves /u, /view and /go", async () => {
    await seedFile({ name: "Pub1.png" });
    await seedLink({ code: "docs", destination: "https://example.com/x" });
    expect((await call(`${NV}/u/Pub1.png`, { redirect: "manual" })).headers.get("location")).toBe("/view/Pub1.png");
    expect((await call(`${NV}/view/Pub1.png`)).status).toBe(200);
    expect((await call(`${NV}/go/docs`, { redirect: "manual" })).status).toBe(302);
  });

  it.each(["/", "/robots.txt", "/dashboard", "/auth/login", "/raw/Pub1.png", "/r/Pub1.png", "/index.html"])(
    "answers 404 for %s", async (path) => {
      await seedFile({ name: "Pub1.png" });
      expect((await call(`${NV}${path}`, { redirect: "manual" })).status).toBe(404);
    },
  );

  it("does not take uploads or shortening", async () => {
    for (const path of ["/api/upload", "/api/user/urls"]) {
      const res = await call(`${NV}${path}`, { method: "POST", body: "x", headers: { authorization: "ssu_test", "content-length": "1" } });
      expect(res.status).toBe(404);
    }
  });

  it("sends the security headers, noindex and CSP on its responses", async () => {
    await seedFile({ name: "Pub1.png" });
    const res = await call(`${NV}/view/Pub1.png`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("img-src 'self' https://nvld.dev");
    const nf = await call(`${NV}/nope`);
    expect(nf.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(nf.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("limits styles and fonts to the page assets, never to 'self' (every uploaded file on nvld.dev)", async () => {
    await seedFile({ name: "Pub1.png" });
    for (const res of [await call(`${NV}/view/Pub1.png`), await call(`${NV}/nope`)]) {
      const csp = res.headers.get("content-security-policy")!;
      const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `))!;
      expect(directive("style-src").split(" ")).toEqual(expect.arrayContaining(["https://nvld.dev/ss.css", "https://nvld.dev/_design/"]));
      expect(directive("font-src").split(" ")).toContain("https://nvld.dev/_design/");
      for (const d of ["style-src", "font-src"]) {
        expect(directive(d)).not.toContain("'self'");
        expect(directive(d).split(" ")).not.toContain("https://nvld.dev");
        expect(directive(d).split(" ")).not.toContain("https://nvld.dev/");
      }
      expect(directive("font-src")).not.toContain("ss.css");
    }
  });

  it("unlocks a protected file on nvld.dev: __Host cookie, no Origin needed, redirect stays on the host", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const res = await call(`${NV}/view/Sec1.png`, {
      method: "POST", body: new URLSearchParams({ password: ZIPLINE_PASSWORD }), redirect: "manual",
      headers: { origin: NV },
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/view/Sec1.png");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-ss_u_/);
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Domain=");
    const page = await call(`${NV}/view/Sec1.png`, { headers: { cookie: cookie.split(";")[0]! } });
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain('name="password"');
    expect(page.headers.get("cache-control")).toBe("private, no-store");
  });

  it("the password form posts to its own host", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const html = await (await call(`${NV}/view/Sec1.png`)).text();
    expect(html).toContain('action="/view/Sec1.png"');
  });

  it("caches the public view page under the nvld.dev key", async () => {
    await seedFile({ name: "Pub1.png" });
    await call(`${NV}/view/Pub1.png`);
    expect(await caches.default.match(new Request(`${NV}/view/Pub1.png`))).toBeTruthy();
  });
});

describe("hosts", () => {
  it("answers 404 on a host that is neither the app nor the share host", async () => {
    for (const url of ["https://evil.example/dashboard", "https://evil.example/", "https://files.nvld.dev/view/Pub1.png"]) {
      expect((await call(url, { redirect: "manual" })).status).toBe(404);
    }
  });

  it("matches the host name without the port", async () => {
    expect((await call("https://nvld.dev:8443/dashboard", { redirect: "manual" })).status).toBe(404);
    expect((await call("https://ss.nvld.dev:8443/")).status).toBe(200);
  });
});

describe("app host ss.nvld.dev redirects share paths", () => {
  it.each(["/u/Pub1.png", "/view/Pub1.png", "/view/Pub1.png/file", "/go/docs"])("301 for %s", async (path) => {
    const res = await call(`${APP}${path}`, { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${NV}${path}`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
  });

  it("keeps the query string", async () => {
    const res = await call(`${APP}/view/Pub1.png?utm=x&a=1`, { redirect: "manual" });
    expect(res.headers.get("location")).toBe(`${NV}/view/Pub1.png?utm=x&a=1`);
  });

  it("redirects without touching the database or counting a view", async () => {
    await seedFile({ name: "Pub1.png" });
    await call(`${APP}/view/Pub1.png`, { redirect: "manual" });
    const row = await env.DB.prepare("SELECT views FROM files WHERE name='Pub1.png'").first<{ views: number }>();
    expect(row!.views).toBe(0);
  });

  it("does not redirect a POST (it would become a GET)", async () => {
    const res = await call(`${APP}/view/Pub1.png`, { method: "POST", body: new URLSearchParams({ password: "x" }), redirect: "manual" });
    expect(res.status).toBe(404);
  });

  it("keeps /raw and /r as 301s straight to the file on nvld.dev", async () => {
    await seedFile({ name: "Pub1.png" });
    for (const p of ["/raw/Pub1.png", "/r/Pub1.png"]) {
      const res = await call(`${APP}${p}`, { redirect: "manual" });
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(`${NV}/Pub1.png`);
    }
  });

  it("still answers the app paths", async () => {
    expect((await call(`${APP}/`)).status).toBe(200);
    expect((await call(`${APP}/dashboard`, { redirect: "manual" })).status).toBe(302);
  });
});

describe("generated share links", () => {
  it("dashboard open buttons and the short link hint use nvld.dev; sxcu RequestURL stays on ss.nvld.dev", async () => {
    await seedFile({ name: "Pub1.png" });
    await seedLink({ code: "docs", destination: "https://example.com/x" });
    const s = await signIn();
    const get = (p: string) => call(`${APP}${p}`, { headers: { cookie: s.cookie } });
    expect(await (await get("/dashboard")).text()).toContain('href="https://nvld.dev/view/Pub1.png"');
    const links = await (await get("/dashboard/links")).text();
    expect(links).toContain('href="https://nvld.dev/go/docs"');
    expect(links).toContain("https://nvld.dev/go/&lt;code&gt;");
    const j = JSON.parse(await (await get("/dashboard/sharex/files.sxcu")).text()) as { RequestURL: string; URL: string };
    expect(j.RequestURL).toBe("https://ss.nvld.dev/api/upload");
    expect(j.URL).toBe("{json:files[0].url}");
  });
});

describe("names the Worker owns on nvld.dev", () => {
  it.each(["u", "view", "go", "View", "GO", "ss.css", "SS.CSS", "robots.txt", "Robots.TXT", "_design", "_x.png", "_"])(
    "%s is reserved", (n) => expect(isReservedName(n)).toBe(true),
  );
  it.each(["Abc123.png", "view.png", "u.txt", "go1", "ss.css.png", "robots.txt1", "a_design"])(
    "%s is not", (n) => expect(isReservedName(n)).toBe(false),
  );

  it("an upload name generator that returns a reserved name is skipped", async () => {
    const seq = ["view", "u", "ss.css", "Robots.txt", "Good01.png"];
    const name = await reserveUniqueName(env.DB, { ext: "png", ownerId: "usr_x", originalName: "x", type: "image/png", now: 1 }, () => seq.shift()!);
    expect(name).toBe("Good01.png");
  });

  it("the importer skips reserved names", () => {
    const base = (files as ExportFile[])[0]!;
    const names = ["view", "go", "ss.css", "ROBOTS.TXT", "_design"];
    const p = planImport(names.map((name) => ({ ...base, name })), [], "usr_x", Date.now());
    expect(p.files).toHaveLength(0);
    expect(p.report.skippedInvalidName).toBe(names.length);
  });
});
