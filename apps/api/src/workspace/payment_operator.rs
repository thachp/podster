//! Operator controls and the reconciliation behind them (issue 846, docs/spec/PAID-TASKS.md sections 2.4, 3.5 and 6;
//! slice P8). The room's side of `crate::operator_payments`: the queue's records, settling a transfer whose outcome is
//! unknown, taking a record from review back to `funded`, and an operator's refund from outside the room. Plus what the
//! alarm's reads now notice: a dispute won or lost, a charge refunded in Stripe's Dashboard, a refund that failed after it
//! succeeded, and a refund pending past its deadline.
//!
//! - **The room decides.** Every action checks again that the caller is one of the deployment's `OPERATORS`, then
//!   `podster_core::payment_operator`, from this room's own record, and never acts for an operator who is the record's
//!   payer or payee. The Worker only routed the call here, by the pilot's ledger, which authorizes nothing.
//! - **The kill switch.** Only taking a record back to `funded` leads toward a release, so only it answers
//!   `payments_off` while `PAID_TASKS` is off. The queue, settling a transfer (which only records what Stripe holds) and a
//!   refund keep working, as the reads and the nudges do.
//! - **Nothing moves on its own.** Settling records a transfer Stripe already made, or says none exists; a lost dispute is
//!   refund accounting only; every other finding sends the record to `needs_review`. No reversal, no refund, no release.
//! - **Each action commits its answer under the operator's idempotency key, and an ID-only event** naming the operator,
//!   which is the operators' audit in the room (ruling 50); a resume also keeps its reason code (`task_payment_resume`).
//!
//! Logs carry the record's ID and fixed codes. Never an amount, an account, a URL, a key or anything Stripe answered.
use super::payment_close::Listed;
use super::payment_refunds::refund_of;
use super::payment_release::{in_transaction, transfer_of};
use super::payments::{
    event, index, load_by_id, now, owe_ledger_close, record_json, refused, status_of, unavailable,
};
use super::*;
use crate::stripe::{key_is_test, paid_tasks_on, payments_off};
use podster_core::payment_operator::{
    after_refund_read, decide_resume, decide_settle, in_queue, kept_cause, on_dispute_outcome,
    on_outside_refund, refund_overdue, resume_reason, settle_move, watch_until, DisputeSeen,
    OutcomeMove, RefundLater, ResumeFacts, SettleFacts, SettleMove, REFUND_PENDING_MS,
    REVIEW_REFUND_OVERDUE,
};
use podster_core::payment_refunds::HOLDING_RECHECK_MS;
use podster_core::payment_release::{review_reason_for, TransferStage, REVIEW_TRANSFER_UNKNOWN};
use podster_core::payments::{PaymentRefusal, Status};
use podster_egress::stripe::{self as policy, ListKind, ReadKind};

const PODSTER: &str = "podster";
const NEEDS_REVIEW: &str = "payment.needs_review";
const NEEDS_REVIEW_SET_ASIDE: &str = "payment.set_aside_needs_review";
const TRANSFERRED: &str = "payment.transferred";
const TRANSFER_FAILED: &str = "payment.transfer_failed";
const REFUNDED: &str = "payment.refunded";
const RESUMED: &str = "payment.resumed";
const DISPUTE_CLOSED: &str = "payment.dispute_closed";
/// The most overdue refunds one pass sends to review.
const MAX_OVERDUE_PER_PASS: i64 = 20;

/// The reason a record goes to review with, given where its transfer stands, keeping the reason asked for as its cause
/// when the transfer made it `transfer_outcome_unknown` instead (PR 956's review). A reason that stands as asked clears an
/// older cause; a give-up of the transfer itself keeps whatever cause is there.
pub(super) fn review_reason_kept(
    sql: &SqlStorage,
    payment: &str,
    asked: &'static str,
    now: i64,
) -> R<&'static str> {
    let given = review_reason_for(asked, transfer_of(sql, payment)?);
    match kept_cause(asked, given) {
        Some(cause) => exec(
            sql,
            "INSERT OR REPLACE INTO task_payment_review_cause (payment_id, cause, set_at) VALUES (?, ?, ?)",
            vec![payment.into(), cause.into(), now.into()],
        )?,
        None if given != REVIEW_TRANSFER_UNKNOWN => exec(
            sql,
            "DELETE FROM task_payment_review_cause WHERE payment_id = ?",
            vec![payment.into()],
        )?,
        None => {}
    }
    Ok(given)
}

pub(super) fn cause_of(sql: &SqlStorage, payment: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT cause FROM task_payment_review_cause WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| text(&r["cause"])))
}

