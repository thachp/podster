#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Cancellation, refunds and sweeps, slice P7 (issue 846, PAID-TASKS.md sections 2.3 and 2.4, question 8): who refunds
//! when (PT-08), what a cancel, a material change and the payee's way out do (ruling 48), the 7-, 14- and 30-day sweeps,
//! which never release money, disputes holding an unreleased payment (PT-10), and no refund while a transfer may exist.

use podster_core::payment_refunds::*;
use podster_core::payment_release::{
    TransferStage, REVIEW_PAYEE_NOT_READY, REVIEW_TRANSFER_UNKNOWN,
};
use podster_core::payments::{
    PaymentRefusal, Status, DAY_MS, OPEN_RECHECK_MS, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use podster_core::TaskStatus;

const PAYER: &str = "per_Payer";
const OPERATOR: &str = "per_Operator";

fn facts() -> RefundFacts<'static> {
    RefundFacts {
        status: Status::Funded,
        version: 3,
        expected_version: 3,
        payer: PAYER,
        caller: PAYER,
        operator: false,
        task_status: TaskStatus::Offered,
        ever_accepted: false,
        review_reason: None,
        dispute_open: false,
        dispute_lost: false,
        release_confirmed: false,
        transfer: TransferStage::None,
        refund: RefundStage::None,
    }
}

fn by_operator() -> RefundFacts<'static> {
    RefundFacts {
        caller: OPERATOR,
        operator: true,
        ..facts()
    }
}

#[test]
fn the_payer_refunds_only_before_acceptance() {
    for task_status in [TaskStatus::Open, TaskStatus::Offered, TaskStatus::Canceled] {
        assert_eq!(
            decide_refund(&RefundFacts {
                task_status,
                ..facts()
            }),
            Ok(1)
        );
    }
    for task_status in [
        TaskStatus::Accepted,
        TaskStatus::Submitted,
        TaskStatus::Completed,
    ] {
        assert_eq!(
            decide_refund(&RefundFacts {
                task_status,
                ..facts()
            }),
            Err(PaymentRefusal::Locked),
            "{task_status:?}"
        );
    }
    // Held for an operator because the payee declined, left before accepting, or the task moved before the money came in:
    // never accepted, so still the payer's.
    for reason in [REVIEW_PAYEE_DECLINED, REVIEW_PAYEE_LEFT, REVIEW_TASK_MOVED] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status: Status::NeedsReview,
                review_reason: Some(reason),
                task_status: TaskStatus::Open,
                ..facts()
            }),
            Ok(1),
            "{reason}"
        );
    }
    // After acceptance, a review is an operator's.
    for reason in [
        REVIEW_CANCELED_AFTER_ACCEPT,
        REVIEW_CHANGED_AFTER_ACCEPT,
        REVIEW_PAYEE_RELEASED,
        REVIEW_PAYEE_LEFT_AFTER_ACCEPT,
        REVIEW_UNREVIEWED,
        REVIEW_FUNDED_30_DAYS,
        REVIEW_REFUND_FAILED,
        REVIEW_PAYEE_NOT_READY,
    ] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status: Status::NeedsReview,
                review_reason: Some(reason),
                ..facts()
            }),
            Err(PaymentRefusal::Locked),
            "{reason}"
        );
    }
    // Approved for release: not the payer's to refund.
    assert_eq!(
        decide_refund(&RefundFacts {
            status: Status::ReleaseApproved,
            task_status: TaskStatus::Completed,
            ..facts()
        }),
        Err(PaymentRefusal::Locked)
    );
}

