import { PUBLIC_FILE_CACHE_CONTROL } from "../config";
import { setProtection, type FileRow } from "../db/files";
import { purgeFileCaches } from "./purge";

export type Protection = { passwordHash: string | null; maxViews: number | null };

async function copyObject(from: R2Bucket, to: R2Bucket, name: string, cacheControl?: string): Promise<void> {
  const obj = await from.get(name);
  if (!obj) throw new Error(`object ${name} is missing`);
  await to.put(name, obj.body, {
    httpMetadata: { ...obj.httpMetadata, cacheControl },
  });
}

/**
 * Changes protection and moves the object between ss-files and ss-private when the file crosses the line.
 * Copy first, then the row, then delete the source, so a failure in between never loses the bytes.
 */
export async function applyFileProtection(env: Env, file: FileRow, next: Protection, now: number): Promise<void> {
  const willProtect = next.passwordHash !== null || next.maxViews !== null;
  if (!file.private && willProtect) {
    await copyObject(env.FILES, env.PRIVATE, file.name);
    await setProtection(env.DB, file.name, next);
    await env.FILES.delete(file.name);
    await purgeFileCaches(env, file.name, now);
  } else if (file.private && !willProtect) {
    await copyObject(env.PRIVATE, env.FILES, file.name, PUBLIC_FILE_CACHE_CONTROL);
    await setProtection(env.DB, file.name, next);
    await env.PRIVATE.delete(file.name);
    await purgeFileCaches(env, file.name, now); // the edge may still hold 404s from while it was private
  } else {
    await setProtection(env.DB, file.name, next);
  }
}
