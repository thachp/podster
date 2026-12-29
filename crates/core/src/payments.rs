//! A task's payment record: its budget, its funding through Stripe Checkout, and what Podster's own reads of Stripe do to
//! it (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 2.5, 3.1 and 4.4; slice P5). No I/O.
//!
//! - **The states** are section 3.1's. This slice moves a record between `budgeted`, `checkout_open` and `funded`, and
//!   from a funded state to `needs_review` when Stripe reports a debit that failed after funding. Later slices move the
//!   rest. Each move here is a pure function of the record's current state and either a person's command or an
//!   observation Podster read from Stripe, so a late or repeated observation can't move a record backwards.
//! - **Card or ACH** (the owner's decision of 2026-12-04, ruling 43): a funding charge of $1,000 or less is paid by card,
//!   one over $1,000 by ACH Direct Debit (`us_bank_account`). Checkout offers one method, chosen from the locked amount.
//! - **Funded means succeeded.** Only a read of the PaymentIntent that says `succeeded` funds a record. An ACH debit that
//!   is `processing` leaves it `checkout_open`, and `accept_task` keeps refusing `payment_not_funded`. A debit that fails
//!   after Checkout completed sends the record back to `checkout_open` with the fixed code [`FAILURE_PAYMENT_FAILED`], and
//!   the payer may open a new Checkout. One that fails after funding takes it to `needs_review` and holds any release.
//! - **Pilot limits** (section 2.5, the architect's figures, reviewable): a budget of 10 to 500 USD; at most 5,000 USD
//!   reserved and not yet released or refunded across the pilot; at most 3 fundings a day per payer; at most 3 open funded
//!   tasks per payee. Over any of them: `paid_tasks_limit`.

/// The only currency (the owner's answer to question 5).
pub const CURRENCY: &str = "usd";
/// The pilot's smallest budget, in US cents.
pub const MIN_BUDGET_MINOR: i64 = 1_000;
/// The pilot's largest budget, in US cents.
pub const MAX_BUDGET_MINOR: i64 = 50_000;
/// The largest charge paid by card, in US cents: $1,000. Anything over it is paid by ACH Direct Debit (ruling 43).
pub const CARD_MAX_MINOR: i64 = 100_000;
/// What may be reserved and not yet released or refunded across the whole pilot, in US cents.
pub const PILOT_OUTSTANDING_MAX_MINOR: i64 = 500_000;
/// Fundings a payer may start in a day.
pub const PAYER_FUNDINGS_PER_DAY: i64 = 3;
/// Open funded tasks a payee may hold.
pub const PAYEE_OPEN_MAX: i64 = 3;
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// While a record waits on Stripe (a Checkout Session open, or an ACH debit processing), it's read again this often even
/// with no nudge: the reconciliation that catches a lost delivery.
pub const OPEN_RECHECK_MS: i64 = 60 * 60 * 1000;
/// Failed reads in a row after which a record stops being due, until the next nudge (PR 916's review, F4.1).
pub const MAX_FAILED_READS: i64 = 12;
/// The one failure code a debit that failed after Checkout completed leaves on the record. Never Stripe's own text.
pub const FAILURE_PAYMENT_FAILED: &str = "payment_failed";
/// Why a record that was funded is in `needs_review` after Stripe reported its debit failed.
pub const REVIEW_PAYMENT_FAILED: &str = "payment_failed_after_funding";
/// Why a record is in `needs_review` when its PaymentIntent succeeded for another amount or currency than the record
/// locked. Never funded: an operator decides.
pub const REVIEW_AMOUNT_MISMATCH: &str = "payment_amount_mismatch";

/// A payment record's state, section 3.1's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Budgeted,
    CheckoutOpen,
    Funded,
    ReleaseApproved,
    ReleaseConfirmed,
    Transferred,
    PaidOut,
    RefundPending,
    Refunded,
    Disputed,
    TransferFailed,
    NeedsReview,
}

