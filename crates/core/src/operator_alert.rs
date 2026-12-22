//! Emailing operators when a finding appears (docs/spec/OPERATOR-ALERTS.md, architect ruling 123): what to queue, and
//! what an email may show. Pure: the `Moderation` object reads its record and the alert state, asks here, and writes what
//! this answers in the same transaction. The gateway only sends what the API already rendered.
//!
//! Each `(code, subject)` costs at most one `Appeared`, one `Reminder` and one `Cleared` a day:
//!
//! 1. **Appears.** Tier A is queued at once, tier B for the hourly digest (the gateway claims tier B only on its hourly
//!    run). A key seen while the record was being seeded is recorded silently instead ([`seed`]).
//! 2. **Reminder.** Tier A only, at most once in 24 hours, and only while the finding was seen again since the last email
//!    and within the last 24 hours. A finding that went quiet gets none.
//! 3. **Clears.** A key whose row has been gone for an hour is closed, whichever path removed the row. Tier A sends
//!    `Cleared` (saying so when the row was only pruned after 7 days unseen), at most once in 24 hours. Tier B sends
//!    nothing: the digest just stops listing it.
//! 4. **Flaps.** A closed key that comes back within 24 hours of its last `Appeared` sends nothing; it counts a flap, and
//!    the next reminder carries the count.
use sha2::{Digest, Sha256};

pub const MINUTE_MS: i64 = 60 * 1000;
pub const HOUR_MS: i64 = 60 * MINUTE_MS;
pub const DAY_MS: i64 = 24 * HOUR_MS;
/// At most one reminder, and one clear, in this long; and a key back within this long of its `Appeared` is a flap.
pub const REMINDER_MS: i64 = DAY_MS;
/// A key whose row has been gone this long is closed (12 passes of the 5-minute reconcile).
pub const CLEAR_AFTER_MS: i64 = HOUR_MS;
/// The record prunes a row not seen for this long; a key closed after it says so.
pub const PRUNED_AFTER_MS: i64 = 7 * DAY_MS;
/// Outbox rows kept at once. Past it a new one isn't queued and the overflow row counts it.
pub const OUTBOX_MAX: i64 = 500;
/// An outbox row not delivered in this long is dropped, and counted on the overflow row.
pub const OUTBOX_KEPT_MS: i64 = 7 * DAY_MS;
/// Rows the gateway takes in one claim, and how long they're its own before another run may take them.
pub const CLAIM_BATCH: i64 = 50;
pub const LEASE_MS: i64 = 10 * MINUTE_MS;
/// Sweeps further apart than this (the switch was off, or nothing ran): rows the alert state doesn't know yet are seeded
/// silently and counted in one summary, never sent one by one.
pub const SWEEP_GAP_MS: i64 = HOUR_MS;
/// Failed runs in a row, as the gateway's acks report them, before operators' record is told that email is failing.
pub const FAILED_RUNS_TOLD: i64 = 12;

/// The finding that says email to operators is failing. Pulled only: email is what failed.
pub const FAILING: &str = "operator_alerts_failing";
/// Its one subject.
pub const FAILING_SUBJECT: &str = "EMAIL";
/// Failed sends of one row to one operator before that operator's share of it is given up (ruling 123's addendum), so one
/// operator whose sends keep failing never holds a row, or the queue, for everyone else.
pub const GIVE_UP_TRIES: i64 = 6;
/// The `detail` of `operator_alerts_failing` when an operator's share of a row was given up.
pub const GAVE_UP: &str = "operator_gave_up";

/// Whether an operator's share of a row is given up after this many failed sends to them.
pub fn give_up(failed_sends: i64) -> bool {
    failed_sends >= GIVE_UP_TRIES
}

/// Whether a run's ack resets the failing count and takes `operator_alerts_failing` away: only when it reports no failure,
/// no failed send whatever `failure` says, and actually emailed someone. An operator marked done for having no verified
/// address is no send, and the API caps `sent` at the operators whose rows the ack settled.
pub fn resets_failing(failure: Option<Failure>, sent: i64, any_failed: bool) -> bool {
    failure.is_none() && !any_failed && sent > 0
}

/// The outbox row that counts what was dropped, by the overflow cap or the 7-day drop.
pub const OVERFLOW: &str = "alerts_overflow";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tier {
    /// Emailed at once.
    A,
    /// In the hourly digest.
    B,
}

