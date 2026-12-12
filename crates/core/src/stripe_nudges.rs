//! A verified Stripe delivery, as a nudge (issue 846, docs/spec/PAID-TASKS.md section 3.2; slice P3). No I/O.
//!
//! A nudge says only that something about a Stripe object Podster made may have changed. It never says what: the room
//! marks its payment record as due a read, and only Podster's own read of Stripe, with its own key, moves anything. So a
//! nudge that comes twice, late, or before an earlier one does no more than mark the same record due again, and every
//! order of the same nudges ends in the same state. This module holds the shape of a nudge, the event types a room acts
//! on, and when a record is due a read and when a read settles it.

/// The longest Stripe ID taken, as the contract's patterns allow.
pub const MAX_STRIPE_ID_BYTES: usize = 255;
/// A read that failed is tried again this long after it started. The record stays due until a read settles it.
pub const READ_RETRY_MS: i64 = 5 * 60 * 1000;
/// The most records one alarm reads, so a burst of nudges can't hold up the rest of the room's alarm.
pub const MAX_READS_PER_PASS: usize = 5;

/// The event types a room acts on: those of the objects Podster makes or reads for a task's payment (section 3.2's two
/// event destinations). Any other type is dropped. A type only says to read again, never what happened.
pub const EVENT_TYPES: &[&str] = &[
    "checkout.session.completed",
    "checkout.session.expired",
    // An ACH Direct Debit's outcome after Checkout completed (ruling 43, slice P5): it settles days later, or fails.
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "payment_intent.processing",
    "payment_intent.succeeded",
    "payment_intent.payment_failed",
    "payment_intent.canceled",
    "charge.succeeded",
    "charge.refunded",
    "charge.refund.updated",
    "charge.dispute.created",
    "charge.dispute.updated",
    "charge.dispute.closed",
    "refund.created",
    "refund.updated",
    "refund.failed",
    "transfer.created",
    "transfer.updated",
    "transfer.reversed",
    "account.updated",
    "payout.paid",
    "payout.failed",
    "payout.canceled",
    "payout.updated",
];

/// Whether a room acts on this event type.
pub fn acts_on(event_type: &str) -> bool {
    EVENT_TYPES.contains(&event_type)
}

/// What the gateway passes on: IDs and the event's type, nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Nudge {
    pub event_id: String,
    pub event_type: String,
    pub object_id: String,
    pub account_id: Option<String>,
}

/// `<prefix>_<rest>`: a prefix of `min..=max` lower-case letters, then letters, digits and `_`, at most
/// [`MAX_STRIPE_ID_BYTES`] in all.
fn is_id(value: &str, prefix: Option<&str>, min: usize, max: usize) -> bool {
    if value.len() > MAX_STRIPE_ID_BYTES {
        return false;
    }
    let Some((head, rest)) = value.split_once('_') else {
        return false;
    };
    let head_ok = match prefix {
        Some(p) => head == p,
        None => (min..=max).contains(&head.len()) && head.bytes().all(|b| b.is_ascii_lowercase()),
    };
    head_ok && !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Whether this is a Stripe object ID as the contract's `object_id` takes one, such as `cs_test_…`, `pi_…` or `acct_…`.
pub fn is_object_id(value: &str) -> bool {
    is_id(value, None, 2, 8)
}

/// Whether this is a connected account's ID.
pub fn is_account_id(value: &str) -> bool {
    is_id(value, Some("acct"), 0, 0)
}

/// Whether this is an event ID.
pub fn is_event_id(value: &str) -> bool {
    is_id(value, Some("evt"), 0, 0)
}

/// An event type as the contract writes one: two to four dot-separated parts of lower-case letters and `_`.
pub fn is_event_type(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    (2..=4).contains(&parts.len())
        && parts.iter().all(|p| {
            (1..=64).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        })
}

/// Whether every field has the contract's shape.
pub fn is_well_formed(nudge: &Nudge) -> bool {
    is_event_id(&nudge.event_id)
        && is_event_type(&nudge.event_type)
        && is_object_id(&nudge.object_id)
        && nudge.account_id.as_deref().is_none_or(is_account_id)
}

/// What a room did with a nudge. Logged, never answered: every nudge past the assertion gets the same answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The record is due a read.
    MarkedDue,
    /// No payment record here names that object.
    NoRecord,
    /// A type the room doesn't act on.
    EventNotUsed,
    /// The object is a round's own, but the round's upkeep reads nothing from Stripe now (issue 919, slice R6), or the
    /// key isn't a test key: nothing was marked.
    NothingToRead,
}

impl Outcome {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            Outcome::MarkedDue => "marked_due",
            Outcome::NoRecord => "no_record",
            Outcome::EventNotUsed => "event_not_used",
            Outcome::NothingToRead => "nothing_to_read",
        }
    }
}

