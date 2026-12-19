import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addView, consumeView, fileOrderBy, FILE_SORTS, findPublicReady, listFiles, markReady, parseFileSort, reservePending,
} from "../src/db/files";
import { addLinkView, createLink, findPublicLink } from "../src/db/links";
import { findSession, createSession, saveFlow, takeFlow } from "../src/db/sessions";
import { resetDb } from "./helpers";

const db = () => env.DB;
const now = 1_000_000;
const f = (name: string, extra: Record<string, unknown> = {}) => ({
  name, ownerId: "usr_A", originalName: name, type: "image/png", now, ...extra,
});

beforeEach(resetDb);

describe("files", () => {
  it("reservePending refuses a name that exists, case-sensitively", async () => {
    expect(await reservePending(db(), f("Abc123.png"))).toBe(true);
    expect(await reservePending(db(), f("Abc123.png"))).toBe(false);
    expect(await reservePending(db(), f("abc123.png"))).toBe(true);
  });

  it("pending files are invisible to public lookup until markReady", async () => {
    await reservePending(db(), f("A.png"));
    expect(await findPublicReady(db(), "A.png")).toBeNull();
    await markReady(db(), "A.png", 42);
    expect((await findPublicReady(db(), "A.png"))?.size).toBe(42);
  });

  it("markReady says whether it changed the row", async () => {
    await reservePending(db(), f("R.png"));
    expect(await markReady(db(), "R.png", 1)).toBe(true);
    expect(await markReady(db(), "Gone.png", 1)).toBe(false);
  });

  it("findPublicReady never returns a protected file", async () => {
    await reservePending(db(), f("P.png"));
    await markReady(db(), "P.png", 1);
    await db().prepare("UPDATE files SET private=1 WHERE name='P.png'").run();
    expect(await findPublicReady(db(), "P.png")).toBeNull();
  });

  it("listFiles escapes LIKE wildcards", async () => {
    for (const n of ["a%b.png", "axb.png"]) {
      await reservePending(db(), f(n));
      await markReady(db(), n, 1);
    }
    const r = await listFiles(db(), "usr_A", { q: "a%b", page: 1 });
    expect(r.rows.map((x) => x.name)).toEqual(["a%b.png"]);
    expect(r.total).toBe(1);
  });

  it("consumeView counts until max_views then refuses", async () => {
    await reservePending(db(), f("L.png"));
    await markReady(db(), "L.png", 1);
    await db().prepare("UPDATE files SET private=1, max_views=2 WHERE name='L.png'").run();
    expect(await consumeView(db(), "L.png", now)).toBe(true);
    expect(await consumeView(db(), "L.png", now)).toBe(true);
    expect(await consumeView(db(), "L.png", now + 5)).toBe(false);
    // a refused view is not an access
    expect((await db().prepare("SELECT last_viewed_at AS t FROM files WHERE name='L.png'").first<{ t: number }>())?.t).toBe(now);
  });

  it("addView counts a public view and stamps last_viewed_at", async () => {
    await reservePending(db(), f("V.png"));
    await markReady(db(), "V.png", 1);
    expect((await findPublicReady(db(), "V.png"))?.lastViewedAt).toBeNull();
    await addView(db(), "V.png", now + 7);
    const row = await findPublicReady(db(), "V.png");
    expect(row?.views).toBe(1);
    expect(row?.lastViewedAt).toBe(now + 7);
  });
});

