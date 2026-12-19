import type { JWTVerifyGetKey } from "jose";
import { OidcError, buildAuthorizeUrl, buildLogoutUrl, exchangeCode, remoteKeys, verifyIdToken } from "../auth/oidc";
import { requireCsrf } from "../auth/csrf";
import { clearCookie, currentSession, readCookie, startSession } from "../auth/session";
import { FLOW_COOKIE, OIDC_FLOW_TTL_MS, REQUIRED_GROUP } from "../config";
import { deleteSession, saveFlow, takeFlow } from "../db/sessions";
import { base64UrlSha256, randomToken, sha256Hex, timingSafeEqual } from "../lib/crypto";
import { redirect } from "../lib/http";
import { errorPage } from "../views/errors";

export type AuthDeps = { fetchImpl?: typeof fetch; getKey?: JWTVerifyGetKey };

const flowCookie = (value: string, maxAge: number) =>
  `${FLOW_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export async function handleLogin(_request: Request, env: Env): Promise<Response> {
  if (!env.OIDC_ISSUER) {
    return errorPage(env, 503, "sign-in not set up", "This instance has no sign-in provider yet. Set OIDC_ISSUER, then try again.");
  }
  const state = randomToken(32);
  const nonce = randomToken(32);
  const codeVerifier = randomToken(32);
  const browser = randomToken(32);
  const now = Date.now();
  await saveFlow(env.DB, {
    state, nonce, codeVerifier, browserHash: await sha256Hex(browser), now, expiresAt: now + OIDC_FLOW_TTL_MS,
  });
  const url = buildAuthorizeUrl(env, { state, nonce, codeChallenge: await base64UrlSha256(codeVerifier) });
  return redirect(url, 302, {
    "set-cookie": flowCookie(browser, Math.floor(OIDC_FLOW_TTL_MS / 1000)), "cache-control": "no-store",
  });
}

/** Every callback answer drops the flow cookie: it is single use, like the state. */
export async function handleCallback(request: Request, env: Env, deps: AuthDeps = {}): Promise<Response> {
  const res = await callbackResult(request, env, deps);
  const out = new Response(res.body, res);
  out.headers.append("set-cookie", flowCookie("", 0));
  return out;
}

async function callbackResult(request: Request, env: Env, deps: AuthDeps): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const error = q.get("error");
  if (error) return errorPage(env, 400, "sign-in failed", `The sign-in was not completed (${error}). Try again.`);
  const state = q.get("state");
  const code = q.get("code");
  if (!state || !code) return errorPage(env, 400, "sign-in failed", "The sign-in answer was incomplete. Try again.");

  const browser = readCookie(request, FLOW_COOKIE);
  if (!browser) return errorPage(env, 400, "sign-in failed", "This sign-in was not started in this browser. Start again.");

  const now = Date.now();
  const flow = await takeFlow(env.DB, state, now); // single use: a replayed state finds nothing
  if (!flow) return errorPage(env, 400, "sign-in expired", "This sign-in link was already used or has expired. Start again.");
  // The state must belong to this browser, or someone else's code could sign this browser in.
  if (!timingSafeEqual(await sha256Hex(browser), flow.browserHash)) {
    return errorPage(env, 400, "sign-in failed", "This sign-in was not started in this browser. Start again.");
  }

  try {
    const { idToken } = await exchangeCode(env, code, flow.codeVerifier, deps.fetchImpl);
    const claims = await verifyIdToken(idToken, {
      issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID, nonce: flow.nonce,
      getKey: deps.getKey ?? remoteKeys(env.OIDC_ISSUER), requiredGroup: REQUIRED_GROUP,
    });
    const { cookie } = await startSession(env, claims, idToken, now);
    return redirect("/dashboard", 302, { "set-cookie": cookie, "cache-control": "no-store" });
  } catch (e) {
    if (e instanceof OidcError && e.code === "not_in_group") {
      return errorPage(env, 403, "not allowed", "Your account is not allowed to use the screenshot dashboard.");
    }
    return errorPage(env, 400, "sign-in failed", "The sign-in could not be verified. Try again.");
  }
}

export async function handleLogout(request: Request, env: Env): Promise<Response> {
  const session = await currentSession(request, env, Date.now());
  if (!session) return redirect("/", 303, { "set-cookie": clearCookie(), "cache-control": "no-store" });
  if (!(await requireCsrf(request, session, env))) return errorPage(env, 403, "refused", "The sign-out request was not accepted. Go back and try again.");
  await deleteSession(env.DB, session.idHash);
  return redirect(buildLogoutUrl(env, session.idToken), 303, { "set-cookie": clearCookie(), "cache-control": "no-store" });
}
