#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Operator controls, slice P8 (issue 846, PAID-TASKS.md sections 2.4, 3.5 and 6): the queue and its cursor, settling a
//! transfer whose outcome is unknown, disputes closing, taking a record from review back to `funded`, and money that
//! moved outside Podster. Nothing here releases, refunds or reverses money on its own.

use podster_core::payment_operator::*;
use podster_core::payment_refunds::{RefundStage, REVIEW_FUNDED_30_DAYS, REVIEW_REFUND_FAILED};
use podster_core::payment_release::{
    TransferStage, REVIEW_PAYEE_NOT_READY, REVIEW_TRANSFER_UNKNOWN,
};
use podster_core::payments::{
    PaymentRefusal, Status, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use podster_core::TaskStatus;

const PAYER: &str = "per_Payer";
const PAYEE: &str = "per_Payee";
const OPERATOR: &str = "per_Operator";
const PAY: &str = "pay_0123456789abcdef0123456789abcdef";
const HOUR: i64 = 60 * 60 * 1000;
const UNKNOWN: TransferStage = TransferStage::Unknown {
    attempt: 1,
    first_called_at: 0,
};

#[test]
fn the_queue_holds_what_an_operator_must_look_at() {
    for status in [
        Status::NeedsReview,
        Status::Disputed,
        Status::TransferFailed,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
    ] {
        assert!(in_queue(status), "{status:?}");
    }
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::Funded,
        Status::Transferred,
        Status::PaidOut,
        Status::RefundPending,
        Status::Refunded,
    ] {
        assert!(!in_queue(status), "{status:?}");
    }
}

#[test]
fn the_cursor_reads_back_only_as_it_was_made() {
    let made = cursor_of(1_700_000_000_000, PAY);
    assert_eq!(
        parse_cursor(&made),
        Some((1_700_000_000_000, PAY.to_string()))
    );
    for bad in [
        "",
        "1700",
        ".pay_0123456789abcdef0123456789abcdef",
        "-1.pay_0123456789abcdef0123456789abcdef",
        "1.pay_0123456789ABCDEF0123456789abcdef",
        "1.pay_0123",
        "1.tsk_0123456789abcdef0123456789abcdef",
        "12345678901234567.pay_0123456789abcdef0123456789abcdef",
    ] {
        assert_eq!(parse_cursor(bad), None, "{bad}");
    }
    let cursor = parse_cursor(&made).unwrap();
    assert!(!after_cursor(1_700_000_000_000, PAY, Some(&cursor)));
    assert!(after_cursor(
        1_700_000_000_000,
        "pay_1123456789abcdef0123456789abcdef",
        Some(&cursor)
    ));
    assert!(after_cursor(1_700_000_000_001, "pay_0", Some(&cursor)));
    assert!(!after_cursor(1_699_999_999_999, "pay_f", Some(&cursor)));
    assert!(after_cursor(0, PAY, None));
}

fn settle() -> SettleFacts<'static> {
    SettleFacts {
        status: Status::NeedsReview,
        version: 4,
        expected_version: 4,
        payer: PAYER,
        payee: Some(PAYEE),
        operator: OPERATOR,
        transfer: UNKNOWN,
        last_called_at: Some(0),
        now: 2 * HOUR,
    }
}

