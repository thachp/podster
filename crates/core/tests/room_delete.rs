#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use podster_core::room_delete::{
    decide_room_delete, erase_at, erase_due, RoomDeleteFacts, RoomDeleteRefusal,
    DELETED_ROOM_KEPT_MS, ROOM_DELETED_NOTICE,
};

fn facts<'a>(name: &'a str, typed: &'a str) -> RoomDeleteFacts<'a> {
    RoomDeleteFacts {
        name,
        confirm_name: typed,
        suspended: false,
        deleted: false,
    }
}

#[test]
fn the_exact_name_lets_a_delete_go_ahead() {
    assert_eq!(
        decide_room_delete(&facts("Billing v2", "Billing v2")),
        Ok(())
    );
}

#[test]
fn any_other_name_is_a_mismatch() {
    for typed in [
        "",
        "billing v2",
        "Billing v2 ",
        " Billing v2",
        "Billing  v2",
        "Billing",
    ] {
        assert_eq!(
            decide_room_delete(&facts("Billing v2", typed)),
            Err(RoomDeleteRefusal::NameMismatch),
            "{typed:?}"
        );
    }
}

#[test]
fn a_suspended_room_waits_for_moderation_whatever_was_typed() {
    let suspended = RoomDeleteFacts {
        suspended: true,
        ..facts("Billing v2", "Billing v2")
    };
    assert_eq!(
        decide_room_delete(&suspended),
        Err(RoomDeleteRefusal::Suspended)
    );
    let wrong = RoomDeleteFacts {
        suspended: true,
        ..facts("Billing v2", "nope")
    };
    assert_eq!(
        decide_room_delete(&wrong),
        Err(RoomDeleteRefusal::Suspended)
    );
}

#[test]
fn a_deleted_room_is_not_found() {
    let gone = RoomDeleteFacts {
        deleted: true,
        suspended: true,
        ..facts("Billing v2", "Billing v2")
    };
    assert_eq!(
        decide_room_delete(&gone),
        Err(RoomDeleteRefusal::AlreadyDeleted)
    );
}

#[test]
fn refusals_have_the_contract_codes() {
    assert_eq!(RoomDeleteRefusal::NameMismatch.code(), "name_mismatch");
    assert_eq!(RoomDeleteRefusal::NameMismatch.status(), 409);
    assert_eq!(RoomDeleteRefusal::Suspended.code(), "workspace_suspended");
    assert_eq!(RoomDeleteRefusal::Suspended.status(), 409);
    assert_eq!(
        RoomDeleteRefusal::AlreadyDeleted.code(),
        "workspace_not_found"
    );
    assert_eq!(RoomDeleteRefusal::AlreadyDeleted.status(), 404);
}

#[test]
fn data_is_kept_seven_days_then_erased() {
    assert_eq!(DELETED_ROOM_KEPT_MS, 604_800_000);
    let deleted_at = 1_800_000_000_000;
    assert_eq!(erase_at(deleted_at), deleted_at + DELETED_ROOM_KEPT_MS);
    assert!(!erase_due(deleted_at, deleted_at));
    assert!(!erase_due(deleted_at, erase_at(deleted_at) - 1));
    assert!(erase_due(deleted_at, erase_at(deleted_at)));
    assert!(erase_due(deleted_at, erase_at(deleted_at) + 1));
    assert_eq!(erase_at(i64::MAX), i64::MAX);
}

#[test]
fn a_deleted_room_is_restorable_until_its_erasure_is_due() {
    use podster_core::room_delete::{decide_room_restore, RoomRestoreFacts, RoomRestoreRefusal};
    let at = 1_800_000_000_000;
    let deleted = RoomRestoreFacts {
        deleted: true,
        deleted_at: Some(at),
        erased: false,
    };
    assert_eq!(decide_room_restore(&deleted, at), Ok(()));
    assert_eq!(decide_room_restore(&deleted, erase_at(at) - 1), Ok(()));
    assert_eq!(
        decide_room_restore(&deleted, erase_at(at)),
        Err(RoomRestoreRefusal::WindowClosed)
    );
    let erased = RoomRestoreFacts {
        erased: true,
        ..deleted
    };
    assert_eq!(
        decide_room_restore(&erased, at),
        Err(RoomRestoreRefusal::WindowClosed)
    );
    for live in [
        RoomRestoreFacts {
            deleted: false,
            deleted_at: None,
            erased: false,
        },
        RoomRestoreFacts {
            deleted: false,
            ..deleted
        },
        RoomRestoreFacts {
            deleted_at: None,
            ..deleted
        },
    ] {
        assert_eq!(
            decide_room_restore(&live, at),
            Err(RoomRestoreRefusal::NotDeleted)
        );
    }
    assert_eq!(
        RoomRestoreRefusal::WindowClosed.code(),
        "restore_window_closed"
    );
    assert_eq!(RoomRestoreRefusal::NotDeleted.code(), "invalid_transition");
    assert_eq!(RoomRestoreRefusal::WindowClosed.status(), 409);
}

#[test]
fn a_deleted_room_is_described_in_the_owners_words_exactly() {
    // The owner's approval of 2026-11-29 (decision 276). `packages/contracts/check.mjs` holds the contract's and the web's
    // copies to this one.
    assert_eq!(
        ROOM_DELETED_NOTICE,
        "Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good."
    );
}
