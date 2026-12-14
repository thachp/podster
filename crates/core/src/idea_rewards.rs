//! Idea rewards (issue 919 phase 2, slice R5; [ideas](../../../docs/spec/IDEAS.md) sections 7.2 to 7.6; the owner's Q1 to
//! Q7 and ACH rule of 2026-12-04; decision 282; the architect's ruling 92). Pure: the Workspace reads the rows, asks this,
//! and writes what it decides. Who may ask is `podster_policy::idea_rewards`'s rule, never this module's.
//!
//! A room's owner funds a **round** once, through Checkout: a base reward and a budget within the Q6 figures, paid by card
//! for 1,000 USD or less and by ACH Direct Debit over it ([`payment_method`]). The round is funded only on Podster's own read
//! of a succeeded payment for exactly the budget ([`decide_funding`]); nothing is set aside, promised or transferred before
//! that. A person's idea sent while the round's money left covers the base reward **sets it aside** ([`submit_reward`]); a
//! triager **promises** it at acceptance, at that amount or raised, never lowered, within 5 to 100 USD and what's left
//! ([`decide_accept`]); reject, duplicate and withdraw **give it back** ([`decide_give_back`]); a reopen takes it back only
//! while rewards are on and the same round is funded and covers it ([`decide_reopen`]); each move keeps the round within
//! what it was funded ([`moved_counts`]); closing the round ends every reward not promised and refunds `funded − committed`
//! once ([`decide_close`]).
//!
//! **Only people are paid** (decision 282). An idea an agent sent never has a reward, set aside, added or raised, and its
//! sender is never a payee ([`eligible`], [`payee_is_person`]). Nor is the room's owner, a human admin or the round's funder,
//! who control the money. A promised reward is paid only to the idea's sender, after an operator confirms it and only from a
//! charge that has succeeded ([`decide_confirm`]). Turning rewards off never cancels a promise.
//!
//! **Who sees the payout** (ruling 92): payee readiness and the payout states are the payee's, the owner's, human admins'
//! and operators' only. Everyone else, Coordinators and other triagers included, sees a neutral `pending` until the reward
//! is transferred, then `transferred`, or `ended` if it was refunded without a transfer (ruling 97) ([`view`]).

/// The only currency (the owner's Q6).
pub const CURRENCY: &str = "usd";
/// The smallest reward for an accepted idea, in cents: 5 USD (the owner's Q6). A raise never goes below it.
pub const MIN_REWARD_MINOR: i64 = 500;
/// The largest reward for an accepted idea, in cents: 100 USD (the owner's Q6). A raise never goes above it.
pub const MAX_REWARD_MINOR: i64 = 10_000;
/// The smallest round budget, in cents: 25 USD (the owner's Q6).
pub const MIN_BUDGET_MINOR: i64 = 2_500;
/// The largest round budget, in cents: 500 USD (the owner's Q6).
pub const MAX_BUDGET_MINOR: i64 = 50_000;
/// The largest charge paid by card, in cents: 1,000 USD. Over it, ACH Direct Debit (the owner's decision of 2026-12-04).
pub const CARD_MAX_MINOR: i64 = 100_000;
/// Idea-reward money funded and not yet transferred or refunded across the whole pilot, in cents: 2,000 USD (the owner's
/// Q6), held apart from paid tasks' own limit by the pilot ledger (slice R4).
pub const PILOT_OUTSTANDING_MAX_MINOR: i64 = 200_000;
/// One day, in milliseconds.
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A funded round closes itself this long after funding: the paid-tasks holding rule.
pub const ROUND_OPEN_MS: i64 = 30 * DAY_MS;
/// A sender not payout-ready this long after acceptance goes to operator review (the owner's Q6).
pub const PAYEE_READY_MS: i64 = 60 * DAY_MS;
/// What every round's ID starts with.
pub const ROUND_ID_PREFIX: &str = "ird_";
/// What every reward's ID starts with.
pub const REWARD_ID_PREFIX: &str = "irw_";
/// What every person's ID starts with, as the gateway names one. An agent's never does.
pub const PERSON_ID_PREFIX: &str = "per_";

/// Why an idea-reward decision was refused. The Workspace answers each with its stable code ([`RewardError::code`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RewardError {
    /// `invalid_argument`, naming the field: an amount outside the Q6 figures, a lowered reward, or a reward on an idea
    /// whose line can't take one.
    InvalidArgument(&'static str),
    /// `rewards_off`: `IDEA_REWARDS` or `PAID_TASKS` is off, or the Stripe key isn't a test key, or the room is public.
    RewardsOff,
    /// `payer_not_approved`: the owner isn't an operator-approved payer.
    PayerNotApproved,
    /// `ideas_off`: the room has Ideas off.
    IdeasOff,
    /// `workspace_archived`: the room is archived.
    WorkspaceArchived,
    /// `payment_locked`: the round or reward isn't in a state this move starts from.
    PaymentLocked,
    /// `idea_rewards_limit`: the pilot's outstanding idea-reward money would pass [`PILOT_OUTSTANDING_MAX_MINOR`].
    RewardsLimit,
    /// `reward_budget_short`: what's left to promise can't cover it.
    BudgetShort,
    /// `reward_not_eligible`: never paid to an agent, the room's owner, a human admin or the round's funder.
    NotEligible,
    /// `self_review`: an operator never acts on a round they funded or a reward they're paid.
    SelfReview,
    /// `payment_not_funded`: the round's charge hasn't succeeded, so nothing is transferred from it.
    NotFunded,
    /// `version_conflict`: the round or reward moved since the caller read it (slice R7's operator commands).
    VersionConflict,
}

impl RewardError {
    /// The stable code the API answers (slice R6), with [`RewardError::status`]. Each is in `Error.code`.
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RewardError::InvalidArgument(_) => "invalid_argument",
            RewardError::RewardsOff => "rewards_off",
            RewardError::PayerNotApproved => "payer_not_approved",
            RewardError::IdeasOff => "ideas_off",
            RewardError::WorkspaceArchived => "workspace_archived",
            RewardError::PaymentLocked => "payment_locked",
            RewardError::RewardsLimit => "idea_rewards_limit",
            RewardError::BudgetShort => "reward_budget_short",
            RewardError::NotEligible => "reward_not_eligible",
            RewardError::SelfReview => "self_review",
            RewardError::NotFunded => "payment_not_funded",
            RewardError::VersionConflict => "version_conflict",
        }
    }
}

impl RewardError {
    /// The HTTP status the API answers with [`RewardError::code`].
    pub fn status(self) -> u16 {
        match self {
            RewardError::InvalidArgument(_) => 400,
            RewardError::RewardsOff => 404,
            RewardError::PayerNotApproved | RewardError::NotEligible | RewardError::SelfReview => {
                403
            }
            RewardError::IdeasOff
            | RewardError::WorkspaceArchived
            | RewardError::PaymentLocked
            | RewardError::BudgetShort
            | RewardError::NotFunded
            | RewardError::VersionConflict => 409,
            RewardError::RewardsLimit => 429,
        }
    }
}

