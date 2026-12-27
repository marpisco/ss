import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CHUNKED_BYTES, UPLOAD_PART_BYTES } from "../src/config";
import { call, fileRow, OWNER, resetDb, seedFile, signIn } from "./helpers";

const APP = "https://ss.nvld.dev";
const SHARE = "https://nvld.dev";
let session: { cookie: string; csrf: string };

type Opts = {
  session?: { cookie: string; csrf: string }; csrf?: string | null; origin?: string | null; cookie?: string | null;
  headers?: Record<string, string>; method?: string; body?: BodyInit;
};

function post(path: string, o: Opts = {}): Promise<Response> {
  const who = o.session ?? session;
  const headers: Record<string, string> = { ...o.headers };
  if (o.csrf !== null) headers["x-csrf-token"] = o.csrf ?? who.csrf;
  if (o.origin !== null) headers.origin = o.origin ?? APP;
  if (o.cookie !== null) headers.cookie = o.cookie ?? who.cookie;
  return call(`${APP}/dashboard/upload/${path}`, { method: o.method ?? "POST", body: o.body, headers, redirect: "manual" });
}
const start = (size: number | string, o: Opts = {}) =>
  post("start", { ...o, headers: { "x-filename": "clip.png", "x-upload-size": String(size), ...o.headers } });
const part = (name: string, n: number | string, bytes: Uint8Array, o: Opts = {}) =>
  post(`part?name=${name}&part=${n}`, { body: bytes, ...o, headers: { "content-length": String(bytes.length), ...o.headers } });
const finish = (name: string, etags: unknown, o: Opts = {}) =>
  post(`finish?name=${name}`, { body: JSON.stringify({ etags }), ...o });
const abort = (name: string, o: Opts = {}) => post(`abort?name=${name}`, o);

async function started(size: number, o: Opts = {}): Promise<string> {
  const res = await start(size, o);
  expect(res.status).toBe(200);
  return ((await res.json()) as { name: string }).name;
}
async function etagOf(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  return ((await res.json()) as { etag: string }).etag;
}
const small = new TextEncoder().encode("hello");
/** A started one-chunk upload with its chunk stored. */
async function oneChunk(o: Opts = {}): Promise<{ name: string; etags: string[] }> {
  const name = await started(small.length, o);
  return { name, etags: [await etagOf(await part(name, 1, small, o))] };
}

const rows = async () => (await env.DB.prepare("SELECT * FROM files").all<Record<string, unknown>>()).results;
const keys = async (b: R2Bucket) => (await b.list()).objects.map((o) => o.key);
const answer = async (res: Response) => [res.status, await res.json()];
const sha = async (b: ArrayBuffer | Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));

/** Replaces one method of a binding for the length of `run`. */
async function stubbed<T extends object>(target: T, method: keyof T, stub: unknown, run: () => Promise<void>) {
  const real = target[method];
  (target as Record<keyof T, unknown>)[method] = stub;
  try {
    await run();
  } finally {
    (target as Record<keyof T, unknown>)[method] = real;
  }
}

