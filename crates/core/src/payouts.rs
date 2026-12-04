//! A person's payout standing (issue 846, docs/spec/PAID-TASKS.md sections 2.1 and 4.2; slice P4). No I/O.
//!
//! - **Readiness** is derived only from Podster's own read of the person's Stripe account, never from the browser coming
//!   back from Stripe: the `transfers` capability is `active`, nothing is currently due or past due, nothing disables the
//!   account, and it's a United States account (the owner's answer to question 5). `restricted` is an account that was
//!   ready once and isn't now; one that never was is `pending`. A field that's missing or of another shape counts as not
//!   ready, so a read Podster can't make sense of never makes anyone payable.
//! - **A payee is ready** only with both an operator's `payouts_approved` and a `ready` account.
//! - **Reads** follow the nudge rules of [`crate::stripe_nudges`]; a read that keeps failing gives up after
//!   [`MAX_FAILED_READS`] tries, until the next nudge or the person's own read of their standing starts it again, so a
//!   broken account can't be retried every five minutes for ever.
//! - **Flags** are an operator's, with a reason code from a closed list, never free text.

/// The only country a payee's account may be in (question 5).
pub const COUNTRY: &str = "US";
/// Failed reads in a row after which the account stops being due, until a nudge or the person's read.
pub const MAX_FAILED_READS: i64 = 12;
/// The person's own read of their standing re-reads an account that isn't ready at most this often.
pub const STANDING_REFRESH_MS: i64 = 15_000;

/// A payout account's state, as the person and the contract's `PayoutStanding.readiness` name it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Readiness {
    /// No account yet.
    None,
    /// Stripe still needs something, and the account was never ready.
    Pending,
    /// Payable, as Podster last read it.
    Ready,
    /// It was ready, and isn't now.
    Restricted,
}

impl Readiness {
    pub const ALL: [Readiness; 4] = [
        Readiness::None,
        Readiness::Pending,
        Readiness::Ready,
        Readiness::Restricted,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Readiness::None => "none",
            Readiness::Pending => "pending",
            Readiness::Ready => "ready",
            Readiness::Restricted => "restricted",
        }
    }

    pub fn from_name(name: &str) -> Option<Readiness> {
        Readiness::ALL.into_iter().find(|r| r.name() == name)
    }
}

/// What one read of a Stripe account says, as the caller took it out of Stripe's JSON. `None` for a list means the field
/// was missing or wasn't a list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AccountFacts<'a> {
    pub country: Option<&'a str>,
    /// `capabilities.transfers`: `active`, `inactive` or `pending`.
    pub transfers: Option<&'a str>,
    /// How many entries `requirements.currently_due` holds.
    pub currently_due: Option<usize>,
    /// How many entries `requirements.past_due` holds.
    pub past_due: Option<usize>,
    /// Whether `requirements.disabled_reason` is set. `None` when the field couldn't be read.
    pub disabled: Option<bool>,
}

/// Whether the account, as read, can be paid.
pub fn account_ready(facts: &AccountFacts<'_>) -> bool {
    facts.country == Some(COUNTRY)
        && facts.transfers == Some("active")
        && facts.currently_due == Some(0)
        && facts.past_due == Some(0)
        && facts.disabled == Some(false)
}

/// The readiness a read gives, knowing whether the account was ever ready.
pub fn readiness(facts: &AccountFacts<'_>, was_ever_ready: bool) -> Readiness {
    readiness_of(account_ready(facts), was_ever_ready)
}

/// The readiness of an account that is or isn't ready now, knowing whether it ever was.
pub fn readiness_of(ready_now: bool, was_ever_ready: bool) -> Readiness {
    if ready_now {
        Readiness::Ready
    } else if was_ever_ready {
        Readiness::Restricted
    } else {
        Readiness::Pending
    }
}

/// Whether a person may be a paid task's payee now: approved by an operator, and ready by Podster's last read.
pub fn payee_ready(payouts_approved: bool, readiness: Readiness) -> bool {
    payouts_approved && readiness == Readiness::Ready
}

/// Whether a read that began as number `seq` may be applied, when the newest applied so far is `applied`. A read that
/// began earlier than one already applied is older news, so two reads finishing out of order end in the later one.
pub fn read_applies(seq: i64, applied: i64) -> bool {
    seq > applied
}

