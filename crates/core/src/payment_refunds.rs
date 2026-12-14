//! Cancellation, refunds and the room's sweeps for a task's payment (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 2.4
//! and the owner's answer to question 8; slice P7). No I/O.
//!
//! - **Before acceptance a refund is the payer's** ([`decide_refund`]): a `funded` record whose task was never accepted,
//!   or one an operator holds because the payee declined, left, or the task moved before its money came in. A cancel
//!   before acceptance refunds in full by itself ([`on_task_change`]), and so does an offer still not accepted
//!   [`OFFER_REFUND_MS`] after funding ([`sweep`]).
//! - **After acceptance nothing moves by itself.** A cancel, a material change of the instructions, the payee giving the
//!   task back or leaving the room sends a `funded` record to `needs_review`, never to a refund or a release: an operator
//!   decides, and refunds through the same route.
//! - **The sweeps never release money.** A submission no one reviewed in [`REVIEW_SWEEP_MS`], or a funded record still
//!   neither released, refunded nor in review [`FUNDED_SWEEP_MS`] after funding, goes to `needs_review`.
//! - **No refund while a transfer may exist** (PR 956's review): an attempt whose outcome is unknown, a transfer made, or
//!   a release an operator confirmed refuses every refund, the payer's, an operator's and the sweeps' alike. An open
//!   dispute holds the record too (section 2.4): Stripe answers a dispute, not a refund.
//! - **One refund per attempt.** Each attempt has its own Stripe idempotency key ([`refund_step`]), committed before the
//!   call, and is repeated under that key while its outcome is unknown, for at most [`REFUND_REPLAY_MS`]; then the record
//!   goes to `needs_review` ([`REVIEW_REFUND_UNKNOWN`]). A definite refusal leaves `needs_review` ([`REVIEW_REFUND_FAILED`]),
//!   and only an operator tries again, as a new attempt. Refunded means Podster read the refund back as `succeeded`.

use crate::payment_release::{TransferStage, REVIEW_TRANSFER_UNKNOWN};
use crate::payments::{
    PaymentRefusal, Status, DAY_MS, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use crate::TaskStatus;

/// An offer still not accepted this long after funding refunds in full (question 8: "an offer not accepted within 7 days
/// refunds").
pub const OFFER_REFUND_MS: i64 = 7 * DAY_MS;
/// A submission still not reviewed this long after it was made goes to `needs_review` (question 8's 14-day rule).
pub const REVIEW_SWEEP_MS: i64 = 14 * DAY_MS;
/// A funded record still neither released, refunded nor in review this long after funding goes to `needs_review`
/// (question 4's 30-day end).
pub const FUNDED_SWEEP_MS: i64 = 30 * DAY_MS;
/// While a record holds money, it's read again this often even with no nudge, so a dispute or a late failure of its charge
/// is seen: Stripe's dispute events name the dispute, which no index routes.
pub const HOLDING_RECHECK_MS: i64 = 6 * 60 * 60 * 1000;
/// How long a refund attempt's idempotency key is repeated. Stripe keeps a key at least 24 hours; an hour's margin.
pub const REFUND_REPLAY_MS: i64 = 23 * 60 * 60 * 1000;

/// The task was canceled after it was accepted.
pub const REVIEW_CANCELED_AFTER_ACCEPT: &str = "canceled_after_accept";
/// The task's instructions or acceptance criteria changed materially after it was accepted.
pub const REVIEW_CHANGED_AFTER_ACCEPT: &str = "changed_after_accept";
/// The locked payee declined the funded offer (ruling 48's way out). Never accepted: the payer may refund.
pub const REVIEW_PAYEE_DECLINED: &str = "payee_declined";
/// The locked payee gave back the task they had accepted.
pub const REVIEW_PAYEE_RELEASED: &str = "payee_released";
/// The locked payee left the room before accepting. Never accepted: the payer may refund.
pub const REVIEW_PAYEE_LEFT: &str = "payee_left";
/// The locked payee left the room after accepting.
pub const REVIEW_PAYEE_LEFT_AFTER_ACCEPT: &str = "payee_left_after_accept";
/// The payer left the room while the record held their money.
pub const REVIEW_PAYER_LEFT: &str = "payer_left";
/// The money came in after the task stopped being offered to the locked payee (canceled, declined, or the payee left
/// while Checkout was open). Never accepted: the payer may refund.
pub const REVIEW_TASK_MOVED: &str = "task_moved_before_funding";
/// The 14-day sweep: a submission nobody reviewed.
pub const REVIEW_UNREVIEWED: &str = "unreviewed_fourteen_days";
/// The 30-day sweep: a funded record neither released, refunded nor in review.
pub const REVIEW_FUNDED_30_DAYS: &str = "funded_thirty_days";
/// The 7-day sweep found an offer to refund, but a refund couldn't start.
pub const REVIEW_OFFER_EXPIRED: &str = "offer_expired";
/// Stripe refused a refund, or read one back as failed or canceled.
pub const REVIEW_REFUND_FAILED: &str = "refund_failed";
/// A refund attempt's outcome stayed unknown longer than Stripe keeps its key.
pub const REVIEW_REFUND_UNKNOWN: &str = "refund_outcome_unknown";

/// The reasons that say the task was never accepted under this funding, so the payer may still refund.
pub const PAYER_REFUNDABLE: [&str; 3] =
    [REVIEW_PAYEE_DECLINED, REVIEW_PAYEE_LEFT, REVIEW_TASK_MOVED];
/// The reasons no refund here may follow: no charge to refund, a charge for another amount than the record's (a full
/// refund of it isn't the record's to make, PR 966's review), or a transfer or refund that may already exist. An operator
/// settles them in Stripe's Dashboard. Nor a charge already refunded there, or charged back by a lost dispute (slice P8).
pub const NEVER_REFUNDED: [&str; 6] = [
    REVIEW_PAYMENT_FAILED,
    REVIEW_AMOUNT_MISMATCH,
    REVIEW_TRANSFER_UNKNOWN,
    REVIEW_REFUND_UNKNOWN,
    crate::payment_operator::REVIEW_REFUNDED_OUTSIDE,
    // A charge the payer took back by a lost dispute: Podster never refunds it again (PR 970's delta review).
    crate::payment_operator::REVIEW_DISPUTE_LOST,
];

/// Why a refund was asked for. The route's are a person's; the others are Podster's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundCause {
    /// The payer, through the refund route.
    Payer,
    /// An operator, through the refund route.
    Operator,
    /// The task was canceled before it was accepted.
    Canceled,
    /// The 7-day sweep: an offer not accepted.
    OfferExpired,
}

