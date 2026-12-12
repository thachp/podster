-- Step 124 (issue 919 phase 2, slice R7; docs/spec/IDEAS.md sections 7.5 and 11.10; the owner's Q4 and Q6; rulings 92 and
-- 97): what the room keeps to carry a promised idea reward to its payee, or back to the round's funder, and to hold a
-- round's charge for operators, beside `idea_reward` and `idea_round` (step 120), which keep the facts.
--
-- - `idea_reward_transfer`, one row a reward once an operator confirmed it: the latest transfer attempt's number, which
--   names its Stripe idempotency key (`podster:irw_…:transfer_N`), when that key was first sent, and what came of it. An
--   unknown outcome is repeated under the same key while Stripe keeps it (23 hours), then goes to operators, so a lost
--   answer never makes a second transfer; a refusal is followed by the next number.
-- - `idea_reward_refund`, one row a reward an operator refunds to the funder: the review reason it was held for (put back
--   if Stripe refuses the refund), the amount, the attempt (its key is `podster:irw_…:refund`, then `refund_N` for an
--   operator's retry after Stripe refused one), when that attempt's create was first sent (for the same 23 hours), and
--   when it's read next.
-- - `idea_round_refund_retry`, one row a round whose refund an operator asked for again after Stripe refused it: the
--   attempt, so the retry's key is `podster:ird_…:refund_N`, never the refused one's, which Stripe would answer the same.
-- - `idea_round_hold`, one row a round whose charge Podster read after a Stripe nudge about a dispute or a refund, or at a
--   confirm: why it's held for operators (`dispute`, `refunded_outside_podster`), or nothing, and whether a read is owed.
--
-- Reward and round IDs, attempt numbers, amounts in cents, fixed codes and times only, and one person's ID:
-- `idea_reward_refund.requested_by`, the operator who asked for the refund, kept as `idea_reward.release_confirmed_by` is,
-- as the record of an operator's money command: not removed by a person's erasure, and erased with the room. Never a
-- Stripe object, a URL or an idea's text. The checks are looser than core's decisions: only core decides a move. No room had a promised
-- reward confirmed before this step (`IDEA_REWARDS` is off everywhere), so nothing needs a backfill. A room holding a
-- reward not yet final, a refund under way or failed, or a held charge can't be deleted (`payments_open`), so the room's
-- erasure (`workspace::idea_rewards::ERASED`), which empties these first, only ever drops final records. New tables and
-- indexes, so the step runs again safely; forward-only.
CREATE TABLE IF NOT EXISTS idea_reward_transfer (
  reward_id TEXT PRIMARY KEY CHECK (length(reward_id) = 36 AND substr(reward_id, 1, 4) = 'irw_' AND substr(reward_id, 5) NOT GLOB '*[^0-9a-f]*'),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  first_called_at INTEGER NOT NULL CHECK (typeof(first_called_at) = 'integer'),
  outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'created', 'failed')),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS idea_reward_refund (
  reward_id TEXT PRIMARY KEY CHECK (length(reward_id) = 36 AND substr(reward_id, 1, 4) = 'irw_' AND substr(reward_id, 5) NOT GLOB '*[^0-9a-f]*'),
  review_reason TEXT NOT NULL CHECK (review_reason IN ('payee_not_ready_sixty_days', 'payee_not_ready', 'transfer_outcome_unknown',
    'payment_failed_after_funding')),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor BETWEEN 500 AND 10000),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 5 AND 128 AND substr(requested_by, 1, 4) = 'per_'),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  first_called_at INTEGER CHECK (first_called_at IS NULL OR typeof(first_called_at) = 'integer'),
  due_read_at INTEGER CHECK (due_read_at IS NULL OR typeof(due_read_at) = 'integer'),
  read_failures INTEGER NOT NULL DEFAULT 0 CHECK (typeof(read_failures) = 'integer' AND read_failures >= 0)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_reward_refund_due ON idea_reward_refund (due_read_at) WHERE due_read_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS idea_round_refund_retry (
  round_id TEXT PRIMARY KEY CHECK (length(round_id) = 36 AND substr(round_id, 1, 4) = 'ird_' AND substr(round_id, 5) NOT GLOB '*[^0-9a-f]*'),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 2),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS idea_round_hold (
  round_id TEXT PRIMARY KEY CHECK (length(round_id) = 36 AND substr(round_id, 1, 4) = 'ird_' AND substr(round_id, 5) NOT GLOB '*[^0-9a-f]*'),
  reason TEXT CHECK (reason IS NULL OR reason IN ('dispute', 'refunded_outside_podster')),
  read_owed INTEGER NOT NULL DEFAULT 0 CHECK (read_owed IN (0, 1)),
  read_at INTEGER CHECK (read_at IS NULL OR typeof(read_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_round_hold_held ON idea_round_hold (reason) WHERE reason IS NOT NULL;
