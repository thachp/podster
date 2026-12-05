#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Slice P8b (issue 846, PAID-TASKS.md sections 2.4 and 2.5): an operator's close of a record held in review by design, an
//! operator's refund of a `transfer_failed` record, and the order the pilot's ledger applies a record's calls in. Nothing
//! here moves money.

use podster_core::payment_close::*;
use podster_core::payment_operator::{
    DisputeSeen, TransferFound, REVIEW_DISPUTE_LOST, REVIEW_DISPUTE_WON, REVIEW_REFUNDED_OUTSIDE,
};
use podster_core::payment_refunds::{RefundFacts, RefundStage, REVIEW_FUNDED_30_DAYS};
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
const TRANSFER: &str = "tr_Made";
const HOUR: i64 = 60 * 60 * 1000;
const NOW: i64 = 100 * HOUR;

fn made(reason: &'static str) -> CloseFacts<'static> {
    CloseFacts {
        status: Status::NeedsReview,
        version: 4,
        expected_version: 4,
        payer: PAYER,
        payee: Some(PAYEE),
        operator: OPERATOR,
        review_reason: Some(reason),
        review_cause: None,
        dispute_status: None,
        transfer: TransferStage::Created,
        refund: RefundStage::None,
        transfer_id: Some(TRANSFER),
        last_called_at: Some(NOW - 3 * HOUR),
        now: NOW,
    }
}

fn none_made() -> CloseFacts<'static> {
    CloseFacts {
        transfer: TransferStage::None,
        transfer_id: None,
        last_called_at: None,
        ..made(REVIEW_PAYMENT_FAILED)
    }
}

#[test]
fn a_transfer_from_money_in_doubt_closes_for_each_reason_it_was_held_for() {
    for reason in [
        REVIEW_REFUNDED_OUTSIDE,
        REVIEW_PAYMENT_FAILED,
        REVIEW_AMOUNT_MISMATCH,
        REVIEW_DISPUTE_LOST,
    ] {
        assert_eq!(
            decide_close(&made(reason)),
            Ok(CloseTransfer::Made),
            "{reason}"
        );
        // Held as `transfer_outcome_unknown` with that reason kept as its cause, as a transfer that may exist leaves it.
        let kept = CloseFacts {
            review_reason: Some(REVIEW_TRANSFER_UNKNOWN),
            review_cause: Some(reason),
            ..made(reason)
        };
        assert_eq!(
            decide_close(&kept),
            Ok(CloseTransfer::Made),
            "{reason} kept"
        );
    }
}

#[test]
fn no_transfer_closes_for_a_failed_debit_a_dashboard_refund_or_a_charge_for_another_amount() {
    assert_eq!(decide_close(&none_made()), Ok(CloseTransfer::NoneMade));
    // Slice P8c: a charge refunded in Stripe's Dashboard, or one for another amount, with no transfer made. Stripe must still
    // show the payer whole (`close_finding`).
    for reason in [
        REVIEW_REFUNDED_OUTSIDE,
        REVIEW_AMOUNT_MISMATCH,
        REVIEW_DISPUTE_LOST,
    ] {
        let held = CloseFacts {
            review_reason: Some(reason),
            ..none_made()
        };
        assert_eq!(decide_close(&held), Ok(CloseTransfer::NoneMade), "{reason}");
        // Never while a refund of Podster's is under way, or a dispute is open.
        for other in [
            CloseFacts {
                refund: RefundStage::Open,
                ..held
            },
            CloseFacts {
                dispute_status: Some("open"),
                ..held
            },
        ] {
            assert_eq!(
                decide_close(&other),
                Err(PaymentRefusal::Locked),
                "{reason}"
            );
        }
    }
    // After a refused attempt, only once its last call is an hour old.
    let refused = CloseFacts {
        transfer: TransferStage::Failed { attempt: 1 },
        last_called_at: Some(NOW - 2 * HOUR),
        ..none_made()
    };
    assert_eq!(decide_close(&refused), Ok(CloseTransfer::NoneMade));
    let recent = CloseFacts {
        last_called_at: Some(NOW - HOUR / 2),
        ..refused
    };
    assert_eq!(decide_close(&recent), Err(PaymentRefusal::TransferUnclear));
    // The rest end their own ways.
    for reason in [REVIEW_PAYEE_NOT_READY, REVIEW_FUNDED_30_DAYS] {
        let other = CloseFacts {
            review_reason: Some(reason),
            ..none_made()
        };
        assert_eq!(
            decide_close(&other),
            Err(PaymentRefusal::Locked),
            "{reason}"
        );
    }
}