impl RefundCause {
    pub fn name(self) -> &'static str {
        match self {
            RefundCause::Payer => "payer",
            RefundCause::Operator => "operator",
            RefundCause::Canceled => "canceled_before_accept",
            RefundCause::OfferExpired => "offer_expired",
        }
    }
}

/// Where a record's refund stands, from the room's record of its attempts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundStage {
    /// No attempt yet.
    None,
    /// An attempt was committed and hasn't failed: under way, or made.
    Open,
    /// Stripe refused attempt `attempt`, or read it back as failed: no refund exists from it.
    Failed { attempt: i64 },
}

/// Whether a transfer may exist for the record: an attempt whose outcome is unknown, or one made. Either refuses a refund
/// until an operator has settled it (PR 956's review).
pub fn transfer_may_exist(transfer: TransferStage) -> bool {
    matches!(
        transfer,
        TransferStage::Unknown { .. } | TransferStage::Created
    )
}

/// Whether the funded task was never accepted: the room recorded no acceptance under this funding (`ever_accepted`, step
/// 99's `task_payment_acceptance`, kept whatever the task did after), and the task isn't accepted or later now. Its
/// current state alone isn't enough: a task accepted, then canceled, given back or re-offered, was accepted (PR 966's
/// review).
pub fn never_accepted(ever_accepted: bool, task_status: TaskStatus) -> bool {
    !ever_accepted
        && matches!(
            task_status,
            TaskStatus::Open | TaskStatus::Offered | TaskStatus::Canceled
        )
}

/// What `refundTaskPayment` decides on, all from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RefundFacts<'a> {
    pub status: Status,
    pub version: i64,
    pub expected_version: i64,
    pub payer: &'a str,
    pub caller: &'a str,
    /// Whether the caller is one of the deployment's `OPERATORS`.
    pub operator: bool,
    pub task_status: TaskStatus,
    /// Whether the room recorded the task accepted under this funding, at any time.
    pub ever_accepted: bool,
    pub review_reason: Option<&'a str>,
    pub dispute_open: bool,
    /// Whether a dispute on the charge is recorded lost (slice P8c): the payer took some of it back through the card network,
    /// so a full refund would pay them twice. Only an operator's refund of the remainder
    /// (`crate::payment_remainder`) gives back what's left.
    pub dispute_lost: bool,
    /// Whether an operator confirmed the record's release.
    pub release_confirmed: bool,
    pub transfer: TransferStage,
    pub refund: RefundStage,
}

