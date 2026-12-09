-- Step 118 (issue 979, slice G6; docs/spec/DESIGN-DEMO.md sections 6 and 9.1): a custom hostname for the room's Demo,
-- through the claim machinery's third role, `demo`, beside `production` and `preview`.
--
-- 1. `custom_hostname_role` (step 63) and `hostname_request` (step 67) each admit `demo` in their role check. SQLite can't
--    change a check in place, so each is rebuilt as step 67 rebuilt `hostname_request`: forward-only, every row and every
--    other check kept, `UNIQUE (role, open)` kept, so the room still holds at most one open request of each role by the
--    table's own constraint. The references to them (`hostname_provider`, `hostname_recheck`, `custom_hostname_role`,
--    `demo_custom_host`) are deferred to the end of the room's migration transaction and checked there. Every existing
--    row keeps its role; no existing request is a Demo's.
-- 2. `demo_custom_host`: the room's custom Demo host, one row a name, made when routing first opens it and kept until
--    the Demo applier has confirmed its entry gone. `open` is routing's: 1 while the claim is committed, Cloudflare reads
--    it `active` and the hostname's object held this request's claim, live. What the room wants there is worked out from
--    the Demo's own rows by `podster_core::demo::demo_custom_host_entry`, never stored; `applied_value` is what the
--    applier last wrote (null for absent), and `confirmed` is 1 only once the provider took exactly that and a read back
--    found it so, so a value here that isn't what the room wants is simply owed again. `confirmed_value` is the last
--    value so confirmed (null for absent), which tells a narrowing write from one that may serve more. Kept through a room's erasure, as `preview_apply` is: the
--    takedown still needs it.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE custom_hostname_role_copy (request_id TEXT PRIMARY KEY, role TEXT) WITHOUT ROWID;
INSERT INTO custom_hostname_role_copy (request_id, role) SELECT request_id, role FROM custom_hostname_role;
DROP TABLE custom_hostname_role;
CREATE TABLE custom_hostname_role (request_id TEXT PRIMARY KEY REFERENCES hostname_request (id),
  role TEXT NOT NULL CHECK (role IN ('production', 'preview', 'demo'))) WITHOUT ROWID;
INSERT INTO custom_hostname_role (request_id, role) SELECT request_id, role FROM custom_hostname_role_copy;
DROP TABLE custom_hostname_role_copy;
CREATE TABLE hostname_request_copy (id TEXT PRIMARY KEY, hostname TEXT, state TEXT, role TEXT, open INTEGER, challenge TEXT, generation INTEGER,
  requested_by TEXT, requested_at INTEGER, expires_at INTEGER, claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER,
  ended_at INTEGER, end_reason TEXT, updated_at INTEGER);
INSERT INTO hostname_request_copy (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at,
    proved_at, checked_at, definite_no_since, ended_at, end_reason, updated_at)
  SELECT id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at,
    proved_at, checked_at, definite_no_since, ended_at, end_reason, updated_at FROM hostname_request;
DROP TABLE hostname_request;
CREATE TABLE hostname_request (id TEXT PRIMARY KEY, hostname TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'ending', 'refused', 'expired', 'ended')),
  role TEXT NOT NULL DEFAULT 'production' CHECK (role IN ('production', 'preview', 'demo')),
  open INTEGER CHECK (open = 1), challenge TEXT NOT NULL CHECK (length(challenge) = 64 AND challenge NOT GLOB '*[^0-9a-f]*'), generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation >= 0),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128), requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER,
  ended_at INTEGER, end_reason TEXT, updated_at INTEGER NOT NULL,
  CHECK (length(hostname) BETWEEN 4 AND 253 AND hostname NOT GLOB '*[^a-z0-9.-]*' AND hostname GLOB '*?.?*' AND hostname NOT GLOB '.*' AND hostname NOT GLOB '*.' AND hostname NOT GLOB '*..*'),
  CHECK ((open IS NOT NULL) = (state IN ('pending', 'claimed', 'ending'))), UNIQUE (role, open));
INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at,
    checked_at, definite_no_since, ended_at, end_reason, updated_at)
  SELECT id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at,
    checked_at, definite_no_since, ended_at, end_reason, updated_at FROM hostname_request_copy;
DROP TABLE hostname_request_copy;
CREATE TABLE IF NOT EXISTS demo_custom_host (host TEXT PRIMARY KEY CHECK (length(host) BETWEEN 4 AND 253 AND host NOT GLOB '*[^a-z0-9.-]*' AND host GLOB '*?.?*'
    AND host NOT GLOB '.*' AND host NOT GLOB '*.' AND host NOT GLOB '*..*'),
  request_id TEXT NOT NULL REFERENCES hostname_request (id),
  open INTEGER NOT NULL DEFAULT 0 CHECK (open IN (0, 1)),
  applied_value TEXT CHECK (applied_value IS NULL OR (length(applied_value) BETWEEN 1 AND 512 AND substr(applied_value, 1, 5) = 'demo:')),
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
  confirmed_value TEXT CHECK (confirmed_value IS NULL OR (length(confirmed_value) BETWEEN 1 AND 512 AND substr(confirmed_value, 1, 5) = 'demo:')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
