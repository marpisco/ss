import { authenticateToken } from "../auth/token";
import { MAX_UPLOAD_BYTES, NAME_RETRIES, PUBLIC_FILE_CACHE_CONTROL } from "../config";
import { deleteRow, markReady, reservePending } from "../db/files";
import { touchToken } from "../db/tokens";
import { json } from "../lib/http";
import { contentDisposition, contentTypeForExtension } from "../lib/mime";
import { decodeFilenameHeader, extensionFor, isReservedName, randomName, sanitizeOriginalName } from "../lib/names";

type Reservation = { ext: string; ownerId: string; originalName: string; type: string; now: number; private?: boolean };

/** The D1 primary key is the collision check: R2 put would silently overwrite. */
export async function reserveUniqueName(
  db: D1Database, r: Reservation, generate: (ext: string) => string = randomName,
): Promise<string | null> {
  for (let i = 0; i < NAME_RETRIES; i++) {
    const name = generate(r.ext);
    if (isReservedName(name)) continue;
    if (await reservePending(db, { name, ownerId: r.ownerId, originalName: r.originalName, type: r.type, now: r.now, private: r.private })) {
      return name;
    }
  }
  return null;
}

async function discard(env: Env, bucket: R2Bucket, name: string): Promise<void> {
  await bucket.delete(name).catch(() => undefined);
  await deleteRow(env.DB, name).catch(() => undefined);
}

/**
 * The pending row an upload starts with: a fresh name, the type from the file name (never the client's Content-Type
 * alone) and the name it downloads as. Null when no free name was found.
 */
export async function reserveUpload(
  request: Request, env: Env, o: { ownerId: string; isPrivate: boolean; now: number },
): Promise<{ name: string; type: string; downloadName: string } | null> {
  const filename = decodeFilenameHeader(request.headers.get("x-filename"));
  const ext = extensionFor(filename, request.headers.get("content-type"));
  const type = contentTypeForExtension(ext); // an unknown extension is octet-stream
  const original = filename ? sanitizeOriginalName(filename) : "";

  const name = await reserveUniqueName(env.DB, {
    ext, ownerId: o.ownerId, originalName: original || "upload", type, now: o.now, private: o.isPrivate,
  });
  if (!name) return null;
  if (!original) await env.DB.prepare("UPDATE files SET original_name=? WHERE name=?").bind(name, name).run();
  return { name, type, downloadName: original || name };
}

export const objectMetadata = (type: string, downloadName: string, isPrivate: boolean): R2HTTPMetadata => ({
  contentType: type,
  contentDisposition: contentDisposition(downloadName),
  // private objects are only streamed by the Worker with no-store; they never carry a public cache header
  ...(isPrivate ? {} : { cacheControl: PUBLIC_FILE_CACHE_CONTROL }),
});

/** R2 needs a known length: FixedLengthStream also fails the write if the body is shorter or longer. Never buffers. */
export async function streamKnownLength<T>(
  body: ReadableStream, length: number, write: (stream: ReadableStream) => Promise<T>,
): Promise<T> {
  const fixed = new FixedLengthStream(length);
  const piped = body.pipeTo(fixed.writable).catch(() => undefined);
  const result = await write(fixed.readable);
  await piped;
  return result;
}

export type Stored = { name: string; type: string };

/**
 * Streams the raw request body (X-Filename names it) into R2 under a fresh random name, with a pending row that turns
 * ready only once the stored size matches. `isPrivate` writes straight to ss-private with a private row (no password and
 * no limit yet), so the bytes never reach the public bucket or a cache. A Response is an error to send back.
 */
export async function storeUpload(
  request: Request, env: Env, o: { ownerId: string; isPrivate: boolean; now: number },
): Promise<Stored | Response> {
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared)) return json({ error: "length_required" }, 411);
  const length = Number(declared);
  if (length > MAX_UPLOAD_BYTES) return json({ error: "too_large" }, 413);
  if (length === 0 || !request.body) return json({ error: "empty_file" }, 400);

  const reserved = await reserveUpload(request, env, o);
  if (!reserved) return json({ error: "name_unavailable" }, 503);
  const { name, type, downloadName } = reserved;

  const bucket = o.isPrivate ? env.PRIVATE : env.FILES;
  try {
    const httpMetadata = objectMetadata(type, downloadName, o.isPrivate);
    await streamKnownLength(request.body, length, (body) => bucket.put(name, body, { httpMetadata }));
  } catch {
    await discard(env, bucket, name);
    return json({ error: "upload_failed" }, 500);
  }

  const stored = await bucket.head(name);
  if (!stored || stored.size !== length) {
    await discard(env, bucket, name);
    return json({ error: "size_mismatch" }, 400);
  }
  let ready = false;
  try {
    ready = await markReady(env.DB, name, length);
  } catch {
    // ready stays false
  }
  if (!ready) {
    await discard(env, bucket, name); // never an object without its row
    return json({ error: "upload_failed" }, 500);
  }
  return { name, type };
}

export async function handleUpload(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const auth = await authenticateToken(request, env);
  if (auth instanceof Response) return auth;
  const now = Date.now();
  const stored = await storeUpload(request, env, { ownerId: auth.ownerId, isPrivate: false, now });
  if (stored instanceof Response) return stored;
  ctx.waitUntil(touchToken(env.DB, auth.id, now));
  return json({ files: [{ id: stored.name, name: stored.name, type: stored.type, url: `${env.SHARE_BASE_URL}/u/${stored.name}` }] });
}
