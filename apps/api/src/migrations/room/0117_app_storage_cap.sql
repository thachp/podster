-- Step 117 (issue 892; docs/spec/MANAGED-SERVICES.md section 6, decision 279, question 2; the architect's ruling 88 of
-- 2026-12-08): the storage cap of a managed database, 500 MB, at which the content Worker refuses the app's writes and
-- its reads go on.
-- - `app_service_size`, one row for each database the room has read the size of, a made service database's or a live
--   `STORE`'s (decision 279 counts `STORE` as one of the app's databases): D1's ID, the bytes D1's own
--   metadata said (`file_size`, never a query), when, and when to read it again, with the tries since a read last
--   answered. `bytes` and `read_at` are NULL until a read answers, and again once D1 said the database is gone. IDs,
--   numbers and times only; never in a read but as bytes and a time beside its service, to people.
-- - `app_storage_flag`, one row for each label whose storage-cap key the room wants written or hasn't yet confirmed gone
--   from the serve entries' namespace (`podster_core::app_storage::storage_full_key`): whether it wants the key there,
--   what it last confirmed (NULL until a write or a delete was confirmed), the tries since and when to try next. A row
--   goes once the key is confirmed gone and isn't wanted. It names a key outside the room, so the room's erasure keeps
--   it, as it keeps the serve records, until the key is gone.
-- No room had a size read or a key written before this step, so nothing needs a backfill. New tables, so the step runs
-- again safely; forward-only.
CREATE TABLE IF NOT EXISTS app_service_size (resource_id TEXT PRIMARY KEY CHECK (length(resource_id) = 36 AND resource_id NOT GLOB '*[^0-9a-f-]*'),
  bytes INTEGER CHECK (bytes IS NULL OR (typeof(bytes) = 'integer' AND bytes >= 0)),
  read_at INTEGER CHECK (read_at IS NULL OR typeof(read_at) = 'integer'),
  next_at INTEGER NOT NULL CHECK (typeof(next_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  CHECK ((bytes IS NULL) = (read_at IS NULL))) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS app_storage_flag (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  wanted INTEGER NOT NULL CHECK (wanted IN (0, 1)),
  written INTEGER CHECK (written IS NULL OR written IN (0, 1)),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
