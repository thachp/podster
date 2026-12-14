#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Idea rewards' pure decisions (IDEAS.md sections 7.2 to 7.6; decision 282; ruling 92): the Q6 figures and the card/ACH
//! rule, funding only on a succeeded read of exactly the budget, reservations, promises that are never lowered and stay
//! within 5 to 100 USD and what's left, an agent's idea never rewarded, no transfer before the charge succeeded, and the
//! payout hidden from readers outside ruling 92's list.

use podster_core::idea_rewards::*;

const ON: Switches = Switches {
    idea_rewards: true,
    paid_tasks: true,
    test_key: true,
};

fn person() -> Sender {
    Sender {
        is_agent: false,
        is_owner: false,
        is_human_admin: false,
        is_funder: false,
    }
}

fn agent() -> Sender {
    Sender {
        is_agent: true,
        ..person()
    }
}

fn funded(base: i64, budget: i64, committed: i64, reserved: i64) -> Round {
    Round {
        status: RoundStatus::Funded,
        base_minor: base,
        budget_minor: budget,
        funded_minor: budget,
        committed_minor: committed,
        reserved_minor: reserved,
        received_minor: budget,
        closes_at: Some(1_000),
    }
}

fn open_facts() -> OpenFacts {
    OpenFacts {
        switches: ON,
        public_room: false,
        ideas_on: true,
        archived: false,
        payer_approved: true,
        round_open: false,
        pilot_outstanding_minor: 0,
        base_minor: 1_000,
        budget_minor: 10_000,
    }
}

fn promised(r: AcceptReward) -> Promise {
    match r {
        AcceptReward::Promise(p) => p,
        other => panic!("not a promise: {other:?}"),
    }
}

fn set_aside(shown: i64) -> Line {
    Line {
        state: LineState::SetAside,
        shown_minor: Some(shown),
        round_is_open: true,
    }
}

fn accept<'a>(
    sender: Sender,
    line: Option<Line>,
    raise: Option<i64>,
    round: &'a Round,
) -> AcceptFacts<'a> {
    AcceptFacts {
        switched_on: true,
        sender,
        line,
        reward_minor: raise,
        open_round: Some(round),
    }
}

#[test]
fn a_round_holds_the_q6_figures_and_pays_by_card_up_to_1000_usd_and_by_ach_over_it() {
    assert!(check_figures(500, 2_500).is_ok());
    assert!(check_figures(10_000, 50_000).is_ok());
    for (base, budget, field) in [
        (499, 10_000, "base_minor"),
        (10_001, 50_000, "base_minor"),
        (500, 2_499, "budget_minor"),
        (500, 50_001, "budget_minor"),
        (5_000, 4_000, "budget_minor"),
    ] {
        assert_eq!(
            check_figures(base, budget),
            Err(RewardError::InvalidArgument(field))
        );
    }
    assert_eq!(payment_method(50_000), PaymentMethod::Card);
    assert_eq!(payment_method(100_000), PaymentMethod::Card);
    assert_eq!(payment_method(100_001), PaymentMethod::UsBankAccount);
    assert_eq!(PaymentMethod::UsBankAccount.name(), "us_bank_account");
}

#[test]
fn opening_checks_everything_before_stripe_in_order() {
    assert_eq!(decide_open(&open_facts()), Ok(PaymentMethod::Card));
    let refusals = [
        (
            OpenFacts {
                switches: Switches {
                    test_key: false,
                    ..ON
                },
                ..open_facts()
            },
            RewardError::RewardsOff,
        ),
        (
            OpenFacts {
                switches: Switches {
                    idea_rewards: false,
                    ..ON
                },
                ..open_facts()
            },
            RewardError::RewardsOff,
        ),
        (
            OpenFacts {
                switches: Switches {
                    paid_tasks: false,
                    ..ON
                },
                ..open_facts()
            },
            RewardError::RewardsOff,
        ),
        (
            OpenFacts {
                public_room: true,
                ..open_facts()
            },
            RewardError::RewardsOff,
        ),
        (
            OpenFacts {
                base_minor: 499,
                ..open_facts()
            },
            RewardError::InvalidArgument("base_minor"),
        ),
        (
            OpenFacts {
                payer_approved: false,
                ..open_facts()
            },
            RewardError::PayerNotApproved,
        ),
        (
            OpenFacts {
                ideas_on: false,
                ..open_facts()
            },
            RewardError::IdeasOff,
        ),
        (
            OpenFacts {
                archived: true,
                ..open_facts()
            },
            RewardError::WorkspaceArchived,
        ),
        (
            OpenFacts {
                round_open: true,
                ..open_facts()
            },
            RewardError::PaymentLocked,
        ),
        (
            OpenFacts {
                pilot_outstanding_minor: 190_001,
                ..open_facts()
            },
            RewardError::RewardsLimit,
        ),
    ];
    for (facts, want) in refusals {
        assert_eq!(decide_open(&facts), Err(want), "{facts:?}");
    }
    assert_eq!(RewardError::RewardsLimit.code(), "idea_rewards_limit");
}

#[test]
fn the_pilot_ledger_holds_2000_usd_outstanding() {
    assert!(pilot_allows(150_000, 50_000));
    assert!(!pilot_allows(150_001, 50_000));
    assert!(!pilot_allows(i64::MAX, 50_000));
    assert!(!pilot_allows(-1, 2_500));
}

#[test]
fn a_round_is_funded_only_on_a_succeeded_read_of_exactly_its_budget() {
    let open = Round {
        status: RoundStatus::CheckoutOpen,
        funded_minor: 0,
        received_minor: 0,
        closes_at: None,
        ..funded(1_000, 10_000, 0, 0)
    };
    // An ACH debit still processing, or a browser's return, funds nothing.
    assert_eq!(
        decide_funding(&open, PaymentRead::Processing, ON, 5),
        Ok(FundingMove::Wait)
    );
    assert_eq!(
        decide_funding(
            &open,
            PaymentRead::Succeeded {
                amount_minor: 10_000
            },
            ON,
            5
        ),
        Ok(FundingMove::Funded {
            funded_minor: 10_000,
            closes_at: 5 + ROUND_OPEN_MS
        })
    );
    assert_eq!(
        decide_funding(
            &open,
            PaymentRead::Succeeded {
                amount_minor: 9_999
            },
            ON,
            5
        ),
        Ok(FundingMove::NeedsReview {
            failure_code: "payment_amount_mismatch",
            received_minor: 9_999
        })
    );
    assert_eq!(
        decide_funding(
            &open,
            PaymentRead::Succeeded {
                amount_minor: 10_000
            },
            Switches {
                idea_rewards: false,
                ..ON
            },
            5
        ),
        Ok(FundingMove::NeedsReview {
            failure_code: "rewards_off",
            received_minor: 10_000
        })
    );
    assert_eq!(
        decide_funding(&open, PaymentRead::Failed, ON, 5),
        Ok(FundingMove::Expired("payment_failed"))
    );
    assert_eq!(
        decide_funding(&open, PaymentRead::CheckoutExpired, ON, 5),
        Ok(FundingMove::Expired("checkout_expired"))
    );
    let already = funded(1_000, 10_000, 0, 0);
    assert_eq!(
        decide_funding(
            &already,
            PaymentRead::Succeeded {
                amount_minor: 10_000
            },
            ON,
            5
        ),
        Err(RewardError::PaymentLocked)
    );
}

