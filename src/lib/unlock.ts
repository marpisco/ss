import { UNLOCK_COOKIE_TTL_S } from "../config";
import { hmacSign, sha256Hex, timingSafeEqual } from "./crypto";

/** What an unlock cookie opens: a file or a short link, bound to the current password hash. */
export type UnlockTarget = { kind: "f" | "l"; key: string; passwordHash: string | null };

const cookieName = async (t: UnlockTarget) => `__Host-ss_u_${(await sha256Hex(`${t.kind}:${t.key}`)).slice(0, 16)}`;
const message = (t: UnlockTarget, exp: number) => `${t.kind}:${t.key}:${exp}:${t.passwordHash ?? ""}`;

export async function makeUnlockCookie(env: Env, t: UnlockTarget, now: number): Promise<string> {
  const exp = Math.floor(now / 1000) + UNLOCK_COOKIE_TTL_S;
  const sig = await hmacSign(env.OIDC_CLIENT_SECRET, "unlock", message(t, exp));
  return `${await cookieName(t)}=${exp}.${sig}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${UNLOCK_COOKIE_TTL_S}`;
}

export async function hasUnlock(request: Request, env: Env, t: UnlockTarget, now: number): Promise<boolean> {
  const name = await cookieName(t);
  const raw = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  if (!raw) return false;
  const [expText, sig] = raw.slice(name.length + 1).split(".");
  const exp = Number(expText);
  if (!sig || !Number.isInteger(exp) || exp * 1000 <= now) return false;
  return timingSafeEqual(sig, await hmacSign(env.OIDC_CLIENT_SECRET, "unlock", message(t, exp)));
}
