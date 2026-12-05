#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Slice P8c (issue 846, PAID-TASKS.md section 2.4): an operator's refund of what a partly lost dispute left the payer short,
//! on a record with no transfer. Only the remainder, only from what Stripe shows whole, and never by the payer or payee.

use podster_core::payment_operator::{
    DisputeSeen, TransferFound, REVIEW_DISPUTE_LOST, REVIEW_DISPUTE_WON, REVIEW_REFUNDED_OUTSIDE,
    REVIEW_REFUND_FAILED_LATER,
};
use podster_core::payment_refunds::{RefundStage, REVIEW_PAYEE_DECLINED, REVIEW_REFUND_FAILED};
use podster_core::payment_release::{TransferStage, REVIEW_TRANSFER_UNKNOWN};
use podster_core::payment_remainder::*;
use podster_core::payments::{
    PaymentRefusal, Status, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};

const PAYER: &str = "per_Payer";
const PAYEE: &str = "per_Payee";
const OPERATOR: &str = "per_Operator";
const HOUR: i64 = 60 * 60 * 1000;
const NOW: i64 = 100 * HOUR;

fn held() -> RemainderFacts<'static> {
    RemainderFacts {
        status: Status::NeedsReview,
        version: 5,
        expected_version: 5,
        payer: PAYER,
        payee: Some(PAYEE),
        operator: OPERATOR,
        review_reason: Some(REVIEW_DISPUTE_LOST),
        review_cause: None,
        dispute_status: Some("lost"),
        transfer: TransferStage::None,
        refund: RefundStage::None,
        transfer_id: None,
        last_called_at: None,
        now: NOW,
    }
}

#[test]
fn a_record_held_after_a_lost_dispute_with_no_transfer_is_refunded_its_remainder() {
    assert_eq!(decide_remainder_refund(&held()), Ok(1));
    for reason in [
        REVIEW_REFUNDED_OUTSIDE,
        REVIEW_REFUND_FAILED,
        REVIEW_REFUND_FAILED_LATER,
    ] {
        let facts = RemainderFacts {
            review_reason: Some(reason),
            ..held()
        };
        assert_eq!(decide_remainder_refund(&facts), Ok(1), "{reason}");
    }
    // A refused or failed attempt before: a new attempt, under a new key.
    let again = RemainderFacts {
        review_reason: Some(REVIEW_REFUND_FAILED),
        refund: RefundStage::Failed { attempt: 2 },
        ..held()
    };
    assert_eq!(decide_remainder_refund(&again), Ok(3));
    // After a transfer attempt Stripe refused, only once its last call is an hour old.
    let refused = RemainderFacts {
        transfer: TransferStage::Failed { attempt: 1 },
        last_called_at: Some(NOW - 2 * HOUR),
        ..held()
    };
    assert_eq!(decide_remainder_refund(&refused), Ok(1));
    let recent = RemainderFacts {
        last_called_at: Some(NOW - HOUR / 2),
        ..refused
    };
    assert_eq!(
        decide_remainder_refund(&recent),
        Err(PaymentRefusal::TransferUnclear)
    );
}

#[test]
fn the_remainder_is_refused_for_anything_else() {
    for party in [PAYER, PAYEE] {
        let own = RemainderFacts {
            operator: party,
            ..held()
        };
        assert_eq!(
            decide_remainder_refund(&own),
            Err(PaymentRefusal::SelfReview)
        );
    }
    let locked = [
        RemainderFacts {
            status: Status::Funded,
            ..held()
        },
        RemainderFacts {
            status: Status::Refunded,
            ..held()
        },
        RemainderFacts {
            dispute_status: Some("open"),
            ..held()
        },
        RemainderFacts {
            dispute_status: Some("won"),
            review_reason: Some(REVIEW_DISPUTE_WON),
            ..held()
        },
        RemainderFacts {
            dispute_status: None,
            ..held()
        },
        RemainderFacts {
            review_reason: Some(REVIEW_PAYMENT_FAILED),
            ..held()
        },
        RemainderFacts {
            review_reason: Some(REVIEW_AMOUNT_MISMATCH),
            ..held()
        },
        RemainderFacts {
            review_reason: Some(REVIEW_PAYEE_DECLINED),
            ..held()
        },
        RemainderFacts {
            transfer: TransferStage::Created,
            transfer_id: Some("tr_Made"),
            ..held()
        },
        RemainderFacts {
            review_reason: Some(REVIEW_TRANSFER_UNKNOWN),
            review_cause: Some(REVIEW_DISPUTE_LOST),
            transfer: TransferStage::Unknown {
                attempt: 1,
                first_called_at: 0,
            },
            ..held()
        },
        RemainderFacts {
            refund: RefundStage::Open,
            ..held()
        },
    ];
    for facts in locked {
        assert_eq!(
            decide_remainder_refund(&facts),
            Err(PaymentRefusal::Locked),
            "{facts:?}"
        );
    }
    let stale = RemainderFacts {
        expected_version: 4,
        ..held()
    };
    assert_eq!(
        decide_remainder_refund(&stale),
        Err(PaymentRefusal::VersionConflict)
    );
}

fn read() -> RemainderRead<'static> {
    RemainderRead {
        transfers: TransferFound::None,
        intent_status: Some("succeeded"),
        intent_amount: Some(2500),
        intent_currency: Some("usd"),
        charge_status: Some("succeeded"),
        charge_amount: Some(2500),
        charge_currency: Some("usd"),
        amount_refunded: Some(0),
        dispute: Some(DisputeSeen::Lost),
        lost: Some(1000),
        refunds_whole: true,
    }
}