/// `refundTaskPayment`: the payer before acceptance, or an operator before any confirmed release. An operator who is the
/// payer is held to the payer's rule; one who is the payee may refund, since a refund gives the payee nothing. Never while
/// a transfer may exist, a dispute is open or was lost (slice P8c), or a refund is under way. Answers the attempt to make.
pub fn decide_refund(facts: &RefundFacts<'_>) -> Result<i64, PaymentRefusal> {
    let as_payer = facts.caller == facts.payer;
    if !as_payer && !facts.operator {
        return Err(PaymentRefusal::NotAllowed);
    }
    if transfer_may_exist(facts.transfer)
        || facts.release_confirmed
        || facts.dispute_open
        || facts.dispute_lost
        || facts.refund == RefundStage::Open
    {
        return Err(PaymentRefusal::Locked);
    }
    let reason = facts.review_reason.unwrap_or_default();
    let allowed = if as_payer {
        let before_acceptance = never_accepted(facts.ever_accepted, facts.task_status);
        before_acceptance
            && (facts.status == Status::Funded
                || (facts.status == Status::NeedsReview && PAYER_REFUNDABLE.contains(&reason)))
    } else {
        matches!(facts.status, Status::Funded | Status::ReleaseApproved)
            || (facts.status == Status::NeedsReview && !NEVER_REFUNDED.contains(&reason))
    };
    if !allowed {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    Ok(match facts.refund {
        RefundStage::Failed { attempt } => attempt.saturating_add(1),
        _ => 1,
    })
}

/// Whether Podster itself may start a refund of a record in `status` (a cancel before acceptance, the 7-day sweep): only a
/// `funded` record, with no transfer that may exist, no open dispute, no dispute recorded lost (slice P8c: a full refund
/// would pay the payer twice) and no refund already under way or failed.
pub fn auto_refund_allowed(
    status: Status,
    transfer: TransferStage,
    dispute_open: bool,
    dispute_lost: bool,
    refund: RefundStage,
) -> bool {
    status == Status::Funded
        && !transfer_may_exist(transfer)
        && !dispute_open
        && !dispute_lost
        && refund == RefundStage::None
}

/// Something that happened to a paid task, as the room's task commands and departures see it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskChange {
    /// `cancel_task`.
    Canceled,
    /// `update_task` changed the instructions or acceptance criteria of an accepted task, which goes back to `offered`.
    MaterialChange,
    /// The payee's `decline_task`.
    Declined,
    /// The payee's `release_task`.
    Released,
    /// The locked payee left the room.
    PayeeLeft,
    /// The payer left the room.
    PayerLeft,
}

/// What a task change does to the task's payment record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeEffect {
    /// Nothing.
    Nothing,
    /// A full refund, started by Podster: a cancel before acceptance.
    Refund,
    /// `needs_review` with this reason: an operator decides.
    Review(&'static str),
    /// Checkout may still be paid: read the record again now, so money that came in for a task that moved is seen
    /// ([`funded_read`]).
    ReadNow,
}

/// What `change` does to a record in `status`, `accepted` saying whether the task was accepted, or later, before it. Only
/// a `funded` record moves; one already held (`needs_review`, `disputed`), being refunded or released keeps its state, and
/// one whose Checkout is open is read again. Never a release.
pub fn on_task_change(status: Status, accepted: bool, change: TaskChange) -> ChangeEffect {
    match status {
        Status::CheckoutOpen => ChangeEffect::ReadNow,
        Status::Funded => match change {
            TaskChange::Canceled if accepted => ChangeEffect::Review(REVIEW_CANCELED_AFTER_ACCEPT),
            TaskChange::Canceled => ChangeEffect::Refund,
            TaskChange::MaterialChange => ChangeEffect::Review(REVIEW_CHANGED_AFTER_ACCEPT),
            TaskChange::Declined => ChangeEffect::Review(REVIEW_PAYEE_DECLINED),
            TaskChange::Released => ChangeEffect::Review(REVIEW_PAYEE_RELEASED),
            TaskChange::PayeeLeft if accepted => {
                ChangeEffect::Review(REVIEW_PAYEE_LEFT_AFTER_ACCEPT)
            }
            TaskChange::PayeeLeft => ChangeEffect::Review(REVIEW_PAYEE_LEFT),
            TaskChange::PayerLeft => ChangeEffect::Review(REVIEW_PAYER_LEFT),
        },
        _ => ChangeEffect::Nothing,
    }
}

