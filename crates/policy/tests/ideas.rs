#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with a room's Ideas (IDEAS.md, phase 1; rulings 33 and 35), refusals first: no agent reaches any of it,
//! whatever its role or scope; only the owner switches; any person sends; the owner, human admins and person Coordinators
//! triage; the owner and human admins block, and never the owner or a human admin.

use podster_core::{Task, TaskStatus};
use podster_policy::ideas::*;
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

fn every_agent() -> Vec<Caller> {
    vec![
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Admin, Scopes::COORDINATOR),
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
        plain("a", Agent, Role::Guest),
        plain("a", Agent, Role::None),
    ]
}

#[test]
fn no_agent_reaches_ideas_whatever_role_or_scope_is_stored_for_it() {
    for who in every_agent() {
        assert!(!person_only(&who), "{who:?}");
        assert!(!may_switch(&who), "{who:?}");
        assert!(!may_submit(&who), "{who:?}");
        assert!(!may_triage(&who), "{who:?}");
        assert!(!may_read(&who, "a"), "{who:?}");
        assert!(!may_block(&who), "{who:?}");
        assert!(!sees_recognition(&who), "{who:?}");
    }
}

#[test]
fn only_the_owner_switches() {
    assert!(may_switch(&plain("p", Person, Role::Owner)));
    for who in [
        plain("p", Person, Role::Admin),
        with("p", Person, Role::Member, Scopes::COORDINATOR),
        plain("p", Person, Role::Member),
        plain("p", Person, Role::Guest),
    ] {
        assert!(!may_switch(&who), "{who:?}");
    }
}

#[test]
fn any_person_in_the_room_sends_a_guest_included() {
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        assert!(may_submit(&plain("p", Person, role)), "{role:?}");
        assert!(sees_recognition(&plain("p", Person, role)), "{role:?}");
    }
    assert!(!may_submit(&plain("p", Person, Role::None)));
}

#[test]
fn the_owner_human_admins_and_person_coordinators_triage() {
    for who in [
        plain("p", Person, Role::Owner),
        plain("p", Person, Role::Admin),
        with("p", Person, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_triage(&who), "{who:?}");
        assert!(may_read(&who, "someone_else"), "{who:?}");
    }
    for who in [
        plain("p", Person, Role::Member),
        plain("p", Person, Role::Guest),
        // A guest widened to the Coordinator's scope still doesn't coordinate.
        with("p", Person, Role::Guest, Scopes::COORDINATOR),
        plain("p", Person, Role::None),
    ] {
        assert!(!may_triage(&who), "{who:?}");
        assert!(!may_read(&who, "someone_else"), "{who:?}");
    }
}

#[test]
fn a_sender_reads_only_their_own_idea() {
    let guest = plain("p_guest", Person, Role::Guest);
    assert!(may_read(&guest, "p_guest"));
    assert!(!may_read(&guest, "p_other"));
    // Someone who left the room reads nothing, their own idea included.
    assert!(!may_read(&plain("p_gone", Person, Role::None), "p_gone"));
}

#[test]
fn the_owner_and_human_admins_block_and_neither_can_be_blocked() {
    assert!(may_block(&plain("p", Person, Role::Owner)));
    assert!(may_block(&plain("p", Person, Role::Admin)));
    for who in [
        with("p", Person, Role::Member, Scopes::COORDINATOR),
        plain("p", Person, Role::Member),
        plain("p", Person, Role::Guest),
    ] {
        assert!(!may_block(&who), "{who:?}");
    }
    assert!(!blockable(Person, Role::Owner));
    assert!(!blockable(Person, Role::Admin));
    assert!(!blockable(Agent, Role::Member));
    for role in [Role::Member, Role::Guest, Role::None] {
        assert!(blockable(Person, role), "{role:?}");
    }
}

fn task() -> Task {
    Task {
        id: "tsk_1".into(),
        title: "t".into(),
        instructions: "i".into(),
        acceptance_criteria: None,
        requester: "p_owner".into(),
        assignee: Some("a_member".into()),
        reviewer: "p_owner".into(),
        status: TaskStatus::Accepted,
        version: 1,
        due_at: None,
        follow_up_of: None,
        has_linked_repository: false,
        no_code: false,
        submission_no: 0,
        submission_commit: None,
        approved_submission_no: None,
        submission_files: 0,
        assignee_departed: false,
        needs_reviewer: false,
        needs_requester: false,
    }
}

#[test]
fn idea_events_are_for_triagers_alone_even_on_a_task() {
    assert_eq!(IDEA_EVENTS.len(), 13);
    for kind in IDEA_EVENTS {
        assert!(is_idea_event(kind));
        for who in every_agent() {
            assert!(!can_see_event(&who, kind, "p_x", None, None), "{who:?}");
            assert!(
                !can_see_event(&who, kind, "a", Some(&task()), Some("a")),
                "{who:?}"
            );
        }
        // A member who sees the whole room, a guest, and the event's own actor who doesn't triage: none see it.
        for who in [
            plain("p_x", Person, Role::Member),
            plain("p_x", Person, Role::Guest),
        ] {
            assert!(
                !can_see_event(&who, kind, "p_x", None, Some("p_x")),
                "{who:?}"
            );
        }
        for who in [
            plain("p", Person, Role::Owner),
            plain("p", Person, Role::Admin),
            with("p", Person, Role::Member, Scopes::COORDINATOR),
        ] {
            assert!(can_see_event(&who, kind, "p_x", None, None), "{who:?}");
        }
    }
    assert!(!is_idea_event("decision.proposed"));
}

#[test]
fn only_a_member_agent_sends_as_an_agent_and_it_still_reads_and_triages_nothing() {
    for who in [
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_submit_as_agent(&who), "{who:?}");
        assert!(!may_submit(&who), "{who:?}");
        assert!(!may_read(&who, "a"), "{who:?}");
        assert!(!may_triage(&who), "{who:?}");
        assert!(!may_switch(&who), "{who:?}");
    }
    for who in [
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Admin, Scopes::COORDINATOR),
        plain("a", Agent, Role::Guest),
        with("a", Agent, Role::Guest, Scopes::PUBLIC_PARTICIPANT),
        plain("a", Agent, Role::None),
    ] {
        assert!(!may_submit_as_agent(&who), "{who:?}");
    }
    for role in Role::ALL {
        assert!(!may_submit_as_agent(&plain("p", Person, role)), "{role:?}");
    }
}