#[test]
fn the_remainder_is_what_neither_the_lost_disputes_nor_the_refunds_cover() {
    assert_eq!(
        remainder_of(&read(), 2500),
        Ok(Remainder {
            charge: 2500,
            lost: 1000,
            refunded: 0,
            amount: 1500
        })
    );
    let refunded = RemainderRead {
        amount_refunded: Some(500),
        ..read()
    };
    assert_eq!(remainder_of(&refunded, 2500).map(|r| r.amount), Ok(1000));
    // Nothing left: the payer is already whole, so there's nothing to refund here.
    for whole in [
        RemainderRead {
            lost: Some(2500),
            ..read()
        },
        RemainderRead {
            lost: Some(1500),
            amount_refunded: Some(1000),
            ..read()
        },
        RemainderRead {
            lost: Some(3000),
            ..read()
        },
    ] {
        assert_eq!(
            remainder_of(&whole, 2500),
            Err(PaymentRefusal::Locked),
            "{whole:?}"
        );
    }
}

#[test]
fn the_remainder_is_refused_when_stripe_shows_anything_open_or_unclear() {
    for transfers in [TransferFound::One("tr_Made"), TransferFound::Unclear] {
        let found = RemainderRead {
            transfers,
            ..read()
        };
        assert_eq!(
            remainder_of(&found, 2500),
            Err(PaymentRefusal::TransferUnclear)
        );
    }
    let refused = [
        RemainderRead {
            dispute: Some(DisputeSeen::Open),
            ..read()
        },
        RemainderRead {
            dispute: Some(DisputeSeen::Won),
            ..read()
        },
        RemainderRead {
            dispute: None,
            ..read()
        },
        RemainderRead {
            lost: None,
            ..read()
        },
        RemainderRead {
            lost: Some(0),
            ..read()
        },
        RemainderRead {
            refunds_whole: false,
            ..read()
        },
        RemainderRead {
            amount_refunded: None,
            ..read()
        },
        RemainderRead {
            intent_status: Some("canceled"),
            ..read()
        },
        RemainderRead {
            intent_amount: Some(2400),
            ..read()
        },
        RemainderRead {
            intent_currency: Some("eur"),
            ..read()
        },
        RemainderRead {
            charge_status: Some("failed"),
            ..read()
        },
        RemainderRead {
            charge_amount: Some(2600),
            ..read()
        },
        RemainderRead {
            charge_currency: None,
            ..read()
        },
    ];
    for facts in refused {
        assert_eq!(
            remainder_of(&facts, 2500),
            Err(PaymentRefusal::Locked),
            "{facts:?}"
        );
    }
    // A record of another amount than its charge.
    assert_eq!(remainder_of(&read(), 2400), Err(PaymentRefusal::Locked));
}

#[test]
fn refunds_are_whole_only_from_a_whole_list_of_succeeded_refunds_that_add_up() {
    assert!(refunds_whole(&[], Some(false), Some(0)));
    assert!(!refunds_whole(&[], Some(false), Some(500)));
    assert!(!refunds_whole(&[], Some(true), Some(0)));
    assert!(!refunds_whole(&[], None, Some(0)));
    assert!(refunds_whole(
        &[
            (Some("succeeded"), Some(300)),
            (Some("succeeded"), Some(200))
        ],
        Some(false),
        Some(500)
    ));
    assert!(!refunds_whole(
        &[(Some("succeeded"), Some(300)), (Some("pending"), Some(200))],
        Some(false),
        Some(500)
    ));
    assert!(!refunds_whole(
        &[(Some("succeeded"), Some(300))],
        Some(false),
        Some(500)
    ));
    assert!(!refunds_whole(
        &[(Some("succeeded"), Some(500))],
        Some(true),
        Some(500)
    ));
    // Failed or canceled refunds are listed and left out; pending or requiring action, never whole.
    assert!(refunds_whole(
        &[(Some("failed"), Some(500))],
        Some(false),
        Some(0)
    ));
    assert!(refunds_whole(
        &[
            (Some("canceled"), Some(500)),
            (Some("succeeded"), Some(300))
        ],
        Some(false),
        Some(300)
    ));
    assert!(!refunds_whole(
        &[(Some("requires_action"), Some(500))],
        Some(false),
        Some(0)
    ));
}

#[test]
fn a_remainder_refund_ends_the_record_only_once_stripe_shows_the_payer_whole() {
    assert!(remainder_whole(Some(DisputeSeen::Lost), true));
    assert!(!remainder_whole(Some(DisputeSeen::Lost), false));
    assert!(!remainder_whole(Some(DisputeSeen::Open), true));
    assert!(!remainder_whole(None, true));
}

#[test]
fn a_remainder_call_goes_ahead_only_while_the_charge_says_what_it_said() {
    assert_eq!(remainder_call(500, 500, false), RemainderCall::Proceed);
    assert_eq!(remainder_call(500, 500, true), RemainderCall::Proceed);
    // A refund in Stripe's Dashboard since: no first call, and no replay of one that may have made a refund.
    assert_eq!(remainder_call(500, 800, false), RemainderCall::Drop);
    assert_eq!(remainder_call(500, 800, true), RemainderCall::Review);
    assert_eq!(remainder_call(500, 0, false), RemainderCall::Drop);
}