/// Sends a record to `needs_review` for `asked`, keeping its cause, with an ID-only event to the payer.
pub(super) fn to_review(
    sql: &SqlStorage,
    row: &Value,
    asked: &'static str,
    actor: &str,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let reason = review_reason_kept(sql, &id, asked, now)?;
    exec(
        sql,
        "UPDATE task_payment SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![reason.into(), now.into(), id.as_str().into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(
        sql,
        needs_review_event(row),
        actor,
        &payer,
        &task,
        Some(&payer),
        now,
    )
}

/// Owes the ledger a reopening of the record's reservation, in the caller's transaction, dropping any close still owed.
pub(super) fn owe_ledger_reopen(sql: &SqlStorage, payment: &str, now: i64) -> R<()> {
    let owed = rows(
        sql,
        "SELECT ledger FROM payment_ledger_close_owed WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    // A close still owed may already have reached the ledger with its answer lost (PR 970's review): it's dropped, and
    // the reopening is owed all the same. Both are idempotent.
    if !owed.is_empty() {
        exec(
            sql,
            "DELETE FROM payment_ledger_close_owed WHERE payment_id = ?",
            vec![payment.into()],
        )?;
    }
    let ledger = super::payments::ledger_name(sql)?;
    exec(
        sql,
        "INSERT OR REPLACE INTO payment_ledger_reopen_owed (payment_id, ledger, next_attempt_at) VALUES (?, ?, ?)",
        vec![payment.into(), ledger.as_str().into(), now.into()],
    )?;
    // Numbered after any close the room sent before it (slice P8b), so that close, should it reach the ledger later, is
    // overtaken there.
    super::payments::owe_in_order(sql, payment)
}

/// Drops a reopening still owed, when a close is owed after it: closing is the last word.
pub(super) fn drop_owed_reopen(sql: &SqlStorage, payment: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM payment_ledger_reopen_owed WHERE payment_id = ?",
        vec![payment.into()],
    )
}

// ---- What the alarm's reads notice ----

/// What a read learned beyond slice P7's: how much of the charge was refunded, and what the disputes on it add up to.
#[derive(Clone, Copy, Default)]
pub(super) struct Noticed {
    pub amount_refunded: Option<i64>,
    pub dispute: Option<DisputeSeen>,
    /// Whether the lost disputes on the charge cover all of it (slice P8b): a lost dispute for part of a charge is never
    /// refund accounting.
    pub lost_covered: bool,
}

/// After a read's own moves, in its transaction: a dispute that closed, then a charge refunded outside Podster.
pub(super) fn after_read(sql: &SqlStorage, payment: &str, noticed: Noticed) -> R<()> {
    if let (Some(outcome), Some(row)) = (noticed.dispute, load_by_id(sql, payment)?) {
        settle_dispute_outcome(sql, &row, outcome, noticed.lost_covered)?;
    }
    if let (Some(refunded), Some(row)) = (noticed.amount_refunded, load_by_id(sql, payment)?) {
        let reason = on_outside_refund(
            status_of(&row)?,
            row["review_reason"].as_str(),
            cause_of(sql, payment)?.as_deref(),
            refunded,
            refund_of(sql, payment)?,
        );
        if let Some(reason) = reason {
            to_review(sql, &row, reason, PODSTER, now())?;
            log(payment, "refunded_outside");
        }
    }
    Ok(())
}

