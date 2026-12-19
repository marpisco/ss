import { claimFile, deleteRow, findAny, releaseFile } from "../db/files";
import { purgeFileCaches } from "./purge";

/**
 * Order matters: the R2 object goes first, so a half-failed delete never leaves an object without its row.
 * A throw before deleteRow leaves the row and makes the delete retryable.
 * The row is marked busy first, so a protection move cannot copy the object to the other bucket meanwhile;
 * "busy" means a move holds it and nothing was deleted.
 */
export async function deleteFile(
  env: Env, name: string, now: number, fetchImpl: typeof fetch = fetch,
): Promise<"deleted" | "missing" | "busy"> {
  if (!(await claimFile(env.DB, name, now))) return (await findAny(env.DB, name)) ? "busy" : "missing";
  const file = await findAny(env.DB, name); // read after the claim: a move that just finished may have changed side
  if (!file) return "missing";
  try {
    await (file.private ? env.PRIVATE : env.FILES).delete(name);
    await deleteRow(env.DB, name);
  } catch (e) {
    await releaseFile(env.DB, name).catch(() => undefined);
    throw e;
  }
  if (!file.private) await purgeFileCaches(env, name, now, fetchImpl); // protected files are never cached anywhere
  return "deleted";
}
