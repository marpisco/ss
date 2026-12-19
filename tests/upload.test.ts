import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createToken } from "../src/db/tokens";
import { sha256Hex } from "../src/lib/crypto";
import { call, OWNER, resetDb } from "./helpers";

const URL_ = "https://ss.nvld.dev/api/upload";
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

async function seedToken(raw = "ssu_test", id = "tok1") {
  await createToken(env.DB, { id, ownerId: OWNER, label: "t", tokenHash: await sha256Hex(raw), now: 1 });
}
const upload = (body: BodyInit | null, headers: Record<string, string> = {}, url = URL_) =>
  call(url, { method: "POST", body, headers: { authorization: "ssu_test", ...headers } });
const withLength = (body: Uint8Array | string, headers: Record<string, string> = {}) => {
  const len = typeof body === "string" ? new TextEncoder().encode(body).length : body.length;
  return { "content-length": String(len), ...headers };
};
const rows = async () => (await env.DB.prepare("SELECT * FROM files").all<Record<string, unknown>>()).results;
const objects = async () => (await env.FILES.list()).objects;

beforeEach(async () => {
  await resetDb();
  for (const o of await objects()) await env.FILES.delete(o.key);
  await seedToken();
});

describe("auth", () => {
  it("401 missing_token without Authorization and invalid_token with a wrong one; nothing stored", async () => {
    const a = await call(URL_, { method: "POST", body: png, headers: withLength(png) });
    expect(a.status).toBe(401);
    expect(await a.json()).toEqual({ error: "missing_token" });
    const b = await upload(png, { ...withLength(png), authorization: "ssu_wrong" });
    expect(b.status).toBe(401);
    expect(await b.json()).toEqual({ error: "invalid_token" });
    expect(await rows()).toHaveLength(0);
    expect(await objects()).toHaveLength(0);
  });

  it("a revoked token is refused", async () => {
    await env.DB.prepare("UPDATE upload_tokens SET revoked_at=5").run();
    expect((await upload(png, withLength(png))).status).toBe(401);
  });
});