impl Status {
    pub const ALL: [Status; 12] = [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::Funded,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::PaidOut,
        Status::RefundPending,
        Status::Refunded,
        Status::Disputed,
        Status::TransferFailed,
        Status::NeedsReview,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Status::Budgeted => "budgeted",
            Status::CheckoutOpen => "checkout_open",
            Status::Funded => "funded",
            Status::ReleaseApproved => "release_approved",
            Status::ReleaseConfirmed => "release_confirmed",
            Status::Transferred => "transferred",
            Status::PaidOut => "paid_out",
            Status::RefundPending => "refund_pending",
            Status::Refunded => "refunded",
            Status::Disputed => "disputed",
            Status::TransferFailed => "transfer_failed",
            Status::NeedsReview => "needs_review",
        }
    }

    pub fn from_name(name: &str) -> Option<Status> {
        Status::ALL.into_iter().find(|s| s.name() == name)
    }

    /// Final: nothing more happens to it. A room with any record that isn't final can't go public or be deleted
    /// (`payments_open`).
    pub fn is_final(self) -> bool {
        matches!(self, Status::PaidOut | Status::Refunded)
    }
}

/// How Checkout lets the payer pay: one method, from the amount.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Card,
    /// ACH Direct Debit, Stripe's `us_bank_account`.
    UsBankAccount,
}

impl Method {
    /// Stripe's name for it, which is also the contract's `TaskPayment.payment_method`.
    pub fn name(self) -> &'static str {
        match self {
            Method::Card => "card",
            Method::UsBankAccount => "us_bank_account",
        }
    }
}

/// The method for a charge of `amount_minor` US cents: card up to $1,000, ACH Direct Debit over it (ruling 43).
pub fn method_for(amount_minor: i64) -> Method {
    if amount_minor > CARD_MAX_MINOR {
        Method::UsBankAccount
    } else {
        Method::Card
    }
}

/// What everyone else who may read the task sees: whether it's paid and whether it's funded. Funded means Podster read a
/// succeeded payment, and it hasn't been refunded or found failed since.
pub fn summary_funded(status: Status, funded_at: Option<i64>, review_reason: Option<&str>) -> bool {
    funded_at.is_some()
        && !matches!(status, Status::Refunded | Status::RefundPending)
        && !(status == Status::NeedsReview
            && matches!(
                review_reason,
                Some(REVIEW_PAYMENT_FAILED | REVIEW_AMOUNT_MISMATCH)
            ))
}

/// Whether `accept_task` may go through: a task with no payment record, or one whose record is `funded`. Anything else,
/// an ACH debit still processing included, is `payment_not_funded`.
pub fn accept_allowed(status: Option<Status>) -> bool {
    matches!(status, None | Some(Status::Funded))
}

