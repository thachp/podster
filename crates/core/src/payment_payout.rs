//! Paid out: telling when a task's transfer reached the payee's bank (issue 846, docs/spec/PAID-TASKS.md sections 1, 2.4
//! and 3.1, "Paid out"). No I/O.
//!
//! A transfer moves money to the payee's Stripe balance; a payout then moves their balance to their bank. Podster made the
//! transfer, never the payout, so it only observes: it reads the payee's connected account and moves a `transferred` record
//! to `paid_out`, final, once it finds the transfer's money in a payout Stripe reports `paid`. Nothing here moves money.
//!
//! - **Matching, not guessing.** The transfer lands on the payee's account as a payment (the transfer's
//!   `destination_payment`); its balance transaction names that payment as its `source`. An automatic payout's balance
//!   transactions can be listed, so a payout carried the transfer only if that list holds a transaction whose source is
//!   the payment. A payout's time or amount is never taken for a match.
//! - **A payout that failed or was canceled** sends the money back to the payee's balance in a transaction whose source is
//!   that payout, and a later payout carries it. So the money is followed: what's looked for becomes the payout's own ID,
//!   and the later payouts are searched for it ([`after_found`]).
//! - **Oldest first, and only what can be told.** The payouts are searched in the order they were made ([`in_order`]);
//!   a manual payout, whose transactions Stripe doesn't list, is passed over. A list that says there's more than it held
//!   and doesn't hold the money is [`Carried::Unclear`]: the search stops there, and the record stays as it is until the
//!   next read.
//! - **Only `transferred` moves.** [`observe_payout`] moves a `transferred` record to `paid_out` on a `paid` payout, and
//!   otherwise only records the payout's state (`payout_status`), so a failed payout is shown to those who see the record.
//!   Every other state is left alone: a late read of a payout can't move a record that a dispute, a review or an operator
//!   moved meanwhile.
//! - **Bounded.** One read lists at most [`MAX_PAYOUT_PAGES`] pages of the payee's payouts and at most
//!   [`MAX_BALANCE_LISTS`] payouts' transactions, so at most 15 calls; past either, the search is unclear for that read
//!   ([`payouts_paging`]). A record still `transferred` with no `paid` payout found [`UNMATCHED_REVIEW_MS`] after its
//!   transfer goes to `needs_review` ([`REVIEW_PAYOUT_UNMATCHED`]), and isn't read on a schedule after that
//!   ([`reads_stop`]): an operator looks in Stripe's Dashboard.

use crate::payments::{Status, DAY_MS};

/// A payout made before the transfer can't carry it. Payouts this much older than the recorded transfer time are still
/// listed, for a clock that's a little off.
pub const SINCE_MARGIN_SECONDS: i64 = 60 * 60;

/// Pages of the payee's payouts (10 each) one read lists at most: 50 payouts.
pub const MAX_PAYOUT_PAGES: usize = 5;
/// Payouts whose balance transactions one read lists at most.
pub const MAX_BALANCE_LISTS: usize = 10;
/// How long a record may stay `transferred` with no `paid` payout found before an operator looks at it.
pub const UNMATCHED_REVIEW_MS: i64 = 60 * DAY_MS;
/// Why a record is in `needs_review` when no paid payout carried its transfer within [`UNMATCHED_REVIEW_MS`]. Review codes
/// spell numbers (ruling 54).
pub const REVIEW_PAYOUT_UNMATCHED: &str = "payout_unmatched_sixty_days";

/// What one page of the payee's payouts says about reading the next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paging {
    /// Read the next page.
    Next,
    /// The list was read whole: search it.
    Whole,
    /// More pages than one read lists, or a page that didn't say whether more follow: nothing is searched this read.
    Unclear,
}

/// After `pages_read` pages, the last saying `has_more`.
pub fn payouts_paging(pages_read: usize, has_more: Option<bool>) -> Paging {
    match has_more {
        Some(false) => Paging::Whole,
        Some(true) if pages_read < MAX_PAYOUT_PAGES => Paging::Next,
        _ => Paging::Unclear,
    }
}

/// Whether a record goes to `needs_review` ([`REVIEW_PAYOUT_UNMATCHED`]) at `now`: still `transferred`, no `paid` payout
/// recorded, no dispute recorded open, and its transfer at least [`UNMATCHED_REVIEW_MS`] old. A record with a dispute open
/// is still read for its dispute, and waits on it instead.
pub fn unmatched_too_long(
    status: Status,
    transferred_at: Option<i64>,
    recorded: Option<PayoutState>,
    dispute_open: bool,
    now: i64,
) -> bool {
    unmatched_after(
        status == Status::Transferred,
        transferred_at,
        recorded,
        dispute_open,
        now,
    )
}

