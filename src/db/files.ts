import { PAGE_SIZE } from "../config";

export type FileRow = {
  name: string;
  ownerId: string;
  originalName: string;
  type: string;
  size: number;
  private: boolean;
  status: "pending" | "ready";
  views: number;
  createdAt: number;
  deletesAt: number | null;
  passwordHash: string | null;
  maxViews: number | null;
  /** The last counted view (view page opened), null when never viewed since the column existed. */
  lastViewedAt: number | null;
  /** The open R2 multipart upload of a pending chunked upload, else null. Never sent to the browser. */
  uploadId: string | null;
};

type Raw = {
  name: string; owner_id: string; original_name: string; type: string; size: number;
  private: number; status: "pending" | "ready"; views: number; created_at: number;
  deletes_at: number | null; password_hash: string | null; max_views: number | null; last_viewed_at: number | null;
  upload_id: string | null;
};

const toRow = (r: Raw): FileRow => ({
  name: r.name, ownerId: r.owner_id, originalName: r.original_name, type: r.type, size: r.size,
  private: r.private === 1, status: r.status, views: r.views, createdAt: r.created_at,
  deletesAt: r.deletes_at, passwordHash: r.password_hash, maxViews: r.max_views, lastViewedAt: r.last_viewed_at,
  uploadId: r.upload_id,
});

const one = async (stmt: D1PreparedStatement): Promise<FileRow | null> => {
  const r = await stmt.first<Raw>();
  return r ? toRow(r) : null;
};

export async function reservePending(
  db: D1Database,
  f: { name: string; ownerId: string; originalName: string; type: string; now: number; private?: boolean },
): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO files (name, owner_id, original_name, type, private, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT(name) DO NOTHING`,
    )
    .bind(f.name, f.ownerId, f.originalName, f.type, f.private ? 1 : 0, f.now)
    .run();
  return res.meta.changes === 1;
}

/**
 * False when the row is gone or held by someone else (the hourly sweep is removing it): the caller then discards its
 * object. `claim` is the busy mark the caller itself put there with claimUpload; it is cleared with the upload fields.
 */
export async function markReady(db: D1Database, name: string, size: number, claim: number | null = null): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE files SET status='ready', size=?, upload_id=NULL, last_part_at=NULL, busy_since=NULL
       WHERE name=? AND busy_since IS ?`,
    )
    .bind(size, name, claim)
    .run();
  return res.meta.changes === 1;
}

/** Puts the multipart upload on its pending row, with the declared size the chunks are checked against. */
export async function setUpload(db: D1Database, name: string, uploadId: string, size: number, now: number): Promise<void> {
  await db.prepare("UPDATE files SET upload_id=?, size=?, last_part_at=? WHERE name=?").bind(uploadId, size, now, name).run();
}

const OPEN_UPLOAD = "name=? AND owner_id=? AND status='pending' AND busy_since IS NULL AND upload_id IS NOT NULL";

/** Keeps a chunked upload alive against the hourly sweep. Null unless this owner has it open. */
export const touchUpload = (db: D1Database, name: string, ownerId: string, now: number) =>
  one(db.prepare(`UPDATE files SET last_part_at=? WHERE ${OPEN_UPLOAD} RETURNING *`).bind(now, name, ownerId));

/** Holds an open upload for a finish or an abort. Null unless this owner has it open and nobody holds it. */
export const claimUpload = (db: D1Database, name: string, ownerId: string, now: number) =>
  one(db.prepare(`UPDATE files SET busy_since=? WHERE ${OPEN_UPLOAD} RETURNING *`).bind(now, name, ownerId));

export const findPublicReady = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND private=0 AND status='ready'").bind(name));

export const findReady = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND status='ready'").bind(name));

