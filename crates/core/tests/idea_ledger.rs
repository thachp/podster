#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! The pilot ledger's idea-reward rule (IDEAS.md section 7.6; ruling 97): new money only with both switches and a test key,
//! within the Q6 budget and the 2,000 USD pilot limit; money leaving only in test mode; money coming back always counted;
//! calls applied in the room's order.

use podster_core::idea_ledger::*;
use podster_core::idea_rewards::{RewardError, Switches, PILOT_OUTSTANDING_MAX_MINOR};

const ON: Switches = Switches {
    idea_rewards: true,
    paid_tasks: true,
    test_key: true,
};

#[test]
fn a_reserve_needs_both_switches_and_a_test_key() {
    assert_eq!(decide_reserve(ON, 0, 10_000), Ok(()));
    for off in [
        Switches {
            idea_rewards: false,
            ..ON
        },
        Switches {
            paid_tasks: false,
            ..ON
        },
        Switches {
            test_key: false,
            ..ON
        },
    ] {
        assert_eq!(decide_reserve(off, 0, 10_000), Err(RewardError::RewardsOff));
    }
}

#[test]
fn a_reserve_takes_a_budget_within_the_q6_figures_only() {
    assert_eq!(decide_reserve(ON, 0, 2_500), Ok(()));
    assert_eq!(decide_reserve(ON, 0, 50_000), Ok(()));
    for budget in [0, -1, 2_499, 50_001, i64::MAX] {
        assert_eq!(
            decide_reserve(ON, 0, budget),
            Err(RewardError::InvalidArgument("budget_minor"))
        );
    }
}

#[test]
fn a_reserve_stays_within_the_pilot_limit_beside_every_other_round() {
    assert_eq!(
        decide_reserve(ON, PILOT_OUTSTANDING_MAX_MINOR - 50_000, 50_000),
        Ok(())
    );
    assert_eq!(
        decide_reserve(ON, PILOT_OUTSTANDING_MAX_MINOR - 49_999, 50_000),
        Err(RewardError::RewardsLimit)
    );
    // A ledger already over the limit, as a settle that counted more can leave it, takes nothing new.
    assert_eq!(
        decide_reserve(ON, PILOT_OUTSTANDING_MAX_MINOR + 1, 2_500),
        Err(RewardError::RewardsLimit)
    );
    assert_eq!(
        decide_reserve(ON, -1, 2_500),
        Err(RewardError::RewardsLimit)
    );
}

#[test]
fn money_leaving_waits_outside_test_mode_and_money_back_always_counts() {
    let live = Switches {
        test_key: false,
        ..ON
    };
    let off = Switches {
        idea_rewards: false,
        paid_tasks: false,
        ..ON
    };
    assert_eq!(decide_settle(ON, 10_000, 4_000), Ok(Settle::Apply(4_000)));
    // Switched off, a refund or a transfer is still recorded.
    assert_eq!(decide_settle(off, 10_000, 0), Ok(Settle::Apply(0)));
    assert_eq!(decide_settle(live, 10_000, 4_000), Ok(Settle::Wait));
    assert_eq!(
        decide_settle(live, 10_000, 10_000),
        Ok(Settle::Apply(10_000))
    );
    assert_eq!(decide_settle(live, 0, 10_000), Ok(Settle::Apply(10_000)));
    // What Stripe charged may be more than the budget; Podster holds it, so it counts.
    assert_eq!(decide_settle(ON, 10_000, 12_000), Ok(Settle::Apply(12_000)));
}

#[test]
fn a_settle_outside_its_bounds_is_refused() {
    for outstanding in [-1, MAX_OUTSTANDING_MINOR + 1, i64::MIN, i64::MAX] {
        assert_eq!(
            decide_settle(ON, 0, outstanding),
            Err(RewardError::InvalidArgument("outstanding_minor"))
        );
    }
    assert_eq!(
        decide_settle(ON, 0, MAX_OUTSTANDING_MINOR),
        Ok(Settle::Apply(MAX_OUTSTANDING_MINOR))
    );
}

#[test]
fn calls_apply_in_the_rooms_order() {
    assert!(applies(None, 1));
    assert!(applies(Some(3), 3));
    assert!(applies(Some(3), 4));
    assert!(!applies(Some(3), 2));
    assert!(!applies(None, 0));
    assert!(!applies(None, -1));
}
