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
};

type Raw = {
  name: string; owner_id: string; original_name: string; type: string; size: number;
  private: number; status: "pending" | "ready"; views: number; created_at: number;
  deletes_at: number | null; password_hash: string | null; max_views: number | null;
};

const toRow = (r: Raw): FileRow => ({
  name: r.name, ownerId: r.owner_id, originalName: r.original_name, type: r.type, size: r.size,
  private: r.private === 1, status: r.status, views: r.views, createdAt: r.created_at,
  deletesAt: r.deletes_at, passwordHash: r.password_hash, maxViews: r.max_views,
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

/** False when the row is gone (e.g. swept as a stale pending upload): the caller must not keep the object. */
export async function markReady(db: D1Database, name: string, size: number): Promise<boolean> {
  const res = await db.prepare("UPDATE files SET status='ready', size=? WHERE name=?").bind(size, name).run();
  return res.meta.changes === 1;
}

export const findPublicReady = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND private=0 AND status='ready'").bind(name));

export const findReady = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND status='ready'").bind(name));

export const findOwnedReady = (db: D1Database, name: string, ownerId: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=? AND owner_id=? AND status='ready'").bind(name, ownerId));

export const findAny = (db: D1Database, name: string) =>
  one(db.prepare("SELECT * FROM files WHERE name=?").bind(name));

export async function addView(db: D1Database, name: string): Promise<void> {
  await db.prepare("UPDATE files SET views=views+1 WHERE name=?").bind(name).run();
}

/** Counts one view unless the view limit is reached. False means the limit is used up. */
export async function consumeView(db: D1Database, name: string): Promise<boolean> {
  const res = await db
    .prepare("UPDATE files SET views=views+1 WHERE name=? AND (max_views IS NULL OR views < max_views)")
    .bind(name)
    .run();
  return res.meta.changes === 1;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listFiles(
  db: D1Database,
  ownerId: string,
  o: { q?: string; page: number },
): Promise<{ rows: FileRow[]; total: number }> {
  const like = o.q ? `%${escapeLike(o.q)}%` : null;
  const where = like
    ? "owner_id=? AND status='ready' AND (name LIKE ? ESCAPE '\\' OR original_name LIKE ? ESCAPE '\\')"
    : "owner_id=? AND status='ready'";
  const args = like ? [ownerId, like, like] : [ownerId];
  const offset = (Math.max(1, o.page) - 1) * PAGE_SIZE;
  const [list, count] = await db.batch([
    db.prepare(`SELECT * FROM files WHERE ${where} ORDER BY created_at DESC, name LIMIT ? OFFSET ?`).bind(...args, PAGE_SIZE, offset),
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
    .prepare("SELECT name FROM files WHERE status='pending' AND created_at < ? LIMIT ?")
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

export async function releaseFile(db: D1Database, name: string): Promise<void> {
  await db.prepare("UPDATE files SET busy_since=NULL WHERE name=?").bind(name).run();
}

/** Rows marked busy since before `olderThan`: a Worker died half-way through a move or a delete. */
export async function listStuck(db: D1Database, olderThan: number, limit: number): Promise<string[]> {
  const r = await db
    .prepare("SELECT name FROM files WHERE busy_since IS NOT NULL AND busy_since < ? LIMIT ?")
    .bind(olderThan, limit)
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}
