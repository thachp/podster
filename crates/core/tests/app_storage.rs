//! The storage cap of a managed database (issue 892, decision 279; `podster_core::app_storage`): the size read, the cap,
//! and the key the content Worker reads, against the vectors in `packages/contracts/serve-entry.fixture.json` that the
//! content Worker's tests read too.
use podster_core::app_services::MAX_DATABASE_BYTES;
use podster_core::app_storage::*;
use podster_core::app_store::{Described, Envelope};

const FIXTURE: &str = include_str!("../../../packages/contracts/serve-entry.fixture.json");

fn strings(name: &str) -> Vec<&'static str> {
    let Some(start) = FIXTURE.find(&format!("\"{name}\": [")) else {
        return Vec::new();
    };
    let rest = FIXTURE.get(start..).unwrap_or_default();
    let (Some(open), Some(close)) = (rest.find('['), rest.find(']')) else {
        return Vec::new();
    };
    rest.get(open + 1..close)
        .unwrap_or_default()
        .split('"')
        .skip(1)
        .step_by(2)
        .collect()
}

fn scalar(name: &str) -> &'static str {
    let Some(start) = FIXTURE.find(&format!("\"{name}\": \"")) else {
        return "";
    };
    FIXTURE
        .get(start + name.len() + 5..)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or_default()
}

const ID: &str = "00000000-0000-4000-8000-000000000001";
const NAME: &str = "podster-svc-0123456789abcdef0123456789abcdef";

fn ok() -> Envelope {
    Envelope {
        status: 200,
        success: Some(true),
        errors: Some(vec![]),
    }
}

fn described<'a>(id: &'a str, name: &'a str) -> Described<'a> {
    Described {
        id: Some(id),
        name: Some(name),
    }
}

#[test]
fn the_key_is_the_fixtures_form_for_every_label_and_nothing_else_is_read_as_one() {
    assert_eq!(STORAGE_FULL_PREFIX, scalar("storage_full_prefix"));
    assert_eq!(STORAGE_FULL_VALUE, scalar("storage_full_value"));
    let labels = strings("storage_full_labels");
    assert!(labels.len() >= 4);
    for label in labels {
        let key = storage_full_key(label);
        assert_eq!(
            key,
            Some(format!("{}{label}", scalar("storage_full_prefix")))
        );
        assert_eq!(key.as_deref().and_then(storage_full_label), Some(label));
    }
    let invalid = strings("invalid_storage_full_keys");
    assert!(invalid.len() >= 10);
    for key in invalid {
        assert_eq!(storage_full_label(key), None, "{key:?}");
    }
    for not_label in [
        "",
        "K3",
        "k3-v9",
        "k3.v9",
        "abcdefghijklmnopqrstuvwxyz0",
        "_stop",
    ] {
        assert_eq!(storage_full_key(not_label), None, "{not_label:?}");
    }
}

#[test]
fn the_key_is_never_a_host_or_the_stop_key() {
    let key = storage_full_key("k3v9q2").unwrap_or_default();
    assert!(!key.is_empty());
    assert!(podster_core::hostnames::normalize(&key).ok().as_deref() != Some(key.as_str()));
    assert_ne!(key, scalar("stop_key"));
    assert!(STORAGE_FULL_PREFIX.contains('_'));
}

#[test]
fn a_size_is_read_only_from_a_description_of_exactly_the_recorded_database() {
    assert_eq!(
        size_read(&ok(), &described(ID, NAME), Some(16_384), ID, NAME),
        SizeRead::Bytes(16_384)
    );
    // Another ID, another name, no size, or a size that isn't a whole number of bytes: nothing.
    let other = "00000000-0000-4000-8000-000000000002";
    assert_eq!(
        size_read(&ok(), &described(other, NAME), Some(1), ID, NAME),
        SizeRead::Unknown
    );
    let other_name = "podster-svc-ffffffffffffffffffffffffffffffff";
    assert_eq!(
        size_read(&ok(), &described(ID, other_name), Some(1), ID, NAME),
        SizeRead::Unknown
    );
    assert_eq!(
        size_read(&ok(), &described(ID, NAME), None, ID, NAME),
        SizeRead::Unknown
    );
    // The app's STORE is read the same way, and a store's name never stands for a service database's, nor the reverse.
    let store = "podster-store-0123456789abcdef0123456789abcdef";
    assert_eq!(
        size_read(&ok(), &described(ID, store), Some(7), ID, store),
        SizeRead::Bytes(7)
    );
    assert_eq!(
        size_read(&ok(), &described(ID, store), Some(7), ID, NAME),
        SizeRead::Unknown
    );
    assert_eq!(
        size_read(&ok(), &described(ID, NAME), Some(7), ID, store),
        SizeRead::Unknown
    );
    // A name of no form is never read.
    assert_eq!(
        size_read(&ok(), &described(ID, "my-db"), Some(1), ID, "my-db"),
        SizeRead::Unknown
    );
    // Not `200` with `"success": true`.
    for envelope in [
        Envelope {
            status: 200,
            success: None,
            errors: Some(vec![]),
        },
        Envelope {
            status: 201,
            success: Some(true),
            errors: Some(vec![]),
        },
        Envelope {
            status: 500,
            success: Some(false),
            errors: Some(vec![1000]),
        },
    ] {
        assert_eq!(
            size_read(&envelope, &described(ID, NAME), Some(1), ID, NAME),
            SizeRead::Unknown
        );
    }
    // D1's own not-found, and only it, is gone.
    let gone = Envelope {
        status: 404,
        success: Some(false),
        errors: Some(vec![7404]),
    };
    assert_eq!(
        size_read(&gone, &Described::default(), None, ID, NAME),
        SizeRead::Gone
    );
    let other_code = Envelope {
        status: 404,
        success: Some(false),
        errors: Some(vec![7403]),
    };
    assert_eq!(
        size_read(&other_code, &Described::default(), None, ID, NAME),
        SizeRead::Unknown
    );
}

