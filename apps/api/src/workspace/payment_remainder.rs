//! Slice P8c (issue 846, docs/spec/PAID-TASKS.md section 2.4): the room's side of an operator's refund of what a partly
//! lost dispute left the payer short, on a record with no transfer. Reached only through `crate::operator_payments`, after
//! the room checked again that the caller is one of the deployment's `OPERATORS`.
//!
//! The room's rows first (`podster_core::payment_remainder::decide_remainder_refund`), then Stripe, in full: the record's
//! whole list of transfers, its PaymentIntent, its charge, every dispute on the charge and every refund of it; then
//! `remainder_of`, which says what's left; then the commit, the rows checked again, which starts slice P7's refund for that
//! amount alone (one attempt, one idempotency key, `refund_<n>`, committed before the call) and keeps what Stripe showed
//! beside the attempt (`task_payment_remainder`, step 105); then the call. The record is `refunded`, and its place in the
//! pilot's ledger closes once, only when a later read finds the refund `succeeded` and the charge then shows the payer
//! whole. Whatever is open or unclear is refused and changes nothing.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, an account, a URL, a key or anything Stripe answered.
use super::payment_close::list_transfers;
use super::payment_operator::{cause_of, last_called, log, Act};
use super::payment_refunds::refund_of;
use super::payment_release::{in_transaction, transfer_of};
use super::payments::{load_by_id, now, record_json, refused, status_of, unavailable};
use super::*;
use crate::stripe::payments_off;
use podster_core::payment_close::lost_amount;
use podster_core::payment_operator::dispute_from_list;
use podster_core::payment_remainder::{
    decide_remainder_refund, refunds_whole, remainder_of, Remainder, RemainderFacts, RemainderRead,
};
use podster_core::payments::PaymentRefusal;
use podster_egress::stripe::{ListKind, ReadKind};

/// The remainder's row checks, as `decide_remainder_refund` makes them. Answers the record and the attempt to make.
fn remainder_rows(sql: &SqlStorage, act: &Act, now: i64) -> R<(Value, i64)> {
    let row = load_by_id(sql, &act.payment)?.ok_or_else(ApiError::not_found)?;
    let cause = cause_of(sql, &act.payment)?;
    let attempt = decide_remainder_refund(&RemainderFacts {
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
    Ok((row, attempt))
}

/// Commits the remainder's refund, the rows checked again: the same attempt, then P7's refund started for the remainder
/// alone, with what Stripe showed kept beside it.
fn commit_remainder(
    sql: &SqlStorage,
    act: &Act,
    attempt: i64,
    left: Remainder,
    now: i64,
) -> R<Value> {
    let (row, again) = remainder_rows(sql, act, now)?;
    if again != attempt {
        return Err(refused(PaymentRefusal::VersionConflict));
    }
    super::payment_refunds::start_remainder_refund(sql, &row, &act.operator, attempt, &left, now)?;
    let row =
        load_by_id(sql, &act.payment)?.ok_or_else(|| ApiError::internal("a refund not kept"))?;
    let answer = record_json(&row);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

fn provider_unavailable() -> ApiError {
    ApiError::api(502, "provider_unavailable")
}

impl Workspace {
    /// An operator's refund of a partly lost dispute's remainder: the row checks, then Stripe's reads in full, then the
    /// commit, the rows checked again, then the refund's call.
    pub(super) async fn refund_remainder(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let (row, attempt) = remainder_rows(&sql, &act, now())?;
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
        let amount_refunded = charged["amount_refunded"]
            .as_i64()
            .ok_or_else(provider_unavailable)?;
        // Every dispute on the charge and every refund of it, each from a whole list, whatever the charge's flags say.
        let (disputes, disputes_more) = stripe
            .list(ListKind::DisputesByCharge, &charge)
            .await
            .map_err(unavailable)?;
        let seen: Vec<(Option<&str>, Option<i64>)> = disputes
            .iter()
            .map(|d| (d["status"].as_str(), d["amount"].as_i64()))
            .collect();
        let (refunds, refunds_more) = stripe
            .list(ListKind::RefundsByCharge, &charge)
            .await
            .map_err(unavailable)?;
        let settled: Vec<(Option<&str>, Option<i64>)> = refunds
            .iter()
            .map(|r| (r["status"].as_str(), r["amount"].as_i64()))
            .collect();
        let read = RemainderRead {
            transfers: listed.found(),
            intent_status: intent_read["status"].as_str(),
            intent_amount: intent_read["amount"].as_i64(),
            intent_currency: intent_read["currency"].as_str(),
            charge_status: charged["status"].as_str(),
            charge_amount: charged["amount"].as_i64(),
            charge_currency: charged["currency"].as_str(),
            amount_refunded: Some(amount_refunded),
            dispute: dispute_from_list(seen.iter().map(|(status, _)| *status), disputes_more),
            lost: lost_amount(&seen),
            refunds_whole: refunds_whole(&settled, refunds_more, Some(amount_refunded)),
        };
        let left = remainder_of(&read, int(&row["amount_minor"])).map_err(|refusal| {
            log(&act.payment, "remainder_refused");
            refused(refusal)
        })?;
        let (store, held) = (sql.clone(), act.clone());
        let answer = in_transaction(&self.state, move || {
            commit_remainder(&store, &held, attempt, left, now())
        })?;
        log(&act.payment, "remainder_refund");
        // The call, now, once the charge says again what it said: a refund made in Stripe's Dashboard meanwhile lets the
        // attempt go uncalled, and the operator is told `payment_locked`. The alarm carries on with one whose outcome isn't
        // known yet, and reads the refund back.
        let dropped = match self.refund_calls().await {
            Ok(dropped) => dropped.contains(&act.payment),
            Err(error) => {
                console_error!("refund calls failed: {:?}", error.code());
                false
            }
        };
        self.arm(false, false).await?;
        if dropped {
            return Err(refused(PaymentRefusal::Locked));
        }
        Ok(match load_by_id(&sql, &act.payment)? {
            Some(row) => record_json(&row),
            None => answer,
        })
    }
}