#[test]
fn a_close_is_refused_for_anything_else() {
    // Never the payer's or payee's operator.
    for party in [PAYER, PAYEE] {
        let own = CloseFacts {
            operator: party,
            ..made(REVIEW_REFUNDED_OUTSIDE)
        };
        assert_eq!(decide_close(&own), Err(PaymentRefusal::SelfReview));
    }
    let base = made(REVIEW_REFUNDED_OUTSIDE);
    let locked = [
        CloseFacts {
            status: Status::Transferred,
            ..base
        },
        CloseFacts {
            status: Status::Refunded,
            ..base
        },
        CloseFacts {
            status: Status::TransferFailed,
            ..base
        },
        // A harmless reason is a resume's or a refund's, not a close's.
        CloseFacts {
            review_reason: Some(REVIEW_PAYEE_NOT_READY),
            ..base
        },
        CloseFacts {
            review_reason: Some(REVIEW_DISPUTE_WON),
            ..base
        },
        CloseFacts {
            review_reason: Some(REVIEW_TRANSFER_UNKNOWN),
            review_cause: None,
            ..base
        },
        CloseFacts {
            review_reason: Some(REVIEW_TRANSFER_UNKNOWN),
            review_cause: Some(REVIEW_PAYEE_NOT_READY),
            ..base
        },
        // A transfer whose outcome is unknown is settled first.
        CloseFacts {
            transfer: TransferStage::Unknown {
                attempt: 1,
                first_called_at: 0,
            },
            ..base
        },
        // A made transfer the room doesn't hold the ID of.
        CloseFacts {
            transfer_id: None,
            ..base
        },
        // A refund of Podster's under way or made, or a dispute recorded open.
        CloseFacts {
            refund: RefundStage::Open,
            ..base
        },
        CloseFacts {
            dispute_status: Some("open"),
            ..base
        },
    ];
    for facts in locked {
        assert_eq!(
            decide_close(&facts),
            Err(PaymentRefusal::Locked),
            "{facts:?}"
        );
    }
    // A refused refund earlier doesn't hold it.
    let earlier = CloseFacts {
        refund: RefundStage::Failed { attempt: 1 },
        ..base
    };
    assert_eq!(decide_close(&earlier), Ok(CloseTransfer::Made));
    let stale = CloseFacts {
        expected_version: 3,
        ..base
    };
    assert_eq!(decide_close(&stale), Err(PaymentRefusal::VersionConflict));
}

