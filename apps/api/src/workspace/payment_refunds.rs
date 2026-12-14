//! Cancellation, refunds and the room's sweeps (issue 846, docs/spec/PAID-TASKS.md sections 2.3 and 2.4, and the owner's
//! answer to question 8; slice P7).
//!
//! **The refund route** (`refundTaskPayment`): people only (`person_only`) and the test-key guard (`payments_off`). It keeps
//! working while `PAID_TASKS` is off, in an archived room, and whatever the room's visibility: it only gives money back.
//! `podster_policy::payments::may_refund` says the payer or an operator in the room, and
//! `podster_core::payment_refunds::decide_refund` the rest. The command commits `refund_pending` and the refund's attempt
//! (`task_payment_refund`, step 99) in one transaction; then the call is made under the attempt's idempotency key, and what
//! came of it is committed. The refund is read back from Stripe on the room's alarm, and only a read that says `succeeded`
//! makes the record `refunded`, which closes its place in the pilot's ledger once.
//!
//! **What tasks do to the money** ([`after_task_change`], [`on_departure`]): a cancel before acceptance starts a full refund
//! in the cancel's own transaction; after acceptance, a cancel, a material change of the instructions, the payee giving the
//! task back, and the payee or the payer leaving the room each send a `funded` record to `needs_review`. The payee's
//! decline after funding is their way out (ruling 48): the record goes to `needs_review`, and the payer or an operator
//! refunds it. A record whose Checkout is still open is read again at once, and money that comes in for a task no longer
//! offered to its payee goes to `needs_review` (`task_moved_before_funding`), never `funded`.
//!
//! **The sweeps** run on the room's alarm, beside the reads ([`sweep_pass`]): an offer still not accepted 7 days after
//! funding is refunded; a submission no one reviewed in 14 days, and anything else still funded 30 days after funding, go
//! to `needs_review`. No sweep releases money.
//!
//! **Never while a transfer may exist** (PR 956's review): a refund, a sweep's refund and a call already committed are each
//! refused or sent to review while the record's transfer attempt is unknown or made. While `STRIPE_API_KEY` isn't a test
//! key nothing is called or swept, and owed ledger closes wait, which fails closed.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, a URL, a key or anything Stripe answered.
use super::payment_release::{in_transaction, transfer_of};
use super::payments::{
    event, index, load, load_by_id, now, owe_ledger_close, readable_task, record_json, refused,
    status_of, version_of,
};
use super::*;
use crate::stripe::{Failure, Stripe};
use podster_core::payment_refunds::{
    auto_refund_allowed, decide_refund, next_sweep_at, observe_refund, on_dispute, on_task_change,
    refund_call, refund_outcome, refund_step, sweep, CallMove, ChangeEffect, DisputeMove,
    RefundCause, RefundFacts, RefundOutcome, RefundRead, RefundStage, SweepFacts, SweepMove,
    TaskChange, REVIEW_OFFER_EXPIRED, REVIEW_REFUND_FAILED, REVIEW_TASK_MOVED,
};
use podster_core::payments::{PaymentRefusal, Status};
use podster_core::stripe_nudges::READ_RETRY_MS;
use podster_egress::stripe::{self as policy, Answer, ReadKind, RefundAnswer};

/// The actor of what Podster itself does: a sweep, a read.
const PODSTER: &str = "podster";
const REFUND_REQUESTED: &str = "payment.refund_requested";
const REFUNDED: &str = "payment.refunded";
const DISPUTED: &str = "payment.disputed";
/// The most refund calls one pass makes, as the reads are capped.
const MAX_CALLS_PER_PASS: i64 = 5;
/// The most records one sweep pass looks at.
const MAX_SWEPT_PER_PASS: i64 = 50;

/// Where the record's refund stands, from its attempt row.
pub(super) fn refund_of(sql: &SqlStorage, payment: &str) -> R<RefundStage> {
    let found = rows(
        sql,
        "SELECT attempt, outcome FROM task_payment_refund WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    Ok(match found.first() {
        None => RefundStage::None,
        Some(row) if row["outcome"].as_str() == Some("failed") => RefundStage::Failed {
            attempt: int(&row["attempt"]),
        },
        Some(_) => RefundStage::Open,
    })
}

fn dispute_open(row: &Value) -> bool {
    row["dispute_status"].as_str() == Some("open")
}

/// Whether a dispute on the record's charge is recorded lost (slice P8c): no full refund then, only the remainder's.
fn dispute_lost(row: &Value) -> bool {
    row["dispute_status"].as_str() == Some("lost")
}

/// Sends a record to `needs_review` with `reason`, or with `transfer_outcome_unknown` once a transfer may exist, and tells
/// the payer by an ID-only event.
fn send_to_review(
    sql: &SqlStorage,
    row: &Value,
    reason: &'static str,
    actor: &str,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    // The reason asked for is kept as the cause when a transfer that may exist makes it `transfer_outcome_unknown` (P8).
    let reason = super::payment_operator::review_reason_kept(sql, &id, reason, now)?;
    exec(
        sql,
        "UPDATE task_payment SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![reason.into(), now.into(), id.as_str().into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(
        sql,
        super::payment_operator::needs_review_event(row),
        actor,
        &payer,
        &task,
        Some(&payer),
        now,
    )
}