describe("upload", () => {
  it("stores a png and answers {files:[{id,name,type,url}]}", async () => {
    const res = await upload(png, withLength(png, { "x-filename": "shot.png", "content-type": "image/png" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { files: { id: string; name: string; type: string; url: string }[] };
    const f = body.files[0]!;
    expect(f.name).toMatch(/^[A-Za-z0-9]{6}\.png$/);
    expect(f.id).toBe(f.name);
    expect(f.type).toBe("image/png");
    expect(f.url).toBe(`https://ss.nvld.dev/u/${f.name}`);
    const obj = await env.FILES.get(f.name);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(png);
    expect(obj!.httpMetadata?.contentType).toBe("image/png");
    expect(obj!.httpMetadata?.cacheControl).toBe("public, max-age=86400");
    const [row] = await rows();
    expect(row).toMatchObject({ name: f.name, status: "ready", size: png.length, private: 0, owner_id: OWNER, original_name: "shot.png" });
  });

  it("text uploads get charset=utf-8", async () => {
    const res = await upload("hello", withLength("hello", { "x-filename": "notes.txt" }));
    const { files } = (await res.json()) as { files: { name: string }[] };
    expect((await env.FILES.head(files[0]!.name))!.httpMetadata?.contentType).toBe("text/plain; charset=utf-8");
  });

  it("html uploads are stored as text/plain, never as html", async () => {
    const res = await upload("<script>1</script>", withLength("<script>1</script>", { "x-filename": "x.html", "content-type": "text/html" }));
    const { files } = (await res.json()) as { files: { name: string; type: string }[] };
    expect(files[0]!.type).toBe("text/plain; charset=utf-8");
    expect((await env.FILES.head(files[0]!.name))!.httpMetadata?.contentType).toBe("text/plain; charset=utf-8");
  });

  it("an unknown extension is application/octet-stream whatever Content-Type the client sends", async () => {
    for (const clientType of ["image/svg+xml", "text/html", "application/xml"]) {
      const res = await upload("<svg onload=alert(1)>", withLength("<svg onload=alert(1)>", { "x-filename": "x.weird", "content-type": clientType }));
      const { files } = (await res.json()) as { files: { name: string; type: string }[] };
      expect(files[0]!.type, clientType).toBe("application/octet-stream");
      expect((await env.FILES.head(files[0]!.name))!.httpMetadata?.contentType).toBe("application/octet-stream");
    }
  });

  it("Content-Disposition is inline with the RFC 5987 original name", async () => {
    const res = await upload(png, withLength(png, { "x-filename": "caf%C3%A9.png" }));
    const { files } = (await res.json()) as { files: { name: string }[] };
    expect((await env.FILES.head(files[0]!.name))!.httpMetadata?.contentDisposition)
      .toBe(`inline; filename="caf_.png"; filename*=UTF-8''caf%C3%A9.png`);
  });

  it("a name sent as raw UTF-8 bytes (Latin-1 mojibake) still works", async () => {
    const res = await upload(png, withLength(png, { "x-filename": "caf\u00c3\u00a9.png" }));
    const { files } = (await res.json()) as { files: { name: string }[] };
    expect((await rows())[0]!.original_name).toBe("café.png");
    expect(files[0]!.name).toMatch(/\.png$/);
  });

  it("without X-Filename the content type picks the extension, else .bin", async () => {
    const a = (await (await upload(png, withLength(png, { "content-type": "image/png" }))).json()) as { files: { name: string }[] };
    expect(a.files[0]!.name).toMatch(/\.png$/);
    const b = (await (await upload(png, withLength(png))).json()) as { files: { name: string }[] };
    expect(b.files[0]!.name).toMatch(/\.bin$/);
    const c = (await (await upload(png, withLength(png, { "x-filename": "README" }))).json()) as { files: { name: string }[] };
    expect(c.files[0]!.name).toMatch(/\.bin$/);
  });

  it("413 too_large when Content-Length is over 100 MB, before the body is read", async () => {
    const body = new ReadableStream({ pull() { throw new Error("body was read"); } });
    const res = await call(URL_, { method: "POST", body, headers: { authorization: "ssu_test", "content-length": String(100 * 1024 * 1024 + 1) }, duplex: "half" } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
    expect(await rows()).toHaveLength(0);
  });

  it("411 length_required for a chunked body: no row, no object", async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(png); c.close(); } });
    const res = await call(URL_, { method: "POST", body, headers: { authorization: "ssu_test" }, duplex: "half" } as RequestInit);
    expect(res.status).toBe(411);
    expect(await res.json()).toEqual({ error: "length_required" });
    expect(await rows()).toHaveLength(0);
    expect(await objects()).toHaveLength(0);
  });

  it("400 empty_file for a zero-length body", async () => {
    const res = await upload("", { "content-length": "0" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "empty_file" });
  });

  it("a size mismatch removes the object and the row", async () => {
    const realHead = env.FILES.head.bind(env.FILES);
    (env.FILES as { head: unknown }).head = async (k: string) => {
      const h = await realHead(k);
      return h && ({ ...h, size: h.size + 1 } as R2Object);
    };
    try {
      const res = await upload(png, withLength(png));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "size_mismatch" });
    } finally {
      (env.FILES as { head: unknown }).head = realHead;
    }
    expect(await rows()).toHaveLength(0);
    expect(await objects()).toHaveLength(0);
  });

  it("a row that disappears during the upload (e.g. swept as stale) discards the object and fails", async () => {
    const realPut = env.FILES.put.bind(env.FILES);
    (env.FILES as { put: unknown }).put = async (...args: Parameters<R2Bucket["put"]>) => {
      await env.DB.prepare("DELETE FROM files").run();
      return realPut(...args);
    };
    try {
      const res = await upload(png, withLength(png));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "upload_failed" });
    } finally {
      (env.FILES as { put: unknown }).put = realPut;
    }
    expect(await rows()).toHaveLength(0);
    expect(await objects()).toHaveLength(0);
  });

  it("an R2 put failure removes the pending row", async () => {
    const realPut = env.FILES.put.bind(env.FILES);
    (env.FILES as { put: unknown }).put = async () => { throw new Error("r2 down"); };
    try {
      const res = await upload(png, withLength(png));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "upload_failed" });
    } finally {
      (env.FILES as { put: unknown }).put = realPut;
    }
    expect(await rows()).toHaveLength(0);
  });

  it("a name collision retries with a new name", async () => {
    // Fill nothing: instead occupy the exact names the first attempts would produce by pre-seeding every 6-char name is impossible;
    // so assert the retry path through the repository with a taken name.
    const { reservePending } = await import("../src/db/files");
    const { randomName } = await import("../src/lib/names");
    const taken = randomName("png", () => new Uint8Array(12).fill(0));
    await reservePending(env.DB, { name: taken, ownerId: OWNER, originalName: "x", type: "image/png", now: 1 });
    expect(await reservePending(env.DB, { name: taken, ownerId: OWNER, originalName: "x", type: "image/png", now: 1 })).toBe(false);
    const { reserveUniqueName } = await import("../src/routes/upload");
    let calls = 0;
    const name = await reserveUniqueName(env.DB, { ext: "png", ownerId: OWNER, originalName: "x", type: "image/png", now: 1 },
      (ext) => (calls++ === 0 ? taken : `Other1.${ext}`));
    expect(name).toBe("Other1.png");
    expect(calls).toBe(2);
  });

  it("503 name_unavailable after the retries are used up", async () => {
    const { reserveUniqueName } = await import("../src/routes/upload");
    const { reservePending } = await import("../src/db/files");
    await reservePending(env.DB, { name: "Same00.png", ownerId: OWNER, originalName: "x", type: "image/png", now: 1 });
    expect(await reserveUniqueName(env.DB, { ext: "png", ownerId: OWNER, originalName: "x", type: "image/png", now: 1 }, () => "Same00.png")).toBeNull();
  });

  it("records last use of the token", async () => {
    await upload(png, withLength(png));
    const t = await env.DB.prepare("SELECT last_used_at FROM upload_tokens WHERE id='tok1'").first<{ last_used_at: number }>();
    expect(t!.last_used_at).toBeGreaterThan(0);
  });

  it("is 404 on the cdn host? no: /api/upload works there like on ss", async () => {
    const res = await upload(png, withLength(png), "https://cdn.marcopisco.com/api/upload");
    expect(res.status).toBe(200);
  });
});
