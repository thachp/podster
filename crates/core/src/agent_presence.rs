//! When an agent was last seen (issue 841, the architect's ruling 14 of 2026-12-02): what decides whether a check-in is
//! written, and whether the agent counts as seen recently. Who may read it is `podster_policy::agent_presence`'s; the
//! agent's own Principal keeps the time.
//!
//! A check-in is a request made with the agent's own credential: a Runner's inbox poll, or any other call an agent makes
//! over MCP, A2A or the REST API with its Agent Auth key or MCP token, each of which reaches the API only after the
//! gateway has verified that credential. Nothing else counts: a person's read of the agent, its pairing, a wake or an A2A
//! send to it, and the API's own rechecks of its connection.
//!
//! Last seen is presence only. It grants and ends nothing, and a stale agent keeps all its access.

/// A Runner polls every 30 seconds by default. The Principal writes at most once a minute, so a minute is the finest
/// interval it can tell, and is the check-in interval the stale rule counts in.
pub const CHECK_IN_INTERVAL_MS: i64 = 60_000;

/// Check-ins missed before an agent counts as stale (ruling 14).
pub const MISSED_CHECK_INS_FOR_STALE: i64 = 3;

/// The shortest gap between two writes of last seen, so polling doesn't write on every call.
pub const WRITE_GAP_MS: i64 = CHECK_IN_INTERVAL_MS;

/// Whether a check-in at `now` is written over the one kept, `last`. The first is always written. A later one is written
/// once `WRITE_GAP_MS` has passed, and one from a clock behind the kept time never moves it back.
pub fn should_record(last: Option<i64>, now: i64) -> bool {
    match last {
        None => true,
        Some(last) => now.saturating_sub(last) >= WRITE_GAP_MS,
    }
}

/// How recently an agent was seen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presence {
    /// No check-in has been recorded.
    Never,
    /// Its last check-in was within three check-in intervals.
    Recent,
    /// Three check-in intervals have passed with none. It still has its access, and may simply run on demand.
    Stale,
}

impl Presence {
    pub fn as_str(self) -> &'static str {
        match self {
            Presence::Never => "never",
            Presence::Recent => "recent",
            Presence::Stale => "stale",
        }
    }
}

/// The agent's presence at `now`, from its last check-in.
pub fn presence(last: Option<i64>, now: i64) -> Presence {
    match last {
        None => Presence::Never,
        Some(last)
            if now.saturating_sub(last) > MISSED_CHECK_INS_FOR_STALE * CHECK_IN_INTERVAL_MS =>
        {
            Presence::Stale
        }
        Some(_) => Presence::Recent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_800_000_000_000;

    #[test]
    fn the_first_check_in_is_always_written() {
        assert!(should_record(None, T));
    }

    #[test]
    fn writes_at_most_once_a_minute() {
        assert!(!should_record(Some(T), T));
        assert!(!should_record(Some(T), T + WRITE_GAP_MS - 1));
        assert!(should_record(Some(T), T + WRITE_GAP_MS));
        assert!(should_record(Some(T), T + 10 * WRITE_GAP_MS));
    }

    #[test]
    fn a_clock_behind_never_moves_it_back() {
        assert!(!should_record(Some(T), T - 1));
        assert!(!should_record(Some(T), T - 10 * WRITE_GAP_MS));
        assert!(!should_record(Some(i64::MAX), i64::MIN));
    }

    #[test]
    fn never_seen_is_its_own_answer() {
        assert_eq!(presence(None, T), Presence::Never);
    }

    #[test]
    fn stale_only_after_three_missed_check_ins() {
        let three = MISSED_CHECK_INS_FOR_STALE * CHECK_IN_INTERVAL_MS;
        assert_eq!(three, 180_000);
        assert_eq!(presence(Some(T), T), Presence::Recent);
        assert_eq!(
            presence(Some(T), T + CHECK_IN_INTERVAL_MS),
            Presence::Recent
        );
        assert_eq!(presence(Some(T), T + three), Presence::Recent);
        assert_eq!(presence(Some(T), T + three + 1), Presence::Stale);
        assert_eq!(presence(Some(T), T + 24 * 60 * 60 * 1000), Presence::Stale);
    }

    #[test]
    fn a_check_in_ahead_of_the_clock_counts_as_recent() {
        assert_eq!(presence(Some(T + 5_000), T), Presence::Recent);
    }

    #[test]
    fn a_runner_on_its_default_poll_never_looks_stale() {
        // Polls every 30 seconds, and the kept time trails by up to one write gap, so the oldest it can be is well
        // inside three intervals.
        let oldest = WRITE_GAP_MS + 30_000;
        assert_eq!(presence(Some(T), T + oldest), Presence::Recent);
    }

    #[test]
    fn names() {
        assert_eq!(Presence::Never.as_str(), "never");
        assert_eq!(Presence::Recent.as_str(), "recent");
        assert_eq!(Presence::Stale.as_str(), "stale");
    }
}
