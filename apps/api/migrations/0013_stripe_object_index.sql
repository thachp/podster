-- Which room's payment record, or which person, a Stripe object belongs to, so a verified Stripe delivery's nudge can be
-- routed there (issue 846, docs/spec/PAID-TASKS.md section 4.3; slice P2a). The API writes a row when it creates a
-- Checkout Session, a transfer or a connected account (slices P4 to P6), and reads it only to route a nudge (P3). IDs, a
-- kind and a time only: never an amount, a name, an email, a URL or a key. A read model: it never authorizes. A nudge
-- routed here makes the room or the person re-read the object from Stripe and check it against their own record, so a
-- wrong or stale row can only send a nudge somewhere that drops it. A room's object names its room and task; a person's
-- (their connected account) names only them. `kind` is a lower-case code, not a fixed list, so a later slice can route
-- another object without rebuilding the table. Nothing writes it yet. Forward-only: a new table.
CREATE TABLE stripe_object_index (
  object_id TEXT NOT NULL PRIMARY KEY CHECK (length(object_id) BETWEEN 1 AND 255),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32 AND kind NOT GLOB '*[^a-z_]*'),
  workspace_id TEXT CHECK (workspace_id IS NULL OR length(workspace_id) BETWEEN 1 AND 128),
  task_id TEXT CHECK (task_id IS NULL OR length(task_id) BETWEEN 1 AND 128),
  person_id TEXT CHECK (person_id IS NULL OR length(person_id) BETWEEN 1 AND 128),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  CHECK ((workspace_id IS NULL) = (task_id IS NULL)),
  CHECK ((workspace_id IS NULL) <> (person_id IS NULL))
) WITHOUT ROWID;
