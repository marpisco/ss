-- Set while a protection move (ss-files <-> ss-private) or a delete holds the file, so the two can never interleave.
-- NULL when idle. The hourly job settles rows left set for over an hour by a Worker that died half-way.
ALTER TABLE files ADD COLUMN busy_since INTEGER;
CREATE INDEX files_busy_since ON files (busy_since) WHERE busy_since IS NOT NULL;