#[test]
fn settling_is_for_a_record_whose_transfer_may_exist_and_only_once_its_last_call_is_quiet() {
    assert_eq!(decide_settle(&settle()), Ok(()));
    assert_eq!(
        decide_settle(&SettleFacts {
            status: Status::ReleaseConfirmed,
            ..settle()
        }),
        Ok(())
    );
    for operator in [PAYER, PAYEE] {
        assert_eq!(
            decide_settle(&SettleFacts {
                operator,
                ..settle()
            }),
            Err(PaymentRefusal::SelfReview)
        );
    }
    for (status, transfer) in [
        (Status::NeedsReview, TransferStage::None),
        (Status::NeedsReview, TransferStage::Failed { attempt: 1 }),
        // A transfer already recorded is known: what keeps such a record in review isn't the transfer's to settle.
        (Status::NeedsReview, TransferStage::Created),
        (Status::ReleaseConfirmed, TransferStage::Created),
        (Status::TransferFailed, TransferStage::Failed { attempt: 1 }),
        (Status::Transferred, TransferStage::Created),
        (Status::Funded, TransferStage::None),
    ] {
        assert_eq!(
            decide_settle(&SettleFacts {
                status,
                transfer,
                ..settle()
            }),
            Err(PaymentRefusal::Locked),
            "{status:?} {transfer:?}"
        );
    }
    assert_eq!(
        decide_settle(&SettleFacts {
            expected_version: 3,
            ..settle()
        }),
        Err(PaymentRefusal::VersionConflict)
    );
    for last in [None, Some(HOUR + 1)] {
        assert_eq!(
            decide_settle(&SettleFacts {
                last_called_at: last,
                ..settle()
            }),
            Err(PaymentRefusal::TransferUnclear)
        );
    }
    assert_eq!(PaymentRefusal::TransferUnclear.code(), "transfer_unclear");
    assert_eq!(PaymentRefusal::TransferUnclear.status(), 409);
}

fn expected() -> Expected<'static> {
    Expected {
        payment: PAY,
        amount: 2500,
        account: "acct_Payee",
        charge: Some("ch_Charge"),
    }
}

fn transfer() -> SeenTransfer<'static> {
    SeenTransfer {
        id: Some("tr_One"),
        object: Some("transfer"),
        livemode: Some(false),
        amount: Some(2500),
        currency: Some("usd"),
        destination: Some("acct_Payee"),
        source_transaction: Some("ch_Charge"),
        transfer_group: Some(PAY),
    }
}

#[test]
fn only_exactly_one_transfer_that_is_the_one_asked_for_is_taken() {
    assert_eq!(
        classify_transfers(&[transfer()], Some(false), &expected()),
        TransferFound::One("tr_One")
    );
    assert_eq!(
        classify_transfers(&[], Some(false), &expected()),
        TransferFound::None
    );
    // A page that says there are more, or doesn't say, is unclear, even when empty.
    for more in [Some(true), None] {
        assert_eq!(
            classify_transfers(&[], more, &expected()),
            TransferFound::Unclear
        );
        assert_eq!(
            classify_transfers(&[transfer()], more, &expected()),
            TransferFound::Unclear
        );
    }
    assert_eq!(
        classify_transfers(&[transfer(), transfer()], Some(false), &expected()),
        TransferFound::Unclear
    );
    let wrong = [
        SeenTransfer {
            id: Some("po_One"),
            ..transfer()
        },
        SeenTransfer {
            id: None,
            ..transfer()
        },
        SeenTransfer {
            object: Some("charge"),
            ..transfer()
        },
        SeenTransfer {
            livemode: Some(true),
            ..transfer()
        },
        SeenTransfer {
            livemode: None,
            ..transfer()
        },
        SeenTransfer {
            amount: Some(2499),
            ..transfer()
        },
        SeenTransfer {
            currency: Some("eur"),
            ..transfer()
        },
        SeenTransfer {
            destination: Some("acct_Other"),
            ..transfer()
        },
        SeenTransfer {
            source_transaction: Some("ch_Other"),
            ..transfer()
        },
        SeenTransfer {
            transfer_group: Some("pay_other"),
            ..transfer()
        },
    ];
    for one in wrong {
        assert_eq!(
            classify_transfers(&[one], Some(false), &expected()),
            TransferFound::Unclear,
            "{one:?}"
        );
    }
    // A record that never learned its charge takes the one transfer without comparing it.
    assert_eq!(
        classify_transfers(
            &[SeenTransfer {
                source_transaction: Some("py_Any"),
                ..transfer()
            }],
            Some(false),
            &Expected {
                charge: None,
                ..expected()
            }
        ),
        TransferFound::One("tr_One")
    );
}

