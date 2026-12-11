-- The idea_rewards step (issue 919 phase 2, slice R3; docs/spec/IDEAS.md sections 7.3 to 7.6 and 11.1; the owner's Q1 to Q7
-- and ACH rule of 2026-12-04; decision 282; the architect's ruling 92): a room's funded rounds of idea rewards, and each
-- idea's reward, behind `IDEA_REWARDS` and `PAID_TASKS`, in Stripe's test mode only. No route reads or writes them yet.
-- - `idea_round`, one row a round: its funder (the room's owner, a person), the base reward and budget in US cents within
--   the Q6 figures, no Podster fee, the payment method (a card for 1,000 USD or less, ACH Direct Debit over it), what was
--   funded (0 until Podster read a succeeded payment for exactly the budget, then the budget), what Stripe actually
--   charged (`received_minor`, which a refund is bounded by, so an over- or under-payment held for review is refunded as
--   charged; ruling 97), promised and set aside, the close and its refund, and Stripe's object IDs. At most one round is open (`checkout_open` or `funded`) at a time.
-- - `idea_reward`, at most one row an idea: the reward line of section 7.4 (set aside from one round when the idea was sent,
--   given back, ended with the round or on a reopen, or promised at acceptance) and, once promised, its payout record of
--   section 7.5. Its payee is the idea's sender and only ever a person (`per_…`, decision 282): an agent's idea never has a
--   row. The final reward is never lower than the one shown, and its payout state exists only once it's promised.
-- People by ID; Stripe's objects by their IDs (`cs_`, `pi_`, `ch_`, `re_`, `tr_`, `acct_`), which only operators read. Never
-- a name, an email, a URL, a key, card or bank data, or an idea's text. The checks are looser than core's decisions: only
-- core decides a move, and these hold the facts every state needs. No room had a round or a reward before this step
-- (`IDEA_REWARDS` is off everywhere), so nothing needs a backfill. New tables and indexes, so the step runs again safely;
-- forward-only. The room's erasure empties both, the rewards first (`workspace::idea_rewards::ERASED`); a room with an open
-- round, a closed round whose refund is `requested` or `failed`, or a reward not yet final can't be deleted (slice R6,
-- `payments_open`; ruling 97), so only final records are ever erased.
CREATE TABLE IF NOT EXISTS idea_round (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'ird_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  funder_id TEXT NOT NULL CHECK (length(funder_id) BETWEEN 5 AND 128 AND substr(funder_id, 1, 4) = 'per_'),
  base_minor INTEGER NOT NULL CHECK (typeof(base_minor) = 'integer' AND base_minor BETWEEN 500 AND 10000),
  budget_minor INTEGER NOT NULL CHECK (typeof(budget_minor) = 'integer' AND budget_minor BETWEEN 2500 AND 50000),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_minor) = 'integer' AND fee_minor = 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('card', 'us_bank_account')),
  status TEXT NOT NULL CHECK (status IN ('checkout_open', 'funded', 'closed', 'expired', 'needs_review')),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  funded_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(funded_minor) = 'integer' AND funded_minor >= 0),
  committed_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(committed_minor) = 'integer' AND committed_minor >= 0),
  reserved_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(reserved_minor) = 'integer' AND reserved_minor >= 0),
  received_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(received_minor) = 'integer' AND received_minor BETWEEN 0 AND 100000000),
  checkout_session_id TEXT CHECK (checkout_session_id IS NULL OR length(checkout_session_id) BETWEEN 1 AND 255),
  payment_intent_id TEXT CHECK (payment_intent_id IS NULL OR length(payment_intent_id) BETWEEN 1 AND 255),
  charge_id TEXT CHECK (charge_id IS NULL OR length(charge_id) BETWEEN 1 AND 255),
  refund_id TEXT CHECK (refund_id IS NULL OR length(refund_id) BETWEEN 1 AND 255),
  refund_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refund_minor) = 'integer' AND refund_minor >= 0),
  refund_status TEXT CHECK (refund_status IS NULL OR refund_status IN ('requested', 'refunded', 'failed')),
  failure_code TEXT CHECK (failure_code IS NULL
    OR failure_code IN ('checkout_expired', 'payment_failed', 'rewards_off', 'payment_amount_mismatch')),
  close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('owner', 'thirty_days', 'operator_refund')),
  opened_at INTEGER NOT NULL CHECK (typeof(opened_at) = 'integer'),
  funded_at INTEGER CHECK (funded_at IS NULL OR typeof(funded_at) = 'integer'),
  closes_at INTEGER CHECK (closes_at IS NULL OR typeof(closes_at) = 'integer'),
  closed_at INTEGER CHECK (closed_at IS NULL OR typeof(closed_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (base_minor <= budget_minor),
  -- The owner's rule of 2026-12-04: ACH Direct Debit over 1,000 USD, a card at or under it.
  CHECK ((payment_method = 'us_bank_account') = (budget_minor > 100000)),
  -- Funded is the whole budget once Podster read the payment succeeded, and nothing before.
  CHECK (funded_minor IN (0, budget_minor)),
  CHECK ((funded_minor > 0) = (funded_at IS NOT NULL)),
  CHECK ((funded_at IS NULL) = (closes_at IS NULL)),
  CHECK (status <> 'funded' OR funded_minor > 0),
  CHECK (status NOT IN ('checkout_open', 'expired') OR funded_minor = 0),
  -- Nothing is promised or set aside beyond what was funded.
  CHECK (committed_minor + reserved_minor <= funded_minor),
  CHECK (status = 'funded' OR reserved_minor = 0),
  -- A funded round received exactly its budget; a refund never exceeds what Stripe charged.
  CHECK (funded_minor = 0 OR received_minor = funded_minor),
  CHECK (refund_minor <= received_minor),
  CHECK ((refund_status IS NULL) = (refund_minor = 0)),
  CHECK (refund_id IS NULL OR refund_status IS NOT NULL),
  CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CHECK (status NOT IN ('expired', 'needs_review') OR failure_code IS NOT NULL),
  CHECK (status NOT IN ('checkout_open', 'funded') OR failure_code IS NULL)) WITHOUT ROWID;
-- One open round a room at a time (the owner's Q2): the expression is 1 for every open round, so a second is refused.
CREATE UNIQUE INDEX IF NOT EXISTS idea_round_one_open ON idea_round ((status IN ('checkout_open', 'funded')))
  WHERE status IN ('checkout_open', 'funded');
CREATE INDEX IF NOT EXISTS idea_round_by_status ON idea_round (status, closes_at);
CREATE TABLE IF NOT EXISTS idea_reward (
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
    'transfer_outcome_unknown', 'payment_failed_after_funding')),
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
  CHECK (refund_id IS NULL OR refund_status IS NOT NULL)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_reward_by_round ON idea_reward (round_id, line_state);
CREATE INDEX IF NOT EXISTS idea_reward_by_payee ON idea_reward (payee_person_id);
CREATE INDEX IF NOT EXISTS idea_reward_by_status ON idea_reward (status) WHERE status IS NOT NULL;