beforeEach(async () => {
  await resetDb();
  for (const b of [env.FILES, env.PRIVATE]) for (const k of await keys(b)) await b.delete(k);
  session = await signIn();
  vi.spyOn(globalThis, "fetch").mockImplementation((async () => new Response(JSON.stringify({ success: true }))) as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

describe("round trip", () => {
  const big = new Uint8Array(UPLOAD_PART_BYTES + 5);
  big.set([1, 2, 3, 4, 5, 6, 7, 8], UPLOAD_PART_BYTES - 4); // across the seam

  it("two chunks become one file with the same bytes and the single upload's metadata", async () => {
    const res = await start(big.length, { headers: { "x-filename": "caf%C3%A9.png" } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ name: expect.stringMatching(/^[A-Za-z0-9]{6}\.png$/), partBytes: UPLOAD_PART_BYTES, parts: 2 });
    const name = String(body.name);
    const uploadId = String((await fileRow(name))!.upload_id);
    expect(JSON.stringify(body)).not.toContain(uploadId);
    expect(await fileRow(name)).toMatchObject({ status: "pending", size: big.length, owner_id: OWNER });

    const etags = [
      await etagOf(await part(name, 1, big.subarray(0, UPLOAD_PART_BYTES))),
      await etagOf(await part(name, 2, big.subarray(UPLOAD_PART_BYTES))),
    ];
    const done = await finish(name, etags);
    expect(done.headers.get("cache-control")).toBe("no-store");
    expect(await answer(done)).toEqual([200, { name, url: `${SHARE}/u/${name}`, private: false }]);
    const obj = (await env.FILES.get(name))!;
    expect(await sha(await obj.arrayBuffer())).toEqual(await sha(big));
    expect(obj.httpMetadata).toMatchObject({
      contentType: "image/png", cacheControl: "public, max-age=86400",
      contentDisposition: "inline; filename=\"caf_.png\"; filename*=UTF-8''caf%C3%A9.png",
    });
    expect(await fileRow(name)).toMatchObject({
      status: "ready", size: big.length, private: 0, original_name: "café.png",
      upload_id: null, last_part_at: null, busy_since: null,
    });
    expect(await keys(env.PRIVATE)).toHaveLength(0);
  });

  it("a protected upload lands only in ss-private, without a cache header, sealed", async () => {
    const { name, etags } = await oneChunk({ headers: { "x-protected": "1" } });
    expect(await answer(await finish(name, etags))).toEqual([200, { name, url: `${SHARE}/u/${name}`, private: true }]);
    expect(await keys(env.FILES)).toHaveLength(0);
    expect((await env.PRIVATE.head(name))!.httpMetadata?.cacheControl).toBeUndefined();
    expect(await fileRow(name)).toMatchObject({ status: "ready", private: 1, password_hash: null, max_views: null });
    expect((await call(`${SHARE}/view/${name}`)).status).toBe(404);
  });
});

describe("start refuses", () => {
  it.each([
    ["no size", "", 400, "bad_size"],
    ["a size that is not a number", "1.5", 400, "bad_size"],
    ["a negative size", "-1", 400, "bad_size"],
    ["an unsafe integer", "9007199254740993", 400, "bad_size"],
    ["an empty file", "0", 400, "empty_file"],
    ["a file over the cap", String(MAX_CHUNKED_BYTES + 1), 413, "too_large"],
  ])("%s", async (_label, size, status, error) => {
    expect(await answer(await start(size))).toEqual([status, { error }]);
    expect(await rows()).toHaveLength(0);
  });

  it("the cap itself is accepted, as 10,000 chunks", async () => {
    expect(await (await start(MAX_CHUNKED_BYTES)).json()).toMatchObject({ parts: 10_000 });
  });

  it("X-Protected other than 1", async () => {
    expect(await answer(await start(5, { headers: { "x-protected": "yes" } }))).toEqual([400, { error: "bad_protected_header" }]);
    expect(await rows()).toHaveLength(0);
  });

  it("503 when no free name is found", async () => {
    await seedFile({ name: "AAAAAA.png" });
    vi.spyOn(crypto, "getRandomValues").mockImplementation(((a: Uint8Array) => a.fill(0)) as typeof crypto.getRandomValues);
    expect(await answer(await start(5))).toEqual([503, { error: "name_unavailable" }]);
  });

  it("500 when R2 cannot open the upload, leaving no row", async () => {
    await stubbed(env.FILES, "createMultipartUpload", async () => { throw new Error("r2 down"); }, async () => {
      expect(await answer(await start(5))).toEqual([500, { error: "upload_failed" }]);
    });
    expect(await rows()).toHaveLength(0);
  });
});

describe("part refuses", () => {
  it("a part number outside the file or a wrong length", async () => {
    const name = await started(small.length);
    for (const n of [0, 2, "x", "", "1.5"]) {
      expect(await answer(await part(name, n, small)), String(n)).toEqual([400, { error: "bad_part" }]);
    }
    expect(await answer(await part(name, 1, small.subarray(1)))).toEqual([400, { error: "bad_part" }]);
  });

  it("404 for a name with no open upload", async () => {
    await seedFile({ name: "Done1.png" });
    for (const name of ["Nope1.png", "Done1.png", ""]) {
      expect(await answer(await part(name, 1, small)), name).toEqual([404, { error: "upload_gone" }]);
    }
  });

  it("500 when R2 fails, keeping the upload for another try", async () => {
    const name = await started(small.length);
    const broken = () => ({ uploadPart: async () => { throw new Error("r2 down"); } });
    await stubbed(env.FILES, "resumeMultipartUpload", broken, async () => {
      expect(await answer(await part(name, 1, small))).toEqual([500, { error: "upload_failed" }]);
    });
    expect((await part(name, 1, small)).status).toBe(200);
  });

  it("touches the row when a chunk starts and when it is stored", async () => {
    const name = await started(small.length);
    let clock = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let atStart: unknown;
    const resume = env.FILES.resumeMultipartUpload.bind(env.FILES);
    await stubbed(env.FILES, "resumeMultipartUpload", (key: string, id: string) => {
      const real = resume(key, id);
      return {
        uploadPart: async (n: number, body: ReadableStream) => {
          atStart = (await fileRow(name))!.last_part_at;
          const stored = await real.uploadPart(n, body);
          clock = 2000;
          return stored;
        },
      };
    }, async () => { await etagOf(await part(name, 1, small)); });
    expect(atStart).toBe(1000);
    expect((await fileRow(name))!.last_part_at).toBe(2000);
  });
});

describe("finish", () => {
  it.each([
    ["not JSON", "nope"],
    ["no etags", "{}"],
    ["etags that are not an array", '{"etags":"a"}'],
    ["too few", '{"etags":[]}'],
    ["too many", '{"etags":["a","b"]}'],
    ["an empty etag", '{"etags":[""]}'],
    ["an etag that is not a string", '{"etags":[1]}'],
    ["an etag over 200 characters", JSON.stringify({ etags: ["a".repeat(201)] })],
  ])("400 for %s, and the upload stays usable", async (_label, body) => {
    const { name, etags } = await oneChunk();
    expect(await answer(await post(`finish?name=${name}`, { body }))).toEqual([400, { error: "bad_parts" }]);
    expect(await fileRow(name)).toMatchObject({ status: "pending", busy_since: null });
    expect((await finish(name, etags)).status).toBe(200);
  });

  it("an etag R2 does not know: 500, and the upload stays usable", async () => {
    const { name, etags } = await oneChunk();
    expect(await answer(await finish(name, ["a"]))).toEqual([500, { error: "upload_failed" }]);
    expect((await finish(name, etags)).status).toBe(200);
  });

  it("a passing R2 error while joining is a 500, so the page retries instead of dropping the upload", async () => {
    const { name, etags } = await oneChunk();
    const down = async () => { throw new Error("internal error (10001)"); };
    await stubbed(env.FILES, "resumeMultipartUpload", () => ({ complete: down }), async () => {
      expect(await answer(await finish(name, etags))).toEqual([500, { error: "upload_failed" }]);
    });
    expect(await fileRow(name)).toMatchObject({ status: "pending", busy_since: null });
    expect((await finish(name, etags)).status).toBe(200);
  });

  it("with a chunk missing: refused and no file is listed", async () => {
    const name = await started(UPLOAD_PART_BYTES + 5);
    const second = await etagOf(await part(name, 2, small));
    expect(await answer(await finish(name, ["missing", second]))).toEqual([500, { error: "upload_failed" }]);
    expect(await fileRow(name)).toMatchObject({ status: "pending" });
    expect(await env.FILES.head(name)).toBeNull();
    const page = await call(`${APP}/dashboard`, { headers: { cookie: session.cookie } });
    expect(await page.text()).not.toContain(name);
  });

  it("sent twice gives the same answer and keeps the file", async () => {
    const { name, etags } = await oneChunk();
    const first = await answer(await finish(name, etags));
    expect(await answer(await finish(name, etags))).toEqual(first);
    expect(first[0]).toBe(200);
    expect(await (await env.FILES.get(name))!.text()).toBe("hello");
    expect(await fileRow(name)).toMatchObject({ status: "ready" });
  });

  it("repeated after R2 joined the chunks but the row was never marked ready", async () => {
    const { name, etags } = await oneChunk();
    const uploadId = String((await fileRow(name))!.upload_id);
    await env.FILES.resumeMultipartUpload(name, uploadId).complete([{ partNumber: 1, etag: etags[0]! }]);
    expect((await finish(name, etags)).status).toBe(200);
    expect(await fileRow(name)).toMatchObject({ status: "ready", size: small.length });
  });

  it("500 while another request holds the upload, so the page asks again", async () => {
    const { name, etags } = await oneChunk();
    await env.DB.prepare("UPDATE files SET busy_since=1 WHERE name=?").bind(name).run();
    expect(await answer(await finish(name, etags))).toEqual([500, { error: "upload_failed" }]);
    expect(await fileRow(name)).toMatchObject({ status: "pending", busy_since: 1 });
  });

  it("404 for a name with no upload", async () => {
    expect(await answer(await finish("Nope1.png", ["a"]))).toEqual([404, { error: "upload_gone" }]);
  });

  it("500 when R2 cannot be asked, releasing the row", async () => {
    const { name, etags } = await oneChunk();
    const down = async () => { throw new Error("r2 down"); };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await stubbed(env.FILES, "resumeMultipartUpload", () => ({ complete: down }), async () => {
      await stubbed(env.FILES, "head", down, async () => {
        expect(await answer(await finish(name, etags))).toEqual([500, { error: "upload_failed" }]);
      });
    });
    expect(await fileRow(name)).toMatchObject({ status: "pending", busy_since: null });
    expect((await finish(name, etags)).status).toBe(200);
  });
});

describe("start", () => {
  it("takes the type of a file without an extension from Content-Type, like a single upload", async () => {
    const name = await started(5, { headers: { "x-filename": "shot", "content-type": "image/png" } });
    expect(await fileRow(name)).toMatchObject({ type: "image/png", original_name: "shot" });
  });
});

describe("abort", () => {
  it("drops the row and the multipart upload", async () => {
    const name = await started(small.length);
    const uploadId = String((await fileRow(name))!.upload_id);
    expect(await answer(await abort(name))).toEqual([200, { aborted: true }]);
    expect(await rows()).toHaveLength(0);
    await expect(env.FILES.resumeMultipartUpload(name, uploadId).uploadPart(1, small)).rejects.toThrow();
    expect(await answer(await abort(name))).toEqual([200, { aborted: false }]);
  });

  it("leaves a finished file alone", async () => {
    const { name, etags } = await oneChunk();
    await finish(name, etags);
    expect(await answer(await abort(name))).toEqual([200, { aborted: false }]);
    expect(await env.FILES.head(name)).not.toBeNull();
    expect(await fileRow(name)).toMatchObject({ status: "ready" });
  });
});

describe("who may", () => {
  it("another user's upload name is a 404 on every step and nothing changes", async () => {
    const { name, etags } = await oneChunk();
    const before = await fileRow(name);
    const other = await signIn("usr_OTHER");
    expect(await answer(await part(name, 1, small, { session: other }))).toEqual([404, { error: "upload_gone" }]);
    expect(await answer(await finish(name, etags, { session: other }))).toEqual([404, { error: "upload_gone" }]);
    expect(await answer(await abort(name, { session: other }))).toEqual([200, { aborted: false }]);
    expect(await fileRow(name)).toEqual(before);
    await finish(name, etags);
    expect(await answer(await finish(name, etags, { session: other }))).toEqual([404, { error: "upload_gone" }]);
  });

  it.each(["start", "part?name=x&part=1", "finish?name=x", "abort?name=x"])("%s wants a session, CSRF, origin and POST", async (path) => {
    expect(await answer(await post(path, { cookie: null }))).toEqual([401, { error: "signed_out" }]);
    for (const o of [{ csrf: null }, { csrf: "wrong" }, { origin: null }, { origin: SHARE }]) {
      const res = await post(path, o);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await answer(res), JSON.stringify(o)).toEqual([403, { error: "refused" }]);
    }
    expect((await post(path, { method: "GET" })).status).toBe(404);
    expect(await rows()).toHaveLength(0);
  });
});