/// [`unmatched_too_long`] for any record whose state machine has a `transferred` state: `transferred` says the record is in
/// it. Idea rewards (`crate::idea_rewards::reward_unmatched_too_long`) take the same rule through this, never a copy.
pub fn unmatched_after(
    transferred: bool,
    transferred_at: Option<i64>,
    recorded: Option<PayoutState>,
    dispute_open: bool,
    now: i64,
) -> bool {
    transferred
        && !dispute_open
        && recorded != Some(PayoutState::Paid)
        && transferred_at.is_some_and(|at| now.saturating_sub(at) >= UNMATCHED_REVIEW_MS)
}

/// Whether a record isn't read again on a schedule: one sent to review because no payout matched. A nudge still reads it.
pub fn reads_stop(status: Status, review_reason: Option<&str>) -> bool {
    status == Status::NeedsReview && review_reason == Some(REVIEW_PAYOUT_UNMATCHED)
}

/// A payout's state as Stripe names it (`pending`, `in_transit`, `paid`, `failed`, `canceled`), which is also what the
/// record's `payout_status` holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PayoutState {
    Pending,
    InTransit,
    Paid,
    Failed,
    Canceled,
}

impl PayoutState {
    pub const ALL: [PayoutState; 5] = [
        PayoutState::Pending,
        PayoutState::InTransit,
        PayoutState::Paid,
        PayoutState::Failed,
        PayoutState::Canceled,
    ];

    pub fn name(self) -> &'static str {
        match self {
            PayoutState::Pending => "pending",
            PayoutState::InTransit => "in_transit",
            PayoutState::Paid => "paid",
            PayoutState::Failed => "failed",
            PayoutState::Canceled => "canceled",
        }
    }

    pub fn from_name(name: &str) -> Option<PayoutState> {
        PayoutState::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// One payout as a list of the payee's payouts answered it. `None` where a field wasn't there to read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Payout<'a> {
    pub id: &'a str,
    pub status: Option<&'a str>,
    pub automatic: Option<bool>,
    pub created: Option<i64>,
}

/// The time, in Unix seconds, from which the payee's payouts are listed: the transfer's recorded time (milliseconds), less
/// [`SINCE_MARGIN_SECONDS`].
pub fn since_seconds(transferred_at_ms: i64) -> i64 {
    (transferred_at_ms / 1000)
        .saturating_sub(SINCE_MARGIN_SECONDS)
        .max(0)
}

/// The payouts worth searching, oldest first (by time made, then ID): only automatic ones in a state this module knows,
/// made at or after `since`. A payout missing any of those fields is passed over.
pub fn in_order<'a>(payouts: &[Payout<'a>], since: i64) -> Vec<(Payout<'a>, PayoutState)> {
    let mut found: Vec<(Payout<'a>, PayoutState)> = payouts
        .iter()
        .filter(|p| p.automatic == Some(true) && p.created.is_some_and(|c| c >= since))
        .filter_map(|p| Some((*p, PayoutState::from_name(p.status?)?)))
        .collect();
    found.sort_by(|(a, _), (b, _)| a.created.cmp(&b.created).then(a.id.cmp(b.id)));
    found
}

/// Whether one payout's balance transactions carried the money looked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Carried {
    /// A transaction's source is what's looked for.
    Found,
    /// The whole list was read, and it isn't there.
    NotHere,
    /// It isn't in what was read, and the list said there was more, or didn't say: the search stops here.
    Unclear,
}

/// Whether a payout's balance transactions, by their `source`, carried `looked_for`: the transfer's payment on the payee's
/// account, or a payout that failed or was canceled before.
pub fn carried<'a>(
    looked_for: &str,
    sources: impl IntoIterator<Item = Option<&'a str>>,
    has_more: Option<bool>,
) -> Carried {
    if sources.into_iter().any(|s| s == Some(looked_for)) {
        Carried::Found
    } else if has_more == Some(false) {
        Carried::NotHere
    } else {
        Carried::Unclear
    }
}

/// What finding the money in a payout means for the search.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// The payout that holds the money now: its state is the answer.
    Settled(PayoutState),
    /// The payout failed or was canceled, so the money went back to the payee's balance under the payout's own ID: look for
    /// that ID in the later payouts. If none carries it, this state is the answer.
    Returned(PayoutState),
}

