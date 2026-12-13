-- Step 128 (issue 919 phase 2, "Paid out" for idea rewards; docs/spec/IDEAS.md section 11.11): a promised reward that was
-- `transferred` becomes `paid_out`, final, once Podster reads the payee's bank payout that carried its transfer as `paid`,
-- by paid tasks' own search (`podster_core::payment_payout`, PR 1171). Two changes, beside `idea_reward` (step 120):
--
-- - `idea_reward_payout_read`, one row a reward once it's `transferred`: when its payout is next searched for (every six
--   hours, or at once after a payout nudge), and nothing once the reward is `paid_out` or sent to review. A reward ID, times
--   only; never an account, a payout or anything Stripe answered. It joins the room's erasure, first.
-- - `idea_reward` is rebuilt to take one more review reason, `payout_unmatched_sixty_days`: a reward still `transferred`
--   with no paid payout found 60 days after its transfer goes to operators, as a paid task does, and only a transferred
--   one can. SQLite can't widen a check in place, so the table is rebuilt as step 125 rebuilt `task_payment`: every
--   column, row and other check kept, its indexes made again. Nothing references `idea_reward`, so no foreign key moves;
--   its own references (to `idea` and `idea_round`) are deferred to the end of the room's migration transaction and
--   checked there.
--
-- `IDEA_REWARDS` is off everywhere, so no room has a transferred reward outside tests; any that does is due a read now.
-- Run again (a test that rewinds a room past it), it keeps every row and check. Forward-only.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE idea_reward_copy AS SELECT id, idea_id, round_id, payee_person_id, line_state, shown_minor, final_minor, currency, status, version, committed_by, committed_at, payee_ready_by, release_confirmed_by, release_confirmed_at, payee_account_id, transfer_id, transferred_at, payout_status, review_reason, refund_id, refund_status, created_at, updated_at FROM idea_reward;
DROP TABLE idea_reward;
CREATE TABLE idea_reward (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'irw_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  idea_id TEXT NOT NULL UNIQUE REFERENCES idea (id),
  round_id TEXT NOT NULL REFERENCES idea_round (id),
  payee_person_id TEXT NOT NULL CHECK (length(payee_person_id) BETWEEN 5 AND 128 AND substr(payee_person_id, 1, 4) = 'per_'),
  line_state TEXT NOT NULL CHECK (line_state IN ('set_aside', 'released', 'ended_with_round', 'ended_on_reopen', 'promised')),
  shown_minor INTEGER CHECK (shown_minor IS NULL OR (typeof(shown_minor) = 'integer' AND shown_minor BETWEEN 500 AND 10000)),
  final_minor INTEGER CHECK (final_minor IS NULL OR (typeof(final_minor) = 'integer' AND final_minor BETWEEN 500 AND 10000)),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  status TEXT CHECK (status IS NULL OR status IN ('committed', 'awaiting_payee', 'release_confirmed', 'transferred', 'paid_out',
    'transfer_failed', 'needs_review', 'refunded')),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  committed_by TEXT CHECK (committed_by IS NULL OR (length(committed_by) BETWEEN 5 AND 128 AND substr(committed_by, 1, 4) = 'per_'
    AND committed_by <> payee_person_id)),
  committed_at INTEGER CHECK (committed_at IS NULL OR typeof(committed_at) = 'integer'),
  payee_ready_by INTEGER CHECK (payee_ready_by IS NULL OR typeof(payee_ready_by) = 'integer'),
  release_confirmed_by TEXT CHECK (release_confirmed_by IS NULL OR (length(release_confirmed_by) BETWEEN 5 AND 128
    AND substr(release_confirmed_by, 1, 4) = 'per_' AND release_confirmed_by <> payee_person_id)),
  release_confirmed_at INTEGER CHECK (release_confirmed_at IS NULL OR typeof(release_confirmed_at) = 'integer'),
  payee_account_id TEXT CHECK (payee_account_id IS NULL OR length(payee_account_id) BETWEEN 1 AND 255),
  transfer_id TEXT CHECK (transfer_id IS NULL OR length(transfer_id) BETWEEN 1 AND 255),
  transferred_at INTEGER CHECK (transferred_at IS NULL OR typeof(transferred_at) = 'integer'),
  payout_status TEXT CHECK (payout_status IS NULL OR payout_status IN ('pending', 'in_transit', 'paid', 'failed', 'canceled')),
  review_reason TEXT CHECK (review_reason IS NULL OR review_reason IN ('payee_not_ready_sixty_days', 'payee_not_ready',
    'transfer_outcome_unknown', 'payment_failed_after_funding', 'payout_unmatched_sixty_days')),
  refund_id TEXT CHECK (refund_id IS NULL OR length(refund_id) BETWEEN 1 AND 255),
  refund_status TEXT CHECK (refund_status IS NULL OR refund_status IN ('requested', 'refunded', 'failed')),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  -- Only a reward added at acceptance, to an idea that reopened with none, has no amount shown.
  CHECK (shown_minor IS NOT NULL OR line_state = 'promised'),
  -- Promised at acceptance, never lower than shown; its payout record exists only once promised.
  CHECK ((line_state = 'promised') = (final_minor IS NOT NULL)),
  CHECK (shown_minor IS NULL OR final_minor IS NULL OR final_minor >= shown_minor),
  CHECK ((line_state = 'promised') = (status IS NOT NULL)),
  CHECK ((status IS NULL) = (committed_by IS NULL)),
  CHECK ((status IS NULL) = (committed_at IS NULL)),
  CHECK (status <> 'awaiting_payee' OR payee_ready_by IS NOT NULL),
  CHECK ((release_confirmed_by IS NULL) = (release_confirmed_at IS NULL)),
  CHECK (status NOT IN ('release_confirmed', 'transferred', 'paid_out', 'transfer_failed') OR release_confirmed_at IS NOT NULL),
  CHECK (status NOT IN ('transferred', 'paid_out') OR transferred_at IS NOT NULL),
  CHECK (transferred_at IS NULL OR status IN ('transferred', 'paid_out', 'needs_review', 'refunded')),
  CHECK (transferred_at IS NULL OR transfer_id IS NOT NULL),
  CHECK (payout_status IS NULL OR transferred_at IS NOT NULL),
  CHECK ((status = 'needs_review') = (review_reason IS NOT NULL)),
  CHECK (status <> 'refunded' OR refund_status IS NOT NULL),
  CHECK (refund_id IS NULL OR refund_status IS NOT NULL),
  -- Sent to operators only after its transfer, when no paid payout carried it for 60 days.
  CHECK (review_reason IS NOT 'payout_unmatched_sixty_days' OR transferred_at IS NOT NULL)) WITHOUT ROWID;