macro_rules! named {
    ($(#[$doc:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $name { $($variant),+ }
        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];
            /// The stored and answered name.
            pub fn name(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }
            /// The value a stored name holds, or `None` for a name core never writes.
            pub fn from_name(name: &str) -> Option<$name> {
                Self::ALL.iter().copied().find(|v| v.name() == name)
            }
        }
    };
}

named!(
    /// A round's state (`IdeaRound.status`).
    RoundStatus {
        CheckoutOpen => "checkout_open",
        Funded => "funded",
        Closed => "closed",
        Expired => "expired",
        NeedsReview => "needs_review",
    }
);

named!(
    /// How a round's budget is paid: a card for 1,000 USD or less, ACH Direct Debit over it.
    PaymentMethod {
        Card => "card",
        UsBankAccount => "us_bank_account",
    }
);

named!(
    /// An idea's reward line (`IdeaRewardLine.state`, IDEAS.md section 7.4).
    LineState {
        SetAside => "set_aside",
        Released => "released",
        EndedWithRound => "ended_with_round",
        EndedOnReopen => "ended_on_reopen",
        Promised => "promised",
    }
);

named!(
    /// A promised reward's payout state as stored (IDEAS.md section 7.5). `pending` is never stored: it's what readers outside
    /// ruling 92's list see ([`view`]).
    RewardStatus {
        Committed => "committed",
        AwaitingPayee => "awaiting_payee",
        ReleaseConfirmed => "release_confirmed",
        Transferred => "transferred",
        PaidOut => "paid_out",
        TransferFailed => "transfer_failed",
        NeedsReview => "needs_review",
        Refunded => "refunded",
    }
);

named!(
    /// A refund's state, on a round or a reward: `requested` until Podster reads from Stripe that it's `refunded`.
    RefundStatus {
        Requested => "requested",
        Refunded => "refunded",
        Failed => "failed",
    }
);

named!(
    /// Why a round closed.
    CloseReason {
        Owner => "owner",
        ThirtyDays => "thirty_days",
        OperatorRefund => "operator_refund",
    }
);

/// Whether an ID names a person, as the gateway names one: never an agent, which is never paid.
pub fn payee_is_person(id: &str) -> bool {
    id.len() > PERSON_ID_PREFIX.len() && id.starts_with(PERSON_ID_PREFIX)
}

/// Whether a reward, set aside, promised or raised, is in the Q6 figures: 5 to 100 USD.
pub fn reward_in_range(minor: i64) -> bool {
    (MIN_REWARD_MINOR..=MAX_REWARD_MINOR).contains(&minor)
}

/// A round's figures: a base reward of 5 to 100 USD and a budget of 25 to 500 USD, holding at least one reward.
pub fn check_figures(base_minor: i64, budget_minor: i64) -> Result<(), RewardError> {
    if !reward_in_range(base_minor) {
        return Err(RewardError::InvalidArgument("base_minor"));
    }
    if !(MIN_BUDGET_MINOR..=MAX_BUDGET_MINOR).contains(&budget_minor) || budget_minor < base_minor {
        return Err(RewardError::InvalidArgument("budget_minor"));
    }
    Ok(())
}

/// The one payment method a budget is paid by (the owner's decision of 2026-12-04): a card for 1,000 USD or less, ACH Direct
/// Debit over it. At the Q6 cap every round is a card's.
pub fn payment_method(budget_minor: i64) -> PaymentMethod {
    if budget_minor > CARD_MAX_MINOR {
        PaymentMethod::UsBankAccount
    } else {
        PaymentMethod::Card
    }
}

/// Whether the pilot's ledger may take a new round: what's funded and not yet transferred or refunded, with this budget,
/// stays within [`PILOT_OUTSTANDING_MAX_MINOR`].
pub fn pilot_allows(outstanding_minor: i64, budget_minor: i64) -> bool {
    outstanding_minor >= 0
        && budget_minor >= 0
        && outstanding_minor
            .checked_add(budget_minor)
            .is_some_and(|total| total <= PILOT_OUTSTANDING_MAX_MINOR)
}

/// The kill switches and the key guard (IDEAS.md section 7.6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Switches {
    /// `IDEA_REWARDS` is `"true"`.
    pub idea_rewards: bool,
    /// `PAID_TASKS` is `"true"`.
    pub paid_tasks: bool,
    /// `STRIPE_API_KEY` starts with `rk_test_`. Without it every reward route answers `rewards_off`.
    pub test_key: bool,
}

impl Switches {
    /// Whether new money may go in: both switches on, with a test key.
    pub fn on(self) -> bool {
        self.idea_rewards && self.paid_tasks && self.test_key
    }

    /// Every reward route, reads included, refuses unless the key is a test key: test mode only.
    pub fn check_test_key(self) -> Result<(), RewardError> {
        if self.test_key {
            Ok(())
        } else {
            Err(RewardError::RewardsOff)
        }
    }
}

/// A round as the room holds it, for a decision about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Round {
    pub status: RoundStatus,
    pub base_minor: i64,
    pub budget_minor: i64,
    pub funded_minor: i64,
    pub committed_minor: i64,
    pub reserved_minor: i64,
    /// What Stripe actually charged for the round, read by Podster: the budget once funded, any amount for a payment
    /// held for review, 0 before. A round refund is bounded by it, never by the budget (ruling 97).
    pub received_minor: i64,
    pub closes_at: Option<i64>,
}

impl Round {
    /// Left to promise: `funded − committed − reserved`, and nothing unless the round is funded.
    pub fn available(&self) -> i64 {
        if self.status != RoundStatus::Funded {
            return 0;
        }
        self.funded_minor
            .saturating_sub(self.committed_minor)
            .saturating_sub(self.reserved_minor)
            .max(0)
    }
}

/// What opening a round rests on. The owner as a person is policy's; everything here is current room and pilot state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenFacts {
    pub switches: Switches,
    pub public_room: bool,
    pub ideas_on: bool,
    pub archived: bool,
    pub payer_approved: bool,
    /// A round is `checkout_open` or `funded` here.
    pub round_open: bool,
    /// The pilot ledger's idea-reward money funded and not yet transferred or refunded.
    pub pilot_outstanding_minor: i64,
    pub base_minor: i64,
    pub budget_minor: i64,
}

/// Decides opening a round, every check before anything is sent to Stripe, and answers how it's paid. Refusals in order:
/// `rewards_off` (test key, switches, public room), `invalid_argument`, `payer_not_approved`, `ideas_off`,
/// `workspace_archived`, `payment_locked` (one open round a room) and `idea_rewards_limit`.
pub fn decide_open(f: &OpenFacts) -> Result<PaymentMethod, RewardError> {
    f.switches.check_test_key()?;
    if !f.switches.on() || f.public_room {
        return Err(RewardError::RewardsOff);
    }
    check_figures(f.base_minor, f.budget_minor)?;
    if !f.payer_approved {
        return Err(RewardError::PayerNotApproved);
    }
    if !f.ideas_on {
        return Err(RewardError::IdeasOff);
    }
    if f.archived {
        return Err(RewardError::WorkspaceArchived);
    }
    if f.round_open {
        return Err(RewardError::PaymentLocked);
    }
    if !pilot_allows(f.pilot_outstanding_minor, f.budget_minor) {
        return Err(RewardError::RewardsLimit);
    }
    Ok(payment_method(f.budget_minor))
}

