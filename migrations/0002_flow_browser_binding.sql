-- The OIDC flow is bound to the browser that started it: SHA-256 hex of the __Host-ss_flow cookie.
-- Rows from before this migration have '' and can never match, so they simply fail and expire.
ALTER TABLE oidc_flows ADD COLUMN browser_hash TEXT NOT NULL DEFAULT '';
