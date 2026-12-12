-- Step 122 (issue 919 phase 2, slice R6; docs/spec/IDEAS.md sections 7.3, 7.4, 7.6 and 11.6; ruling 97): what the room
-- keeps to carry each round of idea rewards through Stripe and the pilot's ledger, beside `idea_round` (step 120), which
-- holds the round's own facts.
--
-- `idea_round_upkeep`, one row a round, written before the round's ledger reserve is sent, so a reserve whose round was
-- never committed (the open refused in its transaction, or cut off) is still found and settled back to 0: `created_at`
-- dates it, and a row with no `idea_round` after ten minutes is settled (`workspace::idea_rewards`). No foreign key, for
-- that reason. `ledger` names the ledger object (the pilot's, or a test's own); `ledger_seq` is the round's latest call
-- number, every call to the ledger carrying the next; `owed_seq`, `owed_minor` and `owed_at` a settle the room owes the
-- ledger, numbered in the room's order, kept until the ledger answers it. `due_read_at` is when the round's Stripe
-- objects are read next (its Checkout Session and PaymentIntent while `checkout_open`, its refund once asked for), or the
-- 30-day close for a funded round; `read_failures` counts failed reads in a row, read hourly after twelve; `refund_first_called_at` is when the round's refund
-- create was first sent, past which (23 hours, while Stripe keeps its key) an unknown outcome goes to operators, never resent. Round IDs,
-- amounts in cents and times only: never a person, a Stripe object or a URL. A room with an owed settle can't be deleted
-- (`payments_open`), so the room's erasure, which empties this table before `idea_round`, never drops one. New table,
-- so the step runs again safely; forward-only.
CREATE TABLE IF NOT EXISTS idea_round_upkeep (
  round_id TEXT PRIMARY KEY CHECK (length(round_id) = 36 AND substr(round_id, 1, 4) = 'ird_' AND substr(round_id, 5) NOT GLOB '*[^0-9a-f]*'),
  ledger TEXT NOT NULL CHECK (length(ledger) BETWEEN 1 AND 128),
  ledger_seq INTEGER NOT NULL CHECK (typeof(ledger_seq) = 'integer' AND ledger_seq >= 1),
  owed_seq INTEGER CHECK (owed_seq IS NULL OR (typeof(owed_seq) = 'integer' AND owed_seq >= 1)),
  owed_minor INTEGER CHECK (owed_minor IS NULL OR (typeof(owed_minor) = 'integer' AND owed_minor BETWEEN 0 AND 100000000)),
  owed_at INTEGER CHECK (owed_at IS NULL OR typeof(owed_at) = 'integer'),
  due_read_at INTEGER CHECK (due_read_at IS NULL OR typeof(due_read_at) = 'integer'),
  read_failures INTEGER NOT NULL DEFAULT 0 CHECK (typeof(read_failures) = 'integer' AND read_failures >= 0),
  refund_first_called_at INTEGER CHECK (refund_first_called_at IS NULL OR typeof(refund_first_called_at) = 'integer'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  CHECK ((owed_seq IS NULL) = (owed_minor IS NULL)),
  CHECK ((owed_seq IS NULL) = (owed_at IS NULL)),
  CHECK (owed_seq IS NULL OR owed_seq <= ledger_seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_round_upkeep_due ON idea_round_upkeep (due_read_at) WHERE due_read_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idea_round_upkeep_owed ON idea_round_upkeep (owed_at) WHERE owed_at IS NOT NULL;