#[test]
fn a_dispute_is_open_until_every_one_on_the_charge_closed() {
    assert_eq!(dispute_from_statuses([]), None);
    assert_eq!(
        dispute_from_statuses([Some("needs_response")]),
        Some(DisputeSeen::Open)
    );
    assert_eq!(
        dispute_from_statuses([Some("under_review")]),
        Some(DisputeSeen::Open)
    );
    assert_eq!(
        dispute_from_statuses([Some("warning_needs_response")]),
        Some(DisputeSeen::Open)
    );
    assert_eq!(dispute_from_statuses([None]), Some(DisputeSeen::Open));
    assert_eq!(
        dispute_from_statuses([Some("something_new")]),
        Some(DisputeSeen::Open)
    );
    assert_eq!(dispute_from_statuses([Some("won")]), Some(DisputeSeen::Won));
    assert_eq!(
        dispute_from_statuses([Some("warning_closed")]),
        Some(DisputeSeen::Won)
    );
    assert_eq!(
        dispute_from_statuses([Some("lost")]),
        Some(DisputeSeen::Lost)
    );
    assert_eq!(
        dispute_from_statuses([Some("won"), Some("lost")]),
        Some(DisputeSeen::Lost)
    );
    assert_eq!(
        dispute_from_statuses([Some("lost"), Some("under_review")]),
        Some(DisputeSeen::Open)
    );
    assert_eq!(
        dispute_from_statuses([Some("won"), Some("needs_response")]),
        Some(DisputeSeen::Open)
    );
}

#[test]
fn a_won_dispute_sends_a_held_record_to_review_and_never_moves_money() {
    let won = |status| {
        on_dispute_outcome(
            status,
            Some("open"),
            DisputeSeen::Won,
            TransferStage::None,
            RefundStage::None,
        )
    };
    assert_eq!(
        won(Status::Disputed),
        OutcomeMove::Review(REVIEW_DISPUTE_WON)
    );
    for status in [
        Status::NeedsReview,
        Status::Transferred,
        Status::TransferFailed,
        Status::ReleaseConfirmed,
    ] {
        assert_eq!(won(status), OutcomeMove::Record, "{status:?}");
    }
    // Only a dispute recorded open closes, and an open read changes nothing.
    for recorded in [None, Some("won"), Some("lost")] {
        assert_eq!(
            on_dispute_outcome(
                Status::Disputed,
                recorded,
                DisputeSeen::Won,
                TransferStage::None,
                RefundStage::None
            ),
            OutcomeMove::Nothing
        );
    }
    assert_eq!(
        on_dispute_outcome(
            Status::Disputed,
            Some("open"),
            DisputeSeen::Open,
            TransferStage::None,
            RefundStage::None
        ),
        OutcomeMove::Nothing
    );
}

#[test]
fn a_lost_dispute_is_refund_accounting_only_and_nothing_is_reversed() {
    let lost = |status, transfer, refund| {
        on_dispute_outcome(status, Some("open"), DisputeSeen::Lost, transfer, refund)
    };
    for status in [
        Status::Disputed,
        Status::NeedsReview,
        Status::TransferFailed,
    ] {
        assert_eq!(
            lost(status, TransferStage::None, RefundStage::None),
            OutcomeMove::Refunded,
            "{status:?}"
        );
    }
    assert_eq!(
        lost(
            Status::TransferFailed,
            TransferStage::Failed { attempt: 2 },
            RefundStage::Failed { attempt: 1 }
        ),
        OutcomeMove::Refunded
    );
    // After a transfer: only recorded, never reversed.
    for status in [Status::Transferred, Status::PaidOut] {
        assert_eq!(
            lost(status, TransferStage::Created, RefundStage::None),
            OutcomeMove::Record
        );
    }
    // A transfer that may exist: the operator settles it first.
    assert_eq!(
        lost(Status::ReleaseConfirmed, UNKNOWN, RefundStage::None),
        OutcomeMove::Review(REVIEW_DISPUTE_LOST)
    );
    assert_eq!(
        lost(
            Status::NeedsReview,
            TransferStage::Created,
            RefundStage::None
        ),
        OutcomeMove::Review(REVIEW_DISPUTE_LOST)
    );
    // A refund under way is left to its own read.
    assert_eq!(
        lost(
            Status::RefundPending,
            TransferStage::None,
            RefundStage::Open
        ),
        OutcomeMove::Record
    );
    assert_eq!(
        lost(Status::NeedsReview, TransferStage::None, RefundStage::Open),
        OutcomeMove::Record
    );
}