fn read(transfers: TransferFound<'static>) -> CloseRead<'static> {
    CloseRead {
        intent_status: Some("succeeded"),
        charge_status: Some("succeeded"),
        charge_amount: Some(2500),
        charge_refunded: Some(false),
        amount_refunded: Some(0),
        refunds_settled: false,
        dispute: None,
        lost_disputed: Some(0),
        transfers,
    }
}

#[test]
fn stripe_must_show_the_payers_money_back() {
    let made = read(TransferFound::One(TRANSFER));
    // Nothing says the money came back: refused, nothing recorded.
    assert_eq!(
        close_finding(&made, CloseTransfer::Made, Some(TRANSFER)),
        Err(PaymentRefusal::Locked)
    );
    let refunded = CloseRead {
        charge_refunded: Some(true),
        amount_refunded: Some(2500),
        refunds_settled: true,
        ..made
    };
    assert_eq!(
        close_finding(&refunded, CloseTransfer::Made, Some(TRANSFER)),
        Ok(CloseFinding::ChargeRefunded)
    );
    // Refunded in part, or with a refund not yet settled: refused.
    for partial in [
        CloseRead {
            amount_refunded: Some(1000),
            ..refunded
        },
        CloseRead {
            charge_refunded: Some(false),
            ..refunded
        },
        CloseRead {
            refunds_settled: false,
            ..refunded
        },
        CloseRead {
            charge_amount: None,
            ..refunded
        },
    ] {
        assert_eq!(
            close_finding(&partial, CloseTransfer::Made, Some(TRANSFER)),
            Err(PaymentRefusal::Locked),
            "{partial:?}"
        );
    }
    let failed = CloseRead {
        intent_status: Some("requires_payment_method"),
        charge_status: Some("failed"),
        ..read(TransferFound::None)
    };
    // Still `requires_payment_method`, it could be confirmed later: not closed until it's canceled, which comes first.
    assert_eq!(
        close_finding(&failed, CloseTransfer::NoneMade, None),
        Err(PaymentRefusal::Locked)
    );
    assert!(cancel_first(&failed, CloseTransfer::NoneMade, None));
    let canceled = CloseRead {
        intent_status: Some("canceled"),
        ..failed
    };
    assert_eq!(
        close_finding(&canceled, CloseTransfer::NoneMade, None),
        Ok(CloseFinding::PaymentFailed)
    );
    assert!(!cancel_first(&canceled, CloseTransfer::NoneMade, None));
    // Nothing is canceled for a close Stripe doesn't otherwise support.
    let listed = CloseRead {
        transfers: TransferFound::One(TRANSFER),
        ..failed
    };
    assert!(!cancel_first(&listed, CloseTransfer::NoneMade, None));
    // A failed PaymentIntent whose charge doesn't say it failed isn't enough.
    let unclear = CloseRead {
        charge_status: Some("pending"),
        ..canceled
    };
    assert!(!cancel_first(
        &CloseRead {
            charge_status: Some("pending"),
            ..failed
        },
        CloseTransfer::NoneMade,
        None
    ));
    assert_eq!(
        close_finding(&unclear, CloseTransfer::NoneMade, None),
        Err(PaymentRefusal::Locked)
    );
    let lost = CloseRead {
        dispute: Some(DisputeSeen::Lost),
        lost_disputed: Some(2500),
        ..made
    };
    assert_eq!(
        close_finding(&lost, CloseTransfer::Made, Some(TRANSFER)),
        Ok(CloseFinding::DisputeLost)
    );
    // A lost dispute for part of the charge gives back only that part: refused, unless refunds settled cover the rest.
    let partial = CloseRead {
        lost_disputed: Some(1000),
        ..lost
    };
    assert_eq!(
        close_finding(&partial, CloseTransfer::Made, Some(TRANSFER)),
        Err(PaymentRefusal::Locked)
    );
    let rest_refunded = CloseRead {
        amount_refunded: Some(1500),
        refunds_settled: true,
        ..partial
    };
    assert_eq!(
        close_finding(&rest_refunded, CloseTransfer::Made, Some(TRANSFER)),
        Ok(CloseFinding::DisputeLost)
    );
    for not_covered in [
        CloseRead {
            refunds_settled: false,
            ..rest_refunded
        },
        CloseRead {
            lost_disputed: None,
            ..lost
        },
        CloseRead {
            charge_amount: None,
            ..lost
        },
    ] {
        assert_eq!(
            close_finding(&not_covered, CloseTransfer::Made, Some(TRANSFER)),
            Err(PaymentRefusal::Locked),
            "{not_covered:?}"
        );
    }
    let won = CloseRead {
        dispute: Some(DisputeSeen::Won),
        ..made
    };
    assert_eq!(
        close_finding(&won, CloseTransfer::Made, Some(TRANSFER)),
        Err(PaymentRefusal::Locked)
    );
    // A dispute still open refuses it, whatever else Stripe says.
    let open = CloseRead {
        dispute: Some(DisputeSeen::Open),
        ..refunded
    };
    assert_eq!(
        close_finding(&open, CloseTransfer::Made, Some(TRANSFER)),
        Err(PaymentRefusal::Locked)
    );
}

#[test]
fn the_transfers_listed_must_be_exactly_what_the_room_recorded() {
    let back = |transfers| CloseRead {
        intent_status: Some("canceled"),
        charge_status: Some("failed"),
        ..read(transfers)
    };
    for (transfers, expected, held) in [
        (TransferFound::None, CloseTransfer::Made, Some(TRANSFER)),
        (TransferFound::Unclear, CloseTransfer::Made, Some(TRANSFER)),
        (
            TransferFound::One("tr_Other"),
            CloseTransfer::Made,
            Some(TRANSFER),
        ),
        (TransferFound::One(TRANSFER), CloseTransfer::NoneMade, None),
        (TransferFound::Unclear, CloseTransfer::NoneMade, None),
    ] {
        assert_eq!(
            close_finding(&back(transfers), expected, held),
            Err(PaymentRefusal::TransferUnclear),
            "{transfers:?}"
        );
    }
}

#[test]
fn refunds_are_settled_only_from_a_whole_list_of_succeeded_refunds_that_add_up() {
    let ok = [
        (Some("succeeded"), Some(1500)),
        (Some("succeeded"), Some(1000)),
    ];
    assert!(refunds_settled(&ok, Some(false), Some(2500)));
    assert!(!refunds_settled(&ok, Some(true), Some(2500)));
    assert!(!refunds_settled(&ok, None, Some(2500)));
    assert!(!refunds_settled(&ok, Some(false), Some(2400)));
    assert!(!refunds_settled(&[], Some(false), Some(0)));
    assert!(!refunds_settled(
        &[(Some("pending"), Some(2500))],
        Some(false),
        Some(2500)
    ));
    // A refund that failed or was canceled is still listed, and left out, as Stripe leaves it out of `amount_refunded`.
    assert!(refunds_settled(
        &[
            (Some("failed"), Some(2500)),
            (Some("succeeded"), Some(2500))
        ],
        Some(false),
        Some(2500)
    ));
    assert!(refunds_settled(
        &[
            (Some("canceled"), Some(500)),
            (Some("succeeded"), Some(2500))
        ],
        Some(false),
        Some(2500)
    ));
    assert!(!refunds_settled(
        &[(Some("failed"), Some(2500))],
        Some(false),
        Some(0)
    ));
    assert!(!refunds_settled(
        &[
            (Some("requires_action"), Some(500)),
            (Some("succeeded"), Some(2000))
        ],
        Some(false),
        Some(2000)
    ));
    assert!(!refunds_settled(
        &[(Some("succeeded"), None)],
        Some(false),
        Some(2500)
    ));
}

fn failed_transfer() -> RefundFacts<'static> {
    RefundFacts {
        status: Status::TransferFailed,
        version: 6,
        expected_version: 6,
        payer: PAYER,
        caller: OPERATOR,
        operator: true,
        task_status: TaskStatus::Completed,
        ever_accepted: true,
        review_reason: None,
        dispute_open: false,
        dispute_lost: false,
        release_confirmed: true,
        transfer: TransferStage::Failed { attempt: 1 },
        refund: RefundStage::None,
    }
}

