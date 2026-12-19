import { addPendingPurge } from "../db/sessions";

/** `PURGE_ZONES` is "host-suffix=zoneId,host-suffix=zoneId". */
function zoneFor(env: Env, url: string): string | null {
  const host = new URL(url).hostname;
  for (const part of env.PURGE_ZONES.split(",")) {
    const [suffix, id] = part.split("=");
    if (suffix && id && (host === suffix || host.endsWith(`.${suffix}`))) return id;
  }
  return null;
}

/** Every URL a public file can be cached under: the bytes and both view pages. */
export function publicFileUrls(env: Env, name: string): string[] {
  const n = encodeURIComponent(name);
  return [`${env.FILES_BASE_URL}/${n}`, `${env.PUBLIC_BASE_URL}/view/${n}`, `https://${env.CDN_HOST}/view/${n}`];
}

/** Purges by URL, one API call per zone. True only if every call succeeded. Never throws. */
export async function purgeUrls(env: Env, urls: string[], fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const byZone = new Map<string, string[]>();
  for (const url of urls) {
    const zone = zoneFor(env, url);
    if (!zone) return false;
    byZone.set(zone, [...(byZone.get(zone) ?? []), url]);
  }
  let allOk = true;
  for (const [zone, files] of byZone) {
    try {
      const res = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`, {
        method: "POST",
        headers: { authorization: `Bearer ${env.PURGE_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ files }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean } | null;
      if (!res.ok || body?.success !== true) allOk = false;
    } catch {
      allOk = false;
    }
  }
  return allOk;
}

/**
 * Drops the view pages from this data centre's Cache API, purges every cached URL of a public file,
 * and queues the URLs for the hourly job when the purge fails (the caller's work still succeeds).
 */
export async function purgeFileCaches(env: Env, name: string, now: number, fetchImpl: typeof fetch = fetch): Promise<void> {
  const urls = publicFileUrls(env, name);
  for (const u of urls.slice(1)) await caches.default.delete(new Request(u));
  if (!(await purgeUrls(env, urls, fetchImpl))) {
    for (const u of urls) await addPendingPurge(env.DB, u, now);
  }
}
