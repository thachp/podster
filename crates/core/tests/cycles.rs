#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Cycles (docs/spec/CYCLES.md): validation, the overlap rule, state from dates and today, and what ending one decides.
use podster_core::baseline::CalendarDate;
use podster_core::cycles::*;
use podster_core::TaskStatus;

fn date(text: &str) -> CalendarDate {
    CalendarDate::parse(text).unwrap()
}

fn cycle(id: &str, start: &str, end: &str) -> CycleDates {
    CycleDates {
        id: id.into(),
        start: date(start),
        end: date(end),
    }
}

#[test]
fn a_name_is_one_trimmed_line_of_1_to_40_characters() {
    assert_eq!(clean_name("  Cycle 12  ").unwrap(), "Cycle 12");
    assert_eq!(clean_name(&"é".repeat(40)).unwrap(), "é".repeat(40));
    for bad in ["", "   ", "a\nb", "a\rb", "a\tb", "a\u{2028}b", "a\u{0}b"] {
        assert_eq!(
            clean_name(bad),
            Err(CycleError::InvalidArgument("name")),
            "{bad:?}"
        );
    }
    assert_eq!(
        clean_name(&"é".repeat(41)),
        Err(CycleError::InvalidArgument("name"))
    );
}

#[test]
fn a_goal_may_be_empty_and_holds_at_most_120_characters_on_one_line() {
    assert_eq!(clean_goal("").unwrap(), "");
    assert_eq!(clean_goal("  ship the board  ").unwrap(), "ship the board");
    assert_eq!(clean_goal(&"x".repeat(120)).unwrap().len(), 120);
    assert_eq!(
        clean_goal(&"x".repeat(121)),
        Err(CycleError::InvalidArgument("goal"))
    );
    assert_eq!(
        clean_goal("one\ntwo"),
        Err(CycleError::InvalidArgument("goal"))
    );
}

#[test]
fn dates_are_real_calendar_dates_from_2000_to_2100() {
    assert_eq!(
        parse_date("2026-11-30", "start_date").unwrap(),
        date("2026-11-30")
    );
    assert!(parse_date("2000-01-01", "start_date").is_ok());
    assert!(parse_date("2100-12-31", "start_date").is_ok());
    for bad in [
        "1999-12-31",
        "2101-01-01",
        "2026-02-30",
        "2026-1-01",
        "2026-11-30T00:00",
        "",
    ] {
        assert_eq!(
            parse_date(bad, "end_date"),
            Err(CycleError::InvalidArgument("end_date")),
            "{bad:?}"
        );
    }
}

#[test]
fn a_cycle_ends_on_or_after_its_start_and_lasts_at_most_91_days() {
    assert!(check_span(date("2026-11-30"), date("2026-11-30")).is_ok());
    assert!(check_span(date("2026-01-01"), date("2026-04-01")).is_ok());
    assert_eq!(
        check_span(date("2026-01-01"), date("2026-04-02")),
        Err(CycleError::InvalidArgument("end_date"))
    );
    assert_eq!(
        check_span(date("2026-11-30"), date("2026-11-29")),
        Err(CycleError::InvalidArgument("end_date"))
    );
}

#[test]
fn cycles_overlap_when_each_starts_on_or_before_the_other_ends() {
    let held = [
        cycle("cyc_b", "2026-11-23", "2026-11-27"),
        cycle("cyc_a", "2026-11-16", "2026-11-20"),
    ];
    // Touching on one shared day is an overlap; the next day isn't.
    assert_eq!(
        check_new(date("2026-11-27"), date("2026-12-04"), &held),
        Err(CycleError::Overlap("cyc_b".into()))
    );
    assert!(check_new(date("2026-11-28"), date("2026-12-04"), &held).is_ok());
    // One that covers both names the earlier.
    assert_eq!(
        check_new(date("2026-11-01"), date("2026-12-31"), &held),
        Err(CycleError::Overlap("cyc_a".into()))
    );
    // Inside another.
    assert_eq!(
        check_new(date("2026-11-24"), date("2026-11-25"), &held),
        Err(CycleError::Overlap("cyc_b".into()))
    );
    assert!(check_new(date("2026-11-21"), date("2026-11-22"), &held).is_ok());
}

