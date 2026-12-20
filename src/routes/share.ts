import { PUBLIC_FILE_CACHE_CONTROL, TEXT_PREVIEW_BYTES } from "../config";
import { addView, consumeView, findReady, isSealed, type FileRow } from "../db/files";
import { addLinkView, consumeLinkView, findEnabledLink } from "../db/links";
import { htmlResponse, NO_STORE, redirect } from "../lib/http";
import { previewKind } from "../lib/mime";
import { viewPageUrl } from "../lib/purge";
import { streamObject } from "../lib/stream";
import { hasUnlock, makeViewGrant } from "../lib/unlock";
import type { ValueRoute } from "../router";
import { errorPage } from "../views/errors";
import { passwordPage } from "../views/password";
import { renderViewPage, type TextPreview } from "../views/view";

const notFound = (env: Env) => errorPage(env, 404, "not found", "There is nothing at this address.");

export const VIEW_CACHE_CONTROL = "public, max-age=60, s-maxage=600";

async function readTextPreview(bucket: R2Bucket, f: FileRow): Promise<TextPreview | null> {
  if (previewKind(f.type) !== "text") return null;
  const obj = await bucket.get(f.name, { range: { offset: 0, length: TEXT_PREVIEW_BYTES } });
  if (!obj) return null;
  return {
    text: new TextDecoder("utf-8").decode(await obj.arrayBuffer()),
    truncated: f.size > TEXT_PREVIEW_BYTES,
  };
}

async function viewPublic(file: FileRow, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const preview = await readTextPreview(env.FILES, file);
  const html = renderViewPage(env, file, preview, `${env.FILES_BASE_URL}/${encodeURIComponent(file.name)}`);
  // A page that embeds the file's text is never cached: only pages that link to the bytes are.
  const cacheable = preview === null;
  const res = htmlResponse(html, 200, env, { "cache-control": cacheable ? VIEW_CACHE_CONTROL : NO_STORE });
  if (request.method !== "HEAD") {
    if (cacheable) ctx.waitUntil(caches.default.put(cacheKey(env, file.name), res.clone()));
    ctx.waitUntil(addView(env.DB, file.name, Date.now()));
  }
  res.headers.set("x-ss-cache", "miss");
  return res;
}

async function viewProtected(file: FileRow, request: Request, env: Env): Promise<Response> {
  if (isSealed(file)) return notFound(env); // a dashboard upload whose protection is not set yet
  const target = { kind: "f", key: file.name, passwordHash: file.passwordHash } as const;
  const now = Date.now();
  if (file.passwordHash && !(await hasUnlock(request, env, target, now))) {
    return passwordPage(env, { action: `/view/${file.name}`, subject: "this file" });
  }
  if (request.method === "HEAD") {
    return file.maxViews !== null && file.views >= file.maxViews ? notFound(env) : new Response(null, { headers: { "cache-control": NO_STORE } });
  }
  if (!(await consumeView(env.DB, file.name, now))) return notFound(env);
  const html = renderViewPage(env, file, await readTextPreview(env.PRIVATE, file), `/view/${file.name}/file`);
  // Only a counted view earns the short grant that /view/<name>/file accepts.
  const headers = new Headers({ "cache-control": NO_STORE, "set-cookie": await makeViewGrant(env, target, now) });
  return htmlResponse(html, 200, env, headers);
}

/**
 * The cache key is the canonical view URL of the routed name, never the raw request URL: every query string and
 * percent-encoded spelling of a name shares one entry, the one purgeFileCaches drops on protect and delete.
 */
const cacheKey = (env: Env, name: string): Request => new Request(viewPageUrl(env, name), { method: "GET" });

async function handleView(name: string, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const hit = await caches.default.match(cacheKey(env, name));
  if (hit) {
    if (request.method !== "HEAD") ctx.waitUntil(addView(env.DB, name, Date.now()));
    const out = new Response(hit.body, hit);
    out.headers.set("x-ss-cache", "hit");
    return out;
  }
  const file = await findReady(env.DB, name);
  if (!file) return notFound(env);
  return file.private ? viewProtected(file, request, env) : viewPublic(file, request, env, ctx);
}

async function handleGo(code: string, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const link = await findEnabledLink(env.DB, code);
  if (!link) return notFound(env);
  const target = { kind: "l", key: link.code, passwordHash: link.passwordHash } as const;
  if (link.passwordHash && !(await hasUnlock(request, env, target, Date.now()))) {
    return passwordPage(env, { action: `/go/${code}`, subject: "this link" });
  }
  if (link.maxViews !== null && request.method === "HEAD") {
    // A HEAD must neither spend a view nor hand out the destination for free.
    if (link.views >= link.maxViews) return notFound(env);
    return new Response(null, { status: 405, headers: { allow: "GET, POST", "cache-control": "no-store" } });
  }
  if (link.private) {
    if (request.method !== "HEAD" && !(await consumeLinkView(env.DB, link.id))) return notFound(env);
  } else if (request.method !== "HEAD") {
    ctx.waitUntil(addLinkView(env.DB, link.id));
  }
  return redirect(link.destination, 302, { "cache-control": "no-store" });
}

export async function handleShare(
  route: ValueRoute,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  switch (route.kind) {
    case "view": return handleView(route.value, request, env, ctx);
    case "go": return handleGo(route.value, request, env, ctx);
    case "u": {
      const file = await findReady(env.DB, route.value);
      return file ? redirect(`/view/${route.value}`, 302, { "cache-control": "no-store" }) : notFound(env);
    }
    case "file": {
      // Only without a files host: the bytes of a public file, with the headers its public bucket would send.
      const file = await findReady(env.DB, route.value);
      if (!file || file.private) return notFound(env);
      return streamObject(env.FILES, file.name, request, PUBLIC_FILE_CACHE_CONTROL);
    }
    default: return notFound(env);
  }
}
