#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! A task's payment record in slice P5 (issue 846, PAID-TASKS.md sections 2.3, 2.5 and 3.1): budgets, funding through
//! Checkout, card or ACH by amount (ruling 43), and what Podster's reads of Stripe move.

use podster_core::payments::*;
use podster_core::TaskStatus;

const PAYER: &str = "per_Payer";
const PAYEE: &str = "per_Payee";

fn found(status: Status, version: i64) -> Found<'static> {
    Found {
        status,
        version,
        payer: PAYER,
        payee: None,
        has_session: false,
        failed: false,
        nothing_sent: false,
        aside: AsideFacts::default(),
    }
}

#[test]
fn card_up_to_a_thousand_dollars_and_ach_over_it() {
    assert_eq!(method_for(1_000), Method::Card);
    assert_eq!(method_for(100_000), Method::Card);
    assert_eq!(method_for(100_001), Method::UsBankAccount);
    assert_eq!(method_for(250_000), Method::UsBankAccount);
    assert_eq!(Method::Card.name(), "card");
    assert_eq!(Method::UsBankAccount.name(), "us_bank_account");
}

#[test]
fn every_state_has_its_name_and_only_two_are_final() {
    for status in Status::ALL {
        assert_eq!(Status::from_name(status.name()), Some(status));
    }
    let finals: Vec<_> = Status::ALL.into_iter().filter(|s| s.is_final()).collect();
    assert_eq!(finals, vec![Status::PaidOut, Status::Refunded]);
    assert_eq!(Status::from_name("escrow"), None);
}

#[test]
fn a_budget_is_usd_within_the_pilot_and_only_before_acceptance() {
    let max = MAX_BUDGET_MINOR;
    assert_eq!(
        decide_budget(None, None, TaskStatus::Open, 2_500, "usd", max),
        Ok(BudgetMove::Create)
    );
    assert_eq!(
        decide_budget(None, None, TaskStatus::Offered, 50_000, "usd", max),
        Ok(BudgetMove::Create)
    );
    assert_eq!(
        decide_budget(None, None, TaskStatus::Open, 2_500, "eur", max),
        Err(PaymentRefusal::InvalidArgument)
    );
    assert_eq!(
        decide_budget(None, None, TaskStatus::Open, 999, "usd", max),
        Err(PaymentRefusal::Limit)
    );
    assert_eq!(
        decide_budget(None, None, TaskStatus::Open, 50_001, "usd", max),
        Err(PaymentRefusal::Limit)
    );
    for status in [
        TaskStatus::Accepted,
        TaskStatus::Submitted,
        TaskStatus::Completed,
        TaskStatus::Canceled,
    ] {
        assert_eq!(
            decide_budget(None, None, status, 2_500, "usd", max),
            Err(PaymentRefusal::Locked)
        );
    }
    // A version for a record that isn't there, or the wrong one for one that is.
    assert_eq!(
        decide_budget(None, Some(1), TaskStatus::Open, 2_500, "usd", max),
        Err(PaymentRefusal::VersionConflict)
    );
    let record = found(Status::Budgeted, 2);
    assert_eq!(
        decide_budget(Some(record), Some(1), TaskStatus::Open, 2_500, "usd", max),
        Err(PaymentRefusal::VersionConflict)
    );
    assert_eq!(
        decide_budget(Some(record), None, TaskStatus::Open, 2_500, "usd", max),
        Err(PaymentRefusal::VersionConflict)
    );
    assert_eq!(
        decide_budget(Some(record), Some(2), TaskStatus::Open, 3_000, "usd", max),
        Ok(BudgetMove::Change)
    );
    // Once Checkout opened, or later, the amount is locked.
    for status in Status::ALL.into_iter().filter(|s| *s != Status::Budgeted) {
        assert_eq!(
            decide_budget(
                Some(found(status, 2)),
                Some(2),
                TaskStatus::Offered,
                3_000,
                "usd",
                max
            ),
            Err(PaymentRefusal::Locked),
            "{}",
            status.name()
        );
    }
    // A test build's larger limit lets an ACH-sized budget through; nothing else changes.
    assert_eq!(
        decide_budget(None, None, TaskStatus::Open, 150_000, "usd", 200_000),
        Ok(BudgetMove::Create)
    );
}

