import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession, saveFlow } from "../src/db/sessions";
import { base64UrlSha256, sha256Hex } from "../src/lib/crypto";
import { handleCallback, handleLogin, handleLogout } from "../src/routes/auth";
import { requireCsrf } from "../src/auth/csrf";
import { currentSession } from "../src/auth/session";
import { makeFakeIssuer } from "../test-support/fake-issuer";
import { resetDb } from "./helpers";

let issuer: Awaited<ReturnType<typeof makeFakeIssuer>>;
beforeAll(async () => { issuer = await makeFakeIssuer(); });
beforeEach(resetDb);

const rows = async (t: string) => (await env.DB.prepare(`SELECT * FROM ${t}`).all<Record<string, unknown>>()).results;
const tokenFetch = (idToken: string) => (async () => new Response(JSON.stringify({ id_token: idToken }))) as typeof fetch;

const FLOW_COOKIE = "__Host-ss_flow";
let browser = ""; // the flow cookie of the "current browser", set by startFlow

async function startFlow() {
  const res = await handleLogin(new Request("https://ss.nvld.dev/auth/login"), env);
  const u = new URL(res.headers.get("location")!);
  browser = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { res, state: u.searchParams.get("state")!, nonce: u.searchParams.get("nonce")!, challenge: u.searchParams.get("code_challenge")! };
}
async function callback(query: string, deps: { fetchImpl: typeof fetch }, cookie: string | null = browser) {
  const ctx = createExecutionContext();
  const headers = cookie ? { cookie } : undefined;
  const res = await handleCallback(new Request(`https://ss.nvld.dev/auth/callback?${query}`, { headers }), env, { getKey: issuer.getKey, ...deps });
  await waitOnExecutionContext(ctx);
  return res;
}
const sessionCookie = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("__Host-ss_session="));

