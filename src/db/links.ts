export type LinkRow = {
  id: number; code: string; vanity: string | null; destination: string; ownerId: string;
  private: boolean; enabled: boolean; views: number; createdAt: number;
  passwordHash: string | null; maxViews: number | null;
};

type Raw = {
  id: number; code: string; vanity: string | null; destination: string; owner_id: string;
  private: number; enabled: number; views: number; created_at: number;
  password_hash: string | null; max_views: number | null;
};

const toRow = (r: Raw): LinkRow => ({
  id: r.id, code: r.code, vanity: r.vanity, destination: r.destination, ownerId: r.owner_id,
  private: r.private === 1, enabled: r.enabled === 1, views: r.views, createdAt: r.created_at,
  passwordHash: r.password_hash, maxViews: r.max_views,
});

export async function createLink(
  db: D1Database,
  l: { code: string; vanity: string | null; destination: string; ownerId: string; now: number },
): Promise<LinkRow | null> {
  const clash = await db
    .prepare("SELECT 1 FROM links WHERE code IN (?1, ?2) OR vanity IN (?1, ?2)")
    .bind(l.code, l.vanity ?? l.code)
    .first();
  if (clash) return null;
  try {
    const r = await db
      .prepare(
        `INSERT INTO links (code, vanity, destination, owner_id, created_at)
         VALUES (?, ?, ?, ?, ?) RETURNING *`,
      )
      .bind(l.code, l.vanity, l.destination, l.ownerId, l.now)
      .first<Raw>();
    return r ? toRow(r) : null;
  } catch {
    return null; // lost a race on the unique indexes
  }
}

/** Link reachable without protection: not private and enabled. */
export async function findPublicLink(db: D1Database, codeOrVanity: string): Promise<LinkRow | null> {
  const r = await db
    .prepare("SELECT * FROM links WHERE (code=?1 OR vanity=?1) AND private=0 AND enabled=1")
    .bind(codeOrVanity)
    .first<Raw>();
  return r ? toRow(r) : null;
}

/** Enabled link, protected or not (the caller checks the password and limit). */
export async function findEnabledLink(db: D1Database, codeOrVanity: string): Promise<LinkRow | null> {
  const r = await db
    .prepare("SELECT * FROM links WHERE (code=?1 OR vanity=?1) AND enabled=1")
    .bind(codeOrVanity)
    .first<Raw>();
  return r ? toRow(r) : null;
}

export async function addLinkView(db: D1Database, id: number): Promise<void> {
  await db.prepare("UPDATE links SET views=views+1 WHERE id=?").bind(id).run();
}

export async function consumeLinkView(db: D1Database, id: number): Promise<boolean> {
  const res = await db
    .prepare("UPDATE links SET views=views+1 WHERE id=? AND (max_views IS NULL OR views < max_views)")
    .bind(id)
    .run();
  return res.meta.changes === 1;
}

export async function listLinks(db: D1Database, ownerId: string): Promise<LinkRow[]> {
  const r = await db
    .prepare("SELECT * FROM links WHERE owner_id=? ORDER BY created_at DESC, id DESC")
    .bind(ownerId)
    .all<Raw>();
  return r.results.map(toRow);
}

export async function deleteLink(db: D1Database, id: number, ownerId: string): Promise<boolean> {
  const r = await db.prepare("DELETE FROM links WHERE id=? AND owner_id=?").bind(id, ownerId).run();
  return r.meta.changes === 1;
}

export async function setLinkProtection(
  db: D1Database,
  id: number,
  ownerId: string,
  p: { passwordHash: string | null; maxViews: number | null },
): Promise<boolean> {
  const isPrivate = p.passwordHash !== null || p.maxViews !== null ? 1 : 0;
  const r = await db
    .prepare("UPDATE links SET password_hash=?, max_views=?, private=? WHERE id=? AND owner_id=?")
    .bind(p.passwordHash, p.maxViews, isPrivate, id, ownerId)
    .run();
  return r.meta.changes === 1;
}