#[test]
fn a_transfer_failed_record_is_refunded_by_an_operator_by_p7s_rules() {
    let quiet = Some(NOW - 2 * HOUR);
    assert_eq!(
        decide_failed_transfer_refund(&failed_transfer(), quiet, NOW),
        Ok(1)
    );
    let again = RefundFacts {
        refund: RefundStage::Failed { attempt: 2 },
        ..failed_transfer()
    };
    assert_eq!(decide_failed_transfer_refund(&again, quiet, NOW), Ok(3));
    // The payee may: a refund gives them nothing. The payer is held to the payer's rule, which a released task fails.
    let payee = RefundFacts {
        caller: PAYEE,
        ..failed_transfer()
    };
    assert_eq!(decide_failed_transfer_refund(&payee, quiet, NOW), Ok(1));
    let payer = RefundFacts {
        caller: PAYER,
        ..failed_transfer()
    };
    assert_eq!(
        decide_failed_transfer_refund(&payer, quiet, NOW),
        Err(PaymentRefusal::Locked)
    );
    let person = RefundFacts {
        operator: false,
        caller: "per_Someone",
        ..failed_transfer()
    };
    assert_eq!(
        decide_failed_transfer_refund(&person, quiet, NOW),
        Err(PaymentRefusal::NotAllowed)
    );
    for facts in [
        RefundFacts {
            status: Status::ReleaseConfirmed,
            ..failed_transfer()
        },
        RefundFacts {
            status: Status::NeedsReview,
            ..failed_transfer()
        },
        RefundFacts {
            transfer: TransferStage::Created,
            ..failed_transfer()
        },
        RefundFacts {
            transfer: TransferStage::Unknown {
                attempt: 2,
                first_called_at: 0,
            },
            ..failed_transfer()
        },
        RefundFacts {
            transfer: TransferStage::None,
            ..failed_transfer()
        },
        RefundFacts {
            dispute_open: true,
            ..failed_transfer()
        },
        RefundFacts {
            dispute_lost: true,
            ..failed_transfer()
        },
        RefundFacts {
            refund: RefundStage::Open,
            ..failed_transfer()
        },
    ] {
        assert_eq!(
            decide_failed_transfer_refund(&facts, quiet, NOW),
            Err(PaymentRefusal::Locked),
            "{facts:?}"
        );
    }
    let stale = RefundFacts {
        expected_version: 5,
        ..failed_transfer()
    };
    assert_eq!(
        decide_failed_transfer_refund(&stale, quiet, NOW),
        Err(PaymentRefusal::VersionConflict)
    );
    assert_eq!(
        decide_failed_transfer_refund(&failed_transfer(), Some(NOW - HOUR / 2), NOW),
        Err(PaymentRefusal::TransferUnclear)
    );
    assert_eq!(
        decide_failed_transfer_refund(&failed_transfer(), None, NOW),
        Err(PaymentRefusal::TransferUnclear)
    );
}