/// What a dispute's outcome does to the record, as `on_dispute_outcome` decides.
fn settle_dispute_outcome(
    sql: &SqlStorage,
    row: &Value,
    outcome: DisputeSeen,
    lost_covered: bool,
) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    // A new dispute on a charge whose earlier one was won, or lost (slice P8c, PR 990's security review): open again, and
    // held as a first one would be, so nothing that needs every dispute settled (a close, a remainder's refund) goes ahead.
    if outcome == DisputeSeen::Open
        && matches!(row["dispute_status"].as_str(), Some("won" | "lost"))
    {
        let held = podster_core::payment_refunds::on_dispute(status_of(row)?, false)
            == podster_core::payment_refunds::DisputeMove::Hold;
        let now = now();
        exec(
            sql,
            "UPDATE task_payment SET dispute_status = 'open', status = CASE WHEN ? = 1 THEN 'disputed' ELSE status END,
               version = version + 1, updated_at = ? WHERE id = ?",
            vec![i64::from(held).into(), now.into(), id.as_str().into()],
        )?;
        let payer = text(&row["payer_person_id"]).unwrap_or_default();
        let task = text(&row["task_id"]).unwrap_or_default();
        event(
            sql,
            "payment.disputed",
            PODSTER,
            &payer,
            &task,
            Some(&payer),
            now,
        )?;
        log(&id, "dispute_reopened");
        return Ok(());
    }
    // A lost dispute for part of the charge is refund accounting only once the lost amounts cover it (slice P8b);
    // otherwise the record goes to review for `dispute_lost`, and nothing is refunded.
    let made = podster_core::payment_close::lost_in_full(
        on_dispute_outcome(
            status_of(row)?,
            row["dispute_status"].as_str(),
            outcome,
            transfer_of(sql, &id)?,
            refund_of(sql, &id)?,
        ),
        lost_covered,
    );
    if made == OutcomeMove::Nothing {
        return Ok(());
    }
    let now = now();
    exec(
        sql,
        "UPDATE task_payment SET dispute_status = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![outcome.name().into(), now.into(), id.as_str().into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(
        sql,
        DISPUTE_CLOSED,
        PODSTER,
        &payer,
        &task,
        Some(&payer),
        now,
    )?;
    match made {
        OutcomeMove::Nothing | OutcomeMove::Record => {}
        OutcomeMove::Review(reason) => {
            let row = load_by_id(sql, &id)?.ok_or_else(|| ApiError::internal("a record gone"))?;
            to_review(sql, &row, reason, PODSTER, now)?;
        }
        OutcomeMove::Refunded => {
            // The card network gave the payer their money back. Accounting only: Podster refunds and reverses nothing.
            exec(
                sql,
                "UPDATE task_payment SET status = 'refunded', review_reason = NULL, version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), id.as_str().into()],
            )?;
            event(sql, REFUNDED, PODSTER, &payer, &task, Some(&payer), now)?;
            clear_cause(sql, &id)?;
            owe_ledger_close(sql, &id, now)?;
        }
    }
    log(&id, &format!("dispute_{}", outcome.name()));
    Ok(())
}

/// A read of the refund of a record that isn't `refund_pending`: one refunded whose refund now reads failed, or one in
/// review for an overdue refund that now settled, which is `refunded` only when the read shows the payer whole (`whole`,
/// as `settle_refund_read` takes it).
pub(super) fn refund_later(
    sql: &SqlStorage,
    row: &Value,
    stripe_status: Option<&str>,
    whole: bool,
) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    let now = now();
    match after_refund_read(
        status_of(row)?,
        row["review_reason"].as_str(),
        stripe_status,
    ) {
        RefundLater::Nothing => Ok(()),
        RefundLater::Refunded if !whole => Ok(()),
        RefundLater::Refunded => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'refunded', refund_status = 'succeeded', review_reason = NULL, version = version + 1,
                   updated_at = ? WHERE id = ?",
                vec![now.into(), id.as_str().into()],
            )?;
            let payer = text(&row["payer_person_id"]).unwrap_or_default();
            let task = text(&row["task_id"]).unwrap_or_default();
            event(sql, REFUNDED, PODSTER, &payer, &task, Some(&payer), now)?;
            watch_refund(sql, &id, now)?;
            clear_cause(sql, &id)?;
            owe_ledger_close(sql, &id, now)
        }
        RefundLater::Failed(reason) => {
            let was_refunded = status_of(row)? == Status::Refunded;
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
            exec(
                sql,
                "DELETE FROM task_payment_refund_watch WHERE payment_id = ?",
                vec![id.as_str().into()],
            )?;
            to_review(sql, row, reason, PODSTER, now)?;
            // The money is Podster's again, so it counts under the pilot's limits again.
            if was_refunded {
                owe_ledger_reopen(sql, &id, now)?;
            }
            log(&id, "refund_failed_later");
            Ok(())
        }
    }
}

/// Starts the watch on a refund that read as succeeded.
pub(super) fn watch_refund(sql: &SqlStorage, payment: &str, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT OR REPLACE INTO task_payment_refund_watch (payment_id, refunded_at, watch_until) VALUES (?, ?, ?)",
        vec![payment.into(), now.into(), watch_until(now).into()],
    )
}

/// Whether a record's refund was watched and the watch is over at `now`: until then a refund that fails after it succeeded can
/// send the record back to review, so it isn't set aside from its task (`podster_core::payments::decide_remove`). A record
/// with no watch row (one Podster never refunded) answers false.
pub(super) fn refund_watch_over(sql: &SqlStorage, payment: &str, now: i64) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM task_payment_refund_watch WHERE payment_id = ? AND watch_until <= ?",
        vec![payment.into(), now.into()],
    )?
    .is_empty())
}