fn resume() -> ResumeFacts<'static> {
    ResumeFacts {
        status: Status::NeedsReview,
        version: 5,
        expected_version: 5,
        payer: PAYER,
        payee: Some(PAYEE),
        operator: OPERATOR,
        review_reason: Some(REVIEW_PAYEE_NOT_READY),
        review_cause: None,
        dispute_status: None,
        transfer: TransferStage::None,
        refund: RefundStage::None,
        task_status: TaskStatus::Accepted,
        task_assignee: Some(PAYEE),
        both_here: true,
    }
}

#[test]
fn back_to_funded_is_an_operators_with_the_money_and_the_task_still_whole() {
    assert_eq!(decide_resume(&resume()), Ok(()));
    for reason in [
        REVIEW_FUNDED_30_DAYS,
        REVIEW_DISPUTE_WON,
        "approval_revoked",
        "changed_after_accept",
    ] {
        assert_eq!(
            decide_resume(&ResumeFacts {
                review_reason: Some(reason),
                ..resume()
            }),
            Ok(()),
            "{reason}"
        );
    }
    assert_eq!(
        decide_resume(&ResumeFacts {
            transfer: TransferStage::Failed { attempt: 1 },
            dispute_status: Some("won"),
            ..resume()
        }),
        Ok(())
    );
    for operator in [PAYER, PAYEE] {
        assert_eq!(
            decide_resume(&ResumeFacts {
                operator,
                ..resume()
            }),
            Err(PaymentRefusal::SelfReview)
        );
    }
    let locked = [
        ResumeFacts {
            status: Status::Funded,
            ..resume()
        },
        ResumeFacts {
            status: Status::Disputed,
            ..resume()
        },
        ResumeFacts {
            status: Status::TransferFailed,
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_PAYMENT_FAILED),
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_AMOUNT_MISMATCH),
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_TRANSFER_UNKNOWN),
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_REFUND_FAILED),
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_REFUNDED_OUTSIDE),
            ..resume()
        },
        ResumeFacts {
            review_reason: Some(REVIEW_REFUND_FAILED_LATER),
            ..resume()
        },
        ResumeFacts {
            review_cause: Some(REVIEW_PAYMENT_FAILED),
            ..resume()
        },
        ResumeFacts {
            transfer: UNKNOWN,
            ..resume()
        },
        ResumeFacts {
            transfer: TransferStage::Created,
            ..resume()
        },
        ResumeFacts {
            refund: RefundStage::Open,
            ..resume()
        },
        ResumeFacts {
            refund: RefundStage::Failed { attempt: 1 },
            ..resume()
        },
        ResumeFacts {
            dispute_status: Some("open"),
            ..resume()
        },
        ResumeFacts {
            dispute_status: Some("lost"),
            ..resume()
        },
        ResumeFacts {
            task_status: TaskStatus::Canceled,
            ..resume()
        },
        ResumeFacts {
            task_status: TaskStatus::Open,
            ..resume()
        },
        ResumeFacts {
            task_assignee: Some("per_Other"),
            ..resume()
        },
        ResumeFacts {
            task_assignee: None,
            ..resume()
        },
        ResumeFacts {
            both_here: false,
            ..resume()
        },
    ];
    for facts in locked {
        assert_eq!(
            decide_resume(&facts),
            Err(PaymentRefusal::Locked),
            "{facts:?}"
        );
    }
    assert_eq!(
        decide_resume(&ResumeFacts {
            expected_version: 4,
            ..resume()
        }),
        Err(PaymentRefusal::VersionConflict)
    );
    assert_eq!(resume_reason("payee_ready"), Some("payee_ready"));
    assert_eq!(resume_reason("because"), None);
}