#[test]
fn a_lost_dispute_with_no_transfer_closes_only_when_the_lost_amounts_and_settled_refunds_cover_the_charge(
) {
    let lost = |lost: i64, refunded: i64, settled: bool| CloseRead {
        dispute: Some(DisputeSeen::Lost),
        lost_disputed: Some(lost),
        amount_refunded: Some(refunded),
        refunds_settled: settled,
        ..read(TransferFound::None)
    };
    assert_eq!(
        close_finding(&lost(1000, 1500, true), CloseTransfer::NoneMade, None),
        Ok(CloseFinding::DisputeLost)
    );
    assert_eq!(
        close_finding(&lost(2500, 0, false), CloseTransfer::NoneMade, None),
        Ok(CloseFinding::DisputeLost)
    );
    for short in [
        lost(1000, 0, false),
        lost(1000, 1500, false),
        lost(1000, 1000, true),
    ] {
        assert_eq!(
            close_finding(&short, CloseTransfer::NoneMade, None),
            Err(PaymentRefusal::Locked),
            "{short:?}"
        );
    }
}

#[test]
fn the_ledger_applies_a_records_calls_in_their_order() {
    // The race: a close sent first (2) reaches the ledger after a reopen sent later (3). The close is overtaken.
    assert!(ledger_applies(LedgerOp::Reopen, Some(1), Some(3)));
    assert!(!ledger_applies(LedgerOp::Close, Some(3), Some(2)));
    // The same call repeated applies again, harmlessly; a later one applies.
    assert!(ledger_applies(LedgerOp::Close, Some(3), Some(3)));
    assert!(ledger_applies(LedgerOp::Close, Some(3), Some(4)));
    // A reserve overtaken by a later call is refused, which fails closed.
    assert!(!ledger_applies(LedgerOp::Reserve, Some(5), Some(4)));
    assert!(ledger_applies(LedgerOp::Reserve, None, Some(1)));
    // No number: only for a record with none yet, except a reopen, which counts the money again.
    assert!(ledger_applies(LedgerOp::Close, None, None));
    assert!(!ledger_applies(LedgerOp::Close, Some(1), None));
    assert!(!ledger_applies(LedgerOp::Reserve, Some(1), None));
    assert!(ledger_applies(LedgerOp::Reopen, Some(1), None));
    // A number below 1 isn't one.
    assert!(!ledger_applies(LedgerOp::Close, None, Some(0)));
    assert!(!ledger_applies(LedgerOp::Close, None, Some(-1)));
}

