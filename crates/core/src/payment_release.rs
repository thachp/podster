//! Releasing a funded task's payment and the transfer that follows (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 3.5
//! and 4.4; slice P6). No I/O.
//!
//! - **The payer approves** ([`decide_release`]): only the record's payer, only a `funded` record with no open dispute,
//!   only a task `completed` by `verify_task` of its exact submission, and only when that approval was independent of the
//!   payee: neither the payee, nor controlled by the payee, nor by someone the room can't name, nor, for a task offered to
//!   an agent, that agent (slice P5b). Decision 186's
//!   self-reviewed merge never extends to money. Approving moves no money: the record becomes `release_approved`.
//! - **An operator confirms** ([`decide_confirm`]): never one who is the record's payer or payee. Only then is the
//!   transfer made. Before it, Podster reads the PaymentIntent and the payee's account again ([`gate_transfer`]): a charge
//!   that isn't `succeeded` for exactly the record's amount, or a payee who is no longer approved and ready on the account
//!   locked at funding, sends the record to `needs_review` with the payee unchanged, and nothing moves (ruling 43: nothing
//!   is transferred until the charge has succeeded).
//! - **One transfer per attempt.** Each attempt has its own Stripe idempotency key ([`transfer_step`]), committed before
//!   the call. A definite refusal from Stripe ([`transfer_outcome`]) means no transfer was made: `transfer_failed`, and
//!   only an operator's confirm tries again, as a new attempt. Anything else (no answer, a 5xx, a 409 or 429, an answer
//!   that isn't the transfer asked for) is an unknown outcome: the record stays `release_confirmed` and a confirm repeats
//!   the same attempt, the same key, so Stripe answers the transfer it made, if it made one. Past
//!   [`TRANSFER_REPLAY_MS`] Stripe may have forgotten the key, so the record goes to `needs_review`
//!   ([`REVIEW_TRANSFER_UNKNOWN`]) for an operator to settle in Stripe's Dashboard, and no new key is ever tried.

use crate::payments::{PaymentRefusal, Status, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED};
use crate::TaskStatus;

/// Why a record is in `needs_review` when the payee, read again before the transfer, is no longer approved and ready on the
/// account locked at funding.
pub const REVIEW_PAYEE_NOT_READY: &str = "payee_not_ready";
/// Why a record is in `needs_review` when a transfer's outcome stayed unknown longer than Stripe keeps its key.
pub const REVIEW_TRANSFER_UNKNOWN: &str = "transfer_outcome_unknown";
/// How long a transfer attempt's idempotency key is repeated. Stripe keeps a key at least 24 hours; an hour's margin.
pub const TRANSFER_REPLAY_MS: i64 = 23 * 60 * 60 * 1000;

/// Who approved the task's submission, as the room recorded it at `verify_task`: the approver, the person who controlled
/// them then (a person is their own; an agent's is whoever linked its credential), and the submission approved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Review<'a> {
    pub submission_no: u32,
    pub reviewer: &'a str,
    /// `None` when the room couldn't name the person: an agent whose credential named no linker.
    pub reviewer_person: Option<&'a str>,
}

/// Whether a review is independent of the payee: the approver isn't the payee, and the person who controlled them is
/// known and isn't the payee. An unknown controller fails closed (decision 195).
pub fn independent_of(review: &Review<'_>, payee: &str) -> bool {
    review.reviewer != payee && review.reviewer_person.is_some_and(|person| person != payee)
}

/// The same, for a record whose payee is the person who controls the assignee agent `agent` (slice P5b; decision 282):
/// the approver is neither that person, nor the agent itself, nor any agent that person controls.
pub fn independent_of_payee(review: &Review<'_>, payee: &str, agent: Option<&str>) -> bool {
    independent_of(review, payee) && agent.is_none_or(|agent| review.reviewer != agent)
}

/// What `approveTaskPaymentRelease` decides on, all from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReleaseFacts<'a> {
    pub status: Status,
    pub version: i64,
    pub expected_version: i64,
    pub payer: &'a str,
    /// The payee locked at funding.
    pub payee: Option<&'a str>,
    /// The agent locked with the payee, when the payee is the person who controls the assignee agent (slice P5b).
    pub payee_agent: Option<&'a str>,
    pub dispute_open: bool,
    pub caller: &'a str,
    pub task_status: TaskStatus,
    /// The submission `verify_task` approved, from the task.
    pub approved_submission_no: Option<u32>,
    /// The room's record of that approval, if it kept one.
    pub review: Option<Review<'a>>,
}