/// A task command that the payee lock bears on (PAID-TASKS.md section 1: the payee is locked when Checkout opens and never
/// changes after funding; PR 955's review, M2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskMove<'a> {
    /// `accept_task`, by this principal.
    Accept { by: &'a str },
    /// `assign_task`: offering the task to this principal.
    Offer { to: &'a str },
    /// `decline_task` or `release_task` by this principal: the task goes back to open, for anyone.
    GiveBack { by: &'a str },
    /// `unassign_task`: the requester or an admin taking the task back to nobody, which is offering it to no one else, so a
    /// locked payee refuses it (TASK-UNASSIGN.md section 5, ruling 132).
    Unassign,
    /// Anything else: the lock doesn't bear on it.
    Other,
}

/// Whether a task command may go through, given its payment record's state and locked payee. While the payee is locked
/// (Checkout open, or funded and not final), only that payee accepts and the task is offered to no one else. Only the
/// locked payee gives it back, and only once the money is in (`funded`) or already held for an operator (`needs_review`,
/// `disputed`): the payee's way out after funding (ruling 48, slice P7), which sends a funded record to `needs_review`
/// (`crate::payment_refunds::on_task_change`). While Checkout is open it isn't given back. Then an accept waits for
/// funding: [`accept_allowed`]. A record locked to an agent's controller is [`task_move_allowed_with`]'s.
pub fn task_move_allowed(
    record: Option<(Status, Option<&str>)>,
    task_move: TaskMove<'_>,
) -> Result<(), PaymentRefusal> {
    task_move_allowed_with(record, None, task_move)
}

/// The same, for a record whose locked payee may be the person who controls the assignee agent (slice P5b; decision 282):
/// `agent` is the agent locked with them. The task is then the agent's: only the agent accepts and the task is offered to
/// no one else, and the agent or its locked person may give it back once the money is in. With no agent, the payee is the
/// assignee, as [`task_move_allowed`] says.
pub fn task_move_allowed_with(
    record: Option<(Status, Option<&str>)>,
    agent: Option<&str>,
    task_move: TaskMove<'_>,
) -> Result<(), PaymentRefusal> {
    let locked = record
        .filter(|(status, _)| *status != Status::Budgeted && !status.is_final())
        .and_then(|(status, payee)| payee.map(|payee| (status, payee)));
    if let Some((status, payee)) = locked {
        let assignee = agent.unwrap_or(payee);
        let held = match task_move {
            TaskMove::Accept { by } => by == assignee,
            TaskMove::Offer { to } => to == assignee,
            TaskMove::GiveBack { by } => {
                (by == assignee || by == payee)
                    && matches!(
                        status,
                        Status::Funded | Status::NeedsReview | Status::Disputed
                    )
            }
            TaskMove::Unassign => false,
            TaskMove::Other => true,
        };
        if !held {
            return Err(PaymentRefusal::Locked);
        }
    }
    if matches!(task_move, TaskMove::Accept { .. }) && !accept_allowed(record.map(|(s, _)| s)) {
        return Err(PaymentRefusal::NotFunded);
    }
    Ok(())
}

/// Why a payment command is refused. `code` and `status` are the API's answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaymentRefusal {
    /// A field isn't what the contract takes, such as another currency.
    InvalidArgument,
    /// The task has no payment record.
    NotFound,
    /// The caller may not do this to this record.
    NotAllowed,
    /// The record's `version` isn't the one named.
    VersionConflict,
    /// The record, or the task, is past the point where this is allowed.
    Locked,
    /// Over a pilot limit.
    Limit,
    /// The payee would be the payer.
    SelfPayment,
    /// No payee who can be paid: none yet, or one who isn't approved or ready.
    PayeeNotReady,
    /// The payer doesn't hold `paid_tasks_payer`.
    PayerNotApproved,
    /// The task's payment hasn't been read as succeeded.
    NotFunded,
    /// A release asked for before the task was completed by an approval of its exact submission (slice P6).
    ReleaseNotReviewed,
    /// The review a release rests on wasn't independent of the payee, or an operator would confirm a release they pay or
    /// are paid by (slice P6).
    SelfReview,
    /// An operator asked to settle a transfer whose outcome Podster can't yet tell from Stripe: its last call is too
    /// recent, or Stripe's list of the record's transfers isn't exactly none or exactly the one asked for (slice P8).
    TransferUnclear,
}

impl PaymentRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            PaymentRefusal::InvalidArgument => "invalid_argument",
            PaymentRefusal::NotFound => "not_found",
            PaymentRefusal::NotAllowed => "not_allowed",
            PaymentRefusal::VersionConflict => "version_conflict",
            PaymentRefusal::Locked => "payment_locked",
            PaymentRefusal::Limit => "paid_tasks_limit",
            PaymentRefusal::SelfPayment => "self_payment",
            PaymentRefusal::PayeeNotReady => "payee_not_ready",
            PaymentRefusal::PayerNotApproved => "payer_not_approved",
            PaymentRefusal::NotFunded => "payment_not_funded",
            PaymentRefusal::ReleaseNotReviewed => "release_not_reviewed",
            PaymentRefusal::SelfReview => "self_review",
            PaymentRefusal::TransferUnclear => "transfer_unclear",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            PaymentRefusal::InvalidArgument => 400,
            PaymentRefusal::NotAllowed
            | PaymentRefusal::SelfPayment
            | PaymentRefusal::PayerNotApproved
            | PaymentRefusal::SelfReview => 403,
            PaymentRefusal::NotFound => 404,
            PaymentRefusal::VersionConflict
            | PaymentRefusal::Locked
            | PaymentRefusal::PayeeNotReady
            | PaymentRefusal::NotFunded
            | PaymentRefusal::ReleaseNotReviewed
            | PaymentRefusal::TransferUnclear => 409,
            PaymentRefusal::Limit => 429,
        }
    }
}