/// Whether a good read settles the account: only if the due time is still exactly the one the read found. A read that
/// began with none (the person's own read of their standing) settles none, and one that found a due time settles it only
/// if no nudge changed it meanwhile. A nudge that came while any read ran keeps the account due.
pub fn read_settles_seen(current: Option<i64>, seen: Option<i64>) -> bool {
    current == seen
}

/// The due time after a failed read, and whether the account stops being due. `failures` counts this failure too.
pub fn due_after_failure(
    current: Option<i64>,
    seen: i64,
    started: i64,
    failures: i64,
) -> Option<i64> {
    if failures >= MAX_FAILED_READS && current == Some(seen) {
        return None;
    }
    crate::stripe_nudges::due_after_failed_read(current, seen, started)
}

/// Whether the person's own read of their standing should read the account again first: it has one, it isn't ready,
/// and it wasn't read in the last [`STANDING_REFRESH_MS`]. This is how coming back from Stripe's onboarding is seen.
pub fn standing_reads_again(
    has_account: bool,
    readiness: Readiness,
    last_read_at: Option<i64>,
    now: i64,
) -> bool {
    has_account
        && readiness != Readiness::Ready
        && last_read_at.is_none_or(|at| now.saturating_sub(at) >= STANDING_REFRESH_MS)
}

/// Why an operator set or cleared a flag: the contract's `OperatorPaidTasksFlag.reason`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlagReason {
    PilotInvite,
    Reviewed,
    Requested,
    FraudSuspected,
    Dispute,
    PilotEnded,
    Other,
}

impl FlagReason {
    pub const ALL: [FlagReason; 7] = [
        FlagReason::PilotInvite,
        FlagReason::Reviewed,
        FlagReason::Requested,
        FlagReason::FraudSuspected,
        FlagReason::Dispute,
        FlagReason::PilotEnded,
        FlagReason::Other,
    ];

    pub fn name(self) -> &'static str {
        match self {
            FlagReason::PilotInvite => "pilot_invite",
            FlagReason::Reviewed => "reviewed",
            FlagReason::Requested => "requested",
            FlagReason::FraudSuspected => "fraud_suspected",
            FlagReason::Dispute => "dispute",
            FlagReason::PilotEnded => "pilot_ended",
            FlagReason::Other => "other",
        }
    }

    pub fn from_name(name: &str) -> Option<FlagReason> {
        FlagReason::ALL.into_iter().find(|r| r.name() == name)
    }
}

/// The two flags an operator sets on a person.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flag {
    /// `payouts_approved`: may set up payouts and be a payee.
    Payouts,
    /// `paid_tasks_payer`: may fund tasks.
    Payer,
}

impl Flag {
    /// The path segment that names it: `/v1/operator/people/{person}/payouts` or `/payer`.
    pub fn from_segment(segment: &str) -> Option<Flag> {
        match segment {
            "payouts" => Some(Flag::Payouts),
            "payer" => Some(Flag::Payer),
            _ => None,
        }
    }

    /// The ID-only event an operator's change writes.
    pub fn event(self, approved: bool) -> &'static str {
        match (self, approved) {
            (Flag::Payouts, true) => "payouts.approved",
            (Flag::Payouts, false) => "payouts.revoked",
            (Flag::Payer, true) => "paid_tasks_payer.set",
            (Flag::Payer, false) => "paid_tasks_payer.cleared",
        }
    }
}

