export type SessionRow = {
  idHash: string; ownerId: string; email: string; name: string; csrf: string; idToken: string;
  createdAt: number; expiresAt: number;
};

export async function createSession(
  db: D1Database,
  s: { idHash: string; ownerId: string; email: string; name: string; csrf: string; idToken: string; now: number; expiresAt: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sessions (id_hash, owner_id, email, name, csrf, id_token, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(s.idHash, s.ownerId, s.email, s.name, s.csrf, s.idToken, s.now, s.expiresAt)
    .run();
}

export async function findSession(db: D1Database, idHash: string, now: number): Promise<SessionRow | null> {
  const r = await db
    .prepare("SELECT * FROM sessions WHERE id_hash=? AND expires_at > ?")
    .bind(idHash, now)
    .first<{ id_hash: string; owner_id: string; email: string; name: string; csrf: string; id_token: string; created_at: number; expires_at: number }>();
  return r
    ? { idHash: r.id_hash, ownerId: r.owner_id, email: r.email, name: r.name, csrf: r.csrf, idToken: r.id_token, createdAt: r.created_at, expiresAt: r.expires_at }
    : null;
}

export async function deleteSession(db: D1Database, idHash: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE id_hash=?").bind(idHash).run();
}

export async function saveFlow(
  db: D1Database,
  f: { state: string; nonce: string; codeVerifier: string; browserHash: string; now: number; expiresAt: number },
): Promise<void> {
  await db
    .prepare("INSERT INTO oidc_flows (state, nonce, code_verifier, browser_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(f.state, f.nonce, f.codeVerifier, f.browserHash, f.now, f.expiresAt)
    .run();
}

/** Single use: deletes the row. Null when missing or expired. */
export async function takeFlow(
  db: D1Database,
  state: string,
  now: number,
): Promise<{ nonce: string; codeVerifier: string; browserHash: string } | null> {
  const r = await db
    .prepare("DELETE FROM oidc_flows WHERE state=? RETURNING nonce, code_verifier, browser_hash, expires_at")
    .bind(state)
    .first<{ nonce: string; code_verifier: string; browser_hash: string; expires_at: number }>();
  if (!r || r.expires_at <= now) return null;
  return { nonce: r.nonce, codeVerifier: r.code_verifier, browserHash: r.browser_hash };
}

export async function addPendingPurge(db: D1Database, url: string, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO pending_purges (url, created_at) VALUES (?, ?) ON CONFLICT(url) DO NOTHING")
    .bind(url, now)
    .run();
}

export async function listPendingPurges(db: D1Database, limit: number): Promise<string[]> {
  const r = await db.prepare("SELECT url FROM pending_purges ORDER BY created_at LIMIT ?").bind(limit).all<{ url: string }>();
  return r.results.map((x) => x.url);
}

export async function clearPendingPurge(db: D1Database, url: string): Promise<void> {
  await db.prepare("DELETE FROM pending_purges WHERE url=?").bind(url).run();
}

export async function sweepExpired(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM oidc_flows WHERE expires_at <= ?").bind(now),
  ]);
}
