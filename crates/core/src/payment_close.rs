//! The paid-task follow-ups that must hold before P10 turns paid tasks on (issue 846, docs/spec/PAID-TASKS.md sections
//! 2.4 and 2.5; slice P8b). No I/O.
//!
//! - **An operator's close** ([`decide_close`], [`close_finding`]): the way out of review for a record held there by design,
//!   whose money is in doubt and which no other action may end. A transfer made from a charge whose money is in doubt
//!   (a charge that failed or was for another amount, refunded in Stripe's Dashboard, or charged back by a lost dispute),
//!   or, with no transfer made, a debit that failed after funding, a charge refunded in the Dashboard or a charge for
//!   another amount (the last two from slice P8c). Close moves no money: it records what Stripe holds, and
//!   only when Stripe shows the payer has their money back (the debit failed and its PaymentIntent is canceled, so it can't
//!   be paid later; the charge was refunded in full and every refund on it succeeded; or every dispute on it was lost, for
//!   amounts that with what was refunded cover the whole charge), with the record's transfers listed whole and matching
//!   what the room recorded. A failed debit's PaymentIntent still `requires_payment_method` is canceled first
//!   ([`cancel_first`]), which moves no money; and should money ever arrive for a record closed that way
//!   ([`paid_after_close`]), the record goes back to review. The record then ends `refunded` for accounting, final, and its place in the pilot's ledger closes.
//! - **An operator's refund of a `transfer_failed` record** ([`decide_failed_transfer_refund`]): slice P7's rules, once
//!   Stripe's whole list of the record's transfers shows none, and once the attempt's last call is an hour old.
//! - **The ledger's order** ([`ledger_applies`]): each reserve, close and reopen a room sends the pilot's ledger carries
//!   that record's next sequence number, and the ledger applies one only if no later one for the record has been applied,
//!   so a close that was overtaken by a reopen never lands after it.

use crate::payment_operator::{
    operator_is_party, DisputeSeen, OutcomeMove, SettleMove, TransferFound, TransferKept,
    REVIEW_DISPUTE_LOST, REVIEW_REFUNDED_OUTSIDE, SETTLE_WAIT_MS,
};
use crate::payment_refunds::{RefundFacts, RefundStage};
use crate::payment_release::{TransferStage, REVIEW_TRANSFER_UNKNOWN};
use crate::payments::{PaymentRefusal, Status, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED};

/// Why an operator closes a record. The architect's codes, reviewable.
pub const CLOSE_REASONS: [&str; 3] = ["reviewed", "loss_absorbed", "other"];

/// A close's reason code, if it's one of [`CLOSE_REASONS`].
pub fn close_reason(reason: &str) -> Option<&'static str> {
    CLOSE_REASONS.into_iter().find(|r| *r == reason)
}

/// What holds a record with a transfer made in review that only a close ends: the money the transfer came from is in doubt.
pub const CLOSABLE_WITH_TRANSFER: [&str; 4] = [
    REVIEW_REFUNDED_OUTSIDE,
    REVIEW_PAYMENT_FAILED,
    REVIEW_AMOUNT_MISMATCH,
    REVIEW_DISPUTE_LOST,
];

/// What holds a record with no transfer made in review that only a close ends: the debit failed after funding, the charge
/// was refunded in Stripe's Dashboard, the charge was for another amount than the record's, or a dispute was lost (slice
/// P8c). The close still needs Stripe to show the payer has their money back: for a lost dispute, the lost amounts with
/// every settled refund covering the whole charge (`lost_covers`).
pub const CLOSABLE_WITHOUT_TRANSFER: [&str; 4] = [
    REVIEW_PAYMENT_FAILED,
    REVIEW_REFUNDED_OUTSIDE,
    REVIEW_AMOUNT_MISMATCH,
    REVIEW_DISPUTE_LOST,
];

/// What a record is held for: its review reason, or, when that is `transfer_outcome_unknown`, the cause kept beside it.
pub fn held_for<'a>(reason: Option<&'a str>, cause: Option<&'a str>) -> Option<&'a str> {
    match reason {
        Some(REVIEW_TRANSFER_UNKNOWN) => cause,
        other => other,
    }
}

/// Whether the record's transfer was made, as the room records it and as a close must find it in Stripe.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseTransfer {
    Made,
    NoneMade,
}

impl CloseTransfer {
    pub fn name(self) -> &'static str {
        match self {
            CloseTransfer::Made => "made",
            CloseTransfer::NoneMade => "none",
        }
    }
}

/// What a close decides on, from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CloseFacts<'a> {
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