#[test]
fn close_reasons_are_a_fixed_list() {
    for reason in CLOSE_REASONS {
        assert_eq!(close_reason(reason), Some(reason));
    }
    assert_eq!(close_reason("because"), None);
    assert_eq!(close_reason(""), None);
    assert_eq!(
        held_for(Some(REVIEW_TRANSFER_UNKNOWN), Some(REVIEW_DISPUTE_LOST)),
        Some(REVIEW_DISPUTE_LOST)
    );
    assert_eq!(
        held_for(Some(REVIEW_PAYMENT_FAILED), Some(REVIEW_DISPUTE_LOST)),
        Some(REVIEW_PAYMENT_FAILED)
    );
    assert_eq!(CloseTransfer::Made.name(), "made");
    assert_eq!(CloseFinding::ChargeRefunded.name(), "charge_refunded");
}

#[test]
fn lost_disputes_add_up_from_the_list() {
    assert_eq!(lost_amount(&[]), Some(0));
    assert_eq!(
        lost_amount(&[
            (Some("lost"), Some(1000)),
            (Some("won"), Some(2500)),
            (Some("lost"), Some(500))
        ]),
        Some(1500)
    );
    assert_eq!(lost_amount(&[(Some("lost"), None)]), None);
    assert_eq!(lost_amount(&[(Some("lost"), Some(0))]), None);
    assert_eq!(lost_amount(&[(Some("won"), None)]), Some(0));
}

#[test]
fn money_arriving_after_a_close_as_a_failed_debit_is_noticed() {
    assert!(paid_after_close(
        Status::Refunded,
        Some("payment_failed"),
        Some("succeeded")
    ));
    assert!(!paid_after_close(
        Status::Refunded,
        Some("payment_failed"),
        Some("canceled")
    ));
    assert!(!paid_after_close(
        Status::Refunded,
        Some("charge_refunded"),
        Some("succeeded")
    ));
    assert!(!paid_after_close(Status::Refunded, None, Some("succeeded")));
    assert!(!paid_after_close(
        Status::NeedsReview,
        Some("payment_failed"),
        Some("succeeded")
    ));
    assert_eq!(REVIEW_PAID_AFTER_CLOSE, "paid_after_close");
}

#[test]
fn a_lost_dispute_is_refund_accounting_only_when_it_covers_the_whole_charge() {
    use podster_core::payment_operator::{OutcomeMove, SettleMove, TransferKept};
    assert!(lost_covers(Some(2500), Some(2500), Some(0), false));
    assert!(lost_covers(Some(2500), Some(1000), Some(1500), true));
    assert!(!lost_covers(Some(2500), Some(1000), Some(0), false));
    assert!(!lost_covers(Some(2500), Some(1000), Some(1500), false));
    assert!(!lost_covers(None, Some(2500), Some(0), false));
    assert!(!lost_covers(Some(2500), None, Some(0), false));
    assert!(!lost_covers(Some(2500), Some(2500), None, false));
    assert_eq!(
        lost_in_full(OutcomeMove::Refunded, true),
        OutcomeMove::Refunded
    );
    assert_eq!(
        lost_in_full(OutcomeMove::Refunded, false),
        OutcomeMove::Review(REVIEW_DISPUTE_LOST)
    );
    assert_eq!(
        lost_in_full(OutcomeMove::Record, false),
        OutcomeMove::Record
    );
    assert_eq!(
        settle_in_full(SettleMove::LostDispute, true),
        SettleMove::LostDispute
    );
    assert_eq!(
        settle_in_full(SettleMove::LostDispute, false),
        SettleMove::KeepReview(TransferKept::NoneMade)
    );
    assert_eq!(
        settle_in_full(SettleMove::Failed, false),
        SettleMove::Failed
    );
}