/// What a read that found the money in does, given whether the task is still offered to the locked payee: `funded`, or,
/// when the task moved while Checkout was open, `needs_review` with [`REVIEW_TASK_MOVED`], so an operator or the payer
/// refunds it. Never funded for a task no one can accept.
pub fn funded_read(still_offered_to_payee: bool) -> Result<(), &'static str> {
    if still_offered_to_payee {
        Ok(())
    } else {
        Err(REVIEW_TASK_MOVED)
    }
}

/// What a sweep does to a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SweepMove {
    Nothing,
    /// The 7-day rule: a full refund of an offer never accepted.
    Refund,
    /// `needs_review` with this reason. Never a release.
    Review(&'static str),
}

/// The facts a sweep decides on: the record's state, when it was funded, its task's state, and when the task's latest
/// submission was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SweepFacts {
    pub status: Status,
    pub funded_at: Option<i64>,
    pub task_status: TaskStatus,
    /// Whether the room recorded the task accepted under this funding, at any time: an offer once accepted is never the
    /// 7-day rule's.
    pub ever_accepted: bool,
    pub submitted_at: Option<i64>,
}

/// The room alarm's sweeps (question 8 and question 4's 30-day end). Only a `funded` record is swept: one in review, being
/// refunded, released or disputed is already an operator's or on its way. An offer not accepted [`OFFER_REFUND_MS`] after
/// funding refunds; a submission not reviewed in [`REVIEW_SWEEP_MS`] goes to `needs_review`; anything else still funded
/// [`FUNDED_SWEEP_MS`] after funding goes to `needs_review`. No sweep ever releases money.
pub fn sweep(facts: &SweepFacts, now: i64) -> SweepMove {
    if facts.status != Status::Funded {
        return SweepMove::Nothing;
    }
    let Some(funded_at) = facts.funded_at else {
        return SweepMove::Nothing;
    };
    if facts.task_status == TaskStatus::Offered
        && !facts.ever_accepted
        && now >= funded_at.saturating_add(OFFER_REFUND_MS)
    {
        return SweepMove::Refund;
    }
    if facts.task_status == TaskStatus::Submitted
        && facts
            .submitted_at
            .is_some_and(|at| now >= at.saturating_add(REVIEW_SWEEP_MS))
    {
        return SweepMove::Review(REVIEW_UNREVIEWED);
    }
    if now >= funded_at.saturating_add(FUNDED_SWEEP_MS) {
        return SweepMove::Review(REVIEW_FUNDED_30_DAYS);
    }
    SweepMove::Nothing
}

/// When a sweep will next act on a record, for the alarm: the earliest deadline that applies to it now, or `None` when
/// none can.
pub fn next_sweep_at(facts: &SweepFacts) -> Option<i64> {
    if facts.status != Status::Funded {
        return None;
    }
    let funded_at = facts.funded_at?;
    let mut due = funded_at.saturating_add(FUNDED_SWEEP_MS);
    if facts.task_status == TaskStatus::Offered && !facts.ever_accepted {
        due = due.min(funded_at.saturating_add(OFFER_REFUND_MS));
    }
    if facts.task_status == TaskStatus::Submitted {
        if let Some(at) = facts.submitted_at {
            due = due.min(at.saturating_add(REVIEW_SWEEP_MS));
        }
    }
    Some(due)
}

/// What a refund call decides, before anything is sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallMove {
    /// Send the attempt, under its key.
    Call,
    /// Not a record to call for any more: leave it.
    Skip,
    /// `needs_review` with this reason, and nothing sent.
    Review(&'static str),
}

/// Whether a committed refund attempt is sent now: only for a record still `refund_pending` with no transfer that may
/// exist, and only while Stripe still keeps the attempt's key, counted from its first call.
pub fn refund_call(
    status: Status,
    transfer: TransferStage,
    first_called_at: Option<i64>,
    now: i64,
) -> CallMove {
    if status != Status::RefundPending {
        return CallMove::Skip;
    }
    if transfer_may_exist(transfer) {
        return CallMove::Review(REVIEW_TRANSFER_UNKNOWN);
    }
    if first_called_at.is_some_and(|at| now.saturating_sub(at) >= REFUND_REPLAY_MS) {
        return CallMove::Review(REVIEW_REFUND_UNKNOWN);
    }
    CallMove::Call
}

/// What a refund call came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundOutcome {
    /// Stripe answered the refund asked for: it exists, and is read back.
    Created,
    /// Stripe refused it, or nothing was sent: no refund exists from this attempt.
    Failed,
    /// It may or may not exist: the same attempt is repeated under its key.
    Unknown,
}

