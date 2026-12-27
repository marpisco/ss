import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { call, fileRow, resetDb, seedFile, signIn, TEMPLATE_VARS, ZIPLINE_HASH } from "./helpers";

// The files page in list and grid view: sorting, the view switch and its cookie, previews, and "last viewed".
const SS = "https://ss.nvld.dev";
let session: { cookie: string; csrf: string };

const get = (path: string, cookie = session.cookie, vars?: Partial<Env>, host = SS) =>
  call(`${host}${path}`, { headers: { cookie }, redirect: "manual" }, vars);
const page = async (path: string, cookie?: string) => (await get(path, cookie)).text();
/** Every href in the page, decoded, for the links that lead back to the files page. */
const filesLinks = (html: string) =>
  [...html.matchAll(/href="(\/dashboard\?[^"]*)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));
const params = (href: string) => Object.fromEntries(new URL(href, SS).searchParams);
const headerOf = (html: string, label: string) => {
  const th = [...html.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].find((m) => m[1]!.includes(`>${label}`) || m[1] === label);
  return th?.[0] ?? "";
};
const hrefIn = (fragment: string) => (/href="([^"]*)"/.exec(fragment)?.[1] ?? "").replaceAll("&amp;", "&");
/** True when every name is on the page, in this order. */
const inOrder = (html: string, names: string[]) =>
  names.map((n) => html.indexOf(`>${n}<`)).every((x, i, xs) => x > -1 && (i === 0 || x > xs[i - 1]!));

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const o of (await b.list()).objects) await b.delete(o.key);
  session = await signIn();
});

describe("list view sorting", () => {
  beforeEach(async () => {
    await seedFile({ name: "Small1.png", body: "1", createdAt: 3000, originalName: "b.png" });
    await seedFile({ name: "Big1.png", body: "1234567890", createdAt: 1000, originalName: "a.png" });
    await seedFile({ name: "Mid1.png", body: "12345", createdAt: 2000, originalName: "c.png" });
  });

  it("defaults to created, newest first, shown with a down arrow on that header", async () => {
    const html = await page("/dashboard");
    expect(inOrder(html, ["Small1.png", "Mid1.png", "Big1.png"])).toBe(true);
    expect(headerOf(html, "created")).toContain('aria-sort="descending"');
    expect(headerOf(html, "created")).toContain("created ↓");
    expect(headerOf(html, "size")).not.toContain("aria-sort");
  });

  it("every sortable header is a link; the active one reverses, the others start at their own order", async () => {
    const html = await page("/dashboard");
    for (const [label, sort, first] of [["file", "file", "asc"], ["size", "size", "desc"], ["views", "views", "desc"], ["last viewed", "viewed", "desc"]] as const) {
      expect(params(hrefIn(headerOf(html, label))), label).toMatchObject({ sort, order: first, view: "list" });
    }
    expect(params(hrefIn(headerOf(html, "created")))).toMatchObject({ sort: "created", order: "asc" });
    // access and the actions column stay plain
    expect(headerOf(html, "access")).toBe('<th scope="col">access</th>');
  });

  it("?sort=size&order=desc orders by size and the size header then offers ascending", async () => {
    const html = await page("/dashboard?sort=size&order=desc");
    expect(inOrder(html, ["Big1.png", "Mid1.png", "Small1.png"])).toBe(true);
    expect(headerOf(html, "size")).toContain("size ↓");
    expect(params(hrefIn(headerOf(html, "size")))).toMatchObject({ sort: "size", order: "asc" });
    // the old sort value still works
    expect(headerOf(await page("/dashboard?sort=accessed&order=asc"), "last viewed")).toContain("last viewed ↑");
    const asc = await page("/dashboard?sort=size&order=asc");
    expect(headerOf(asc, "size")).toContain("size ↑");
    expect(headerOf(asc, "size")).toContain('aria-sort="ascending"');
  });

  it("bad sort or order values fall back to the default and never break the page", async () => {
    for (const q of ["sort=name;DROP%20TABLE%20files", "sort=created_at", "sort=size&order=sideways", "order=asc%20--"]) {
      const res = await get(`/dashboard?${q}`);
      expect(res.status, q).toBe(200);
    }
    const html = await page("/dashboard?sort=evil&order=asc");
    expect(headerOf(html, "created")).toContain("created ↓");
    expect(await fileRow("Big1.png")).not.toBeNull();
  });

  it("sorting keeps the view and the search and goes back to page 1", async () => {
    const html = await page("/dashboard?view=list&q=png&page=2&sort=size&order=desc");
    for (const label of ["file", "size", "views", "created", "last viewed"]) {
      const p = params(hrefIn(headerOf(html, label)));
      expect(p, label).toMatchObject({ view: "list", q: "png" });
      expect(p.page, label).toBeUndefined();
    }
  });
});

