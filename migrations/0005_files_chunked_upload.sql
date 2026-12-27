-- A chunked dashboard upload: the open R2 multipart upload's id, and when its last chunk was handled (ms), so the
-- hourly job counts from there. Both NULL once the file is ready. `size` holds the declared size while pending.
ALTER TABLE files ADD COLUMN upload_id TEXT;
ALTER TABLE files ADD COLUMN last_part_at INTEGER;