/// How a refund call ended, as `crate::payment_release::transfer_outcome` reads a transfer's: a definite 4xx (not 409,
/// not 429, not an `idempotency_error`) made nothing; a 2xx that is the refund asked for made it; anything else is unknown.
pub fn refund_outcome(
    sent: bool,
    status: Option<u16>,
    error_type: Option<&str>,
    answer_ok: bool,
) -> RefundOutcome {
    match crate::payment_release::transfer_outcome(sent, status, error_type, answer_ok) {
        crate::payment_release::TransferOutcome::Created => RefundOutcome::Created,
        crate::payment_release::TransferOutcome::Failed => RefundOutcome::Failed,
        crate::payment_release::TransferOutcome::Unknown => RefundOutcome::Unknown,
    }
}

/// What a read of the refund does to a `refund_pending` record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundRead {
    /// Still pending at Stripe (or waiting on the payer's bank): read again later.
    Pending,
    /// Read back as `succeeded`: `refunded`, final.
    Refunded,
    /// Read back as `failed` or `canceled`: `needs_review` with [`REVIEW_REFUND_FAILED`].
    Failed,
}

/// What Stripe's refund `status` means. Anything not known is still pending.
pub fn observe_refund(stripe_status: Option<&str>) -> RefundRead {
    match stripe_status {
        Some("succeeded") => RefundRead::Refunded,
        Some("failed" | "canceled") => RefundRead::Failed,
        _ => RefundRead::Pending,
    }
}

/// What a dispute found on a record's charge does (section 2.4, question 7).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisputeMove {
    /// Before release: the record becomes `disputed`, which holds any release, and an operator decides.
    Hold,
    /// The dispute is only recorded (`dispute_status` `open`): after release, during a transfer attempt, or on a record
    /// already held or being refunded. Nothing is reversed.
    Record,
    /// Already recorded, or a record without money.
    Nothing,
}

/// What a read that found the charge disputed does to a record in `status`, `recorded` saying whether a dispute is
/// already on it.
pub fn on_dispute(status: Status, recorded: bool) -> DisputeMove {
    if recorded {
        return DisputeMove::Nothing;
    }
    match status {
        Status::Funded | Status::ReleaseApproved => DisputeMove::Hold,
        Status::Budgeted | Status::CheckoutOpen | Status::Refunded | Status::PaidOut => {
            DisputeMove::Nothing
        }
        _ => DisputeMove::Record,
    }
}

/// Whether a record in `status` holds money, and is read again every [`HOLDING_RECHECK_MS`].
pub fn holds_money(status: Status) -> bool {
    matches!(
        status,
        Status::Funded
            | Status::ReleaseApproved
            | Status::ReleaseConfirmed
            | Status::Transferred
            | Status::TransferFailed
            | Status::NeedsReview
            | Status::Disputed
            | Status::RefundPending
    )
}

/// Whether a read lists the record's charge and its disputes: while it holds money, and, whatever its status, while a
/// dispute is recorded open on it, so a won or lost outcome is still recorded on a record already `refunded` (PR 1202's
/// review: a dispute recorded while a refund was pending would otherwise stay open forever and hold the room). Reading
/// moves no money.
pub fn reads_charge(status: Status, dispute_open: bool) -> bool {
    dispute_open || holds_money(status)
}

/// The due time after a settled read of a record with a dispute recorded open: every [`HOLDING_RECHECK_MS`] until the
/// dispute is recorded won or lost, whatever the record's status. `None` once no dispute is open.
pub fn dispute_recheck_after(dispute_open: bool, started: i64) -> Option<i64> {
    dispute_open.then(|| started.saturating_add(HOLDING_RECHECK_MS))
}

/// The due time after a read that settled a record: every [`crate::payments::OPEN_RECHECK_MS`] while it waits on Stripe
/// (Checkout open, or a refund pending), every [`HOLDING_RECHECK_MS`] while it holds money, or not at all.
pub fn recheck_after(status: Status, waits_on_stripe: bool, started: i64) -> Option<i64> {
    if waits_on_stripe || status == Status::RefundPending {
        Some(started.saturating_add(crate::payments::OPEN_RECHECK_MS))
    } else if holds_money(status) {
        Some(started.saturating_add(HOLDING_RECHECK_MS))
    } else {
        None
    }
}

/// The Stripe idempotency step for a record's `attempt`th refund.
pub fn refund_step(attempt: i64) -> String {
    format!("refund_{attempt}")
}