#[test]
fn a_charge_refunded_in_stripes_dashboard_goes_to_review_once() {
    for status in [
        Status::Funded,
        Status::ReleaseApproved,
        Status::ReleaseConfirmed,
        Status::Transferred,
        Status::TransferFailed,
        Status::Disputed,
        Status::NeedsReview,
    ] {
        assert_eq!(
            on_outside_refund(status, None, None, 2500, RefundStage::None),
            Some(REVIEW_REFUNDED_OUTSIDE),
            "{status:?}"
        );
    }
    // Podster's own refund, nothing refunded, already noticed, or a record not holding money: nothing.
    assert_eq!(
        on_outside_refund(Status::RefundPending, None, None, 2500, RefundStage::Open),
        None
    );
    assert_eq!(
        on_outside_refund(Status::NeedsReview, None, None, 2500, RefundStage::Open),
        None
    );
    assert_eq!(
        on_outside_refund(Status::Funded, None, None, 0, RefundStage::None),
        None
    );
    assert_eq!(
        on_outside_refund(
            Status::NeedsReview,
            Some(REVIEW_REFUNDED_OUTSIDE),
            None,
            2500,
            RefundStage::None
        ),
        None
    );
    assert_eq!(
        on_outside_refund(
            Status::NeedsReview,
            Some(REVIEW_TRANSFER_UNKNOWN),
            Some(REVIEW_REFUNDED_OUTSIDE),
            2500,
            RefundStage::None
        ),
        None
    );
    for status in [
        Status::Budgeted,
        Status::CheckoutOpen,
        Status::Refunded,
        Status::PaidOut,
    ] {
        assert_eq!(
            on_outside_refund(status, None, None, 2500, RefundStage::None),
            None,
            "{status:?}"
        );
    }
}

#[test]
fn a_refund_that_fails_after_it_succeeded_or_waits_too_long_goes_to_review() {
    assert_eq!(
        after_refund_read(Status::Refunded, None, Some("failed")),
        RefundLater::Failed(REVIEW_REFUND_FAILED_LATER)
    );
    assert_eq!(
        after_refund_read(Status::Refunded, None, Some("canceled")),
        RefundLater::Failed(REVIEW_REFUND_FAILED_LATER)
    );
    assert_eq!(
        after_refund_read(Status::Refunded, None, Some("succeeded")),
        RefundLater::Nothing
    );
    assert_eq!(
        after_refund_read(Status::Refunded, None, Some("pending")),
        RefundLater::Nothing
    );
    let overdue = Some(REVIEW_REFUND_OVERDUE);
    assert_eq!(
        after_refund_read(Status::NeedsReview, overdue, Some("succeeded")),
        RefundLater::Refunded
    );
    assert_eq!(
        after_refund_read(Status::NeedsReview, overdue, Some("failed")),
        RefundLater::Failed(REVIEW_REFUND_FAILED)
    );
    assert_eq!(
        after_refund_read(Status::NeedsReview, overdue, Some("pending")),
        RefundLater::Nothing
    );
    // Slice P7's own move stays P7's, and another review isn't this one's.
    assert_eq!(
        after_refund_read(Status::RefundPending, None, Some("failed")),
        RefundLater::Nothing
    );
    assert_eq!(
        after_refund_read(
            Status::NeedsReview,
            Some(REVIEW_FUNDED_30_DAYS),
            Some("succeeded")
        ),
        RefundLater::Nothing
    );

    assert!(!refund_overdue(
        Status::RefundPending,
        Some(0),
        REFUND_PENDING_MS - 1
    ));
    assert!(refund_overdue(
        Status::RefundPending,
        Some(0),
        REFUND_PENDING_MS
    ));
    assert!(!refund_overdue(
        Status::RefundPending,
        None,
        REFUND_PENDING_MS
    ));
    assert!(!refund_overdue(
        Status::NeedsReview,
        Some(0),
        REFUND_PENDING_MS
    ));
    assert_eq!(watch_until(1), 1 + REFUND_WATCH_MS);
}

