// Dashboard uploads larger than one request: an R2 multipart upload whose id stays on the pending row. The Worker only
// streams each chunk; R2 joins them.
import { waitUntil } from "cloudflare:workers";
import { hasCsrfHeader } from "../auth/csrf";
import { MAX_CHUNKED_BYTES, MAX_ETAG_LENGTH, MAX_UPLOAD_PARTS, UPLOAD_PART_BYTES } from "../config";
import {
  claimUpload, deleteRow, findAny, findOwnedReady, markReady, releaseFile, setUpload, touchUpload, type FileRow,
} from "../db/files";
import type { SessionRow } from "../db/sessions";
import { json } from "../lib/http";
import { objectMetadata, reserveUpload, streamKnownLength } from "./upload";

export type ChunkedStep = "start" | "part" | "finish" | "abort";

const bucketOf = (env: Env, isPrivate: boolean) => (isPrivate ? env.PRIVATE : env.FILES);
const partCount = (size: number) => Math.ceil(size / UPLOAD_PART_BYTES);
const failed = () => json({ error: "upload_failed" }, 500);
const gone = () => json({ error: "upload_gone" }, 404);
const badParts = () => json({ error: "bad_parts" }, 400);
const uploaded = (env: Env, name: string, isPrivate: boolean) =>
  json({ name, url: `${env.SHARE_BASE_URL}/u/${name}`, private: isPrivate });

/**
 * Drops an unfinished upload: the multipart upload, the object, then the row. The caller holds the row busy. Both
 * buckets, since a stale single upload may have half-written either one.
 */
export async function discardUpload(env: Env, file: FileRow): Promise<void> {
  if (file.uploadId) {
    // already completed, aborted or expired: nothing left to free, and R2 aborts a forgotten one after 7 days
    await bucketOf(env, file.private).resumeMultipartUpload(file.name, file.uploadId).abort().catch(() => undefined);
  }
  await env.FILES.delete(file.name);
  await env.PRIVATE.delete(file.name);
  await deleteRow(env.DB, file.name);
}

async function start(request: Request, session: SessionRow, env: Env): Promise<Response> {
  const flag = request.headers.get("x-protected");
  if (flag !== null && flag !== "1") return json({ error: "bad_protected_header" }, 400);
  const declared = request.headers.get("x-upload-size") ?? "";
  const size = Number(declared);
  if (!/^\d+$/.test(declared) || !Number.isSafeInteger(size)) return json({ error: "bad_size" }, 400);
  if (size === 0) return json({ error: "empty_file" }, 400);
  if (size > MAX_CHUNKED_BYTES) return json({ error: "too_large" }, 413);

  const isPrivate = flag === "1";
  const now = Date.now();
  const reserved = await reserveUpload(request, env, { ownerId: session.ownerId, isPrivate, now });
  if (!reserved) return json({ error: "name_unavailable" }, 503);
  const { name, type, downloadName } = reserved;
  let upload: R2MultipartUpload | undefined;
  try {
    upload = await bucketOf(env, isPrivate).createMultipartUpload(name, {
      httpMetadata: objectMetadata(type, downloadName, isPrivate),
    });
    await setUpload(env.DB, name, upload.uploadId, size, now);
  } catch {
    await upload?.abort().catch(() => undefined);
    await deleteRow(env.DB, name).catch(() => undefined);
    return failed();
  }
  return json({ name, partBytes: UPLOAD_PART_BYTES, parts: partCount(size) });
}

async function part(request: Request, url: URL, session: SessionRow, env: Env): Promise<Response> {
  const name = url.searchParams.get("name") ?? "";
  const file = await touchUpload(env.DB, name, session.ownerId, Date.now());
  if (!file) return gone();
  const raw = url.searchParams.get("part") ?? "";
  const n = Number(raw);
  const parts = partCount(file.size);
  const length = n < parts ? UPLOAD_PART_BYTES : file.size - (parts - 1) * UPLOAD_PART_BYTES;
  if (!/^\d+$/.test(raw) || n < 1 || n > parts || request.headers.get("content-length") !== String(length) || !request.body) {
    return json({ error: "bad_part" }, 400);
  }
  let etag: string;
  try {
    const upload = bucketOf(env, file.private).resumeMultipartUpload(name, file.uploadId!);
    etag = (await streamKnownLength(request.body, length, (body) => upload.uploadPart(n, body))).etag;
  } catch {
    return failed();
  }
  if (!(await touchUpload(env.DB, name, session.ownerId, Date.now()))) return gone();
  return json({ etag });
}