/// What Podster's own read of the round's PaymentIntent and Checkout Session said. A browser's return proves nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaymentRead {
    /// Not paid yet, or an ACH debit still processing.
    Processing,
    /// The PaymentIntent `succeeded`, for this amount.
    Succeeded { amount_minor: i64 },
    /// The payment failed, a debit after processing included. Nothing was charged.
    Failed,
    /// The Checkout Session expired unpaid.
    CheckoutExpired,
}

/// What a read of the round's payment does to a `checkout_open` round.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FundingMove {
    /// Nothing yet: still `checkout_open`.
    Wait,
    /// `funded` for exactly the budget (also what was received), closing itself at `closes_at`.
    Funded { funded_minor: i64, closes_at: i64 },
    /// `expired` with this `failure_code`; nothing was charged and nothing moves.
    Expired(&'static str),
    /// `needs_review` with this `failure_code`: money arrived that can't fund the round, for operators to refund. Records
    /// `received_minor`, what was charged, which their refund returns (ruling 97).
    NeedsReview {
        failure_code: &'static str,
        received_minor: i64,
    },
}

/// Decides a read of a `checkout_open` round's payment. Funded only on a succeeded payment for exactly the budget, while
/// rewards are on; a payment for another amount, or one that lands while they're off, is held for operators and funds
/// nothing. Any other round is `payment_locked`. Outside test mode it refuses `rewards_off` (ruling 97), so no route can
/// fund a round from a live key.
pub fn decide_funding(
    round: &Round,
    read: PaymentRead,
    switches: Switches,
    now: i64,
) -> Result<FundingMove, RewardError> {
    switches.check_test_key()?;
    let switched_on = switches.on();
    if round.status != RoundStatus::CheckoutOpen {
        return Err(RewardError::PaymentLocked);
    }
    Ok(match read {
        PaymentRead::Processing => FundingMove::Wait,
        PaymentRead::Failed => FundingMove::Expired("payment_failed"),
        PaymentRead::CheckoutExpired => FundingMove::Expired("checkout_expired"),
        PaymentRead::Succeeded { amount_minor } if amount_minor != round.budget_minor => {
            FundingMove::NeedsReview {
                failure_code: "payment_amount_mismatch",
                received_minor: amount_minor,
            }
        }
        PaymentRead::Succeeded { amount_minor } if !switched_on => FundingMove::NeedsReview {
            failure_code: "rewards_off",
            received_minor: amount_minor,
        },
        PaymentRead::Succeeded { amount_minor } => FundingMove::Funded {
            funded_minor: amount_minor,
            closes_at: now.saturating_add(ROUND_OPEN_MS),
        },
    })
}

/// How often a `checkout_open` round's payment is read again while Podster waits on Stripe: every five minutes in the day
/// after it opened (a Checkout Session lasts 24 hours), then hourly while an ACH debit may still be processing.
pub const OPEN_READ_FAST_MS: i64 = 5 * 60 * 1000;
/// How often a round is read again after its first day, or after a refund was asked for.
pub const OPEN_READ_SLOW_MS: i64 = 60 * 60 * 1000;
/// A round whose read keeps failing is read again in five minutes, and hourly once this many failed in a row. It's never
/// given up on, since a nudge may never come. Nothing moves meanwhile, which fails closed: the ledger keeps counting.
pub const MAX_READ_FAILURES: i64 = 12;

/// When a round whose read failed, `failures` times in a row now, is read next.
pub fn next_read_after_failure(failures: i64, now: i64) -> i64 {
    if failures >= MAX_READ_FAILURES {
        now.saturating_add(OPEN_READ_SLOW_MS)
    } else {
        now.saturating_add(OPEN_READ_FAST_MS)
    }
}

/// When a round waiting on Stripe is read next, after a read at `now` of a round opened at `opened_at`.
pub fn next_read_at(opened_at: i64, now: i64) -> i64 {
    if now.saturating_sub(opened_at) < DAY_MS {
        now.saturating_add(OPEN_READ_FAST_MS)
    } else {
        now.saturating_add(OPEN_READ_SLOW_MS)
    }
}

/// What Podster's own read of a round's Checkout Session and its PaymentIntent says, as a [`PaymentRead`]. Only a
/// PaymentIntent that `succeeded`, with an amount, funds anything; one `processing` (an ACH debit) waits; a session that
/// `expired` with no payment under way is expired; a completed session whose PaymentIntent went back to needing a payment
/// method, or was canceled, failed. `None` for a read that says none of these, which moves nothing and is read again.
pub fn payment_read(
    session_status: Option<&str>,
    intent_status: Option<&str>,
    intent_amount: Option<i64>,
) -> Option<PaymentRead> {
    match (session_status, intent_status) {
        (_, Some("succeeded")) => intent_amount
            .filter(|amount| *amount >= 0)
            .map(|amount_minor| PaymentRead::Succeeded { amount_minor }),
        (_, Some("processing")) => Some(PaymentRead::Processing),
        (Some("expired"), _) => Some(PaymentRead::CheckoutExpired),
        (Some("complete"), Some("requires_payment_method" | "canceled")) => {
            Some(PaymentRead::Failed)
        }
        (Some("open" | "complete"), _) => Some(PaymentRead::Processing),
        _ => None,
    }
}

/// What a read of a round's refund says: `refunded` once Stripe says `succeeded`, `failed` once it says `failed` or
/// `canceled`, and `None` (still `requested`) for anything else, such as `pending`.
pub fn refund_read(status: Option<&str>) -> Option<RefundStatus> {
    match status {
        Some("succeeded") => Some(RefundStatus::Refunded),
        Some("failed" | "canceled") => Some(RefundStatus::Failed),
        _ => None,
    }
}

/// Whether a round's refund create may be sent, or sent again, under its one idempotency key: only within
/// [`crate::payment_refunds::REFUND_REPLAY_MS`] of the first call, while Stripe still keeps the key. Past it an outcome never
/// learned goes to operators, so a lost answer can never make a second refund. `None` (never called) may be sent.
pub fn refund_replay_allowed(first_called_at: Option<i64>, now: i64) -> bool {
    first_called_at
        .is_none_or(|at| now.saturating_sub(at) < crate::payment_refunds::REFUND_REPLAY_MS)
}

