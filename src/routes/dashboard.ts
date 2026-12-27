import { hasCsrfHeader, requireCsrf } from "../auth/csrf";
import { currentSession } from "../auth/session";
import { FILE_BUSY_MESSAGE, MAX_DESTINATION_LENGTH, TOKEN_PREFIX, UPLOAD_SCRIPT_PATH } from "../config";
import { findOwnedReady, listFiles, type FileRow } from "../db/files";
import { createLink, deleteLink, listLinks, setLinkProtection } from "../db/links";
import type { SessionRow } from "../db/sessions";
import { createToken, listTokens, revokeToken } from "../db/tokens";
import { randomToken, sha256Hex } from "../lib/crypto";
import { deleteFile } from "../lib/deleteFile";
import { readFileListState, viewCookie } from "../lib/fileList";
import { json, NO_STORE, redirect } from "../lib/http";
import { hashPassword } from "../lib/password";
import { applyFileProtection, type Protection } from "../lib/protection";
import { randomCode, isValidName, isValidVanity } from "../lib/names";
import { streamObject } from "../lib/stream";
import { errorPage } from "../views/errors";
import {
  accessLabel, dashboardPage, errorNotice, renderFileDetail, renderFiles, renderLinkDetail, renderLinks, renderTokens,
} from "../views/dashboard";
import { buildSxcu } from "../views/sxcu";
import { handleChunkedUpload, type ChunkedStep } from "./chunkedUpload";
import { validateDestination } from "./shorten";
import { storeUpload } from "./upload";

const MAX_PASSWORD_LENGTH = 1024;
const MAX_VIEW_LIMIT = 1_000_000_000;

function decodeName(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null; // broken percent-encoding
  }
}

const notFound = (env: Env) => errorPage(env, 404, "not found", "There is nothing at this address.");
const back = (to: string) => redirect(to, 303, { "cache-control": NO_STORE });

type Current = { password: string | null; maxViews: number | null };

const LIMIT_PROBLEM = "the view limit must be a whole number of 1 or more";

/** Empty means no limit (null); undefined means the value is not a whole number from 1 to MAX_VIEW_LIMIT. */
function parseViewLimit(raw: string | File | null): number | null | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const text = raw.trim();
  const n = Number(text);
  return /^\d+$/.test(text) && n >= 1 && n <= MAX_VIEW_LIMIT ? n : undefined;
}

/** A new, non-empty password against its confirmation. */
const newPasswordProblem = (password: string, confirm: string | File | null): string | null =>
  password.length > MAX_PASSWORD_LENGTH ? "that password is too long"
  : password !== confirm ? "the two passwords do not match" : null;

/** Turns the protection form into the new state. A string result is a message for a 400. */
async function nextProtection(form: FormData, current: Current): Promise<Protection | string> {
  const action = form.get("action");
  let passwordHash = current.password;
  let maxViews = current.maxViews;
  if (action === "remove_password") passwordHash = null;
  else if (action === "remove_limit") maxViews = null;
  else if (action === "save") {
    const password = form.get("password");
    if (typeof password === "string" && password !== "") {
      if (password.length > MAX_PASSWORD_LENGTH) return "that password is too long";
      passwordHash = await hashPassword(password);
    }
    const limit = parseViewLimit(form.get("max_views"));
    if (limit === undefined) return LIMIT_PROBLEM;
    if (limit !== null) maxViews = limit;
  } else return "unknown action";
  return { passwordHash, maxViews };
}

async function filesHome(request: Request, session: SessionRow, env: Env): Promise<Response> {
  const { state, remember } = readFileListState(request);
  const { rows, total } = await listFiles(env.DB, session.ownerId, {
    q: state.q || undefined, page: state.page, sort: state.sort, order: state.order,
  });
  const res = dashboardPage(env, session, "files", "files", renderFiles(session, env, rows, total, state), 200, {
    script: UPLOAD_SCRIPT_PATH,
  });
  if (remember) res.headers.append("set-cookie", viewCookie(remember));
  return res;
}