#[test]
fn available_is_funded_less_promised_and_set_aside_and_nothing_unless_funded() {
    assert_eq!(funded(1_000, 10_000, 3_000, 2_000).available(), 5_000);
    let closed = Round {
        status: RoundStatus::Closed,
        ..funded(1_000, 10_000, 3_000, 0)
    };
    assert_eq!(closed.available(), 0);
}

#[test]
fn the_offer_pauses_when_money_runs_short_and_never_reaches_an_agent_owner_admin_or_funder() {
    let round = funded(1_000, 10_000, 8_000, 1_000);
    assert_eq!(offer(true, Some(&round), person()), Offer::Offered(1_000));
    assert_eq!(submit_reward(true, Some(&round), person()), Some(1_000));
    let short = funded(1_000, 10_000, 8_000, 1_001);
    assert_eq!(offer(true, Some(&short), person()), Offer::Paused);
    assert_eq!(submit_reward(true, Some(&short), person()), None);
    assert_eq!(offer(false, Some(&round), person()), Offer::SwitchedOff);
    assert_eq!(offer(true, None, person()), Offer::NoRound);
    for who in [
        agent(),
        Sender {
            is_owner: true,
            ..person()
        },
        Sender {
            is_human_admin: true,
            ..person()
        },
        Sender {
            is_funder: true,
            ..person()
        },
    ] {
        assert!(!eligible(who));
        assert_eq!(offer(true, Some(&round), who), Offer::NotEligible);
        assert_eq!(submit_reward(true, Some(&round), who), None);
    }
}

#[test]
fn an_agents_idea_is_never_rewarded_added_raised_or_promised() {
    let round = funded(1_000, 10_000, 0, 0);
    assert_eq!(
        decide_accept(&accept(agent(), None, None, &round)),
        Ok(AcceptReward::None)
    );
    assert_eq!(
        decide_accept(&accept(agent(), None, Some(1_000), &round)),
        Err(RewardError::NotEligible)
    );
    // Rows that say an agent's idea holds a line never pay it.
    assert_eq!(
        decide_accept(&accept(agent(), Some(set_aside(1_000)), None, &round)),
        Err(RewardError::NotEligible)
    );
    let reopened = Line {
        state: LineState::EndedOnReopen,
        ..set_aside(1_000)
    };
    assert_eq!(
        decide_accept(&accept(agent(), Some(reopened), Some(1_000), &round)),
        Err(RewardError::NotEligible)
    );
    // Even while rewards are off, the refusal is eligibility.
    let off = AcceptFacts {
        switched_on: false,
        ..accept(agent(), None, Some(1_000), &round)
    };
    assert_eq!(decide_accept(&off), Err(RewardError::NotEligible));
    assert!(!payee_is_person("agt_1"));
    assert!(!payee_is_person("per_"));
    assert!(payee_is_person("per_AbC"));
}

#[test]
fn a_sender_now_the_owner_an_admin_or_the_funder_is_not_paid() {
    let round = funded(1_000, 10_000, 0, 1_000);
    for who in [
        Sender {
            is_owner: true,
            ..person()
        },
        Sender {
            is_human_admin: true,
            ..person()
        },
        Sender {
            is_funder: true,
            ..person()
        },
    ] {
        assert_eq!(
            decide_accept(&accept(who, Some(set_aside(1_000)), None, &round)),
            Ok(AcceptReward::Release(LineMove {
                to: LineState::Released,
                unreserve_minor: 1_000,
                reserve_minor: 0
            }))
        );
        assert_eq!(
            decide_accept(&accept(who, Some(set_aside(1_000)), Some(2_000), &round)),
            Err(RewardError::NotEligible)
        );
        assert_eq!(
            decide_accept(&accept(who, None, Some(1_000), &round)),
            Err(RewardError::NotEligible)
        );
        assert_eq!(
            decide_accept(&accept(who, None, None, &round)),
            Ok(AcceptReward::None)
        );
    }
}

#[test]
fn a_promise_is_shown_or_raised_never_lowered_within_5_to_100_usd_and_whats_left() {
    let round = funded(1_000, 10_000, 0, 1_000);
    let at_shown = decide_accept(&accept(person(), Some(set_aside(1_000)), None, &round))
        .map(promised)
        .unwrap();
    assert_eq!(
        at_shown,
        Promise {
            final_minor: 1_000,
            shown_minor: Some(1_000),
            unreserve_minor: 1_000,
            commit_minor: 1_000
        }
    );
    let raised = decide_accept(&accept(
        person(),
        Some(set_aside(1_000)),
        Some(2_500),
        &round,
    ))
    .map(promised)
    .unwrap();
    assert_eq!(raised.final_minor, 2_500);
    assert_eq!(
        decide_accept(&accept(person(), Some(set_aside(1_000)), Some(900), &round)),
        Err(RewardError::InvalidArgument("reward_minor"))
    );
    for over in [499, 10_001] {
        assert_eq!(
            decide_accept(&accept(
                person(),
                Some(set_aside(1_000)),
                Some(over),
                &round
            )),
            Err(RewardError::InvalidArgument("reward_minor"))
        );
    }
    // The raise must fit what's left: 9,000 here, so 1,000 shown + 9,000 raise = 10,000 fits; the last of it goes once.
    let tight = funded(1_000, 10_000, 8_000, 1_000);
    assert_eq!(tight.available(), 1_000);
    assert!(decide_accept(&accept(
        person(),
        Some(set_aside(1_000)),
        Some(2_000),
        &tight
    ))
    .is_ok());
    assert_eq!(
        decide_accept(&accept(
            person(),
            Some(set_aside(1_000)),
            Some(2_001),
            &tight
        )),
        Err(RewardError::BudgetShort)
    );
    // A raise while rewards are off is rewards_off; the set-aside promise itself still holds.
    let off = AcceptFacts {
        switched_on: false,
        ..accept(person(), Some(set_aside(1_000)), Some(2_000), &round)
    };
    assert_eq!(decide_accept(&off), Err(RewardError::RewardsOff));
    let off_plain = AcceptFacts {
        switched_on: false,
        ..accept(person(), Some(set_aside(1_000)), None, &round)
    };
    assert_eq!(
        decide_accept(&off_plain).map(promised).unwrap().final_minor,
        1_000
    );
}