/// When a round is due its upkeep read after a Stripe nudge for one of its own objects at `now` (slice R6, item 3), or
/// `None` to leave it alone. A nudge says only that something may have changed: it brings the round's next read forward
/// to `now`, and only Podster's own read of Stripe moves anything. Only a round whose upkeep reads Stripe is touched, one
/// waiting on its Checkout (`checkout_open`) or on its refund (`requested`), or one owed a read of its charge
/// (`charge_read_owed`, slice R7, [`charge_read_after_nudge`]); a round backing off after failed reads (`backing_off`)
/// keeps a due time still to come, so a nudge never has Stripe asked sooner than the back-off allows. A round already
/// due, whose read may be under way, backing off or not, is moved by a millisecond at least, as a task's payment is
/// (`crate::stripe_nudges::due_after_nudge`): that read settles the round only if its due time is unchanged
/// ([`crate::stripe_nudges::read_settles`]), so a nudge that lands during it keeps the round due. Nothing without a test
/// key. The kill switches don't stop it: off keeps reads and nudges working (IDEAS.md section 7.6, owner decision
/// 2026-12-04), and the read itself decides by the switches as it always does.
pub fn round_due_after_nudge(
    status: RoundStatus,
    refund_status: Option<RefundStatus>,
    due: Option<i64>,
    backing_off: bool,
    charge_read_owed: bool,
    switches: Switches,
    now: i64,
) -> Option<i64> {
    if !switches.test_key {
        return None;
    }
    let reads_stripe = charge_read_owed
        || match status {
            RoundStatus::CheckoutOpen => true,
            RoundStatus::Closed => refund_status == Some(RefundStatus::Requested),
            RoundStatus::Funded | RoundStatus::Expired | RoundStatus::NeedsReview => false,
        };
    if !reads_stripe {
        return None;
    }
    Some(match due {
        Some(at) if backing_off && at > now => at,
        Some(at) if at > now => now,
        Some(at) => crate::stripe_nudges::due_after_nudge(Some(at), now),
        None => now,
    })
}

/// What a round still counts in the pilot's ledger, by the room's own record (slice R4's `settle`; ruling 97): its whole
/// budget while its Checkout is open, since it may still be paid; nothing once it expired unpaid; and once money arrived,
/// what Stripe charged (`received_minor`), less what was transferred from it and what Stripe confirmed `refunded`. A refund
/// only `requested`, or one that `failed`, still counts, which fails closed.
pub fn outstanding(
    round: &Round,
    refund_status: Option<RefundStatus>,
    refund_minor: i64,
    transferred_minor: i64,
) -> i64 {
    match round.status {
        RoundStatus::CheckoutOpen => round.budget_minor.max(0),
        RoundStatus::Expired => 0,
        RoundStatus::Funded | RoundStatus::Closed | RoundStatus::NeedsReview => {
            let refunded = if refund_status == Some(RefundStatus::Refunded) {
                refund_minor.max(0)
            } else {
                0
            };
            round
                .received_minor
                .saturating_sub(transferred_minor.max(0))
                .saturating_sub(refunded)
                .max(0)
        }
    }
}

/// Whether a round keeps its room from going public or being deleted (`payments_open`, IDEAS.md section 10; ruling 97):
/// while it's open, while it holds money for operators (`needs_review` with no refund confirmed), and while a closed
/// round's refund is `requested` or `failed`.
pub fn holds_room(status: RoundStatus, refund_status: Option<RefundStatus>) -> bool {
    match status {
        RoundStatus::CheckoutOpen | RoundStatus::Funded => true,
        RoundStatus::NeedsReview => refund_status != Some(RefundStatus::Refunded),
        RoundStatus::Closed => matches!(
            refund_status,
            Some(RefundStatus::Requested | RefundStatus::Failed)
        ),
        RoundStatus::Expired => false,
    }
}

/// An idea's sender, as the room holds them now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sender {
    /// The idea came through `submitAgentIdea`: its sender is an agent.
    pub is_agent: bool,
    pub is_owner: bool,
    pub is_human_admin: bool,
    /// The sender funded the round asked about.
    pub is_funder: bool,
}

/// Whether a sender may ever be paid for an idea (the owner's Q3; decision 282): a person who isn't the room's owner, a human
/// admin or the round's funder. Never an agent, whoever controls it.
pub fn eligible(sender: Sender) -> bool {
    !sender.is_agent && !sender.is_owner && !sender.is_human_admin && !sender.is_funder
}

/// What the Send idea form says about a reward now (`IdeaRewardOffer.state`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Offer {
    /// This reward, fixed when the idea is sent.
    Offered(i64),
    /// The round's money left can't cover the base reward: the idea still goes, with none.
    Paused,
    /// The sender is never paid for an idea.
    NotEligible,
    /// No round is funded.
    NoRound,
    /// `IDEA_REWARDS` or `PAID_TASKS` is off.
    SwitchedOff,
}

impl Offer {
    /// The answered state.
    pub fn name(self) -> &'static str {
        match self {
            Offer::Offered(_) => "offered",
            Offer::Paused => "paused",
            Offer::NotEligible => "not_eligible",
            Offer::NoRound => "no_round",
            Offer::SwitchedOff => "switched_off",
        }
    }
}

/// Decides the reward a sender is offered now. `round` is the room's open round, if any.
pub fn offer(switched_on: bool, round: Option<&Round>, sender: Sender) -> Offer {
    if !switched_on {
        return Offer::SwitchedOff;
    }
    if !eligible(sender) {
        return Offer::NotEligible;
    }
    match round {
        Some(r) if r.status == RoundStatus::Funded => {
            if r.available() >= r.base_minor {
                Offer::Offered(r.base_minor)
            } else {
                Offer::Paused
            }
        }
        _ => Offer::NoRound,
    }
}

/// The reward an idea sets aside as it's sent, in the send's own transaction: the offer's amount, or none. Sending never
/// stops for want of money; only the reward pauses.
pub fn submit_reward(switched_on: bool, round: Option<&Round>, sender: Sender) -> Option<i64> {
    match offer(switched_on, round, sender) {
        Offer::Offered(amount) => Some(amount),
        _ => None,
    }
}

/// An idea's reward line, as the room holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Line {
    pub state: LineState,
    /// The amount shown when it was sent; `None` only for one added at acceptance.
    pub shown_minor: Option<i64>,
    /// The line's round is the room's open round now.
    pub round_is_open: bool,
}

/// What accepting an idea rests on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AcceptFacts<'a> {
    /// `IDEA_REWARDS` and `PAID_TASKS` on, with a test key.
    pub switched_on: bool,
    pub sender: Sender,
    pub line: Option<Line>,
    /// The triager's `reward_minor`, to raise a set-aside reward or add one to an idea that reopened with none.
    pub reward_minor: Option<i64>,
    /// The room's open round, if any.
    pub open_round: Option<&'a Round>,
}

/// A reward promised at acceptance, in the accept's own transaction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Promise {
    /// What's promised: at least what was shown.
    pub final_minor: i64,
    /// What was shown when it was sent; `None` for one added now.
    pub shown_minor: Option<i64>,
    /// Taken off the open round's set-aside money.
    pub unreserve_minor: i64,
    /// Added to the open round's promised money.
    pub commit_minor: i64,
}