export const findOwnedReady = (db: D1Database, name: string, ownerId: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND owner_id=? AND status='ready'").bind(name, ownerId));

export const findAny = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=?").bind(name));

export async function addView(db: D1Database, name: string, now: number): Promise<void> {
  await db.prepare("UPDATE files SET views=views+1, last_viewed_at=? WHERE name=?").bind(now, name).run();
}

/** Counts one view unless the view limit is reached. False means the limit is used up. */
export async function consumeView(db: D1Database, name: string, now: number): Promise<boolean> {
  const res = await db
    .prepare("UPDATE files SET views=views+1, last_viewed_at=? WHERE name=? AND (max_views IS NULL OR views < max_views)")
    .bind(now, name)
    .run();
  return res.meta.changes === 1;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export const FILE_SORTS = ["file", "size", "views", "created", "viewed"] as const;
export type FileSort = (typeof FILE_SORTS)[number];
export type SortOrder = "asc" | "desc";
export type FileSortChoice = { sort: FileSort; order: SortOrder };

/** The only SQL a sort can put in ORDER BY: user input picks a key, never text. */
const SORT_SQL: Record<FileSort, string> = {
  file: "original_name COLLATE NOCASE",
  size: "size",
  views: "views",
  created: "created_at",
  viewed: "last_viewed_at",
};
/** The order a column starts in when first chosen: names A to Z, everything else biggest or newest first. */
export const FIRST_ORDER: Record<FileSort, SortOrder> = { file: "asc", size: "desc", views: "desc", created: "desc", viewed: "desc" };
/** Older names of a sort that links may still carry. */
const SORT_ALIASES: Record<string, FileSort> = { accessed: "viewed" };
export const DEFAULT_SORT: FileSortChoice = { sort: "created", order: "desc" };

const isSort = (v: unknown): v is FileSort => typeof v === "string" && Object.hasOwn(SORT_SQL, v);
const isOrder = (v: unknown): v is SortOrder => v === "asc" || v === "desc";

/** From the query string: an unknown column is the default sort; a bad order is that column's first order. */
export function parseFileSort(raw: string | null, order: string | null): FileSortChoice {
  const sort = raw !== null && Object.hasOwn(SORT_ALIASES, raw) ? SORT_ALIASES[raw] : raw;
  if (!isSort(sort)) return DEFAULT_SORT;
  return { sort, order: isOrder(order) ? order : FIRST_ORDER[sort] };
}

/** ORDER BY body, `name` breaking ties. Files never viewed sort last by last viewed in both directions. */
export function fileOrderBy(c: FileSortChoice): string {
  if (!isSort(c.sort)) return fileOrderBy(DEFAULT_SORT);
  const dir = c.order === "asc" ? "ASC" : "DESC";
  const nullsLast = c.sort === "viewed" ? "last_viewed_at IS NULL, " : "";
  return `${nullsLast}${SORT_SQL[c.sort]} ${dir}, name`;
}

export async function listFiles(
  db: D1Database,
  ownerId: string,
  o: { q?: string; page: number; sort?: FileSort; order?: SortOrder },
): Promise<{ rows: FileRow[]; total: number }> {
  const like = o.q ? `%${escapeLike(o.q)}%` : null;
  const where = like
    ? "owner_id=? AND status='ready' AND (name LIKE ? ESCAPE '\\' OR original_name LIKE ? ESCAPE '\\')"
    : "owner_id=? AND status='ready'";
  const args = like ? [ownerId, like, like] : [ownerId];
  const offset = (Math.max(1, o.page) - 1) * PAGE_SIZE;
  const orderBy = fileOrderBy(o.sort ? { sort: o.sort, order: o.order ?? FIRST_ORDER[o.sort] } : DEFAULT_SORT);
  const [list, count] = await db.batch([
    db.prepare(`SELECT * FROM files WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...args, PAGE_SIZE, offset),
    db.prepare(`SELECT COUNT(*) AS n FROM files WHERE ${where}`).bind(...args),
  ]);
  return {
    rows: (list.results as Raw[]).map(toRow),
    total: (count.results[0] as { n: number }).n,
  };
}

export async function deleteRow(db: D1Database, name: string): Promise<void> {
  await db.prepare("DELETE FROM files WHERE name=?").bind(name).run();
}

export async function listExpired(db: D1Database, now: number, limit: number): Promise<string[]> {
  const r = await db
    .prepare("SELECT name FROM files WHERE deletes_at IS NOT NULL AND deletes_at <= ? LIMIT ?")
    .bind(now, limit)
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}

export async function listStalePending(db: D1Database, olderThan: number, limit: number): Promise<string[]> {
  const r = await db
    .prepare("SELECT name FROM files WHERE status='pending' AND COALESCE(last_part_at, created_at) < ? LIMIT ?")
    .bind(olderThan, limit)
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}

/**
 * Private with neither a password nor a view limit: a dashboard upload waiting for its protection. Only its owner's
 * dashboard may serve it; the share routes treat it as missing.
 */
export const isSealed = (f: FileRow): boolean => f.private && f.passwordHash === null && f.maxViews === null;

/**
 * Sets or clears protection. `private` follows from password or limit. With `ifIdleAt`, only while no move or delete
 * holds the row and it is still on that side (`private` as given); false when that check fails.
 */
export async function setProtection(
  db: D1Database,
  name: string,
  p: { passwordHash: string | null; maxViews: number | null },
  ifIdleAt?: boolean,
): Promise<boolean> {
  const isPrivate = p.passwordHash !== null || p.maxViews !== null ? 1 : 0;
  const sql = "UPDATE files SET password_hash=?, max_views=?, private=? WHERE name=?";
  const res = ifIdleAt === undefined
    ? await db.prepare(sql).bind(p.passwordHash, p.maxViews, isPrivate, name).run()
    : await db.prepare(`${sql} AND busy_since IS NULL AND private=?`)
      .bind(p.passwordHash, p.maxViews, isPrivate, name, ifIdleAt ? 1 : 0).run();
  return res.meta.changes === 1;
}

/**
 * Marks the row busy for a protection move or a delete, so the two never interleave. With `ifPrivate`, only while it
 * is still on that side. False when another one holds it, it changed side, or it is gone.
 */
export async function claimFile(db: D1Database, name: string, now: number, ifPrivate?: boolean): Promise<boolean> {
  const sql = "UPDATE files SET busy_since=? WHERE name=? AND busy_since IS NULL";
  const res = ifPrivate === undefined
    ? await db.prepare(sql).bind(now, name).run()
    : await db.prepare(`${sql} AND private=?`).bind(now, name, ifPrivate ? 1 : 0).run();
  return res.meta.changes === 1;
}

/**
 * Marks a pending upload busy for the hourly sweep, only while it is still pending, untouched since `olderThan` and held by
 * nothing else. Once marked, `markReady` refuses it, so an upload that finishes meanwhile discards its own object.
 * False when it turned ready, is held, or is gone.
 */
export async function claimStalePending(db: D1Database, name: string, now: number, olderThan: number): Promise<boolean> {
  const res = await db
    .prepare("UPDATE files SET busy_since=? WHERE name=? AND busy_since IS NULL AND status='pending' AND COALESCE(last_part_at, created_at) < ?")
    .bind(now, name, olderThan)
    .run();
  return res.meta.changes === 1;
}

/** With `claim`, only that holder's own mark: a later one stays. */
export async function releaseFile(db: D1Database, name: string, claim?: number): Promise<void> {
  const sql = "UPDATE files SET busy_since=NULL WHERE name=?";
  await (claim === undefined ? db.prepare(sql).bind(name) : db.prepare(`${sql} AND busy_since=?`).bind(name, claim)).run();
}

/** Rows marked busy since before `olderThan`: a Worker died half-way through a move or a delete. */
export async function listStuck(db: D1Database, olderThan: number, limit: number): Promise<string[]> {
  const r = await db
    .prepare("SELECT name FROM files WHERE busy_since IS NOT NULL AND busy_since < ? LIMIT ?")
    .bind(olderThan, limit)
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}
