#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may turn a room's Ship on or off, and who is told who turned it off (issue 891, ruling 23): people only.

use podster_policy::ship::*;
use podster_policy::*;
use PrincipalKind::*;

fn with(id: &str, kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role,
        scopes,
    }
}

fn plain(id: &str, kind: PrincipalKind, role: Role) -> Caller {
    with(id, kind, role, Scopes::for_role(role, false))
}

#[test]
fn only_a_human_owner_or_admin_turns_ship_on_or_off_never_an_agent() {
    assert!(may_switch_ship(&plain("o", Person, Role::Owner)));
    assert!(may_switch_ship(&plain("ad", Person, Role::Admin)));
    for who in [
        with("c", Person, Role::Member, Scopes::COORDINATOR),
        plain("m", Person, Role::Member),
        plain("g", Person, Role::Guest),
        plain("x", Person, Role::None),
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Admin, Scopes::COORDINATOR),
        plain("a", Agent, Role::Member),
        plain("a", Agent, Role::Guest),
    ] {
        assert!(!may_switch_ship(&who), "{who:?}");
    }
}

#[test]
fn who_turned_ship_off_is_named_to_people_who_arent_guests_and_never_to_an_agent() {
    for role in [Role::Owner, Role::Admin, Role::Member] {
        assert!(names_who_switched(&plain("p", Person, role)), "{role:?}");
        assert!(!names_who_switched(&plain("a", Agent, role)), "{role:?}");
    }
    for who in [
        plain("g", Person, Role::Guest),
        plain("x", Person, Role::None),
        plain("a", Agent, Role::Guest),
    ] {
        assert!(!names_who_switched(&who), "{who:?}");
    }
}

#[test]
fn the_ship_switch_reaches_everyone_and_is_named_in_the_denial_record() {
    assert!(EVENTS_FOR_EVERYONE.contains(&SHIP_CHANGED));
    let limited = plain("g", Agent, Role::Guest);
    assert!(can_see_event(&limited, SHIP_CHANGED, "o", None, None));
    assert_eq!(denied_change_name("PUT", &["ship"]), Some("room.set_ship"));
    assert_eq!(denied_change_name("GET", &["ship"]), None);
}