impl Tier {
    pub fn name(self) -> &'static str {
        match self {
            Tier::A => "a",
            Tier::B => "b",
        }
    }

    pub fn from_name(name: &str) -> Option<Tier> {
        match name {
            "a" => Some(Tier::A),
            "b" => Some(Tier::B),
            _ => None,
        }
    }
}

/// Every code a finding can be recorded with, as OPERATOR-ALERTS.md's inventory has them, each with its tier, or `None`
/// for one that stays pulled only. A code missing here is never emailed: a new finding is silent until someone tiers it.
pub const CODES: &[(&str, Option<Tier>)] = &[
    // The Worker version check (WORKER-VERSION-RECONCILE.md, ruling 121).
    ("worker_version_differs", Some(Tier::A)),
    ("worker_version_unread", Some(Tier::B)),
    ("stop_key_differs", Some(Tier::A)),
    ("stop_key_without_stop", Some(Tier::A)),
    ("script_binding_foreign", Some(Tier::A)),
    ("script_binding_held", Some(Tier::A)),
    ("release_branch_unexpected", Some(Tier::A)),
    ("release_setting_undecided", Some(Tier::A)),
    ("stripe_dispute_unrouted", Some(Tier::A)),
    ("repo_unpublish_held", Some(Tier::A)),
    ("findings_full", Some(Tier::A)),
    ("failures_full", Some(Tier::B)),
    ("repo_unpublish_stalled", Some(Tier::B)),
    ("installation_unconfirmed", Some(Tier::B)),
    // F-6's backfill that keeps failing (ruling 130, question 3; AGENT-TOKEN-RULESETS.md section 3).
    ("branch_rules_backfill_failing", Some(Tier::B)),
    ("script_delete_failing", Some(Tier::B)),
    ("store_delete_failing", Some(Tier::B)),
    ("service_delete_failing", Some(Tier::B)),
    ("release_bookkeeping_failing", Some(Tier::B)),
    ("storage_cap_unread", Some(Tier::B)),
    ("storage_key_orphan", Some(Tier::B)),
    ("app_label_taken", Some(Tier::B)),
    ("host_refused", Some(Tier::B)),
    ("hostname_notice_unanswered", Some(Tier::B)),
    ("custom_hostname_list_too_long", Some(Tier::B)),
    ("release_switch_notice_unanswered", Some(Tier::B)),
    ("release_switch_notice_misdirected", Some(Tier::B)),
    ("entry_keeps_failing", Some(Tier::B)),
    ("script_keeps_failing", Some(Tier::B)),
    ("script_bindings_keep_unread", Some(Tier::B)),
    ("store_orphan", Some(Tier::B)),
    ("store_made_gone", Some(Tier::B)),
    ("store_walk_unwhole", Some(Tier::B)),
    ("store_list_unread", Some(Tier::B)),
    ("entry_without_room", Some(Tier::B)),
    ("script_without_room", Some(Tier::B)),
    ("custom_entry_without_claim", Some(Tier::B)),
    ("script_delete_queued", None),
    ("store_id_settled", None),
    ("store_name_reappeared", None),
    ("entry_foreign_name", None),
    ("script_foreign_name", None),
    ("entry_unreadable", None),
    ("entry_reads_failing", None),
    ("script_list_incomplete", None),
    ("script_bindings_unread", None),
    ("preview_script_list_incomplete", None),
    ("demo_script_list_incomplete", None),
    (FAILING, None),
];

/// The tier of a finding's code. Unknown codes are `None`, pulled only.
pub fn tier(code: &str) -> Option<Tier> {
    CODES
        .iter()
        .find(|(known, _)| *known == code)
        .and_then(|(_, tier)| *tier)
}

/// The codes that are emailed at all, for the sweep's read.
pub fn tiered_codes() -> impl Iterator<Item = &'static str> {
    CODES
        .iter()
        .filter(|(_, tier)| tier.is_some())
        .map(|(code, _)| *code)
}

/// What the alert state keeps for one `(code, subject)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AlertState {
    /// When its last `Appeared` was queued, or when it was seeded silently.
    pub appeared_at: i64,
    /// When its last email (an `Appeared`, a `Reminder`, or the seed's summary) was queued.
    pub last_sent_at: i64,
    /// The finding's `last_seen_at`, as last read.
    pub last_seen_at: i64,
    /// When a sweep first found its row gone, while it's still open.
    pub gone_since: Option<i64>,
    /// When it was closed: its row gone for [`CLEAR_AFTER_MS`]. `None` while open.
    pub closed_at: Option<i64>,
    /// When its last `Cleared` was queued.
    pub cleared_sent_at: Option<i64>,
    /// How often it came back within a day of its `Appeared`.
    pub flaps: i64,
}