/// A record as a command finds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Found<'a> {
    pub status: Status,
    pub version: i64,
    pub payer: &'a str,
    /// The payee locked when Checkout opened, if it did.
    pub payee: Option<&'a str>,
    /// Whether a Checkout Session is on the record now.
    pub has_session: bool,
    /// Whether a debit failed after Checkout completed (`failure_code` is `payment_failed`).
    pub failed: bool,
    /// Whether the record's Checkout attempt moved on after Stripe refused every create sent under the one before, and
    /// nothing has been sent under it since: no session is being made, and none was.
    pub nothing_sent: bool,
    /// What decides whether a `refunded` record may be set aside from its task ([`decide_remove`]). All false by default.
    pub aside: AsideFacts,
}

/// The facts [`decide_remove`] sets a `refunded` record aside on, all read from the room's own rows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AsideFacts {
    /// The room recorded the task accepted under this record's funding, at any time (`task_payment_acceptance`).
    pub accepted: bool,
    /// A refund Podster made read as succeeded (`refund_status` `succeeded`, its refund `created`), and that refund's watch
    /// row exists and is over (`crate::payment_operator::REFUND_WATCH_MS`): a refund can fail after it succeeded and bring
    /// the money back. A record that reached `refunded` any other way (an operator's close, a lost dispute) has no such
    /// refund, so this is false for it.
    pub refund_settled: bool,
    /// A transfer was made, or an attempt at one recorded (`transfer_id`, `task_payment_transfer`).
    pub transfer: bool,
    /// The charge was ever disputed (`dispute_status` set, open, won or lost).
    pub disputed: bool,
    /// An operator closed the record (`task_payment_close`).
    pub closed: bool,
}

impl AsideFacts {
    /// Whether these let a `refunded` record be set aside: only one refunded by Podster before acceptance, its refund
    /// settled, never transferred, disputed or closed.
    pub fn allow(self) -> bool {
        !self.accepted && self.refund_settled && !self.transfer && !self.disputed && !self.closed
    }
}

/// Whether a task in this state can still take a budget or a funding: open or offered, never accepted or later.
pub fn task_before_acceptance(task_status: crate::TaskStatus) -> bool {
    matches!(
        task_status,
        crate::TaskStatus::Open | crate::TaskStatus::Offered
    )
}

/// Whether a budget of `amount_minor` is within the pilot's limits, whose largest is `max_minor`
/// ([`MAX_BUDGET_MINOR`] outside tests).
pub fn budget_within(amount_minor: i64, max_minor: i64) -> bool {
    (MIN_BUDGET_MINOR..=max_minor).contains(&amount_minor)
}

/// What setting a budget does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BudgetMove {
    /// A new record, `budgeted`, version 1, with the caller as its payer.
    Create,
    /// The record's amount changes, and the caller becomes its payer; its version goes up by one.
    Change,
}