/** The body's `etags`, in chunk order; null unless it is a list of plausible etags. */
async function readEtags(request: Request): Promise<string[] | null> {
  const body = (await request.json().catch(() => null)) as { etags?: unknown } | null;
  const etags = body?.etags;
  if (!Array.isArray(etags) || etags.length > MAX_UPLOAD_PARTS) return null;
  const plausible = (e: unknown) => typeof e === "string" && e.length > 0 && e.length <= MAX_ETAG_LENGTH;
  return etags.every(plausible) ? (etags as string[]) : null;
}

/** Can be repeated: a first answer that was lost must not cost the file. */
async function finish(request: Request, url: URL, session: SessionRow, env: Env): Promise<Response> {
  const name = url.searchParams.get("name") ?? "";
  const etags = await readEtags(request);
  if (!etags) return badParts();
  const now = Date.now();
  const file = await claimUpload(env.DB, name, session.ownerId, now);
  if (!file) {
    const done = await findOwnedReady(env.DB, name, session.ownerId);
    if (done) return uploaded(env, name, done.private);
    // still pending and ours: another request holds it for a moment, so the page should ask again
    const row = await findAny(env.DB, name);
    return row?.ownerId === session.ownerId && row.uploadId ? failed() : gone();
  }

  const bucket = bucketOf(env, file.private);
  try {
    if (etags.length !== partCount(file.size)) return badParts();
    let size: number | undefined;
    try {
      const upload = bucket.resumeMultipartUpload(name, file.uploadId!);
      size = (await upload.complete(etags.map((etag, i) => ({ partNumber: i + 1, etag })))).size;
    } catch {
      size = (await bucket.head(name))?.size; // there already when an earlier finish joined the chunks
    }
    // R2 said no and nothing was joined: maybe a passing fault, so an answer the page retries, never one it gives up on
    if (size === undefined) return failed();
    if (size !== file.size) return badParts();
    if (await markReady(env.DB, name, size, now)) return uploaded(env, name, file.private);
    const row = await findAny(env.DB, name);
    if (row?.status === "ready" && row.ownerId === session.ownerId) return uploaded(env, name, row.private);
    await bucket.delete(name); // never an object without its row
    return failed();
  } catch (e) {
    console.error(JSON.stringify({ event: "upload_finish_failed", name, error: String(e) }));
    return failed();
  } finally {
    // markReady clears the mark itself; every other way out has to, or the upload stays held for an hour
    await releaseFile(env.DB, name, now).catch(() => undefined);
  }
}

async function abort(url: URL, session: SessionRow, env: Env): Promise<Response> {
  const name = url.searchParams.get("name") ?? "";
  const file = await claimUpload(env.DB, name, session.ownerId, Date.now());
  if (!file) return json({ aborted: false });
  try {
    await discardUpload(env, file);
  } catch (e) {
    // the row stays busy, so the hourly job takes it up again
    console.error(JSON.stringify({ event: "upload_abort_failed", name, error: String(e) }));
    return json({ aborted: false });
  }
  return json({ aborted: true });
}

export async function handleChunkedUpload(
  step: ChunkedStep, request: Request, url: URL, session: SessionRow, env: Env,
): Promise<Response> {
  if (!hasCsrfHeader(request, session, env)) return json({ error: "refused" }, 403);
  if (step === "start") return start(request, session, env);
  if (step === "part") return part(request, url, session, env);
  if (step === "finish") {
    const answer = finish(request, url, session, env);
    waitUntil(answer); // a browser that drops off now must not leave the file joined but never marked ready
    return answer;
  }
  return abort(url, session, env);
}