/// What to queue for a key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Send {
    Appeared,
    /// Carries the key's flap count.
    Reminder,
    /// `pruned`: the row was only pruned after 7 days unseen.
    Cleared {
        pruned: bool,
    },
}

impl Send {
    pub fn kind(self) -> &'static str {
        match self {
            Send::Appeared => "appeared",
            Send::Reminder => "reminder",
            Send::Cleared { .. } => "cleared",
        }
    }

    /// The fixed `detail` the email shows for it, if it has its own.
    pub fn detail(self) -> Option<&'static str> {
        match self {
            Send::Cleared { pruned: true } => Some("not_seen_7_days"),
            _ => None,
        }
    }
}

/// A key seen while the record is seeded: known from now, with nothing sent for it alone.
pub fn seed(last_seen_at: i64, now: i64) -> AlertState {
    AlertState {
        appeared_at: now,
        last_sent_at: now,
        last_seen_at,
        gone_since: None,
        closed_at: None,
        cleared_sent_at: None,
        flaps: 0,
    }
}

/// A finding was recorded, or a sweep found a row: the key's next state, and what to queue.
pub fn on_seen(
    state: Option<&AlertState>,
    last_seen_at: i64,
    now: i64,
) -> (AlertState, Option<Send>) {
    match state {
        None => (
            AlertState {
                appeared_at: now,
                last_sent_at: now,
                last_seen_at,
                gone_since: None,
                closed_at: None,
                cleared_sent_at: None,
                flaps: 0,
            },
            Some(Send::Appeared),
        ),
        Some(open) if open.closed_at.is_none() => (
            AlertState {
                last_seen_at: last_seen_at.max(open.last_seen_at),
                gone_since: None,
                ..*open
            },
            None,
        ),
        Some(closed) if now - closed.appeared_at < REMINDER_MS => (
            AlertState {
                last_seen_at,
                gone_since: None,
                closed_at: None,
                flaps: closed.flaps.saturating_add(1),
                ..*closed
            },
            None,
        ),
        Some(closed) => (
            AlertState {
                appeared_at: now,
                last_sent_at: now,
                last_seen_at,
                gone_since: None,
                closed_at: None,
                cleared_sent_at: closed.cleared_sent_at,
                flaps: 0,
            },
            Some(Send::Appeared),
        ),
    }
}

/// A sweep read the key against the record: `last_seen_at` is its row's, or `None` when the row is gone.
pub fn on_sweep(
    tier: Tier,
    state: &AlertState,
    last_seen_at: Option<i64>,
    now: i64,
) -> (AlertState, Option<Send>) {
    match last_seen_at {
        Some(seen) if state.closed_at.is_some() => on_seen(Some(state), seen, now),
        Some(seen) => {
            let next = AlertState {
                last_seen_at: seen.max(state.last_seen_at),
                gone_since: None,
                ..*state
            };
            let due = tier == Tier::A
                && now - state.last_sent_at >= REMINDER_MS
                && next.last_seen_at > state.last_sent_at
                && next.last_seen_at >= now - REMINDER_MS;
            if due {
                (
                    AlertState {
                        last_sent_at: now,
                        ..next
                    },
                    Some(Send::Reminder),
                )
            } else {
                (next, None)
            }
        }
        None if state.closed_at.is_some() => (*state, None),
        None => match state.gone_since {
            None => (
                AlertState {
                    gone_since: Some(now),
                    ..*state
                },
                None,
            ),
            Some(gone) if now - gone >= CLEAR_AFTER_MS => {
                let send = tier == Tier::A
                    && state
                        .cleared_sent_at
                        .is_none_or(|sent| now - sent >= REMINDER_MS);
                let pruned = now - state.last_seen_at >= PRUNED_AFTER_MS;
                (
                    AlertState {
                        closed_at: Some(now),
                        cleared_sent_at: if send {
                            Some(now)
                        } else {
                            state.cleared_sent_at
                        },
                        ..*state
                    },
                    send.then_some(Send::Cleared { pruned }),
                )
            }
            Some(_) => (*state, None),
        },
    }
}

