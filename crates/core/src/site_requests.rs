//! Site requests to the machine's owner (issue 1046, `docs/spec/RUNNER-POLICY.md` section 12; the architect's ruling 101):
//! after the egress proxy refused a task's request to a host the machine doesn't list, the agent's Runner asks its
//! controller to add that host on the machine. Pure: the Workspace reads the room's rows, asks this, and writes what it
//! decides.
//!
//! **The server never allows a site.** There is no Allow here (decision 1): a site is added only at the machine, by its
//! owner. The server carries the request (host, task and run IDs, and Runner's own report of the room's list) to the
//! controller, and takes the controller's Leave it out, which only narrows.
//!
//! - [`check_request`] holds a request's shape: the host in Runner's `isHost` grammar exactly, refused rather than fixed up
//!   (decision 3, 12.3), a run ID in a UUID's form, and `room_lists` one of three words, stored as given.
//! - [`decide_create`] holds the durable limits, counted from the rows (12.5): one open request per agent and host, 20 open
//!   per agent, 30 created per agent in a rolling day, and none for a host declined or left out in the last 30 days.
//! - [`decide_decline`] closes an open request as `declined`; anything else changes nothing.
//! - [`check_close`] and [`decide_close`] hold Runner's close, once its owner answered at the terminal: one of
//!   [`CLOSE_OUTCOMES`] (`added`, `added_once`, `left_out`, `withdrawn`); only an open request closes, and anything else
//!   answers as it stands, so a repeat changes nothing.
//! - [`expired`] and [`delete_due`] bound the table: an open request ends after 7 days or once its task leaves the agent,
//!   and a closed one is deleted 30 days after closing.
//!
//! Who may do each of these is `podster_policy::site_requests`'s. Nothing here reads task text, messages or anything an
//! agent wrote: a request holds no free text (decision 4).
use crate::runner_rules::is_host;

/// An open request ends this long after it was made (decision 9).
pub const OPEN_TTL_MS: i64 = 7 * DAY_MS;
/// A host declined or left out this recently is refused (`site_request_declined`, decision 8).
pub const SUPPRESSED_MS: i64 = 30 * DAY_MS;
/// A closed request is deleted this long after closing (decision 9).
pub const KEPT_CLOSED_MS: i64 = 30 * DAY_MS;
/// At most this many open requests per agent per room (decision 8).
pub const MAX_OPEN: u32 = 20;
/// At most this many requests made per agent per room in [`DAY_MS`] (decision 8).
pub const MAX_PER_DAY: u32 = 30;
/// At most this many open requests per room in one attention read (`listRunnerRulesAttention`); the rest are counted, not
/// listed. Every room holds at most 20 open per agent, so a room with a few agents is never cut.
pub const ATTENTION_PER_ROOM: u32 = 50;
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// The longest task ID taken, as every room ID.
pub const MAX_ID_BYTES: usize = 128;
/// The fields a request carries, and nothing else.
pub const FIELDS: [&str; 4] = ["task_id", "run_id", "host", "room_lists"];
/// The outcomes Runner closes a request with (RUNNER-POLICY.md 12.6), each a [`State`] of that name: never `declined`, the
/// controller's own, nor `expired`, the room's.
pub const CLOSE_OUTCOMES: [&str; 4] = ["added", "added_once", "left_out", "withdrawn"];

/// Why a request or a decline was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SiteRequestError {
    /// `invalid_argument`, naming the field, never what was sent.
    InvalidArgument(&'static str),
    /// `rate_limited`: past [`MAX_OPEN`] or [`MAX_PER_DAY`].
    RateLimited,
    /// `site_request_declined`: the host was declined or left out in this room in the last 30 days.
    Declined,
}

impl SiteRequestError {
    // codes: errors
    pub fn code(&self) -> &'static str {
        match self {
            SiteRequestError::InvalidArgument(_) => "invalid_argument",
            SiteRequestError::RateLimited => "rate_limited",
            SiteRequestError::Declined => "site_request_declined",
        }
    }
}

/// What Runner reported of the room's list for the host (decision 3): the server stores it and never computes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomLists {
    Listed,
    NotListed,
    NoLimit,
}

impl RoomLists {
    pub const ALL: [RoomLists; 3] = [RoomLists::Listed, RoomLists::NotListed, RoomLists::NoLimit];