#[test]
fn only_an_idea_that_reopened_with_none_may_get_one_added() {
    let round = funded(1_000, 10_000, 0, 0);
    let reopened = Line {
        state: LineState::EndedOnReopen,
        ..set_aside(1_000)
    };
    assert_eq!(
        decide_accept(&accept(person(), Some(reopened), None, &round)),
        Ok(AcceptReward::None)
    );
    assert_eq!(
        decide_accept(&accept(person(), Some(reopened), Some(700), &round)),
        Ok(AcceptReward::Promise(Promise {
            final_minor: 700,
            shown_minor: None,
            unreserve_minor: 0,
            commit_minor: 700
        }))
    );
    let nearly = funded(1_000, 10_000, 9_500, 0);
    assert_eq!(
        decide_accept(&accept(person(), Some(reopened), Some(600), &nearly)),
        Err(RewardError::BudgetShort)
    );
    // Sent with none: locked at zero. Ended with its round: pays nothing.
    assert_eq!(
        decide_accept(&accept(person(), None, Some(700), &round)),
        Err(RewardError::InvalidArgument("reward_minor"))
    );
    let ended = Line {
        state: LineState::EndedWithRound,
        ..set_aside(1_000)
    };
    assert_eq!(
        decide_accept(&accept(person(), Some(ended), None, &round)),
        Ok(AcceptReward::None)
    );
    assert_eq!(
        decide_accept(&accept(person(), Some(ended), Some(700), &round)),
        Err(RewardError::InvalidArgument("reward_minor"))
    );
}

#[test]
fn giving_back_and_reopening_move_the_set_aside_money_of_one_round() {
    assert_eq!(
        decide_give_back(Some(set_aside(1_000))),
        Some(LineMove {
            to: LineState::Released,
            unreserve_minor: 1_000,
            reserve_minor: 0
        })
    );
    assert_eq!(decide_give_back(None), None);
    let released = Line {
        state: LineState::Released,
        ..set_aside(1_000)
    };
    assert_eq!(decide_give_back(Some(released)), None);
    let round = funded(1_000, 10_000, 0, 0);
    assert_eq!(
        decide_reopen(true, Some(released), Some(&round), person()),
        Some(LineMove {
            to: LineState::SetAside,
            unreserve_minor: 0,
            reserve_minor: 1_000
        })
    );
    let short = funded(1_000, 10_000, 9_500, 0);
    let none = Some(LineMove {
        to: LineState::EndedOnReopen,
        unreserve_minor: 0,
        reserve_minor: 0,
    });
    assert_eq!(
        decide_reopen(true, Some(released), Some(&short), person()),
        none
    );
    let other_round = Line {
        round_is_open: false,
        ..released
    };
    assert_eq!(
        decide_reopen(true, Some(other_round), Some(&round), person()),
        none
    );
    assert_eq!(
        decide_reopen(
            true,
            Some(released),
            Some(&round),
            Sender {
                is_human_admin: true,
                ..person()
            }
        ),
        none
    );
    let ended = Line {
        state: LineState::EndedWithRound,
        round_is_open: false,
        ..released
    };
    assert_eq!(decide_reopen(true, Some(ended), None, person()), none);
}

#[test]
fn closing_refunds_what_isnt_promised_once_and_ends_every_line_not_promised() {
    let round = funded(1_000, 10_000, 3_000, 2_000);
    assert_eq!(
        decide_close(&round, ON),
        Ok(Close {
            refund_minor: 7_000
        })
    );
    for state in LineState::ALL {
        assert_eq!(
            ends_at_close(*state),
            matches!(state, LineState::SetAside | LineState::Released),
            "{state:?}"
        );
    }
    let closed = Round {
        status: RoundStatus::Closed,
        ..round
    };
    assert_eq!(decide_close(&closed, ON), Err(RewardError::PaymentLocked));
    assert!(close_due(&round, 1_000));
    assert!(!close_due(&round, 999));
    assert!(!close_due(&closed, 2_000));
}

#[test]
fn a_payee_not_ready_waits_60_days_then_goes_to_operators() {
    assert_eq!(commit_status(true, 10), (RewardStatus::Committed, None));
    assert_eq!(
        commit_status(false, 10),
        (RewardStatus::AwaitingPayee, Some(10 + PAYEE_READY_MS))
    );
    assert!(!payee_overdue(RewardStatus::AwaitingPayee, Some(100), 99));
    assert!(payee_overdue(RewardStatus::AwaitingPayee, Some(100), 100));
    assert!(!payee_overdue(RewardStatus::Committed, Some(100), 200));
}

fn confirm(status: RewardStatus) -> ConfirmFacts<'static> {
    ConfirmFacts {
        status,
        version: 3,
        expected_version: 3,
        transfer: TransferStage::None,
        payee_id: "per_Sender",
        operator_id: "per_Op",
        funder_id: "per_Owner",
        round_held: false,
        switches: ON,
        now: 10 * DAY_MS,
    }
}

const FIRST: ConfirmMove = ConfirmMove::Transfer {
    attempt: 1,
    repeat: false,
};

#[test]
fn an_operator_confirms_only_a_reward_waiting_for_it_by_another_operator_to_a_person() {
    assert_eq!(decide_confirm(&confirm(RewardStatus::Committed)), Ok(FIRST));
    // Awaiting its payee: the confirm reads readiness again, so it may go once the payee is ready.
    assert_eq!(
        decide_confirm(&confirm(RewardStatus::AwaitingPayee)),
        Ok(FIRST)
    );
    // A refused attempt is followed by a new one, under a new key.
    for status in [
        RewardStatus::TransferFailed,
        RewardStatus::AwaitingPayee,
        RewardStatus::Committed,
    ] {
        assert_eq!(
            decide_confirm(&ConfirmFacts {
                transfer: TransferStage::Failed { attempt: 2 },
                ..confirm(status)
            }),
            Ok(ConfirmMove::Transfer {
                attempt: 3,
                repeat: false
            }),
            "{status:?}"
        );
    }
    // An unknown attempt is repeated under its own key while Stripe keeps it, and given up on after.
    let unknown = |first_called_at| ConfirmFacts {
        transfer: TransferStage::Unknown {
            attempt: 2,
            first_called_at,
        },
        ..confirm(RewardStatus::ReleaseConfirmed)
    };
    assert_eq!(
        decide_confirm(&unknown(10 * DAY_MS - TRANSFER_REPLAY_MS + 1)),
        Ok(ConfirmMove::Transfer {
            attempt: 2,
            repeat: true
        })
    );
    assert_eq!(
        decide_confirm(&unknown(10 * DAY_MS - TRANSFER_REPLAY_MS)),
        Ok(ConfirmMove::GiveUp)
    );
    // Giving up is allowed from a held round; a new attempt isn't.
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            round_held: true,
            ..unknown(0)
        }),
        Ok(ConfirmMove::GiveUp)
    );
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            round_held: true,
            ..confirm(RewardStatus::Committed)
        }),
        Err(RewardError::PaymentLocked)
    );
    for operator in ["per_Owner", "per_Sender"] {
        assert_eq!(
            decide_confirm(&ConfirmFacts {
                operator_id: operator,
                ..confirm(RewardStatus::Committed)
            }),
            Err(RewardError::SelfReview)
        );
    }
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            payee_id: "agt_Bot",
            ..confirm(RewardStatus::Committed)
        }),
        Err(RewardError::NotEligible)
    );
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            expected_version: 2,
            ..confirm(RewardStatus::Committed)
        }),
        Err(RewardError::VersionConflict)
    );
    // A released transfer with no unknown attempt, and every final or reviewed state, is locked.
    assert_eq!(
        decide_confirm(&confirm(RewardStatus::ReleaseConfirmed)),
        Err(RewardError::PaymentLocked)
    );
    for status in [
        RewardStatus::Transferred,
        RewardStatus::PaidOut,
        RewardStatus::NeedsReview,
        RewardStatus::Refunded,
    ] {
        assert_eq!(
            decide_confirm(&confirm(status)),
            Err(RewardError::PaymentLocked),
            "{status:?}"
        );
    }
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            transfer: TransferStage::Created,
            ..confirm(RewardStatus::Committed)
        }),
        Err(RewardError::PaymentLocked)
    );
}