async function fileRoutes(
  name: string, tail: string, request: Request, session: SessionRow, env: Env,
): Promise<Response> {
  const file = isValidName(name) ? await findOwnedReady(env.DB, name, session.ownerId) : null;
  if (!file) return notFound(env);
  const isPost = request.method === "POST";

  if (!isPost && tail === "") return dashboardPage(env, session, "files", file.name, renderFileDetail(session, env, file));
  if (!isPost && tail === "/content") return streamObject(file.private ? env.PRIVATE : env.FILES, file.name, request);
  if (!isPost) return notFound(env);

  const form = await requireCsrf(request, session, env);
  if (!form && tail === "/protect") return json({ error: "refused" }, 403);
  if (!form) return errorPage(env, 403, "refused", "The request was not accepted. Go back and try again.");
  if (tail === "/protect") return protectUploaded(file, form, env);
  // another move or delete holds the file: nothing changed, the same request works once it is done
  const busy = () => dashboardPage(env, session, "files", file.name, renderFileDetail(session, env, file, errorNotice(FILE_BUSY_MESSAGE)), 409);
  const backToFile = () => back(`/dashboard/files/${encodeURIComponent(file.name)}`);
  if (tail === "/delete") {
    return (await deleteFile(env, file.name, Date.now())) === "busy" ? busy() : back("/dashboard");
  }
  if (tail === "/make-private") {
    const password = form.get("password");
    const confirm = form.get("password_confirm");
    const problem = typeof password !== "string" || password === "" ? "enter a password to make the file private"
      : newPasswordProblem(password, confirm);
    if (problem || typeof password !== "string") {
      return dashboardPage(env, session, "files", file.name, renderFileDetail(session, env, file, errorNotice(problem ?? "enter a password")), 400);
    }
    const next = { passwordHash: await hashPassword(password), maxViews: file.maxViews };
    return (await applyFileProtection(env, file, next, Date.now())) === "busy" ? busy() : backToFile();
  }
  if (tail === "/make-public") {
    return (await applyFileProtection(env, file, { passwordHash: null, maxViews: null }, Date.now())) === "busy" ? busy() : backToFile();
  }
  if (tail === "/protection") {
    const next = await nextProtection(form, { password: file.passwordHash, maxViews: file.maxViews });
    if (typeof next === "string") {
      return dashboardPage(env, session, "files", file.name, renderFileDetail(session, env, file, errorNotice(next)), 400);
    }
    return (await applyFileProtection(env, file, next, Date.now())) === "busy" ? busy() : backToFile();
  }
  return notFound(env);
}

/**
 * The upload page's second step: sets a password (with confirmation) and/or a view limit, answering JSON. Never makes
 * the file public: with neither it refuses, so a protected upload stays private when this fails.
 */
async function protectUploaded(file: FileRow, form: FormData, env: Env): Promise<Response> {
  const raw = form.get("password");
  const password = typeof raw === "string" ? raw : "";
  const limit = parseViewLimit(form.get("max_views"));
  const error = (password ? newPasswordProblem(password, form.get("password_confirm")) : null)
    ?? (limit === undefined ? LIMIT_PROBLEM : null)
    ?? (!password && limit === null ? "enter a password or a view limit" : null);
  if (error) return json({ error }, 400);
  const next = {
    passwordHash: password ? await hashPassword(password) : file.passwordHash,
    maxViews: limit ?? file.maxViews,
  };
  if ((await applyFileProtection(env, file, next, Date.now())) === "busy") return json({ error: FILE_BUSY_MESSAGE }, 409);
  return json({ access: accessLabel({ ...next, views: file.views }) });
}

async function linksPage(session: SessionRow, env: Env, notes = "", status = 200): Promise<Response> {
  return dashboardPage(env, session, "links", "links", renderLinks(session, await listLinks(env.DB, session.ownerId), env, notes), status);
}

async function linkRoutes(
  tail: string, request: Request, session: SessionRow, env: Env,
): Promise<Response> {
  const detail = /^\/(\d+)$/.exec(tail);
  if (request.method !== "POST") {
    if (tail === "") return linksPage(session, env);
    const link = detail ? (await listLinks(env.DB, session.ownerId)).find((l) => l.id === Number(detail[1])) : undefined;
    return link ? dashboardPage(env, session, "links", String(link.vanity ?? link.code), renderLinkDetail(session, env, link)) : notFound(env);
  }
  const form = await requireCsrf(request, session, env);
  if (!form) return errorPage(env, 403, "refused", "The request was not accepted. Go back and try again.");

  if (tail === "") {
    const destination = validateDestination(form.get("destination"));
    const vanityRaw = String(form.get("vanity") ?? "").trim();
    if (!destination || destination.length > MAX_DESTINATION_LENGTH) {
      return linksPage(session, env, errorNotice("the destination must be an http or https URL"), 400);
    }
    if (vanityRaw && !isValidVanity(vanityRaw)) {
      return linksPage(session, env, errorNotice("the vanity may only use letters, digits, - and _, and must start with a letter or digit"), 400);
    }
    const link = await createLink(env.DB, {
      code: randomCode(), vanity: vanityRaw || null, destination, ownerId: session.ownerId, now: Date.now(),
    });
    return link ? back("/dashboard/links") : linksPage(session, env, errorNotice("that vanity is already taken"), 409);
  }

  const m = /^\/(\d+)\/(delete|protection)$/.exec(tail);
  if (!m) return notFound(env);
  const id = Number(m[1]);
  const links = await listLinks(env.DB, session.ownerId);
  const link = links.find((l) => l.id === id);
  if (!link) return notFound(env);
  if (m[2] === "delete") {
    await deleteLink(env.DB, id, session.ownerId);
    return back("/dashboard/links");
  }
  const next = await nextProtection(form, { password: link.passwordHash, maxViews: link.maxViews });
  if (typeof next === "string") {
    return dashboardPage(env, session, "links", link.vanity ?? link.code, renderLinkDetail(session, env, link, errorNotice(next)), 400);
  }
  await setLinkProtection(env.DB, id, session.ownerId, next);
  return back(`/dashboard/links/${id}`);
}

