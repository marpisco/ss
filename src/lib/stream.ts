import { NO_STORE } from "./http";

/**
 * Streams an R2 object: Range support, never sniffed, never scripted. `cacheControl` is no-store for the signed-in or
 * unlocked reader; public files pass their public cache header.
 */
export async function streamObject(
  bucket: R2Bucket, name: string, request: Request, cacheControl: string = NO_STORE,
): Promise<Response> {
  const ranged = request.headers.has("range");
  let obj: R2Object | R2ObjectBody | null;
  try {
    obj = await (request.method === "HEAD" ? bucket.head(name) : bucket.get(name, ranged ? { range: request.headers } : undefined));
  } catch {
    return new Response("Range not satisfiable", { status: 416, headers: { "cache-control": NO_STORE } });
  }
  if (!obj) return new Response("Not found", { status: 404, headers: { "cache-control": NO_STORE } });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", cacheControl);
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "sandbox");
  let status = 200;
  let length = obj.size;
  if (ranged && "range" in obj && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const offset = r.offset ?? Math.max(0, obj.size - (r.suffix ?? obj.size));
    length = r.length ?? obj.size - offset;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    status = 206;
  }
  headers.set("content-length", String(length));
  const body = request.method === "HEAD" || !("body" in obj) ? null : (obj.body as ReadableStream);
  return new Response(body, { status, headers });
}
