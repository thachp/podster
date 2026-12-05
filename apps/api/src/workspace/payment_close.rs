//! Slice P8b (issue 846, docs/spec/PAID-TASKS.md sections 2.4 and 2.5): the room's side of an operator's close of a record
//! held in review by design, and of an operator's refund of a `transfer_failed` record. Both reached only through
//! `crate::operator_payments`, after the room checked again that the caller is one of the deployment's `OPERATORS`.
//!
//! - **Close moves no money.** The room's rows first (`podster_core::payment_close::decide_close`), then Stripe: the
//!   record's whole list of transfers, its PaymentIntent, its charge, the disputes on the charge and its refunds when there
//!   are any, then `close_finding`, then the commit with the rows checked again. The record ends `refunded` for accounting,
//!   which is final, so the room can be deleted or go public; its place in the pilot's ledger closes once; the close is
//!   kept (`task_payment_close`) with the operator, their reason code, what the record was held for and what Stripe
//!   showed, and an ID-only event names the operator. Whatever Stripe's read doesn't support is refused and changes nothing.
//! - **A `transfer_failed` record's refund** is P7's operator refund once Stripe's whole list of the record's transfers
//!   shows none: the rows, the list, then the commit with the rows checked again, then the refund's call, as any refund's.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, an account, a URL, a key or anything Stripe answered.
use super::payment_operator::{cause_of, clear_cause, last_called, log, Act};
use super::payment_refunds::refund_of;
use super::payment_release::{in_transaction, transfer_of};
use super::payments::{
    event, load_by_id, now, owe_ledger_close, record_json, refused, status_of, unavailable,
};
use super::*;
use crate::stripe::{payments_off, Failure, Stripe};
use podster_core::payment_close::{
    cancel_first, close_finding, close_reason, decide_close, held_for, lost_amount,
    paid_after_close, refunds_settled, CloseFacts, CloseFinding, CloseRead, CloseTransfer,
    REVIEW_PAID_AFTER_CLOSE,
};
use podster_core::payment_operator::{
    classify_transfers, dispute_from_list, Expected, SeenTransfer, TransferFound,
};
use podster_core::payments::PaymentRefusal;
use podster_egress::stripe::{self as policy, Answer, ListKind, ReadKind};

const CLOSED: &str = "payment.closed";

/// What Stripe's whole list of a record's transfers showed, as `classify_transfers` reads it.
pub(super) enum Listed {
    One(String),
    NoneMade,
    Unclear,
}

impl Listed {
    pub(super) fn found(&self) -> TransferFound<'_> {
        match self {
            Listed::One(id) => TransferFound::One(id),
            Listed::NoneMade => TransferFound::None,
            Listed::Unclear => TransferFound::Unclear,
        }
    }
}

/// Lists the transfers Stripe holds for the record's `transfer_group`, its own ID: exactly the one asked for (the
/// record's amount in USD, to the account locked at funding, from its charge), none at all from a whole list, or unclear.
pub(super) async fn list_transfers(stripe: &Stripe, row: &Value, payment: &str) -> R<Listed> {
    let (items, has_more) = stripe
        .list(ListKind::TransfersByGroup, payment)
        .await
        .map_err(unavailable)?;
    let seen: Vec<SeenTransfer<'_>> = items
        .iter()
        .map(|item| SeenTransfer {
            id: item["id"].as_str(),
            object: item["object"].as_str(),
            livemode: item["livemode"].as_bool(),
            amount: item["amount"].as_i64(),
            currency: item["currency"].as_str(),
            destination: item["destination"].as_str(),
            source_transaction: item["source_transaction"].as_str(),
            transfer_group: item["transfer_group"].as_str(),
        })
        .collect();
    let found = classify_transfers(
        &seen,
        has_more,
        &Expected {
            payment,
            amount: int(&row["amount_minor"]),
            account: row["payee_account_id"].as_str().unwrap_or_default(),
            charge: row["charge_id"].as_str(),
        },
    );
    Ok(match found {
        TransferFound::One(id) => Listed::One(id.to_string()),
        TransferFound::None => Listed::NoneMade,
        TransferFound::Unclear => Listed::Unclear,
    })
}