/// What an accept does to the idea's reward.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AcceptReward {
    /// No reward, and the line, if any, stays as it is.
    None,
    /// No reward: the set-aside reward goes back to its round (`released`), because its sender has since become the room's
    /// owner, a human admin or the funder, who are never paid (IDEAS.md section 7.2; ruling 97).
    Release(LineMove),
    /// A reward promised.
    Promise(Promise),
}

/// Decides the reward an accept promises, if any. An agent's idea never has one: a set-aside line or a `reward_minor` on it
/// is `reward_not_eligible`. A sender who is now the room's owner, a human admin or the funder is never paid: a
/// `reward_minor` is `reward_not_eligible`, and a reward set aside for them is released and the idea accepted with none
/// (ruling 97). A
/// `reward_minor` while rewards are off is `rewards_off`. A set-aside reward is promised at what was shown or raised, never
/// lowered (`invalid_argument`), within 5 to 100 USD, the raise within what's left (`reward_budget_short`). A person's idea
/// that reopened with none may get one added, within what's left; one sent with none, or whose round ended, pays nothing.
pub fn decide_accept(f: &AcceptFacts) -> Result<AcceptReward, RewardError> {
    // An agent's idea never holds a line; if the rows say it does, nothing is promised from them.
    if f.sender.is_agent && (f.reward_minor.is_some() || f.line.is_some()) {
        return Err(RewardError::NotEligible);
    }
    if !eligible(f.sender) {
        if f.reward_minor.is_some() {
            return Err(RewardError::NotEligible);
        }
        return Ok(decide_give_back(f.line).map_or(AcceptReward::None, AcceptReward::Release));
    }
    if f.reward_minor.is_some() && !f.switched_on {
        return Err(RewardError::RewardsOff);
    }
    if let Some(amount) = f.reward_minor {
        if !reward_in_range(amount) {
            return Err(RewardError::InvalidArgument("reward_minor"));
        }
    }
    let available = f
        .open_round
        .filter(|r| r.status == RoundStatus::Funded)
        .map_or(0, Round::available);
    let Some(line) = f.line else {
        // Sent with no reward: locked at zero.
        return match f.reward_minor {
            Some(_) => Err(RewardError::InvalidArgument("reward_minor")),
            None => Ok(AcceptReward::None),
        };
    };
    match line.state {
        LineState::SetAside => {
            let (Some(shown), true) = (line.shown_minor, line.round_is_open) else {
                return Err(RewardError::PaymentLocked);
            };
            let final_minor = f.reward_minor.unwrap_or(shown);
            if final_minor < shown {
                return Err(RewardError::InvalidArgument("reward_minor"));
            }
            if final_minor.saturating_sub(shown) > available {
                return Err(RewardError::BudgetShort);
            }
            Ok(AcceptReward::Promise(Promise {
                final_minor,
                shown_minor: Some(shown),
                unreserve_minor: shown,
                commit_minor: final_minor,
            }))
        }
        LineState::EndedOnReopen => match f.reward_minor {
            None => Ok(AcceptReward::None),
            Some(amount) if amount > available => Err(RewardError::BudgetShort),
            Some(amount) => Ok(AcceptReward::Promise(Promise {
                final_minor: amount,
                shown_minor: None,
                unreserve_minor: 0,
                commit_minor: amount,
            })),
        },
        LineState::EndedWithRound => match f.reward_minor {
            None => Ok(AcceptReward::None),
            Some(_) => Err(RewardError::InvalidArgument("reward_minor")),
        },
        // A new idea's line is never released or already promised: the room's rows disagree, so nothing moves.
        LineState::Released | LineState::Promised => Err(RewardError::PaymentLocked),
    }
}

/// A line's move, with what it gives back to or takes from its round's set-aside money.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineMove {
    pub to: LineState,
    /// Taken off the round's set-aside money (given back).
    pub unreserve_minor: i64,
    /// Added to the round's set-aside money (taken again).
    pub reserve_minor: i64,
}

/// Reject, duplicate, withdraw, or an erase that withdraws a new idea: a set-aside reward goes back to its round. Any other
/// line is left as it is.
pub fn decide_give_back(line: Option<Line>) -> Option<LineMove> {
    let line = line?;
    match (line.state, line.shown_minor) {
        (LineState::SetAside, Some(shown)) => Some(LineMove {
            to: LineState::Released,
            unreserve_minor: if line.round_is_open { shown } else { 0 },
            reserve_minor: 0,
        }),
        _ => None,
    }
}

/// A reopen: a reward given back, or ended with its round, is set aside again only while rewards are on (`switched_on`:
/// both switches and a test key, as a new idea's), the same round is funded and covers it, and the sender may still be
/// paid; otherwise it reopens with none (`ended_on_reopen`), and a triager may add one when accepting. `line_round` is the
/// line's own round.
pub fn decide_reopen(
    switched_on: bool,
    line: Option<Line>,
    line_round: Option<&Round>,
    sender: Sender,
) -> Option<LineMove> {
    let line = line?;
    if !matches!(line.state, LineState::Released | LineState::EndedWithRound) {
        return None;
    }
    let shown = line.shown_minor?;
    let covered = line.round_is_open
        && line_round.is_some_and(|r| r.status == RoundStatus::Funded && r.available() >= shown);
    Some(if switched_on && covered && eligible(sender) {
        LineMove {
            to: LineState::SetAside,
            unreserve_minor: 0,
            reserve_minor: shown,
        }
    } else {
        LineMove {
            to: LineState::EndedOnReopen,
            unreserve_minor: 0,
            reserve_minor: 0,
        }
    })
}

/// A round's set-aside and promised money after a line's move: `unreserve` taken off what's set aside, `reserve` added to
/// it, `commit` added to what's promised, answered as `(reserved, committed)`. Nothing is set aside or promised from a
/// round that isn't funded (`payment_locked`), and never past what it was funded (`reward_budget_short`); giving back more
/// than is set aside, or a negative amount, means the room's rows disagree, so nothing moves (`payment_locked`).
pub fn moved_counts(
    round: &Round,
    unreserve: i64,
    reserve: i64,
    commit: i64,
) -> Result<(i64, i64), RewardError> {
    if unreserve < 0 || reserve < 0 || commit < 0 || unreserve > round.reserved_minor {
        return Err(RewardError::PaymentLocked);
    }
    if (reserve > 0 || commit > 0) && round.status != RoundStatus::Funded {
        return Err(RewardError::PaymentLocked);
    }
    let reserved = round.reserved_minor - unreserve + reserve;
    let committed = round.committed_minor.saturating_add(commit);
    if reserved.saturating_add(committed) > round.funded_minor {
        return Err(RewardError::BudgetShort);
    }
    Ok((reserved, committed))
}

/// A round's close: what comes back to the funder as one partial refund of the round's charge, `funded − committed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Close {
    pub refund_minor: i64,
}