#[test]
fn a_room_holds_at_most_200_cycles_checked_before_the_dates() {
    let held: Vec<CycleDates> = (0..MAX_CYCLES)
        .map(|i| {
            let start = date("2001-01-01").plus_days(i * 7);
            CycleDates {
                id: format!("cyc_{i}"),
                start,
                end: start.plus_days(6),
            }
        })
        .collect();
    assert_eq!(
        check_new(date("2090-01-01"), date("2089-01-01"), &held),
        Err(CycleError::LimitExceeded)
    );
    assert!(check_new(date("2090-01-01"), date("2090-01-07"), &held[1..]).is_ok());
}

#[test]
fn an_edit_moves_dates_only_on_a_cycle_that_isnt_ended_and_never_into_another() {
    let mine = cycle("cyc_a", "2026-11-23", "2026-11-27");
    let others = [mine.clone(), cycle("cyc_b", "2026-11-30", "2026-12-04")];
    // Its own dates never clash with themselves.
    assert_eq!(
        decide_dates(&mine, false, Some(date("2026-11-20")), None, &others).unwrap(),
        (date("2026-11-20"), date("2026-11-27"))
    );
    assert_eq!(
        decide_dates(&mine, false, None, Some(date("2026-11-30")), &others),
        Err(CycleError::Overlap("cyc_b".into()))
    );
    assert_eq!(
        decide_dates(&mine, false, Some(date("2026-11-28")), None, &others),
        Err(CycleError::InvalidArgument("end_date"))
    );
    // Ended: the same dates are fine, new ones aren't.
    assert!(decide_dates(&mine, true, Some(date("2026-11-23")), None, &others).is_ok());
    assert_eq!(
        decide_dates(&mine, true, None, Some(date("2026-11-26")), &others),
        Err(CycleError::InvalidTransition)
    );
    assert_eq!(check_version(3, 2), Err(CycleError::VersionConflict));
    assert!(check_version(3, 3).is_ok());
}

#[test]
fn state_comes_from_the_dates_whether_it_ended_and_today() {
    let c = cycle("cyc_a", "2026-11-23", "2026-11-27");
    assert_eq!(state(&c, false, date("2026-11-22")), CycleState::Upcoming);
    assert_eq!(state(&c, false, date("2026-11-23")), CycleState::Current);
    assert_eq!(state(&c, false, date("2026-11-27")), CycleState::Current);
    assert_eq!(state(&c, false, date("2026-11-28")), CycleState::Past);
    // Ended is past whatever the dates say.
    assert_eq!(state(&c, true, date("2026-11-24")), CycleState::Past);
    assert_eq!(state(&c, true, date("2026-11-20")), CycleState::Past);
    assert_eq!(
        [CycleState::Upcoming, CycleState::Current, CycleState::Past].map(CycleState::name),
        ["upcoming", "current", "past"]
    );
}

#[test]
fn a_past_cycle_nobody_ended_with_unfinished_tasks_is_unsettled() {
    assert!(is_unsettled(CycleState::Past, false, 1));
    assert!(!is_unsettled(CycleState::Past, false, 0));
    assert!(!is_unsettled(CycleState::Past, true, 3));
    assert!(!is_unsettled(CycleState::Current, false, 3));
    let unfinished: Vec<bool> = TaskStatus::ALL.iter().map(|s| is_unfinished(*s)).collect();
    assert_eq!(unfinished, [true, true, true, true, false, false]);
}

