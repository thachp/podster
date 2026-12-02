#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may archive or restore a task (issue 833, ruling 13): the owner, human admins and person Coordinators, never an agent.

use podster_policy::task_archive::*;
use podster_policy::*;
use PrincipalKind::*;

fn with(kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: "c".into(),
        kind,
        role,
        scopes,
    }
}

fn plain(kind: PrincipalKind, role: Role) -> Caller {
    with(kind, role, Scopes::for_role(role, false))
}

#[test]
fn an_agent_never_archives_whatever_role_or_scope_is_stored_for_it() {
    for who in [
        plain(Agent, Role::Owner),
        plain(Agent, Role::Admin),
        with(Agent, Role::Admin, Scopes::COORDINATOR),
        plain(Agent, Role::Member),
        with(Agent, Role::Member, Scopes::COORDINATOR),
        plain(Agent, Role::Guest),
        plain(Agent, Role::None),
    ] {
        assert!(!may_archive_task(&who), "{who:?}");
    }
}

#[test]
fn a_person_who_doesnt_manage_the_board_doesnt_archive() {
    for who in [
        plain(Person, Role::Member),
        plain(Person, Role::Guest),
        // A guest widened to the Coordinator's scope still doesn't coordinate.
        with(Person, Role::Guest, Scopes::COORDINATOR),
        plain(Person, Role::None),
    ] {
        assert!(!may_archive_task(&who), "{who:?}");
    }
}

#[test]
fn the_owner_human_admins_and_person_coordinators_archive() {
    for who in [
        plain(Person, Role::Owner),
        plain(Person, Role::Admin),
        with(Person, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_archive_task(&who), "{who:?}");
    }
}

#[test]
fn the_events_are_task_events() {
    assert_eq!(TASK_ARCHIVED, "task.archived");
    assert_eq!(TASK_RESTORED, "task.restored");
}