/// `approveTaskPaymentRelease`: the payer only, a funded record with no open dispute, the current version, a task completed
/// by an approval of its exact submission, and that approval independent of the payee. `Ok` means the record becomes
/// `release_approved`; nothing moves money.
pub fn decide_release(facts: &ReleaseFacts<'_>) -> Result<(), PaymentRefusal> {
    if facts.caller != facts.payer {
        return Err(PaymentRefusal::NotAllowed);
    }
    if facts.status != Status::Funded || facts.dispute_open {
        return Err(PaymentRefusal::Locked);
    }
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    let review = match (
        facts.task_status,
        facts.approved_submission_no,
        facts.review,
    ) {
        (TaskStatus::Completed, Some(approved), Some(review))
            if review.submission_no == approved =>
        {
            review
        }
        _ => return Err(PaymentRefusal::ReleaseNotReviewed),
    };
    // A funded record always has its payee; one without fails closed as not independent.
    let payee = facts.payee.ok_or(PaymentRefusal::SelfReview)?;
    if !independent_of_payee(&review, payee, facts.payee_agent) {
        return Err(PaymentRefusal::SelfReview);
    }
    Ok(())
}

/// Where a record's transfer stands, from the room's record of its attempts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferStage {
    /// No attempt yet.
    None,
    /// An attempt was committed and its outcome isn't known: no answer, or the room didn't record one. `first_called_at` is
    /// when that attempt's key was first used.
    Unknown { attempt: i64, first_called_at: i64 },
    /// Stripe refused the attempt: no transfer was made.
    Failed { attempt: i64 },
    /// The transfer was made.
    Created,
}

/// What `confirmTaskPaymentRelease` decides on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfirmFacts<'a> {
    pub status: Status,
    pub version: i64,
    pub expected_version: i64,
    pub payer: &'a str,
    pub payee: Option<&'a str>,
    pub dispute_open: bool,
    pub operator: &'a str,
    pub transfer: TransferStage,
    pub now: i64,
}

/// What a confirm does once every row check passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfirmMove {
    /// Read the charge and the payee again, then make transfer attempt `attempt`. `repeat` is true when it's the same
    /// attempt as before, whose outcome is unknown: the same Stripe key, so no second transfer.
    Transfer { attempt: i64, repeat: bool },
    /// The last attempt's outcome stayed unknown past [`TRANSFER_REPLAY_MS`]: `needs_review` with
    /// [`REVIEW_TRANSFER_UNKNOWN`], and no call to Stripe.
    GiveUp,
}

/// `confirmTaskPaymentRelease`, once the caller is known to be an operator: never the record's payer or payee
/// (`self_review`); a record `release_approved`, `transfer_failed` (a new attempt), or `release_confirmed` with an attempt
/// whose outcome is unknown (the same attempt again); no open dispute; the current version.
pub fn decide_confirm(facts: &ConfirmFacts<'_>) -> Result<ConfirmMove, PaymentRefusal> {
    if facts.operator == facts.payer || facts.payee == Some(facts.operator) {
        return Err(PaymentRefusal::SelfReview);
    }
    if facts.dispute_open {
        return Err(PaymentRefusal::Locked);
    }
    let made = match (facts.status, facts.transfer) {
        (Status::ReleaseApproved, TransferStage::None) => ConfirmMove::Transfer {
            attempt: 1,
            repeat: false,
        },
        (Status::TransferFailed, TransferStage::Failed { attempt }) => ConfirmMove::Transfer {
            attempt: attempt.saturating_add(1),
            repeat: false,
        },
        (
            Status::ReleaseConfirmed,
            TransferStage::Unknown {
                attempt,
                first_called_at,
            },
        ) => {
            if facts.now.saturating_sub(first_called_at) >= TRANSFER_REPLAY_MS {
                ConfirmMove::GiveUp
            } else {
                ConfirmMove::Transfer {
                    attempt,
                    repeat: true,
                }
            }
        }
        _ => return Err(PaymentRefusal::Locked),
    };
    if facts.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    Ok(made)
}

