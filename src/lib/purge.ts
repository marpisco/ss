import { addPendingPurge } from "../db/sessions";

/**
 * A purge target is either a full URL (purge by URL, `files`) or a scheme-less `host/path` prefix
 * (purge by prefix, `prefixes`). Both kinds are queued in pending_purges as plain strings.
 */
type Kind = "files" | "prefixes";

function parseTarget(target: string): { host: string; kind: Kind } | null {
  if (/^https?:\/\//.test(target)) {
    try {
      return { host: new URL(target).hostname, kind: "files" };
    } catch {
      return null;
    }
  }
  const host = target.split("/")[0];
  return host ? { host, kind: "prefixes" } : null;
}

/** `PURGE_ZONES` is "host-suffix=zoneId,host-suffix=zoneId". */
function zoneFor(env: Env, host: string): string | null {
  for (const part of env.PURGE_ZONES.split(",")) {
    const [suffix, id] = part.split("=");
    if (suffix && id && (host === suffix || host.endsWith(`.${suffix}`))) return id;
  }
  return null;
}

/**
 * The one URL a public view page is cached under, whatever spelling of the name the request used
 * (/view/%50ub1.png is Pub1.png): the Cache API key in src/routes/share.ts and the purge below both use it.
 */
export const viewPageUrl = (env: Env, name: string): string => `${env.SHARE_BASE_URL}/view/${encodeURIComponent(name)}`;

/** Every URL a public file can be cached under: the bytes and the view page. */
export function publicFileUrls(env: Env, name: string): string[] {
  return [`${env.FILES_BASE_URL}/${encodeURIComponent(name)}`, viewPageUrl(env, name)];
}

/** The bytes on nvld.dev by prefix: purge by URL misses `?query` variants of the same object. */
export const publicFilePrefix = (env: Env, name: string): string =>
  `${env.FILES_BASE_URL.replace(/^https?:\/\//, "")}/${encodeURIComponent(name)}`;

/** One JSON line per target that did not purge. Only the target and the cause: never the token or headers. */
const logFailure = (target: string, cause: { status: number } | { error: string }) =>
  console.error(JSON.stringify({ event: "purge_failed", target, ...cause }));

/**
 * Purges URLs and prefixes, one API call per zone and kind (the API takes one kind per request).
 * True only if every call succeeded. Never throws; every failed target is logged.
 */
export async function purgeUrls(env: Env, targets: string[], fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!env.PURGE_ZONES) return true; // no zone configured (workers.dev): nothing is cached at the edge, nothing to purge
  const calls = new Map<string, { zone: string; kind: Kind; items: string[] }>();
  for (const target of targets) {
    const parsed = parseTarget(target);
    const zone = parsed && zoneFor(env, parsed.host);
    if (!parsed || !zone) {
      logFailure(target, { error: "no_zone" });
      return false;
    }
    const key = `${zone}:${parsed.kind}`;
    const call = calls.get(key) ?? { zone, kind: parsed.kind, items: [] };
    call.items.push(target);
    calls.set(key, call);
  }
  let allOk = true;
  for (const { zone, kind, items } of calls.values()) {
    try {
      const res = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.PURGE_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ [kind]: items }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean } | null;
      if (!res.ok || body?.success !== true) {
        allOk = false;
        for (const t of items) logFailure(t, { status: res.status });
      }
    } catch (e) {
      allOk = false;
      for (const t of items) logFailure(t, { error: String(e) });
    }
  }
  return allOk;
}

/**
 * Drops the view pages from this data centre's Cache API, purges every cached URL of a public file
 * (plus the files-host prefix), and queues them for the hourly job when the purge fails
 * (the caller's work still succeeds). Without PURGE_ZONES only the local Cache API entry is dropped.
 */
export async function purgeFileCaches(env: Env, name: string, now: number, fetchImpl: typeof fetch = fetch): Promise<void> {
  const urls = publicFileUrls(env, name);
  // With the URL vars unset, the hosts are only known inside a request (the cron has none): no cache key to drop.
  if (urls.some((u) => !/^https?:\/\//.test(u))) return;
  for (const u of urls.slice(1)) await caches.default.delete(new Request(u));
  const targets = [...urls, publicFilePrefix(env, name)];
  if (!(await purgeUrls(env, targets, fetchImpl))) {
    for (const t of targets) await addPendingPurge(env.DB, t, now);
  }
}