#[test]
fn an_environment_is_full_from_its_first_database_at_500_mb() {
    assert_eq!(MAX_DATABASE_BYTES, 500_000_000);
    assert!(!at_cap(MAX_DATABASE_BYTES - 1));
    assert!(at_cap(MAX_DATABASE_BYTES));
    assert!(!environment_full([]));
    assert!(!environment_full([12_288, MAX_DATABASE_BYTES - 1]));
    assert!(environment_full([12_288, MAX_DATABASE_BYTES]));
    assert!(environment_full([u64::MAX]));
}

#[test]
fn a_database_is_read_hourly() {
    assert_eq!(READ_INTERVAL_MS, 60 * 60 * 1000);
}

#[test]
fn a_key_is_written_or_deleted_until_confirmed_either_way() {
    assert_eq!(flag_step(true, None), FlagStep::Write);
    assert_eq!(flag_step(true, Some(false)), FlagStep::Write);
    assert_eq!(flag_step(true, Some(true)), FlagStep::Settled);
    assert_eq!(flag_step(false, None), FlagStep::Delete);
    assert_eq!(flag_step(false, Some(true)), FlagStep::Delete);
    assert_eq!(flag_step(false, Some(false)), FlagStep::Settled);
    assert_eq!(flag_wait_ms(0), 5_000);
    assert_eq!(flag_wait_ms(100), 5 * 60 * 1000);
}

#[test]
fn the_codes_are_the_content_workers() {
    assert_eq!(APP_STORAGE_FULL, "app_storage_full");
    assert_eq!(APP_STORAGE_UNKNOWN, "app_storage_unknown");
}

#[test]
fn a_refused_credential_is_told_apart_from_a_read_that_decided_nothing() {
    for status in [401, 403] {
        let refused = Envelope {
            status,
            success: Some(false),
            errors: Some(vec![10000]),
        };
        assert_eq!(
            size_read(&refused, &Described::default(), None, ID, NAME),
            SizeRead::Refused
        );
        // Even a body that looks like a description is not a size from a refusal.
        let odd = Envelope {
            status,
            success: Some(true),
            errors: Some(vec![]),
        };
        assert_eq!(
            size_read(&odd, &described(ID, NAME), Some(1), ID, NAME),
            SizeRead::Refused
        );
    }
    // Any other failure still decides nothing.
    let lost = Envelope {
        status: 502,
        success: None,
        errors: None,
    };
    assert_eq!(
        size_read(&lost, &Described::default(), None, ID, NAME),
        SizeRead::Unknown
    );
    // A name of neither form is never read, refused or not.
    let refused = Envelope {
        status: 403,
        success: Some(false),
        errors: Some(vec![10000]),
    };
    assert_eq!(
        size_read(&refused, &Described::default(), None, ID, "orders"),
        SizeRead::Unknown
    );
}

#[test]
fn an_unread_cap_is_told_on_the_first_try_and_then_about_hourly() {
    assert_eq!(STORAGE_CAP_UNREAD, "storage_cap_unread");
    assert_eq!(STORAGE_CAP_SETTING, "CONTENT_STORE_TOKEN");
    assert!(storage_cap_told(0));
    for attempts in 1..STORAGE_CAP_TOLD_EVERY {
        assert!(!storage_cap_told(attempts), "{attempts}");
    }
    assert!(storage_cap_told(STORAGE_CAP_TOLD_EVERY));
    assert!(!storage_cap_told(STORAGE_CAP_TOLD_EVERY + 1));
    assert!(storage_cap_told(2 * STORAGE_CAP_TOLD_EVERY));
    // At the retry wait's most, 5 minutes, twelve tries are an hour.
    assert_eq!(flag_wait_ms(50) * STORAGE_CAP_TOLD_EVERY, 60 * 60 * 1000);
}

const MIN: i64 = 60 * 1000;
const DAY: i64 = 24 * 60 * MIN;

