//! A cap on an agent's own change events (the security review of PR 1283, low): an agent that changes a self-reported
//! record over and over, such as its configured model (ruling 118) or its advertised specialists (issue 749), records at
//! most [`CHANGE_EVENTS_PER_WINDOW`] ID-only events of that type in any [`CHANGE_EVENT_WINDOW_MS`]. Past the cap the record
//! is still written, so a read always shows what was last reported; only the event is left out. The events are a record,
//! never the source of truth (CQRS, no event sourcing), and nothing decides from them.
//!
//! Pure: the caller counts the events of the type already recorded inside the window and asks here.

/// The most change events of one type an agent records in one window.
pub const CHANGE_EVENTS_PER_WINDOW: u64 = 6;
/// The rolling window, in milliseconds: an hour.
pub const CHANGE_EVENT_WINDOW_MS: i64 = 60 * 60 * 1000;

/// The earliest `created_at` that still counts toward the window ending at `now`: events after it count.
pub fn window_start(now: i64) -> i64 {
    now.saturating_sub(CHANGE_EVENT_WINDOW_MS)
}

/// Whether a change records its event, given how many of that type were recorded after [`window_start`].
pub fn records_change_event(recent: u64) -> bool {
    recent < CHANGE_EVENTS_PER_WINDOW
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_up_to_the_cap_and_none_past_it() {
        assert!(records_change_event(0));
        assert!(records_change_event(CHANGE_EVENTS_PER_WINDOW - 1));
        assert!(!records_change_event(CHANGE_EVENTS_PER_WINDOW));
        assert!(!records_change_event(u64::MAX));
    }

    #[test]
    fn the_window_is_an_hour_back_and_never_overflows() {
        assert_eq!(
            window_start(10 * CHANGE_EVENT_WINDOW_MS),
            9 * CHANGE_EVENT_WINDOW_MS
        );
        assert_eq!(window_start(i64::MIN), i64::MIN);
    }
}
