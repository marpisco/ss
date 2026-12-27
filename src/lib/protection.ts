import { COPY_PART_BYTES, MAX_SINGLE_PUT_BYTES, PUBLIC_FILE_CACHE_CONTROL } from "../config";
import { claimFile, findAny, releaseFile, setProtection, type FileRow } from "../db/files";
import { purgeFileCaches } from "./purge";

export type Protection = { passwordHash: string | null; maxViews: number | null };

/** One put takes at most `single` bytes, so a larger object is copied as a multipart upload in `part` ranges. */
export async function copyObject(
  from: R2Bucket, to: R2Bucket, name: string, cacheControl?: string,
  limits = { single: MAX_SINGLE_PUT_BYTES, part: COPY_PART_BYTES },
): Promise<void> {
  const missing = () => new Error(`object ${name} is missing`);
  const source = await from.head(name);
  if (!source) throw missing();
  const httpMetadata = { ...source.httpMetadata, cacheControl };
  if (source.size <= limits.single) {
    const obj = await from.get(name);
    if (!obj) throw missing();
    await to.put(name, obj.body, { httpMetadata });
    return;
  }
  const upload = await to.createMultipartUpload(name, { httpMetadata });
  try {
    const parts: R2UploadedPart[] = [];
    for (let offset = 0; offset < source.size; offset += limits.part) {
      const range = { offset, length: Math.min(limits.part, source.size - offset) };
      const obj = await from.get(name, { range });
      if (!obj) throw missing();
      parts.push(await upload.uploadPart(parts.length + 1, obj.body));
    }
    await upload.complete(parts);
  } catch (e) {
    await upload.abort().catch(() => undefined);
    throw e;
  }
}

/**
 * Changes protection and moves the object between ss-files and ss-private when the file crosses the line.
 * The row is marked busy for the whole move, so a delete (or a second move) is refused meanwhile instead of
 * leaving a copy behind. Copy first, then the row, then delete the source, so a failure in between never loses
 * the bytes; a failure settles the file on the spot, or the hourly job does if that fails too.
 * "busy": another move or delete holds the file, or `file` is stale (it already changed side). Nothing changed.
 */
export async function applyFileProtection(
  env: Env, file: FileRow, next: Protection, now: number,
): Promise<"done" | "busy"> {
  const willProtect = next.passwordHash !== null || next.maxViews !== null;
  if (file.private === willProtect) {
    return (await setProtection(env.DB, file.name, next, file.private)) ? "done" : "busy";
  }
  if (!(await claimFile(env.DB, file.name, now, file.private))) return "busy";
  const [from, to] = file.private ? [env.PRIVATE, env.FILES] : [env.FILES, env.PRIVATE];
  try {
    await copyObject(from, to, file.name, willProtect ? undefined : PUBLIC_FILE_CACHE_CONTROL);
    await setProtection(env.DB, file.name, next);
    await from.delete(file.name);
    await releaseFile(env.DB, file.name);
  } catch (e) {
    await settleFile(env, file.name, now).catch(() => undefined);
    throw e;
  }
  // public to private: drop the public copies; private to public: the edge may still hold 404s from while it was private
  await purgeFileCaches(env, file.name, now);
  return "done";
}

/**
 * Finishes or rolls back a move or delete that stopped half-way, for a row marked busy: the bucket the row points to
 * is the truth. The copy in the other bucket goes only once the row's bucket has the object (a lone copy in the wrong
 * bucket is copied over first), so the only copy is never lost. Touches only this row's own objects. Clears the mark.
 */
export async function settleFile(env: Env, name: string, now: number): Promise<void> {
  const file = await findAny(env.DB, name);
  if (!file) return;
  const [home, other] = file.private ? [env.PRIVATE, env.FILES] : [env.FILES, env.PRIVATE];
  if (!(await home.head(name)) && (await other.head(name))) {
    await copyObject(other, home, name, file.private ? undefined : PUBLIC_FILE_CACHE_CONTROL);
  }
  if (await home.head(name)) await other.delete(name);
  await releaseFile(env.DB, name);
  await purgeFileCaches(env, name, now); // either side may have been public a moment ago
}
