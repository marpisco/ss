import { deleteRow, findAny } from "../db/files";
import { purgeFileCaches } from "./purge";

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
  if (!file.private) await purgeFileCaches(env, name, now, fetchImpl); // protected files are never cached anywhere
  return "deleted";
}