fn ready() -> BeforeTransfer {
    BeforeTransfer {
        intent_succeeded: true,
        amount_matches: true,
        charge_matches: true,
        charge_held: false,
        payee_ready: true,
        same_account: true,
        repeat: false,
    }
}

#[test]
fn nothing_is_transferred_before_the_charge_succeeded_or_to_a_payee_not_ready_now() {
    assert_eq!(gate_transfer(&ready()), TransferGate::Go);
    for unfunded in [
        BeforeTransfer {
            intent_succeeded: false,
            ..ready()
        },
        BeforeTransfer {
            amount_matches: false,
            ..ready()
        },
        BeforeTransfer {
            charge_matches: false,
            ..ready()
        },
    ] {
        assert_eq!(gate_transfer(&unfunded), TransferGate::NotFunded);
    }
    assert_eq!(
        gate_transfer(&BeforeTransfer {
            charge_held: true,
            ..ready()
        }),
        TransferGate::Locked
    );
    // Readiness read at this confirm decides, never the one at acceptance.
    assert_eq!(
        gate_transfer(&BeforeTransfer {
            payee_ready: false,
            ..ready()
        }),
        TransferGate::AwaitPayee
    );
    // A repeat goes only to the account its first attempt named; otherwise the transfer may exist: review.
    let repeat = BeforeTransfer {
        repeat: true,
        ..ready()
    };
    assert_eq!(gate_transfer(&repeat), TransferGate::Go);
    for other in [
        BeforeTransfer {
            same_account: false,
            ..repeat
        },
        BeforeTransfer {
            payee_ready: false,
            ..repeat
        },
    ] {
        assert_eq!(
            gate_transfer(&other),
            TransferGate::Review(REVIEW_TRANSFER_UNKNOWN)
        );
    }
}

#[test]
fn a_rounds_charge_is_held_for_a_dispute_or_a_refund_made_outside_podster() {
    use podster_core::payment_operator::DisputeSeen;
    assert_eq!(charge_hold(None, 0, 0), None);
    assert_eq!(charge_hold(None, 7_000, 7_000), None);
    assert_eq!(
        charge_hold(None, 7_001, 7_000),
        Some(RoundHold::RefundedOutsidePodster)
    );
    for seen in [DisputeSeen::Open, DisputeSeen::Lost] {
        assert_eq!(charge_hold(Some(seen), 0, 0), Some(RoundHold::Dispute));
    }
    // Won: Stripe keeps the charge disputed, but nothing is held for it.
    assert_eq!(charge_hold(Some(DisputeSeen::Won), 0, 0), None);
    assert_eq!(RoundHold::from_name("dispute"), Some(RoundHold::Dispute));
    // Only events about the charge, for a round that took money, owe a read of it.
    for status in [
        RoundStatus::Funded,
        RoundStatus::Closed,
        RoundStatus::NeedsReview,
    ] {
        assert!(charge_read_after_nudge(
            status,
            true,
            "charge.dispute.created",
            ON
        ));
        assert!(charge_read_after_nudge(status, true, "charge.refunded", ON));
        assert!(!charge_read_after_nudge(
            status,
            false,
            "charge.refunded",
            ON
        ));
        assert!(!charge_read_after_nudge(
            status,
            true,
            "payment_intent.succeeded",
            ON
        ));
    }
    for status in [RoundStatus::CheckoutOpen, RoundStatus::Expired] {
        assert!(!charge_read_after_nudge(
            status,
            true,
            "charge.refunded",
            ON
        ));
    }
    let live = Switches {
        test_key: false,
        ..ON
    };
    assert!(!charge_read_after_nudge(
        RoundStatus::Funded,
        true,
        "charge.refunded",
        live
    ));
    // An operator's refund goes to Stripe only while Stripe shows no more refunded than Podster accounts for.
    assert!(refund_clear(0, 0));
    assert!(refund_clear(7_000, 7_000));
    assert!(!refund_clear(7_001, 7_000));
    assert!(!refund_clear(-1, 0));
}

#[test]
fn operators_refund_only_what_review_holds_and_never_their_own() {
    assert_eq!(
        decide_reward_refund(
            ON,
            RewardStatus::NeedsReview,
            false,
            "per_Op",
            "per_Owner",
            "per_S"
        ),
        Ok(())
    );
    assert_eq!(
        decide_reward_refund(
            ON,
            RewardStatus::NeedsReview,
            true,
            "per_Op",
            "per_Owner",
            "per_S"
        ),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        decide_reward_refund(
            ON,
            RewardStatus::Committed,
            false,
            "per_Op",
            "per_Owner",
            "per_S"
        ),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        decide_reward_refund(
            ON,
            RewardStatus::NeedsReview,
            false,
            "per_Owner",
            "per_Owner",
            "per_S"
        ),
        Err(RewardError::SelfReview)
    );
    let review = Round {
        status: RoundStatus::NeedsReview,
        funded_minor: 0,
        ..funded(1_000, 10_000, 0, 0)
    };
    assert_eq!(
        decide_round_refund(ON, &review, None, 0, "per_Op", "per_Owner"),
        Ok(10_000)
    );
    let closed = Round {
        status: RoundStatus::Closed,
        ..funded(1_000, 10_000, 3_000, 0)
    };
    assert_eq!(
        decide_round_refund(
            ON,
            &closed,
            Some(RefundStatus::Failed),
            7_000,
            "per_Op",
            "per_Owner"
        ),
        Ok(7_000)
    );
    assert_eq!(
        decide_round_refund(ON, &closed, None, 7_000, "per_Op", "per_Owner"),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        decide_round_refund(ON, &review, None, 0, "per_Owner", "per_Owner"),
        Err(RewardError::SelfReview)
    );
}

