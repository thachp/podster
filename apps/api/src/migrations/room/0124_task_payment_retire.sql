-- Step 124 (issue 846, P7 decision 7's follow-up; docs/spec/PAID-TASKS.md section 3.6): a task whose payment record was
-- refunded before acceptance can carry on unpaid or take a new budget. `removeTaskBudget` then sets that record aside from
-- its task (`retired_at`, the time it was set aside) instead of deleting it, so the record, its Stripe IDs, its refund and
-- earlier-attempt rows, its ledger reservation and the payee's paid-work row all keep naming the same ID, and a new budget
-- is a new record with a new ID: no Stripe idempotency key, refund or ledger close is ever shared between two fundings.
--
-- Only a `refunded` record whose refund's watch is over is set aside (`podster_core::payments::decide_remove`), so nothing
-- reads it again on a schedule. `task_id` was `UNIQUE`, which SQLite can't drop in place, so `task_payment` is rebuilt as
-- step 119 rebuilt `hostname_request`: every column, row and check kept, `task_id` still references the task, and one
-- record the task carries (`retired_at IS NULL`) per task is kept by a partial unique index instead. The references to
-- `task_payment` (steps 97 to 112's side tables) are deferred to the end of the room's migration transaction and checked
-- there. Every existing record keeps `retired_at` null, so each task carries exactly the record it carried. Run again (a
-- test that rewinds a room past it), it keeps every row and check but `retired_at` comes back null, and the unique index
-- refuses the step, keeping nothing, if that leaves a task carrying two records; a room never runs a step twice otherwise.
-- The room's erasure empties `task_payment` as before. Forward-only.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE task_payment_copy AS SELECT id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id, payment_intent_id, charge_id, transfer_id, payee_account_id, funded_at, release_approved_by, release_approved_at, release_confirmed_by, release_confirmed_at, transferred_at, payout_status, refund_status, dispute_status, review_reason, due_read_at, last_read_at, created_at, updated_at FROM task_payment;
DROP TABLE task_payment;
CREATE TABLE task_payment (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'pay_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  task_id TEXT NOT NULL REFERENCES task (id),
  payer_person_id TEXT NOT NULL CHECK (length(payer_person_id) BETWEEN 1 AND 128),
  payee_person_id TEXT CHECK (payee_person_id IS NULL OR (length(payee_person_id) BETWEEN 1 AND 128 AND payee_person_id <> payer_person_id)),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_minor) = 'integer' AND fee_minor = 0),
  status TEXT NOT NULL CHECK (status IN ('budgeted', 'checkout_open', 'funded', 'release_approved', 'release_confirmed',
    'transferred', 'paid_out', 'refund_pending', 'refunded', 'disputed', 'transfer_failed', 'needs_review')),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  checkout_session_id TEXT CHECK (checkout_session_id IS NULL OR length(checkout_session_id) BETWEEN 1 AND 255),
  payment_intent_id TEXT CHECK (payment_intent_id IS NULL OR length(payment_intent_id) BETWEEN 1 AND 255),
  charge_id TEXT CHECK (charge_id IS NULL OR length(charge_id) BETWEEN 1 AND 255),
  transfer_id TEXT CHECK (transfer_id IS NULL OR length(transfer_id) BETWEEN 1 AND 255),
  payee_account_id TEXT CHECK (payee_account_id IS NULL OR length(payee_account_id) BETWEEN 1 AND 255),
  funded_at INTEGER CHECK (funded_at IS NULL OR typeof(funded_at) = 'integer'),
  release_approved_by TEXT CHECK (release_approved_by IS NULL OR length(release_approved_by) BETWEEN 1 AND 128),
  release_approved_at INTEGER CHECK (release_approved_at IS NULL OR typeof(release_approved_at) = 'integer'),
  release_confirmed_by TEXT CHECK (release_confirmed_by IS NULL OR length(release_confirmed_by) BETWEEN 1 AND 128),
  release_confirmed_at INTEGER CHECK (release_confirmed_at IS NULL OR typeof(release_confirmed_at) = 'integer'),
  transferred_at INTEGER CHECK (transferred_at IS NULL OR typeof(transferred_at) = 'integer'),
  payout_status TEXT CHECK (payout_status IS NULL OR payout_status IN ('pending', 'in_transit', 'paid', 'failed', 'canceled')),
  refund_status TEXT CHECK (refund_status IS NULL OR refund_status IN ('pending', 'succeeded', 'failed', 'canceled')),
  dispute_status TEXT CHECK (dispute_status IS NULL OR dispute_status IN ('open', 'won', 'lost')),
  review_reason TEXT CHECK (review_reason IS NULL OR (length(review_reason) BETWEEN 1 AND 64 AND review_reason NOT GLOB '*[^a-z_]*')),
  due_read_at INTEGER CHECK (due_read_at IS NULL OR typeof(due_read_at) = 'integer'),
  last_read_at INTEGER CHECK (last_read_at IS NULL OR typeof(last_read_at) = 'integer'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  retired_at INTEGER CHECK (retired_at IS NULL OR typeof(retired_at) = 'integer'),
  CHECK (status NOT IN ('budgeted', 'checkout_open') OR funded_at IS NULL),
  CHECK (status NOT IN ('funded', 'release_approved', 'release_confirmed', 'transferred', 'paid_out', 'refund_pending',
    'refunded', 'disputed', 'transfer_failed') OR (funded_at IS NOT NULL AND payee_person_id IS NOT NULL)),
  CHECK ((release_approved_by IS NULL) = (release_approved_at IS NULL)),
  CHECK ((release_confirmed_by IS NULL) = (release_confirmed_at IS NULL)),
  CHECK (status NOT IN ('release_approved', 'release_confirmed', 'transferred', 'paid_out', 'transfer_failed')
    OR release_approved_at IS NOT NULL),
  CHECK (status NOT IN ('release_confirmed', 'transferred', 'paid_out', 'transfer_failed') OR release_confirmed_at IS NOT NULL),
  CHECK (status NOT IN ('transferred', 'paid_out') OR transferred_at IS NOT NULL),
  CHECK (status <> 'needs_review' OR funded_at IS NOT NULL),
  CHECK ((status = 'needs_review') = (review_reason IS NOT NULL)));
INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id, payment_intent_id, charge_id, transfer_id, payee_account_id, funded_at, release_approved_by, release_approved_at, release_confirmed_by, release_confirmed_at, transferred_at, payout_status, refund_status, dispute_status, review_reason, due_read_at, last_read_at, created_at, updated_at, retired_at)
  SELECT id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id, payment_intent_id, charge_id, transfer_id, payee_account_id, funded_at, release_approved_by, release_approved_at, release_confirmed_by, release_confirmed_at, transferred_at, payout_status, refund_status, dispute_status, review_reason, due_read_at, last_read_at, created_at, updated_at, NULL FROM task_payment_copy;
DROP TABLE task_payment_copy;
CREATE UNIQUE INDEX task_payment_carried ON task_payment (task_id) WHERE retired_at IS NULL;
CREATE INDEX task_payment_task ON task_payment (task_id);
CREATE INDEX task_payment_status ON task_payment (status, updated_at);
CREATE INDEX task_payment_due ON task_payment (due_read_at) WHERE due_read_at IS NOT NULL;