/// The event a record's move to review records: for a record set aside from its task (step 125), its own type, so the
/// room's history and the payer's inbox tell it from the record the task carries now. IDs only either way.
pub(super) fn needs_review_event(row: &Value) -> &'static str {
    if row["retired_at"].is_null() {
        NEEDS_REVIEW
    } else {
        NEEDS_REVIEW_SET_ASIDE
    }
}

/// When a refunded record is read again: every six hours while its watch lasts, then never.
pub(super) fn watch_recheck(
    sql: &SqlStorage,
    payment: &str,
    status: Status,
    started: i64,
) -> R<Option<i64>> {
    if status != Status::Refunded {
        return Ok(None);
    }
    let watching = rows(
        sql,
        "SELECT 1 FROM task_payment_refund_watch WHERE payment_id = ? AND watch_until > ?",
        vec![payment.into(), started.into()],
    )?;
    Ok((!watching.is_empty()).then(|| started.saturating_add(HOLDING_RECHECK_MS)))
}

/// The pass that sends a refund pending past its deadline to review, in the sweeps' transaction, as of `at`.
pub(super) fn overdue_pass(sql: &SqlStorage, at: i64, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT p.id, r.requested_at FROM task_payment p JOIN task_payment_refund r ON r.payment_id = p.id
           WHERE p.status = 'refund_pending' AND r.requested_at <= ? ORDER BY r.requested_at LIMIT ?",
        vec![(at - REFUND_PENDING_MS).into(), MAX_OVERDUE_PER_PASS.into()],
    )?;
    for found in found {
        let Some(row) = load_by_id(sql, found["id"].as_str().unwrap_or_default())? else {
            continue;
        };
        if refund_overdue(status_of(&row)?, found["requested_at"].as_i64(), at) {
            to_review(sql, &row, REVIEW_REFUND_OVERDUE, PODSTER, now)?;
            log(row["id"].as_str().unwrap_or_default(), "refund_overdue");
        }
    }
    Ok(())
}

/// When the next overdue refund is due, for the alarm.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    let overdue = rows(
        sql,
        "SELECT min(r.requested_at) AS at FROM task_payment p JOIN task_payment_refund r ON r.payment_id = p.id
           WHERE p.status = 'refund_pending'",
        vec![],
    )?
    .first()
    .and_then(|r| r["at"].as_i64())
    .map(|at| at.saturating_add(REFUND_PENDING_MS));
    let reopen = rows(
        sql,
        "SELECT min(next_attempt_at) AS at FROM payment_ledger_reopen_owed",
        vec![],
    )?
    .first()
    .and_then(|r| r["at"].as_i64());
    Ok([overdue, reopen].into_iter().flatten().min())
}

// ---- The operators' actions ----

/// One operator action, as `crate::operator_payments` passed it on.
pub(super) struct Act {
    pub(super) payment: String,
    pub(super) operator: String,
    pub(super) version: i64,
    pub(super) reason: Option<String>,
    pub(super) key: String,
    pub(super) hash: String,
}

/// The queue's records in this room, with the room, the Stripe IDs to find each in Stripe's Dashboard, the cause kept beside
/// `transfer_outcome_unknown`, and when each last changed.
fn queue(sql: &SqlStorage, room: &str) -> R<Value> {
    let found = rows(
        sql,
        "SELECT p.id FROM task_payment p WHERE p.status IN ('needs_review', 'disputed', 'transfer_failed', 'release_approved',
           'release_confirmed') ORDER BY p.updated_at, p.id",
        vec![],
    )?;
    let mut items = Vec::new();
    for found in found {
        let Some(row) = load_by_id(sql, found["id"].as_str().unwrap_or_default())? else {
            continue;
        };
        if !in_queue(status_of(&row)?) {
            continue;
        }
        let id = text(&row["id"]).unwrap_or_default();
        let stripe_id = |field: &str, prefixes: &[&str]| {
            row[field]
                .as_str()
                .filter(|v| prefixes.iter().any(|p| policy::is_id_of(v, p)))
                .map_or(Value::Null, Value::from)
        };
        items.push(json!({
            "workspace_id": room,
            "payment": record_json(&row),
            "stripe": {
                "payment_intent_id": stripe_id("payment_intent_id", &["pi"]),
                "charge_id": stripe_id("charge_id", &["ch", "py"]),
                "transfer_id": stripe_id("transfer_id", &["tr"]),
                "payee_account_id": stripe_id("payee_account_id", &["acct"]),
            },
            "review_cause": cause_of(sql, &id)?,
            "since": row["updated_at"],
        }));
    }
    Ok(json!({ "items": items }))
}