/// An operator's change, read from the body `{ approved, reason }` and nothing else.
pub fn parse_flag_change(
    approved: Option<bool>,
    reason: Option<&str>,
) -> Option<(bool, FlagReason)> {
    Some((approved?, FlagReason::from_name(reason?)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready() -> AccountFacts<'static> {
        AccountFacts {
            country: Some("US"),
            transfers: Some("active"),
            currently_due: Some(0),
            past_due: Some(0),
            disabled: Some(false),
        }
    }

    #[test]
    fn ready_needs_every_fact() {
        assert!(account_ready(&ready()));
        for bad in [
            AccountFacts {
                country: Some("GB"),
                ..ready()
            },
            AccountFacts {
                country: None,
                ..ready()
            },
            AccountFacts {
                transfers: Some("pending"),
                ..ready()
            },
            AccountFacts {
                transfers: Some("inactive"),
                ..ready()
            },
            AccountFacts {
                transfers: None,
                ..ready()
            },
            AccountFacts {
                currently_due: Some(1),
                ..ready()
            },
            AccountFacts {
                currently_due: None,
                ..ready()
            },
            AccountFacts {
                past_due: Some(2),
                ..ready()
            },
            AccountFacts {
                past_due: None,
                ..ready()
            },
            AccountFacts {
                disabled: Some(true),
                ..ready()
            },
            AccountFacts {
                disabled: None,
                ..ready()
            },
            AccountFacts::default(),
        ] {
            assert!(
                !account_ready(&bad),
                "an account missing a fact read as ready"
            );
        }
    }

    #[test]
    fn restricted_only_after_ready() {
        let due = AccountFacts {
            currently_due: Some(1),
            ..ready()
        };
        assert_eq!(readiness(&ready(), false), Readiness::Ready);
        assert_eq!(readiness(&ready(), true), Readiness::Ready);
        assert_eq!(readiness(&due, false), Readiness::Pending);
        assert_eq!(readiness(&due, true), Readiness::Restricted);
    }

    #[test]
    fn a_payee_needs_approval_and_readiness() {
        assert!(payee_ready(true, Readiness::Ready));
        for r in [Readiness::None, Readiness::Pending, Readiness::Restricted] {
            assert!(!payee_ready(true, r));
        }
        for r in Readiness::ALL {
            assert!(!payee_ready(false, r));
        }
    }

    #[test]
    fn names_round_trip() {
        for r in Readiness::ALL {
            assert_eq!(Readiness::from_name(r.name()), Some(r));
        }
        assert_eq!(Readiness::from_name("Ready"), None);
        for r in FlagReason::ALL {
            assert_eq!(FlagReason::from_name(r.name()), Some(r));
        }
        assert_eq!(FlagReason::from_name("because"), None);
    }

    #[test]
    fn a_later_read_wins() {
        assert!(read_applies(2, 1));
        assert!(!read_applies(1, 2));
        assert!(!read_applies(2, 2));
    }

    #[test]
    fn a_nudge_during_any_read_keeps_the_account_due() {
        assert!(read_settles_seen(None, None));
        assert!(read_settles_seen(Some(5), Some(5)));
        // The person's read began with nothing due, and a nudge came while it ran.
        assert!(!read_settles_seen(Some(7), None));
        assert!(!read_settles_seen(Some(6), Some(5)));
        assert!(!read_settles_seen(None, Some(5)));
    }

    #[test]
    fn failed_reads_give_up() {
        let r = crate::stripe_nudges::READ_RETRY_MS;
        assert_eq!(due_after_failure(Some(5), 5, 10, 1), Some(10 + r));
        assert_eq!(
            due_after_failure(Some(5), 5, 10, MAX_FAILED_READS - 1),
            Some(10 + r)
        );
        assert_eq!(due_after_failure(Some(5), 5, 10, MAX_FAILED_READS), None);
        // A nudge that came while the read ran keeps the account due, however many failed.
        assert_eq!(due_after_failure(Some(6), 5, 10, MAX_FAILED_READS), Some(6));
    }

    #[test]
    fn the_standing_reads_again_only_when_useful() {
        assert!(standing_reads_again(true, Readiness::Pending, None, 100));
        assert!(standing_reads_again(
            true,
            Readiness::Restricted,
            Some(0),
            STANDING_REFRESH_MS
        ));
        assert!(!standing_reads_again(
            true,
            Readiness::Pending,
            Some(1),
            STANDING_REFRESH_MS
        ));
        assert!(!standing_reads_again(true, Readiness::Ready, None, 100));
        assert!(!standing_reads_again(false, Readiness::None, None, 100));
    }

    #[test]
    fn flags_and_changes() {
        assert_eq!(Flag::from_segment("payouts"), Some(Flag::Payouts));
        assert_eq!(Flag::from_segment("payer"), Some(Flag::Payer));
        assert_eq!(Flag::from_segment("Payer"), None);
        assert_eq!(Flag::Payouts.event(false), "payouts.revoked");
        assert_eq!(Flag::Payer.event(true), "paid_tasks_payer.set");
        assert_eq!(
            parse_flag_change(Some(true), Some("pilot_invite")),
            Some((true, FlagReason::PilotInvite))
        );
        assert_eq!(parse_flag_change(None, Some("other")), None);
        assert_eq!(parse_flag_change(Some(false), Some("free text")), None);
        assert_eq!(parse_flag_change(Some(false), None), None);
    }
}