INSERT INTO idea_reward (id, idea_id, round_id, payee_person_id, line_state, shown_minor, final_minor, currency, status, version, committed_by, committed_at, payee_ready_by, release_confirmed_by, release_confirmed_at, payee_account_id, transfer_id, transferred_at, payout_status, review_reason, refund_id, refund_status, created_at, updated_at)
  SELECT id, idea_id, round_id, payee_person_id, line_state, shown_minor, final_minor, currency, status, version, committed_by, committed_at, payee_ready_by, release_confirmed_by, release_confirmed_at, payee_account_id, transfer_id, transferred_at, payout_status, review_reason, refund_id, refund_status, created_at, updated_at FROM idea_reward_copy;
DROP TABLE idea_reward_copy;
CREATE INDEX IF NOT EXISTS idea_reward_by_round ON idea_reward (round_id, line_state);
CREATE INDEX IF NOT EXISTS idea_reward_by_payee ON idea_reward (payee_person_id);
CREATE INDEX IF NOT EXISTS idea_reward_by_status ON idea_reward (status) WHERE status IS NOT NULL;
CREATE TABLE IF NOT EXISTS idea_reward_payout_read (
  reward_id TEXT PRIMARY KEY CHECK (length(reward_id) = 36 AND substr(reward_id, 1, 4) = 'irw_' AND substr(reward_id, 5) NOT GLOB '*[^0-9a-f]*'),
  due_read_at INTEGER CHECK (due_read_at IS NULL OR typeof(due_read_at) = 'integer'),
  last_read_at INTEGER CHECK (last_read_at IS NULL OR typeof(last_read_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_reward_payout_read_due ON idea_reward_payout_read (due_read_at) WHERE due_read_at IS NOT NULL;
INSERT OR IGNORE INTO idea_reward_payout_read (reward_id, due_read_at)
  SELECT id, transferred_at FROM idea_reward WHERE status = 'transferred';