#[test]
fn an_operator_refunds_any_time_before_a_confirmed_release() {
    for (status, reason) in [
        (Status::Funded, None),
        (Status::ReleaseApproved, None),
        (Status::NeedsReview, Some(REVIEW_CANCELED_AFTER_ACCEPT)),
        (Status::NeedsReview, Some(REVIEW_FUNDED_30_DAYS)),
        (Status::NeedsReview, Some(REVIEW_PAYEE_NOT_READY)),
    ] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status,
                review_reason: reason,
                task_status: TaskStatus::Submitted,
                ..by_operator()
            }),
            Ok(1),
            "{status:?} {reason:?}"
        );
    }
    // A refund that failed is tried again as a new attempt, by an operator.
    assert_eq!(
        decide_refund(&RefundFacts {
            status: Status::NeedsReview,
            review_reason: Some(REVIEW_REFUND_FAILED),
            refund: RefundStage::Failed { attempt: 2 },
            ..by_operator()
        }),
        Ok(3)
    );
    // No charge to refund, a charge for another amount, or a transfer or refund that may already exist: settled in Stripe's
    // Dashboard (PR 966's review: a mismatched charge isn't the record's to refund in full).
    for reason in [
        REVIEW_PAYMENT_FAILED,
        REVIEW_AMOUNT_MISMATCH,
        REVIEW_TRANSFER_UNKNOWN,
        REVIEW_REFUND_UNKNOWN,
    ] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status: Status::NeedsReview,
                review_reason: Some(reason),
                ..by_operator()
            }),
            Err(PaymentRefusal::Locked),
            "{reason}"
        );
    }
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::PaidOut,
        Status::TransferFailed,
        Status::RefundPending,
        Status::Refunded,
        Status::Disputed,
    ] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status,
                ..by_operator()
            }),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
    // An operator who is the payer is held to the payer's rule.
    assert_eq!(
        decide_refund(&RefundFacts {
            caller: PAYER,
            operator: true,
            task_status: TaskStatus::Accepted,
            ..facts()
        }),
        Err(PaymentRefusal::Locked)
    );
    // Anyone else may not.
    assert_eq!(
        decide_refund(&RefundFacts {
            caller: "per_Admin",
            ..facts()
        }),
        Err(PaymentRefusal::NotAllowed)
    );
}

#[test]
fn no_refund_while_a_transfer_may_exist_or_a_dispute_is_open() {
    for transfer in [
        TransferStage::Unknown {
            attempt: 1,
            first_called_at: 5,
        },
        TransferStage::Created,
    ] {
        for refund in [facts(), by_operator()] {
            assert_eq!(
                decide_refund(&RefundFacts { transfer, ..refund }),
                Err(PaymentRefusal::Locked)
            );
        }
        assert!(!auto_refund_allowed(
            Status::Funded,
            transfer,
            false,
            false,
            RefundStage::None
        ));
        assert_eq!(
            refund_call(Status::RefundPending, transfer, None, 10),
            CallMove::Review(REVIEW_TRANSFER_UNKNOWN)
        );
    }
    // A transfer attempt Stripe refused made nothing; but its release was confirmed, which refuses a refund here.
    assert_eq!(
        decide_refund(&RefundFacts {
            release_confirmed: true,
            transfer: TransferStage::Failed { attempt: 1 },
            ..by_operator()
        }),
        Err(PaymentRefusal::Locked)
    );
    assert_eq!(
        decide_refund(&RefundFacts {
            dispute_open: true,
            ..by_operator()
        }),
        Err(PaymentRefusal::Locked)
    );
    // A dispute lost for part of the charge (slice P8c): a full refund would pay the payer twice, by anyone.
    for facts in [facts(), by_operator()] {
        assert_eq!(
            decide_refund(&RefundFacts {
                dispute_lost: true,
                status: Status::NeedsReview,
                review_reason: Some("refund_failed"),
                ..facts
            }),
            Err(PaymentRefusal::Locked)
        );
    }
    assert_eq!(
        decide_refund(&RefundFacts {
            refund: RefundStage::Open,
            ..by_operator()
        }),
        Err(PaymentRefusal::Locked)
    );
    assert_eq!(
        decide_refund(&RefundFacts {
            expected_version: 2,
            ..facts()
        }),
        Err(PaymentRefusal::VersionConflict)
    );
    assert!(auto_refund_allowed(
        Status::Funded,
        TransferStage::None,
        false,
        false,
        RefundStage::None
    ));
    assert!(!auto_refund_allowed(
        Status::Funded,
        TransferStage::None,
        true,
        false,
        RefundStage::None
    ));
    // A dispute recorded lost (slice P8c): never Podster's own full refund either.
    assert!(!auto_refund_allowed(
        Status::Funded,
        TransferStage::None,
        false,
        true,
        RefundStage::None
    ));
    assert!(!auto_refund_allowed(
        Status::NeedsReview,
        TransferStage::None,
        false,
        false,
        RefundStage::None
    ));
}