/// Where the record's transfer stands, with when its key was last sent.
pub(super) fn last_called(sql: &SqlStorage, payment: &str) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT updated_at FROM task_payment_transfer WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| r["updated_at"].as_i64()))
}

fn settle_facts<'a>(
    sql: &SqlStorage,
    row: &'a Value,
    act: &'a Act,
    now: i64,
) -> R<SettleFacts<'a>> {
    Ok(SettleFacts {
        status: status_of(row)?,
        version: int(&row["version"]),
        expected_version: act.version,
        payer: row["payer_person_id"].as_str().unwrap_or_default(),
        payee: row["payee_person_id"].as_str(),
        operator: &act.operator,
        transfer: transfer_of(sql, &act.payment)?,
        last_called_at: last_called(sql, &act.payment)?,
        now,
    })
}

/// Commits what settling found, the rows checked again first.
fn commit_settle(
    sql: &SqlStorage,
    act: &Act,
    found: Option<&str>,
    lost_covered: bool,
    now: i64,
) -> R<Value> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    decide_settle(&settle_facts(sql, &row, act, now)?).map_err(refused)?;
    let pay = act.payment.as_str();
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    let held = row["transfer_id"].as_str();
    match found {
        // A transfer the room already holds must be the one Stripe listed.
        Some(transfer) if held.is_some_and(|held| held != transfer) => {
            return Err(refused(PaymentRefusal::TransferUnclear));
        }
        // "None" can't be right for a record that holds a transfer (PR 970's review).
        None if held.is_some() || transfer_of(sql, pay)? == TransferStage::Created => {
            return Err(refused(PaymentRefusal::TransferUnclear));
        }
        _ => {}
    }
    let status = status_of(&row)?;
    let cause = if status == Status::NeedsReview {
        cause_of(sql, pay)?
    } else {
        None
    };
    // No transfer, held for a lost dispute: refund accounting only when the lost amounts cover the charge (slice P8b).
    let made = podster_core::payment_close::settle_in_full(
        settle_move(found.is_some(), status, cause.as_deref()),
        lost_covered,
    );
    // What Stripe's list showed is always recorded: the transfer and its attempt's outcome.
    if let Some(transfer) = found {
        exec(
            sql,
            "UPDATE task_payment SET transfer_id = ? WHERE id = ?",
            vec![transfer.into(), pay.into()],
        )?;
    }
    exec(
        sql,
        "UPDATE task_payment_transfer SET outcome = ?, updated_at = ? WHERE payment_id = ?",
        vec![
            if found.is_some() { "created" } else { "failed" }.into(),
            now.into(),
            pay.into(),
        ],
    )?;
    match made {
        SettleMove::Transferred => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'transferred', transferred_at = COALESCE(transferred_at, ?),
                   review_reason = NULL, version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), now.into(), pay.into()],
            )?;
            clear_cause(sql, pay)?;
            // The record was `needs_review` or `release_confirmed`, never `transferred`, so this closes its place once.
            owe_ledger_close(sql, pay, now)?;
        }
        SettleMove::Failed => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'transfer_failed', review_reason = NULL, version = version + 1, updated_at = ?
                   WHERE id = ?",
                vec![now.into(), pay.into()],
            )?;
            clear_cause(sql, pay)?;
        }
        SettleMove::LostDispute => {
            // No transfer, and the payer took the money back by a lost dispute: refund accounting only, nothing is refunded
            // or reversed by Podster, and the ledger place closes once (PR 970's delta review).
            exec(
                sql,
                "UPDATE task_payment SET status = 'refunded', review_reason = NULL, version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), pay.into()],
            )?;
            clear_cause(sql, pay)?;
            event(
                sql,
                REFUNDED,
                &act.operator,
                &payer,
                &task,
                Some(&payer),
                now,
            )?;
            owe_ledger_close(sql, pay, now)?;
        }
        SettleMove::KeepReview(_) => {
            // The transfer is settled, the review isn't: its reason becomes the kept cause, and its ledger place keeps
            // counting, which fails closed.
            exec(
                sql,
                "UPDATE task_payment SET review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![cause.as_deref().unwrap_or_default().into(), now.into(), pay.into()],
            )?;
        }
    }
    event(
        sql,
        if found.is_some() {
            TRANSFERRED
        } else {
            TRANSFER_FAILED
        },
        &act.operator,
        &payer,
        &task,
        Some(&payer),
        now,
    )?;
    let row = load_by_id(sql, pay)?.ok_or_else(|| ApiError::internal("a record not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// Forgets the cause kept beside a review, when the record leaves review.
pub(super) fn clear_cause(sql: &SqlStorage, payment: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM task_payment_review_cause WHERE payment_id = ?",
        vec![payment.into()],
    )
}

fn resume_facts<'a>(
    sql: &SqlStorage,
    row: &'a Value,
    task: &'a Task,
    cause: &'a Option<String>,
    act: &'a Act,
) -> R<ResumeFacts<'a>> {
    let payer = row["payer_person_id"].as_str().unwrap_or_default();
    let payee = row["payee_person_id"].as_str();
    // A record paying the person who controls the assignee agent (slice P5b): the task must still be that agent's, the agent
    // still here and, by the room's record, still that person's. The person needn't be in the room. The release and the
    // confirm ask their own object again.
    let agent = super::payment_agents::locked_agent(row);
    let payee_here = match (payee, super::payment_agents::control_rows(sql, row)?) {
        (Some(payee), Some(found)) => super::payment_agents::holds(&found, payee, false),
        (Some(payee), None) => participant(sql, payee)?.is_some(),
        (None, _) => false,
    };
    let both_here = participant(sql, payer)?.is_some() && payee_here;
    // The task is the payee's when it's with the agent locked with them.
    let task_assignee = match agent {
        Some(agent) if task.assignee.as_deref() == Some(agent) => payee,
        Some(_) => None,
        None => task.assignee.as_deref(),
    };
    Ok(ResumeFacts {
        status: status_of(row)?,
        version: int(&row["version"]),
        expected_version: act.version,
        payer,
        payee,
        operator: &act.operator,
        review_reason: row["review_reason"].as_str(),
        review_cause: cause.as_deref(),
        dispute_status: row["dispute_status"].as_str(),
        transfer: transfer_of(sql, &act.payment)?,
        refund: refund_of(sql, &act.payment)?,
        task_status: task.status,
        task_assignee,
        both_here,
    })
}

