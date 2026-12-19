import { deleteRow, findAny } from "../db/files";
import { addPendingPurge } from "../db/sessions";
import { publicFileUrls, purgeUrls } from "./purge";

/**
 * Order matters: the R2 object goes first, so a half-failed delete never leaves an object without its row.
 * A throw before deleteRow leaves the row and makes the delete retryable.
 */
export async function deleteFile(
  env: Env, name: string, now: number, fetchImpl: typeof fetch = fetch,
): Promise<"deleted" | "missing"> {
  const file = await findAny(env.DB, name);
  if (!file) return "missing";
  await (file.private ? env.PRIVATE : env.FILES).delete(name);
  await deleteRow(env.DB, name);
  if (file.private) return "deleted"; // protected files are never cached anywhere

  const urls = publicFileUrls(env, name);
  for (const u of urls.slice(1)) await caches.default.delete(new Request(u));
  if (!(await purgeUrls(env, urls, fetchImpl))) {
    for (const u of urls) await addPendingPurge(env.DB, u, now);
  }
  return "deleted";
}