    pub fn name(self) -> &'static str {
        match self {
            RoomLists::Listed => "listed",
            RoomLists::NotListed => "not_listed",
            RoomLists::NoLimit => "no_limit",
        }
    }

    pub fn from_name(name: &str) -> Option<RoomLists> {
        RoomLists::ALL.into_iter().find(|r| r.name() == name)
    }
}

/// A request's state. `Open` until it closes; the rest are closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Open,
    /// Runner's: the machine's owner allowed it in the room.
    Added,
    /// Runner's: allowed for this task only.
    AddedOnce,
    /// Runner's own Leave it out, at the machine.
    LeftOut,
    /// The controller's Leave it out, on the web.
    Declined,
    /// 7 days passed, or the task left the agent.
    Expired,
    /// Runner's: the request no longer applies.
    Withdrawn,
}

impl State {
    pub const ALL: [State; 7] = [
        State::Open,
        State::Added,
        State::AddedOnce,
        State::LeftOut,
        State::Declined,
        State::Expired,
        State::Withdrawn,
    ];

    pub fn name(self) -> &'static str {
        match self {
            State::Open => "open",
            State::Added => "added",
            State::AddedOnce => "added_once",
            State::LeftOut => "left_out",
            State::Declined => "declined",
            State::Expired => "expired",
            State::Withdrawn => "withdrawn",
        }
    }

    pub fn from_name(name: &str) -> Option<State> {
        State::ALL.into_iter().find(|s| s.name() == name)
    }

    /// A "no" from the machine's owner or the controller, which refuses the host for [`SUPPRESSED_MS`].
    pub fn is_refusal(self) -> bool {
        matches!(self, State::Declined | State::LeftOut)
    }
}

/// A request as sent, before it's checked.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RequestDraft {
    pub task_id: String,
    pub run_id: String,
    pub host: String,
    pub room_lists: String,
}

/// A checked request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    pub task_id: String,
    pub run_id: String,
    pub host: String,
    pub room_lists: RoomLists,
}

/// Refuses any field but [`FIELDS`] (`invalid_argument` naming `request`, never the field sent).
pub fn check_keys<'a>(keys: impl IntoIterator<Item = &'a str>) -> Result<(), SiteRequestError> {
    for key in keys {
        if !FIELDS.contains(&key) {
            return Err(SiteRequestError::InvalidArgument("request"));
        }
    }
    Ok(())
}

/// A UUID as Runner makes one (`crypto.randomUUID()`): 8-4-4-4-12 lower-case hex digits. The server checks its form and
/// nothing else (12.3).
pub fn is_run_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, &b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
}

/// An ID as the room's routes take one: 1 to [`MAX_ID_BYTES`] of ASCII letters, digits, `_` and `-`.
fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_BYTES
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Checks a request's fields: each `invalid_argument` names its field, never the value. The host must already be in
/// `isHost`'s exact form, lower case with no trailing dot; nothing is lower-cased, trimmed or decoded here, so the host
/// stored is the host Runner checks and the controller sees. Punycode (`xn--`) is taken as it is (decision 12).
pub fn check_request(draft: &RequestDraft) -> Result<Request, SiteRequestError> {
    if !is_id(&draft.task_id) {
        return Err(SiteRequestError::InvalidArgument("task_id"));
    }
    if !is_run_id(&draft.run_id) {
        return Err(SiteRequestError::InvalidArgument("run_id"));
    }
    if !is_host(&draft.host) {
        return Err(SiteRequestError::InvalidArgument("host"));
    }
    let room_lists = RoomLists::from_name(&draft.room_lists)
        .ok_or(SiteRequestError::InvalidArgument("room_lists"))?;
    Ok(Request {
        task_id: draft.task_id.clone(),
        run_id: draft.run_id.clone(),
        host: draft.host.clone(),
        room_lists,
    })
}

/// What the room's rows say about a new request, each counted for this agent in this room, after expired rows were
/// closed: its open request for the same host, if any, how many it has open, how many it made in the last day, and
/// whether the host was declined or left out in the last 30 days.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub open_same_host: Option<String>,
    pub open: u32,
    pub made_last_day: u32,
    pub refused_recently: bool,
}

/// What a request does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CreateOutcome {
    /// The agent's open request for this host already stands: answered as it is, with no new row and no new card.
    Existing(String),
    /// A new open request, ending at `expires_at`.
    New { expires_at: i64 },
}