pub fn after_found(state: PayoutState) -> Next {
    match state {
        PayoutState::Failed | PayoutState::Canceled => Next::Returned(state),
        _ => Next::Settled(state),
    }
}

/// What a payout read does to a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PayoutMove {
    /// Nothing changes.
    Stay,
    /// Still `transferred`; its `payout_status` becomes this.
    Seen(PayoutState),
    /// `paid_out`, final, its `payout_status` `paid`.
    PaidOut,
}

/// What the payout a read found (`seen`, `None` when none carried the money) does to a record in `status`, whose
/// `payout_status` is `recorded`. Only a `transferred` record moves. One with a dispute recorded open (`dispute_open`) only
/// records a `paid` payout, and stays `transferred`, not final, until the dispute closes, so operators can still settle
/// it and the room still can't go public or be deleted.
pub fn observe_payout(
    status: Status,
    seen: Option<PayoutState>,
    recorded: Option<PayoutState>,
    dispute_open: bool,
) -> PayoutMove {
    observe(status == Status::Transferred, seen, recorded, dispute_open)
}

/// [`observe_payout`] for any record whose state machine has a `transferred` state: `transferred` says the record is in it,
/// and nothing else ever moves. Idea rewards (`crate::idea_rewards::observe_reward_payout`) take the same rule through
/// this, never a copy.
pub fn observe(
    transferred: bool,
    seen: Option<PayoutState>,
    recorded: Option<PayoutState>,
    dispute_open: bool,
) -> PayoutMove {
    match seen {
        Some(PayoutState::Paid) if transferred && !dispute_open => PayoutMove::PaidOut,
        Some(state) if transferred && recorded != Some(state) => PayoutMove::Seen(state),
        _ => PayoutMove::Stay,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payout<'a>(id: &'a str, status: &'a str, created: i64) -> Payout<'a> {
        Payout {
            id,
            status: Some(status),
            automatic: Some(true),
            created: Some(created),
        }
    }

    #[test]
    fn payouts_are_paged_to_a_bound() {
        assert_eq!(payouts_paging(1, Some(false)), Paging::Whole);
        assert_eq!(payouts_paging(1, Some(true)), Paging::Next);
        assert_eq!(payouts_paging(4, Some(true)), Paging::Next);
        assert_eq!(payouts_paging(5, Some(true)), Paging::Unclear);
        assert_eq!(payouts_paging(5, Some(false)), Paging::Whole);
        assert_eq!(payouts_paging(1, None), Paging::Unclear);
    }

    #[test]
    fn an_unmatched_transfer_goes_to_review_after_sixty_days_and_stops_being_read() {
        let at = 1_000_000_000_000;
        let later = at + UNMATCHED_REVIEW_MS;
        assert!(unmatched_too_long(
            Status::Transferred,
            Some(at),
            None,
            false,
            later
        ));
        assert!(unmatched_too_long(
            Status::Transferred,
            Some(at),
            Some(PayoutState::Failed),
            false,
            later
        ));
        assert!(!unmatched_too_long(
            Status::Transferred,
            Some(at),
            None,
            false,
            later - 1
        ));
        assert!(!unmatched_too_long(
            Status::Transferred,
            Some(at),
            Some(PayoutState::Paid),
            false,
            later
        ));
        assert!(!unmatched_too_long(
            Status::Transferred,
            None,
            None,
            false,
            later
        ));
        assert!(!unmatched_too_long(
            Status::PaidOut,
            Some(at),
            None,
            false,
            later
        ));
        assert!(reads_stop(
            Status::NeedsReview,
            Some(REVIEW_PAYOUT_UNMATCHED)
        ));
        assert!(!reads_stop(Status::NeedsReview, Some("payee_not_ready")));
        assert!(!reads_stop(
            Status::Transferred,
            Some(REVIEW_PAYOUT_UNMATCHED)
        ));
        assert_eq!(REVIEW_PAYOUT_UNMATCHED, "payout_unmatched_sixty_days");
    }

    #[test]
    fn states_round_trip() {
        for s in PayoutState::ALL {
            assert_eq!(PayoutState::from_name(s.name()), Some(s));
        }
        assert_eq!(PayoutState::from_name("PAID"), None);
    }

    #[test]
    fn since_allows_a_little_clock_skew_and_never_goes_negative() {
        assert_eq!(since_seconds(1_700_000_000_000), 1_700_000_000 - 3600);
        assert_eq!(since_seconds(5_000), 0);
    }

    #[test]
    fn payouts_are_searched_oldest_first_and_only_automatic_known_ones_since_the_transfer() {
        let manual = Payout {
            automatic: Some(false),
            ..payout("po_m", "paid", 150)
        };
        let unknown_auto = Payout {
            automatic: None,
            ..payout("po_u", "paid", 150)
        };
        let odd = payout("po_o", "weird", 150);
        let no_time = Payout {
            created: None,
            ..payout("po_t", "paid", 150)
        };
        let list = [
            payout("po_c", "pending", 300),
            payout("po_b", "paid", 200),
            payout("po_old", "paid", 50),
            payout("po_a", "failed", 200),
            manual,
            unknown_auto,
            odd,
            no_time,
        ];
        let ids: Vec<&str> = in_order(&list, 100).iter().map(|(p, _)| p.id).collect();
        assert_eq!(ids, ["po_a", "po_b", "po_c"]);
    }

    #[test]
    fn a_payout_carries_the_money_only_if_a_transaction_names_it() {
        let found = carried("py_1", [Some("ch_9"), None, Some("py_1")], Some(true));
        assert_eq!(found, Carried::Found);
        assert_eq!(
            carried("py_1", [Some("py_2")], Some(false)),
            Carried::NotHere
        );
        assert_eq!(
            carried("py_1", [Some("py_2")], Some(true)),
            Carried::Unclear
        );
        assert_eq!(carried("py_1", [], None), Carried::Unclear);
        // A prefix, or nothing, isn't a match.
        assert_eq!(
            carried("py_1", [Some("py_10"), None], Some(false)),
            Carried::NotHere
        );
    }

    #[test]
    fn a_failed_or_canceled_payout_sends_the_search_on() {
        assert_eq!(
            after_found(PayoutState::Failed),
            Next::Returned(PayoutState::Failed)
        );
        assert_eq!(
            after_found(PayoutState::Canceled),
            Next::Returned(PayoutState::Canceled)
        );
        for s in [
            PayoutState::Pending,
            PayoutState::InTransit,
            PayoutState::Paid,
        ] {
            assert_eq!(after_found(s), Next::Settled(s));
        }
    }

    #[test]
    fn only_a_transferred_record_moves_and_only_a_paid_payout_makes_it_final() {
        assert_eq!(
            observe_payout(Status::Transferred, Some(PayoutState::Paid), None, false),
            PayoutMove::PaidOut
        );
        assert_eq!(
            observe_payout(
                Status::Transferred,
                Some(PayoutState::Paid),
                Some(PayoutState::InTransit),
                false
            ),
            PayoutMove::PaidOut
        );
        assert_eq!(
            observe_payout(
                Status::Transferred,
                Some(PayoutState::InTransit),
                Some(PayoutState::Pending),
                false
            ),
            PayoutMove::Seen(PayoutState::InTransit)
        );
        assert_eq!(
            observe_payout(Status::Transferred, Some(PayoutState::Failed), None, false),
            PayoutMove::Seen(PayoutState::Failed)
        );
        // The same state again, or nothing found, changes nothing.
        assert_eq!(
            observe_payout(
                Status::Transferred,
                Some(PayoutState::Pending),
                Some(PayoutState::Pending),
                false
            ),
            PayoutMove::Stay
        );
        assert_eq!(
            observe_payout(Status::Transferred, None, Some(PayoutState::Failed), false),
            PayoutMove::Stay
        );
        // An open dispute keeps a paid payout from making the record final; it's recorded, then moves once the dispute closes.
        assert_eq!(
            observe_payout(Status::Transferred, Some(PayoutState::Paid), None, true),
            PayoutMove::Seen(PayoutState::Paid)
        );
        assert_eq!(
            observe_payout(
                Status::Transferred,
                Some(PayoutState::Paid),
                Some(PayoutState::Paid),
                true
            ),
            PayoutMove::Stay
        );
        assert_eq!(
            observe_payout(
                Status::Transferred,
                Some(PayoutState::Paid),
                Some(PayoutState::Paid),
                false
            ),
            PayoutMove::PaidOut
        );
        // Every other state is left alone, a final one included: a late read never moves a record backwards.
        for status in Status::ALL {
            if status != Status::Transferred {
                assert_eq!(
                    observe_payout(status, Some(PayoutState::Paid), None, false),
                    PayoutMove::Stay,
                    "{status:?}"
                );
            }
        }
    }
}