#[test]
fn ruling_92_and_97_readers_outside_the_list_see_only_pending_transferred_or_ended() {
    let waiting = Payout {
        status: RewardStatus::AwaitingPayee,
        transferred: false,
        payee_ready_by: Some(9),
        review_reason: None,
        payout_status: None,
        refund_status: None,
    };
    let whole = view(&waiting, true);
    assert_eq!(whole.status, "awaiting_payee");
    assert_eq!(whole.payee_ready_by, Some(9));
    let neutral = view(&waiting, false);
    assert_eq!(
        neutral,
        PayoutView {
            status: "pending",
            payee_ready_by: None,
            review_reason: None,
            payout_status: None,
            refund_status: None
        }
    );
    for status in RewardStatus::ALL {
        let transferred = matches!(status, RewardStatus::Transferred | RewardStatus::PaidOut);
        let p = Payout {
            status: *status,
            transferred,
            payee_ready_by: None,
            review_reason: Some("payee_not_ready_sixty_days"),
            payout_status: transferred.then_some("in_transit"),
            refund_status: Some("requested"),
        };
        let shown = view(&p, false);
        assert_eq!(
            shown.status,
            if transferred {
                "transferred"
            } else {
                // A refund only requested stays `pending`; `ended` waits for Stripe's confirmation.
                "pending"
            },
            "{status:?}"
        );
        assert_eq!(
            (
                shown.review_reason,
                shown.payout_status,
                shown.refund_status
            ),
            (None, None, None)
        );
    }
    // `pending` is a view, never a stored state.
    assert_eq!(RewardStatus::from_name("pending"), None);
}

#[test]
fn ruling_97_a_round_refund_returns_what_stripe_charged_over_or_under_the_budget() {
    let review = |received| Round {
        status: RoundStatus::NeedsReview,
        funded_minor: 0,
        received_minor: received,
        closes_at: None,
        ..funded(1_000, 10_000, 0, 0)
    };
    // A payment for another amount is held (payment_amount_mismatch) and refunded as charged, never as the budget.
    assert_eq!(
        decide_round_refund(ON, &review(12_500), None, 0, "per_Op", "per_Owner"),
        Ok(12_500),
        "an overpayment"
    );
    assert_eq!(
        decide_round_refund(ON, &review(7_500), None, 0, "per_Op", "per_Owner"),
        Ok(7_500),
        "an underpayment"
    );
    assert_eq!(
        decide_round_refund(ON, &review(0), None, 0, "per_Op", "per_Owner"),
        Err(RewardError::PaymentLocked)
    );
    let closed = Round {
        status: RoundStatus::Closed,
        ..funded(1_000, 10_000, 3_000, 0)
    };
    assert_eq!(
        decide_round_refund(
            ON,
            &closed,
            Some(RefundStatus::Failed),
            10_001,
            "per_Op",
            "per_Owner"
        ),
        Err(RewardError::PaymentLocked),
        "more than charged"
    );
}

#[test]
fn ruling_97_no_money_decision_moves_outside_test_mode() {
    let live = Switches {
        test_key: false,
        ..ON
    };
    let off_but_test = Switches {
        idea_rewards: false,
        paid_tasks: false,
        test_key: true,
    };
    let open = Round {
        status: RoundStatus::CheckoutOpen,
        funded_minor: 0,
        received_minor: 0,
        closes_at: None,
        ..funded(1_000, 10_000, 0, 0)
    };
    let paid = PaymentRead::Succeeded {
        amount_minor: 10_000,
    };
    assert_eq!(
        decide_funding(&open, paid, live, 5),
        Err(RewardError::RewardsOff)
    );
    let round = funded(1_000, 10_000, 3_000, 0);
    assert_eq!(decide_close(&round, live), Err(RewardError::RewardsOff));
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            switches: live,
            ..confirm(RewardStatus::Committed)
        }),
        Err(RewardError::RewardsOff)
    );
    assert_eq!(
        decide_reward_refund(
            live,
            RewardStatus::NeedsReview,
            false,
            "per_Op",
            "per_Owner",
            "per_S"
        ),
        Err(RewardError::RewardsOff)
    );
    let review = Round {
        status: RoundStatus::NeedsReview,
        funded_minor: 0,
        closes_at: None,
        ..round
    };
    assert_eq!(
        decide_round_refund(live, &review, None, 0, "per_Op", "per_Owner"),
        Err(RewardError::RewardsOff)
    );
    // With the switches off in test mode, a close, a promised reward's transfer and refunds still work.
    assert!(decide_close(&round, off_but_test).is_ok());
    assert_eq!(
        decide_confirm(&ConfirmFacts {
            switches: off_but_test,
            ..confirm(RewardStatus::Committed)
        }),
        Ok(FIRST)
    );
    assert!(decide_reward_refund(
        off_but_test,
        RewardStatus::NeedsReview,
        false,
        "per_Op",
        "per_Owner",
        "per_S"
    )
    .is_ok());
    assert_eq!(
        decide_round_refund(off_but_test, &review, None, 0, "per_Op", "per_Owner"),
        Ok(10_000)
    );
}

#[test]
fn a_round_is_refunded_once_and_a_failed_refund_is_retried_within_what_was_charged() {
    let review = Round {
        status: RoundStatus::NeedsReview,
        funded_minor: 0,
        received_minor: 12_500,
        closes_at: None,
        ..funded(1_000, 10_000, 0, 0)
    };
    assert_eq!(
        decide_round_refund(ON, &review, None, 0, "per_Op", "per_Owner"),
        Ok(12_500)
    );
    // A second refund while the first is requested, or after it's refunded, is refused.
    for status in [RefundStatus::Requested, RefundStatus::Refunded] {
        assert_eq!(
            decide_round_refund(ON, &review, Some(status), 12_500, "per_Op", "per_Owner"),
            Err(RewardError::PaymentLocked),
            "{status:?}"
        );
    }
    // A failed one is retried for the same amount, never more than was charged.
    assert_eq!(
        decide_round_refund(
            ON,
            &review,
            Some(RefundStatus::Failed),
            12_500,
            "per_Op",
            "per_Owner"
        ),
        Ok(12_500)
    );
    assert_eq!(
        decide_round_refund(
            ON,
            &review,
            Some(RefundStatus::Failed),
            12_501,
            "per_Op",
            "per_Owner"
        ),
        Err(RewardError::PaymentLocked)
    );
    let closed = Round {
        status: RoundStatus::Closed,
        ..funded(1_000, 10_000, 3_000, 0)
    };
    assert_eq!(
        decide_round_refund(
            ON,
            &closed,
            Some(RefundStatus::Requested),
            7_000,
            "per_Op",
            "per_Owner"
        ),
        Err(RewardError::PaymentLocked)
    );
}

#[test]
fn ruling_97_ended_shows_only_once_the_refund_is_confirmed() {
    let refunded = |refund_status| Payout {
        status: RewardStatus::Refunded,
        transferred: false,
        payee_ready_by: None,
        review_reason: None,
        payout_status: None,
        refund_status,
    };
    assert_eq!(view(&refunded(Some("requested")), false).status, "pending");
    assert_eq!(view(&refunded(Some("failed")), false).status, "pending");
    assert_eq!(view(&refunded(Some("refunded")), false).status, "ended");
    assert_eq!(view(&refunded(Some("refunded")), false).refund_status, None);
    assert_eq!(view(&refunded(Some("requested")), true).status, "refunded");
}

