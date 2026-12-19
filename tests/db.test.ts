import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addView, consumeView, findPublicReady, listFiles, markReady, reservePending,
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
    expect(await consumeView(db(), "L.png")).toBe(true);
    expect(await consumeView(db(), "L.png")).toBe(true);
    expect(await consumeView(db(), "L.png")).toBe(false);
  });

  it("addView counts a public view", async () => {
    await reservePending(db(), f("V.png"));
    await markReady(db(), "V.png", 1);
    await addView(db(), "V.png");
    expect((await findPublicReady(db(), "V.png"))?.views).toBe(1);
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