/// Decides a request (decision 8), in this order: an open request for the same host answers as it is; a host refused in
/// the last 30 days is `site_request_declined`; then 20 open, then 30 made in a day, are `rate_limited`.
pub fn decide_create(counts: &Counts, now: i64) -> Result<CreateOutcome, SiteRequestError> {
    if let Some(id) = &counts.open_same_host {
        return Ok(CreateOutcome::Existing(id.clone()));
    }
    if counts.refused_recently {
        return Err(SiteRequestError::Declined);
    }
    if counts.open >= MAX_OPEN || counts.made_last_day >= MAX_PER_DAY {
        return Err(SiteRequestError::RateLimited);
    }
    Ok(CreateOutcome::New {
        expires_at: now.saturating_add(OPEN_TTL_MS),
    })
}

/// When a closed row's "no" still refuses its host: a refusal closed in the last [`SUPPRESSED_MS`].
pub fn refuses_now(state: State, closed_at: Option<i64>, now: i64) -> bool {
    state.is_refusal() && closed_at.is_some_and(|at| at > now.saturating_sub(SUPPRESSED_MS))
}

/// What a decline does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeclineOutcome {
    /// An open request closes as `declined`.
    Declined,
    /// Anything else changes nothing and answers as it stands: a decline only narrows, so a repeat or a late one is harmless.
    Unchanged(State),
}

/// Decides the controller's Leave it out on a request in `state` (decision 1): only an open one closes.
pub fn decide_decline(state: State) -> DeclineOutcome {
    if state == State::Open {
        DeclineOutcome::Declined
    } else {
        DeclineOutcome::Unchanged(state)
    }
}

/// Runner's close outcome as sent, else `invalid_argument` naming `outcome`, never the value: only one of
/// [`CLOSE_OUTCOMES`].
pub fn check_close(outcome: &str) -> Result<State, SiteRequestError> {
    CLOSE_OUTCOMES
        .contains(&outcome)
        .then(|| State::from_name(outcome))
        .flatten()
        .ok_or(SiteRequestError::InvalidArgument("outcome"))
}

/// What Runner's close does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseOutcome {
    /// An open request closes in this state.
    Closed(State),
    /// Anything else changes nothing and answers as it stands: a request already closed, by Runner, by the controller's
    /// decline or by expiry, keeps its state, so a repeat or a late close never reopens or rewrites it.
    Unchanged(State),
}

/// Decides Runner's close of a request in `state` with `outcome`, one of [`CLOSE_OUTCOMES`] ([`check_close`]): only an open
/// request closes.
pub fn decide_close(state: State, outcome: State) -> CloseOutcome {
    if state == State::Open {
        CloseOutcome::Closed(outcome)
    } else {
        CloseOutcome::Unchanged(state)
    }
}

/// Whether an open request has ended (decision 9): at `expires_at`, or once its task no longer is the agent's accepted work
/// (`task_held`: submitted, released, cancelled, reassigned or gone).
pub fn expired(expires_at: i64, task_held: bool, now: i64) -> bool {
    now >= expires_at || !task_held
}

/// The longest wait between sweeps that failed in a row: five minutes, as the work-log sweep's.
pub const SWEEP_BACKOFF_MAX_MS: i64 = 5 * 60 * 1000;

/// When the room's alarm should next sweep: `next`, the soonest open request's expiry or closed request's deletion, or
/// never while the room holds none. After `failures` sweeps that failed in a row, never sooner than its backoff: a second,
/// doubled for each failure, up to [`SWEEP_BACKOFF_MAX_MS`], so a sweep that keeps failing can't spin the alarm while
/// `next` stays in the past.
pub fn sweep_due(next: Option<i64>, now: i64, failures: u32) -> Option<i64> {
    let not_before = if failures == 0 {
        now
    } else {
        now.saturating_add((1000_i64 << failures.min(9)).min(SWEEP_BACKOFF_MAX_MS))
    };
    Some(next?.max(not_before))
}