// Slice R6: how a round's reads are scheduled and mapped, what it counts in the pilot's ledger, and what holds its room.

#[test]
fn a_round_waiting_on_stripe_is_read_every_five_minutes_on_its_first_day_then_hourly() {
    assert_eq!(next_read_at(0, 1_000), 1_000 + OPEN_READ_FAST_MS);
    assert_eq!(next_read_at(0, DAY_MS - 1), DAY_MS - 1 + OPEN_READ_FAST_MS);
    assert_eq!(next_read_at(0, DAY_MS), DAY_MS + OPEN_READ_SLOW_MS);
}

#[test]
fn only_a_succeeded_payment_with_an_amount_funds_and_a_browser_return_proves_nothing() {
    use PaymentRead::*;
    assert_eq!(
        payment_read(Some("complete"), Some("succeeded"), Some(10_000)),
        Some(Succeeded {
            amount_minor: 10_000
        })
    );
    // Succeeded with no amount read moves nothing.
    assert_eq!(
        payment_read(Some("complete"), Some("succeeded"), None),
        None
    );
    // An ACH debit still processing waits, whatever the session says.
    assert_eq!(
        payment_read(Some("complete"), Some("processing"), Some(10_000)),
        Some(Processing)
    );
    assert_eq!(
        payment_read(Some("expired"), Some("processing"), None),
        Some(Processing)
    );
    // Coming back from Checkout (a complete session) with no payment yet is still waiting.
    assert_eq!(payment_read(Some("complete"), None, None), Some(Processing));
    assert_eq!(payment_read(Some("open"), None, None), Some(Processing));
    assert_eq!(
        payment_read(
            Some("complete"),
            Some("requires_payment_method"),
            Some(10_000)
        ),
        Some(Failed)
    );
    assert_eq!(
        payment_read(Some("complete"), Some("canceled"), None),
        Some(Failed)
    );
    assert_eq!(
        payment_read(Some("expired"), None, None),
        Some(CheckoutExpired)
    );
    assert_eq!(
        payment_read(Some("expired"), Some("requires_payment_method"), None),
        Some(CheckoutExpired)
    );
    assert_eq!(payment_read(None, None, None), None);
    assert_eq!(payment_read(Some("weird"), Some("weird"), None), None);
}

#[test]
fn a_refund_is_refunded_only_once_stripe_says_succeeded() {
    assert_eq!(refund_read(Some("succeeded")), Some(RefundStatus::Refunded));
    assert_eq!(refund_read(Some("failed")), Some(RefundStatus::Failed));
    assert_eq!(refund_read(Some("canceled")), Some(RefundStatus::Failed));
    assert_eq!(refund_read(Some("pending")), None);
    assert_eq!(refund_read(None), None);
}

#[test]
fn a_round_counts_its_budget_while_open_and_what_it_holds_after_until_a_refund_is_confirmed() {
    let mut round = funded(1_000, 10_000, 0, 0);
    round.status = RoundStatus::CheckoutOpen;
    round.funded_minor = 0;
    round.received_minor = 0;
    assert_eq!(outstanding(&round, None, 0, 0), 10_000);
    round.status = RoundStatus::Expired;
    assert_eq!(outstanding(&round, None, 0, 0), 0);
    let mut round = funded(1_000, 10_000, 3_000, 0);
    assert_eq!(outstanding(&round, None, 0, 0), 10_000);
    round.status = RoundStatus::Closed;
    // Requested or failed still counts; refunded counts no more.
    assert_eq!(
        outstanding(&round, Some(RefundStatus::Requested), 7_000, 0),
        10_000
    );
    assert_eq!(
        outstanding(&round, Some(RefundStatus::Failed), 7_000, 0),
        10_000
    );
    assert_eq!(
        outstanding(&round, Some(RefundStatus::Refunded), 7_000, 0),
        3_000
    );
    assert_eq!(
        outstanding(&round, Some(RefundStatus::Refunded), 7_000, 3_000),
        0
    );
    // A payment held for review counts what Stripe charged, over the budget included (ruling 97).
    let mut held = funded(1_000, 10_000, 0, 0);
    held.status = RoundStatus::NeedsReview;
    held.funded_minor = 0;
    held.received_minor = 12_000;
    assert_eq!(outstanding(&held, None, 0, 0), 12_000);
    assert_eq!(
        outstanding(&held, Some(RefundStatus::Refunded), 12_000, 0),
        0
    );
}

#[test]
fn a_round_holds_its_room_while_open_holding_money_or_refunding() {
    use RoundStatus::*;
    assert!(holds_room(CheckoutOpen, None));
    assert!(holds_room(Funded, None));
    assert!(holds_room(NeedsReview, None));
    assert!(holds_room(NeedsReview, Some(RefundStatus::Failed)));
    assert!(!holds_room(NeedsReview, Some(RefundStatus::Refunded)));
    assert!(holds_room(Closed, Some(RefundStatus::Requested)));
    assert!(holds_room(Closed, Some(RefundStatus::Failed)));
    assert!(!holds_room(Closed, Some(RefundStatus::Refunded)));
    assert!(!holds_room(Closed, None));
    assert!(!holds_room(Expired, None));
}

#[test]
fn every_refusal_has_its_status() {
    for (error, status) in [
        (RewardError::InvalidArgument("x"), 400),
        (RewardError::RewardsOff, 404),
        (RewardError::PayerNotApproved, 403),
        (RewardError::NotEligible, 403),
        (RewardError::SelfReview, 403),
        (RewardError::IdeasOff, 409),
        (RewardError::WorkspaceArchived, 409),
        (RewardError::PaymentLocked, 409),
        (RewardError::BudgetShort, 409),
        (RewardError::NotFunded, 409),
        (RewardError::RewardsLimit, 429),
    ] {
        assert_eq!(error.status(), status, "{}", error.code());
    }
}

#[test]
fn a_failing_read_is_retried_in_five_minutes_then_hourly_and_never_given_up() {
    assert_eq!(next_read_after_failure(1, 0), OPEN_READ_FAST_MS);
    assert_eq!(
        next_read_after_failure(MAX_READ_FAILURES - 1, 0),
        OPEN_READ_FAST_MS
    );
    assert_eq!(
        next_read_after_failure(MAX_READ_FAILURES, 0),
        OPEN_READ_SLOW_MS
    );
    assert_eq!(next_read_after_failure(1_000, 0), OPEN_READ_SLOW_MS);
}

#[test]
fn a_refund_create_is_replayed_under_its_key_only_while_stripe_keeps_it() {
    use podster_core::payment_refunds::REFUND_REPLAY_MS;
    assert!(refund_replay_allowed(None, 0));
    assert!(refund_replay_allowed(Some(0), REFUND_REPLAY_MS - 1));
    assert!(!refund_replay_allowed(Some(0), REFUND_REPLAY_MS));
    assert!(!refund_replay_allowed(Some(0), REFUND_REPLAY_MS * 2));
}

