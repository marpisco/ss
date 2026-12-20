import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import wranglerRaw from "../wrangler.jsonc?raw";

const TABLES = ["files", "links", "upload_tokens", "sessions", "oidc_flows", "pending_purges"];

export async function resetDb(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  await resetCache();
}

async function resetCache(): Promise<void> {
  const cache = caches.default;
  for (const host of ["nvld.dev", "ss.nvld.dev"]) {
    for (const n of ["Pub1.png", "Txt1.txt", "Vid1.webm", "Aud1.mp3", "Big1.zip", "A.png"]) {
      await cache.delete(new Request(`https://${host}/view/${n}`));
    }
  }
}

export const OWNER = "usr_01TESTOWNER0000000000000000";

export type SeedFile = {
  name: string;
  type?: string;
  body?: string | Uint8Array;
  originalName?: string;
  status?: "pending" | "ready";
  passwordHash?: string | null;
  maxViews?: number | null;
  views?: number;
  ownerId?: string;
  deletesAt?: number | null;
  createdAt?: number;
  noObject?: boolean;
};

/** Inserts a file row and its R2 object (ss-private when protected, else ss-files). */
export async function seedFile(f: SeedFile): Promise<void> {
  const body = f.body ?? "data";
  const isPrivate = (f.passwordHash ?? null) !== null || (f.maxViews ?? null) !== null;
  const size = typeof body === "string" ? new TextEncoder().encode(body).length : body.length;
  await env.DB.prepare(
    `INSERT INTO files (name, owner_id, original_name, type, size, private, status, views, created_at, deletes_at, password_hash, max_views)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(f.name, f.ownerId ?? OWNER, f.originalName ?? f.name, f.type ?? "image/png", size, isPrivate ? 1 : 0,
      f.status ?? "ready", f.views ?? 0, f.createdAt ?? 1000, f.deletesAt ?? null, f.passwordHash ?? null, f.maxViews ?? null)
    .run();
  if (f.noObject) return;
  await (isPrivate ? env.PRIVATE : env.FILES).put(f.name, body, {
    httpMetadata: { contentType: f.type ?? "image/png", contentDisposition: 'inline; filename="x"' },
  });
}

let ipCounter = 0;

/** The template's vars (top level of wrangler.jsonc): no URLs, no files host, no purge zones, no issuer. */
export const TEMPLATE_VARS: Partial<Env> = {
  PUBLIC_BASE_URL: "", SHARE_BASE_URL: "", FILES_BASE_URL: "", OIDC_ISSUER: "", OIDC_REDIRECT_URI: "", PURGE_ZONES: "",
};

/** `vars` replaces some of the test env's values for this one call (the template, for example). */
export async function call(url: string, init?: RequestInit, vars?: Partial<Env>): Promise<Response> {
  const ctx = createExecutionContext();
  const req = new Request(url, init);
  // every call comes from its own address so the password rate limiter does not leak between tests
  if (!req.headers.has("cf-connecting-ip")) req.headers.set("cf-connecting-ip", `198.51.100.${++ipCounter % 250}`);
  const res = await worker.fetch(req, vars ? { ...env, ...vars } : env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/**
 * An in-memory stand-in for a rate-limit binding: `limit` successful calls per key, then `success: false`. The local
 * binding counts in fixed wall-clock windows (epoch = floor(Date.now() / (period * 1000))), so a test whose attempts
 * cross a minute boundary sees the counter reset. This one has no clock, but counts the exact key the Worker builds.
 */
export function memoryLimiter(limit: number): RateLimit {
  const counts = new Map<string, number>();
  return {
    limit: async ({ key }: { key: string }) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  } as unknown as RateLimit;
}

/** The wrangler.jsonc template's limit for a rate-limit binding, so the stubs cannot drift from the configured numbers. */
export function configuredLimiter(name: "PASSWORD_LIMITER" | "PASSWORD_TARGET_LIMITER"): RateLimit {
  // wrangler.jsonc only has whole-line comments, so dropping them leaves plain JSON
  const config = JSON.parse(wranglerRaw.replace(/^\s*\/\/.*$/gm, "")) as { ratelimits: { name: string; simple: { limit: number } }[] };
  const entry = config.ratelimits.find((r) => r.name === name);
  if (!entry) throw new Error(`no ${name} in wrangler.jsonc`);
  return memoryLimiter(entry.simple.limit);
}

export const fileRow = (name: string) =>
  env.DB.prepare("SELECT * FROM files WHERE name=?").bind(name).first<Record<string, unknown>>();
export const linkRow = (code: string) =>
  env.DB.prepare("SELECT * FROM links WHERE code=?").bind(code).first<Record<string, unknown>>();

export async function seedLink(l: { code: string; vanity?: string | null; destination?: string; passwordHash?: string | null; maxViews?: number | null; enabled?: boolean; views?: number }): Promise<void> {
  const isPrivate = (l.passwordHash ?? null) !== null || (l.maxViews ?? null) !== null;
  await env.DB.prepare(
    `INSERT INTO links (code, vanity, destination, owner_id, private, enabled, views, created_at, password_hash, max_views)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1000, ?, ?)`,
  ).bind(l.code, l.vanity ?? null, l.destination ?? "https://example.com/x", OWNER, isPrivate ? 1 : 0,
    l.enabled === false ? 0 : 1, l.views ?? 0, l.passwordHash ?? null, l.maxViews ?? null).run();
}

export const ZIPLINE_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$dTa5NzHGVMUNfneDlTPp7A$9RJPRKnR4L/l7DdizEQwyDCADWzeslb5dymj3RZMNU8";
export const ZIPLINE_PASSWORD = "zipline-pass";

export async function signIn(ownerId = OWNER): Promise<{ cookie: string; csrf: string }> {
  const { createSession } = await import("../src/db/sessions");
  const { sha256Hex } = await import("../src/lib/crypto");
  const id = `sid-${ownerId}`;
  await createSession(env.DB, {
    idHash: await sha256Hex(id), ownerId, email: "marco@example.test", name: "Marco", csrf: "csrf-token",
    idToken: "id-token", now: 1, expiresAt: Date.now() + 3_600_000,
  });
  return { cookie: `__Host-ss_session=${id}`, csrf: "csrf-token" };
}
