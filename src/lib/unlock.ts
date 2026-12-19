import { UNLOCK_COOKIE_TTL_S, VIEW_GRANT_TTL_S } from "../config";
import { hmacSign, sha256Hex, timingSafeEqual } from "./crypto";

/** What a cookie opens: a file or a short link, bound to the current password hash. */
export type UnlockTarget = { kind: "f" | "l"; key: string; passwordHash: string | null };

/**
 * Two signed cookies with the same shape `<exp>.<sig>`:
 * - unlock: the password was right (1 h); it only lets the view page count a view.
 * - grant: one counted view of a protected file (short); the only thing /view/<name>/file accepts.
 */
type Kind = { prefix: string; purpose: string; ttl: number };
const UNLOCK: Kind = { prefix: "__Host-ss_u_", purpose: "unlock", ttl: UNLOCK_COOKIE_TTL_S };
const GRANT: Kind = { prefix: "__Host-ss_g_", purpose: "view-grant", ttl: VIEW_GRANT_TTL_S };

const cookieName = async (k: Kind, t: UnlockTarget) => `${k.prefix}${(await sha256Hex(`${t.kind}:${t.key}`)).slice(0, 16)}`;
const message = (t: UnlockTarget, exp: number) => `${t.kind}:${t.key}:${exp}:${t.passwordHash ?? ""}`;

async function make(k: Kind, env: Env, t: UnlockTarget, now: number): Promise<string> {
  const exp = Math.floor(now / 1000) + k.ttl;
  const sig = await hmacSign(env.OIDC_CLIENT_SECRET, k.purpose, message(t, exp));
  return `${await cookieName(k, t)}=${exp}.${sig}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${k.ttl}`;
}

async function has(k: Kind, request: Request, env: Env, t: UnlockTarget, now: number): Promise<boolean> {
  const name = await cookieName(k, t);
  const raw = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  if (!raw) return false;
  const [expText, sig] = raw.slice(name.length + 1).split(".");
  const exp = Number(expText);
  if (!sig || !Number.isInteger(exp) || exp * 1000 <= now) return false;
  return timingSafeEqual(sig, await hmacSign(env.OIDC_CLIENT_SECRET, k.purpose, message(t, exp)));
}

export const makeUnlockCookie = (env: Env, t: UnlockTarget, now: number) => make(UNLOCK, env, t, now);
export const hasUnlock = (request: Request, env: Env, t: UnlockTarget, now: number) => has(UNLOCK, request, env, t, now);
export const makeViewGrant = (env: Env, t: UnlockTarget, now: number) => make(GRANT, env, t, now);
export const hasViewGrant = (request: Request, env: Env, t: UnlockTarget, now: number) => has(GRANT, request, env, t, now);