/// Whether a closed key can be forgotten: a day after it closed, its `Appeared` and its `Cleared`, nothing it decides
/// depends on it any more.
pub fn forget(state: &AlertState, now: i64) -> bool {
    let old = |at: i64| now - at >= REMINDER_MS;
    state.closed_at.is_some_and(old)
        && old(state.appeared_at)
        && state.cleared_sent_at.is_none_or(old)
}

/// Whether the record is seeded and swept recently enough that a new finding is told on its own. Otherwise the next sweep
/// seeds what it doesn't know, silently, with one summary.
pub fn fresh(seeded: bool, last_swept_at: Option<i64>, now: i64) -> bool {
    seeded && last_swept_at.is_some_and(|at| now - at <= SWEEP_GAP_MS)
}

/// Fixed names a finding's subject may be, shown as they are: settings, binding and object names, the record's own
/// codes, and the shared rest's `other`.
const FIXED_SUBJECTS: &[&str] = &[
    "RELEASES",
    "CONTENT_STORE_TOKEN",
    "EMAIL",
    "namespace",
    "serve-entries",
    "d1",
    "provisioning_installation",
    "reconcile_failure",
    "binding_unread",
    "other",
    // The stop's own key at the provider, a fixed name.
    "_stop",
    // The Worker version check's switch and the two Workers it reads (WORKER-VERSION-RECONCILE.md), fixed names.
    crate::worker_version::SWITCH,
    crate::worker_version::CONTENT_WORKER,
    crate::worker_version::OUTBOUND_WORKER,
];

/// Prefixes of the IDs Podster makes, shown as they are: a room, an organization, a person, an agent, a Stripe dispute.
const ID_PREFIXES: &[&str] = &["ws_", "org_", "per_", "agt_", "dp_", "du_"];

