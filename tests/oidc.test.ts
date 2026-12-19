import { beforeAll, describe, expect, it } from "vitest";
import { OidcError, buildAuthorizeUrl, buildLogoutUrl, exchangeCode, verifyIdToken } from "../src/auth/oidc";
import { env } from "cloudflare:workers";
import { makeFakeIssuer } from "../test-support/fake-issuer";
import { SignJWT } from "jose";

let issuer: Awaited<ReturnType<typeof makeFakeIssuer>>;
beforeAll(async () => { issuer = await makeFakeIssuer(); });

const verify = (token: string, over: Partial<Parameters<typeof verifyIdToken>[1]> = {}) =>
  verifyIdToken(token, { issuer: "https://auth.marcopisco.com", clientId: "ss", nonce: "nonce-1", getKey: issuer.getKey, requiredGroup: "ss", ...over });
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof OidcError ? e.code : `other:${e}`; } };

describe("verifyIdToken", () => {
  it("accepts a valid token and returns the claims", async () => {
    const c = await verify(await issuer.sign());
    expect(c).toMatchObject({ sub: "usr_01TEST0000000000000000000A", email: "marco@example.test", name: "Marco", groups: ["ss"], nonce: "nonce-1" });
  });
  it("rejects a token signed by another key", async () => {
    expect(await code(verify(await issuer.sign({}, { key: issuer.otherKey })))).toBe("bad_signature");
  });
  it("rejects wrong aud and wrong iss", async () => {
    expect(await code(verify(await issuer.sign({ aud: "other" })))).toBe("bad_claims");
    expect(await code(verify(await issuer.sign({ iss: "https://evil.example" })))).toBe("bad_claims");
  });
  it("rejects an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await code(verify(await issuer.sign({ iat: now - 7200, exp: now - 3600 })))).toBe("expired");
  });
  it("rejects a nonce mismatch", async () => {
    expect(await code(verify(await issuer.sign({ nonce: "other" })))).toBe("nonce_mismatch");
  });
  it("rejects a user outside group ss", async () => {
    expect(await code(verify(await issuer.sign({ groups: ["other"] })))).toBe("not_in_group");
    expect(await code(verify(await issuer.sign({ groups: undefined as unknown as string[] })))).toBe("not_in_group");
  });
  it("rejects alg none and HS256 tokens", async () => {
    const none = `${btoa('{"alg":"none"}').replaceAll("=", "")}.${btoa(JSON.stringify({ iss: "https://auth.marcopisco.com", aud: "ss", nonce: "nonce-1", groups: ["ss"], exp: 9999999999 })).replaceAll("=", "")}.`;
    expect(await code(verify(none))).not.toBe("ok");
    const hs = await new SignJWT({ iss: "https://auth.marcopisco.com", aud: "ss", nonce: "nonce-1", groups: ["ss"] })
      .setProtectedHeader({ alg: "HS256", kid: "test-key" }).setExpirationTime("1h").sign(new TextEncoder().encode("secret-secret-secret-secret-123456"));
    expect(await code(verify(hs))).not.toBe("ok");
  });
  it("rejects garbage as malformed", async () => {
    expect(await code(verify("not-a-jwt"))).toBe("malformed");
  });
});

describe("authorize URL, code exchange, logout URL", () => {
  it("carries S256, state, nonce, scopes, redirect_uri and client_id", () => {
    const u = new URL(buildAuthorizeUrl(env, { state: "st", nonce: "no", codeChallenge: "ch" }));
    expect(u.origin + u.pathname).toBe("https://auth.marcopisco.com/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code", client_id: "ss", redirect_uri: "https://ss.nvld.dev/auth/callback",
      scope: "openid email profile groups", state: "st", nonce: "no", code_challenge: "ch", code_challenge_method: "S256",
    });
  });
  it("exchangeCode sends Basic auth, code_verifier and redirect_uri to /oauth2/token", async () => {
    let seen: { url: string; headers: Headers; body: URLSearchParams } | undefined;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen = { url: String(input), headers: new Headers(init?.headers), body: new URLSearchParams(String(init?.body)) };
      return new Response(JSON.stringify({ id_token: "the.id.token" }));
    }) as typeof fetch;
    expect(await exchangeCode(env, "abc", "verifier", fetchImpl)).toEqual({ idToken: "the.id.token" });
    expect(seen!.url).toBe("https://auth.marcopisco.com/oauth2/token");
    expect(seen!.headers.get("authorization")).toBe(`Basic ${btoa("ss:test-client-secret")}`);
    expect(Object.fromEntries(seen!.body)).toEqual({
      grant_type: "authorization_code", code: "abc", code_verifier: "verifier", redirect_uri: "https://ss.nvld.dev/auth/callback",
    });
  });
  it("exchangeCode fails on a non-2xx answer or no id_token", async () => {
    await expect(exchangeCode(env, "a", "v", (async () => new Response("{}", { status: 400 })) as typeof fetch)).rejects.toBeInstanceOf(OidcError);
    await expect(exchangeCode(env, "a", "v", (async () => new Response("{}")) as typeof fetch)).rejects.toBeInstanceOf(OidcError);
  });
  it("buildLogoutUrl names the id token, the post-logout redirect and a state", () => {
    const u = new URL(buildLogoutUrl(env, "tok"));
    expect(u.origin + u.pathname).toBe("https://auth.marcopisco.com/oauth2/logout");
    expect(u.searchParams.get("id_token_hint")).toBe("tok");
    expect(u.searchParams.get("post_logout_redirect_uri")).toBe("https://ss.nvld.dev/");
    expect(u.searchParams.get("state")).toBeTruthy();
  });
});