/// Decides closing a funded round, by its owner or 30 days after funding. Promised rewards are still paid; every line
/// not promised ends ([`ends_at_close`]) and nothing stays set aside. Any other round is `payment_locked`. It refunds, so it
/// works while the switches are off, but never outside test mode (`rewards_off`, ruling 97).
pub fn decide_close(round: &Round, switches: Switches) -> Result<Close, RewardError> {
    switches.check_test_key()?;
    if round.status != RoundStatus::Funded {
        return Err(RewardError::PaymentLocked);
    }
    Ok(Close {
        refund_minor: round
            .funded_minor
            .saturating_sub(round.committed_minor)
            .max(0),
    })
}

/// Whether closing a round ends a line of its own (`ended_with_round`): every one set aside or given back, whatever the
/// idea's state. A promised one is still paid.
pub fn ends_at_close(state: LineState) -> bool {
    matches!(state, LineState::SetAside | LineState::Released)
}

/// Whether the room closes a funded round itself now, 30 days after funding.
pub fn close_due(round: &Round, now: i64) -> bool {
    round.status == RoundStatus::Funded && round.closes_at.is_some_and(|at| now >= at)
}

/// The payout state a promise starts in: `committed` for a payee who's approved and Stripe-ready, waiting for an operator;
/// otherwise `awaiting_payee`, with the time 60 days on when it goes to review.
pub fn commit_status(payee_ready: bool, committed_at: i64) -> (RewardStatus, Option<i64>) {
    if payee_ready {
        (RewardStatus::Committed, None)
    } else {
        (
            RewardStatus::AwaitingPayee,
            Some(committed_at.saturating_add(PAYEE_READY_MS)),
        )
    }
}

/// Whether a reward waiting for its payee goes to operators now: 60 days after acceptance (`payee_not_ready_sixty_days`).
/// It never moves to anyone else.
pub fn payee_overdue(status: RewardStatus, payee_ready_by: Option<i64>, now: i64) -> bool {
    status == RewardStatus::AwaitingPayee && payee_ready_by.is_some_and(|by| now >= by)
}

/// Why a promised reward goes to operator review (`IdeaReward.review_reason`): 60 days after acceptance with its sender
/// still not payout-ready (the owner's Q6).
pub const REVIEW_PAYEE_NOT_READY_SIXTY_DAYS: &str = "payee_not_ready_sixty_days";
/// Why a promised reward goes to operator review when a transfer attempt's outcome stayed unknown past
/// [`TRANSFER_REPLAY_MS`], or can't be repeated to the account it named: the transfer may exist, so an operator settles it
/// in Stripe before anything else moves.
pub const REVIEW_TRANSFER_UNKNOWN: &str = crate::payment_release::REVIEW_TRANSFER_UNKNOWN;
pub use crate::payment_release::{
    transfer_outcome, transfer_step, TransferOutcome, TransferStage, TRANSFER_REPLAY_MS,
};

/// What an operator's confirm of a transfer rests on, from the room's rows alone (slice R7). The reads of Stripe and of the
/// payee's own object come after, and [`gate_transfer`] decides on them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfirmFacts<'a> {
    pub status: RewardStatus,
    pub version: i64,
    pub expected_version: i64,
    /// Where the reward's transfer stands, from its attempt row.
    pub transfer: TransferStage,
    /// The room's payee, from its own record.
    pub payee_id: &'a str,
    pub operator_id: &'a str,
    pub funder_id: &'a str,
    /// The round's charge is held for operators: a dispute, or a refund made outside Podster, seen on it.
    pub round_held: bool,
    /// A promised reward is paid while the switches are off, but never outside test mode.
    pub switches: Switches,
    pub now: i64,
}

/// What a confirm does once every row check passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfirmMove {
    /// Read the round's payment and the payee again, then make transfer attempt `attempt`. `repeat`: the same attempt as
    /// before, whose outcome is unknown, under the same Stripe key, so no second transfer is ever made.
    Transfer { attempt: i64, repeat: bool },
    /// The last attempt's outcome stayed unknown past [`TRANSFER_REPLAY_MS`], while Stripe may have forgotten its key:
    /// `needs_review` with [`REVIEW_TRANSFER_UNKNOWN`], and no call to Stripe.
    GiveUp,
}

/// Decides an operator's confirm on the rows. Never outside test mode (`rewards_off`); never an operator who funded the round
/// or is paid the reward (`self_review`); never a payee who isn't a person (`reward_not_eligible`). From `committed` or
/// `awaiting_payee` (attempt 1, or the one after a refused attempt), `transfer_failed` (the attempt after the refused one),
/// or `release_confirmed` with an attempt whose outcome is unknown (the same attempt again, or [`ConfirmMove::GiveUp`] past
/// [`TRANSFER_REPLAY_MS`]); anything else is `payment_locked`, as is a new attempt from a held round; then the current
/// `version` (`version_conflict`). Readiness isn't decided here: the confirm reads it again ([`gate_transfer`]).
pub fn decide_confirm(f: &ConfirmFacts) -> Result<ConfirmMove, RewardError> {
    f.switches.check_test_key()?;
    if f.operator_id == f.funder_id || f.operator_id == f.payee_id {
        return Err(RewardError::SelfReview);
    }
    if !payee_is_person(f.payee_id) {
        return Err(RewardError::NotEligible);
    }
    let made = match (f.status, f.transfer) {
        (RewardStatus::Committed | RewardStatus::AwaitingPayee, TransferStage::None) => {
            ConfirmMove::Transfer {
                attempt: 1,
                repeat: false,
            }
        }
        (
            RewardStatus::Committed | RewardStatus::AwaitingPayee | RewardStatus::TransferFailed,
            TransferStage::Failed { attempt },
        ) => ConfirmMove::Transfer {
            attempt: attempt.saturating_add(1),
            repeat: false,
        },
        (
            RewardStatus::ReleaseConfirmed,
            TransferStage::Unknown {
                attempt,
                first_called_at,
            },
        ) => {
            if f.now.saturating_sub(first_called_at) >= TRANSFER_REPLAY_MS {
                ConfirmMove::GiveUp
            } else {
                ConfirmMove::Transfer {
                    attempt,
                    repeat: true,
                }
            }
        }
        _ => return Err(RewardError::PaymentLocked),
    };
    if f.round_held && made != ConfirmMove::GiveUp {
        return Err(RewardError::PaymentLocked);
    }
    if f.version != f.expected_version {
        return Err(RewardError::VersionConflict);
    }
    Ok(made)
}

/// What a confirm read just before a transfer: the round's PaymentIntent and charge, fresh from Stripe, and the payee's
/// standing, fresh from their own object, which read their account from Stripe for this confirm (the architect's ruling on
/// PR 1136: readiness at acceptance only picked the first state).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BeforeTransfer {
    /// The PaymentIntent is `succeeded`.
    pub intent_succeeded: bool,
    /// What it charged, in USD, is exactly what the round recorded as received.
    pub amount_matches: bool,
    /// Its charge is the round's own.
    pub charge_matches: bool,
    /// The charge is disputed (a dispute open or lost) or Stripe shows more of it refunded than Podster asked for.
    pub charge_held: bool,
    /// The payee is approved for payouts and Stripe-ready by this confirm's read.
    pub payee_ready: bool,
    /// For a repeat: the account read is the one the unknown attempt named.
    pub same_account: bool,
    /// The attempt repeats one whose outcome is unknown.
    pub repeat: bool,
}