/// The resume's row checks, as `decide_resume` makes them.
fn resume_rows(sql: &SqlStorage, act: &Act) -> R<Value> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    // A record set aside from its task after a refund before acceptance (step 125) is never funded again: the task no longer
    // carries it, and may carry another. Only reachable if its refund failed after the watch ended; it ends refunded or closed.
    if !row["retired_at"].is_null() {
        return Err(refused(PaymentRefusal::Locked));
    }
    let task = load_task(sql, row["task_id"].as_str().unwrap_or_default())?
        .ok_or_else(ApiError::not_found)?;
    let cause = cause_of(sql, &act.payment)?;
    decide_resume(&resume_facts(sql, &row, &task, &cause, act)?).map_err(refused)?;
    Ok(row)
}

/// Commits a resume: `funded` again, its reason kept, an ID-only event to the payer.
fn commit_resume(sql: &SqlStorage, act: &Act, reason: &'static str, now: i64) -> R<Value> {
    let row = resume_rows(sql, act)?;
    let pay = act.payment.as_str();
    exec(
        sql,
        "INSERT INTO task_payment_resume (payment_id, seq, operator_id, reason, ended_review, at)
           SELECT ?, COALESCE(max(seq), 0) + 1, ?, ?, ?, ? FROM task_payment_resume WHERE payment_id = ?",
        vec![
            pay.into(),
            act.operator.as_str().into(),
            reason.into(),
            row["review_reason"].as_str().unwrap_or("other").into(),
            now.into(),
            pay.into(),
        ],
    )?;
    exec(
        sql,
        "UPDATE task_payment SET status = 'funded', review_reason = NULL, version = version + 1, updated_at = ? WHERE id = ?",
        vec![now.into(), pay.into()],
    )?;
    exec(
        sql,
        "DELETE FROM task_payment_review_cause WHERE payment_id = ?",
        vec![pay.into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(
        sql,
        RESUMED,
        &act.operator,
        &payer,
        &task,
        Some(&payer),
        now,
    )?;
    let row = load_by_id(sql, pay)?.ok_or_else(|| ApiError::internal("a record not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// Commits an operator's refund from the queue, as an operator's refund in the room would, without the room's read of the
/// task: the operator reaches the record through the queue, not as a participant.
fn commit_refund(sql: &SqlStorage, act: &Act, now: i64) -> R<Value> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    super::payment_refunds::operator_refund(sql, &row, &act.operator, act.version, now)?;
    let row =
        load_by_id(sql, &act.payment)?.ok_or_else(|| ApiError::internal("a refund not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

impl Workspace {
    /// `crate::operator_payments`'s calls: the queue, settle, resume, refund, close (slice P8b) and a remainder's refund
    /// (slice P8c).
    pub(super) async fn payment_operator(&self, mut req: Request) -> R<Value> {
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(ApiError::not_found());
        }
        self.migrate_if_needed()?;
        let operator = text(&body["operator"]).ok_or_else(ApiError::invalid_argument)?;
        // The room decides again that the caller is an operator, from the deployment's `OPERATORS`.
        let operators = crate::moderation::configured_operators(&self.env);
        let is_operator = podster_policy::moderation::is_operator(
            "person",
            &operator,
            &podster_policy::moderation::parse_operators(&operators),
        );
        if !podster_policy::payments::may_confirm_release(PrincipalKind::Person, is_operator) {
            return Err(ApiError::not_found());
        }
        if !key_is_test(&self.env) {
            return Err(payments_off());
        }
        let action = body["action"].as_str().unwrap_or_default().to_string();
        if action == "queue" {
            return queue(&sql, &self.room_id()?);
        }
        let field = |name: &str| text(&body[name]).ok_or_else(ApiError::invalid_argument);
        let act = Act {
            payment: field("payment")?,
            operator,
            version: body["version"]
                .as_i64()
                .ok_or_else(ApiError::invalid_argument)?,
            reason: text(&body["reason"]),
            key: field("key")?,
            hash: field("hash")?,
        };
        if action == "resume" && !paid_tasks_on(&self.env) {
            return Err(payments_off());
        }
        if let Some(answer) = stored_answer(&sql, &act.operator, &act.key, &act.hash, now())? {
            return Ok(answer);
        }
        let act = Rc::new(act);
        match action.as_str() {
            "settle" => self.settle_transfer(act).await,
            "resume" => self.resume(act).await,
            // Slice P8b: closing a record held in review by design.
            "close" => self.close_payment(act).await,
            // Slice P8c: refunding what a partly lost dispute left the payer short.
            "refund_remainder" => self.refund_remainder(act).await,
            // Slice P8b: a `transfer_failed` record's refund, once Stripe's list shows no transfer.
            "refund"
                if load_by_id(&sql, &act.payment)?
                    .map(|row| status_of(&row))
                    .transpose()?
                    == Some(Status::TransferFailed) =>
            {
                self.refund_failed_transfer(act).await
            }
            "refund" => {
                let (store, held) = (sql.clone(), act.clone());
                let answer =
                    in_transaction(&self.state, move || commit_refund(&store, &held, now()))?;
                if let Err(error) = self.refund_calls().await {
                    console_error!("refund calls failed: {:?}", error.code());
                }
                self.arm(false, false).await?;
                log(&act.payment, "operator_refund");
                Ok(match load_by_id(&sql, &act.payment)? {
                    Some(row) => record_json(&row),
                    None => answer,
                })
            }
            _ => Err(ApiError::not_found()),
        }
    }

    /// Settling a transfer whose outcome is unknown: the row checks, then Stripe's list of the record's transfers, then the
    /// commit, the rows checked again.
    async fn settle_transfer(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = load_by_id(&sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
        decide_settle(&settle_facts(&sql, &row, &act, now())?).map_err(refused)?;
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&act.payment);
        let found = match super::payment_close::list_transfers(&stripe, &row, &act.payment).await? {
            Listed::One(transfer) => Some(transfer),
            Listed::NoneMade => None,
            Listed::Unclear => {
                log(&act.payment, "settle_unclear");
                return Err(refused(PaymentRefusal::TransferUnclear));
            }
        };
        // A transfer found is indexed before it's kept, so its nudges find the room.
        if let Some(transfer) = &found {
            index(
                &self.env,
                transfer,
                "transfer",
                &self.room_id()?,
                row["task_id"].as_str().unwrap_or_default(),
            )
            .await?;
        }
        // Held for a lost dispute, with no transfer made: whether the lost amounts cover the whole charge decides between
        // refund accounting and staying in review (slice P8b). Read only then, and whole lists only.
        let lost_covered = if found.is_none()
            && cause_of(&sql, &act.payment)?.as_deref()
                == Some(podster_core::payment_operator::REVIEW_DISPUTE_LOST)
        {
            match text(&row["charge_id"]) {
                Some(charge) => {
                    let answer = stripe
                        .read(ReadKind::Charge, &charge)
                        .await
                        .map_err(unavailable)?;
                    let (items, more) = stripe
                        .list(ListKind::DisputesByCharge, &charge)
                        .await
                        .map_err(unavailable)?;
                    more == Some(false)
                        && super::payment_close::lost_covered(&stripe, &charge, &answer, &items)
                            .await
                            .map_err(unavailable)?
                }
                None => false,
            }
        } else {
            false
        };
        let (store, held) = (sql.clone(), act.clone());
        let answer = in_transaction(&self.state, move || {
            commit_settle(&store, &held, found.as_deref(), lost_covered, now())
        })?;
        log(
            &act.payment,
            if answer["status"].as_str() == Some("transferred") {
                "settled_transferred"
            } else {
                "settled_none"
            },
        );
        self.close_owed_ledgers().await?;
        Ok(answer)
    }

    /// Taking a record from review back to `funded`: the row checks, then the charge read fresh from Stripe, then the commit.
    async fn resume(&self, act: Rc<Act>) -> R<Value> {
        let reason = act
            .reason
            .as_deref()
            .and_then(resume_reason)
            .ok_or_else(ApiError::invalid_argument)?;
        let sql = self.state.storage().sql();
        let row = resume_rows(&sql, &act)?;
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&act.payment);
        // The money must still be there: a PaymentIntent that succeeded for exactly the record's amount, a charge none of
        // which was refunded, and no dispute that isn't won. Anything else moves nothing; the next read records it.
        let intent =
            text(&row["payment_intent_id"]).ok_or_else(|| refused(PaymentRefusal::NotFunded))?;
        let read = stripe
            .read(ReadKind::PaymentIntent, &intent)
            .await
            .map_err(unavailable)?;
        if read["status"].as_str() != Some("succeeded")
            || read["amount"].as_i64() != Some(int(&row["amount_minor"]))
            || read["currency"].as_str() != row["currency"].as_str()
        {
            return Err(refused(PaymentRefusal::NotFunded));
        }
        let charge = text(&row["charge_id"]).ok_or_else(|| refused(PaymentRefusal::NotFunded))?;
        let charged = stripe
            .read(ReadKind::Charge, &charge)
            .await
            .map_err(unavailable)?;
        let refunded = charged["amount_refunded"]
            .as_i64()
            .ok_or_else(|| ApiError::api(502, "provider_unavailable"))?;
        let disputed = charged["disputed"]
            .as_bool()
            .ok_or_else(|| ApiError::api(502, "provider_unavailable"))?;
        if refunded > 0 {
            return Err(refused(PaymentRefusal::Locked));
        }
        if disputed {
            let (items, more) = stripe
                .list(ListKind::DisputesByCharge, &charge)
                .await
                .map_err(unavailable)?;
            let seen = podster_core::payment_operator::dispute_from_list(
                items.iter().map(|d| d["status"].as_str()),
                more,
            );
            if seen != Some(DisputeSeen::Won) {
                return Err(refused(PaymentRefusal::Locked));
            }
        }
        let (store, held) = (sql.clone(), act.clone());
        let answer = in_transaction(&self.state, move || {
            commit_resume(&store, &held, reason, now())
        })?;
        log(&act.payment, "resumed");
        self.arm(false, false).await?;
        Ok(answer)
    }

    /// Reopens the ledger reservations this room owes, as each comes due, beside the closes. Paused while the key isn't a
    /// test key, as the closes are.
    pub(super) async fn reopen_owed_ledgers(&self) -> R<()> {
        if !key_is_test(&self.env) {
            return Ok(());
        }
        let sql = self.state.storage().sql();
        let now = now();
        let owed = rows(
            &sql,
            "SELECT payment_id, ledger FROM payment_ledger_reopen_owed WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 20",
            vec![now.into()],
        )?;
        for row in owed {
            let (Some(payment), Some(ledger)) = (text(&row["payment_id"]), text(&row["ledger"]))
            else {
                continue;
            };
            let seq = super::payments::owed_seq(&self.state, &sql, &payment)?;
            let done = crate::principal::payment_ledger::call(
                &self.env,
                &ledger,
                crate::principal::payment_ledger::REOPEN,
                &json!({ "payment_id": payment, "seq": seq }),
            )
            .await
            .is_ok();
            let (store, pay) = (sql.clone(), payment.clone());
            transaction_sync(&self.state, move || {
                super::payments::settle_owed(
                    &store,
                    "payment_ledger_reopen_owed",
                    &pay,
                    seq,
                    done,
                    now + podster_core::stripe_nudges::READ_RETRY_MS,
                )
            })?;
            if !done {
                console_error!(
                    "{}",
                    json!({ "at": "payments.ledger_reopen_failed", "payment": payment })
                );
            }
        }
        Ok(())
    }
}

pub(super) fn log(payment: &str, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": "payments.operator", "payment": payment, "outcome": outcome })
    );
}