/// `setTaskBudget`, once policy has said the caller may be a payer here. `found` is the record the task carries now: a record
/// refunded before acceptance keeps refusing (`payment_locked`) until [`decide_remove`] sets it aside, after which the task
/// carries none and a budget makes a new record.
pub fn decide_budget(
    found: Option<Found<'_>>,
    expected_version: Option<i64>,
    task_status: crate::TaskStatus,
    amount_minor: i64,
    currency: &str,
    max_minor: i64,
) -> Result<BudgetMove, PaymentRefusal> {
    if currency != CURRENCY || amount_minor <= 0 {
        return Err(PaymentRefusal::InvalidArgument);
    }
    if !task_before_acceptance(task_status) {
        return Err(PaymentRefusal::Locked);
    }
    let made = match found {
        None => {
            if expected_version.is_some() {
                return Err(PaymentRefusal::VersionConflict);
            }
            BudgetMove::Create
        }
        Some(found) => {
            if found.status != Status::Budgeted {
                return Err(PaymentRefusal::Locked);
            }
            if expected_version != Some(found.version) {
                return Err(PaymentRefusal::VersionConflict);
            }
            BudgetMove::Change
        }
    };
    if !budget_within(amount_minor, max_minor) {
        return Err(PaymentRefusal::Limit);
    }
    Ok(made)
}

/// What removing a budget does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RemoveMove {
    /// A record nobody paid: deleted, with its place under the pilot's limits released.
    Delete,
    /// A record refunded before acceptance, whose refund is settled: kept, with every Stripe ID, refund and ledger row it
    /// names, and set aside from its task (`retired_at`), so the task carries on unpaid or takes a new budget, a new record
    /// with a new ID (P7 decision 7's follow-up). Moves no money.
    Retire,
}

/// `removeTaskBudget`: a record nobody is paying, `budgeted`, or `checkout_open` with no session after a debit failed or
/// after Stripe refused every create of its last attempt and nothing was sent since, is deleted. Any other `checkout_open`
/// record with no session is one whose session is being made, or may have been: removing it would leave a payable session
/// with no record (PR 955's review, M1). A `refunded` record is set aside instead ([`RemoveMove::Retire`]) only while the
/// task is still open or offered and [`AsideFacts::allow`] holds: Podster refunded it before acceptance, that refund's
/// watch is over (so nothing can bring the money back to a record the task no longer carries), and it was never
/// transferred, disputed or closed by an operator. A record that reached `refunded` by a close or a lost dispute is never
/// set aside. Otherwise it's `payment_locked`. Every other record is `payment_locked`: it ends in a release or a refund.
pub fn decide_remove(
    found: Option<Found<'_>>,
    expected_version: i64,
    task_status: crate::TaskStatus,
) -> Result<RemoveMove, PaymentRefusal> {
    let found = found.ok_or(PaymentRefusal::NotFound)?;
    let unpaid = found.status == Status::Budgeted
        || (found.status == Status::CheckoutOpen
            && !found.has_session
            && (found.failed || found.nothing_sent));
    let retired = found.status == Status::Refunded
        && found.aside.allow()
        && task_before_acceptance(task_status);
    let made = if unpaid {
        RemoveMove::Delete
    } else if retired {
        RemoveMove::Retire
    } else {
        return Err(PaymentRefusal::Locked);
    };
    if found.version != expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    Ok(made)
}

/// What `startTaskCheckout` does once every check passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckoutMove {
    /// A new Checkout Session, the record's next attempt: it becomes `checkout_open` with the payee locked.
    Open,
    /// The session already on the record is answered again: read back from Stripe, nothing made.
    Reuse,
}

/// The facts `startTaskCheckout` decides on, all from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CheckoutFacts<'a> {
    pub found: Option<Found<'a>>,
    pub expected_version: i64,
    pub caller: &'a str,
    pub task_status: crate::TaskStatus,
    /// The person who would be paid: the assignee when that's a person, or the person who controls the assignee agent
    /// (slice P5b). `None` when there's no such person.
    pub payee: Option<&'a str>,
}