#[test]
fn only_an_unpaid_budget_is_removed() {
    let open = TaskStatus::Offered;
    assert_eq!(decide_remove(None, 1, open), Err(PaymentRefusal::NotFound));
    assert_eq!(
        decide_remove(Some(found(Status::Budgeted, 3)), 3, open),
        Ok(RemoveMove::Delete)
    );
    assert_eq!(
        decide_remove(Some(found(Status::Budgeted, 3)), 2, open),
        Err(PaymentRefusal::VersionConflict)
    );
    // After a failed debit the record is `checkout_open` with no session: nobody is paying it.
    let failed = Found {
        failed: true,
        ..found(Status::CheckoutOpen, 3)
    };
    assert_eq!(decide_remove(Some(failed), 3, open), Ok(RemoveMove::Delete));
    // With no session and no failure, a session is being made: removing it would orphan that session (M1).
    assert_eq!(
        decide_remove(Some(found(Status::CheckoutOpen, 3)), 3, open),
        Err(PaymentRefusal::Locked)
    );
    // Once Stripe refused every create of the last attempt and the attempt moved on with nothing sent since, nothing at
    // Stripe holds the record: its payer may remove it (P10's staging run).
    let moved_on = Found {
        nothing_sent: true,
        ..found(Status::CheckoutOpen, 3)
    };
    assert_eq!(
        decide_remove(Some(moved_on), 3, open),
        Ok(RemoveMove::Delete)
    );
    let open_session = Found {
        has_session: true,
        ..found(Status::CheckoutOpen, 3)
    };
    assert_eq!(
        decide_remove(Some(open_session), 3, open),
        Err(PaymentRefusal::Locked)
    );
    for status in Status::ALL {
        if matches!(
            status,
            Status::Budgeted | Status::CheckoutOpen | Status::Refunded
        ) {
            continue;
        }
        assert_eq!(
            decide_remove(Some(found(status, 3)), 3, open),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
}

#[test]
fn a_record_refunded_before_acceptance_is_set_aside_once_its_refund_is_settled() {
    // P7 decision 7's follow-up: the task carries on unpaid, or takes a new budget as a new record.
    let settled = AsideFacts {
        refund_settled: true,
        ..AsideFacts::default()
    };
    let refunded = Found {
        aside: settled,
        ..found(Status::Refunded, 4)
    };
    for task in [TaskStatus::Open, TaskStatus::Offered] {
        assert_eq!(
            decide_remove(Some(refunded), 4, task),
            Ok(RemoveMove::Retire)
        );
    }
    assert_eq!(
        decide_remove(Some(refunded), 3, TaskStatus::Offered),
        Err(PaymentRefusal::VersionConflict)
    );
    // Each fact that keeps it the task's: its refund still watched or never Podster's (a close or a lost dispute reaches
    // `refunded` with no refund of Podster's), accepted under that funding, a transfer, a dispute, an operator's close.
    let kept = [
        ("refund not settled", AsideFacts::default()),
        (
            "accepted",
            AsideFacts {
                accepted: true,
                ..settled
            },
        ),
        (
            "transfer",
            AsideFacts {
                transfer: true,
                ..settled
            },
        ),
        (
            "disputed",
            AsideFacts {
                disputed: true,
                ..settled
            },
        ),
        (
            "closed",
            AsideFacts {
                closed: true,
                ..settled
            },
        ),
        (
            "closed, no refund",
            AsideFacts {
                closed: true,
                ..AsideFacts::default()
            },
        ),
        (
            "lost dispute, no refund",
            AsideFacts {
                disputed: true,
                ..AsideFacts::default()
            },
        ),
    ];
    for (why, aside) in kept {
        let record = Found {
            aside,
            ..found(Status::Refunded, 4)
        };
        assert_eq!(
            decide_remove(Some(record), 4, TaskStatus::Offered),
            Err(PaymentRefusal::Locked),
            "{why}"
        );
    }
    for task in [
        TaskStatus::Accepted,
        TaskStatus::Submitted,
        TaskStatus::Completed,
        TaskStatus::Canceled,
    ] {
        assert_eq!(
            decide_remove(Some(refunded), 4, task),
            Err(PaymentRefusal::Locked),
            "{task:?}"
        );
    }
    // Paid out is the other final state, and is never set aside, whatever the facts say.
    let paid_out = Found {
        aside: settled,
        ..found(Status::PaidOut, 4)
    };
    assert_eq!(
        decide_remove(Some(paid_out), 4, TaskStatus::Offered),
        Err(PaymentRefusal::Locked)
    );
    // A refunded record the task still carries keeps refusing a new budget: it's set aside first.
    assert_eq!(
        decide_budget(
            Some(refunded),
            Some(4),
            TaskStatus::Offered,
            2_500,
            "usd",
            MAX_BUDGET_MINOR
        ),
        Err(PaymentRefusal::Locked)
    );
}

fn facts<'a>(found: Option<Found<'a>>, payee: Option<&'a str>) -> CheckoutFacts<'a> {
    CheckoutFacts {
        found,
        expected_version: 1,
        caller: PAYER,
        task_status: TaskStatus::Offered,
        payee,
    }
}

#[test]
fn checkout_is_the_payers_on_an_offered_task_paying_another_person() {
    let budgeted = found(Status::Budgeted, 1);
    assert_eq!(
        decide_checkout(&facts(Some(budgeted), Some(PAYEE))),
        Ok(CheckoutMove::Open)
    );
    assert_eq!(
        decide_checkout(&facts(None, Some(PAYEE))),
        Err(PaymentRefusal::NotFound)
    );
    assert_eq!(
        decide_checkout(&CheckoutFacts {
            caller: "per_Admin",
            ..facts(Some(budgeted), Some(PAYEE))
        }),
        Err(PaymentRefusal::NotAllowed)
    );
    for task in [
        TaskStatus::Open,
        TaskStatus::Accepted,
        TaskStatus::Completed,
    ] {
        assert_eq!(
            decide_checkout(&CheckoutFacts {
                task_status: task,
                ..facts(Some(budgeted), Some(PAYEE))
            }),
            Err(PaymentRefusal::Locked)
        );
    }
    assert_eq!(
        decide_checkout(&CheckoutFacts {
            expected_version: 2,
            ..facts(Some(budgeted), Some(PAYEE))
        }),
        Err(PaymentRefusal::VersionConflict)
    );
    assert_eq!(
        decide_checkout(&facts(Some(budgeted), None)),
        Err(PaymentRefusal::PayeeNotReady)
    );
    assert_eq!(
        decide_checkout(&facts(Some(budgeted), Some(PAYER))),
        Err(PaymentRefusal::SelfPayment)
    );
    for status in [Status::Funded, Status::NeedsReview, Status::Refunded] {
        assert_eq!(
            decide_checkout(&facts(Some(found(status, 1)), Some(PAYEE))),
            Err(PaymentRefusal::Locked)
        );
    }
}

#[test]
fn an_open_session_is_answered_again_and_the_locked_payee_holds() {
    let open = Found {
        has_session: true,
        payee: Some(PAYEE),
        ..found(Status::CheckoutOpen, 1)
    };
    assert_eq!(
        decide_checkout(&facts(Some(open), Some(PAYEE))),
        Ok(CheckoutMove::Reuse)
    );
    assert_eq!(
        decide_checkout(&facts(Some(open), Some("per_Other"))),
        Err(PaymentRefusal::Locked)
    );
    // After a failed debit: no session, the same payee, a new attempt.
    let failed = Found {
        has_session: false,
        ..open
    };
    assert_eq!(
        decide_checkout(&facts(Some(failed), Some(PAYEE))),
        Ok(CheckoutMove::Open)
    );
    assert_eq!(checkout_step(1), "checkout_1");
    assert_ne!(checkout_step(1), checkout_step(2));
}

#[test]
fn the_payer_the_payee_and_the_limits_are_checked_in_that_order() {
    let ok = Standing {
        payer_approved: true,
        payee_ready: true,
        within_limits: true,
    };
    assert_eq!(decide_standing(ok), Ok(()));
    assert_eq!(
        decide_standing(Standing {
            payer_approved: false,
            payee_ready: false,
            within_limits: false
        }),
        Err(PaymentRefusal::PayerNotApproved)
    );
    assert_eq!(
        decide_standing(Standing {
            payee_ready: false,
            within_limits: false,
            ..ok
        }),
        Err(PaymentRefusal::PayeeNotReady)
    );
    assert_eq!(
        decide_standing(Standing {
            within_limits: false,
            ..ok
        }),
        Err(PaymentRefusal::Limit)
    );
}

#[test]
fn the_ledger_holds_the_pilots_three_limits() {
    assert!(ledger_allows(50_000, 0, 0, 0));
    assert!(ledger_allows(50_000, 450_000, 2, 2));
    assert!(!ledger_allows(50_001, 450_000, 0, 0));
    assert!(!ledger_allows(1_000, 0, PAYER_FUNDINGS_PER_DAY, 0));
    assert!(!ledger_allows(1_000, 0, 0, PAYEE_OPEN_MAX));
}

#[test]
fn a_card_payment_is_funded_only_on_succeeded() {
    let read = |session, intent| {
        observe(
            Status::CheckoutOpen,
            Observed {
                session: Some(session),
                intent,
                amount_matches: true,
            },
        )
    };
    assert_eq!(read("open", None), ReadMove::Waiting);
    // A declined card leaves Checkout open; the payer tries again there.
    assert_eq!(
        read("open", Some("requires_payment_method")),
        ReadMove::Waiting
    );
    assert_eq!(read("complete", Some("succeeded")), ReadMove::Funded);
    assert_eq!(read("expired", None), ReadMove::Expired);
    assert_eq!(read("expired", Some("canceled")), ReadMove::Expired);
    assert_eq!(
        after_read(Status::CheckoutOpen, ReadMove::Funded),
        Status::Funded
    );
    assert_eq!(
        after_read(Status::CheckoutOpen, ReadMove::Expired),
        Status::Budgeted
    );
}

#[test]
fn an_ach_debit_processing_is_not_funded_and_a_failure_reopens_checkout() {
    let read = |intent| {
        observe(
            Status::CheckoutOpen,
            Observed {
                session: Some("complete"),
                intent: Some(intent),
                amount_matches: true,
            },
        )
    };
    assert_eq!(read("processing"), ReadMove::Waiting);
    assert_eq!(read("succeeded"), ReadMove::Funded);
    assert_eq!(read("requires_payment_method"), ReadMove::Failed);
    assert_eq!(read("canceled"), ReadMove::Failed);
    assert_eq!(
        after_read(Status::CheckoutOpen, ReadMove::Failed),
        Status::CheckoutOpen
    );
    assert!(!accept_allowed(Some(Status::CheckoutOpen)));
    assert_eq!(FAILURE_PAYMENT_FAILED, "payment_failed");
}

#[test]
fn a_funded_record_only_moves_on_a_failure_and_never_back() {
    for status in [
        Status::Funded,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
    ] {
        // A late read that still says processing, or one with nothing in it, moves nothing.
        for intent in [None, Some("processing"), Some("succeeded")] {
            assert_eq!(
                observe(
                    status,
                    Observed {
                        session: Some("complete"),
                        intent,
                        amount_matches: true,
                    }
                ),
                ReadMove::Stay
            );
        }
        let failed = observe(
            status,
            Observed {
                session: Some("complete"),
                intent: Some("requires_payment_method"),
                amount_matches: true,
            },
        );
        assert_eq!(failed, ReadMove::FailedAfterFunding);
        assert_eq!(after_read(status, failed), Status::NeedsReview);
    }
    // Budgeted and every later state are left alone by this slice's reads.
    for status in [
        Status::Budgeted,
        Status::Transferred,
        Status::PaidOut,
        Status::Refunded,
    ] {
        assert_eq!(
            observe(
                status,
                Observed {
                    session: Some("complete"),
                    intent: Some("succeeded"),
                    amount_matches: true,
                }
            ),
            ReadMove::Stay
        );
    }
}

#[test]
fn accept_waits_for_funding_and_the_summary_says_funded_only_when_it_is() {
    assert!(accept_allowed(None));
    assert!(accept_allowed(Some(Status::Funded)));
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::NeedsReview,
        Status::Refunded,
    ] {
        assert!(!accept_allowed(Some(status)), "{}", status.name());
    }
    assert!(!summary_funded(Status::CheckoutOpen, None, None));
    assert!(summary_funded(Status::Funded, Some(1), None));
    assert!(!summary_funded(Status::Refunded, Some(1), None));
    // A refund under way: the money is going back, so the task no longer reads as funded (slice P7).
    assert!(!summary_funded(Status::RefundPending, Some(1), None));
    assert!(!summary_funded(
        Status::NeedsReview,
        Some(1),
        Some(REVIEW_PAYMENT_FAILED)
    ));
    assert!(summary_funded(
        Status::NeedsReview,
        Some(1),
        Some("payee_not_ready")
    ));
}

#[test]
fn a_waiting_record_is_read_again_and_failed_reads_give_up() {
    assert!(waits_on_stripe(Status::CheckoutOpen, true));
    assert!(!waits_on_stripe(Status::CheckoutOpen, false));
    assert!(!waits_on_stripe(Status::Funded, true));
    assert_eq!(due_after_settled_read(true, 10), Some(10 + OPEN_RECHECK_MS));
    assert_eq!(due_after_settled_read(false, 10), None);
    assert!(due_after_failed_read(Some(5), 5, 10, 1).is_some());
    assert_eq!(
        due_after_failed_read(Some(5), 5, 10, MAX_FAILED_READS),
        None
    );
    // A nudge that came during the read keeps it due, failures or not.
    assert_eq!(
        due_after_failed_read(Some(7), 5, 10, MAX_FAILED_READS),
        podster_core::stripe_nudges::due_after_failed_read(Some(7), 5, 10)
    );
}

#[test]
fn a_nudge_brings_a_scheduled_read_to_now_and_otherwise_never_earlier() {
    assert_eq!(due_after_nudge(Some(10 + OPEN_RECHECK_MS), 10, false), 10);
    assert_eq!(due_after_nudge(None, 10, false), 10);
    // A read under way found 5: the nudge changes it, so that read doesn't settle.
    assert_eq!(due_after_nudge(Some(5), 10, false), 10);
    assert_eq!(due_after_nudge(Some(10), 10, false), 11);
    // Backing off after a failed read: never earlier than the retry.
    assert_eq!(due_after_nudge(Some(500), 10, true), 501);
}

#[test]
fn a_payment_for_another_amount_is_never_funded() {
    let read = observe(
        Status::CheckoutOpen,
        Observed {
            session: Some("complete"),
            intent: Some("succeeded"),
            amount_matches: false,
        },
    );
    assert_eq!(read, ReadMove::AmountMismatch);
    assert_eq!(after_read(Status::CheckoutOpen, read), Status::NeedsReview);
    assert!(!summary_funded(
        Status::NeedsReview,
        Some(1),
        Some(REVIEW_AMOUNT_MISMATCH)
    ));
}

#[test]
fn the_locked_payee_alone_accepts_and_the_task_goes_to_no_one_else() {
    for status in [Status::CheckoutOpen, Status::Funded, Status::NeedsReview] {
        let record = Some((status, Some(PAYEE)));
        assert_eq!(
            task_move_allowed(record, TaskMove::Accept { by: "per_Other" }),
            Err(PaymentRefusal::Locked)
        );
        assert_eq!(
            task_move_allowed(record, TaskMove::Offer { to: "agt_Other" }),
            Err(PaymentRefusal::Locked)
        );
        assert_eq!(
            task_move_allowed(record, TaskMove::GiveBack { by: "per_Other" }),
            Err(PaymentRefusal::Locked)
        );
        // The locked payee's way out (ruling 48, slice P7): once the money is in, never while Checkout is open.
        assert_eq!(
            task_move_allowed(record, TaskMove::GiveBack { by: PAYEE }),
            if status == Status::CheckoutOpen {
                Err(PaymentRefusal::Locked)
            } else {
                Ok(())
            }
        );
        assert_eq!(
            task_move_allowed(record, TaskMove::Offer { to: PAYEE }),
            Ok(())
        );
        assert_eq!(task_move_allowed(record, TaskMove::Other), Ok(()));
    }
    assert_eq!(
        task_move_allowed(
            Some((Status::Funded, Some(PAYEE))),
            TaskMove::Accept { by: PAYEE }
        ),
        Ok(())
    );
    assert_eq!(
        task_move_allowed(
            Some((Status::CheckoutOpen, Some(PAYEE))),
            TaskMove::Accept { by: PAYEE }
        ),
        Err(PaymentRefusal::NotFunded)
    );
    // Nothing locked yet, or final: the task moves freely, and an accept still waits for funding.
    assert_eq!(
        task_move_allowed(
            Some((Status::Budgeted, None)),
            TaskMove::GiveBack { by: PAYEE }
        ),
        Ok(())
    );
    assert_eq!(
        task_move_allowed(
            Some((Status::Budgeted, None)),
            TaskMove::Accept { by: PAYEE }
        ),
        Err(PaymentRefusal::NotFunded)
    );
    assert_eq!(
        task_move_allowed(
            Some((Status::Refunded, Some(PAYEE))),
            TaskMove::GiveBack { by: "per_Other" }
        ),
        Ok(())
    );
    assert_eq!(
        task_move_allowed(None, TaskMove::Accept { by: PAYEE }),
        Ok(())
    );
}

#[test]
fn refusals_are_the_contracts_codes() {
    for (refusal, code, status) in [
        (PaymentRefusal::Locked, "payment_locked", 409),
        (PaymentRefusal::Limit, "paid_tasks_limit", 429),
        (PaymentRefusal::SelfPayment, "self_payment", 403),
        (PaymentRefusal::PayeeNotReady, "payee_not_ready", 409),
        (PaymentRefusal::PayerNotApproved, "payer_not_approved", 403),
        (PaymentRefusal::VersionConflict, "version_conflict", 409),
        (PaymentRefusal::NotAllowed, "not_allowed", 403),
    ] {
        assert_eq!((refusal.code(), refusal.status()), (code, status));
    }
}

#[test]
fn a_checkout_attempt_moves_on_only_after_definite_refusals() {
    // A 4xx is a definite refusal, idempotency_error's 400 included, but not 409 (the key still running) or 429.
    for status in [400, 401, 402, 403, 404] {
        assert!(create_refused(status), "{status}");
    }
    for status in [200, 409, 429, 500, 502, 503, 504] {
        assert!(!create_refused(status), "{status}");
    }
    // Every create sent under the key refused: the next attempt gets a new key.
    assert!(attempt_moves_on(1, 1));
    assert!(attempt_moves_on(3, 3));
    // One whose outcome is unknown keeps the key, however many refusals follow.
    assert!(!attempt_moves_on(2, 1));
    assert!(!attempt_moves_on(5, 4));
    assert!(!attempt_moves_on(0, 0));
}
