#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Releasing a funded task's payment, slice P6 (issue 846, PAID-TASKS.md sections 2.3 and 3.5): the payer's approval of an
//! independent review (PT-07), the operator's confirm, the reads before the transfer (PT-03, ruling 43) and one transfer
//! per attempt (PT-09, PT-13).

use podster_core::payment_release::*;
use podster_core::payments::{
    PaymentRefusal, Status, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use podster_core::TaskStatus;

const PAYER: &str = "per_Payer";
const PAYEE: &str = "per_Payee";
const OPERATOR: &str = "per_Operator";

fn reviewed_by(reviewer: &'static str, person: Option<&'static str>) -> Review<'static> {
    Review {
        submission_no: 2,
        reviewer,
        reviewer_person: person,
    }
}

fn release() -> ReleaseFacts<'static> {
    ReleaseFacts {
        status: Status::Funded,
        version: 4,
        expected_version: 4,
        payer: PAYER,
        payee: Some(PAYEE),
        payee_agent: None,
        dispute_open: false,
        caller: PAYER,
        task_status: TaskStatus::Completed,
        approved_submission_no: Some(2),
        review: Some(reviewed_by("per_Reviewer", Some("per_Reviewer"))),
    }
}

#[test]
fn the_payer_releases_a_completed_task_whose_exact_submission_someone_independent_approved() {
    assert_eq!(decide_release(&release()), Ok(()));
    // The payer may be the reviewer.
    let by_payer = ReleaseFacts {
        review: Some(reviewed_by(PAYER, Some(PAYER))),
        ..release()
    };
    assert_eq!(decide_release(&by_payer), Ok(()));
    // An agent reviewer linked by someone other than the payee.
    let agent = ReleaseFacts {
        review: Some(reviewed_by("agt_Reviewer", Some("per_Other"))),
        ..release()
    };
    assert_eq!(decide_release(&agent), Ok(()));
}