/// Commits a refund's attempt: the record `refund_pending`, the attempt due a call now, and an ID-only event. The call
/// itself is [`Workspace::refund_calls`]'s, after this transaction.
fn start_refund(
    sql: &SqlStorage,
    row: &Value,
    cause: RefundCause,
    by: &str,
    attempt: i64,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    // The record leaves review, if it was in it, so the cause kept beside its reason goes too (slice P8).
    super::payment_operator::clear_cause(sql, &id)?;
    exec(
        sql,
        "UPDATE task_payment SET status = 'refund_pending', refund_status = 'pending', review_reason = NULL, version = version + 1,
           updated_at = ? WHERE id = ?",
        vec![now.into(), id.as_str().into()],
    )?;
    // The attempt this one replaces is kept, with its refund's ID if Stripe made one, so no refund is forgotten.
    exec(
        sql,
        "INSERT OR IGNORE INTO task_payment_refund_earlier (payment_id, attempt, cause, requested_by, outcome, refund_id, ended_at)
           SELECT payment_id, attempt, cause, requested_by, outcome, refund_id, ? FROM task_payment_refund WHERE payment_id = ?",
        vec![now.into(), id.as_str().into()],
    )?;
    exec(
        sql,
        "INSERT OR REPLACE INTO task_payment_refund (payment_id, cause, requested_by, requested_at, attempt, first_called_at,
           next_call_at, outcome, refund_id, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, 'unknown', NULL, ?)",
        vec![
            id.as_str().into(),
            cause.name().into(),
            by.into(),
            now.into(),
            attempt.into(),
            now.into(),
            now.into(),
        ],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(sql, REFUND_REQUESTED, by, &payer, &task, Some(&payer), now)
}

/// Starts Podster's own refund of a `funded` record, if nothing holds it; otherwise sends it to review with `fallback`,
/// so the record never waits on a refund that can't start.
fn auto_refund(
    sql: &SqlStorage,
    row: &Value,
    cause: RefundCause,
    by: &str,
    fallback: &'static str,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    if auto_refund_allowed(
        status_of(row)?,
        transfer_of(sql, &id)?,
        dispute_open(row),
        dispute_lost(row),
        refund_of(sql, &id)?,
    ) {
        start_refund(sql, row, cause, by, 1, now)
    } else {
        send_to_review(sql, row, fallback, by, now)
    }
}

/// Applies what a task change does to the task's payment record, in the task command's or the departure's transaction.
fn apply_change(
    sql: &SqlStorage,
    row: &Value,
    accepted: bool,
    change: TaskChange,
    actor: &str,
    now: i64,
) -> R<()> {
    match on_task_change(status_of(row)?, accepted, change) {
        ChangeEffect::Nothing => Ok(()),
        ChangeEffect::Refund => auto_refund(
            sql,
            row,
            RefundCause::Canceled,
            actor,
            REVIEW_TASK_MOVED,
            now,
        ),
        ChangeEffect::Review(reason) => send_to_review(sql, row, reason, actor, now),
        // The next alarm reads it; a read that finds the money in for a task that moved holds it for review.
        ChangeEffect::ReadNow => exec(
            sql,
            "UPDATE task_payment SET due_read_at = MIN(COALESCE(due_read_at, ?), ?) WHERE id = ?",
            vec![
                now.into(),
                now.into(),
                row["id"].as_str().unwrap_or_default().into(),
            ],
        ),
    }
}

/// What a task command does to its payment record, in the command's transaction: a cancel, a material change of an
/// accepted task (back to `offered`), or the payee giving it back. `before` and `after` are the task either side.
pub(super) fn after_task_change(
    sql: &SqlStorage,
    before: &Task,
    after: &Task,
    verb: &str,
    actor: &str,
    now: i64,
) -> R<()> {
    if verb == "accept" {
        return record_acceptance(sql, &before.id, now);
    }
    let change = match verb {
        "cancel" => TaskChange::Canceled,
        "decline" => TaskChange::Declined,
        "release" => TaskChange::Released,
        "update"
            if before.status == TaskStatus::Accepted && after.status == TaskStatus::Offered =>
        {
            TaskChange::MaterialChange
        }
        _ => return Ok(()),
    };
    let Some(row) = load(sql, &before.id)? else {
        return Ok(());
    };
    let accepted = matches!(
        before.status,
        TaskStatus::Accepted | TaskStatus::Submitted | TaskStatus::Completed
    ) || ever_accepted(sql, row["id"].as_str().unwrap_or_default())?;
    apply_change(sql, &row, accepted, change, actor, now)
}

/// Records, in `accept_task`'s transaction, that a funded task was accepted: once, and never cleared, so "before
/// acceptance" is decided from this fact rather than the task's state now (PR 966's review). A task with no record keeps
/// nothing.
fn record_acceptance(sql: &SqlStorage, task_id: &str, now: i64) -> R<()> {
    let Some(row) = load(sql, task_id)? else {
        return Ok(());
    };
    exec(
        sql,
        "INSERT OR IGNORE INTO task_payment_acceptance (payment_id, accepted_at) VALUES (?, ?)",
        vec![row["id"].as_str().unwrap_or_default().into(), now.into()],
    )
}

