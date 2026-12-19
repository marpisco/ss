-- When a counted view last opened the file (its view page, public or protected), in ms. NULL when never viewed since
-- this column existed, which includes every imported file. Hits straight to the public files host never reach the
-- Worker, so they are not counted here.
ALTER TABLE files ADD COLUMN last_viewed_at INTEGER;
