//! Operator controls and the reconciliation that feeds them (issue 846, docs/spec/PAID-TASKS.md sections 2.4, 3.5 and 6;
//! slice P8). No I/O.
//!
//! - **The queue** ([`in_queue`]): records an operator must look at, `needs_review`, `disputed`, `transfer_failed`,
//!   `release_approved` (awaiting a confirm) and `release_confirmed` (a transfer whose outcome isn't known yet, disputed
//!   or not), oldest first, by a cursor of the time and the record's ID ([`parse_cursor`]).
//! - **Settling a transfer whose outcome is unknown** ([`decide_settle`], [`classify_transfers`]): only a record whose
//!   attempt may have made one, never by its payer or payee, and only once its last call is an hour old. Podster lists
//!   the transfers Stripe holds for the record's `transfer_group`: exactly one that is the transfer asked for is recorded
//!   and the record becomes `transferred`; none at all sends it to `transfer_failed`, so a confirm tries again as a new
//!   attempt; anything else is unclear and changes nothing.
//! - **Disputes closing** ([`dispute_from_statuses`], [`on_dispute_outcome`]): a dispute is open until Stripe says every
//!   dispute on the charge is won or lost. A won dispute on a held record sends it to review, never straight back to
//!   `funded`; a lost one before any transfer is the payer's money back through the card network, so the record is
//!   `refunded` for accounting and nothing is reversed; after a transfer it is only recorded.
//! - **Back to funded** ([`decide_resume`]): an operator, never the payer or payee, with a reason code, only from
//!   `needs_review` with no transfer that may exist, no refund under way or failed, no open or lost dispute, and a reason
//!   that doesn't say the money itself is in doubt.
//! - **Money that moved outside Podster** ([`on_outside_refund`], [`after_refund_read`], [`refund_overdue`]): a charge
//!   refunded in Stripe's Dashboard, a refund that fails after it succeeded, and a refund pending past its deadline each
//!   go to `needs_review`. Nothing is refunded, reversed or released by any of them.