/// Whether the room recorded the task accepted under this record's funding, at any time.
pub(super) fn ever_accepted(sql: &SqlStorage, payment: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM task_payment_acceptance WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .is_empty())
}

/// A person leaving the room (or being removed), in the departure's transaction: every record that isn't final and names
/// them as its locked payee or its payer, or, for an agent, is locked to that agent's work (slice P5b). Runs before the
/// departure rules move the tasks, so "accepted" is as it was.
pub(super) fn on_departure(sql: &SqlStorage, principal: &str, actor: &str, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT p.id, t.status AS task_status FROM task_payment p JOIN task t ON t.id = p.task_id
           WHERE p.status NOT IN ('paid_out', 'refunded') AND (p.payee_person_id = ? OR p.payer_person_id = ?
             OR p.id IN (SELECT payment_id FROM task_payment_agent WHERE agent_id = ?))",
        vec![principal.into(), principal.into(), principal.into()],
    )?;
    for found in found {
        let Some(row) = load_by_id(sql, found["id"].as_str().unwrap_or_default())? else {
            continue;
        };
        let accepted = matches!(
            found["task_status"].as_str(),
            Some("accepted" | "submitted" | "completed")
        ) || ever_accepted(sql, found["id"].as_str().unwrap_or_default())?;
        let change = if row["payee_person_id"].as_str() == Some(principal)
            || super::payment_agents::locked_agent(&row) == Some(principal)
        {
            TaskChange::PayeeLeft
        } else {
            TaskChange::PayerLeft
        };
        apply_change(sql, &row, accepted, change, actor, now)?;
    }
    // An agent leaving: the room forgets who controlled it (PR 985's review).
    super::payment_agents::on_departure(sql, principal, now)
}

/// Whether the task is still offered to the record's locked payee, or to the agent locked with them (slice P5b): only then
/// does money that came in fund it.
pub(super) fn offered_to_payee(sql: &SqlStorage, row: &Value) -> R<bool> {
    let task = load_task(sql, row["task_id"].as_str().unwrap_or_default())?;
    let assignee = super::payment_agents::locked_agent(row).or(row["payee_person_id"].as_str());
    Ok(task.is_some_and(|task| {
        task.status == TaskStatus::Offered
            && task.assignee.is_some()
            && task.assignee.as_deref() == assignee
    }))
}

/// What a read of the record's refund said, for a `refund_pending` record, in the read's transaction: `refunded` on
/// `succeeded`, closing the ledger's reservation once; `needs_review` on `failed` or `canceled`; otherwise still pending.
/// `whole` says whether the same read shows the payer whole: always for a full refund, and for a remainder's refund (slice
/// P8c) only when the charge's lost disputes and settled refunds cover it. A remainder's refund that succeeded while the
/// read doesn't show that yet stays pending, and is read again.
pub(super) fn settle_refund_read(
    sql: &SqlStorage,
    row: &Value,
    stripe_status: Option<&str>,
    whole: bool,
) -> R<()> {
    if status_of(row)? != Status::RefundPending {
        // A refund read for a record already refunded, or held for an overdue refund (slice P8).
        return super::payment_operator::refund_later(sql, row, stripe_status, whole);
    }
    let id = text(&row["id"]).unwrap_or_default();
    let now = now();
    match observe_refund(stripe_status) {
        RefundRead::Pending => Ok(()),
        RefundRead::Refunded if !whole => {
            log(&id, "remainder_not_whole");
            Ok(())
        }
        RefundRead::Refunded => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'refunded', refund_status = 'succeeded', version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'refund_pending'",
                vec![now.into(), id.as_str().into()],
            )?;
            let payer = text(&row["payer_person_id"]).unwrap_or_default();
            let task = text(&row["task_id"]).unwrap_or_default();
            event(sql, REFUNDED, PODSTER, &payer, &task, Some(&payer), now)?;
            // Its refund is still read for a while, since one can fail after it succeeded (slice P8).
            super::payment_operator::watch_refund(sql, &id, now)?;
            // Refunded, and the record's place under the pilot's limits closes, once.
            owe_ledger_close(sql, &id, now)
        }
        RefundRead::Failed => {
            exec(
                sql,
                "UPDATE task_payment SET refund_status = ? WHERE id = ?",
                vec![
                    if stripe_status == Some("canceled") {
                        "canceled"
                    } else {
                        "failed"
                    }
                    .into(),
                    id.as_str().into(),
                ],
            )?;
            exec(
                sql,
                "UPDATE task_payment_refund SET outcome = 'failed', next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![now.into(), id.as_str().into()],
            )?;
            send_to_review(sql, row, REVIEW_REFUND_FAILED, PODSTER, now)
        }
    }
}