/// `startTaskCheckout`'s row checks, before anything outside the room is asked: the payer only, an offered task, a record
/// not funded or closed, the payee a person who isn't the payer and, once locked, the same one.
pub fn decide_checkout(facts: &CheckoutFacts<'_>) -> Result<CheckoutMove, PaymentRefusal> {
    let found = facts.found.ok_or(PaymentRefusal::NotFound)?;
    if found.payer != facts.caller {
        return Err(PaymentRefusal::NotAllowed);
    }
    if !matches!(found.status, Status::Budgeted | Status::CheckoutOpen)
        || facts.task_status != crate::TaskStatus::Offered
    {
        return Err(PaymentRefusal::Locked);
    }
    if found.version != facts.expected_version {
        return Err(PaymentRefusal::VersionConflict);
    }
    let payee = facts.payee.ok_or(PaymentRefusal::PayeeNotReady)?;
    if payee == found.payer {
        return Err(PaymentRefusal::SelfPayment);
    }
    if found.payee.is_some_and(|locked| locked != payee) {
        return Err(PaymentRefusal::Locked);
    }
    Ok(
        if found.status == Status::CheckoutOpen && found.has_session {
            CheckoutMove::Reuse
        } else {
            CheckoutMove::Open
        },
    )
}

/// What the room's other objects said, after the row checks passed and before anything is committed or sent to Stripe:
/// the payer's flag, the payee's standing and the pilot's ledger.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Standing {
    pub payer_approved: bool,
    pub payee_ready: bool,
    pub within_limits: bool,
}

pub fn decide_standing(standing: Standing) -> Result<(), PaymentRefusal> {
    if !standing.payer_approved {
        return Err(PaymentRefusal::PayerNotApproved);
    }
    if !standing.payee_ready {
        return Err(PaymentRefusal::PayeeNotReady);
    }
    if !standing.within_limits {
        return Err(PaymentRefusal::Limit);
    }
    Ok(())
}

/// The pilot's ledger: whether one more reservation fits, given what others already hold. `others_outstanding` is the
/// amount other open reservations hold; `payer_recent` how many fundings the payer started in the last day, other than
/// this one; `payee_open` how many open reservations name the payee, other than this one.
pub fn ledger_allows(
    amount_minor: i64,
    others_outstanding: i64,
    payer_recent: i64,
    payee_open: i64,
) -> bool {
    others_outstanding.saturating_add(amount_minor) <= PILOT_OUTSTANDING_MAX_MINOR
        && payer_recent < PAYER_FUNDINGS_PER_DAY
        && payee_open < PAYEE_OPEN_MAX
}

/// What one read of a record's Checkout Session and PaymentIntent said. `None` where a field wasn't there to read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Observed<'a> {
    /// The session's `status`: `open`, `complete` or `expired`.
    pub session: Option<&'a str>,
    /// The PaymentIntent's `status`, such as `processing`, `succeeded` or `requires_payment_method`.
    pub intent: Option<&'a str>,
    /// Whether the PaymentIntent's `amount` and `currency` are exactly the record's. `false` when either is missing.
    pub amount_matches: bool,
}

/// What a read does to a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadMove {
    /// Nothing changes.
    Stay,
    /// Still waiting on Stripe: Checkout is open, or an ACH debit is processing. Read again later.
    Waiting,
    /// The PaymentIntent succeeded: `funded`, with the time of this read.
    Funded,
    /// The session expired unpaid: `budgeted` again, its session and payee taken off, so a new Checkout can be opened.
    Expired,
    /// The debit failed after Checkout completed: `checkout_open` with [`FAILURE_PAYMENT_FAILED`], its session taken off.
    Failed,
    /// The debit failed after the record was funded: `needs_review` with [`REVIEW_PAYMENT_FAILED`].
    FailedAfterFunding,
    /// The PaymentIntent succeeded for another amount or currency: `needs_review` with [`REVIEW_AMOUNT_MISMATCH`], never
    /// funded.
    AmountMismatch,
}

/// A PaymentIntent that won't succeed without the payer doing something again: the debit failed, or it was canceled.
fn intent_failed(intent: Option<&str>) -> bool {
    matches!(intent, Some("requires_payment_method" | "canceled"))
}

