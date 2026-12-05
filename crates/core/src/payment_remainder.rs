//! An operator's refund of what a partly lost dispute left the payer short (issue 846, docs/spec/PAID-TASKS.md section 2.4;
//! slice P8c). No I/O.
//!
//! A dispute lost for part of a charge gives the payer only that part back through the card network, and a record with no
//! transfer then sits in review: a close needs the payer whole, and a full refund would pay them twice. This refunds only
//! the remainder, what neither the lost disputes nor the charge's earlier refunds cover, through slice P7's refund
//! machinery: one attempt, one Stripe idempotency key, committed before the call, and `refunded` only on Podster's read of
//! the refund as `succeeded` with Stripe then showing the payer whole.
//!
//! - **The room's rows** ([`decide_remainder_refund`]): never by the record's payer or payee (`self_review`); only a record
//!   in `needs_review` with a dispute recorded lost, held for that or for what followed it ([`REMAINDER_HELD`]), with no
//!   transfer made or of unknown outcome and no refund of Podster's under way (`payment_locked`); the current version
//!   (`version_conflict`); and an hour after a transfer attempt Stripe refused (`transfer_unclear`).
//! - **Stripe's read** ([`remainder_of`]): the record's transfers listed whole and none made (`transfer_unclear`); the
//!   PaymentIntent succeeded and the charge succeeded, both for the record's amount in USD; every dispute on the charge,
//!   from a whole list, none open and at least one lost, each lost one saying its amount; every refund of the charge, from
//!   a whole list, each succeeded and adding up to what the charge says was refunded; and something left to give back.
//!   Anything else is `payment_locked`, and nothing is sent.

use crate::payment_close::held_for;
use crate::payment_operator::{
    operator_is_party, DisputeSeen, TransferFound, REVIEW_DISPUTE_LOST, REVIEW_REFUNDED_OUTSIDE,
    REVIEW_REFUND_FAILED_LATER, SETTLE_WAIT_MS,
};
use crate::payment_refunds::{RefundStage, REVIEW_REFUND_FAILED};
use crate::payment_release::TransferStage;
use crate::payments::{PaymentRefusal, Status};

/// What a record with a dispute recorded lost may be held for when its remainder is refunded: the lost dispute itself; a
/// refund in Stripe's Dashboard read after it, which sends the record to review for that instead; or an earlier remainder
/// refund that Stripe refused, or read back failed, so an operator tries again as a new attempt.
pub const REMAINDER_HELD: [&str; 4] = [
    REVIEW_DISPUTE_LOST,
    REVIEW_REFUNDED_OUTSIDE,
    REVIEW_REFUND_FAILED,
    REVIEW_REFUND_FAILED_LATER,
];

/// What the remainder's refund decides on, from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemainderFacts<'a> {
    pub status: Status,
    pub version: i64,
    pub expected_version: i64,
    pub payer: &'a str,
    pub payee: Option<&'a str>,
    pub operator: &'a str,
    pub review_reason: Option<&'a str>,
    /// The cause kept beside `transfer_outcome_unknown`, if any.
    pub review_cause: Option<&'a str>,
    pub dispute_status: Option<&'a str>,
    pub transfer: TransferStage,
    pub refund: RefundStage,
    /// The `tr_` the record holds, if any.
    pub transfer_id: Option<&'a str>,
    /// When the transfer attempt's key was last sent, if one was.
    pub last_called_at: Option<i64>,
    pub now: i64,
}

/// The remainder's refund, from the room's rows: never by the record's payer or payee (`self_review`), who'd decide their
/// own money; only a record in `needs_review` with its dispute recorded `lost`, held for one of [`REMAINDER_HELD`], with
/// no transfer made or of unknown outcome and no refund of Podster's under way or made (`payment_locked`); the current
/// version (`version_conflict`); and, after a transfer attempt Stripe refused, only once its last call is
/// [`SETTLE_WAIT_MS`] old (`transfer_unclear`). `Ok` is the refund's attempt to make, once Stripe's read supports it.
pub fn decide_remainder_refund(facts: &RemainderFacts<'_>) -> Result<i64, PaymentRefusal> {
    if operator_is_party(facts.operator, facts.payer, facts.payee) {
        return Err(PaymentRefusal::SelfReview);
    }
    let held = held_for(facts.review_reason, facts.review_cause).unwrap_or_default();
    let after_refusal = match facts.transfer {
        TransferStage::None => false,
        TransferStage::Failed { .. } => true,
        _ => return Err(PaymentRefusal::Locked),
    };
    let allowed = facts.status == Status::NeedsReview
        && facts.dispute_status == Some("lost")
        && REMAINDER_HELD.contains(&held)
        && facts.transfer_id.is_none()
        && facts.refund != RefundStage::Open;
    if !allowed {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    let quiet = facts
        .last_called_at
        .is_some_and(|at| facts.now.saturating_sub(at) >= SETTLE_WAIT_MS);
    if after_refusal && !quiet {
        return Err(PaymentRefusal::TransferUnclear);
    }
    Ok(match facts.refund {
        RefundStage::Failed { attempt } => attempt.saturating_add(1),
        _ => 1,
    })
}

/// What the remainder's refund read from Stripe: the record's transfers, its PaymentIntent, its charge, every dispute on the
/// charge and every refund of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemainderRead<'a> {
    pub transfers: TransferFound<'a>,
    pub intent_status: Option<&'a str>,
    pub intent_amount: Option<i64>,
    pub intent_currency: Option<&'a str>,
    pub charge_status: Option<&'a str>,
    pub charge_amount: Option<i64>,
    pub charge_currency: Option<&'a str>,
    /// What the charge says was refunded, by anyone.
    pub amount_refunded: Option<i64>,
    /// What the disputes on the charge add up to, from a whole list (`crate::payment_operator::dispute_from_list`).
    pub dispute: Option<DisputeSeen>,
    /// The lost disputes' amounts, added up (`crate::payment_close::lost_amount`); `None` when a lost one doesn't say.
    pub lost: Option<i64>,
    /// Whether the refunds of the charge, from a whole list, each succeeded and add up to `amount_refunded`
    /// ([`refunds_whole`]).
    pub refunds_whole: bool,
}