/// What a read that found the record's charge disputed does, in the read's transaction: before release the record becomes
/// `disputed`, which holds any release; otherwise the dispute is only recorded. Nothing is ever reversed.
pub(super) fn settle_dispute(sql: &SqlStorage, row: &Value) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    let now = now();
    let held = match on_dispute(status_of(row)?, row["dispute_status"].is_string()) {
        DisputeMove::Nothing => return Ok(()),
        DisputeMove::Hold => true,
        DisputeMove::Record => false,
    };
    exec(
        sql,
        "UPDATE task_payment SET dispute_status = 'open', status = CASE WHEN ? = 1 THEN 'disputed' ELSE status END,
           version = version + 1, updated_at = ? WHERE id = ?",
        vec![i64::from(held).into(), now.into(), id.as_str().into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(sql, DISPUTED, PODSTER, &payer, &task, Some(&payer), now)
}

/// The records a sweep looks at: funded ones, with their task's state and its latest submission's time.
fn sweepable(sql: &SqlStorage) -> R<Vec<(Value, SweepFacts)>> {
    // An operator's resume (slice P8) restarts the clocks: each deadline counts from the latest resume, if later.
    let found = rows(
        sql,
        "SELECT p.id, max(p.funded_at, COALESCE((SELECT max(r.at) FROM task_payment_resume r WHERE r.payment_id = p.id), 0)) AS funded_at,
           t.status AS task_status,
           max((SELECT max(s.created_at) FROM submission s WHERE s.task_id = p.task_id),
             COALESCE((SELECT max(r.at) FROM task_payment_resume r WHERE r.payment_id = p.id), 0)) AS submitted_at,
           EXISTS (SELECT 1 FROM task_payment_acceptance a WHERE a.payment_id = p.id) AS ever_accepted
           FROM task_payment p JOIN task t ON t.id = p.task_id WHERE p.status = 'funded' ORDER BY p.funded_at, p.id LIMIT ?",
        vec![MAX_SWEPT_PER_PASS.into()],
    )?;
    Ok(found
        .into_iter()
        .filter_map(|row| {
            let facts = SweepFacts {
                status: Status::Funded,
                funded_at: row["funded_at"].as_i64(),
                task_status: row["task_status"]
                    .as_str()
                    .and_then(TaskStatus::from_name)?,
                ever_accepted: int(&row["ever_accepted"]) != 0,
                submitted_at: row["submitted_at"].as_i64(),
            };
            Some((row, facts))
        })
        .collect())
}

/// The sweeps, in one transaction: each funded record past a deadline at `at` is refunded or sent to review, as of `now`.
/// Never released.
fn sweep_pass(sql: &SqlStorage, at: i64, now: i64) -> R<()> {
    for (found, facts) in sweepable(sql)? {
        let moved = sweep(&facts, at);
        if moved == SweepMove::Nothing {
            continue;
        }
        let Some(row) = load_by_id(sql, found["id"].as_str().unwrap_or_default())? else {
            continue;
        };
        match moved {
            SweepMove::Nothing => {}
            SweepMove::Refund => auto_refund(
                sql,
                &row,
                RefundCause::OfferExpired,
                PODSTER,
                REVIEW_OFFER_EXPIRED,
                now,
            )?,
            SweepMove::Review(reason) => send_to_review(sql, &row, reason, PODSTER, now)?,
        }
        log(found["id"].as_str().unwrap_or_default(), "swept");
    }
    Ok(())
}

/// When the next refund call or sweep is due, for the alarm.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    let call = rows(
        sql,
        "SELECT min(next_call_at) AS due FROM task_payment_refund WHERE outcome = 'unknown' AND next_call_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|r| r["due"].as_i64());
    let swept = sweepable(sql)?
        .iter()
        .filter_map(|(_, facts)| next_sweep_at(facts))
        .min();
    Ok([call, swept].into_iter().flatten().min())
}

/// The sweeps' clock. Test builds only: a room holding `test_payment_now` sweeps as if it were then.
fn sweep_now(sql: &SqlStorage) -> R<i64> {
    #[cfg(feature = "failpoints")]
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_payment_now'",
        vec![],
    )?
    .is_empty()
    {
        if let Some(at) = rows(sql, "SELECT at FROM test_payment_now", vec![])?
            .first()
            .and_then(|r| r["at"].as_i64())
        {
            return Ok(at);
        }
    }
    let _ = sql;
    Ok(now())
}

/// `refundTaskPayment`'s checks and commit, in the command's transaction.
fn request_refund(
    sql: &SqlStorage,
    caller: &Caller,
    operator: bool,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let task = readable_task(sql, caller, task_id)?;
    let row = load(sql, task_id)?.ok_or_else(|| refused(PaymentRefusal::NotFound))?;
    let payer = row["payer_person_id"].as_str().unwrap_or_default();
    if !podster_policy::payments::may_refund(caller, payer, operator) {
        return Err(ApiError::not_allowed());
    }
    // Only someone who may refund the record is told about the body's fields.
    only_keys(body, crate::closed_bodies::REFUND_TASK_PAYMENT)?;
    let version = version_of(body)?;
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let attempt = decide_refund(&RefundFacts {
        status: status_of(&row)?,
        version: int(&row["version"]),
        expected_version: version,
        payer,
        caller: &caller.id,
        operator,
        task_status: task.status,
        ever_accepted: ever_accepted(sql, &id)?,
        review_reason: row["review_reason"].as_str(),
        dispute_open: dispute_open(&row),
        dispute_lost: dispute_lost(&row),
        release_confirmed: row["release_confirmed_at"].is_i64(),
        transfer: transfer_of(sql, &id)?,
        refund: refund_of(sql, &id)?,
    })
    .map_err(refused)?;
    let cause = if caller.id == payer {
        RefundCause::Payer
    } else {
        RefundCause::Operator
    };
    start_refund(sql, &row, cause, &caller.id, attempt, now)?;
    let row = load_by_id(sql, &id)?.ok_or_else(|| ApiError::internal("a refund not kept"))?;
    Ok(record_json(&row))
}