describe("file sorting", () => {
  it("builds ORDER BY from the whitelist, each column both ways, with name as the tie-breaker", () => {
    const expected: Record<string, [string, string]> = {
      file: ["original_name COLLATE NOCASE ASC, name", "original_name COLLATE NOCASE DESC, name"],
      size: ["size ASC, name", "size DESC, name"],
      views: ["views ASC, name", "views DESC, name"],
      created: ["created_at ASC, name", "created_at DESC, name"],
      viewed: ["last_viewed_at IS NULL, last_viewed_at ASC, name", "last_viewed_at IS NULL, last_viewed_at DESC, name"],
    };
    expect([...FILE_SORTS].sort()).toEqual(Object.keys(expected).sort());
    for (const sort of FILE_SORTS) {
      expect(fileOrderBy({ sort, order: "asc" }), sort).toBe(expected[sort]![0]);
      expect(fileOrderBy({ sort, order: "desc" }), sort).toBe(expected[sort]![1]);
    }
  });

  it("falls back to created, newest first, for anything else", () => {
    expect(parseFileSort(null, null)).toEqual({ sort: "created", order: "desc" });
    for (const bad of ["name; DROP TABLE files", "created_at", "SIZE", "", "__proto__", "toString"]) {
      expect(parseFileSort(bad, "asc"), bad).toEqual({ sort: "created", order: "desc" });
    }
    // a good column with a bad order takes that column's first-click order
    expect(parseFileSort("size", "sideways")).toEqual({ sort: "size", order: "desc" });
    expect(parseFileSort("file", null)).toEqual({ sort: "file", order: "asc" });
    expect(parseFileSort("views", "asc")).toEqual({ sort: "views", order: "asc" });
    // the column's first name, from before it was called "last viewed", still works
    expect(parseFileSort("accessed", "asc")).toEqual({ sort: "viewed", order: "asc" });
    // never interpolates a value from outside the whitelist, even if one is forced past the types
    expect(fileOrderBy({ sort: "x; DROP TABLE files" as never, order: "asc" })).toBe("created_at DESC, name");
    expect(fileOrderBy({ sort: "size", order: "1; --" as never })).toBe("size DESC, name");
  });

  it("listFiles sorts by the chosen column, ties by name", async () => {
    for (const [n, size, created] of [["b.png", 30, 1], ["a.png", 10, 2], ["c.png", 30, 3]] as const) {
      await reservePending(db(), f(n, { now: created }));
      await markReady(db(), n, size);
    }
    const names = async (sort: string, order: string) =>
      (await listFiles(db(), "usr_A", { page: 1, ...parseFileSort(sort, order) })).rows.map((x) => x.name);
    expect(await names("size", "desc")).toEqual(["b.png", "c.png", "a.png"]);
    expect(await names("size", "asc")).toEqual(["a.png", "b.png", "c.png"]);
    expect(await names("created", "asc")).toEqual(["b.png", "a.png", "c.png"]);
    expect(await names("file", "desc")).toEqual(["c.png", "b.png", "a.png"]);
    expect((await listFiles(db(), "usr_A", { page: 1 })).rows.map((x) => x.name)).toEqual(["c.png", "a.png", "b.png"]);
  });

  it("files never viewed sort last by last viewed, both ways", async () => {
    for (const n of ["never1.png", "old.png", "never2.png", "new.png"]) {
      await reservePending(db(), f(n));
      await markReady(db(), n, 1);
    }
    await addView(db(), "old.png", 100);
    await addView(db(), "new.png", 200);
    const names = async (order: "asc" | "desc") =>
      (await listFiles(db(), "usr_A", { page: 1, sort: "viewed", order })).rows.map((x) => x.name);
    expect(await names("desc")).toEqual(["new.png", "old.png", "never1.png", "never2.png"]);
    expect(await names("asc")).toEqual(["old.png", "new.png", "never1.png", "never2.png"]);
  });
});

describe("links", () => {
  it("createLink returns null when a vanity equals an existing code", async () => {
    const a = await createLink(db(), { code: "abc123", vanity: null, destination: "https://x.test", ownerId: "usr_A", now });
    expect(a).not.toBeNull();
    const b = await createLink(db(), { code: "zzzzzz", vanity: "abc123", destination: "https://y.test", ownerId: "usr_A", now });
    expect(b).toBeNull();
  });

  it("findPublicLink ignores disabled and protected links", async () => {
    const a = await createLink(db(), { code: "aaaaaa", vanity: "va", destination: "https://x.test", ownerId: "usr_A", now });
    await createLink(db(), { code: "bbbbbb", vanity: null, destination: "https://x.test", ownerId: "usr_A", now });
    await createLink(db(), { code: "cccccc", vanity: null, destination: "https://x.test", ownerId: "usr_A", now });
    await db().prepare("UPDATE links SET enabled=0 WHERE code='bbbbbb'").run();
    await db().prepare("UPDATE links SET private=1 WHERE code='cccccc'").run();
    expect((await findPublicLink(db(), "va"))?.code).toBe("aaaaaa");
    expect(await findPublicLink(db(), "bbbbbb")).toBeNull();
    expect(await findPublicLink(db(), "cccccc")).toBeNull();
    await addLinkView(db(), a!.id);
    expect((await findPublicLink(db(), "aaaaaa"))?.views).toBe(1);
  });
});

describe("sessions and flows", () => {
  it("takeFlow is single use and expires", async () => {
    await saveFlow(db(), { state: "s1", nonce: "n", codeVerifier: "v", browserHash: "h", now, expiresAt: now + 1000 });
    expect(await takeFlow(db(), "s1", now)).toEqual({ nonce: "n", codeVerifier: "v", browserHash: "h" });
    expect(await takeFlow(db(), "s1", now)).toBeNull();
    await saveFlow(db(), { state: "s2", nonce: "n", codeVerifier: "v", browserHash: "h", now, expiresAt: now + 1000 });
    expect(await takeFlow(db(), "s2", now + 1001)).toBeNull();
  });

  it("findSession ignores expired sessions", async () => {
    await createSession(db(), { idHash: "h", ownerId: "usr_A", email: "a@b.c", name: "A", csrf: "c", idToken: "t", now, expiresAt: now + 1000 });
    expect((await findSession(db(), "h", now))?.ownerId).toBe("usr_A");
    expect(await findSession(db(), "h", now + 1000)).toBeNull();
  });
});