use crate::payment_refunds::{
    transfer_may_exist, RefundStage, REVIEW_REFUND_FAILED, REVIEW_REFUND_UNKNOWN,
};
use crate::payment_release::{TransferStage, REVIEW_TRANSFER_UNKNOWN};
use crate::payments::{
    PaymentRefusal, Status, DAY_MS, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use crate::TaskStatus;

/// Why a record is in review when its charge was refunded outside Podster, in Stripe's Dashboard.
pub const REVIEW_REFUNDED_OUTSIDE: &str = "refunded_outside_podster";
/// Why a record is in review when its refund, read as succeeded, later read as failed or canceled.
pub const REVIEW_REFUND_FAILED_LATER: &str = "refund_failed_after_success";
/// Why a record is in review when its refund stayed pending past [`REFUND_PENDING_MS`].
pub const REVIEW_REFUND_OVERDUE: &str = "refund_pending_too_long";
/// Why a held record is in review when Stripe says its dispute was won.
pub const REVIEW_DISPUTE_WON: &str = "dispute_won";
/// The cause kept beside [`REVIEW_TRANSFER_UNKNOWN`] when a lost dispute meets a transfer that may exist.
pub const REVIEW_DISPUTE_LOST: &str = "dispute_lost";

/// How long a refund may stay pending before an operator looks at it. Stripe fails a refund pending on a short balance
/// after 45 days; an ACH refund is pending for days in the ordinary way. The architect's figure, reviewable.
pub const REFUND_PENDING_MS: i64 = 10 * DAY_MS;
/// How long a refunded record's refund is still read, every six hours, since a refund can fail after it succeeded.
pub const REFUND_WATCH_MS: i64 = 30 * DAY_MS;
/// How old an unknown transfer attempt's last call must be before Podster trusts a listing that shows no transfer.
pub const SETTLE_WAIT_MS: i64 = 60 * 60 * 1000;
/// The most records the queue answers in one page.
pub const QUEUE_PAGE: usize = 50;

/// The reasons an operator gives for taking a record from review back to `funded`.
pub const RESUME_REASONS: [&str; 5] = [
    "payee_ready",
    "reviewed",
    "requested",
    "dispute_won",
    "other",
];

/// The review reasons that say the money itself is in doubt: a record held for one of them never goes back to `funded`.
pub const NEVER_RESUMED: [&str; 10] = [
    REVIEW_PAYMENT_FAILED,
    REVIEW_AMOUNT_MISMATCH,
    REVIEW_TRANSFER_UNKNOWN,
    REVIEW_REFUND_UNKNOWN,
    REVIEW_REFUND_FAILED,
    REVIEW_REFUNDED_OUTSIDE,
    REVIEW_REFUND_FAILED_LATER,
    // Money that arrived for a record closed as a failed debit (slice P8b): an operator refunds it, never resumes it.
    crate::payment_close::REVIEW_PAID_AFTER_CLOSE,
    // The agent whose work it pays left the room or is controlled by someone else now (slice P5b): the locked payee is
    // never changed and the new controller never paid, so an operator refunds it.
    crate::agent_payee::REVIEW_PAYEE_CONTROL_CHANGED,
    // A transfer made whose payout never matched ("Paid out"): the money left Podster; an operator looks in Stripe.
    crate::payment_payout::REVIEW_PAYOUT_UNMATCHED,
];

/// Whether a record in this state is on the operators' queue.
pub fn in_queue(status: Status) -> bool {
    matches!(
        status,
        Status::NeedsReview
            | Status::Disputed
            | Status::TransferFailed
            | Status::ReleaseApproved
            | Status::ReleaseConfirmed
    )
}

/// The queue's cursor for the record after which a page starts: its time and its ID.
pub fn cursor_of(since: i64, payment: &str) -> String {
    format!("{since}.{payment}")
}

/// A cursor as [`cursor_of`] makes one, or `None` for anything else. An empty cursor is the start, and is the caller's.
pub fn parse_cursor(cursor: &str) -> Option<(i64, String)> {
    let (since, payment) = cursor.split_once('.')?;
    let since_ok =
        !since.is_empty() && since.len() <= 16 && since.bytes().all(|b| b.is_ascii_digit());
    let payment_ok = payment.len() == 36
        && payment.strip_prefix("pay_").is_some_and(|hex| {
            hex.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        });
    if !since_ok || !payment_ok {
        return None;
    }
    Some((since.parse().ok()?, payment.to_string()))
}

/// Whether a record whose queue time is `since` comes after the cursor, in the queue's order.
pub fn after_cursor(since: i64, payment: &str, cursor: Option<&(i64, String)>) -> bool {
    match cursor {
        None => true,
        Some((at, id)) => (since, payment) > (*at, id.as_str()),
    }
}

/// Whether the operator is the record's payer or payee: an operator never acts on a payment they pay or are paid by.
pub fn operator_is_party(operator: &str, payer: &str, payee: Option<&str>) -> bool {
    operator == payer || payee == Some(operator)
}

/// What settling an unknown transfer decides on, from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SettleFacts<'a> {
    pub status: Status,
    pub version: i64,
    pub expected_version: i64,
    pub payer: &'a str,
    pub payee: Option<&'a str>,
    pub operator: &'a str,
    pub transfer: TransferStage,
    /// When the attempt's key was last sent.
    pub last_called_at: Option<i64>,
    pub now: i64,
}

/// Settling an unknown transfer: never the record's payer or payee (`self_review`); only a record whose attempt's outcome
/// is unknown, `needs_review` or `release_confirmed` (`payment_locked`); the current version; and only once the
/// attempt's last call is [`SETTLE_WAIT_MS`] old, so no call still under way can make one after the listing
/// (`transfer_unclear`). `Ok` means list Stripe's transfers for the record.
pub fn decide_settle(facts: &SettleFacts<'_>) -> Result<(), PaymentRefusal> {
    if operator_is_party(facts.operator, facts.payer, facts.payee) {
        return Err(PaymentRefusal::SelfReview);
    }
    // Only an attempt whose outcome isn't known: a transfer already recorded is known, and what's in doubt about such a
    // record (a refund, a dispute, a charge) isn't the transfer's to settle (PR 970's review).
    let settles = matches!(
        (facts.status, facts.transfer),
        (
            Status::NeedsReview | Status::ReleaseConfirmed,
            TransferStage::Unknown { .. }
        )
    );
    if !settles {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    let quiet = facts
        .last_called_at
        .is_some_and(|at| facts.now.saturating_sub(at) >= SETTLE_WAIT_MS);
    if !quiet {
        return Err(PaymentRefusal::TransferUnclear);
    }
    Ok(())
}

/// One transfer as Stripe's list for the record's `transfer_group` answered it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SeenTransfer<'a> {
    pub id: Option<&'a str>,
    pub object: Option<&'a str>,
    pub livemode: Option<bool>,
    pub amount: Option<i64>,
    pub currency: Option<&'a str>,
    pub destination: Option<&'a str>,
    pub source_transaction: Option<&'a str>,
    pub transfer_group: Option<&'a str>,
}