#[test]
fn a_cleanup_window_starts_only_on_a_full_label_for_thirty_minutes() {
    let now = 1_950_000_000_000;
    assert_eq!(CLEANUP_WINDOW_MS, 30 * MIN);
    assert_eq!(CLEANUP_EVERY_MS, DAY);
    let started = CleanupWindow {
        started_at: now,
        ends_at: now + 30 * MIN,
    };
    assert_eq!(
        decide_cleanup(true, None, None, false, now),
        Ok(CleanupStart::Started(started))
    );
    assert_eq!(
        decide_cleanup(false, None, None, false, now),
        Err(CleanupRefusal::NotFull)
    );
    assert_eq!(
        decide_cleanup(false, None, None, true, now),
        Err(CleanupRefusal::NotFull)
    );
    assert_eq!(CleanupRefusal::NotFull.code(), "storage_not_full");
    assert_eq!(CleanupRefusal::NotFull.status(), 409);
    // Open from its start until just before its end, and never before its start (a clock set back).
    assert!(started.open_at(now));
    assert!(started.open_at(now + 30 * MIN - 1));
    assert!(!started.open_at(now + 30 * MIN));
    assert!(!started.open_at(now - 1));
}

#[test]
fn an_open_window_is_answered_as_it_is_and_never_extended() {
    let start = 1_950_000_000_000;
    let window = CleanupWindow {
        started_at: start,
        ends_at: start + 30 * MIN,
    };
    for now in [start, start + MIN, start + 30 * MIN - 1] {
        // Whoever asks, full or not (the window took the key away, so the label reads full still).
        for (full, operator) in [(true, false), (false, false), (true, true)] {
            assert_eq!(
                decide_cleanup(full, Some(window), Some(start), operator, now),
                Ok(CleanupStart::Running(window))
            );
        }
    }
}

#[test]
fn a_person_may_start_one_a_day_and_an_operators_window_isnt_counted() {
    let start = 1_950_000_000_000;
    let window = CleanupWindow {
        started_at: start,
        ends_at: start + 30 * MIN,
    };
    let next = start + DAY;
    // Over, but within the day: refused until 24 hours after the last start a person made.
    assert_eq!(
        decide_cleanup(true, Some(window), Some(start), false, start + 30 * MIN),
        Err(CleanupRefusal::TooSoon { retry_after: next })
    );
    assert_eq!(
        decide_cleanup(true, Some(window), Some(start), false, next - 1),
        Err(CleanupRefusal::TooSoon { retry_after: next })
    );
    assert_eq!(
        CleanupRefusal::TooSoon { retry_after: next }.code(),
        "storage_cleanup_too_soon"
    );
    assert!(matches!(
        decide_cleanup(true, Some(window), Some(start), false, next),
        Ok(CleanupStart::Started(_))
    ));
    // An operator may start one inside the day, and theirs doesn't move a person's next.
    assert!(matches!(
        decide_cleanup(true, Some(window), Some(start), true, start + 31 * MIN),
        Ok(CleanupStart::Started(_))
    ));
    let operators = CleanupWindow {
        started_at: start + 31 * MIN,
        ends_at: start + 61 * MIN,
    };
    assert_eq!(
        decide_cleanup(
            true,
            Some(operators),
            Some(start),
            false,
            start + 2 * 60 * MIN
        ),
        Err(CleanupRefusal::TooSoon { retry_after: next })
    );
    // Only operators' windows so far: a person may start one at once.
    assert!(matches!(
        decide_cleanup(true, Some(operators), None, false, start + 2 * 60 * MIN),
        Ok(CleanupStart::Started(_))
    ));
}

#[test]
fn a_clock_set_back_never_opens_a_window_early() {
    let start = 1_950_000_000_000;
    let window = CleanupWindow {
        started_at: start,
        ends_at: start + 30 * MIN,
    };
    // Read earlier than the last start: not open, and too soon until a day after that start.
    assert_eq!(
        decide_cleanup(true, Some(window), Some(start), false, start - DAY),
        Err(CleanupRefusal::TooSoon {
            retry_after: start + DAY
        })
    );
}

#[test]
fn a_windows_row_goes_once_the_daily_rule_no_longer_needs_it() {
    let start = 1_950_000_000_000;
    let window = CleanupWindow {
        started_at: start,
        ends_at: start + 30 * MIN,
    };
    assert!(!cleanup_forgotten(window, Some(start), start + 31 * MIN));
    assert!(!cleanup_forgotten(window, Some(start), start + DAY - 1));
    assert!(cleanup_forgotten(window, Some(start), start + DAY));
    // An operator's later window keeps the row until its own day is past, and a person's earlier start doesn't shorten it.
    let operators = CleanupWindow {
        started_at: start + 60 * MIN,
        ends_at: start + 90 * MIN,
    };
    assert!(!cleanup_forgotten(operators, Some(start), start + DAY));
    assert!(cleanup_forgotten(
        operators,
        Some(start),
        start + 60 * MIN + DAY
    ));
    assert!(cleanup_forgotten(operators, None, start + 60 * MIN + DAY));
    // A clock set back keeps it.
    assert!(!cleanup_forgotten(window, Some(start), start - 1));
}