#[test]
fn move_needs_a_target_and_only_move_takes_one() {
    assert_eq!(parse_ending("leave", None).unwrap(), Unfinished::Leave);
    assert_eq!(parse_ending("no_cycle", None).unwrap(), Unfinished::NoCycle);
    assert_eq!(
        parse_ending("move", Some("cyc_b")).unwrap(),
        Unfinished::Move
    );
    assert_eq!(
        parse_ending("move", None),
        Err(CycleError::InvalidArgument("to_cycle_id"))
    );
    assert_eq!(
        parse_ending("leave", Some("cyc_b")),
        Err(CycleError::InvalidArgument("to_cycle_id"))
    );
    assert_eq!(
        parse_ending("carry", None),
        Err(CycleError::InvalidArgument("unfinished"))
    );
    assert_eq!(
        [Unfinished::Leave, Unfinished::NoCycle, Unfinished::Move].map(Unfinished::name),
        ["leave", "no_cycle", "move"]
    );
}

#[test]
fn ending_a_current_cycle_sets_its_end_to_yesterday_or_keeps_its_start() {
    let c = cycle("cyc_a", "2026-11-23", "2026-11-27");
    let today = date("2026-11-25");
    assert_eq!(
        decide_end(&c, false, 0, today, Unfinished::Leave, None).unwrap(),
        date("2026-11-24")
    );
    // Begun today: the end stays its start, so the span stays valid.
    assert_eq!(
        decide_end(&c, false, 2, date("2026-11-23"), Unfinished::NoCycle, None).unwrap(),
        date("2026-11-23")
    );
    // On its last day.
    assert_eq!(
        decide_end(&c, false, 2, date("2026-11-27"), Unfinished::NoCycle, None).unwrap(),
        date("2026-11-26")
    );
}

#[test]
fn only_a_current_or_unsettled_past_cycle_ends() {
    let c = cycle("cyc_a", "2026-11-23", "2026-11-27");
    let after = date("2026-12-01");
    assert_eq!(
        decide_end(&c, false, 2, after, Unfinished::Leave, None).unwrap(),
        date("2026-11-27")
    );
    for (ended, unfinished, today) in [
        // Settled: past with nothing unfinished.
        (false, 0, after),
        // Already ended.
        (true, 2, after),
        (true, 2, date("2026-11-24")),
        // Upcoming.
        (false, 2, date("2026-11-20")),
    ] {
        assert_eq!(
            decide_end(&c, ended, unfinished, today, Unfinished::Leave, None),
            Err(CycleError::InvalidTransition),
            "{ended} {unfinished} {today}"
        );
    }
}

#[test]
fn a_move_goes_only_to_another_cycle_that_isnt_past() {
    let c = cycle("cyc_a", "2026-11-23", "2026-11-27");
    let next = cycle("cyc_b", "2026-11-30", "2026-12-04");
    let before = cycle("cyc_z", "2026-11-09", "2026-11-13");
    let today = date("2026-11-25");
    let to = |cycle, ended| Some(Target { cycle, ended });
    assert!(decide_end(&c, false, 2, today, Unfinished::Move, to(&next, false)).is_ok());
    for target in [to(&c, false), to(&before, false), to(&next, true)] {
        assert_eq!(
            decide_end(&c, false, 2, today, Unfinished::Move, target),
            Err(CycleError::InvalidArgument("to_cycle_id"))
        );
    }
    assert_eq!(
        decide_end(&c, false, 2, today, Unfinished::Move, None),
        Err(CycleError::InvalidArgument("to_cycle_id"))
    );
    assert_eq!(
        decide_end(&c, false, 2, today, Unfinished::Leave, to(&next, false)),
        Err(CycleError::InvalidArgument("to_cycle_id"))
    );
}

#[test]
fn a_utc_date_comes_from_milliseconds() {
    assert_eq!(CalendarDate::from_unix_ms(0).to_string(), "1970-01-01");
    // 2026-11-29T23:59:59.999Z, then midnight.
    assert_eq!(
        CalendarDate::from_unix_ms(1_795_996_799_999).to_string(),
        "2026-11-29"
    );
    assert_eq!(
        CalendarDate::from_unix_ms(1_795_996_800_000).to_string(),
        "2026-11-30"
    );
    assert_eq!(CalendarDate::from_unix_ms(-1).to_string(), "1969-12-31");
    assert_eq!(date("2026-11-29").days_until(date("2026-12-01")), 2);
    assert_eq!(date("2026-03-01").plus_days(-1), date("2026-02-28"));
}
