#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use podster_core::org_delete::{
    decide_org_delete, decide_org_restore, erase_at, erase_due, OrgDeleteRefusal, OrgDeleteState,
    OrgRestoreFacts, OrgRestoreRefusal, DELETED_ORG_KEPT_MS, MAX_AGENTS_DISCONNECTED,
    ORG_DELETED_NOTICE,
};

fn state<'a>(name: &'a str, typed: &'a str) -> OrgDeleteState<'a> {
    OrgDeleteState {
        name,
        confirm_name: typed,
        rooms_held: 0,
        agents: 0,
        deleted: false,
    }
}

#[test]
fn the_exact_name_and_no_workrooms_let_a_delete_go_ahead() {
    assert_eq!(decide_org_delete(&state("Acme", "Acme")), Ok(()));
}

#[test]
fn any_other_name_is_a_mismatch() {
    for typed in ["", "acme", "Acme ", " Acme", "Acm"] {
        assert_eq!(
            decide_org_delete(&state("Acme", typed)),
            Err(OrgDeleteRefusal::NameMismatch),
            "{typed:?}"
        );
    }
}

#[test]
fn any_workroom_left_refuses_and_a_wrong_name_is_said_first() {
    let held = OrgDeleteState {
        rooms_held: 1,
        ..state("Acme", "Acme")
    };
    assert_eq!(
        decide_org_delete(&held),
        Err(OrgDeleteRefusal::HasWorkrooms)
    );
    let mistyped = OrgDeleteState {
        rooms_held: 2,
        ..state("Acme", "acme")
    };
    assert_eq!(
        decide_org_delete(&mistyped),
        Err(OrgDeleteRefusal::NameMismatch)
    );
}

#[test]
fn an_organization_already_deleted_says_so() {
    let gone = OrgDeleteState {
        deleted: true,
        ..state("Acme", "Acme")
    };
    assert_eq!(
        decide_org_delete(&gone),
        Err(OrgDeleteRefusal::AlreadyDeleted)
    );
}

#[test]
fn more_agents_than_one_delete_disconnects_is_refused() {
    let at = OrgDeleteState {
        agents: MAX_AGENTS_DISCONNECTED,
        ..state("Acme", "Acme")
    };
    assert_eq!(decide_org_delete(&at), Ok(()));
    let over = OrgDeleteState {
        agents: MAX_AGENTS_DISCONNECTED + 1,
        ..at
    };
    assert_eq!(
        decide_org_delete(&over),
        Err(OrgDeleteRefusal::TooManyAgents)
    );
}

#[test]
fn refusals_carry_their_codes() {
    assert_eq!(
        OrgDeleteRefusal::AlreadyDeleted.code(),
        "organization_deleted"
    );
    assert_eq!(OrgDeleteRefusal::NameMismatch.code(), "name_mismatch");
    assert_eq!(
        OrgDeleteRefusal::HasWorkrooms.code(),
        "organization_has_workrooms"
    );
    assert_eq!(OrgDeleteRefusal::TooManyAgents.code(), "limit_exceeded");
    assert_eq!(OrgDeleteRefusal::HasWorkrooms.status(), 409);
    assert_eq!(
        OrgRestoreRefusal::WindowClosed.code(),
        "restore_window_closed"
    );
    assert_eq!(OrgRestoreRefusal::NotDeleted.code(), "invalid_transition");
}

#[test]
fn erasure_is_seven_days_on() {
    assert_eq!(DELETED_ORG_KEPT_MS, 604_800_000);
    assert_eq!(erase_at(1_000), 1_000 + DELETED_ORG_KEPT_MS);
    assert!(!erase_due(1_000, 1_000 + DELETED_ORG_KEPT_MS - 1));
    assert!(erase_due(1_000, 1_000 + DELETED_ORG_KEPT_MS));
    assert_eq!(erase_at(i64::MAX), i64::MAX);
}

#[test]
fn a_restore_is_within_the_window_and_before_erasure() {
    let deleted = OrgRestoreFacts {
        deleted: true,
        deleted_at: Some(1_000),
        erased: false,
    };
    assert_eq!(decide_org_restore(&deleted, 1_000), Ok(()));
    assert_eq!(
        decide_org_restore(&deleted, 1_000 + DELETED_ORG_KEPT_MS - 1),
        Ok(())
    );
    assert_eq!(
        decide_org_restore(&deleted, 1_000 + DELETED_ORG_KEPT_MS),
        Err(OrgRestoreRefusal::WindowClosed)
    );
    let erased = OrgRestoreFacts {
        erased: true,
        ..deleted
    };
    assert_eq!(
        decide_org_restore(&erased, 2_000),
        Err(OrgRestoreRefusal::WindowClosed)
    );
    let active = OrgRestoreFacts {
        deleted: false,
        deleted_at: None,
        erased: false,
    };
    assert_eq!(
        decide_org_restore(&active, 2_000),
        Err(OrgRestoreRefusal::NotDeleted)
    );
}

#[test]
fn the_notice_is_the_owners_words() {
    assert_eq!(ORG_DELETED_NOTICE, "Your organization is deleted now, and nothing can act for it. Podster's operators can restore it for 7 days. After that its details are erased, though Cloudflare keeps a backup of its records for up to 30 more days.");
}