#[test]
fn a_cancel_before_acceptance_refunds_and_after_it_goes_to_review() {
    assert_eq!(
        on_task_change(Status::Funded, false, TaskChange::Canceled),
        ChangeEffect::Refund
    );
    assert_eq!(
        on_task_change(Status::Funded, true, TaskChange::Canceled),
        ChangeEffect::Review(REVIEW_CANCELED_AFTER_ACCEPT)
    );
    assert_eq!(
        on_task_change(Status::Funded, true, TaskChange::MaterialChange),
        ChangeEffect::Review(REVIEW_CHANGED_AFTER_ACCEPT)
    );
    // The payee's way out (ruling 48): declining, giving back, or leaving.
    assert_eq!(
        on_task_change(Status::Funded, false, TaskChange::Declined),
        ChangeEffect::Review(REVIEW_PAYEE_DECLINED)
    );
    assert_eq!(
        on_task_change(Status::Funded, true, TaskChange::Released),
        ChangeEffect::Review(REVIEW_PAYEE_RELEASED)
    );
    assert_eq!(
        on_task_change(Status::Funded, false, TaskChange::PayeeLeft),
        ChangeEffect::Review(REVIEW_PAYEE_LEFT)
    );
    assert_eq!(
        on_task_change(Status::Funded, true, TaskChange::PayeeLeft),
        ChangeEffect::Review(REVIEW_PAYEE_LEFT_AFTER_ACCEPT)
    );
    assert_eq!(
        on_task_change(Status::Funded, true, TaskChange::PayerLeft),
        ChangeEffect::Review(REVIEW_PAYER_LEFT)
    );
    // Checkout open: read again, since money may still come in.
    for change in [
        TaskChange::Canceled,
        TaskChange::Declined,
        TaskChange::PayeeLeft,
    ] {
        assert_eq!(
            on_task_change(Status::CheckoutOpen, false, change),
            ChangeEffect::ReadNow
        );
    }
    // Anything already held, being refunded or released keeps its state: nothing is ever released by a change.
    for status in [
        Status::Budgeted,
        Status::NeedsReview,
        Status::Disputed,
        Status::RefundPending,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::Refunded,
    ] {
        for change in [
            TaskChange::Canceled,
            TaskChange::MaterialChange,
            TaskChange::Declined,
            TaskChange::Released,
            TaskChange::PayeeLeft,
            TaskChange::PayerLeft,
        ] {
            assert_eq!(on_task_change(status, true, change), ChangeEffect::Nothing);
        }
    }
    assert_eq!(funded_read(true), Ok(()));
    assert_eq!(funded_read(false), Err(REVIEW_TASK_MOVED));
}

fn swept(task_status: TaskStatus, submitted_at: Option<i64>) -> SweepFacts {
    SweepFacts {
        status: Status::Funded,
        funded_at: Some(1_000),
        task_status,
        ever_accepted: false,
        submitted_at,
    }
}