/// The close's row checks, as `decide_close` makes them. Answers the record and the transfer Stripe must show.
fn close_rows(sql: &SqlStorage, act: &Act, now: i64) -> R<(Value, CloseTransfer)> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    let cause = cause_of(sql, &act.payment)?;
    let expected = decide_close(&CloseFacts {
        status: status_of(&row)?,
        version: int(&row["version"]),
        expected_version: act.version,
        payer: row["payer_person_id"].as_str().unwrap_or_default(),
        payee: row["payee_person_id"].as_str(),
        operator: &act.operator,
        review_reason: row["review_reason"].as_str(),
        review_cause: cause.as_deref(),
        dispute_status: row["dispute_status"].as_str(),
        transfer: transfer_of(sql, &act.payment)?,
        refund: refund_of(sql, &act.payment)?,
        transfer_id: row["transfer_id"].as_str(),
        last_called_at: last_called(sql, &act.payment)?,
        now,
    })
    .map_err(refused)?;
    Ok((row, expected))
}

/// Commits a close, the rows checked again: `refunded` for accounting, the close kept, the cause beside the review gone,
/// an ID-only event naming the operator, and the record's ledger place owed its close.
fn commit_close(
    sql: &SqlStorage,
    act: &Act,
    reason: &'static str,
    expected: CloseTransfer,
    finding: CloseFinding,
    now: i64,
) -> R<Value> {
    let (row, again) = close_rows(sql, act, now)?;
    if again != expected {
        return Err(refused(PaymentRefusal::TransferUnclear));
    }
    let pay = act.payment.as_str();
    let cause = cause_of(sql, pay)?;
    let held = held_for(row["review_reason"].as_str(), cause.as_deref())
        .unwrap_or_default()
        .to_string();
    exec(
        sql,
        "INSERT INTO task_payment_close (payment_id, operator_id, reason, ended_review, finding, transfer, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)",
        vec![
            pay.into(),
            act.operator.as_str().into(),
            reason.into(),
            held.as_str().into(),
            finding.name().into(),
            expected.name().into(),
            now.into(),
        ],
    )?;
    // Final: no read is due, and nothing about it is in review any more.
    exec(
        sql,
        "UPDATE task_payment SET status = 'refunded', review_reason = NULL, due_read_at = NULL, version = version + 1,
           updated_at = ? WHERE id = ?",
        vec![now.into(), pay.into()],
    )?;
    clear_cause(sql, pay)?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let task = text(&row["task_id"]).unwrap_or_default();
    event(sql, CLOSED, &act.operator, &payer, &task, Some(&payer), now)?;
    // The record was `needs_review`, never `refunded`, so this closes its place once; closing a place already closed (a
    // transfer recorded before the money came into doubt) is closing it once.
    owe_ledger_close(sql, pay, now)?;
    let row = load_by_id(sql, pay)?.ok_or_else(|| ApiError::internal("a record not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// Commits a `transfer_failed` record's refund, the rows checked again.
fn commit_failed_transfer_refund(sql: &SqlStorage, act: &Act, now: i64) -> R<Value> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    super::payment_refunds::start_failed_transfer_refund(
        sql,
        &row,
        &act.operator,
        act.version,
        now,
    )?;
    let row =
        load_by_id(sql, &act.payment)?.ok_or_else(|| ApiError::internal("a refund not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// A read of a `refunded` record, in the read's transaction (slice P8b): one an operator closed as a failed debit whose
/// PaymentIntent now reads `succeeded` had money arrive after all. It goes back to `needs_review`, `paid_after_close`,
/// and its place in the pilot's ledger counts again; nothing is refunded or released by this. The close stays kept.
pub(super) fn after_close_read(
    sql: &SqlStorage,
    row: &Value,
    intent_status: Option<&str>,
    now: i64,
) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let finding = rows(
        sql,
        "SELECT finding FROM task_payment_close WHERE payment_id = ?",
        vec![id.as_str().into()],
    )?
    .first()
    .and_then(|r| text(&r["finding"]));
    if !paid_after_close(status_of(row)?, finding.as_deref(), intent_status) {
        return Ok(());
    }
    super::payment_operator::to_review(sql, row, REVIEW_PAID_AFTER_CLOSE, "podster", now)?;
    super::payment_operator::owe_ledger_reopen(sql, &id, now)?;
    log(&id, "paid_after_close");
    Ok(())
}

/// Whether the lost disputes on a charge give the payer the whole charge back (`podster_core::payment_close::lost_covers`),
/// from the charge's answer and the items of its whole dispute list; the charge's refunds are listed only when any of it was
/// refunded. Shared by the reads' lost-dispute accounting, settling, and a close.
pub(super) async fn lost_covered(
    stripe: &Stripe,
    charge_id: &str,
    charge: &Value,
    disputes: &[Value],
) -> std::result::Result<bool, Failure> {
    let seen: Vec<(Option<&str>, Option<i64>)> = disputes
        .iter()
        .map(|d| (d["status"].as_str(), d["amount"].as_i64()))
        .collect();
    let amount_refunded = charge["amount_refunded"].as_i64();
    let settled = match amount_refunded {
        Some(amount) if amount > 0 => {
            let (items, more) = stripe.list(ListKind::RefundsByCharge, charge_id).await?;
            let refunds: Vec<(Option<&str>, Option<i64>)> = items
                .iter()
                .map(|r| (r["status"].as_str(), r["amount"].as_i64()))
                .collect();
            refunds_settled(&refunds, more, amount_refunded)
        }
        _ => false,
    };
    Ok(podster_core::payment_close::lost_covers(
        charge["amount"].as_i64(),
        lost_amount(&seen),
        amount_refunded,
        settled,
    ))
}

fn provider_unavailable() -> ApiError {
    ApiError::api(502, "provider_unavailable")
}

impl Workspace {
    /// An operator's close: the row checks, then Stripe's reads, then the commit, the rows checked again.
    pub(super) async fn close_payment(&self, act: Rc<Act>) -> R<Value> {
        let reason = act
            .reason
            .as_deref()
            .and_then(close_reason)
            .ok_or_else(ApiError::invalid_argument)?;
        let sql = self.state.storage().sql();
        let (row, expected) = close_rows(&sql, &act, now())?;
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&act.payment);
        let listed = list_transfers(&stripe, &row, &act.payment).await?;
        let intent =
            text(&row["payment_intent_id"]).ok_or_else(|| refused(PaymentRefusal::Locked))?;
        let charge = text(&row["charge_id"]).ok_or_else(|| refused(PaymentRefusal::Locked))?;
        let intent_read = stripe
            .read(ReadKind::PaymentIntent, &intent)
            .await
            .map_err(unavailable)?;
        let charged = stripe
            .read(ReadKind::Charge, &charge)
            .await
            .map_err(unavailable)?;
        let disputed = charged["disputed"]
            .as_bool()
            .ok_or_else(provider_unavailable)?;
        let amount_refunded = charged["amount_refunded"]
            .as_i64()
            .ok_or_else(provider_unavailable)?;
        // Every dispute on the charge, from a whole list, whenever Stripe or the room says there was one, with the lost
        // ones' amounts added up: a lost dispute for part of the charge gives the payer only that part back.
        let (dispute, lost_disputed) = if disputed || !row["dispute_status"].is_null() {
            let (items, more) = stripe
                .list(ListKind::DisputesByCharge, &charge)
                .await
                .map_err(unavailable)?;
            let seen: Vec<(Option<&str>, Option<i64>)> = items
                .iter()
                .map(|d| (d["status"].as_str(), d["amount"].as_i64()))
                .collect();
            (
                dispute_from_list(seen.iter().map(|(status, _)| *status), more),
                lost_amount(&seen),
            )
        } else {
            (None, Some(0))
        };
        // Every refund of the charge, from a whole list, whenever any of it was refunded.
        let settled = if amount_refunded > 0 {
            let (items, more) = stripe
                .list(ListKind::RefundsByCharge, &charge)
                .await
                .map_err(unavailable)?;
            let seen: Vec<(Option<&str>, Option<i64>)> = items
                .iter()
                .map(|r| (r["status"].as_str(), r["amount"].as_i64()))
                .collect();
            refunds_settled(&seen, more, Some(amount_refunded))
        } else {
            false
        };
        let mut read = CloseRead {
            intent_status: intent_read["status"].as_str(),
            charge_status: charged["status"].as_str(),
            charge_amount: charged["amount"].as_i64(),
            charge_refunded: charged["refunded"].as_bool(),
            amount_refunded: Some(amount_refunded),
            refunds_settled: settled,
            dispute,
            lost_disputed,
            transfers: listed.found(),
        };
        // A failed debit's PaymentIntent that still `requires_payment_method` could be confirmed later: it's canceled first,
        // which moves no money, under a key of the record's, the rows checked again before; then read again, and closed
        // only once it reads `canceled`. A cancel that fails answers `provider_unavailable` and changes nothing.
        let reread;
        if cancel_first(&read, expected, row["transfer_id"].as_str()) {
            close_rows(&sql, &act, now())?;
            let path = policy::payment_intent_cancel_path(&intent)
                .ok_or_else(|| refused(PaymentRefusal::Locked))?;
            stripe
                .write_taking(&path, &[], &act.payment, "cancel_intent", |answer| {
                    policy::cancel_answer_matches(
                        &intent,
                        &Answer {
                            id: answer["id"].as_str(),
                            object: answer["object"].as_str(),
                            livemode: answer["livemode"].as_bool(),
                        },
                    )
                })
                .await
                .map_err(|_| {
                    log(&act.payment, "close_cancel_failed");
                    provider_unavailable()
                })?;
            reread = stripe
                .read(ReadKind::PaymentIntent, &intent)
                .await
                .map_err(unavailable)?;
            read.intent_status = reread["status"].as_str();
        }
        let finding =
            close_finding(&read, expected, row["transfer_id"].as_str()).map_err(|refusal| {
                log(&act.payment, "close_refused");
                refused(refusal)
            })?;
        let (store, held) = (sql.clone(), act.clone());
        let answer = in_transaction(&self.state, move || {
            commit_close(&store, &held, reason, expected, finding, now())
        })?;
        log(&act.payment, "closed");
        self.close_owed_ledgers().await?;
        Ok(answer)
    }

    /// An operator's refund of a `transfer_failed` record: the row checks, then Stripe's whole list of the record's
    /// transfers, which must show none, then the commit, the rows checked again, then the refund's call.
    pub(super) async fn refund_failed_transfer(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = load_by_id(&sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
        super::payment_refunds::decide_failed_transfer(
            &sql,
            &row,
            &act.operator,
            act.version,
            now(),
        )?;
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&act.payment);
        if !matches!(
            list_transfers(&stripe, &row, &act.payment).await?,
            Listed::NoneMade
        ) {
            log(&act.payment, "failed_transfer_refund_unclear");
            return Err(refused(PaymentRefusal::TransferUnclear));
        }
        let (store, held) = (sql.clone(), act.clone());
        let answer = in_transaction(&self.state, move || {
            commit_failed_transfer_refund(&store, &held, now())
        })?;
        if let Err(error) = self.refund_calls().await {
            console_error!("refund calls failed: {:?}", error.code());
        }
        self.arm(false, false).await?;
        log(&act.payment, "failed_transfer_refund");
        Ok(match load_by_id(&sql, &act.payment)? {
            Some(row) => record_json(&row),
            None => answer,
        })
    }
}
