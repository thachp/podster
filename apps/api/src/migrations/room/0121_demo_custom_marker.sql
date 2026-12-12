-- Step 121 (issue 979, G6 decision 8; docs/spec/DESIGN-DEMO.md): the custom Demo hostname's marker check, as production's
-- custom hosts have theirs (`custom_marker`, step 56).
--
-- `demo_custom_marker`: one row a name, for the entry its applier last confirmed written there. `value` is that entry;
-- `switched_at` when the applier confirmed it, from which the marker's wait runs (`podster_core::release::MARKER_WAIT_MS`);
-- `next_at` when the marker is fetched again through the name; `served_at` when the name's own marker came back as the
-- current revision's. `set_back_until`: the marker never came back within the wait, so the name serves nothing until
-- then (its applier takes the entry down at once), and is written again after it, a write that may serve more and so
-- waits on routing's checks. `set_backs` counts set-backs in a row, which doubles the wait
-- (`podster_core::custom_marker::reopen_wait_ms`). Codes only, never a host's content. Kept through a room's erasure, as
-- `demo_custom_host` is: the takedown still reads it.
CREATE TABLE IF NOT EXISTS demo_custom_marker (host TEXT PRIMARY KEY CHECK (length(host) BETWEEN 4 AND 253 AND host NOT GLOB '*[^a-z0-9.-]*' AND host GLOB '*?.?*'
    AND host NOT GLOB '.*' AND host NOT GLOB '*.' AND host NOT GLOB '*..*'),
  value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 512 AND substr(value, 1, 5) = 'demo:'),
  switched_at INTEGER NOT NULL CHECK (typeof(switched_at) = 'integer'),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  served_at INTEGER CHECK (served_at IS NULL OR typeof(served_at) = 'integer'),
  set_back_until INTEGER CHECK (set_back_until IS NULL OR typeof(set_back_until) = 'integer'),
  set_backs INTEGER NOT NULL DEFAULT 0 CHECK (typeof(set_backs) = 'integer' AND set_backs >= 0),
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