#[test]
fn the_sweeps_refund_an_old_offer_and_send_the_rest_to_review_never_releasing() {
    let offered = swept(TaskStatus::Offered, None);
    assert_eq!(sweep(&offered, 1_000 + 7 * DAY_MS - 1), SweepMove::Nothing);
    assert_eq!(sweep(&offered, 1_000 + 7 * DAY_MS), SweepMove::Refund);
    assert_eq!(next_sweep_at(&offered), Some(1_000 + 7 * DAY_MS));

    let submitted = swept(TaskStatus::Submitted, Some(5 * DAY_MS));
    assert_eq!(
        sweep(&submitted, 5 * DAY_MS + 14 * DAY_MS - 1),
        SweepMove::Nothing
    );
    assert_eq!(
        sweep(&submitted, 5 * DAY_MS + 14 * DAY_MS),
        SweepMove::Review(REVIEW_UNREVIEWED)
    );
    assert_eq!(next_sweep_at(&submitted), Some(19 * DAY_MS));

    let accepted = swept(TaskStatus::Accepted, None);
    assert_eq!(
        sweep(&accepted, 1_000 + 30 * DAY_MS - 1),
        SweepMove::Nothing
    );
    assert_eq!(
        sweep(&accepted, 1_000 + 30 * DAY_MS),
        SweepMove::Review(REVIEW_FUNDED_30_DAYS)
    );
    assert_eq!(next_sweep_at(&accepted), Some(1_000 + 30 * DAY_MS));
    let completed = swept(TaskStatus::Completed, Some(2_000));
    assert_eq!(
        sweep(&completed, 1_000 + 30 * DAY_MS),
        SweepMove::Review(REVIEW_FUNDED_30_DAYS)
    );

    // Only a funded record is swept: one in review, approved for release, disputed, being refunded or released is
    // already an operator's or on its way. No time and no state makes a sweep release anything: there's no such move.
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::TransferFailed,
        Status::NeedsReview,
        Status::Disputed,
        Status::RefundPending,
        Status::Refunded,
        Status::PaidOut,
    ] {
        let facts = SweepFacts {
            status,
            ..swept(TaskStatus::Submitted, Some(0))
        };
        assert_eq!(
            sweep(&facts, i64::MAX / 2),
            SweepMove::Nothing,
            "{status:?}"
        );
        assert_eq!(next_sweep_at(&facts), None);
    }
}

#[test]
fn a_refund_call_repeats_its_attempt_until_stripe_may_have_forgotten_its_key() {
    assert_eq!(
        refund_call(Status::RefundPending, TransferStage::None, None, 10),
        CallMove::Call
    );
    assert_eq!(
        refund_call(
            Status::RefundPending,
            TransferStage::None,
            Some(10),
            10 + REFUND_REPLAY_MS - 1
        ),
        CallMove::Call
    );
    assert_eq!(
        refund_call(
            Status::RefundPending,
            TransferStage::None,
            Some(10),
            10 + REFUND_REPLAY_MS
        ),
        CallMove::Review(REVIEW_REFUND_UNKNOWN)
    );
    assert_eq!(
        refund_call(Status::NeedsReview, TransferStage::None, None, 10),
        CallMove::Skip
    );
    assert_eq!(
        refund_outcome(true, Some(200), None, true),
        RefundOutcome::Created
    );
    assert_eq!(
        refund_outcome(true, Some(400), None, false),
        RefundOutcome::Failed
    );
    assert_eq!(
        refund_outcome(false, None, None, false),
        RefundOutcome::Failed
    );
    for (status, error) in [
        (Some(500), None),
        (Some(409), None),
        (Some(429), None),
        (Some(400), Some("idempotency_error")),
        (None, None),
        (Some(200), None),
    ] {
        assert_eq!(
            refund_outcome(true, status, error, false),
            RefundOutcome::Unknown,
            "{status:?}"
        );
    }
    assert_eq!(refund_step(2), "refund_2");
}

#[test]
fn a_refund_is_refunded_only_when_read_back_as_succeeded() {
    assert_eq!(observe_refund(Some("succeeded")), RefundRead::Refunded);
    assert_eq!(observe_refund(Some("failed")), RefundRead::Failed);
    assert_eq!(observe_refund(Some("canceled")), RefundRead::Failed);
    for status in [Some("pending"), Some("requires_action"), None] {
        assert_eq!(observe_refund(status), RefundRead::Pending);
    }
}

#[test]
fn a_dispute_holds_an_unreleased_payment_and_is_only_recorded_after_release() {
    assert_eq!(on_dispute(Status::Funded, false), DisputeMove::Hold);
    assert_eq!(
        on_dispute(Status::ReleaseApproved, false),
        DisputeMove::Hold
    );
    for status in [
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::TransferFailed,
        Status::NeedsReview,
        Status::RefundPending,
    ] {
        assert_eq!(on_dispute(status, false), DisputeMove::Record, "{status:?}");
    }
    assert_eq!(on_dispute(Status::Funded, true), DisputeMove::Nothing);
    assert_eq!(
        on_dispute(Status::CheckoutOpen, false),
        DisputeMove::Nothing
    );
}