/// The transfer the record asked for: its amount in USD, to the account locked at funding, from its charge, in its group.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Expected<'a> {
    pub payment: &'a str,
    pub amount: i64,
    pub account: &'a str,
    /// The record's charge, when it holds one. A transfer from another charge is never the one asked for.
    pub charge: Option<&'a str>,
}

/// What Stripe's list of the record's transfers shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferFound<'a> {
    /// Exactly one transfer, and it's the one asked for.
    One(&'a str),
    /// No transfer at all, and Stripe says there are no more.
    None,
    /// Anything else: more than one, one that isn't the one asked for, a page with more, or an answer that isn't a list
    /// of test-mode transfers. Nothing changes.
    Unclear,
}

/// Reads Stripe's list of the record's transfers. `has_more` is the list's own flag.
pub fn classify_transfers<'a>(
    items: &[SeenTransfer<'a>],
    has_more: Option<bool>,
    expected: &Expected<'_>,
) -> TransferFound<'a> {
    if has_more != Some(false) {
        return TransferFound::Unclear;
    }
    match items {
        [] => TransferFound::None,
        [one] => {
            let id = one
                .id
                .filter(|id| id.starts_with("tr_") && id.len() > 3 && id.len() <= 255);
            let matches = one.object == Some("transfer")
                && one.livemode == Some(false)
                && one.amount == Some(expected.amount)
                && one.currency == Some("usd")
                && one.destination == Some(expected.account)
                && one.transfer_group == Some(expected.payment)
                && expected
                    .charge
                    .is_none_or(|charge| one.source_transaction == Some(charge));
            match (id, matches) {
                (Some(id), true) => TransferFound::One(id),
                _ => TransferFound::Unclear,
            }
        }
        _ => TransferFound::Unclear,
    }
}

/// A dispute's state, from every dispute Stripe holds for the record's charge.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisputeSeen {
    Open,
    Won,
    Lost,
}

impl DisputeSeen {
    /// The record's `dispute_status` for it.
    pub fn name(self) -> &'static str {
        match self {
            DisputeSeen::Open => "open",
            DisputeSeen::Won => "won",
            DisputeSeen::Lost => "lost",
        }
    }
}

/// What one page of Stripe's disputes on a charge adds up to, given the list's own `has_more`: a page that doesn't say
/// it's the whole list is open, whatever it holds (PR 970's review), as [`classify_transfers`] takes only a whole list.
pub fn dispute_from_list<'a>(
    statuses: impl IntoIterator<Item = Option<&'a str>>,
    has_more: Option<bool>,
) -> Option<DisputeSeen> {
    if has_more != Some(false) {
        return Some(DisputeSeen::Open);
    }
    dispute_from_statuses(statuses)
}

/// What Stripe's disputes on a charge add up to: none is `None`; any still open is open; otherwise any lost is lost; and
/// only every one won (or an inquiry closed without a chargeback, `warning_closed`) is won. A status Podster doesn't know
/// is open.
pub fn dispute_from_statuses<'a>(
    statuses: impl IntoIterator<Item = Option<&'a str>>,
) -> Option<DisputeSeen> {
    let mut seen = None;
    for status in statuses {
        let one = match status {
            Some("won" | "warning_closed") => DisputeSeen::Won,
            Some("lost") => DisputeSeen::Lost,
            _ => DisputeSeen::Open,
        };
        seen = Some(match (seen, one) {
            (Some(DisputeSeen::Open), _) | (_, DisputeSeen::Open) => DisputeSeen::Open,
            (Some(DisputeSeen::Lost), _) | (_, DisputeSeen::Lost) => DisputeSeen::Lost,
            _ => DisputeSeen::Won,
        });
    }
    seen
}

/// What a dispute that closed does to the record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutcomeMove {
    /// Nothing: no dispute was open on the record, or this outcome is already recorded.
    Nothing,
    /// Record the outcome as the record's `dispute_status`, and nothing else.
    Record,
    /// Record the outcome and send the record to `needs_review` with this reason (or, with a transfer that may exist,
    /// `transfer_outcome_unknown`, keeping this as its cause).
    Review(&'static str),
    /// A lost dispute before any transfer: the card network gave the payer their money back, so the record is `refunded`
    /// for accounting, and its place in the pilot's ledger closes. Nothing is reversed or refunded by Podster.
    Refunded,
}

