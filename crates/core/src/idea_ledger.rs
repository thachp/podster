//! The pilot ledger's idea-reward side (issue 919 phase 2, slice R4; [ideas](../../../docs/spec/IDEAS.md) section 7.6; the
//! owner's Q6; the architect's ruling 97). Pure: the ledger's object reads its rows, asks this, and writes what it decides.
//!
//! Across the whole pilot, at most [`crate::idea_rewards::PILOT_OUTSTANDING_MAX_MINOR`] of idea-reward money may be funded and not yet
//! transferred or refunded, held apart from paid tasks' own limit. Each round holds one row in the ledger, under its own ID:
//!
//! - **Reserved** with its whole budget before anything is sent to Stripe ([`decide_reserve`]): new money, so it needs both
//!   switches on and a test key, a budget within the Q6 figures, and room under the pilot's limit beside every other round.
//! - **Settled** as the room's own record moves ([`decide_settle`]): what the round still holds, `received − transferred −
//!   refunded` once funded, or 0 when its Checkout expired or its payment failed. A settle that counts **less** is money
//!   leaving, so it needs a test key, and outside test mode it waits and the ledger keeps counting, which fails closed. A
//!   settle that counts **more**, such as a refund read as failed, always applies, whatever the limits say now: the money
//!   is back, and counting it is failing closed. It may count more than the budget, since what Stripe charged
//!   (`received_minor`, ruling 97) is what Podster holds.
//! - **In the order the room made them** ([`applies`]): every call carries the round's next number from its room, and one
//!   is applied only if no later one for the round was. A settle that overtook its own reserve leaves the number behind, so
//!   the late reserve is refused rather than counting a round the room has already let go.
//!
//! The ledger is an authority for the pilot's limit alone, never for who funds or is paid, which the room decides.
use crate::idea_rewards::{
    pilot_allows, RewardError, Switches, MAX_BUDGET_MINOR, MIN_BUDGET_MINOR,
};

/// The most one round may count in the ledger, in cents: the most Stripe could have charged that a room records
/// (`idea_round.received_minor`'s bound). A round counts at most this, so a sum over the pilot's rounds never overflows.
pub const MAX_OUTSTANDING_MINOR: i64 = 100_000_000;

/// Whether the ledger applies a call for a round, given the latest number it applied for that round (`stored`) and the
/// call's own. A call applies when its number is at least the latest: an equal one is the same call repeated, and a lower
/// one was overtaken by a later call. Every call carries a number; one below 1 never applies.
pub fn applies(stored: Option<i64>, incoming: i64) -> bool {
    incoming >= 1 && stored.is_none_or(|latest| incoming >= latest)
}

/// A round's row as the ledger already holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Held {
    /// The budget it reserved; 0 for a row a settle made before its reserve arrived.
    pub reserved_minor: i64,
    /// What it counts now.
    pub outstanding_minor: i64,
    /// The number of the latest call applied to it. Every settle moves it, so a call carrying the same number is the same
    /// reserve again, never one after a settle.
    pub seq: i64,
}

/// What a reserve does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reserve {
    /// The same reserve again (the same call number, nothing applied since) while the round still counts all of it: taken
    /// again, counted once.
    Repeat,
    /// A new reservation of the whole budget, which the ledger writes.
    Fresh,
}

/// Why a reserve was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReserveRefusal {
    /// One of the reward refusals: `rewards_off`, `invalid_argument` or `idea_rewards_limit`.
    Reward(RewardError),
    /// `round_still_counting`: the round already counts money and this isn't the same reserve again. Replacing its count
    /// would drop money it still holds, so the room settles it to 0 before it reserves again.
    StillCounting,
}

impl ReserveRefusal {
    /// The reason the ledger answers. The room turns it into its own refusal; it never reaches a caller as is.
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            ReserveRefusal::Reward(refusal) => refusal.code(),
            ReserveRefusal::StillCounting => "round_still_counting",
        }
    }
}

/// Decides reserving a round's budget under the pilot's limit, given the call's number, the round's row if the ledger holds
/// one, and what every other round counts. Only a call with the row's own number, the reserve that made it, is the same
/// reserve again: one after a settle, even a settle back to exactly the budget, carries a later number and is refused. Refusals in order: `rewards_off` (a key that isn't a test key, or either switch off), before even
/// the same reserve again is taken, so no path skips them (ruling 97); `round_still_counting` for a row that counts money
/// and isn't the same reserve again; `invalid_argument` (a budget outside the Q6 figures) and `idea_rewards_limit`. A row
/// that counts nothing, settled to 0 or made by an early settle, takes a fresh reserve.
pub fn decide_reserve(
    switches: Switches,
    seq: i64,
    held: Option<Held>,
    others_outstanding_minor: i64,
    budget_minor: i64,
) -> Result<Reserve, ReserveRefusal> {
    switches.check_test_key().map_err(ReserveRefusal::Reward)?;
    if !switches.on() {
        return Err(ReserveRefusal::Reward(RewardError::RewardsOff));
    }
    if let Some(held) = held {
        if held.seq == seq
            && held.reserved_minor > 0
            && held.reserved_minor == budget_minor
            && held.outstanding_minor == budget_minor
        {
            return Ok(Reserve::Repeat);
        }
        if held.outstanding_minor != 0 {
            return Err(ReserveRefusal::StillCounting);
        }
    }
    if !(MIN_BUDGET_MINOR..=MAX_BUDGET_MINOR).contains(&budget_minor) {
        return Err(ReserveRefusal::Reward(RewardError::InvalidArgument(
            "budget_minor",
        )));
    }
    if !pilot_allows(others_outstanding_minor, budget_minor) {
        return Err(ReserveRefusal::Reward(RewardError::RewardsLimit));
    }
    Ok(Reserve::Fresh)
}

/// What a settle does to a round's row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Settle {
    /// The round now counts this much.
    Apply(i64),
    /// Money leaving outside test mode: nothing changes, and the round keeps counting what it did.
    Wait,
}

/// Decides a settle of a round that counts `current_minor` to `outstanding_minor`, what the room's record says it still
/// holds. Counting less needs a test key ([`Settle::Wait`] otherwise); counting the same or more always applies. Refused
/// `invalid_argument` outside 0 to [`MAX_OUTSTANDING_MINOR`]. The switches being off never stops one: off keeps refunds and
/// promised rewards working (section 7.6).
pub fn decide_settle(
    switches: Switches,
    current_minor: i64,
    outstanding_minor: i64,
) -> Result<Settle, RewardError> {
    if !(0..=MAX_OUTSTANDING_MINOR).contains(&outstanding_minor) {
        return Err(RewardError::InvalidArgument("outstanding_minor"));
    }
    if outstanding_minor < current_minor && !switches.test_key {
        return Ok(Settle::Wait);
    }
    Ok(Settle::Apply(outstanding_minor))
}
