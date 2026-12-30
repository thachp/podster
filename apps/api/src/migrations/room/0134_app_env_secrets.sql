-- The app_env_secrets step, table app_env_sealed (docs/spec/APP-ENV.md sections 4 to 6, decision 277; ruling Q-B of
-- 2026-12-30, option B1): a secret's sealed values and the set's version at its last write, one row per secret.
-- - A secret's `app_env` row has `kind = 'secret'` and no `plain_value` (the table's own CHECK). Its `preview_mode` is
--   `same` for the placeholder and `different` for a preview value of its own: a secret's preview never gets
--   production's value, so for a secret `same` can only mean the placeholder. `preview_plain` stays null.
-- - `sealed_value` is production's value, sealed with AES-256-GCM under a subkey of APP_ENV_KEY
--   (`podster_core::app_env_seal`), as `v1:<key id>:<hex>`; `preview_sealed` the preview's own value, sealed with
--   `preview` in its associated data, or null for the placeholder. Never a plaintext, never a hash of one.
-- - `written_version` is the set's version (`app_env_state.version`) at the secret's last write, bound into both seals'
--   associated data. A release records a secret by its name, kind and this version, never a hash of its value; the
--   rollback rule compares it.
-- - Kept in a table of its own beside `app_env`, not as `ALTER TABLE app_env ADD COLUMN`, so the step runs again safely:
--   SQLite has no `ADD COLUMN IF NOT EXISTS`. `workspace::app_env` writes both rows in one transaction, and deletes this
--   one first; core and the API hold that every secret has its row here and no plain variable does.
-- - Written only by `workspace::app_env`. Authorizes nothing. Never in a read, event, audit, outbox or log. The room's
--   erasure empties it (`workspace::app_env::ERASED`), before `app_env`.
-- A new table, so the step runs again safely. No row is written: every variable before it is plain. Forward-only.
CREATE TABLE IF NOT EXISTS app_env_sealed (name TEXT PRIMARY KEY REFERENCES app_env (name),
  sealed_value TEXT NOT NULL CHECK (length(sealed_value) BETWEEN 76 AND 8268 AND sealed_value GLOB 'v1:*'),
  preview_sealed TEXT CHECK (preview_sealed IS NULL OR (length(preview_sealed) BETWEEN 76 AND 8268 AND preview_sealed GLOB 'v1:*')),
  written_version INTEGER NOT NULL CHECK (typeof(written_version) = 'integer' AND written_version >= 1)) WITHOUT ROWID;