/// A close: never by the record's payer or payee (`self_review`); only a record in `needs_review` held for a reason only a
/// close ends ([`CLOSABLE_WITH_TRANSFER`] with the transfer recorded as made, [`CLOSABLE_WITHOUT_TRANSFER`] with none),
/// with no refund of Podster's under way or made and no dispute recorded open (`payment_locked`); the current version
/// (`version_conflict`); and, after a transfer attempt Stripe refused, only once its last call is [`SETTLE_WAIT_MS`] old
/// (`transfer_unclear`). A transfer whose outcome is unknown is settled first. `Ok` names the transfer Stripe's list must
/// show.
pub fn decide_close(facts: &CloseFacts<'_>) -> Result<CloseTransfer, PaymentRefusal> {
    if operator_is_party(facts.operator, facts.payer, facts.payee) {
        return Err(PaymentRefusal::SelfReview);
    }
    if facts.status != Status::NeedsReview
        || facts.refund == RefundStage::Open
        || facts.dispute_status == Some("open")
    {
        return Err(PaymentRefusal::Locked);
    }
    let held = held_for(facts.review_reason, facts.review_cause).unwrap_or_default();
    let (expected, after_refusal) = match facts.transfer {
        TransferStage::Created
            if facts.transfer_id.is_some() && CLOSABLE_WITH_TRANSFER.contains(&held) =>
        {
            (CloseTransfer::Made, false)
        }
        TransferStage::None
            if facts.transfer_id.is_none() && CLOSABLE_WITHOUT_TRANSFER.contains(&held) =>
        {
            (CloseTransfer::NoneMade, false)
        }
        TransferStage::Failed { .. }
            if facts.transfer_id.is_none() && CLOSABLE_WITHOUT_TRANSFER.contains(&held) =>
        {
            (CloseTransfer::NoneMade, true)
        }
        _ => return Err(PaymentRefusal::Locked),
    };
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    if after_refusal && !quiet(facts.last_called_at, facts.now) {
        return Err(PaymentRefusal::TransferUnclear);
    }
    Ok(expected)
}

/// Whether a transfer attempt's last call is old enough that no call still under way can make one after Podster looks.
fn quiet(last_called_at: Option<i64>, now: i64) -> bool {
    last_called_at.is_some_and(|at| now.saturating_sub(at) >= SETTLE_WAIT_MS)
}

/// What Stripe showed a close: how the payer has their money back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseFinding {
    /// The debit failed: the charge failed and the PaymentIntent is canceled, so it can't be paid later.
    PaymentFailed,
    /// The charge was refunded in full, and every refund on it succeeded.
    ChargeRefunded,
    /// Every dispute on the charge was lost, for amounts that with what was refunded cover the whole charge: the card
    /// network gave the payer their money back.
    DisputeLost,
}

impl CloseFinding {
    pub fn name(self) -> &'static str {
        match self {
            CloseFinding::PaymentFailed => "payment_failed",
            CloseFinding::ChargeRefunded => "charge_refunded",
            CloseFinding::DisputeLost => "dispute_lost",
        }
    }
}

/// What a close read from Stripe: the PaymentIntent, the charge, the disputes on it and the refunds of it when there are
/// any, and the record's transfers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CloseRead<'a> {
    pub intent_status: Option<&'a str>,
    pub charge_status: Option<&'a str>,
    pub charge_amount: Option<i64>,
    pub charge_refunded: Option<bool>,
    pub amount_refunded: Option<i64>,
    /// Whether every refund on the charge succeeded and they add up to `amount_refunded`, from a whole list
    /// ([`refunds_settled`]). `false` when the list wasn't read.
    pub refunds_settled: bool,
    /// What the disputes on the charge add up to, from a whole list; `None` when the charge has none.
    pub dispute: Option<DisputeSeen>,
    /// The amounts of the lost disputes on the charge, added up from that whole list ([`lost_amount`]); `None` when any
    /// lost one doesn't say its amount.
    pub lost_disputed: Option<i64>,
    /// What Stripe's whole list of the record's transfers shows.
    pub transfers: TransferFound<'a>,
}