async function tokensPage(session: SessionRow, env: Env, created?: string, notes = "", status = 200): Promise<Response> {
  const body = notes + renderTokens(session, await listTokens(env.DB, session.ownerId), env, created);
  return dashboardPage(env, session, "tokens", "tokens", body, status);
}

async function tokenRoutes(
  tail: string, request: Request, session: SessionRow, env: Env,
): Promise<Response> {
  if (request.method !== "POST") return tail === "" ? tokensPage(session, env) : notFound(env);
  const form = await requireCsrf(request, session, env);
  if (!form) return errorPage(env, 403, "refused", "The request was not accepted. Go back and try again.");

  if (tail === "") {
    const label = String(form.get("label") ?? "").trim();
    if (!label || label.length > 64) return tokensPage(session, env, undefined, errorNotice("give the token a label of up to 64 characters"), 400);
    const token = TOKEN_PREFIX + randomToken(32);
    await createToken(env.DB, {
      id: randomToken(12), ownerId: session.ownerId, label, tokenHash: await sha256Hex(token), now: Date.now(),
    });
    return tokensPage(session, env, token); // shown once, on this response only
  }
  const m = /^\/([A-Za-z0-9_-]+)\/revoke$/.exec(tail);
  if (!m) return notFound(env);
  return (await revokeToken(env.DB, m[1]!, session.ownerId, Date.now())) ? back("/dashboard/tokens") : notFound(env);
}

/**
 * The files page's upload: a raw body per file (never a form), CSRF token in a header. `X-Protected: 1` stores it in
 * ss-private with no password and no limit yet; the page sets those next with a form POST to `/protect`.
 */
async function dashboardUpload(request: Request, session: SessionRow, env: Env): Promise<Response> {
  if (!hasCsrfHeader(request, session, env)) return json({ error: "refused" }, 403);
  const flag = request.headers.get("x-protected");
  if (flag !== null && flag !== "1") return json({ error: "bad_protected_header" }, 400);
  const isPrivate = flag === "1";
  const stored = await storeUpload(request, env, { ownerId: session.ownerId, isPrivate, now: Date.now() });
  if (stored instanceof Response) return stored;
  return json({ name: stored.name, url: `${env.SHARE_BASE_URL}/u/${stored.name}`, private: isPrivate });
}

export async function handleDashboard(path: string, request: Request, env: Env): Promise<Response> {
  const session = await currentSession(request, env, Date.now());
  const chunked = /^\/dashboard\/upload\/(start|part|finish|abort)$/.exec(path)?.[1] as ChunkedStep | undefined;
  // the upload page's requests come from script: an answer it can read, not a redirect to the sign-in page
  if (!session && (path === "/dashboard/upload" || chunked || /^\/dashboard\/files\/[^/]+\/protect$/.test(path))) {
    return json({ error: "signed_out" }, 401);
  }
  if (!session) return redirect("/auth/login", 302, { "cache-control": NO_STORE });

  if (path === "/dashboard/upload") return request.method === "POST" ? dashboardUpload(request, session, env) : notFound(env);

  if (chunked) {
    return request.method === "POST" ? handleChunkedUpload(chunked, request, new URL(request.url), session, env) : notFound(env);
  }

  if (path === "/dashboard") return request.method === "GET" ? filesHome(request, session, env) : notFound(env);
  const files = /^\/dashboard\/files\/([^/]+)(\/content|\/delete|\/protection|\/protect|\/make-private|\/make-public)?$/.exec(path);
  if (files) {
    const name = decodeName(files[1]!);
    return name === null ? notFound(env) : fileRoutes(name, files[2] ?? "", request, session, env);
  }
  const links = /^\/dashboard\/links(\/.*)?$/.exec(path);
  if (links) return linkRoutes(links[1] ?? "", request, session, env);
  const tokens = /^\/dashboard\/tokens(\/.*)?$/.exec(path);
  if (tokens) return tokenRoutes(tokens[1] ?? "", request, session, env);

  const sharex = /^\/dashboard\/sharex\/(files|links)\.sxcu$/.exec(path);
  if (sharex && request.method === "GET") {
    const kind = sharex[1] as "files" | "links";
    return new Response(buildSxcu(kind, { publicBase: env.PUBLIC_BASE_URL, token: "PASTE_YOUR_UPLOAD_TOKEN" }), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="ss-${kind}.sxcu"`,
        "cache-control": NO_STORE,
      },
    });
  }
  return notFound(env);
}
