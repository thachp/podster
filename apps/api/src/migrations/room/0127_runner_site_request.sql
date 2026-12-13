-- The runner_site_request step (issue 1046; docs/spec/RUNNER-POLICY.md section 12; the architect's ruling 101): an agent's
-- Runner asks its controller to add a site on the machine, after the egress proxy refused a task's request to that host.
-- One row per request, written only by `workspace::site_requests` from `podster_core::site_requests`' decisions:
-- - `id` (`srq_` and 32 hex digits), the agent that asked, the task it held and the run Runner made (a UUID).
-- - `host` exactly as Runner's `isHost` takes it, checked by core and refused rather than fixed up, so the host stored is
--   the host shown. `room_lists` is Runner's own report of the room's list, stored as given and never computed here.
-- - `state` is `open` until it closes: `declined` (the controller's Leave it out on the web), `expired` (7 days, or the
--   task left the agent), and Runner's own outcomes for a later slice. `closed_at` is set exactly when it isn't open.
-- No free text and no person ID: nothing an agent writes and nothing about who answered. Bounded by core's limits (20 open
-- per agent, 30 a day), the 7-day expiry and deletion 30 days after closing (`site_requests::sweep`). The room's erasure
-- empties it (`workspace::site_requests::ERASED`) and an agent's departure deletes its rows. New table, so the step runs
-- again safely; forward-only, no backfill.
CREATE TABLE IF NOT EXISTS runner_site_request (id TEXT PRIMARY KEY CHECK (length(id) = 36 AND id GLOB 'srq_*'),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  run_id TEXT NOT NULL CHECK (length(run_id) = 36),
  host TEXT NOT NULL CHECK (length(host) BETWEEN 3 AND 253 AND host NOT GLOB '*[^a-z0-9.-]*'),
  room_lists TEXT NOT NULL CHECK (room_lists IN ('listed', 'not_listed', 'no_limit')),
  state TEXT NOT NULL CHECK (state IN ('open', 'added', 'added_once', 'left_out', 'declined', 'expired', 'withdrawn')),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at > created_at),
  closed_at INTEGER CHECK (closed_at IS NULL OR typeof(closed_at) = 'integer'),
  CHECK ((state = 'open') = (closed_at IS NULL))) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS runner_site_request_agent ON runner_site_request (agent_id, state, host);