#[test]
fn a_cause_is_kept_only_when_the_transfer_changed_the_reason() {
    assert_eq!(
        kept_cause(REVIEW_PAYMENT_FAILED, REVIEW_TRANSFER_UNKNOWN),
        Some(REVIEW_PAYMENT_FAILED)
    );
    assert_eq!(
        kept_cause(REVIEW_PAYEE_NOT_READY, REVIEW_PAYEE_NOT_READY),
        None
    );
    assert!(operator_is_party(PAYER, PAYER, Some(PAYEE)));
    assert!(operator_is_party(PAYEE, PAYER, Some(PAYEE)));
    assert!(!operator_is_party(OPERATOR, PAYER, Some(PAYEE)));
}

#[test]
fn settling_never_clears_a_review_kept_for_something_else() {
    // A record in review only for the transfer: settled either way.
    assert_eq!(
        settle_move(true, Status::NeedsReview, None),
        SettleMove::Transferred
    );
    assert_eq!(
        settle_move(false, Status::NeedsReview, None),
        SettleMove::Failed
    );
    assert_eq!(
        settle_move(true, Status::ReleaseConfirmed, None),
        SettleMove::Transferred
    );
    assert_eq!(
        settle_move(false, Status::ReleaseConfirmed, None),
        SettleMove::Failed
    );
    // A cause that puts the money in doubt stays the record's reason: the transfer is recorded, the review isn't cleared.
    for cause in [
        REVIEW_REFUNDED_OUTSIDE,
        REVIEW_DISPUTE_LOST,
        REVIEW_PAYMENT_FAILED,
        REVIEW_AMOUNT_MISMATCH,
        REVIEW_REFUND_FAILED_LATER,
    ] {
        assert!(cause_in_doubt(cause), "{cause}");
        assert_eq!(
            settle_move(true, Status::NeedsReview, Some(cause)),
            SettleMove::KeepReview(TransferKept::Made),
            "{cause}"
        );
    }
    for cause in [REVIEW_REFUNDED_OUTSIDE, REVIEW_PAYMENT_FAILED] {
        assert_eq!(
            settle_move(false, Status::NeedsReview, Some(cause)),
            SettleMove::KeepReview(TransferKept::NoneMade),
            "{cause}"
        );
    }
    // A lost dispute with no transfer is refund accounting, as before any transfer.
    assert_eq!(
        settle_move(false, Status::NeedsReview, Some(REVIEW_DISPUTE_LOST)),
        SettleMove::LostDispute
    );
    // A harmless cause ends with the transfer's settling (PR 970's delta review).
    for cause in [
        REVIEW_PAYEE_NOT_READY,
        REVIEW_DISPUTE_WON,
        REVIEW_FUNDED_30_DAYS,
        "approval_revoked",
    ] {
        assert!(!cause_in_doubt(cause), "{cause}");
        assert_eq!(
            settle_move(true, Status::NeedsReview, Some(cause)),
            SettleMove::Transferred,
            "{cause}"
        );
        assert_eq!(
            settle_move(false, Status::NeedsReview, Some(cause)),
            SettleMove::Failed,
            "{cause}"
        );
    }
    // A cause left from an earlier review doesn't count outside review.
    assert_eq!(
        settle_move(true, Status::ReleaseConfirmed, Some(REVIEW_PAYMENT_FAILED)),
        SettleMove::Transferred
    );
    // Podster never refunds a charge the payer took back.
    assert!(podster_core::payment_refunds::NEVER_REFUNDED.contains(&REVIEW_DISPUTE_LOST));
}

#[test]
fn a_page_of_disputes_that_isnt_the_whole_list_is_open() {
    assert_eq!(
        dispute_from_list([Some("won")], Some(false)),
        Some(DisputeSeen::Won)
    );
    assert_eq!(
        dispute_from_list([Some("lost")], Some(false)),
        Some(DisputeSeen::Lost)
    );
    assert_eq!(dispute_from_list([], Some(false)), None);
    for more in [Some(true), None] {
        assert_eq!(
            dispute_from_list([Some("won")], more),
            Some(DisputeSeen::Open)
        );
        assert_eq!(
            dispute_from_list([Some("lost")], more),
            Some(DisputeSeen::Open)
        );
        assert_eq!(dispute_from_list([], more), Some(DisputeSeen::Open));
    }
}
