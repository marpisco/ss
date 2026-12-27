import { CRON_BATCH, PENDING_UPLOAD_MAX_AGE_MS, STUCK_BUSY_MAX_AGE_MS } from "./config";
import { claimStalePending, findAny, listExpired, listStalePending, listStuck } from "./db/files";
import { clearPendingPurge, listPendingPurges, sweepExpired } from "./db/sessions";
import { deleteFile } from "./lib/deleteFile";
import { settleFile } from "./lib/protection";
import { purgeUrls } from "./lib/purge";
import { discardUpload } from "./routes/chunkedUpload";

const logFailure = (step: string, name: string, e: unknown) =>
  console.error(JSON.stringify({ event: "cron_failed", step, name, error: String(e) }));

/**
 * One failing item is logged and never stops the rest. Only rows lead to objects: an object with no row is never
 * touched (an import uploads objects hours before it writes their rows).
 */
export async function runScheduled(
  env: Env, now: number,
): Promise<{ settled: number; expired: number; stale: number; purged: number }> {
  let settled = 0;
  for (const name of await listStuck(env.DB, now - STUCK_BUSY_MAX_AGE_MS, CRON_BATCH)) {
    try {
      await settleFile(env, name, now);
      settled++;
    } catch (e) {
      logFailure("settle", name, e);
    }
  }

  let expired = 0;
  for (const name of await listExpired(env.DB, now, CRON_BATCH)) {
    try {
      if ((await deleteFile(env, name, now)) === "deleted") expired++;
    } catch (e) {
      logFailure("expire", name, e);
    }
  }

  let stale = 0;
  const staleBefore = now - PENDING_UPLOAD_MAX_AGE_MS;
  for (const name of await listStalePending(env.DB, staleBefore, CRON_BATCH)) {
    try {
      // the list may be stale already: an upload that turned ready since keeps its row and object
      if (!(await claimStalePending(env.DB, name, now, staleBefore))) continue;
      // Aborts a chunked upload, and a missing object is not an error in R2.
      // On a failure the row stays busy: releasing it could let the upload mark it ready with its object gone.
      // The stuck-busy step above releases it an hour later and that run sweeps it again.
      const file = await findAny(env.DB, name);
      if (file) await discardUpload(env, file);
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
  return { settled, expired, stale, purged };
}