/// Whether a closed request is due its deletion: [`KEPT_CLOSED_MS`] after closing.
pub fn delete_due(closed_at: i64, now: i64) -> bool {
    now >= closed_at.saturating_add(KEPT_CLOSED_MS)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN: &str = "123e4567-e89b-42d3-a456-426614174000";

    fn draft(host: &str) -> RequestDraft {
        RequestDraft {
            task_id: "tsk_1".to_string(),
            run_id: RUN.to_string(),
            host: host.to_string(),
            room_lists: "listed".to_string(),
        }
    }

    // SR-04: the host is taken only in Runner's exact grammar, and refused, never fixed up, naming the field alone.
    #[test]
    fn a_host_is_taken_only_in_its_exact_form() {
        for host in [
            "github.com",
            "api.github.com",
            "registry.npmjs.org",
            "xn--bcher-kva.example.de",
            "a-b.c0.io",
        ] {
            assert_eq!(
                check_request(&draft(host)).map(|r| r.host),
                Ok(host.to_string()),
                "{host}"
            );
        }
        let long = format!("{}.com", vec!["a".repeat(63); 4].join("."));
        assert!(long.len() > 253);
        for host in [
            "",
            "GitHub.com",
            "github.com.",
            "github",
            "10.0.0.1",
            "[::1]",
            "github.com:443",
            "https://github.com",
            "github.com/x",
            "*.github.com",
            " github.com",
            "-a.com",
            "a-.com",
            "localhost",
            "box.local",
            "svc.internal",
            "x.test",
            "a.example",
            "a.onion",
            "1.2.3.4",
            "a..com",
            long.as_str(),
        ] {
            assert_eq!(
                check_request(&draft(host)),
                Err(SiteRequestError::InvalidArgument("host")),
                "{host:?}"
            );
        }
    }

    #[test]
    fn the_other_fields_are_checked_by_form_and_named_alone() {
        let mut bad = draft("github.com");
        bad.run_id = RUN.to_uppercase();
        assert_eq!(
            check_request(&bad),
            Err(SiteRequestError::InvalidArgument("run_id"))
        );
        for run in [
            "",
            "not-a-uuid",
            &RUN[1..],
            &format!("{RUN}0"),
            "123e4567xe89b-42d3-a456-426614174000",
        ] {
            bad.run_id = run.to_string();
            assert_eq!(
                check_request(&bad),
                Err(SiteRequestError::InvalidArgument("run_id")),
                "{run}"
            );
        }
        let mut bad = draft("github.com");
        for task in ["", "t k", "t/k", &"t".repeat(129)] {
            bad.task_id = task.to_string();
            assert_eq!(
                check_request(&bad),
                Err(SiteRequestError::InvalidArgument("task_id")),
                "{task}"
            );
        }
        let mut bad = draft("github.com");
        for lists in ["", "Listed", "allowed", "unknown"] {
            bad.room_lists = lists.to_string();
            assert_eq!(
                check_request(&bad),
                Err(SiteRequestError::InvalidArgument("room_lists"))
            );
        }
        for lists in RoomLists::ALL {
            let mut good = draft("github.com");
            good.room_lists = lists.name().to_string();
            assert_eq!(check_request(&good).map(|r| r.room_lists), Ok(lists));
        }
        assert_eq!(check_keys(FIELDS), Ok(()));
        for extra in ["reason", "note", "person_id", "url"] {
            assert_eq!(
                check_keys(["host", extra]),
                Err(SiteRequestError::InvalidArgument("request"))
            );
        }
    }

    // SR-05: dedupe, the 30-day suppression and both limits, in that order.
    #[test]
    fn limits_are_decided_from_the_rows() {
        let now = 1_000_000;
        assert_eq!(
            decide_create(&Counts::default(), now),
            Ok(CreateOutcome::New {
                expires_at: now + OPEN_TTL_MS
            })
        );
        let repeat = Counts {
            open_same_host: Some("srq_1".to_string()),
            open: MAX_OPEN,
            made_last_day: MAX_PER_DAY,
            refused_recently: false,
        };
        assert_eq!(
            decide_create(&repeat, now),
            Ok(CreateOutcome::Existing("srq_1".to_string()))
        );
        let refused = Counts {
            refused_recently: true,
            ..Counts::default()
        };
        assert_eq!(
            decide_create(&refused, now),
            Err(SiteRequestError::Declined)
        );
        assert_eq!(SiteRequestError::Declined.code(), "site_request_declined");
        for counts in [
            Counts {
                open: MAX_OPEN,
                ..Counts::default()
            },
            Counts {
                made_last_day: MAX_PER_DAY,
                ..Counts::default()
            },
        ] {
            assert_eq!(
                decide_create(&counts, now),
                Err(SiteRequestError::RateLimited)
            );
        }
        let under = Counts {
            open: MAX_OPEN - 1,
            made_last_day: MAX_PER_DAY - 1,
            ..Counts::default()
        };
        assert!(decide_create(&under, now).is_ok());
    }

    #[test]
    fn only_a_recent_no_suppresses_a_host() {
        let now = 100 * DAY_MS;
        for state in State::ALL {
            let recent = refuses_now(state, Some(now - DAY_MS), now);
            assert_eq!(
                recent,
                matches!(state, State::Declined | State::LeftOut),
                "{state:?}"
            );
            assert!(
                !refuses_now(state, Some(now - SUPPRESSED_MS), now),
                "{state:?}"
            );
            assert!(!refuses_now(state, None, now));
        }
    }

    #[test]
    fn a_decline_closes_only_an_open_request() {
        assert_eq!(decide_decline(State::Open), DeclineOutcome::Declined);
        for state in State::ALL.into_iter().filter(|s| *s != State::Open) {
            assert_eq!(decide_decline(state), DeclineOutcome::Unchanged(state));
        }
    }

    #[test]
    fn runner_closes_with_its_own_outcomes_only() {
        for name in CLOSE_OUTCOMES {
            assert_eq!(check_close(name).map(State::name), Ok(name));
        }
        for name in [
            "", "open", "declined", "expired", "Added", "allowed", "added ",
        ] {
            assert_eq!(
                check_close(name),
                Err(SiteRequestError::InvalidArgument("outcome")),
                "{name:?}"
            );
        }
        // Every closed state but the controller's and the room's is Runner's.
        let runners: Vec<&str> = State::ALL
            .into_iter()
            .filter(|s| !matches!(s, State::Open | State::Declined | State::Expired))
            .map(State::name)
            .collect();
        assert_eq!(runners, CLOSE_OUTCOMES);
    }

    #[test]
    fn a_close_closes_only_an_open_request() {
        for name in CLOSE_OUTCOMES {
            let outcome = check_close(name).unwrap_or(State::Open);
            assert_eq!(
                decide_close(State::Open, outcome),
                CloseOutcome::Closed(outcome)
            );
            for state in State::ALL.into_iter().filter(|s| *s != State::Open) {
                assert_eq!(decide_close(state, outcome), CloseOutcome::Unchanged(state));
            }
        }
    }

    // SR-05: expiry at 7 days and at the task's end, and deletion 30 days after closing.
    #[test]
    fn expiry_and_deletion() {
        let made = 5_000;
        let ends = made + OPEN_TTL_MS;
        assert!(!expired(ends, true, ends - 1));
        assert!(expired(ends, true, ends));
        assert!(expired(ends, false, made));
        assert!(!delete_due(made, made + KEPT_CLOSED_MS - 1));
        assert!(delete_due(made, made + KEPT_CLOSED_MS));
    }

    // Security review L2 of PR 1177: a sweep that keeps failing backs off, so a past due time can't spin the alarm.
    #[test]
    fn a_failing_sweep_backs_off() {
        let now = 1_000_000;
        assert_eq!(sweep_due(None, now, 0), None);
        assert_eq!(sweep_due(None, now, 5), None);
        assert_eq!(sweep_due(Some(now + 50), now, 0), Some(now + 50));
        assert_eq!(sweep_due(Some(now - 50), now, 0), Some(now));
        let mut last = now;
        for failures in 1..=20 {
            let due = sweep_due(Some(now - 50), now, failures).unwrap_or(now);
            assert!(due > now && due >= last, "{failures}");
            assert!(due - now <= SWEEP_BACKOFF_MAX_MS, "{failures}");
            last = due;
        }
        assert_eq!(sweep_due(Some(now - 50), now, 1), Some(now + 2000));
        assert_eq!(
            sweep_due(Some(now - 50), now, 20),
            Some(now + SWEEP_BACKOFF_MAX_MS)
        );
        // A later due time is kept past the backoff.
        assert_eq!(sweep_due(Some(now + DAY_MS), now, 3), Some(now + DAY_MS));
    }

    #[test]
    fn names_read_back() {
        for state in State::ALL {
            assert_eq!(State::from_name(state.name()), Some(state));
        }
        for lists in RoomLists::ALL {
            assert_eq!(RoomLists::from_name(lists.name()), Some(lists));
        }
        assert_eq!(State::from_name("allowed"), None);
    }
}
