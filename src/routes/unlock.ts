import { findReady, isSealed } from "../db/files";
import { findEnabledLink } from "../db/links";
import { redirect } from "../lib/http";
import { verifyPassword } from "../lib/password";
import { streamObject } from "../lib/stream";
import { hasViewGrant, makeUnlockCookie, type UnlockTarget } from "../lib/unlock";
import type { ValueRoute } from "../router";
import { errorPage } from "../views/errors";
import { passwordPage } from "../views/password";

const MAX_PASSWORD_LENGTH = 1024;
const notFound = (env: Env) => errorPage(env, 404, "not found", "There is nothing at this address.");

async function readPassword(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > 8192) return "";
  try {
    const value = (await request.formData()).get("password");
    return typeof value === "string" && value.length <= MAX_PASSWORD_LENGTH ? value : "";
  } catch {
    return "";
  }
}

/** IPv4 as is; IPv6 by its /64, since one machine usually holds a whole /64. */
export function ipBucket(ip: string): string {
  if (!ip.includes(":")) return ip;
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1); // IPv4-mapped, e.g. ::ffff:192.0.2.1
  const halves = ip.toLowerCase().split("::");
  if (halves.length > 2) return ip;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const zeros = halves.length === 2 ? Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0") : [];
  const groups = [...left, ...zeros, ...right].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ""));
  return `${groups.join(":")}::/64`;
}

/** Shared by file and link forms: rate limit, check, set the 1 h cookie, then GET again. */
async function unlock(
  request: Request, env: Env, target: UnlockTarget, hash: string, location: string, action: string, subject: string,
): Promise<Response> {
  const ip = ipBucket(request.headers.get("cf-connecting-ip") ?? "unknown");
  const subjectKey = `${target.kind}:${target.key}`;
  // per address and target first, so one address cannot spend the target's shared budget alone
  const perIp = await env.PASSWORD_LIMITER.limit({ key: `${ip}:${subjectKey}` });
  const allowed = perIp.success && (await env.PASSWORD_TARGET_LIMITER.limit({ key: subjectKey })).success;
  if (!allowed) return errorPage(env, 429, "too many attempts", "Wait a minute, then try again.");
  const password = await readPassword(request);
  if (!password || !(await verifyPassword(password, hash))) {
    return passwordPage(env, { action, subject, error: "wrong password, try again", status: 401 });
  }
  return redirect(location, 303, {
    "set-cookie": await makeUnlockCookie(env, target, Date.now()),
    "cache-control": "no-store",
  });
}

export async function handleUnlock(
  route: ValueRoute,
  request: Request,
  env: Env,
): Promise<Response> {
  if (route.kind === "goUnlock") {
    const link = await findEnabledLink(env.DB, route.value);
    if (!link?.passwordHash) return notFound(env);
    const target = { kind: "l", key: link.code, passwordHash: link.passwordHash } as const;
    return unlock(request, env, target, link.passwordHash, `/go/${route.value}`, `/go/${route.value}`, "this link");
  }

  const file = await findReady(env.DB, route.value);
  if (!file) return notFound(env);
  if (route.kind === "viewUnlock") {
    if (!file.passwordHash) return notFound(env);
    const target = { kind: "f", key: file.name, passwordHash: file.passwordHash } as const;
    return unlock(request, env, target, file.passwordHash, `/view/${file.name}`, `/view/${file.name}`, "this file");
  }

  // viewFile: the bytes of a protected file, only with the grant of a counted view (the password alone is not enough).
  if (isSealed(file)) return notFound(env);
  // App flow, not a URL move: the file lost its protection, so its bytes are public now. Not permanent and not cached,
  // because protection can come back.
  if (!file.private) {
    return redirect(`${env.FILES_BASE_URL}/${encodeURIComponent(file.name)}`, 303, { "cache-control": "no-store" });
  }
  if (file.maxViews !== null && file.views > file.maxViews) return notFound(env);
  const target = { kind: "f", key: file.name, passwordHash: file.passwordHash } as const;
  if (!(await hasViewGrant(request, env, target, Date.now()))) {
    return redirect(`/view/${file.name}`, 303, { "cache-control": "no-store" });
  }
  return streamObject(env.PRIVATE, file.name, request);
}