#[test]
fn only_the_payer_and_only_a_funded_record_at_its_version() {
    for caller in ["per_Owner", PAYEE, "agt_Coordinator"] {
        let facts = ReleaseFacts {
            caller,
            ..release()
        };
        assert_eq!(
            decide_release(&facts),
            Err(PaymentRefusal::NotAllowed),
            "{caller}"
        );
    }
    for status in Status::ALL.into_iter().filter(|s| *s != Status::Funded) {
        let facts = ReleaseFacts {
            status,
            ..release()
        };
        assert_eq!(
            decide_release(&facts),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
    let disputed = ReleaseFacts {
        dispute_open: true,
        ..release()
    };
    assert_eq!(decide_release(&disputed), Err(PaymentRefusal::Locked));
    let stale = ReleaseFacts {
        expected_version: 3,
        ..release()
    };
    assert_eq!(decide_release(&stale), Err(PaymentRefusal::VersionConflict));
}

#[test]
fn a_release_before_completion_or_of_another_submission_is_release_not_reviewed() {
    for task_status in [
        TaskStatus::Offered,
        TaskStatus::Accepted,
        TaskStatus::Submitted,
        TaskStatus::Canceled,
    ] {
        let facts = ReleaseFacts {
            task_status,
            ..release()
        };
        assert_eq!(
            decide_release(&facts),
            Err(PaymentRefusal::ReleaseNotReviewed),
            "{task_status:?}"
        );
    }
    // No record of who approved, as for a task verified before the room kept one.
    let unrecorded = ReleaseFacts {
        review: None,
        ..release()
    };
    assert_eq!(
        decide_release(&unrecorded),
        Err(PaymentRefusal::ReleaseNotReviewed)
    );
    let other = ReleaseFacts {
        approved_submission_no: Some(3),
        ..release()
    };
    assert_eq!(
        decide_release(&other),
        Err(PaymentRefusal::ReleaseNotReviewed)
    );
    let none = ReleaseFacts {
        approved_submission_no: None,
        ..release()
    };
    assert_eq!(
        decide_release(&none),
        Err(PaymentRefusal::ReleaseNotReviewed)
    );
}

#[test]
fn the_payees_own_review_never_releases_in_any_room() {
    // The payee approved; the payee's own agent approved; an agent nobody can name approved.
    for review in [
        reviewed_by(PAYEE, Some(PAYEE)),
        reviewed_by("agt_PayeesAgent", Some(PAYEE)),
        reviewed_by("agt_Unlinked", None),
        reviewed_by(PAYEE, Some("per_Other")),
    ] {
        let facts = ReleaseFacts {
            review: Some(review),
            ..release()
        };
        assert_eq!(
            decide_release(&facts),
            Err(PaymentRefusal::SelfReview),
            "{review:?}"
        );
    }
    let no_payee = ReleaseFacts {
        payee: None,
        ..release()
    };
    assert_eq!(decide_release(&no_payee), Err(PaymentRefusal::SelfReview));
    assert_eq!(PaymentRefusal::SelfReview.code(), "self_review");
    assert_eq!(PaymentRefusal::SelfReview.status(), 403);
    assert_eq!(
        PaymentRefusal::ReleaseNotReviewed.code(),
        "release_not_reviewed"
    );
    assert_eq!(PaymentRefusal::ReleaseNotReviewed.status(), 409);
}

fn confirm() -> ConfirmFacts<'static> {
    ConfirmFacts {
        status: Status::ReleaseApproved,
        version: 5,
        expected_version: 5,
        payer: PAYER,
        payee: Some(PAYEE),
        dispute_open: false,
        operator: OPERATOR,
        transfer: TransferStage::None,
        now: 1_000_000_000,
    }
}

#[test]
fn an_operator_who_isnt_the_payer_or_payee_confirms_an_approved_release_as_attempt_one() {
    assert_eq!(
        decide_confirm(&confirm()),
        Ok(ConfirmMove::Transfer {
            attempt: 1,
            repeat: false
        })
    );
    for operator in [PAYER, PAYEE] {
        let facts = ConfirmFacts {
            operator,
            ..confirm()
        };
        assert_eq!(
            decide_confirm(&facts),
            Err(PaymentRefusal::SelfReview),
            "{operator}"
        );
    }
    let stale = ConfirmFacts {
        expected_version: 4,
        ..confirm()
    };
    assert_eq!(decide_confirm(&stale), Err(PaymentRefusal::VersionConflict));
    let disputed = ConfirmFacts {
        dispute_open: true,
        ..confirm()
    };
    assert_eq!(decide_confirm(&disputed), Err(PaymentRefusal::Locked));
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::Funded,
        Status::Transferred,
        Status::PaidOut,
        Status::Refunded,
        Status::NeedsReview,
        Status::Disputed,
        Status::RefundPending,
    ] {
        let facts = ConfirmFacts {
            status,
            ..confirm()
        };
        assert_eq!(
            decide_confirm(&facts),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
}

#[test]
fn a_failed_transfer_is_tried_again_only_as_a_new_attempt_and_an_unknown_one_as_the_same() {
    let failed = ConfirmFacts {
        status: Status::TransferFailed,
        transfer: TransferStage::Failed { attempt: 2 },
        ..confirm()
    };
    assert_eq!(
        decide_confirm(&failed),
        Ok(ConfirmMove::Transfer {
            attempt: 3,
            repeat: false
        })
    );
    let unknown = ConfirmFacts {
        status: Status::ReleaseConfirmed,
        transfer: TransferStage::Unknown {
            attempt: 1,
            first_called_at: 1_000_000_000 - TRANSFER_REPLAY_MS + 1,
        },
        ..confirm()
    };
    assert_eq!(
        decide_confirm(&unknown),
        Ok(ConfirmMove::Transfer {
            attempt: 1,
            repeat: true
        })
    );
    // Past the window Stripe may have forgotten the key: an operator settles it, and no new key is tried.
    let forgotten = ConfirmFacts {
        transfer: TransferStage::Unknown {
            attempt: 1,
            first_called_at: 1_000_000_000 - TRANSFER_REPLAY_MS,
        },
        ..unknown
    };
    assert_eq!(decide_confirm(&forgotten), Ok(ConfirmMove::GiveUp));
    // A made transfer, or a confirmed record with no attempt on record, is never confirmed again.
    for (status, transfer) in [
        (Status::ReleaseConfirmed, TransferStage::Created),
        (Status::ReleaseConfirmed, TransferStage::None),
        (
            Status::ReleaseApproved,
            TransferStage::Failed { attempt: 1 },
        ),
        (Status::TransferFailed, TransferStage::None),
        (Status::Transferred, TransferStage::Created),
    ] {
        let facts = ConfirmFacts {
            status,
            transfer,
            ..confirm()
        };
        assert_eq!(
            decide_confirm(&facts),
            Err(PaymentRefusal::Locked),
            "{status:?} {transfer:?}"
        );
    }
}

fn before() -> BeforeTransfer<'static> {
    BeforeTransfer {
        intent: Some("succeeded"),
        amount_matches: true,
        charge_known: true,
        payee_ready: true,
        same_account: true,
        charge_refunded: false,
    }
}

#[test]
fn the_transfer_waits_on_a_succeeded_charge_and_a_payee_ready_on_the_locked_account() {
    assert_eq!(gate_transfer(&before()), TransferGate::Go);
    // PT-03: readiness lost, approval revoked, or another account: operator review, payee unchanged.
    for read in [
        BeforeTransfer {
            payee_ready: false,
            ..before()
        },
        BeforeTransfer {
            same_account: false,
            ..before()
        },
    ] {
        assert_eq!(
            gate_transfer(&read),
            TransferGate::Review(REVIEW_PAYEE_NOT_READY)
        );
    }
    // Ruling 43: nothing is transferred until the charge has succeeded.
    for intent in [Some("processing"), Some("requires_action"), None] {
        let read = BeforeTransfer { intent, ..before() };
        assert_eq!(gate_transfer(&read), TransferGate::Hold, "{intent:?}");
    }
    for intent in ["requires_payment_method", "canceled"] {
        let read = BeforeTransfer {
            intent: Some(intent),
            ..before()
        };
        assert_eq!(
            gate_transfer(&read),
            TransferGate::Review(REVIEW_PAYMENT_FAILED)
        );
    }
    let mismatch = BeforeTransfer {
        amount_matches: false,
        ..before()
    };
    assert_eq!(
        gate_transfer(&mismatch),
        TransferGate::Review(REVIEW_AMOUNT_MISMATCH)
    );
    let no_charge = BeforeTransfer {
        charge_known: false,
        ..before()
    };
    assert_eq!(gate_transfer(&no_charge), TransferGate::Hold);
    // Slice P8: a charge refunded in Stripe's Dashboard is never transferred from.
    let refunded = BeforeTransfer {
        charge_refunded: true,
        ..before()
    };
    assert_eq!(
        gate_transfer(&refunded),
        TransferGate::Review(podster_core::payment_operator::REVIEW_REFUNDED_OUTSIDE)
    );
}

#[test]
fn only_a_definite_refusal_fails_a_transfer_and_anything_unclear_is_unknown() {
    assert_eq!(
        transfer_outcome(true, Some(200), None, true),
        TransferOutcome::Created
    );
    for code in [400, 402, 403, 404] {
        assert_eq!(
            transfer_outcome(true, Some(code), None, false),
            TransferOutcome::Failed,
            "{code}"
        );
    }
    assert_eq!(
        transfer_outcome(false, None, None, false),
        TransferOutcome::Failed
    );
    for (status, ok) in [
        (None, false),
        (Some(200), false),
        (Some(409), false),
        (Some(429), false),
        (Some(500), false),
        (Some(503), false),
    ] {
        assert_eq!(
            transfer_outcome(true, status, None, ok),
            TransferOutcome::Unknown,
            "{status:?}"
        );
    }
    assert_eq!(transfer_step(1), "transfer_1");
    assert_eq!(transfer_step(12), "transfer_12");
}

#[test]
fn an_idempotency_error_is_unknown_never_a_refusal() {
    for status in [Some(400), Some(409), None] {
        assert_eq!(
            transfer_outcome(true, status, Some("idempotency_error"), false),
            TransferOutcome::Unknown,
            "{status:?}"
        );
    }
    assert_eq!(
        transfer_outcome(true, Some(400), Some("invalid_request_error"), false),
        TransferOutcome::Failed
    );
}

#[test]
fn once_a_transfer_may_exist_every_review_says_so() {
    use podster_core::payments::REVIEW_PAYMENT_FAILED;
    let unknown = TransferStage::Unknown {
        attempt: 1,
        first_called_at: 5,
    };
    for reason in [REVIEW_PAYMENT_FAILED, REVIEW_PAYEE_NOT_READY] {
        assert_eq!(review_reason_for(reason, unknown), REVIEW_TRANSFER_UNKNOWN);
        assert_eq!(
            review_reason_for(reason, TransferStage::Created),
            REVIEW_TRANSFER_UNKNOWN
        );
        assert_eq!(review_reason_for(reason, TransferStage::None), reason);
        assert_eq!(
            review_reason_for(reason, TransferStage::Failed { attempt: 1 }),
            reason
        );
    }
}