/// Whether Stripe supports the close: the record's transfers listed whole and exactly as the room recorded them (the one
/// it holds, or none, otherwise `transfer_unclear`), no dispute still open, and the payer's money back by one of
/// [`CloseFinding`]'s ways (otherwise `payment_locked`). Nothing here moves money.
pub fn close_finding(
    read: &CloseRead<'_>,
    expected: CloseTransfer,
    transfer_id: Option<&str>,
) -> Result<CloseFinding, PaymentRefusal> {
    let transfers_match = match (expected, read.transfers) {
        (CloseTransfer::Made, TransferFound::One(found)) => transfer_id == Some(found),
        (CloseTransfer::NoneMade, TransferFound::None) => true,
        _ => false,
    };
    if !transfers_match {
        return Err(PaymentRefusal::TransferUnclear);
    }
    if read.dispute == Some(DisputeSeen::Open) {
        return Err(PaymentRefusal::Locked);
    }
    // A PaymentIntent still `requires_payment_method` could be confirmed later: only a canceled one is closed.
    let debit_failed =
        read.intent_status == Some("canceled") && read.charge_status == Some("failed");
    if debit_failed {
        return Ok(CloseFinding::PaymentFailed);
    }
    let charge_amount = read.charge_amount.filter(|amount| *amount > 0);
    let refunded_in_full = read.charge_refunded == Some(true)
        && charge_amount.is_some()
        && read.amount_refunded == charge_amount
        && read.refunds_settled;
    if refunded_in_full {
        return Ok(CloseFinding::ChargeRefunded);
    }
    // A lost dispute for part of the charge gives the payer only that part back: the lost amounts, with what was refunded
    // (every refund settled), must cover the whole charge.
    let covered = lost_covers(
        read.charge_amount,
        read.lost_disputed,
        read.amount_refunded,
        read.refunds_settled,
    );
    if read.dispute == Some(DisputeSeen::Lost) && covered {
        return Ok(CloseFinding::DisputeLost);
    }
    Err(PaymentRefusal::Locked)
}

/// Whether lost disputes give the payer the whole charge back: their amounts (`lost`, [`lost_amount`]) and what was refunded
/// (`amount_refunded`, counted only when every refund of the charge settled, [`refunds_settled`]) cover the charge's whole
/// `amount`. Anything Stripe didn't say is not covered. Used by a close and by the reads' own lost-dispute accounting
/// (`crate::payment_operator::on_dispute_outcome` through [`lost_in_full`]), so a lost dispute for part of a charge never
/// reads as a full refund.
pub fn lost_covers(
    charge_amount: Option<i64>,
    lost: Option<i64>,
    amount_refunded: Option<i64>,
    refunds_settled: bool,
) -> bool {
    let refunded = match amount_refunded {
        Some(0) => Some(0),
        Some(amount) if amount > 0 && refunds_settled => Some(amount),
        _ => None,
    };
    match (charge_amount.filter(|a| *a > 0), lost, refunded) {
        (Some(charge), Some(lost), Some(refunded)) => lost.saturating_add(refunded) >= charge,
        _ => false,
    }
}

/// A lost dispute's move, given whether the lost amounts cover the charge ([`lost_covers`]): refund accounting
/// (`refunded`) only when they do; otherwise the record goes to review for `dispute_lost`, and nothing is refunded.
pub fn lost_in_full(made: OutcomeMove, covered: bool) -> OutcomeMove {
    match made {
        OutcomeMove::Refunded if !covered => OutcomeMove::Review(REVIEW_DISPUTE_LOST),
        other => other,
    }
}

/// Settling a transfer for a record held for a lost dispute, when none was made: refund accounting only when the lost
/// amounts cover the charge; otherwise what the list showed is recorded and the record stays in review.
pub fn settle_in_full(made: SettleMove, covered: bool) -> SettleMove {
    match made {
        SettleMove::LostDispute if !covered => SettleMove::KeepReview(TransferKept::NoneMade),
        other => other,
    }
}

/// The lost disputes' amounts on a charge, added up from Stripe's list of `(status, amount)`; `None` when a lost one
/// doesn't say its amount, or says one that isn't positive.
pub fn lost_amount(items: &[(Option<&str>, Option<i64>)]) -> Option<i64> {
    let mut total: i64 = 0;
    for (status, amount) in items {
        if *status == Some("lost") {
            total = total.saturating_add(amount.filter(|a| *a > 0)?);
        }
    }
    Some(total)
}

/// Whether a close must cancel the record's PaymentIntent first: it still `requires_payment_method`, so it could be
/// confirmed later, and Stripe's read otherwise supports closing it as a failed debit. Canceling moves no money; the
/// close then reads the PaymentIntent again and goes ahead only once it reads `canceled`.
pub fn cancel_first(
    read: &CloseRead<'_>,
    expected: CloseTransfer,
    transfer_id: Option<&str>,
) -> bool {
    read.intent_status == Some("requires_payment_method")
        && close_finding(
            &CloseRead {
                intent_status: Some("canceled"),
                ..*read
            },
            expected,
            transfer_id,
        ) == Ok(CloseFinding::PaymentFailed)
}