/// What the reads before a transfer allow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferGate {
    /// Make the transfer.
    Go,
    /// No transfer: the reward waits for its payee (`awaiting_payee`) and stays theirs.
    AwaitPayee,
    /// No transfer: `needs_review` with this reason.
    Review(&'static str),
    /// Nothing moves: the charge is held for operators (`payment_locked`).
    Locked,
    /// Nothing moves: the charge isn't one to transfer from (`payment_not_funded`).
    NotFunded,
}

/// Whether the transfer may be made: only from the round's own charge, succeeded for exactly what was received (the owner's
/// decision of 2026-12-04), not disputed or refunded outside Podster, to a payee approved and ready now. An attempt that
/// repeats an unknown one goes only to the account it named, so a payee no longer ready, or on another account, sends the
/// reward to review, since its first attempt may have made the transfer.
pub fn gate_transfer(b: &BeforeTransfer) -> TransferGate {
    if !b.intent_succeeded || !b.amount_matches || !b.charge_matches {
        return TransferGate::NotFunded;
    }
    if b.charge_held {
        return TransferGate::Locked;
    }
    if b.repeat {
        return if b.payee_ready && b.same_account {
            TransferGate::Go
        } else {
            TransferGate::Review(REVIEW_TRANSFER_UNKNOWN)
        };
    }
    if b.payee_ready {
        TransferGate::Go
    } else {
        TransferGate::AwaitPayee
    }
}

named!(
    /// Why a round's charge is held for operators (slice R7): what a read of the charge, brought forward by a Stripe nudge,
    /// or made by a confirm, saw on it.
    RoundHold {
        Dispute => "dispute",
        RefundedOutsidePodster => "refunded_outside_podster",
    }
);

/// What a read of a round's charge says: a dispute still open or lost holds it (one won, or an inquiry closed without a
/// chargeback, doesn't, though Stripe keeps the charge `disputed`); otherwise more refunded than Podster asked for
/// (`podster_refunded_minor`: its own refunds of the round and of rewards, requested or confirmed) is a refund made
/// outside Podster, in Stripe's Dashboard. `dispute` is `None` when the charge isn't disputed.
pub fn charge_hold(
    dispute: Option<crate::payment_operator::DisputeSeen>,
    amount_refunded_minor: i64,
    podster_refunded_minor: i64,
) -> Option<RoundHold> {
    use crate::payment_operator::DisputeSeen;
    match dispute {
        Some(DisputeSeen::Open | DisputeSeen::Lost) => Some(RoundHold::Dispute),
        _ if amount_refunded_minor > podster_refunded_minor.max(0) => {
            Some(RoundHold::RefundedOutsidePodster)
        }
        _ => None,
    }
}

/// The Stripe events about a round's charge that bring a read of it forward: a dispute, or a refund, made in Stripe's
/// Dashboard or by Podster.
pub const CHARGE_EVENTS: &[&str] = &[
    "charge.refunded",
    "charge.refund.updated",
    "charge.dispute.created",
    "charge.dispute.updated",
    "charge.dispute.closed",
    "refund.created",
    "refund.updated",
    "refund.failed",
];

/// Whether a nudge for one of a round's own objects owes a read of its charge (slice R7): an event about the charge, for a
/// round that took money (`funded`, `closed` or `needs_review`, holding a charge). Nothing without a test key.
pub fn charge_read_after_nudge(
    status: RoundStatus,
    has_charge: bool,
    event_type: &str,
    switches: Switches,
) -> bool {
    switches.test_key
        && has_charge
        && CHARGE_EVENTS.contains(&event_type)
        && matches!(
            status,
            RoundStatus::Funded | RoundStatus::Closed | RoundStatus::NeedsReview
        )
}

/// Whether an operator's refund may be asked of Stripe now: only while Stripe shows exactly what Podster accounts for as
/// refunded from the charge, without the refund being asked for (`podster_refunded_minor`). More means a refund made
/// outside Podster, or an earlier attempt of this one that did go through, so a second would refund the funder twice:
/// `payment_locked`, for an operator to look at in Stripe.
pub fn refund_clear(amount_refunded_minor: i64, podster_refunded_minor: i64) -> bool {
    amount_refunded_minor >= 0 && amount_refunded_minor <= podster_refunded_minor.max(0)
}

/// The facts an operator's read of a held round's charge is decided on, from the room's rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChargeRereadFacts<'a> {
    /// Whether the round keeps a charge to read.
    pub has_charge: bool,
    /// Whether the round's charge is held (`idea_round_hold.reason` kept) or a read of it is owed (`read_owed`).
    pub held: bool,
    pub version: i64,
    pub expected_version: i64,
    pub operator_id: &'a str,
    pub funder_id: &'a str,
    pub switches: Switches,
}

/// Decides an operator's read of a held round's charge from Stripe now (the gate before `IDEA_REWARDS` goes on, IDEAS.md
/// section 11.10): only a round whose charge is held or owes a read, that keeps a charge, at its current `version`, never
/// by the operator who funded it, and never outside test mode (`rewards_off`). Every check here passes before Stripe is
/// asked. The read itself moves no money: it records what Stripe shows as the round's hold, or none, and clears an owed
/// read, only when it succeeds.
pub fn decide_charge_reread(facts: &ChargeRereadFacts<'_>) -> Result<(), RewardError> {
    facts.switches.check_test_key()?;
    if facts.operator_id == facts.funder_id {
        return Err(RewardError::SelfReview);
    }
    if !facts.held || !facts.has_charge {
        return Err(RewardError::PaymentLocked);
    }
    if facts.version != facts.expected_version {
        return Err(RewardError::VersionConflict);
    }
    Ok(())
}

/// Decides an operator's refund of a reward to the round's funder: only from `needs_review`, with no transfer made or in
/// doubt, and never by an operator who funded the round or is paid the reward. Never outside test mode (`rewards_off`).
pub fn decide_reward_refund(
    switches: Switches,
    status: RewardStatus,
    has_transfer: bool,
    operator_id: &str,
    funder_id: &str,
    payee_id: &str,
) -> Result<(), RewardError> {
    switches.check_test_key()?;
    if operator_id == funder_id || operator_id == payee_id {
        return Err(RewardError::SelfReview);
    }
    if status != RewardStatus::NeedsReview || has_transfer {
        return Err(RewardError::PaymentLocked);
    }
    Ok(())
}