/// What a dispute's outcome does, given the record as it is and what's recorded of the dispute (`recorded`, its
/// `dispute_status`). Only a dispute recorded open closes; a won one never sends money anywhere.
pub fn on_dispute_outcome(
    status: Status,
    recorded: Option<&str>,
    outcome: DisputeSeen,
    transfer: TransferStage,
    refund: RefundStage,
) -> OutcomeMove {
    if recorded != Some("open") || outcome == DisputeSeen::Open {
        return OutcomeMove::Nothing;
    }
    match outcome {
        DisputeSeen::Won => match status {
            Status::Disputed => OutcomeMove::Review(REVIEW_DISPUTE_WON),
            _ => OutcomeMove::Record,
        },
        DisputeSeen::Lost => {
            if matches!(
                status,
                Status::Transferred | Status::PaidOut | Status::Refunded
            ) {
                return OutcomeMove::Record;
            }
            if transfer_may_exist(transfer) {
                return OutcomeMove::Review(REVIEW_DISPUTE_LOST);
            }
            if refund == RefundStage::Open || status == Status::RefundPending {
                return OutcomeMove::Record;
            }
            OutcomeMove::Refunded
        }
        DisputeSeen::Open => OutcomeMove::Nothing,
    }
}

/// What taking a record from review back to `funded` decides on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResumeFacts<'a> {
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
    pub task_status: TaskStatus,
    pub task_assignee: Option<&'a str>,
    /// Whether the payer and the payee are both still in the room.
    pub both_here: bool,
}

/// Back to `funded`: never the payer or payee (`self_review`); only from `needs_review`, with no transfer that may exist,
/// no refund ever asked for, no open or lost dispute, a reason that doesn't put the money in doubt, the task still the
/// payee's and not canceled, and both people still in the room (`payment_locked`); the current version.
pub fn decide_resume(facts: &ResumeFacts<'_>) -> Result<(), PaymentRefusal> {
    if facts.payee.is_none() || operator_is_party(facts.operator, facts.payer, facts.payee) {
        return Err(PaymentRefusal::SelfReview);
    }
    let reason = facts.review_reason.unwrap_or_default();
    let cause_ok = facts
        .review_cause
        .is_none_or(|cause| !NEVER_RESUMED.contains(&cause));
    let allowed = facts.status == Status::NeedsReview
        && !NEVER_RESUMED.contains(&reason)
        && cause_ok
        && facts.transfer != TransferStage::Created
        && !matches!(facts.transfer, TransferStage::Unknown { .. })
        && facts.refund == RefundStage::None
        && !matches!(facts.dispute_status, Some("open" | "lost"))
        && facts.task_assignee == facts.payee
        && matches!(
            facts.task_status,
            TaskStatus::Offered
                | TaskStatus::Accepted
                | TaskStatus::Submitted
                | TaskStatus::Completed
        )
        && facts.both_here;
    if !allowed {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    Ok(())
}

/// A resume's reason code, if it's one of [`RESUME_REASONS`].
pub fn resume_reason(reason: &str) -> Option<&'static str> {
    RESUME_REASONS.into_iter().find(|r| *r == reason)
}

/// What a read of the charge Stripe says was refunded (`amount_refunded` over zero) does to a record Podster didn't ask
/// to refund: the reason to send it to review with, or `None`. Only a record holding money that isn't already being
/// refunded through Podster, and only once: a record already held for it, by reason or by kept cause, is left alone.
pub fn on_outside_refund(
    status: Status,
    review_reason: Option<&str>,
    review_cause: Option<&str>,
    amount_refunded: i64,
    refund: RefundStage,
) -> Option<&'static str> {
    if amount_refunded <= 0 || refund == RefundStage::Open {
        return None;
    }
    if review_reason == Some(REVIEW_REFUNDED_OUTSIDE)
        || review_cause == Some(REVIEW_REFUNDED_OUTSIDE)
    {
        return None;
    }
    match status {
        Status::Funded
        | Status::ReleaseApproved
        | Status::ReleaseConfirmed
        | Status::Transferred
        | Status::TransferFailed
        | Status::Disputed
        | Status::NeedsReview => Some(REVIEW_REFUNDED_OUTSIDE),
        _ => None,
    }
}

