import { SESSION_COOKIE, SESSION_TTL_MS } from "../config";
import { createSession, findSession, type SessionRow } from "../db/sessions";
import { randomToken, sha256Hex } from "../lib/crypto";
import type { IdClaims } from "./oidc";

export function readCookie(request: Request, name: string): string | null {
  const part = (request.headers.get("cookie") ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return part ? part.slice(name.length + 1) : null;
}

export async function startSession(
  env: Env, claims: IdClaims, idToken: string, now: number,
): Promise<{ cookie: string; csrf: string }> {
  const id = randomToken(32);
  const csrf = randomToken(32);
  await createSession(env.DB, {
    idHash: await sha256Hex(id), ownerId: claims.sub, email: claims.email, name: claims.name,
    csrf, idToken, now, expiresAt: now + SESSION_TTL_MS,
  });
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return { cookie: `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`, csrf };
}

export async function currentSession(request: Request, env: Env, now: number): Promise<SessionRow | null> {
  const id = readCookie(request, SESSION_COOKIE);
  return id ? findSession(env.DB, await sha256Hex(id), now) : null;
}

export const clearCookie = (): string => `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