/// Decides an operator's refund of a round's payment and answers the amount. A round is refunded once: while its refund is
/// `requested` or `refunded`, another is `payment_locked`. With no refund yet, a round held in `needs_review` (never
/// funded) is refunded what Stripe actually charged, over or under the budget, never the budget itself (ruling 97). A
/// refund that `failed`, on a `needs_review` or closed round, is retried for the same amount under the same key, never
/// more than was charged in all. Never by the funder, and never outside test mode (`rewards_off`).
pub fn decide_round_refund(
    switches: Switches,
    round: &Round,
    refund_status: Option<RefundStatus>,
    refund_minor: i64,
    operator_id: &str,
    funder_id: &str,
) -> Result<i64, RewardError> {
    switches.check_test_key()?;
    if operator_id == funder_id {
        return Err(RewardError::SelfReview);
    }
    let retry = refund_minor > 0 && refund_minor <= round.received_minor;
    match (round.status, refund_status) {
        (_, Some(RefundStatus::Requested | RefundStatus::Refunded)) => {
            Err(RewardError::PaymentLocked)
        }
        (RoundStatus::NeedsReview, None) if round.received_minor > 0 => Ok(round.received_minor),
        (RoundStatus::NeedsReview | RoundStatus::Closed, Some(RefundStatus::Failed)) if retry => {
            Ok(refund_minor)
        }
        _ => Err(RewardError::PaymentLocked),
    }
}

/// **Paid out** (IDEAS.md section 11.11): a `transferred` reward becomes `paid_out`, final, once Podster finds its transfer's
/// money in a payout of the payee's account that Stripe reports `paid`. The search and its rules are paid tasks', in
/// [`crate::payment_payout`], taken here through its generic functions, never copied: matching only through a payout's
/// balance transactions, failed and canceled payouts followed, manual ones passed over, bounded reads, and 60 days without
/// a `paid` payout sending the reward to operators ([`REVIEW_PAYOUT_UNMATCHED`]).
pub use crate::payment_payout::{PayoutMove, PayoutState, REVIEW_PAYOUT_UNMATCHED};

/// How often a `transferred` reward's payout is searched for with no nudge: the six hours paid tasks re-read a record holding
/// money in.
pub const PAYOUT_RECHECK_MS: i64 = crate::payment_refunds::HOLDING_RECHECK_MS;

/// What the payout a read found (`seen`, `None` when none carried the money) does to a reward in `status`, whose
/// `payout_status` is `recorded`. Only a `transferred` reward moves. While the round's charge is held for a dispute
/// (`dispute_held`, open or lost: the room's hold doesn't tell them apart, so it fails closed; or a read of the charge a
/// nudge owed is still to be made), a `paid` payout is only
/// recorded and the reward stays `transferred`, not final, as a paid task with a dispute open does.
pub fn observe_reward_payout(
    status: RewardStatus,
    seen: Option<PayoutState>,
    recorded: Option<PayoutState>,
    dispute_held: bool,
) -> PayoutMove {
    crate::payment_payout::observe(
        status == RewardStatus::Transferred,
        seen,
        recorded,
        dispute_held,
    )
}

/// Whether a reward goes to `needs_review` ([`REVIEW_PAYOUT_UNMATCHED`]) at `now`: still `transferred`, no `paid` payout
/// recorded, its round's charge not held for a dispute, and its transfer at least 60 days old. Its scheduled searches stop
/// then ([`payout_read_due`]): an operator looks in Stripe's Dashboard.
pub fn reward_unmatched_too_long(
    status: RewardStatus,
    transferred_at: Option<i64>,
    recorded: Option<PayoutState>,
    dispute_held: bool,
    now: i64,
) -> bool {
    crate::payment_payout::unmatched_after(
        status == RewardStatus::Transferred,
        transferred_at,
        recorded,
        dispute_held,
        now,
    )
}

/// Whether a reward's payout is searched for at all: only while it's `transferred`. Once `paid_out` (final), or sent to
/// review, nothing reads it again.
pub fn payout_read_due(status: RewardStatus) -> bool {
    status == RewardStatus::Transferred
}

/// A promised reward's payout facts, as stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Payout<'a> {
    pub status: RewardStatus,
    /// A transfer was made (`transferred_at` is set).
    pub transferred: bool,
    pub payee_ready_by: Option<i64>,
    pub review_reason: Option<&'a str>,
    pub payout_status: Option<&'a str>,
    pub refund_status: Option<&'a str>,
}

/// A promised reward's payout as one reader sees it (ruling 92).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PayoutView<'a> {
    pub status: &'static str,
    pub payee_ready_by: Option<i64>,
    pub review_reason: Option<&'a str>,
    pub payout_status: Option<&'a str>,
    pub refund_status: Option<&'a str>,
}

/// The payout as a reader sees it. `sees_payout` is `podster_policy::idea_rewards::sees_payout`: the payee, the room's owner,
/// human admins and operators see it whole. Anyone else, Coordinators and other triagers included, sees only `pending` until
/// a transfer was made, then `transferred`; or `ended` for a reward refunded to the funder without ever being transferred,
/// once Stripe confirmed the refund (`pending` while it's only requested; ruling 97, amending 92); and no readiness, review, payout or refund detail, so a sender not yet set up for payouts is
/// never shown to them.
pub fn view<'a>(payout: &Payout<'a>, sees_payout: bool) -> PayoutView<'a> {
    if sees_payout {
        return PayoutView {
            status: payout.status.name(),
            payee_ready_by: payout.payee_ready_by,
            review_reason: payout.review_reason,
            payout_status: payout.payout_status,
            refund_status: payout.refund_status,
        };
    }
    PayoutView {
        status: if payout.transferred {
            "transferred"
        } else if payout.status == RewardStatus::Refunded
            && payout.refund_status == Some(RefundStatus::Refunded.name())
        {
            "ended"
        } else {
            "pending"
        },
        payee_ready_by: None,
        review_reason: None,
        payout_status: None,
        refund_status: None,
    }
}

/// The most items one page of the operators' queue answers (slice R7), rewards and rounds together, as for paid tasks.
pub const QUEUE_PAGE: usize = 50;

/// Whether an ID is a reward's (`irw_` and 32 lower-case hex digits) or a round's (`ird_`), as the contract's paths take
/// them.
pub fn is_record_id(id: &str, prefix: &str) -> bool {
    (prefix == REWARD_ID_PREFIX || prefix == ROUND_ID_PREFIX)
        && id.len() == 36
        && id.strip_prefix(prefix).is_some_and(|hex| {
            hex.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
}

/// The operators' queue cursor after an item: when it last changed and its ID.
pub fn cursor_of(since: i64, id: &str) -> String {
    format!("{since}.{id}")
}

/// A cursor as [`cursor_of`] makes one, or `None` for anything else. An empty cursor is the start, and is the caller's.
pub fn parse_cursor(cursor: &str) -> Option<(i64, String)> {
    let (since, id) = cursor.split_once('.')?;
    let since_ok =
        !since.is_empty() && since.len() <= 16 && since.bytes().all(|b| b.is_ascii_digit());
    if !since_ok || !(is_record_id(id, REWARD_ID_PREFIX) || is_record_id(id, ROUND_ID_PREFIX)) {
        return None;
    }
    Some((since.parse().ok()?, id.to_string()))
}

/// Whether an item whose queue time is `since` comes after the cursor, in the queue's order: oldest first, then by ID.
pub fn after_cursor(since: i64, id: &str, cursor: Option<&(i64, String)>) -> bool {
    crate::payment_operator::after_cursor(since, id, cursor)
}