/// An operator's refund from the queue (slice P8), in its transaction: the same rules as an operator's in the room, by
/// `decide_refund`, for an operator who reaches the record through the queue rather than as a participant.
pub(super) fn operator_refund(
    sql: &SqlStorage,
    row: &Value,
    operator: &str,
    version: i64,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let task = load_task(sql, row["task_id"].as_str().unwrap_or_default())?
        .ok_or_else(ApiError::not_found)?;
    let payer = row["payer_person_id"].as_str().unwrap_or_default();
    let attempt = decide_refund(&RefundFacts {
        status: status_of(row)?,
        version: int(&row["version"]),
        expected_version: version,
        payer,
        caller: operator,
        operator: true,
        task_status: task.status,
        ever_accepted: ever_accepted(sql, &id)?,
        review_reason: row["review_reason"].as_str(),
        dispute_open: dispute_open(row),
        dispute_lost: dispute_lost(row),
        release_confirmed: row["release_confirmed_at"].is_i64(),
        transfer: transfer_of(sql, &id)?,
        refund: refund_of(sql, &id)?,
    })
    .map_err(refused)?;
    let cause = if operator == payer {
        RefundCause::Payer
    } else {
        RefundCause::Operator
    };
    start_refund(sql, row, cause, operator, attempt, now)
}

/// Slice P8b: an operator's refund of a `transfer_failed` record, by P7's rules, as
/// `podster_core::payment_close::decide_failed_transfer_refund` decides from the room's rows. Answers the attempt to make.
/// The caller lists Stripe's transfers for the record between this check and [`start_failed_transfer_refund`].
pub(super) fn decide_failed_transfer(
    sql: &SqlStorage,
    row: &Value,
    operator: &str,
    version: i64,
    now: i64,
) -> R<i64> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let task = load_task(sql, row["task_id"].as_str().unwrap_or_default())?
        .ok_or_else(ApiError::not_found)?;
    let facts = RefundFacts {
        status: status_of(row)?,
        version: int(&row["version"]),
        expected_version: version,
        payer: row["payer_person_id"].as_str().unwrap_or_default(),
        caller: operator,
        operator: true,
        task_status: task.status,
        ever_accepted: ever_accepted(sql, &id)?,
        review_reason: row["review_reason"].as_str(),
        dispute_open: dispute_open(row),
        dispute_lost: dispute_lost(row),
        release_confirmed: row["release_confirmed_at"].is_i64(),
        transfer: transfer_of(sql, &id)?,
        refund: refund_of(sql, &id)?,
    };
    let last_called = super::payment_operator::last_called(sql, &id)?;
    podster_core::payment_close::decide_failed_transfer_refund(&facts, last_called, now)
        .map_err(refused)
}

/// Starts the refund [`decide_failed_transfer`] allows, the rows checked again, in the caller's transaction. The call is
/// [`Workspace::refund_calls`]'s, after it, as any refund's is.
pub(super) fn start_failed_transfer_refund(
    sql: &SqlStorage,
    row: &Value,
    operator: &str,
    version: i64,
    now: i64,
) -> R<()> {
    let attempt = decide_failed_transfer(sql, row, operator, version, now)?;
    start_refund(sql, row, RefundCause::Operator, operator, attempt, now)
}

/// Slice P8c: starts an operator's refund of what a partly lost dispute left the payer short, in the caller's transaction,
/// as `start_refund` starts any operator's refund, with what Stripe showed and the remainder asked for kept beside the
/// attempt (`task_payment_remainder`). The call is [`Workspace::refund_calls`]'s, after it, and asks for that amount only.
pub(super) fn start_remainder_refund(
    sql: &SqlStorage,
    row: &Value,
    operator: &str,
    attempt: i64,
    left: &podster_core::payment_remainder::Remainder,
    now: i64,
) -> R<()> {
    start_refund(sql, row, RefundCause::Operator, operator, attempt, now)?;
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    exec(
        sql,
        "INSERT INTO task_payment_remainder (payment_id, attempt, operator_id, charge_minor, lost_minor, refunded_minor,
           amount_minor, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            id.as_str().into(),
            attempt.into(),
            operator.into(),
            left.charge.into(),
            left.lost.into(),
            left.refunded.into(),
            left.amount.into(),
            now.into(),
        ],
    )
}

