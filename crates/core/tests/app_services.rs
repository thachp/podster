#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Managed app services, slice 1 (decision 279; docs/spec/MANAGED-SERVICES-BUILD.md): names, limits, what a change does,
//! the deployment's ledger and its spend ceiling, the database's name, and the steps of making one. Each refusal is shown
//! beside the one change that makes it pass (review standard 2).

use podster_core::app_services::*;
use podster_core::app_store::{create_answer, CreateAnswer, Described, Envelope};

const NOW: i64 = 10 * CHANGE_WINDOW_MS;

fn d1(binding: &str) -> Service<'_> {
    Service {
        binding,
        kind: ServiceKind::D1,
        state: ServiceState::Connected,
    }
}

fn add(binding: &str) -> Change<'_> {
    Change::Add {
        binding,
        kind: ServiceKind::D1,
    }
}

fn change(stored: &[Service<'_>], c: Change<'_>) -> Result<Outcome, ServiceRefusal> {
    app_service_change(stored, &[], 4, 4, &[], NOW, &c)
}

#[test]
fn only_d1_is_offered() {
    assert_eq!(ServiceKind::parse("d1"), Ok(ServiceKind::D1));
    for named in ["kv", "r2", "queue", "durable_object"] {
        assert_eq!(
            ServiceKind::parse(named),
            Err(ServiceRefusal::KindUnavailable),
            "{named}"
        );
    }
    for other in ["", "D1", "sql", "postgres"] {
        assert_eq!(
            ServiceKind::parse(other),
            Err(ServiceRefusal::InvalidArgument),
            "{other}"
        );
    }
}

#[test]
fn a_name_follows_the_variables_form_and_reservations() {
    assert_eq!(change(&[], add("ORDERS")), Ok(Outcome::Added));
    for bad in ["orders", "1ORDERS", "OR-DERS", "", &"A".repeat(65)] {
        assert_eq!(
            change(&[], add(bad)),
            Err(ServiceRefusal::NameInvalid),
            "{bad}"
        );
    }
    for reserved in [
        "STORE",
        "ASSETS",
        "PODSTER_DB",
        "CF_DB",
        "CLOUDFLARE_X",
        "WORKERS_X",
    ] {
        assert_eq!(
            change(&[], add(reserved)),
            Err(ServiceRefusal::NameReserved),
            "{reserved}"
        );
        // A reserved name can't be held, so disconnecting one is not found, not reserved.
        assert_eq!(
            change(&[], Change::Disconnect(reserved)),
            Err(ServiceRefusal::NotFound)
        );
    }
}

#[test]
fn a_name_is_shared_with_the_app_variables_and_other_services() {
    let stored = [d1("ORDERS")];
    assert_eq!(
        change(&stored, add("ORDERS")),
        Err(ServiceRefusal::NameTaken)
    );
    assert_eq!(
        app_service_change(&[], &["AUDIT"], 0, 0, &[], NOW, &add("AUDIT")),
        Err(ServiceRefusal::NameTaken)
    );
    assert_eq!(
        app_service_change(&[], &["OTHER"], 0, 0, &[], NOW, &add("AUDIT")),
        Ok(Outcome::Added)
    );
    assert!(!variable_name_free("ORDERS", &["ORDERS"]));
    assert!(variable_name_free("API_BASE", &["ORDERS"]));
}

#[test]
fn the_version_must_be_the_one_read() {
    assert_eq!(
        app_service_change(&[], &[], 4, 3, &[], NOW, &add("ORDERS")),
        Err(ServiceRefusal::VersionConflict)
    );
    assert_eq!(
        app_service_change(&[], &[], 4, 4, &[], NOW, &add("ORDERS")),
        Ok(Outcome::Added)
    );
}

#[test]
fn three_databases_an_app_with_store_counted_and_disconnected_ones_too() {
    assert_eq!(MAX_DATABASES_PER_APP, 3);
    assert_eq!(MAX_SERVICES, 2);
    let one = [d1("ORDERS")];
    assert_eq!(change(&one, add("AUDIT")), Ok(Outcome::Added));
    let mut two = [d1("ORDERS"), d1("AUDIT")];
    assert_eq!(change(&two, add("THIRD")), Err(ServiceRefusal::Limit));
    two[1].state = ServiceState::Disconnected;
    assert_eq!(change(&two, add("THIRD")), Err(ServiceRefusal::Limit));
}

#[test]
fn disconnect_and_reconnect_keep_the_service_and_repeat_as_unchanged() {
    let mut stored = [d1("ORDERS")];
    assert_eq!(
        change(&stored, Change::Disconnect("ORDERS")),
        Ok(Outcome::Disconnected)
    );
    assert_eq!(
        change(&stored, Change::Reconnect("ORDERS")),
        Ok(Outcome::Unchanged)
    );
    stored[0].state = ServiceState::Disconnected;
    assert_eq!(
        change(&stored, Change::Disconnect("ORDERS")),
        Ok(Outcome::Unchanged)
    );
    assert_eq!(
        change(&stored, Change::Reconnect("ORDERS")),
        Ok(Outcome::Reconnected)
    );
    assert_eq!(
        change(&stored, Change::Reconnect("AUDIT")),
        Err(ServiceRefusal::NotFound)
    );
}

#[test]
fn twenty_changes_a_rolling_day() {
    let full: Vec<i64> = (0..MAX_CHANGES_PER_DAY as i64)
        .map(|n| NOW - n * 1000)
        .collect();
    assert_eq!(
        app_service_change(&[], &[], 0, 0, &full, NOW, &add("ORDERS")),
        Err(ServiceRefusal::RateLimited)
    );
    // An unchanged ask isn't counted, so it passes a full day.
    let stored = [d1("ORDERS")];
    assert_eq!(
        app_service_change(&stored, &[], 0, 0, &full, NOW, &Change::Reconnect("ORDERS")),
        Ok(Outcome::Unchanged)
    );
    // A day later the oldest has left the window.
    let older: Vec<i64> = full.iter().map(|at| at - CHANGE_WINDOW_MS + 500).collect();
    assert_eq!(
        app_service_change(&[], &[], 0, 0, &older, NOW, &add("ORDERS")),
        Ok(Outcome::Added)
    );
}

#[test]
fn refusal_codes_and_statuses() {
    let all = [
        (ServiceRefusal::NameInvalid, "service_name_invalid", 400),
        (ServiceRefusal::NameReserved, "service_name_reserved", 400),
        (ServiceRefusal::NameTaken, "service_name_taken", 409),
        (ServiceRefusal::Limit, "service_limit", 409),
        (
            ServiceRefusal::KindUnavailable,
            "service_kind_unavailable",
            409,
        ),
        (ServiceRefusal::RateLimited, "service_rate_limited", 429),
        (ServiceRefusal::VersionConflict, "version_conflict", 409),
        (ServiceRefusal::NotFound, "not_found", 404),
        (ServiceRefusal::InvalidArgument, "invalid_argument", 400),
    ];
    for (refusal, code, status) in all {
        assert_eq!((refusal.code(), refusal.status()), (code, status));
    }
}

#[test]
fn the_ledger_holds_the_owners_ceiling_before_the_deployment_cap() {
    assert_eq!(SPEND_CEILING_CENTS, 2_500);
    // 52 databases commit 24.96 USD a month; a 53rd would commit 25.44.
    let most = SPEND_CEILING_CENTS / DATABASE_MONTHLY_CENTS;
    assert_eq!(most, 52);
    assert_eq!(ledger_allows(0), Ok(()));
    assert_eq!(ledger_allows(most - 1), Ok(()));
    assert_eq!(ledger_allows(most), Err(LedgerRefusal::SpendCeiling));
    assert!(committed_cents(most) <= SPEND_CEILING_CENTS);
    assert!(committed_cents(most + 1) > SPEND_CEILING_CENTS);
    // The deployment cap is checked first, and is far above what the ceiling allows today.
    assert_eq!(
        ledger_allows(DEPLOYMENT_DATABASES),
        Err(LedgerRefusal::DeploymentCap)
    );
    assert_eq!(ledger_allows(u64::MAX), Err(LedgerRefusal::DeploymentCap));
    // The per-database figure is the storage cap at 0.75 USD a GB-month plus 0.10 USD a database, rounded up.
    assert_eq!(MAX_DATABASE_BYTES, 500_000_000);
    const { assert!(DATABASE_MONTHLY_CENTS * 10 >= 375 + 100) };
}

#[test]
fn a_database_name_is_random_and_says_nothing_of_the_room() {
    let name = resource_name(0xabc);
    assert_eq!(name, format!("podster-svc-{}abc", "0".repeat(29)));
    assert!(is_resource_name(&name));
    assert!(is_resource_name(&resource_name(u128::MAX)));
    for bad in [
        "podster-svc-",
        "podster-svc-ABC00000000000000000000000000000",
        &format!("podster-store-{}", "0".repeat(32)),
        &format!("podster-svc-{}", "0".repeat(33)),
    ] {
        assert!(!is_resource_name(bad), "{bad}");
    }
}

#[test]
fn a_create_of_a_service_name_is_read_as_a_stores_is() {
    let name = resource_name(7);
    let id = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
    let ok = Envelope {
        status: 200,
        success: Some(true),
        errors: Some(vec![]),
    };
    assert_eq!(
        create_answer(
            &ok,
            &Described {
                id: Some(id),
                name: Some(&name)
            },
            &name
        ),
        CreateAnswer::Made(id.to_owned())
    );
    let refused = Envelope {
        status: 403,
        success: Some(false),
        errors: Some(vec![10000]),
    };
    assert_eq!(
        create_answer(&refused, &Described::default(), &name),
        CreateAnswer::Refused
    );
    // A name that is neither a store's nor a service's is never counted made or refused.
    assert_eq!(
        create_answer(
            &ok,
            &Described {
                id: Some(id),
                name: Some("mine")
            },
            "mine"
        ),
        CreateAnswer::Unknown
    );
}

fn facts() -> MakeFacts {
    MakeFacts {
        switched_on: true,
        provider_configured: true,
        service: Some(ServiceState::Connected),
        room_open: true,
        app_unsuspended: true,
        ship_on: true,
        record: None,
    }
}

#[test]
fn nothing_is_made_while_the_switch_is_off_whatever_else_holds() {
    assert_eq!(make_step(&facts()), MakeStep::Draw);
    let off = MakeFacts {
        switched_on: false,
        ..facts()
    };
    assert_eq!(make_step(&off), MakeStep::Hold(MakeHold::ServicesOff));
    let off_and_more = MakeFacts {
        switched_on: false,
        provider_configured: false,
        service: None,
        room_open: false,
        ..facts()
    };
    assert_eq!(
        make_step(&off_and_more),
        MakeStep::Hold(MakeHold::ServicesOff)
    );
}

#[test]
fn each_hold_in_its_order() {
    let cases = [
        (
            MakeFacts {
                service: None,
                ..facts()
            },
            MakeHold::NoService,
        ),
        (
            MakeFacts {
                service: Some(ServiceState::Disconnected),
                ..facts()
            },
            MakeHold::Disconnected,
        ),
        (
            MakeFacts {
                room_open: false,
                ..facts()
            },
            MakeHold::RoomClosed,
        ),
        (
            MakeFacts {
                app_unsuspended: false,
                ..facts()
            },
            MakeHold::AppSuspended,
        ),
        (
            MakeFacts {
                ship_on: false,
                ..facts()
            },
            MakeHold::ShipOff,
        ),
        (
            MakeFacts {
                provider_configured: false,
                ..facts()
            },
            MakeHold::ProviderMissing,
        ),
    ];
    for (f, hold) in cases {
        assert_eq!(make_step(&f), MakeStep::Hold(hold), "{hold:?}");
    }
    // A closed room with Ship off holds as closed: the earlier reason wins.
    assert_eq!(
        make_step(&MakeFacts {
            room_open: false,
            ship_on: false,
            ..facts()
        }),
        MakeStep::Hold(MakeHold::RoomClosed)
    );
}

#[test]
fn a_record_decides_the_step_once_everything_holds() {
    let with = |state, sent| MakeFacts {
        record: Some(ResourceRecord {
            state,
            create_sent_at: sent,
        }),
        ..facts()
    };
    assert_eq!(
        make_step(&with(ResourceState::Creating, None)),
        MakeStep::Reserve
    );
    assert_eq!(
        make_step(&with(ResourceState::Creating, Some(1))),
        MakeStep::Settle
    );
    assert_eq!(
        make_step(&with(ResourceState::Made, Some(1))),
        MakeStep::Done
    );
    assert_eq!(
        make_step(&with(ResourceState::Failed, None)),
        MakeStep::Hold(MakeHold::Failed)
    );
}

#[test]
fn states_and_failures_round_trip() {
    for state in ResourceState::ALL {
        assert_eq!(ResourceState::parse(state.code()), Some(state));
    }
    for failure in ResourceFailure::ALL {
        assert_eq!(ResourceFailure::parse(failure.code()), Some(failure));
    }
    for state in ServiceState::ALL {
        assert_eq!(ServiceState::parse(state.name()), Some(state));
    }
    assert_eq!(
        ResourceFailure::QuotaExceeded.code(),
        "service_quota_exceeded"
    );
    assert_eq!(
        ResourceFailure::CreateFailed.code(),
        "service_create_failed"
    );
    assert_eq!(MakeHold::ALL.len(), 8);
}