#[test]
fn a_record_holding_money_is_read_again_on_a_schedule() {
    assert_eq!(
        recheck_after(Status::CheckoutOpen, true, 10),
        Some(10 + OPEN_RECHECK_MS)
    );
    assert_eq!(
        recheck_after(Status::RefundPending, false, 10),
        Some(10 + OPEN_RECHECK_MS)
    );
    for status in [
        Status::Funded,
        Status::ReleaseApproved,
        Status::Transferred,
        Status::NeedsReview,
        Status::Disputed,
    ] {
        assert_eq!(
            recheck_after(status, false, 10),
            Some(10 + HOLDING_RECHECK_MS)
        );
    }
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::Refunded,
        Status::PaidOut,
    ] {
        assert_eq!(recheck_after(status, false, 10), None);
    }
}

#[test]
fn a_dispute_recorded_open_keeps_the_charge_read_whatever_the_status() {
    // PR 1202's review: a dispute recorded while a refund was pending, then the record refunded, must still close.
    for status in [Status::Refunded, Status::PaidOut, Status::Funded] {
        assert!(reads_charge(status, true), "{status:?}");
    }
    assert!(!reads_charge(Status::Refunded, false));
    assert!(!reads_charge(Status::PaidOut, false));
    assert!(reads_charge(Status::RefundPending, false));
    assert_eq!(
        dispute_recheck_after(true, 10),
        Some(10 + HOLDING_RECHECK_MS)
    );
    assert_eq!(dispute_recheck_after(false, 10), None);
}

#[test]
fn every_review_reason_is_a_code_the_record_and_the_contract_take() {
    // Step 86's check and the contract's `review_reason` pattern: lower-case letters and `_`, 1 to 64 bytes, no digits.
    for reason in [
        REVIEW_CANCELED_AFTER_ACCEPT,
        REVIEW_CHANGED_AFTER_ACCEPT,
        REVIEW_PAYEE_DECLINED,
        REVIEW_PAYEE_RELEASED,
        REVIEW_PAYEE_LEFT,
        REVIEW_PAYEE_LEFT_AFTER_ACCEPT,
        REVIEW_PAYER_LEFT,
        REVIEW_TASK_MOVED,
        REVIEW_UNREVIEWED,
        REVIEW_FUNDED_30_DAYS,
        REVIEW_OFFER_EXPIRED,
        REVIEW_REFUND_FAILED,
        REVIEW_REFUND_UNKNOWN,
    ] {
        assert!(
            (1..=64).contains(&reason.len())
                && reason.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
            "{reason}"
        );
    }
}

#[test]
fn before_acceptance_means_never_accepted_under_this_funding_not_the_tasks_state_now() {
    // Accepted, then canceled: the task reads `canceled`, but it was accepted, so the payer can't refund it.
    assert_eq!(
        decide_refund(&RefundFacts {
            task_status: TaskStatus::Canceled,
            ever_accepted: true,
            ..facts()
        }),
        Err(PaymentRefusal::Locked)
    );
    // Accepted, given back and offered again: `offered` now, but accepted before.
    for status in [Status::Funded, Status::NeedsReview] {
        assert_eq!(
            decide_refund(&RefundFacts {
                status,
                task_status: TaskStatus::Offered,
                ever_accepted: true,
                review_reason: (status == Status::NeedsReview).then_some(REVIEW_PAYEE_DECLINED),
                ..facts()
            }),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
    // An operator still may.
    assert_eq!(
        decide_refund(&RefundFacts {
            task_status: TaskStatus::Offered,
            ever_accepted: true,
            ..by_operator()
        }),
        Ok(1)
    );
    // The 7-day rule is for an offer never accepted: one re-offered after acceptance waits for the 30-day review.
    let reoffered = SweepFacts {
        ever_accepted: true,
        ..swept(TaskStatus::Offered, None)
    };
    assert_eq!(sweep(&reoffered, 1_000 + 8 * DAY_MS), SweepMove::Nothing);
    assert_eq!(next_sweep_at(&reoffered), Some(1_000 + 30 * DAY_MS));
    assert_eq!(
        sweep(&reoffered, 1_000 + 30 * DAY_MS),
        SweepMove::Review(REVIEW_FUNDED_30_DAYS)
    );
    assert!(never_accepted(false, TaskStatus::Canceled));
    assert!(!never_accepted(true, TaskStatus::Canceled));
    assert!(!never_accepted(false, TaskStatus::Accepted));
}
