import { CRON_BATCH, PENDING_UPLOAD_MAX_AGE_MS } from "./config";
import { deleteRow, listExpired, listStalePending } from "./db/files";
import { clearPendingPurge, listPendingPurges, sweepExpired } from "./db/sessions";
import { deleteFile } from "./lib/deleteFile";
import { purgeUrls } from "./lib/purge";

const logFailure = (step: string, name: string, e: unknown) =>
  console.error(JSON.stringify({ event: "cron_failed", step, name, error: String(e) }));

/** One failing item is logged and never stops the rest. */
export async function runScheduled(env: Env, now: number): Promise<{ expired: number; stale: number; purged: number }> {
  let expired = 0;
  for (const name of await listExpired(env.DB, now, CRON_BATCH)) {
    try {
      if ((await deleteFile(env, name, now)) === "deleted") expired++;
    } catch (e) {
      logFailure("expire", name, e);
    }
  }

  let stale = 0;
  for (const name of await listStalePending(env.DB, now - PENDING_UPLOAD_MAX_AGE_MS, CRON_BATCH)) {
    try {
      // a missing object is not an error in R2; dashboard uploads with protection write to ss-private
      await env.FILES.delete(name);
      await env.PRIVATE.delete(name);
      await deleteRow(env.DB, name);
      stale++;
    } catch (e) {
      logFailure("stale", name, e);
    }
  }

  let purged = 0;
  for (const url of await listPendingPurges(env.DB, CRON_BATCH)) {
    if (await purgeUrls(env, [url])) {
      await clearPendingPurge(env.DB, url);
      purged++;
    }
  }

  await sweepExpired(env.DB, now);
  return { expired, stale, purged };
}