#[test]
fn a_reopen_while_rewards_are_off_sets_nothing_aside_again() {
    let released = Line {
        state: LineState::Released,
        ..set_aside(1_000)
    };
    let round = funded(1_000, 10_000, 0, 0);
    assert_eq!(
        decide_reopen(false, Some(released), Some(&round), person()),
        Some(LineMove {
            to: LineState::EndedOnReopen,
            unreserve_minor: 0,
            reserve_minor: 0
        })
    );
    // A line that was never given back isn't moved by a reopen, switched on or off.
    assert_eq!(
        decide_reopen(false, Some(set_aside(1_000)), Some(&round), person()),
        None
    );
}

#[test]
fn a_line_move_keeps_a_round_within_what_it_holds() {
    let round = funded(1_000, 10_000, 3_000, 2_000);
    // Give back 1,000 of the set-aside money.
    assert_eq!(moved_counts(&round, 1_000, 0, 0), Ok((1_000, 3_000)));
    // Set 1,000 aside again; promise a set-aside 1,000 raised to 1,500.
    assert_eq!(moved_counts(&round, 0, 1_000, 0), Ok((3_000, 3_000)));
    assert_eq!(moved_counts(&round, 1_000, 0, 1_500), Ok((1_000, 4_500)));
    // Up to the last cent, never past it.
    assert_eq!(moved_counts(&round, 0, 5_000, 0), Ok((7_000, 3_000)));
    assert_eq!(
        moved_counts(&round, 0, 5_001, 0),
        Err(RewardError::BudgetShort)
    );
    assert_eq!(
        moved_counts(&round, 0, 0, 5_001),
        Err(RewardError::BudgetShort)
    );
    // Giving back more than is set aside means the rows disagree: nothing moves.
    assert_eq!(
        moved_counts(&round, 2_001, 0, 0),
        Err(RewardError::PaymentLocked)
    );
    for bad in [(-1, 0, 0), (0, -1, 0), (0, 0, -1)] {
        assert_eq!(
            moved_counts(&round, bad.0, bad.1, bad.2),
            Err(RewardError::PaymentLocked)
        );
    }
    // Nothing is set aside or promised from a round that isn't funded; giving back from one is only to zero.
    let mut closed = round;
    closed.status = RoundStatus::Closed;
    closed.reserved_minor = 0;
    assert_eq!(
        moved_counts(&closed, 0, 1_000, 0),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        moved_counts(&closed, 0, 0, 1_000),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(moved_counts(&closed, 0, 0, 0), Ok((0, 3_000)));
}

#[test]
fn a_promise_starts_committed_for_a_ready_payee_and_waits_60_days_otherwise() {
    assert_eq!(commit_status(true, 5), (RewardStatus::Committed, None));
    assert_eq!(
        commit_status(false, 5),
        (RewardStatus::AwaitingPayee, Some(5 + PAYEE_READY_MS))
    );
}

#[test]
fn a_stripe_nudge_brings_a_waiting_rounds_read_forward_and_nothing_else() {
    let now = 1_000_000;
    let later = now + OPEN_READ_SLOW_MS;
    // A round waiting on Checkout or on its refund is read now.
    for (status, refund) in [
        (RoundStatus::CheckoutOpen, None),
        (RoundStatus::Closed, Some(RefundStatus::Requested)),
    ] {
        assert_eq!(
            round_due_after_nudge(status, refund, Some(later), false, false, ON, now),
            Some(now)
        );
        // A round already due, whose read may be under way, is moved so that read doesn't settle it (slice R7): to now,
        // or a millisecond on when it was due this very millisecond. A round with no read scheduled is read now.
        assert_eq!(
            round_due_after_nudge(status, refund, Some(now - 5), false, false, ON, now),
            Some(now)
        );
        assert_eq!(
            round_due_after_nudge(status, refund, Some(now), false, false, ON, now),
            Some(now + 1)
        );
        assert_eq!(
            round_due_after_nudge(status, refund, None, false, false, ON, now),
            Some(now)
        );
        // One backing off after failed reads keeps its back-off: a nudge never makes Stripe asked sooner.
        assert_eq!(
            round_due_after_nudge(status, refund, Some(later), true, false, ON, now),
            Some(later)
        );
        // But one backing off whose retry is due, so its read may be under way, is moved too, never earlier: that read
        // must not settle it from what it found before the nudge.
        assert_eq!(
            round_due_after_nudge(status, refund, Some(now - 5), true, false, ON, now),
            Some(now)
        );
        assert_eq!(
            round_due_after_nudge(status, refund, Some(now), true, false, ON, now),
            Some(now + 1)
        );
    }
    // A round whose upkeep reads nothing from Stripe isn't touched.
    for (status, refund) in [
        (RoundStatus::Funded, None),
        (RoundStatus::Expired, None),
        (RoundStatus::NeedsReview, None),
        (RoundStatus::Closed, Some(RefundStatus::Refunded)),
        (RoundStatus::Closed, Some(RefundStatus::Failed)),
    ] {
        assert_eq!(
            round_due_after_nudge(status, refund, Some(later), false, false, ON, now),
            None,
            "{status:?} {refund:?}"
        );
    }
    // A round owed a read of its charge (slice R7) is read, whatever else its upkeep waits on.
    for status in [
        RoundStatus::Funded,
        RoundStatus::NeedsReview,
        RoundStatus::Closed,
    ] {
        assert_eq!(
            round_due_after_nudge(status, None, Some(later), false, true, ON, now),
            Some(now),
            "{status:?}"
        );
    }
    // Without a test key nothing is touched. The kill switches don't stop a nudge: off keeps reads and nudges working
    // (IDEAS.md section 7.6, owner decision 2026-12-04), and a nudge only brings a read forward.
    let live = Switches {
        test_key: false,
        ..ON
    };
    assert_eq!(
        round_due_after_nudge(
            RoundStatus::CheckoutOpen,
            None,
            Some(later),
            false,
            false,
            live,
            now
        ),
        None
    );
    let off = Switches {
        idea_rewards: false,
        paid_tasks: false,
        test_key: true,
    };
    assert_eq!(
        round_due_after_nudge(
            RoundStatus::CheckoutOpen,
            None,
            Some(later),
            false,
            false,
            off,
            now
        ),
        Some(now)
    );
}

#[test]
fn the_operators_queue_pages_by_time_then_id_and_takes_only_its_own_cursor() {
    let reward = format!("irw_{}", "ab".repeat(16));
    let round = format!("ird_{}", "0".repeat(32));
    assert!(is_record_id(&reward, REWARD_ID_PREFIX));
    assert!(is_record_id(&round, ROUND_ID_PREFIX));
    assert!(!is_record_id(&reward, ROUND_ID_PREFIX));
    assert!(!is_record_id(&format!("pay_{}", "0".repeat(32)), "pay_"));
    assert!(!is_record_id(
        &format!("irw_{}", "AB".repeat(16)),
        REWARD_ID_PREFIX
    ));
    let cursor = cursor_of(12, &reward);
    assert_eq!(parse_cursor(&cursor), Some((12, reward.clone())));
    assert_eq!(
        parse_cursor(&cursor_of(3, &round)),
        Some((3, round.clone()))
    );
    for bad in [
        "x".to_string(),
        format!("-1.{reward}"),
        format!("1.pay_{}", "0".repeat(32)),
        format!("{}.{reward}", "9".repeat(17)),
        "1.irw_x".to_string(),
    ] {
        assert_eq!(parse_cursor(&bad), None, "{bad}");
    }
    let at = (12, reward.clone());
    assert!(!after_cursor(12, &reward, Some(&at)));
    assert!(after_cursor(13, &round, Some(&at)));
    assert!(after_cursor(
        12,
        &format!("irw_{}", "ff".repeat(16)),
        Some(&at)
    ));
    assert!(!after_cursor(12, &round, Some(&at)));
    assert_eq!(QUEUE_PAGE, 50);
}

#[test]
fn a_transferred_reward_is_paid_out_by_paid_tasks_own_payout_rule() {
    use PayoutState::*;
    // Only a transferred reward moves, and only a paid payout makes it final.
    assert_eq!(
        observe_reward_payout(RewardStatus::Transferred, Some(Paid), None, false),
        PayoutMove::PaidOut
    );
    assert_eq!(
        observe_reward_payout(
            RewardStatus::Transferred,
            Some(InTransit),
            Some(Pending),
            false
        ),
        PayoutMove::Seen(InTransit)
    );
    assert_eq!(
        observe_reward_payout(RewardStatus::Transferred, Some(Failed), None, false),
        PayoutMove::Seen(Failed)
    );
    assert_eq!(
        observe_reward_payout(RewardStatus::Transferred, None, Some(Failed), false),
        PayoutMove::Stay
    );
    // A round held for a dispute records a paid payout and keeps the reward transferred, not final.
    assert_eq!(
        observe_reward_payout(RewardStatus::Transferred, Some(Paid), None, true),
        PayoutMove::Seen(Paid)
    );
    assert_eq!(
        observe_reward_payout(RewardStatus::Transferred, Some(Paid), Some(Paid), true),
        PayoutMove::Stay
    );
    // A late read never moves anything else, a final reward included.
    for status in RewardStatus::ALL.iter().copied() {
        if status != RewardStatus::Transferred {
            assert_eq!(
                observe_reward_payout(status, Some(Paid), None, false),
                PayoutMove::Stay,
                "{status:?}"
            );
            assert!(!payout_read_due(status), "{status:?}");
        }
    }
    assert!(payout_read_due(RewardStatus::Transferred));
    // The same answers as a paid task's record, state for state.
    for seen in [
        None,
        Some(Pending),
        Some(InTransit),
        Some(Paid),
        Some(Failed),
        Some(Canceled),
    ] {
        for recorded in [None, Some(Pending), Some(Paid), Some(Failed)] {
            for dispute in [false, true] {
                assert_eq!(
                    observe_reward_payout(RewardStatus::Transferred, seen, recorded, dispute),
                    podster_core::payment_payout::observe_payout(
                        podster_core::payments::Status::Transferred,
                        seen,
                        recorded,
                        dispute
                    )
                );
            }
        }
    }
}

#[test]
fn a_reward_unmatched_sixty_days_goes_to_operators_unless_its_round_is_held_for_a_dispute() {
    let at = 1_000_000_000_000;
    let later = at + 60 * DAY_MS;
    assert!(reward_unmatched_too_long(
        RewardStatus::Transferred,
        Some(at),
        None,
        false,
        later
    ));
    assert!(reward_unmatched_too_long(
        RewardStatus::Transferred,
        Some(at),
        Some(PayoutState::Failed),
        false,
        later
    ));
    assert!(!reward_unmatched_too_long(
        RewardStatus::Transferred,
        Some(at),
        None,
        false,
        later - 1
    ));
    assert!(!reward_unmatched_too_long(
        RewardStatus::Transferred,
        Some(at),
        None,
        true,
        later
    ));
    assert!(!reward_unmatched_too_long(
        RewardStatus::Transferred,
        Some(at),
        Some(PayoutState::Paid),
        false,
        later
    ));
    assert!(!reward_unmatched_too_long(
        RewardStatus::PaidOut,
        Some(at),
        None,
        false,
        later
    ));
    assert!(!reward_unmatched_too_long(
        RewardStatus::Transferred,
        None,
        None,
        false,
        later
    ));
    assert_eq!(REVIEW_PAYOUT_UNMATCHED, "payout_unmatched_sixty_days");
    assert_eq!(PAYOUT_RECHECK_MS, 6 * 60 * 60 * 1000);
}

#[test]
fn a_paid_out_reward_still_reads_transferred_outside_ruling_92s_list() {
    let paid_out = Payout {
        status: RewardStatus::PaidOut,
        transferred: true,
        payee_ready_by: None,
        review_reason: None,
        payout_status: Some("paid"),
        refund_status: None,
    };
    assert_eq!(view(&paid_out, true).status, "paid_out");
    assert_eq!(view(&paid_out, true).payout_status, Some("paid"));
    let outside = view(&paid_out, false);
    assert_eq!(
        (outside.status, outside.payout_status),
        ("transferred", None)
    );
    // Sent to review after 60 days unmatched: still transferred to those outside the list, never pending again.
    let review = Payout {
        status: RewardStatus::NeedsReview,
        review_reason: Some(REVIEW_PAYOUT_UNMATCHED),
        ..paid_out
    };
    assert_eq!(view(&review, false).status, "transferred");
    // An operator can't refund it to the funder: its transfer was made.
    assert_eq!(
        decide_reward_refund(
            ON,
            RewardStatus::NeedsReview,
            true,
            "per_op",
            "per_funder",
            "per_payee"
        ),
        Err(RewardError::PaymentLocked)
    );
}

#[test]
fn an_operator_rereads_only_a_held_round_with_a_charge_at_its_version_and_never_their_own() {
    let held = ChargeRereadFacts {
        has_charge: true,
        held: true,
        version: 3,
        expected_version: 3,
        operator_id: "per_Op",
        funder_id: "per_Owner",
        switches: ON,
    };
    assert_eq!(decide_charge_reread(&held), Ok(()));
    let live_key = Switches {
        test_key: false,
        ..ON
    };
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            switches: live_key,
            ..held
        }),
        Err(RewardError::RewardsOff)
    );
    // Switched off still reads: a held round must have a way out whatever the kill switches say.
    let off = Switches {
        idea_rewards: false,
        paid_tasks: false,
        test_key: true,
    };
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            switches: off,
            ..held
        }),
        Ok(())
    );
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            operator_id: "per_Owner",
            ..held
        }),
        Err(RewardError::SelfReview)
    );
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            held: false,
            ..held
        }),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            has_charge: false,
            ..held
        }),
        Err(RewardError::PaymentLocked)
    );
    assert_eq!(
        decide_charge_reread(&ChargeRereadFacts {
            expected_version: 2,
            ..held
        }),
        Err(RewardError::VersionConflict)
    );
}