/// When a record is due a read after a nudge at `now`. A nudge always changes the due time, by a millisecond at least, and
/// never brings it earlier: a read remembers the due time it found, and settles the record only if it's unchanged, so a
/// nudge that comes while a read is under way, even in the same millisecond, keeps the record due.
pub fn due_after_nudge(due: Option<i64>, now: i64) -> i64 {
    due.map_or(now, |d| d.saturating_add(1).max(now))
}

/// Whether a good read settles the record: only if its due time is still the one the read found.
pub fn read_settles(current: Option<i64>, seen: i64) -> bool {
    current == Some(seen)
}

/// The due time after a read that failed, or that found something other than the object asked for: `started` plus
/// [`READ_RETRY_MS`], unless a nudge changed the due time while it ran, which then stands.
pub fn due_after_failed_read(current: Option<i64>, seen: i64, started: i64) -> Option<i64> {
    if current == Some(seen) {
        Some(started.saturating_add(READ_RETRY_MS))
    } else {
        current
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nudge() -> Nudge {
        Nudge {
            event_id: "evt_1Abc".into(),
            event_type: "checkout.session.completed".into(),
            object_id: "cs_test_a1B2".into(),
            account_id: None,
        }
    }

    #[test]
    fn a_nudge_has_the_contracts_shape() {
        assert!(is_well_formed(&nudge()));
        let account = Nudge {
            account_id: Some("acct_1Xyz".into()),
            ..nudge()
        };
        assert!(is_well_formed(&account));
        for bad in [
            Nudge {
                event_id: "ev_1".into(),
                ..nudge()
            },
            Nudge {
                event_id: "evt_".into(),
                ..nudge()
            },
            Nudge {
                event_id: "evt_a-b".into(),
                ..nudge()
            },
            Nudge {
                event_type: "checkout".into(),
                ..nudge()
            },
            Nudge {
                event_type: "a.b.c.d.e".into(),
                ..nudge()
            },
            Nudge {
                event_type: "Checkout.session".into(),
                ..nudge()
            },
            Nudge {
                object_id: "c_1".into(),
                ..nudge()
            },
            Nudge {
                object_id: "cs_test/../x".into(),
                ..nudge()
            },
            Nudge {
                object_id: format!("cs_{}", "a".repeat(260)),
                ..nudge()
            },
            Nudge {
                object_id: "https://x".into(),
                ..nudge()
            },
            Nudge {
                account_id: Some("acc_1".into()),
                ..nudge()
            },
            Nudge {
                account_id: Some("acct_".into()),
                ..nudge()
            },
        ] {
            assert!(!is_well_formed(&bad), "{bad:?}");
        }
    }

    #[test]
    fn only_the_payment_types_are_acted_on() {
        assert!(acts_on("payment_intent.succeeded"));
        assert!(acts_on("account.updated"));
        assert!(!acts_on("customer.created"));
        assert!(!acts_on("payment_intent"));
        assert!(EVENT_TYPES.iter().all(|t| is_event_type(t)));
    }

    #[test]
    fn a_nudge_during_a_read_keeps_the_record_due() {
        // A read finds the record due at 100. A nudge in the same millisecond still changes the due time, so the read
        // doesn't settle it.
        let seen = due_after_nudge(None, 100);
        assert_eq!(seen, 100);
        let nudged = due_after_nudge(Some(seen), 100);
        assert_eq!(nudged, 101);
        assert!(!read_settles(Some(nudged), seen));
        assert!(read_settles(Some(seen), seen));
        assert!(!read_settles(None, seen));
        // A nudge never brings a due time earlier.
        assert_eq!(due_after_nudge(Some(200), 150), 201);
        assert_eq!(due_after_nudge(Some(90), 150), 150);
    }

    #[test]
    fn the_same_nudges_in_any_order_end_the_same() {
        // Whatever order and however many, the record ends due, and one read that saw the latest due time settles it.
        let times = [10, 30, 20, 30, 10];
        for order in [times.to_vec(), times.iter().rev().copied().collect()] {
            let due = order.iter().fold(None, |d, t| Some(due_after_nudge(d, *t)));
            let seen = due.unwrap_or_default();
            assert!(read_settles(due, seen));
        }
    }

    #[test]
    fn a_failed_read_waits_unless_a_nudge_came_while_it_ran() {
        assert_eq!(
            due_after_failed_read(Some(99), 99, 100),
            Some(100 + READ_RETRY_MS)
        );
        assert_eq!(due_after_failed_read(Some(150), 99, 100), Some(150));
        assert_eq!(due_after_failed_read(None, 99, 100), None);
    }

    #[test]
    fn outcomes_are_fixed_codes() {
        for (o, c) in [
            (Outcome::MarkedDue, "marked_due"),
            (Outcome::NoRecord, "no_record"),
            (Outcome::EventNotUsed, "event_not_used"),
            (Outcome::NothingToRead, "nothing_to_read"),
        ] {
            assert_eq!(o.code(), c);
        }
    }
}
