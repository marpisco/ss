-- "private" means protected: a password and/or a view limit. Protected files live in ss-private.
CREATE TABLE files (
  name TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0,1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready')),
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deletes_at INTEGER,
  password_hash TEXT,
  max_views INTEGER
);
CREATE INDEX files_owner_created ON files (owner_id, created_at DESC);
CREATE INDEX files_deletes_at ON files (deletes_at) WHERE deletes_at IS NOT NULL;
CREATE INDEX files_status_created ON files (status, created_at);

CREATE TABLE links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  vanity TEXT UNIQUE,
  destination TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  private INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  password_hash TEXT,
  max_views INTEGER
);

CREATE TABLE upload_tokens (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  csrf TEXT NOT NULL,
  id_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE oidc_flows (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE pending_purges (
  url TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