/// An ID shown as it is: one of the prefixes, then letters and digits, 64 characters at most in all, the length the
/// gateway's own check of a subject allows.
fn is_id(subject: &str) -> bool {
    subject.len() <= 64
        && ID_PREFIXES.iter().any(|prefix| {
            subject.strip_prefix(prefix).is_some_and(|rest| {
                !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        })
}

/// What an email shows for a finding's subject: an ID or a fixed name as it is; anything else, a hostname, a label, a key
/// or a script's name, as `ref:` and the first 12 hex characters of its SHA-256, which an operator matches against
/// `listTakedownFindings` (ruling 123, Q3).
pub fn shown_subject(subject: &str) -> String {
    let known_code = CODES.iter().any(|(code, _)| *code == subject);
    if FIXED_SUBJECTS.contains(&subject) || known_code || is_id(subject) {
        return subject.to_owned();
    }
    let digest = Sha256::digest(subject.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("ref:{}", &hex[..12])
}

/// What an email shows for a finding's detail: only `[A-Za-z0-9_-]{1,64}`, so a code, a count or an ID; anything else is
/// left out.
pub fn shown_detail(detail: &str) -> Option<&str> {
    ((1..=64).contains(&detail.len())
        && detail
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    .then_some(detail)
}

/// Why a run sent nothing, as the gateway's ack says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The provider refused the send.
    Refused,
    /// The provider couldn't be reached, or the send threw without a code.
    Unavailable,
    /// No operator has a verified address, or none is configured.
    NoRecipients,
    /// The gateway has no sender address configured (ruling 123, Q2).
    NoSender,
    /// The gateway's claim failed, so the run could send nothing (ruling 123's addendum).
    ClaimFailed,
}

impl Failure {
    pub fn from_name(name: &str) -> Option<Failure> {
        match name {
            "refused" => Some(Failure::Refused),
            "unavailable" => Some(Failure::Unavailable),
            "no_recipients" => Some(Failure::NoRecipients),
            "no_sender" => Some(Failure::NoSender),
            "claim_failed" => Some(Failure::ClaimFailed),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Failure::Refused => "refused",
            Failure::Unavailable => "unavailable",
            Failure::NoRecipients => "no_recipients",
            Failure::NoSender => "no_sender",
            Failure::ClaimFailed => "claim_failed",
        }
    }
}

/// Whether a failed run is told to operators' record now, as `operator_alerts_failing` with the failure's name as
/// `detail`: a provider failure or a failed claim from the twelfth run in a row on; nobody to send to, or nothing to send
/// from, at once, since waiting changes nothing.
pub fn tell_failure(failure: Failure, failed_runs: i64) -> bool {
    match failure {
        Failure::Refused | Failure::Unavailable | Failure::ClaimFailed => {
            failed_runs >= FAILED_RUNS_TOLD
        }
        Failure::NoRecipients | Failure::NoSender => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_000 * DAY_MS;

    fn appeared(at: i64) -> AlertState {
        on_seen(None, at, at).0
    }

    #[test]
    fn every_tier_is_as_the_inventory_has_it() {
        assert_eq!(tier("stop_key_differs"), Some(Tier::A));
        assert_eq!(tier("findings_full"), Some(Tier::A));
        assert_eq!(tier("stripe_dispute_unrouted"), Some(Tier::A));
        assert_eq!(tier("failures_full"), Some(Tier::B));
        assert_eq!(tier("app_label_taken"), Some(Tier::B));
        assert_eq!(tier("script_delete_queued"), None);
        assert_eq!(tier("entry_reads_failing"), None);
        assert_eq!(tier(FAILING), None, "email failing is pulled only");
        assert_eq!(tier("a_code_nobody_tiered"), None);
        // One row for each code.
        let mut seen = std::collections::BTreeSet::new();
        for (code, _) in CODES {
            assert!(seen.insert(*code), "{code} twice");
        }
        let a = CODES.iter().filter(|(_, t)| *t == Some(Tier::A)).count();
        let b = CODES.iter().filter(|(_, t)| *t == Some(Tier::B)).count();
        assert_eq!((a, b), (10, 27));
        assert_eq!(tiered_codes().count(), 37);
        assert_eq!(tier("branch_rules_backfill_failing"), Some(Tier::B));
        assert_eq!(Tier::from_name("a"), Some(Tier::A));
        assert_eq!(Tier::from_name(Tier::B.name()), Some(Tier::B));
        assert_eq!(Tier::from_name("c"), None);
    }

    #[test]
    fn a_new_key_appears_and_a_seen_again_one_sends_nothing() {
        let (state, send) = on_seen(None, T0, T0);
        assert_eq!(send, Some(Send::Appeared));
        assert_eq!(
            (state.appeared_at, state.last_sent_at, state.flaps),
            (T0, T0, 0)
        );
        let (again, send) = on_seen(Some(&state), T0 + 5 * MINUTE_MS, T0 + 5 * MINUTE_MS);
        assert_eq!(send, None);
        assert_eq!(again.last_seen_at, T0 + 5 * MINUTE_MS);
        assert_eq!(again.last_sent_at, T0);
    }

    #[test]
    fn a_reminder_comes_once_a_day_and_only_while_seen() {
        let state = appeared(T0);
        // Seen again within the day: nothing before 24 hours.
        let (state, send) = on_sweep(Tier::A, &state, Some(T0 + HOUR_MS), T0 + DAY_MS - 1);
        assert_eq!(send, None);
        let (state, send) = on_sweep(Tier::A, &state, Some(T0 + 20 * HOUR_MS), T0 + DAY_MS);
        assert_eq!(send, Some(Send::Reminder));
        assert_eq!(state.last_sent_at, T0 + DAY_MS);
        // Not again the same day.
        let (state, send) = on_sweep(
            Tier::A,
            &state,
            Some(T0 + DAY_MS + HOUR_MS),
            T0 + DAY_MS + 2 * HOUR_MS,
        );
        assert_eq!(send, None);
        // A quiet day: the row is still there but wasn't seen since the reminder, so none.
        let (_, send) = on_sweep(
            Tier::A,
            &state,
            Some(T0 + DAY_MS + HOUR_MS),
            T0 + 2 * DAY_MS + 2 * HOUR_MS,
        );
        assert_eq!(send, None);
        // Seen since the last email, but not within the last day: none either.
        let quiet = appeared(T0);
        let (_, send) = on_sweep(Tier::A, &quiet, Some(T0 + HOUR_MS), T0 + 3 * DAY_MS);
        assert_eq!(send, None);
        // Tier B never reminds.
        let (_, send) = on_sweep(Tier::B, &appeared(T0), Some(T0 + 20 * HOUR_MS), T0 + DAY_MS);
        assert_eq!(send, None);
    }

    #[test]
    fn a_key_gone_an_hour_clears_once_and_says_when_it_was_pruned() {
        let state = appeared(T0);
        let (state, send) = on_sweep(Tier::A, &state, None, T0 + HOUR_MS);
        assert_eq!((state.gone_since, send), (Some(T0 + HOUR_MS), None));
        let (state, send) = on_sweep(Tier::A, &state, None, T0 + 2 * HOUR_MS - 1);
        assert_eq!(send, None);
        let (state, send) = on_sweep(Tier::A, &state, None, T0 + 2 * HOUR_MS);
        assert_eq!(send, Some(Send::Cleared { pruned: false }));
        assert_eq!(state.closed_at, Some(T0 + 2 * HOUR_MS));
        // Closed: nothing more.
        let (_, send) = on_sweep(Tier::A, &state, None, T0 + 3 * HOUR_MS);
        assert_eq!(send, None);
        // Back for a moment within the hour: still open, and the hour starts again.
        let state = appeared(T0);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + HOUR_MS);
        let (state, send) = on_sweep(
            Tier::A,
            &state,
            Some(T0 + HOUR_MS + 1),
            T0 + HOUR_MS + 5 * MINUTE_MS,
        );
        assert_eq!((state.gone_since, send), (None, None));
        // Pruned after 7 days unseen.
        let state = appeared(T0);
        let pruned_at = T0 + PRUNED_AFTER_MS;
        let (state, _) = on_sweep(Tier::A, &state, None, pruned_at);
        let (_, send) = on_sweep(Tier::A, &state, None, pruned_at + HOUR_MS);
        assert_eq!(send, Some(Send::Cleared { pruned: true }));
        assert_eq!(
            Send::Cleared { pruned: true }.detail(),
            Some("not_seen_7_days")
        );
        // Tier B closes silently.
        let state = appeared(T0);
        let (state, _) = on_sweep(Tier::B, &state, None, T0 + HOUR_MS);
        let (state, send) = on_sweep(Tier::B, &state, None, T0 + 2 * HOUR_MS);
        assert_eq!(send, None);
        assert!(state.closed_at.is_some());
    }

    #[test]
    fn a_key_back_within_a_day_is_a_flap_and_one_back_later_appears_again() {
        let state = appeared(T0);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + HOUR_MS);
        let (state, send) = on_sweep(Tier::A, &state, None, T0 + 2 * HOUR_MS);
        assert_eq!(send, Some(Send::Cleared { pruned: false }));
        // Back within 24 hours of its Appeared: nothing at once, one flap.
        let (state, send) = on_seen(Some(&state), T0 + 3 * HOUR_MS, T0 + 3 * HOUR_MS);
        assert_eq!(send, None);
        assert_eq!((state.flaps, state.closed_at), (1, None));
        // Gone again: no second Cleared that day.
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + 4 * HOUR_MS);
        let (state, send) = on_sweep(Tier::A, &state, None, T0 + 5 * HOUR_MS);
        assert_eq!(send, None);
        // Back again: two flaps, carried by the next reminder.
        let (state, _) = on_sweep(Tier::A, &state, Some(T0 + 6 * HOUR_MS), T0 + 6 * HOUR_MS);
        assert_eq!(state.flaps, 2);
        let (state, send) = on_sweep(Tier::A, &state, Some(T0 + 23 * HOUR_MS), T0 + DAY_MS);
        assert_eq!((send, state.flaps), (Some(Send::Reminder), 2));
        // So one key cost one Appeared, one Cleared and one Reminder that day.
        // Back after a day: a new Appeared, and its flaps start again.
        let state = appeared(T0);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + HOUR_MS);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + 2 * HOUR_MS);
        let (state, send) = on_seen(Some(&state), T0 + DAY_MS, T0 + DAY_MS);
        assert_eq!(
            (send, state.flaps, state.appeared_at),
            (Some(Send::Appeared), 0, T0 + DAY_MS)
        );
    }

    #[test]
    fn a_seeded_key_sends_nothing_alone_and_reminds_a_day_later() {
        let state = seed(T0 - HOUR_MS, T0);
        assert_eq!(state.last_sent_at, T0);
        let (state, send) = on_sweep(Tier::A, &state, Some(T0 + HOUR_MS), T0 + HOUR_MS);
        assert_eq!(send, None);
        let (_, send) = on_sweep(Tier::A, &state, Some(T0 + 20 * HOUR_MS), T0 + DAY_MS);
        assert_eq!(send, Some(Send::Reminder));
    }

    #[test]
    fn a_closed_key_is_forgotten_a_day_later() {
        let state = appeared(T0);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + HOUR_MS);
        let (state, _) = on_sweep(Tier::A, &state, None, T0 + 2 * HOUR_MS);
        assert!(!forget(&state, T0 + DAY_MS + HOUR_MS));
        assert!(forget(&state, T0 + DAY_MS + 2 * HOUR_MS));
        assert!(
            !forget(&appeared(T0), T0 + 30 * DAY_MS),
            "an open key stays"
        );
    }

    #[test]
    fn freshness_needs_a_seed_and_a_recent_sweep() {
        assert!(!fresh(false, Some(T0), T0));
        assert!(!fresh(true, None, T0));
        assert!(fresh(true, Some(T0 - SWEEP_GAP_MS), T0));
        assert!(!fresh(true, Some(T0 - SWEEP_GAP_MS - 1), T0));
    }

    #[test]
    fn an_email_shows_ids_and_fixed_names_and_hashes_the_rest() {
        for worker in [
            "podster-content",
            "podster-outbound",
            "CONTENT_VERSION_CHECK",
        ] {
            assert_eq!(shown_subject(worker), worker);
        }
        for shown in [
            "ws_0123456789abcdef0123456789abcdef",
            "org_Abc1",
            "dp_1Nx",
            "RELEASES",
            "namespace",
            "other",
            "stop_key_differs",
            "EMAIL",
        ] {
            assert_eq!(shown_subject(shown), shown);
        }
        // A hostname, a label, a key, a script's name: never as they are.
        // An ID over the 64 characters the gateway accepts is hashed, so the two never disagree.
        let long = format!("ws_{}", "a".repeat(62));
        assert_eq!(long.len(), 65);
        assert_eq!(shown_subject(&long[..64]), &long[..64]);
        for hidden in [
            long.as_str(),
            "shop.example.com",
            "my-label",
            "_full:my-label",
            "app-my-label-1",
            "ws_has space",
            "ws_",
            "per_ünï",
        ] {
            let shown = shown_subject(hidden);
            assert!(
                shown.starts_with("ref:") && shown.len() == 16,
                "{hidden} -> {shown}"
            );
            assert!(!shown.contains(hidden));
        }
        // The first 12 hex of SHA-256("shop.example.com").
        let digest = Sha256::digest(b"shop.example.com");
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            shown_subject("shop.example.com"),
            format!("ref:{}", &hex[..12])
        );
        assert_eq!(shown_detail("ceiling_reached"), Some("ceiling_reached"));
        assert_eq!(shown_detail("12"), Some("12"));
        assert_eq!(shown_detail("ws_abc"), Some("ws_abc"));
        assert_eq!(shown_detail("charge.dispute.created"), None);
        assert_eq!(shown_detail("a b"), None);
        assert_eq!(shown_detail(""), None);
        assert_eq!(shown_detail(&"a".repeat(65)), None);
    }

    #[test]
    fn a_failure_is_told_at_once_or_from_the_twelfth_run() {
        assert!(!tell_failure(Failure::Unavailable, 11));
        assert!(tell_failure(Failure::Unavailable, 12));
        assert!(!tell_failure(Failure::Refused, 1));
        assert!(tell_failure(Failure::Refused, 12));
        assert!(tell_failure(Failure::NoRecipients, 1));
        assert!(tell_failure(Failure::NoSender, 1));
        assert!(!tell_failure(Failure::ClaimFailed, 11));
        assert!(tell_failure(Failure::ClaimFailed, 12));
        for name in [
            "refused",
            "unavailable",
            "no_recipients",
            "no_sender",
            "claim_failed",
        ] {
            assert_eq!(Failure::from_name(name).map(Failure::name), Some(name));
        }
        assert_eq!(Failure::from_name("other"), None);
    }

    #[test]
    fn an_operator_is_given_up_after_six_failed_sends_and_only_a_send_resets() {
        assert!(!give_up(5));
        assert!(give_up(GIVE_UP_TRIES));
        assert!(resets_failing(None, 1, false));
        assert!(
            !resets_failing(None, 0, false),
            "done-marks for unverified operators aren't a send"
        );
        assert!(!resets_failing(Some(Failure::Unavailable), 3, false));
        assert!(
            !resets_failing(None, 3, true),
            "a failed send never resets, whatever failure says"
        );
    }
}
