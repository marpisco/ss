export type TokenRow = { id: string; label: string; createdAt: number; lastUsedAt: number | null; revokedAt: number | null };

export async function createToken(
  db: D1Database,
  t: { id: string; ownerId: string; label: string; tokenHash: string; now: number },
): Promise<void> {
  await db
    .prepare("INSERT INTO upload_tokens (id, owner_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(t.id, t.ownerId, t.label, t.tokenHash, t.now)
    .run();
}

export async function findTokenByHash(db: D1Database, hash: string): Promise<{ id: string; ownerId: string } | null> {
  const r = await db
    .prepare("SELECT id, owner_id FROM upload_tokens WHERE token_hash=? AND revoked_at IS NULL")
    .bind(hash)
    .first<{ id: string; owner_id: string }>();
  return r ? { id: r.id, ownerId: r.owner_id } : null;
}

export async function touchToken(db: D1Database, id: string, now: number): Promise<void> {
  await db.prepare("UPDATE upload_tokens SET last_used_at=? WHERE id=?").bind(now, id).run();
}

export async function listTokens(db: D1Database, ownerId: string): Promise<TokenRow[]> {
  const r = await db
    .prepare("SELECT id, label, created_at, last_used_at, revoked_at FROM upload_tokens WHERE owner_id=? ORDER BY created_at DESC")
    .bind(ownerId)
    .all<{ id: string; label: string; created_at: number; last_used_at: number | null; revoked_at: number | null }>();
  return r.results.map((x) => ({
    id: x.id, label: x.label, createdAt: x.created_at, lastUsedAt: x.last_used_at, revokedAt: x.revoked_at,
  }));
}

export async function revokeToken(db: D1Database, id: string, ownerId: string, now: number): Promise<boolean> {
  const r = await db
    .prepare("UPDATE upload_tokens SET revoked_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL")
    .bind(now, id, ownerId)
    .run();
  return r.meta.changes === 1;
}