/// Commits a refund call before it's made: the attempt's first call, and its next try should this one never answer.
/// Answers whether to call, having sent the record to review, or let the attempt go, when not.
fn begin_call(sql: &SqlStorage, payment: &str, attempt: i64, now: i64) -> R<CallMove> {
    let Some(row) = load_by_id(sql, payment)? else {
        return Ok(CallMove::Skip);
    };
    let found = rows(
        sql,
        "SELECT attempt, first_called_at, outcome FROM task_payment_refund WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    let Some(refund) = found.first() else {
        return Ok(CallMove::Skip);
    };
    if int(&refund["attempt"]) != attempt || refund["outcome"].as_str() != Some("unknown") {
        return Ok(CallMove::Skip);
    }
    let first = refund["first_called_at"].as_i64();
    let made = refund_call(status_of(&row)?, transfer_of(sql, payment)?, first, now);
    match made {
        CallMove::Call => exec(
            sql,
            "UPDATE task_payment_refund SET first_called_at = COALESCE(first_called_at, ?), next_call_at = ?, updated_at = ?
               WHERE payment_id = ?",
            vec![now.into(), (now + READ_RETRY_MS).into(), now.into(), payment.into()],
        )?,
        CallMove::Skip => exec(
            sql,
            "UPDATE task_payment_refund SET next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
            vec![now.into(), payment.into()],
        )?,
        CallMove::Review(reason) => {
            exec(
                sql,
                "UPDATE task_payment_refund SET next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![now.into(), payment.into()],
            )?;
            send_to_review(sql, &row, reason, PODSTER, now)?;
        }
    }
    Ok(made)
}

/// Slice P8c, PR 990's security review: a remainder's refund attempt, the charge read again just before its call. Answers
/// whether to go on to the call; otherwise the attempt is let go (no call, nothing made, `needs_review` for `refund_failed`)
/// or, for one whose key was sent before, held (no replay, `needs_review` for `refund_outcome_unknown`).
fn guard_remainder_call(
    sql: &SqlStorage,
    payment: &str,
    attempt: i64,
    seen_refunded: i64,
    now: i64,
) -> R<podster_core::payment_remainder::RemainderCall> {
    use podster_core::payment_remainder::{remainder_call, RemainderCall};
    let found = rows(
        sql,
        "SELECT r.first_called_at, r.outcome, m.refunded_minor FROM task_payment_refund r
           JOIN task_payment_remainder m ON m.payment_id = r.payment_id AND m.attempt = r.attempt
           WHERE r.payment_id = ? AND r.attempt = ?",
        vec![payment.into(), attempt.into()],
    )?;
    let (Some(found), Some(row)) = (found.first(), load_by_id(sql, payment)?) else {
        return Ok(RemainderCall::Proceed);
    };
    if found["outcome"].as_str() != Some("unknown") || status_of(&row)? != Status::RefundPending {
        // `begin_call` lets it go.
        return Ok(RemainderCall::Proceed);
    }
    let made = remainder_call(
        int(&found["refunded_minor"]),
        seen_refunded,
        found["first_called_at"].is_i64(),
    );
    match made {
        RemainderCall::Proceed => {}
        RemainderCall::Drop => {
            exec(
                sql,
                "UPDATE task_payment_refund SET outcome = 'failed', next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![now.into(), payment.into()],
            )?;
            exec(
                sql,
                "UPDATE task_payment SET refund_status = 'failed' WHERE id = ?",
                vec![payment.into()],
            )?;
            send_to_review(sql, &row, REVIEW_REFUND_FAILED, PODSTER, now)?;
        }
        RemainderCall::Review => {
            exec(
                sql,
                "UPDATE task_payment_refund SET next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![now.into(), payment.into()],
            )?;
            send_to_review(
                sql,
                &row,
                podster_core::payment_refunds::REVIEW_REFUND_UNKNOWN,
                PODSTER,
                now,
            )?;
        }
    }
    Ok(made)
}

/// Commits what a refund call came to. A refund that was made is always recorded, and read back next; a definite refusal
/// sends a record still `refund_pending` to review; an unknown outcome is tried again under the same key.
fn finish_call(
    sql: &SqlStorage,
    payment: &str,
    attempt: i64,
    outcome: RefundOutcome,
    refund: Option<&str>,
    now: i64,
) -> R<()> {
    let found = rows(
        sql,
        "SELECT attempt FROM task_payment_refund WHERE payment_id = ? AND outcome = 'unknown'",
        vec![payment.into()],
    )?;
    if found.first().map(|r| int(&r["attempt"])) != Some(attempt) {
        return Ok(());
    }
    match (outcome, refund) {
        (RefundOutcome::Created, Some(refund)) => {
            exec(
                sql,
                "UPDATE task_payment_refund SET outcome = 'created', refund_id = ?, next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![refund.into(), now.into(), payment.into()],
            )?;
            // Read back from Stripe at once: only that read makes it `refunded`.
            exec(
                sql,
                "UPDATE task_payment SET due_read_at = MIN(COALESCE(due_read_at, ?), ?) WHERE id = ?",
                vec![now.into(), now.into(), payment.into()],
            )
        }
        (RefundOutcome::Failed, _) => {
            exec(
                sql,
                "UPDATE task_payment_refund SET outcome = 'failed', next_call_at = NULL, updated_at = ? WHERE payment_id = ?",
                vec![now.into(), payment.into()],
            )?;
            match load_by_id(sql, payment)? {
                Some(row) if status_of(&row)? == Status::RefundPending => {
                    exec(
                        sql,
                        "UPDATE task_payment SET refund_status = 'failed' WHERE id = ?",
                        vec![payment.into()],
                    )?;
                    send_to_review(sql, &row, REVIEW_REFUND_FAILED, PODSTER, now)
                }
                _ => Ok(()),
            }
        }
        _ => exec(
            sql,
            "UPDATE task_payment_refund SET next_call_at = ?, updated_at = ? WHERE payment_id = ?",
            vec![(now + READ_RETRY_MS).into(), now.into(), payment.into()],
        ),
    }
}

