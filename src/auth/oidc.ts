import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

export type IdClaims = { sub: string; email: string; name: string; groups: string[]; nonce: string };

export type OidcErrorCode = "bad_signature" | "bad_claims" | "expired" | "nonce_mismatch" | "not_in_group" | "malformed" | "exchange_failed";

export class OidcError extends Error {
  constructor(readonly code: OidcErrorCode, message = code) {
    super(message);
  }
}

export function buildAuthorizeUrl(env: Env, p: { state: string; nonce: string; codeChallenge: string }): string {
  const u = new URL(`${env.OIDC_ISSUER}/oauth2/authorize`);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: env.OIDC_CLIENT_ID,
    redirect_uri: env.OIDC_REDIRECT_URI,
    scope: "openid email profile groups",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

export async function exchangeCode(
  env: Env, code: string, codeVerifier: string, fetchImpl: typeof fetch = fetch,
): Promise<{ idToken: string }> {
  let res: Response;
  try {
    res = await fetchImpl(`${env.OIDC_ISSUER}/oauth2/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${env.OIDC_CLIENT_ID}:${env.OIDC_CLIENT_SECRET}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: env.OIDC_REDIRECT_URI,
        code_verifier: codeVerifier,
      }),
    });
  } catch {
    throw new OidcError("exchange_failed");
  }
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!res.ok || typeof body?.id_token !== "string") throw new OidcError("exchange_failed");
  return { idToken: body.id_token };
}

export async function verifyIdToken(
  idToken: string,
  o: { issuer: string; clientId: string; nonce: string; getKey: JWTVerifyGetKey; requiredGroup: string },
): Promise<IdClaims> {
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, o.getKey, { algorithms: ["ES256"], issuer: o.issuer, audience: o.clientId }));
  } catch (e) {
    if (e instanceof errors.JWTExpired) throw new OidcError("expired");
    if (e instanceof errors.JWTClaimValidationFailed) throw new OidcError("bad_claims");
    if (e instanceof errors.JWSSignatureVerificationFailed || e instanceof errors.JOSEAlgNotAllowed || e instanceof errors.JWKSNoMatchingKey) {
      throw new OidcError("bad_signature");
    }
    throw new OidcError("malformed");
  }
  if (payload.nonce !== o.nonce) throw new OidcError("nonce_mismatch");
  const groups = Array.isArray(payload.groups) ? payload.groups.filter((g): g is string => typeof g === "string") : [];
  if (!groups.includes(o.requiredGroup)) throw new OidcError("not_in_group");
  if (typeof payload.sub !== "string") throw new OidcError("bad_claims");
  return {
    sub: payload.sub,
    email: typeof payload.email === "string" ? payload.email : "",
    name: typeof payload.name === "string" ? payload.name : "",
    groups,
    nonce: o.nonce,
  };
}

// A cache of key sets per issuer, not request state.
const keySets = new Map<string, JWTVerifyGetKey>();

export function remoteKeys(issuer: string): JWTVerifyGetKey {
  let keys = keySets.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/oauth2/jwks`));
    keySets.set(issuer, keys);
  }
  return keys;
}

export function buildLogoutUrl(env: Env, idToken: string): string {
  const u = new URL(`${env.OIDC_ISSUER}/oauth2/logout`);
  u.search = new URLSearchParams({
    id_token_hint: idToken,
    post_logout_redirect_uri: `${new URL(env.OIDC_REDIRECT_URI).origin}/`,
    state: crypto.randomUUID(),
  }).toString();
  return u.toString();
}