/// What Podster read just before a transfer: the PaymentIntent again, and the payee's account again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BeforeTransfer<'a> {
    /// The PaymentIntent's `status`.
    pub intent: Option<&'a str>,
    /// Whether its `amount` and `currency` are exactly the record's.
    pub amount_matches: bool,
    /// Whether it names a charge (`latest_charge`) that the record holds, or can take: a transfer names its charge.
    pub charge_known: bool,
    /// Whether the payee is approved for payouts now and ready by a read of Stripe made for this transfer.
    pub payee_ready: bool,
    /// Whether the account that read is the one locked on the record at funding.
    pub same_account: bool,
    /// Whether Stripe says any of the charge was refunded, by anyone (slice P8): a refund made in Stripe's Dashboard
    /// means the money a transfer would be made from may be gone.
    pub charge_refunded: bool,
}

/// What the reads before a transfer allow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferGate {
    /// Make the transfer.
    Go,
    /// Nothing moves; the record goes to `needs_review` with this reason, the payee unchanged.
    Review(&'static str),
    /// Nothing moves and nothing changes: the charge isn't one Podster may transfer from (`payment_not_funded`).
    Hold,
}

/// Whether the transfer may be made: only from a charge that succeeded for exactly the record's amount (ruling 43), to the
/// payee locked at funding, approved and ready now on that same account (section 3.5, rule 6), and from a charge none of
/// which was refunded (slice P8).
pub fn gate_transfer(read: &BeforeTransfer<'_>) -> TransferGate {
    match read.intent {
        Some("requires_payment_method" | "canceled") => {
            return TransferGate::Review(REVIEW_PAYMENT_FAILED)
        }
        Some("succeeded") => {}
        _ => return TransferGate::Hold,
    }
    if !read.amount_matches {
        return TransferGate::Review(REVIEW_AMOUNT_MISMATCH);
    }
    if !read.charge_known {
        return TransferGate::Hold;
    }
    if read.charge_refunded {
        return TransferGate::Review(crate::payment_operator::REVIEW_REFUNDED_OUTSIDE);
    }
    if !read.payee_ready || !read.same_account {
        return TransferGate::Review(REVIEW_PAYEE_NOT_READY);
    }
    TransferGate::Go
}

/// What a transfer call came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferOutcome {
    /// Stripe answered the transfer asked for: `transferred`.
    Created,
    /// Stripe refused it, or nothing was sent: no transfer exists. `transfer_failed`.
    Failed,
    /// It may or may not exist: the record stays `release_confirmed`, and the same attempt is repeated.
    Unknown,
}

/// How a transfer call ended. `status` is Stripe's HTTP status, `None` when no answer came; `error_type` is the `type` of
/// Stripe's error answer, if any; `sent` is false when the client refused to send it; `answer_ok` whether a 2xx answer was
/// the transfer asked for. A 4xx other than 409 (a request still running under the same key) and 429 (rate limited) is a
/// definite refusal, which Stripe replays for the key and which made nothing, unless its type is `idempotency_error`: that
/// says the key was refused, not what became of the transfer it first made, so it's unknown. Everything else is unknown.
pub fn transfer_outcome(
    sent: bool,
    status: Option<u16>,
    error_type: Option<&str>,
    answer_ok: bool,
) -> TransferOutcome {
    if !sent {
        return TransferOutcome::Failed;
    }
    if error_type == Some("idempotency_error") {
        return TransferOutcome::Unknown;
    }
    match status {
        Some(200..=299) if answer_ok => TransferOutcome::Created,
        Some(code) if (400..500).contains(&code) && code != 409 && code != 429 => {
            TransferOutcome::Failed
        }
        _ => TransferOutcome::Unknown,
    }
}

/// The reason a record goes to `needs_review` with, given where its transfer stands: once an attempt was made whose
/// outcome isn't known, or a transfer exists, the reason is always [`REVIEW_TRANSFER_UNKNOWN`], so an operator settles the
/// transfer (by its kept attempt and key) before anything else is done to the money. Otherwise `reason` as it is.
pub fn review_reason_for(reason: &'static str, transfer: TransferStage) -> &'static str {
    match transfer {
        TransferStage::Unknown { .. } | TransferStage::Created => REVIEW_TRANSFER_UNKNOWN,
        TransferStage::None | TransferStage::Failed { .. } => reason,
    }
}

/// The Stripe idempotency step for a record's `attempt`th transfer.
pub fn transfer_step(attempt: i64) -> String {
    format!("transfer_{attempt}")
}