impl Workspace {
    /// Whether the caller is one of the deployment's `OPERATORS`, by the room's own read of it.
    fn operator(&self, caller: &Caller) -> bool {
        let operators = crate::moderation::configured_operators(&self.env);
        caller.kind == PrincipalKind::Person
            && podster_policy::moderation::is_operator(
                "person",
                &caller.id,
                &podster_policy::moderation::parse_operators(&operators),
            )
    }

    /// `refundTaskPayment`.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn payment_refund(
        &self,
        identity: &Identity,
        who: &Participant,
        task_id: &str,
        key: Option<String>,
        hash: String,
        body: Value,
        stops_when_archived: bool,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        // People only and the test key. Never the kill switch or the room's visibility: a refund only gives money back.
        self.payment_gates(&sql, &who.caller, false)?;
        let operator = self.operator(&who.caller);
        let task = task_id.to_string();
        let rechecked = task.clone();
        // A retry is about the record it refunded, by that record's ID from its kept answer, never the record the task
        // carries now: one refunded before acceptance may have been set aside and replaced since (step 125).
        let replayed: Option<String> = match &key {
            Some(key) => stored_answer(&sql, &identity.id, key, &hash, now())?
                .and_then(|answer| text(&answer["id"])),
            None => None,
        };
        let replayed_check = replayed.clone();
        let answer = self.command_checked(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            // A retry is answered from what it committed only while the caller may still read the task and refund this
            // record. Otherwise the command refuses as a first call would: `task_not_found`, or `not_found` with no record.
            move |sql, who| {
                readable_task(sql, &who.caller, &rechecked)?;
                let record = match &replayed_check {
                    Some(id) => load_by_id(sql, id)?
                        .filter(|row| row["task_id"].as_str() == Some(rechecked.as_str())),
                    None => load(sql, &rechecked)?,
                };
                match record.and_then(|row| text(&row["payer_person_id"])) {
                    Some(payer)
                        if !podster_policy::payments::may_refund(&who.caller, &payer, operator) =>
                    {
                        Err(ApiError::not_allowed())
                    }
                    _ => Ok(()),
                }
            },
            move |sql, who, now| request_refund(sql, &who.caller, operator, &task, &body, now),
        )?;
        // The call, now; the alarm carries on with any whose outcome isn't known yet, and reads the refund back.
        if let Err(error) = self.refund_calls().await {
            console_error!("refund calls failed: {:?}", error.code());
        }
        self.arm(false, false).await?;
        // The record this command refunded, as it is now: by the ID its answer names, so a replay never shows another record.
        let refunded = text(&answer["id"]).or(replayed);
        Ok(
            match refunded
                .map(|id| load_by_id(&sql, &id))
                .transpose()?
                .flatten()
            {
                Some(row) => record_json(&row),
                None => answer,
            },
        )
    }

    /// The alarm's part for refunds and sweeps, after the reads: the sweeps, then the refund calls due. Nothing without a
    /// test key.
    pub(super) async fn refund_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        if Stripe::from_env(&self.env).is_none() {
            return Ok(());
        }
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            let at = sweep_now(&store)?;
            sweep_pass(&store, at, now())?;
            // A refund pending past its deadline goes to review (slice P8).
            super::payment_operator::overdue_pass(&store, at, now())
        })?;
        self.refund_calls().await.map(|_| ())
    }

    /// Makes the refund calls that are due, a few a pass: each attempt committed before its call, under its own key. Answers
    /// the records whose remainder's attempt was let go before its first call (slice P8c).
    pub(super) async fn refund_calls(&self) -> R<Vec<String>> {
        let sql = self.state.storage().sql();
        let mut dropped = Vec::new();
        let Some(stripe) = self.stripe() else {
            return Ok(dropped);
        };
        let due = rows(
            &sql,
            "SELECT r.payment_id, r.attempt, p.task_id, p.payment_intent_id, p.charge_id, p.amount_minor, m.amount_minor AS remainder_minor
               FROM task_payment_refund r JOIN task_payment p ON p.id = r.payment_id
               LEFT JOIN task_payment_remainder m ON m.payment_id = r.payment_id AND m.attempt = r.attempt
               WHERE r.outcome = 'unknown' AND r.next_call_at IS NOT NULL AND r.next_call_at <= ? ORDER BY r.next_call_at LIMIT ?",
            vec![now().into(), MAX_CALLS_PER_PASS.into()],
        )?;
        for row in due {
            let (Some(payment), Some(task)) = (text(&row["payment_id"]), text(&row["task_id"]))
            else {
                continue;
            };
            let attempt = int(&row["attempt"]);
            // A remainder's refund (slice P8c): the charge read again just before the call. A refund in Stripe's Dashboard
            // since the remainder was worked out stops it; a read that fails leaves it for the next pass, uncalled.
            if row["remainder_minor"].is_i64() {
                let seen = match text(&row["charge_id"]) {
                    Some(charge) => stripe
                        .read(ReadKind::Charge, &charge)
                        .await
                        .ok()
                        .and_then(|answer| answer["amount_refunded"].as_i64()),
                    None => None,
                };
                let Some(seen) = seen else {
                    log(&payment, "remainder_recheck_unavailable");
                    continue;
                };
                let (store, pay) = (sql.clone(), payment.clone());
                let guarded = in_transaction(&self.state, move || {
                    guard_remainder_call(&store, &pay, attempt, seen, now())
                })?;
                match guarded {
                    podster_core::payment_remainder::RemainderCall::Proceed => {}
                    podster_core::payment_remainder::RemainderCall::Drop => {
                        log(&payment, "remainder_dropped");
                        dropped.push(payment);
                        continue;
                    }
                    podster_core::payment_remainder::RemainderCall::Review => {
                        log(&payment, "remainder_replay_held");
                        continue;
                    }
                }
            }
            let (store, pay) = (sql.clone(), payment.clone());
            let made = in_transaction(&self.state, move || {
                begin_call(&store, &pay, attempt, now())
            })?;
            if made != CallMove::Call {
                log(&payment, "refund_not_called");
                continue;
            }
            let (outcome, refund) = self
                .make_refund(
                    &stripe,
                    &payment,
                    attempt,
                    text(&row["payment_intent_id"]).as_deref(),
                    int(&row["amount_minor"]),
                    row["remainder_minor"].as_i64(),
                )
                .await;
            // A refund that was made is indexed so its nudges find the room. The record keeps it whatever the index says.
            if let Some(refund) = &refund {
                if index(&self.env, refund, "refund", &self.room_id()?, &task)
                    .await
                    .is_err()
                {
                    log(&payment, "refund_index_failed");
                }
            }
            let (store, pay) = (sql.clone(), payment.clone());
            in_transaction(&self.state, move || {
                finish_call(&store, &pay, attempt, outcome, refund.as_deref(), now())
            })?;
            log(
                &payment,
                match outcome {
                    RefundOutcome::Created => "refund_created",
                    RefundOutcome::Failed => "refund_failed",
                    RefundOutcome::Unknown => "refund_unknown",
                },
            );
        }
        Ok(dropped)
    }

    /// Asks Stripe for the attempt's refund of the record's PaymentIntent, keyed by the record and the attempt: in full, or,
    /// for an operator's remainder refund (slice P8c, `remainder`), only that amount.
    async fn make_refund(
        &self,
        stripe: &Stripe,
        payment: &str,
        attempt: i64,
        intent: Option<&str>,
        amount: i64,
        remainder: Option<i64>,
    ) -> (RefundOutcome, Option<String>) {
        let Some(intent) = intent else {
            return (refund_outcome(false, None, None, false), None);
        };
        let fields = match remainder {
            Some(left) => policy::remainder_refund_fields(payment, intent, left),
            None => policy::refund_fields(payment, intent),
        };
        let Some(fields) = fields else {
            return (refund_outcome(false, None, None, false), None);
        };
        let amount = remainder.unwrap_or(amount);
        let fields: Vec<(&str, &str)> = fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
        let answer = stripe
            .write_taking(
                policy::REFUNDS_PATH,
                &fields,
                payment,
                &refund_step(attempt),
                |answer| refund_answer_ok(answer, amount, intent),
            )
            .await;
        match answer {
            Ok(answer) => (
                refund_outcome(true, Some(200), None, true),
                text(&answer["id"]),
            ),
            Err(Failure::Refused) => (refund_outcome(false, None, None, false), None),
            Err(Failure::Status(status)) => (refund_outcome(true, Some(status), None, false), None),
            Err(Failure::Idempotency(status)) => (
                refund_outcome(true, Some(status), Some("idempotency_error"), false),
                None,
            ),
            Err(Failure::Unreadable) => (refund_outcome(true, Some(200), None, false), None),
            Err(Failure::Unreachable) => (refund_outcome(true, None, None, false), None),
        }
    }
}

/// Whether a refund's answer, made or read, is the refund of exactly `amount` from `intent`, in test mode.
pub(super) fn refund_answer_ok(answer: &Value, amount: i64, intent: &str) -> bool {
    policy::refund_matches(
        &Answer {
            id: answer["id"].as_str(),
            object: answer["object"].as_str(),
            livemode: answer["livemode"].as_bool(),
        },
        &RefundAnswer {
            amount: answer["amount"].as_i64(),
            currency: answer["currency"].as_str(),
            payment_intent: answer["payment_intent"].as_str(),
        },
        amount,
        intent,
    )
}

fn log(payment: &str, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": "payments.refund", "payment": payment, "outcome": outcome })
    );
}