describe("login and callback", () => {
  it("login redirects to the issuer and stores the flow with a matching PKCE challenge", async () => {
    const { res, state, nonce, challenge } = await startFlow();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("https://auth.marcopisco.com/oauth2/authorize");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [flow] = await rows("oidc_flows");
    expect(flow).toMatchObject({ state, nonce });
    expect(await base64UrlSha256(flow!.code_verifier as string)).toBe(challenge);
  });

  it("a valid code creates a session with an HttpOnly Secure SameSite=Lax cookie and redirects to /dashboard", async () => {
    const { state, nonce } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce })) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");
    const cookie = sessionCookie(res)!;
    expect(cookie).toMatch(/^__Host-ss_session=[A-Za-z0-9_-]{40,}; /);
    for (const a of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(cookie).toContain(a);
    const [s] = await rows("sessions");
    expect(s).toMatchObject({ owner_id: "usr_01TEST0000000000000000000A", email: "marco@example.test" });
    // only the hash of the session id is stored
    const id = cookie.split(";")[0]!.split("=")[1]!;
    expect(s!.id_hash).toBe(await sha256Hex(id));
    expect(JSON.stringify(s)).not.toContain(id);
  });

  it("a session lasts 7 days: cookie Max-Age and the stored expiry", async () => {
    const { state, nonce } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce })) });
    expect(sessionCookie(res)).toContain("Max-Age=604800");
    const [s] = await rows("sessions");
    expect(Number(s!.expires_at) - Number(s!.created_at)).toBe(7 * 24 * 3600 * 1000);
  });

  it("replaying the same state is refused and sets no cookie", async () => {
    const { state, nonce } = await startFlow();
    const deps = { fetchImpl: tokenFetch(await issuer.sign({ nonce })) };
    expect((await callback(`code=abc&state=${state}`, deps)).status).toBe(302);
    const again = await callback(`code=abc&state=${state}`, deps);
    expect(again.status).toBe(400);
    expect(sessionCookie(again)).toBeUndefined();
    expect(await rows("sessions")).toHaveLength(1);
  });

  it("an unknown or expired state is refused", async () => {
    const deps = { fetchImpl: tokenFetch(await issuer.sign()) };
    expect((await callback("code=abc&state=nope", deps)).status).toBe(400);
    await saveFlow(env.DB, { state: "old", nonce: "nonce-1", codeVerifier: "v", browserHash: await sha256Hex("b"), now: 1, expiresAt: 2 });
    const res = await callback("code=abc&state=old", deps);
    expect(res.status).toBe(400);
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("a user outside group ss gets the not-allowed page and no session", async () => {
    const { state, nonce } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce, groups: ["other"] })) });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("Your account is not allowed to use the screenshot dashboard.");
    expect(sessionCookie(res)).toBeUndefined();
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("a nonce that does not match the stored flow is refused", async () => {
    const { state } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce: "attacker" })) });
    expect(res.status).toBe(400);
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("login sets an HttpOnly Secure SameSite=Lax flow cookie for 10 minutes and stores only its SHA-256", async () => {
    await startFlow();
    expect(browser).toMatch(/^__Host-ss_flow=[A-Za-z0-9_-]{40,}$/);
    const [cookie] = (await handleLogin(new Request("https://ss.nvld.dev/auth/login"), env)).headers.getSetCookie();
    for (const a of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=600"]) expect(cookie).toContain(a);
    const flows = await rows("oidc_flows");
    const value = browser.split("=")[1]!;
    expect(flows.map((f) => f.browser_hash)).toContain(await sha256Hex(value));
    expect(JSON.stringify(flows)).not.toContain(value);
  });

  it("a callback without the flow cookie is refused and creates no session", async () => {
    const { state, nonce } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce })) }, null);
    expect(res.status).toBe(400);
    expect(sessionCookie(res)).toBeUndefined();
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("a callback carrying another browser's flow cookie is refused (login CSRF / code injection)", async () => {
    const { state, nonce } = await startFlow(); // the attacker's flow
    await startFlow(); // the victim's own browser has a different flow cookie
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce })) }, browser);
    expect(res.status).toBe(400);
    expect(sessionCookie(res)).toBeUndefined();
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("the callback clears the flow cookie", async () => {
    const { state, nonce } = await startFlow();
    const res = await callback(`code=abc&state=${state}`, { fetchImpl: tokenFetch(await issuer.sign({ nonce })) });
    expect(res.headers.getSetCookie()).toContain(`${FLOW_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  });

  it("error=access_denied shows an error page and creates nothing", async () => {
    const { state } = await startFlow();
    const res = await callback(`error=access_denied&state=${state}`, { fetchImpl: tokenFetch("x") });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("access_denied");
    expect(await rows("sessions")).toHaveLength(0);
  });
});

async function signedIn(expiresAt = Date.now() + 100000) {
  const id = "session-id-value";
  await createSession(env.DB, { idHash: await sha256Hex(id), ownerId: "usr_A", email: "a@b.c", name: "A", csrf: "csrf-token", idToken: "the-id-token", now: 1, expiresAt });
  return `__Host-ss_session=${id}`;
}
const form = (cookie: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request("https://ss.nvld.dev/auth/logout", { method: "POST", body: new URLSearchParams(fields), headers: { cookie, ...headers } });

describe("logout, sessions and csrf", () => {
  it("logout without a CSRF token is refused and keeps the session", async () => {
    const cookie = await signedIn();
    expect((await handleLogout(form(cookie, {}), env)).status).toBe(403);
    expect(await rows("sessions")).toHaveLength(1);
  });

  it("logout with the token deletes the session, clears the cookie and goes to the issuer logout URL", async () => {
    const cookie = await signedIn();
    const res = await handleLogout(form(cookie, { csrf: "csrf-token" }), env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("https://auth.marcopisco.com/oauth2/logout?id_token_hint=the-id-token");
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect(await rows("sessions")).toHaveLength(0);
  });

  it("an expired session row is signed out", async () => {
    const cookie = await signedIn(Date.now() - 1);
    expect(await currentSession(new Request("https://ss.nvld.dev/", { headers: { cookie } }), env, Date.now())).toBeNull();
  });

  it("requireCsrf refuses a wrong or missing field and a wrong Origin; accepts the right pair", async () => {
    const cookie = await signedIn();
    const session = (await currentSession(new Request("https://ss.nvld.dev/", { headers: { cookie } }), env, Date.now()))!;
    expect(await requireCsrf(form(cookie, { csrf: "wrong" }), session, env)).toBeNull();
    expect(await requireCsrf(form(cookie, {}), session, env)).toBeNull();
    expect(await requireCsrf(form(cookie, { csrf: "csrf-token" }, { origin: "https://evil.example" }), session, env)).toBeNull();
    const ok = await requireCsrf(form(cookie, { csrf: "csrf-token" }, { origin: "https://ss.nvld.dev" }), session, env);
    expect(ok?.get("csrf")).toBe("csrf-token");
  });
});