describe("list view file cell", () => {
  it("wraps the link and the original name, and keeps the full name in the title", async () => {
    const originalName = "a very long original screenshot name that gets cut in the list.png";
    await seedFile({ name: "Pub1.png", originalName });
    const cell = /<td data-label="file">(.*?)<\/td>/s.exec(await page("/dashboard"))![1]!;
    expect(cell).toMatch(/^<div class="ss-file-cell"><a href="\/dashboard\/files\/Pub1\.png">.*<\/div>$/s);
    expect(cell).toContain(`title="${originalName}"`);
  });
});

describe("view switch", () => {
  beforeEach(async () => {
    await seedFile({ name: "Pub1.png", originalName: "shot.png" });
  });

  it("sits on the search row as plain text: the current view marked, the other a link that keeps sort, search and page", async () => {
    const html = await page("/dashboard?q=shot&sort=size&order=asc&page=1");
    const row = /<form method="get" action="\/dashboard">.*?<\/form>/s.exec(html)![0];
    expect(row).toContain('<span class="ss-switch-current" aria-current="true">list</span>');
    const grid = filesLinks(row).find((h) => params(h).view === "grid")!;
    expect(params(grid)).toEqual({ view: "grid", sort: "size", order: "asc", q: "shot" });
  });

  it("the search form carries the view and the sort, and searching starts at page 1", async () => {
    const html = await page("/dashboard?view=grid&sort=views&order=asc&page=3");
    const form = /<form method="get" action="\/dashboard">.*?<\/form>/s.exec(html)![0];
    expect(form).toContain('<input type="hidden" name="view" value="grid">');
    expect(form).toContain('<input type="hidden" name="sort" value="views">');
    expect(form).toContain('<input type="hidden" name="order" value="asc">');
    expect(form).not.toContain('name="page"');
  });

  it("the pager keeps view, sort and search", async () => {
    for (let i = 0; i < 51; i++) await seedFile({ name: `F${String(i).padStart(3, "0")}.png`, createdAt: 2000 + i, noObject: true });
    const html = await page("/dashboard?view=grid&sort=file&order=desc&q=F");
    const next = filesLinks(html).find((h) => params(h).page === "2")!;
    expect(params(next)).toEqual({ view: "grid", sort: "file", order: "desc", q: "F", page: "2" });
  });

  it("?view=grid sets the ss_view cookie for /dashboard only", async () => {
    const res = await get("/dashboard?view=grid");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^ss_view=grid;/);
    for (const attr of ["Path=/dashboard", "SameSite=Lax", "Secure", "HttpOnly"]) expect(cookie).toContain(attr);
    expect(cookie).toMatch(/Max-Age=\d+/);
  });

  it("the cookie reopens the dashboard in the last view, and the URL wins over it", async () => {
    const withGrid = `${session.cookie}; ss_view=grid`;
    const remembered = await get("/dashboard", withGrid);
    const html = await remembered.text();
    expect(html).toContain('class="ss-grid"');
    expect(remembered.headers.get("set-cookie")).toBeNull(); // nothing to change
    const overridden = await get("/dashboard?view=list", withGrid);
    expect(await overridden.text()).not.toContain('class="ss-grid"');
    expect(overridden.headers.get("set-cookie")).toMatch(/^ss_view=list;/);
  });

  it("an unknown view in the URL or the cookie means list, and sets nothing", async () => {
    const res = await get("/dashboard?view=tiles", `${session.cookie}; ss_view=<script>`);
    const html = await res.text();
    expect(html).not.toContain('class="ss-grid"');
    expect(html).toContain('<span class="ss-switch-current" aria-current="true">list</span>');
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("grid view", () => {
  it("public images load straight from the files host, private ones through the owner's dashboard", async () => {
    await seedFile({ name: "Pub1.png", originalName: "public shot.png" });
    await seedFile({ name: "Sec1.png", originalName: "secret shot.png", passwordHash: ZIPLINE_HASH });
    const html = await page("/dashboard?view=grid");
    expect(html).toContain('<img src="https://nvld.dev/Pub1.png" alt="" loading="lazy" decoding="async">');
    expect(html).toContain('<img src="/dashboard/files/Sec1.png/content" alt="" loading="lazy" decoding="async">');
  });

  it("other types get a text tile with the extension, never a player", async () => {
    await seedFile({ name: "Vid1.webm", type: "video/webm" });
    await seedFile({ name: "Zip1.zip", type: "application/zip" });
    const html = await page("/dashboard?view=grid");
    expect(html).toContain('<span class="ss-thumb ss-thumb--ext" aria-hidden="true">.webm</span>');
    expect(html).toContain('<span class="ss-thumb ss-thumb--ext" aria-hidden="true">.zip</span>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<video");
  });

  it("each card links to the file page and names the file; protected ones say private", async () => {
    await seedFile({ name: "Pub1.png", body: "1234", originalName: "a very long screenshot name.png", createdAt: Date.UTC(2026, 11, 18) });
    await seedFile({ name: "Sec1.png", originalName: "secret.png", maxViews: 3 });
    const html = await page("/dashboard?view=grid");
    const card = (name: string) => new RegExp(`<a class="ss-card" href="/dashboard/files/${name}"[^>]*>.*?</a>`, "s").exec(html)![0];
    expect(card("Pub1.png")).toContain('<span class="ss-card-name">a very long screenshot name.png</span>');
    expect(card("Pub1.png")).toContain('title="a very long screenshot name.png"');
    expect(card("Pub1.png")).toContain("<span>4 B</span><span>2026-12-18</span>");
    expect(card("Pub1.png")).not.toContain("private");
    expect(card("Sec1.png")).toContain('<span class="ss-card-private">private</span>');
  });

  it("has a sort row with the same params, the active one marked with its arrow and a link that reverses it", async () => {
    await seedFile({ name: "Pub1.png" });
    const html = await page("/dashboard?view=grid&sort=views&order=asc&q=Pub");
    const row = /<p class="ss-sort[^"]*">.*?<\/p>/s.exec(html)![0];
    expect(row).toMatch(/<a class="ss-sort-link ss-sort-link--active" aria-current="true" href="[^"]*">views ↑<\/a>/);
    expect(row).toContain(">last viewed</a>");
    const links = filesLinks(row).map(params);
    // the default sort (created, newest first) leaves sort and order out of its link
    expect(links.map((p) => p.sort ?? "created")).toEqual(["file", "size", "views", "created", "viewed"]);
    for (const p of links) expect(p).toMatchObject({ view: "grid", q: "Pub" });
    // the active sort flips its order; the others start at their own
    expect(links[2]).toMatchObject({ sort: "views", order: "desc" });
    expect(links[1]).toMatchObject({ sort: "size", order: "desc" });
    expect(html).not.toContain('<table class="d-table">');
  });

  it("the active sort link drops the page and keeps view and q", async () => {
    await seedFile({ name: "Pub1.png" });
    const links = filesLinks(/<p class="ss-sort[^"]*">.*?<\/p>/s.exec(await page("/dashboard?view=grid&q=Pub&page=2"))![0]).map(params);
    const active = links.find((p) => p.sort === "created");
    expect(active).toMatchObject({ order: "asc", view: "grid", q: "Pub" });
    expect(active).not.toHaveProperty("page");
  });

  it("the sort row in list view (narrow screens) has the same reversing link", async () => {
    await seedFile({ name: "Pub1.png" });
    const html = await page("/dashboard?view=list&sort=size&order=desc");
    const row = /<p class="ss-sort[^"]*">.*?<\/p>/s.exec(html)![0];
    expect(row).toContain('aria-current="true"');
    const active = filesLinks(row).map(params).find((p) => p.sort === "size");
    expect(active).toMatchObject({ order: "asc", view: "list" });
  });

  it("escapes names in cards and tiles", async () => {
    await seedFile({ name: "Pub1.png", originalName: '"><img src=x onerror=1>.png' });
    const html = await page("/dashboard?view=grid");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=1&gt;.png");
  });
});

describe("last viewed", () => {
  it("a counted view of a public file stamps last_viewed_at and the list shows it", async () => {
    await seedFile({ name: "Pub1.png" });
    expect(await page("/dashboard")).toContain("<td data-label=\"last viewed\">—</td>");
    const before = Date.now();
    expect((await call("https://nvld.dev/view/Pub1.png")).status).toBe(200);
    const row = (await fileRow("Pub1.png"))!;
    expect(row.views).toBe(1);
    expect(Number(row.last_viewed_at)).toBeGreaterThanOrEqual(before);
    expect(await page("/dashboard")).not.toContain("<td data-label=\"last viewed\">—</td>");
  });

  it("a counted view of a protected file stamps it too", async () => {
    await seedFile({ name: "Lim1.png", maxViews: 3 });
    expect((await call("https://nvld.dev/view/Lim1.png")).status).toBe(200);
    expect((await fileRow("Lim1.png"))!.last_viewed_at).not.toBeNull();
  });
});

describe("private previews (the owner's /content)", () => {
  it("serve the owner the image, sandboxed and never cached, without counting a view", async () => {
    await seedFile({ name: "Sec1.png", body: "PNGBYTES", passwordHash: ZIPLINE_HASH, views: 2 });
    const res = await get("/dashboard/files/Sec1.png/content");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("PNGBYTES");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    const row = (await fileRow("Sec1.png"))!;
    expect(row.views).toBe(2);
    expect(row.last_viewed_at).toBeNull();
  });

  it("are a 404 for another user and the sign-in redirect when signed out", async () => {
    await seedFile({ name: "Sec1.png", passwordHash: ZIPLINE_HASH });
    const other = await signIn("usr_OTHER");
    expect((await get("/dashboard/files/Sec1.png/content", other.cookie)).status).toBe(404);
    const out = await get("/dashboard/files/Sec1.png/content", "");
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("/auth/login");
  });
});

describe("dashboard CSP img-src", () => {
  const imgSrc = (res: Response) =>
    res.headers.get("content-security-policy")!.split(";").map((d) => d.trim()).find((d) => d.startsWith("img-src "));

  it("allows the app host (private previews) and the files host (public previews), nothing else", async () => {
    expect(imgSrc(await get("/dashboard?view=grid"))).toBe("img-src 'self' https://nvld.dev data:");
  });

  it("with no files host (template) allows the share host that serves the files", async () => {
    const host = "https://ss.someone.workers.dev";
    const res = await get("/dashboard?view=grid", session.cookie, TEMPLATE_VARS, host);
    expect(res.status).toBe(200);
    expect(imgSrc(res)).toBe(`img-src 'self' ${host} data:`);
  });

  it("with a separate files host allows that origin", async () => {
    const res = await get("/dashboard", session.cookie, { FILES_BASE_URL: "https://files.example/bucket" });
    expect(imgSrc(res)).toBe("img-src 'self' https://files.example data:");
  });
});