/// Why a record closed as a failed debit goes back to review when its PaymentIntent later reads `succeeded`: money
/// arrived for a record Podster called final, so its place in the pilot's ledger counts again and an operator decides.
pub const REVIEW_PAID_AFTER_CLOSE: &str = "paid_after_close";

/// Whether a read of a record that's `refunded` after a close (`finding`, what the close found) shows money arriving after
/// all: one closed as a failed debit whose PaymentIntent now reads `succeeded`.
pub fn paid_after_close(
    status: Status,
    finding: Option<&str>,
    intent_status: Option<&str>,
) -> bool {
    status == Status::Refunded
        && finding == Some(CloseFinding::PaymentFailed.name())
        && intent_status == Some("succeeded")
}

/// What one page of Stripe's refunds of a charge adds up to, once settled: the whole list (`has_more` false), each refund
/// `succeeded` with its amount, or `failed` or `canceled`, which Stripe leaves out of the charge's `amount_refunded` and so
/// is left out here too (PR 990's security review). Answers the succeeded refunds' total and how many there were; `None`
/// when the list isn't whole or a refund is still `pending`, `requires_action` or anything else, which can still change
/// what the payer holds.
pub fn settled_refunds(
    items: &[(Option<&str>, Option<i64>)],
    has_more: Option<bool>,
) -> Option<(i64, usize)> {
    if has_more != Some(false) {
        return None;
    }
    let mut total: i64 = 0;
    let mut counted = 0;
    for (status, amount) in items {
        match *status {
            Some("failed" | "canceled") => {}
            Some("succeeded") => {
                total = total.saturating_add(amount.filter(|a| *a > 0)?);
                counted += 1;
            }
            _ => return None,
        }
    }
    Some((total, counted))
}

/// Whether one page of Stripe's refunds of a charge shows them all settled ([`settled_refunds`]): at least one succeeded,
/// and the succeeded ones add up to exactly `amount_refunded`.
pub fn refunds_settled(
    items: &[(Option<&str>, Option<i64>)],
    has_more: Option<bool>,
    amount_refunded: Option<i64>,
) -> bool {
    matches!(settled_refunds(items, has_more), Some((total, counted)) if counted > 0 && amount_refunded == Some(total))
}

/// An operator's refund of a `transfer_failed` record (P7's rules, PR 970's decision 3): an operator, never the payer, who is
/// held to the payer's rule and so refused, but possibly the payee, since a refund gives the payee nothing; only a record
/// in `transfer_failed` whose attempt Stripe refused, with no dispute open and no refund under way (`payment_locked`); the
/// current version (`version_conflict`); and only once the attempt's last call is [`SETTLE_WAIT_MS`] old
/// (`transfer_unclear`). `Ok` is the refund's attempt to make, once Stripe's whole list of the record's transfers shows none.
pub fn decide_failed_transfer_refund(
    facts: &RefundFacts<'_>,
    last_called_at: Option<i64>,
    now: i64,
) -> Result<i64, PaymentRefusal> {
    if !facts.operator {
        return Err(PaymentRefusal::NotAllowed);
    }
    let allowed = facts.caller != facts.payer
        && facts.status == Status::TransferFailed
        && matches!(facts.transfer, TransferStage::Failed { .. })
        && !facts.dispute_open
        && !facts.dispute_lost
        && facts.refund != RefundStage::Open;
    if !allowed {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    if !quiet(last_called_at, now) {
        return Err(PaymentRefusal::TransferUnclear);
    }
    Ok(match facts.refund {
        RefundStage::Failed { attempt } => attempt.saturating_add(1),
        _ => 1,
    })
}

/// One kind of call a room makes to the pilot's ledger for a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LedgerOp {
    Reserve,
    Close,
    Reopen,
}

/// Whether the ledger applies a call for a record, given the latest sequence number it applied for that record (`stored`)
/// and the call's own (`incoming`). A call carrying a number applies when it's at least the latest: an equal one is the same
/// call repeated, and a lower one was overtaken by a later call, such as a close sent before a reopen that reached the
/// ledger first. A call with no number (one from before the ledger kept them) applies only to a record that has none yet,
/// except a reopen, which always does: counting the money again fails closed.
pub fn ledger_applies(op: LedgerOp, stored: Option<i64>, incoming: Option<i64>) -> bool {
    match (stored, incoming) {
        (_, Some(seq)) => seq >= 1 && stored.is_none_or(|latest| seq >= latest),
        (None, None) => true,
        (Some(_), None) => op == LedgerOp::Reopen,
    }
}
