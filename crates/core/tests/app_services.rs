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
        retry_failed: false,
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
    // Slice 2: an upload tries a failed record again, under the same name; nothing else does.
    let retried = |state, sent| MakeFacts {
        retry_failed: true,
        ..with(state, sent)
    };
    assert_eq!(
        make_step(&retried(ResourceState::Failed, Some(1))),
        MakeStep::Retry
    );
    assert_eq!(
        make_step(&retried(ResourceState::Made, Some(1))),
        MakeStep::Done
    );
    assert_eq!(
        make_step(&retried(ResourceState::Creating, Some(1))),
        MakeStep::Settle
    );
    // Even for an upload, every hold comes first: nothing is tried again while the switch is off or Ship is off.
    assert_eq!(
        make_step(&MakeFacts {
            switched_on: false,
            ..retried(ResourceState::Failed, None)
        }),
        MakeStep::Hold(MakeHold::ServicesOff)
    );
    assert_eq!(
        make_step(&MakeFacts {
            ship_on: false,
            ..retried(ResourceState::Failed, None)
        }),
        MakeStep::Hold(MakeHold::ShipOff)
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

// --- Slice 2: rename, binding a release's script, the approval and the rollback rule --------------------------------

fn rename<'a>(from: &'a str, to: &'a str) -> Change<'a> {
    Change::Rename { from, to }
}

#[test]
fn a_rename_keeps_the_service_and_is_refused_by_its_own_codes() {
    let stored = [d1("ORDERS"), d1("AUDIT")];
    assert_eq!(
        change(&stored, rename("ORDERS", "SALES")),
        Ok(Outcome::Renamed)
    );
    // A disconnected service may be renamed too.
    let disconnected = [Service {
        state: ServiceState::Disconnected,
        ..d1("ORDERS")
    }];
    assert_eq!(
        change(&disconnected, rename("ORDERS", "SALES")),
        Ok(Outcome::Renamed)
    );
    // To the name it has: nothing to write.
    assert_eq!(
        change(&stored, rename("ORDERS", "ORDERS")),
        Ok(Outcome::Unchanged)
    );
    assert_eq!(
        change(&stored, rename("orders", "SALES")),
        Err(ServiceRefusal::NameInvalid)
    );
    assert_eq!(
        change(&stored, rename("ORDERS", "sales")),
        Err(ServiceRefusal::NameInvalid)
    );
    for reserved in ["STORE", "ASSETS", "PODSTER_X", "CF_X"] {
        assert_eq!(
            change(&stored, rename("ORDERS", reserved)),
            Err(ServiceRefusal::NameReserved),
            "{reserved}"
        );
    }
    assert_eq!(
        change(&stored, rename("NOPE", "SALES")),
        Err(ServiceRefusal::NotFound)
    );
    // Another service's name, or an app variable's: they all share `env`.
    assert_eq!(
        change(&stored, rename("ORDERS", "AUDIT")),
        Err(ServiceRefusal::NameTaken)
    );
    assert_eq!(
        app_service_change(
            &stored,
            &["SALES"],
            4,
            4,
            &[],
            NOW,
            &rename("ORDERS", "SALES")
        ),
        Err(ServiceRefusal::NameTaken)
    );
    // The version, before whether the name is held or taken.
    assert_eq!(
        app_service_change(&stored, &[], 4, 3, &[], NOW, &rename("NOPE", "AUDIT")),
        Err(ServiceRefusal::VersionConflict)
    );
    // A rename is a change: counted toward the day's 20, never toward the services' limit.
    let day = vec![NOW - 1; MAX_CHANGES_PER_DAY];
    assert_eq!(
        app_service_change(&stored, &[], 4, 4, &day, NOW, &rename("ORDERS", "SALES")),
        Err(ServiceRefusal::RateLimited)
    );
    assert_eq!(
        app_service_change(&stored, &[], 4, 4, &day, NOW, &rename("ORDERS", "ORDERS")),
        Ok(Outcome::Unchanged)
    );
}

const ID_A: &str = "0123abcd-4567-89ef-0123-456789abcdef";
const ID_B: &str = "fedcba98-7654-3210-fedc-ba9876543210";

fn up<'a>(binding: &'a str, state: ServiceState, made_id: Option<&'a str>) -> UploadService<'a> {
    UploadService {
        binding,
        state,
        made_id,
    }
}

#[test]
fn a_script_is_bound_to_every_connected_service_and_nothing_else() {
    use ServiceState::{Connected, Disconnected};
    assert_eq!(upload_services(&[]), Ok(vec![]));
    assert_eq!(
        upload_services(&[
            up("ORDERS", Connected, Some(ID_B)),
            up("AUDIT", Connected, Some(ID_A))
        ]),
        Ok(vec![
            ServiceBinding {
                name: "AUDIT",
                id: ID_A
            },
            ServiceBinding {
                name: "ORDERS",
                id: ID_B
            }
        ])
    );
    // Disconnected: bound to nothing, made or not.
    assert_eq!(
        upload_services(&[
            up("ORDERS", Disconnected, Some(ID_B)),
            up("AUDIT", Disconnected, None)
        ]),
        Ok(vec![])
    );
    // Connected and not made: the release fails, and nothing is bound.
    assert_eq!(
        upload_services(&[up("ORDERS", Connected, None)]),
        Err(UploadServicesRefusal::NotMade)
    );
    assert_eq!(UploadServicesRefusal::NotMade.code(), "service_not_made");
    // Anything not of the room's form binds nothing.
    for bad in [
        vec![up("orders", Connected, Some(ID_A))],
        vec![up("STORE", Connected, Some(ID_A))],
        vec![up("ORDERS", Connected, Some("not-an-id"))],
        vec![up("ORDERS", Connected, Some(&ID_A.to_uppercase()))],
        vec![
            up("ORDERS", Connected, Some(ID_A)),
            up("AUDIT", Connected, Some(ID_A)),
        ],
        vec![
            up("ORDERS", Connected, Some(ID_A)),
            up("ORDERS", Connected, Some(ID_B)),
        ],
    ] {
        assert_eq!(
            upload_services(&bad),
            Err(UploadServicesRefusal::Malformed),
            "{bad:?}"
        );
    }
}

#[test]
fn the_metadata_binds_store_then_services_then_variables_and_no_name_twice() {
    use podster_core::app_env::EnvBinding;
    use podster_core::app_store::{
        script_bindings_json, script_bindings_with_services, Binding, StoreKind,
    };
    let store = Binding {
        kind: StoreKind::D1,
        id: ID_A.to_owned(),
    };
    let orders = ServiceBinding {
        name: "ORDERS",
        id: ID_B,
    };
    let tz = EnvBinding {
        name: "TZ",
        text: "UTC",
    };
    assert_eq!(
        script_bindings_with_services(Some(&store), &[orders], &[tz]).as_deref(),
        Some(
            format!(
                r#"[{{"type":"d1","name":"STORE","id":"{ID_A}"}},{{"type":"d1","name":"ORDERS","id":"{ID_B}"}},{{"type":"plain_text","name":"TZ","text":"UTC"}}]"#
            )
            .as_str()
        )
    );
    assert_eq!(
        script_bindings_with_services(None, &[orders], &[]).as_deref(),
        Some(format!(r#"[{{"type":"d1","name":"ORDERS","id":"{ID_B}"}}]"#).as_str())
    );
    // Without services, exactly as before.
    for (binding, env) in [
        (None, vec![]),
        (Some(&store), vec![]),
        (None, vec![tz]),
        (Some(&store), vec![tz]),
    ] {
        assert_eq!(
            script_bindings_with_services(binding, &[], &env),
            script_bindings_json(binding, &env)
        );
    }
    assert_eq!(
        script_bindings_with_services(None, &[], &[]).as_deref(),
        Some("[]")
    );
    // A name bound twice across the parts, or the store's database bound again as a service: nothing is sent.
    let clash = EnvBinding {
        name: "ORDERS",
        text: "x",
    };
    assert_eq!(
        script_bindings_with_services(None, &[orders], &[clash]),
        None
    );
    let store_again = ServiceBinding {
        name: "ORDERS",
        id: ID_A,
    };
    assert_eq!(
        script_bindings_with_services(Some(&store), &[store_again], &[]),
        None
    );
    assert_eq!(
        service_entries_json(&[orders, orders]),
        None,
        "one service twice"
    );
    assert_eq!(
        service_entries_json(&[ServiceBinding {
            name: "STORE",
            id: ID_B
        }]),
        None
    );
}

#[test]
fn an_approval_names_the_services_version_it_was_shown() {
    assert_eq!(approval_services(3, true, Some(3)), Ok(()));
    assert_eq!(approval_services(3, false, None), Ok(()));
    assert_eq!(
        approval_services(3, true, None),
        Err(ApprovalServicesRefusal::Missing)
    );
    assert_eq!(
        approval_services(3, true, Some(2)),
        Err(ApprovalServicesRefusal::Changed)
    );
    assert_eq!(
        approval_services(3, false, Some(2)),
        Err(ApprovalServicesRefusal::Changed)
    );
    assert_eq!(ApprovalServicesRefusal::Missing.code(), "invalid_argument");
    assert_eq!(
        ApprovalServicesRefusal::Changed.code(),
        "release_services_changed"
    );
}

#[test]
fn a_rollback_switches_back_only_while_every_kept_binding_still_holds() {
    let orders = ServiceBinding {
        name: "ORDERS",
        id: ID_A,
    };
    let audit = ServiceBinding {
        name: "AUDIT",
        id: ID_B,
    };
    assert!(kept_services_hold(Some(&[]), &[]));
    assert!(kept_services_hold(Some(&[orders]), &[orders]));
    // One added since: the kept script never named it.
    assert!(kept_services_hold(Some(&[orders]), &[orders, audit]));
    // Disconnected (or deleted) since.
    assert!(!kept_services_hold(Some(&[orders, audit]), &[orders]));
    // Renamed since.
    let renamed = ServiceBinding {
        name: "SALES",
        id: ID_A,
    };
    assert!(!kept_services_hold(Some(&[orders]), &[renamed]));
    // Given another database since.
    let other = ServiceBinding {
        name: "ORDERS",
        id: ID_B,
    };
    assert!(!kept_services_hold(Some(&[orders]), &[other]));
    // A record that can't be read never holds.
    assert!(!kept_services_hold(None, &[]));
}

// --- Slice 3: deleting a service, its databases' deletion, and stores in the ledger ---------------------------------

#[test]
fn a_delete_names_the_service_twice_and_is_refused_while_anything_is_bound() {
    let stored = [d1("ORDERS"), d1("AUDIT")];
    // Passes: the name typed again exactly, the version read, a service the room has, nothing bound.
    assert_eq!(
        app_service_delete(&stored, "ORDERS", "ORDERS", 4, 4, false),
        Ok(())
    );
    // Each refusal, beside the one change that passes it.
    assert_eq!(
        app_service_delete(&stored, "orders", "orders", 4, 4, false),
        Err(DeleteRefusal::NameInvalid)
    );
    assert_eq!(
        app_service_delete(&stored, "ORDERS", "orders", 4, 4, false),
        Err(DeleteRefusal::ConfirmMismatch)
    );
    assert_eq!(
        app_service_delete(&stored, "ORDERS", "ORDERS ", 4, 4, false),
        Err(DeleteRefusal::ConfirmMismatch)
    );
    assert_eq!(
        app_service_delete(&stored, "ORDERS", "ORDERS", 5, 4, false),
        Err(DeleteRefusal::VersionConflict)
    );
    assert_eq!(
        app_service_delete(&stored, "CARTS", "CARTS", 4, 4, false),
        Err(DeleteRefusal::NotFound)
    );
    assert_eq!(
        app_service_delete(&stored, "ORDERS", "ORDERS", 4, 4, true),
        Err(DeleteRefusal::StillBound)
    );
    // Order: a mismatch is told before the version, the version before the name's presence, presence before bound.
    assert_eq!(
        app_service_delete(&stored, "CARTS", "X", 5, 4, true),
        Err(DeleteRefusal::ConfirmMismatch)
    );
    assert_eq!(
        app_service_delete(&stored, "CARTS", "CARTS", 5, 4, true),
        Err(DeleteRefusal::VersionConflict)
    );
    assert_eq!(
        app_service_delete(&stored, "CARTS", "CARTS", 4, 4, true),
        Err(DeleteRefusal::NotFound)
    );
    for (refusal, code, status) in [
        (DeleteRefusal::NameInvalid, "service_name_invalid", 400),
        (DeleteRefusal::ConfirmMismatch, "invalid_argument", 400),
        (DeleteRefusal::VersionConflict, "version_conflict", 409),
        (DeleteRefusal::NotFound, "not_found", 404),
        (DeleteRefusal::StillBound, "service_still_bound", 409),
    ] {
        assert_eq!((refusal.code(), refusal.status()), (code, status));
    }
}

#[test]
fn deletion_causes_round_trip() {
    for cause in DeletionCause::ALL {
        assert_eq!(DeletionCause::parse(cause.code()), Some(cause));
    }
    assert_eq!(DeletionCause::parse("other"), None);
}

const NAME: &str = "podster-svc-00112233445566778899aabbccddeeff";

fn record<'a>(id: Option<&'a str>, sent: Option<i64>) -> DeletionRecord<'a> {
    DeletionRecord {
        name: NAME,
        id,
        create_sent_at: sent,
        first_gone_at: None,
        gone_at: None,
        place_released: false,
    }
}

#[test]
fn the_deletion_job_settles_first_then_deletes_only_what_the_room_recorded() {
    // Never sent a create: nothing was made, so its place goes back and it is gone at once.
    assert_eq!(deletion_step(&record(None, None)), DeletionStep::NeverSent);
    // Sent and unsettled: a whole list by its name first.
    assert_eq!(deletion_step(&record(None, Some(1))), DeletionStep::List);
    assert!(DeletionStep::List.settles() && DeletionStep::NeverSent.settles());
    // Made: deleted by its ID, and once read gone, read again only.
    assert_eq!(
        deletion_step(&record(Some(ID_A), Some(1))),
        DeletionStep::Delete(ID_A.into())
    );
    assert!(!DeletionStep::Delete(ID_A.into()).settles());
    let noted = DeletionRecord {
        first_gone_at: Some(5),
        ..record(Some(ID_A), Some(1))
    };
    assert_eq!(deletion_step(&noted), DeletionStep::Read(ID_A.into()));
    // Gone: its place given back once, then nothing.
    let gone = DeletionRecord {
        gone_at: Some(9),
        ..noted
    };
    assert_eq!(deletion_step(&gone), DeletionStep::GiveBackPlace);
    assert_eq!(
        deletion_step(&DeletionRecord {
            place_released: true,
            ..gone
        }),
        DeletionStep::Nothing
    );
    // Not of the room's form: nothing is sent.
    assert_eq!(
        deletion_step(&DeletionRecord {
            name: "podster-store-00112233445566778899aabbccddeeff",
            ..record(Some(ID_A), Some(1))
        }),
        DeletionStep::Malformed
    );
    assert_eq!(
        deletion_step(&DeletionRecord {
            name: "orders-db",
            ..record(None, Some(1))
        }),
        DeletionStep::Malformed
    );
    assert_eq!(
        deletion_step(&record(
            Some("0123ABCD-4567-89EF-0123-456789ABCDEF"),
            Some(1)
        )),
        DeletionStep::Malformed
    );
}

#[test]
fn stores_count_toward_the_deployment_cap_and_the_ceiling() {
    // 52 databases at 48 cents fit under 25 USD; the 53rd doesn't, whatever kind the others are.
    assert_eq!(ledger_allows_with_stores(51, 0), Ok(()));
    assert_eq!(ledger_allows_with_stores(0, 51), Ok(()));
    assert_eq!(ledger_allows_with_stores(26, 25), Ok(()));
    assert_eq!(
        ledger_allows_with_stores(26, 26),
        Err(LedgerRefusal::SpendCeiling)
    );
    assert_eq!(
        ledger_allows_with_stores(0, 200),
        Err(LedgerRefusal::DeploymentCap)
    );
    assert_eq!(
        ledger_allows_with_stores(u64::MAX, u64::MAX),
        Err(LedgerRefusal::DeploymentCap)
    );
}

#[test]
fn no_reservation_until_the_deployments_stores_are_counted() {
    // Ruling 117, F-2: before a whole walk has noted every store, even an empty ledger reserves nothing.
    for (services, stores) in [(0, 0), (1, 0), (0, 51), (51, 0), (200, 200)] {
        assert_eq!(
            reserve_allows(services, stores, false),
            Err(LedgerRefusal::StoresUncounted),
            "{services} {stores}"
        );
    }
    assert_eq!(LedgerRefusal::StoresUncounted.code(), "stores_uncounted");
    // Once counted, the deployment cap and the ceiling decide as before, stores included.
    assert_eq!(reserve_allows(0, 0, true), Ok(()));
    assert_eq!(reserve_allows(26, 25, true), Ok(()));
    assert_eq!(
        reserve_allows(26, 26, true),
        Err(LedgerRefusal::SpendCeiling)
    );
    assert_eq!(
        reserve_allows(0, 200, true),
        Err(LedgerRefusal::DeploymentCap)
    );
}

#[test]
fn a_service_database_is_read_by_its_own_name_form() {
    use podster_core::app_store::{read_service, StoreRead};
    let ok = Envelope {
        status: 200,
        success: Some(true),
        errors: Some(vec![]),
    };
    let found = Described {
        id: Some(ID_A),
        name: Some(NAME),
    };
    assert_eq!(read_service(&ok, &found, ID_A, NAME), StoreRead::Present);
    let gone = Envelope {
        status: 404,
        success: Some(false),
        errors: Some(vec![7404]),
    };
    let none = Described {
        id: None,
        name: None,
    };
    assert_eq!(read_service(&gone, &none, ID_A, NAME), StoreRead::Gone);
    // A store's name, or another ID described, is never read as either.
    let store = "podster-store-00112233445566778899aabbccddeeff";
    assert_eq!(read_service(&gone, &none, ID_A, store), StoreRead::Unknown);
    assert_eq!(read_service(&ok, &found, ID_B, NAME), StoreRead::Unknown);
}