/// What a read of the record's refund does beyond `refund_pending` (slice P7's own move).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundLater {
    Nothing,
    /// The refund succeeded after its deadline sent the record to review: `refunded`, closing its ledger place once.
    Refunded,
    /// The refund failed: `needs_review` with this reason, and the refund's attempt marked failed so an operator may try
    /// again as a new one. A record that was `refunded` takes its place in the pilot's ledger again.
    Failed(&'static str),
}

/// A refund read for a record that's no longer `refund_pending`: one `refunded` whose refund now reads failed or canceled,
/// within its watch, or one in review because its refund stayed pending too long.
pub fn after_refund_read(
    status: Status,
    review_reason: Option<&str>,
    stripe_status: Option<&str>,
) -> RefundLater {
    let failed = matches!(stripe_status, Some("failed" | "canceled"));
    match status {
        Status::Refunded if failed => RefundLater::Failed(REVIEW_REFUND_FAILED_LATER),
        Status::NeedsReview if review_reason == Some(REVIEW_REFUND_OVERDUE) => {
            match stripe_status {
                Some("succeeded") => RefundLater::Refunded,
                _ if failed => RefundLater::Failed(REVIEW_REFUND_FAILED),
                _ => RefundLater::Nothing,
            }
        }
        _ => RefundLater::Nothing,
    }
}

/// Whether a refund asked for at `requested_at` and still pending at `now` has waited past [`REFUND_PENDING_MS`].
pub fn refund_overdue(status: Status, requested_at: Option<i64>, now: i64) -> bool {
    status == Status::RefundPending
        && requested_at.is_some_and(|at| now >= at.saturating_add(REFUND_PENDING_MS))
}

/// When a refunded record's watch ends, from when it was refunded.
pub fn watch_until(refunded_at: i64) -> i64 {
    refunded_at.saturating_add(REFUND_WATCH_MS)
}

/// What settling does once Stripe's list is read, given the cause kept beside `transfer_outcome_unknown` (if the record is
/// in review for one).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettleMove {
    /// The transfer was made, and nothing else is in doubt: `transferred`, closing the record's ledger place once.
    Transferred,
    /// No transfer exists, and nothing else is in doubt: `transfer_failed`, so a confirm tries again as a new attempt.
    Failed,
    /// What Stripe's list showed is recorded (the transfer, or that none was made), and the record stays in
    /// `needs_review` with its kept cause as its reason: settling the transfer never clears a refund, a dispute or a
    /// charge in doubt (PR 970's review). Its ledger place keeps counting.
    KeepReview(TransferKept),
    /// No transfer was made, and the record was held for a lost dispute: the card network gave the payer their money
    /// back, so it's `refunded` for accounting, its ledger place closing once, as a lost dispute before any transfer is.
    LostDispute,
}

/// Whether a cause kept beside `transfer_outcome_unknown` puts the money itself in doubt, so settling the transfer
/// doesn't end the review: the reasons a record is never resumed for, and a lost dispute.
pub fn cause_in_doubt(cause: &str) -> bool {
    NEVER_RESUMED.contains(&cause) || cause == REVIEW_DISPUTE_LOST
}

/// What [`SettleMove::KeepReview`] records of the transfer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferKept {
    Made,
    NoneMade,
}

/// What settling does, from whether Stripe holds the transfer, the record's state, and the cause kept beside its review.
/// Only a cause that puts the money in doubt ([`cause_in_doubt`]) keeps the review (PR 970's delta review).
pub fn settle_move(found: bool, status: Status, cause: Option<&str>) -> SettleMove {
    let kept = if found {
        TransferKept::Made
    } else {
        TransferKept::NoneMade
    };
    match (status, cause) {
        (Status::NeedsReview, Some(REVIEW_DISPUTE_LOST)) if !found => SettleMove::LostDispute,
        (Status::NeedsReview, Some(cause)) if cause_in_doubt(cause) => SettleMove::KeepReview(kept),
        // A harmless cause (such as `payee_not_ready` or `dispute_won`) ends with the transfer's settling.
        _ if found => SettleMove::Transferred,
        _ => SettleMove::Failed,
    }
}

/// The cause to keep beside a review reason: the reason asked for, when the record's transfer made it
/// `transfer_outcome_unknown` instead, so the queue shows a transfer that may exist from a charge that failed or was
/// disputed. `None` when the reason stood as asked.
pub fn kept_cause(asked: &'static str, given: &'static str) -> Option<&'static str> {
    (asked != given).then_some(asked)
}