/// What a read means for a record in `status`.
pub fn observe(status: Status, observed: Observed<'_>) -> ReadMove {
    match status {
        Status::CheckoutOpen => {
            if observed.intent == Some("succeeded") && !observed.amount_matches {
                ReadMove::AmountMismatch
            } else if observed.intent == Some("succeeded") {
                ReadMove::Funded
            } else if observed.session == Some("complete") && intent_failed(observed.intent) {
                // Checkout completed, so the payer had authorized it, and the debit failed later: ACH's case.
                ReadMove::Failed
            } else if observed.session == Some("expired") {
                ReadMove::Expired
            } else {
                ReadMove::Waiting
            }
        }
        // Before any transfer, a funded record's debit that Stripe now reports failed holds it for an operator.
        Status::Funded | Status::ReleaseApproved | Status::ReleaseConfirmed
            if intent_failed(observed.intent) =>
        {
            ReadMove::FailedAfterFunding
        }
        _ => ReadMove::Stay,
    }
}

/// The state a read's move leaves, from `status`.
pub fn after_read(status: Status, read: ReadMove) -> Status {
    match read {
        ReadMove::Stay | ReadMove::Waiting => status,
        ReadMove::Funded => Status::Funded,
        ReadMove::Expired => Status::Budgeted,
        ReadMove::Failed => Status::CheckoutOpen,
        ReadMove::FailedAfterFunding | ReadMove::AmountMismatch => Status::NeedsReview,
    }
}

/// Whether a record in this state waits on Stripe, and is read again on a schedule even with no nudge.
pub fn waits_on_stripe(status: Status, has_session: bool) -> bool {
    status == Status::CheckoutOpen && has_session
}

/// The due time after a read that settled the record: read again in [`OPEN_RECHECK_MS`] while it waits on Stripe, or not
/// at all.
pub fn due_after_settled_read(waiting: bool, started: i64) -> Option<i64> {
    waiting.then(|| started.saturating_add(OPEN_RECHECK_MS))
}

/// The due time after a failed read, `failures` counting this one: given up after [`MAX_FAILED_READS`], until a nudge.
pub fn due_after_failed_read(
    current: Option<i64>,
    seen: i64,
    started: i64,
    failures: i64,
) -> Option<i64> {
    if failures >= MAX_FAILED_READS && current == Some(seen) {
        return None;
    }
    crate::stripe_nudges::due_after_failed_read(current, seen, started)
}

/// When a record is due a read after a nudge at `now`. A record read again on a schedule (`OPEN_RECHECK_MS`) is due in
/// the future, and a nudge brings it to now. One backing off after a failed read (`backing_off`) keeps
/// `stripe_nudges::due_after_nudge`'s rule, as does every other case: the due time always changes and is never brought
/// earlier, so a read under way doesn't settle and a failing Stripe isn't asked again sooner than its retry. A due time in
/// the future isn't one any read under way found, since a read takes only records due by its start.
pub fn due_after_nudge(due: Option<i64>, now: i64, backing_off: bool) -> i64 {
    match due {
        Some(at) if at > now && !backing_off => now,
        _ => crate::stripe_nudges::due_after_nudge(due, now),
    }
}

/// The Stripe idempotency step for a record's `attempt`th Checkout Session: one session per attempt, however often the
/// payer's command is retried.
pub fn checkout_step(attempt: i64) -> String {
    format!("checkout_{attempt}")
}

/// Whether Stripe's answer to a Checkout Session create, by its HTTP status, is a definite refusal: a 4xx other than 409
/// (a request under the same key still running) or 429 (rate limited), `idempotency_error` included. A refused create made
/// nothing. Anything else, a 5xx, a timeout, no answer or an answer that couldn't be read, may have made a session.
pub fn create_refused(status: u16) -> bool {
    (400..500).contains(&status) && status != 409 && status != 429
}

/// Whether a record's Checkout attempt moves on to the next, and so to a new idempotency key: only once every create sent
/// under the attempt's key was definitely refused. A key one of whose creates had an unknown outcome is asked again, never
/// replaced, so one funding never has two sessions; Stripe forgets a key after a day, when a session it made has expired.
pub fn attempt_moves_on(sent: i64, refused: i64) -> bool {
    sent > 0 && refused >= sent
}