/// What Stripe showed, and the remainder it leaves: the charge's amount, what its lost disputes took back, what was refunded,
/// and what's left, which the refund is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Remainder {
    pub charge: i64,
    pub lost: i64,
    pub refunded: i64,
    pub amount: i64,
}

/// The remainder Stripe's read supports refunding for a record of `amount` (USD): the record's transfers listed whole and
/// none made (otherwise `transfer_unclear`); the PaymentIntent and the charge succeeded for exactly the record's amount in
/// USD; no dispute still open and at least one lost, each lost one saying its amount; every refund of the charge settled;
/// and something left once the lost disputes and the refunds are taken from the charge (otherwise `payment_locked`).
pub fn remainder_of(read: &RemainderRead<'_>, amount: i64) -> Result<Remainder, PaymentRefusal> {
    if read.transfers != TransferFound::None {
        return Err(PaymentRefusal::TransferUnclear);
    }
    let paid = amount > 0
        && read.intent_status == Some("succeeded")
        && read.intent_amount == Some(amount)
        && read.intent_currency == Some("usd")
        && read.charge_status == Some("succeeded")
        && read.charge_amount == Some(amount)
        && read.charge_currency == Some("usd");
    if !paid || read.dispute != Some(DisputeSeen::Lost) || !read.refunds_whole {
        return Err(PaymentRefusal::Locked);
    }
    let (Some(lost), Some(refunded)) = (
        read.lost.filter(|l| *l > 0),
        read.amount_refunded.filter(|r| *r >= 0),
    ) else {
        return Err(PaymentRefusal::Locked);
    };
    let left = amount.saturating_sub(lost).saturating_sub(refunded);
    if left <= 0 {
        return Err(PaymentRefusal::Locked);
    }
    Ok(Remainder {
        charge: amount,
        lost,
        refunded,
        amount: left,
    })
}

/// Whether one page of Stripe's refunds of a charge is the whole list, every refund settled
/// (`crate::payment_close::settled_refunds`: `succeeded`, or `failed` or `canceled` and left out), the succeeded ones adding
/// up to exactly `amount_refunded`. No succeeded refund is whole only when nothing was refunded. A refund still pending can
/// still change what the payer holds, so it isn't whole.
pub fn refunds_whole(
    items: &[(Option<&str>, Option<i64>)],
    has_more: Option<bool>,
    amount_refunded: Option<i64>,
) -> bool {
    matches!(crate::payment_close::settled_refunds(items, has_more), Some((total, _)) if amount_refunded == Some(total))
}

/// Whether a remainder refund read back as `succeeded` leaves the payer whole, as the read of the charge shows it: every
/// dispute on it settled and lost ones among them, and the lost amounts with every settled refund covering the charge
/// (`crate::payment_close::lost_covers`). Only then is the record `refunded`; otherwise it waits for the next read.
pub fn remainder_whole(dispute: Option<DisputeSeen>, lost_covered: bool) -> bool {
    dispute == Some(DisputeSeen::Lost) && lost_covered
}

/// What a remainder's refund call does once the charge is read again just before it (PR 990's security review): a refund
/// made in Stripe's Dashboard after the remainder was worked out would take the total past the charge.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RemainderCall {
    /// The charge's `amount_refunded` is what the remainder was worked out from: call, or replay under the same key.
    Proceed,
    /// It changed before the first call: no call. The attempt made nothing, and the record goes to review for
    /// `refund_failed`, so an operator may ask again from a fresh read.
    Drop,
    /// It changed before a replay of an attempt whose outcome isn't known: no replay, since the attempt may have made a
    /// refund, and the record goes to review for `refund_outcome_unknown`.
    Review,
}

/// The remainder call's check: `expected`, what the charge said was refunded when the remainder was worked out; `seen`,
/// what it says now; `called`, whether the attempt's key was sent before.
pub fn remainder_call(expected: i64, seen: i64, called: bool) -> RemainderCall {
    match (seen == expected, called) {
        (true, _) => RemainderCall::Proceed,
        (false, false) => RemainderCall::Drop,
        (false, true) => RemainderCall::Review,
    }
}
