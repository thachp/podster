#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with a room's decisions (DECISIONS.md, section 5), refusals first: only the owner, human admins and person
//! Coordinators decide, never an agent (ruling 9); contributors propose; authors and deciders edit.

use podster_policy::decisions::*;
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
fn an_agent_never_decides_whatever_role_or_scope_is_stored_for_it() {
    for who in [
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Admin, Scopes::COORDINATOR),
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
        plain("a", Agent, Role::Guest),
        plain("a", Agent, Role::None),
    ] {
        assert!(!may_decide(&who), "{who:?}");
        assert!(!may_archive(&who), "{who:?}");
    }
}

#[test]
fn a_non_decider_person_doesnt_decide() {
    for who in [
        plain("p", Person, Role::Member),
        plain("p", Person, Role::Guest),
        // A guest widened to the Coordinator's scope still doesn't coordinate.
        with("p", Person, Role::Guest, Scopes::COORDINATOR),
        plain("p", Person, Role::None),
    ] {
        assert!(!may_decide(&who), "{who:?}");
        assert!(!may_archive(&who), "{who:?}");
    }
}

#[test]
fn the_owner_human_admins_and_person_coordinators_decide() {
    for who in [
        plain("p", Person, Role::Owner),
        plain("p", Person, Role::Admin),
        with("p", Person, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_decide(&who), "{who:?}");
        // Ruling 12: those who decide reopen, archive and restore, and nobody else.
        assert!(may_archive(&who), "{who:?}");
    }
}

#[test]
fn whoever_may_create_tasks_proposes_people_and_agents_alike() {
    for who in [
        plain("p", Person, Role::Owner),
        plain("p", Person, Role::Member),
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_propose(&who), "{who:?}");
        assert_eq!(
            may_propose(&who),
            authorize_workroom(&who, WorkroomAction::CreateTask) == Verdict::Allow
        );
    }
    assert!(!may_propose(&plain("p", Person, Role::None)));
    assert!(!may_propose(&plain("p", Person, Role::Guest)));
}

#[test]
fn the_author_edits_while_they_may_propose_and_deciders_edit_any() {
    let agent = plain("a", Agent, Role::Member);
    assert!(may_edit(&agent, "a"));
    assert!(!may_edit(&agent, "someone_else"));
    // An author who lost the right to propose can't edit what they wrote.
    assert!(!may_edit(&plain("g", Person, Role::Guest), "g"));
    assert!(may_edit(&plain("o", Person, Role::Owner), "a"));
    assert!(may_edit(
        &with("c", Person, Role::Member, Scopes::COORDINATOR),
        "a"
    ));
    assert!(!may_edit(&plain("m", Person, Role::Member), "a"));
}

#[test]
fn actors_are_named_only_to_those_who_see_the_whole_room() {
    assert!(names_actors(&plain("p", Person, Role::Owner)));
    assert!(names_actors(&plain("p", Person, Role::Member)));
    assert!(!names_actors(&plain("p", Person, Role::Guest)));
    assert!(!names_actors(&plain("p", Person, Role::None)));
    assert!(may_read(&plain("p", Person, Role::None)));
}

#[test]
fn every_decision_command_has_a_denial_name() {
    assert_eq!(
        denied_change_name("POST", &["decisions"]),
        Some("decision.propose")
    );
    assert_eq!(
        denied_change_name("POST", &["decisions", "dec_1", "update"]),
        Some("decision.update")
    );
    assert_eq!(
        denied_change_name("POST", &["decisions", "dec_1", "status"]),
        Some("decision.set_status")
    );
    assert_eq!(
        denied_change_name("POST", &["decisions", "dec_1", "archive"]),
        Some("decision.archive")
    );
    assert_eq!(
        denied_change_name("POST", &["decisions", "dec_1", "restore"]),
        Some("decision.restore")
    );
}

#[test]
fn only_a_human_owner_or_admin_turns_decisions_on_or_off_never_an_agent() {
    assert!(may_switch_decisions(&plain("o", Person, Role::Owner)));
    assert!(may_switch_decisions(&plain("ad", Person, Role::Admin)));
    for who in [
        // A Coordinator decides, but a room setting is the owner's and admins' alone.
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
        assert!(!may_switch_decisions(&who), "{who:?}");
    }
}

#[test]
fn the_decisions_switch_reaches_everyone_and_is_named_in_the_denial_record() {
    assert!(EVENTS_FOR_EVERYONE.contains(&DECISIONS_CHANGED));
    let limited = plain("g", Agent, Role::Guest);
    assert!(can_see_event(&limited, DECISIONS_CHANGED, "o", None, None));
    assert_eq!(
        denied_change_name("PUT", &["decision-log"]),
        Some("room.set_decisions")
    );
    assert_eq!(denied_change_name("GET", &["decision-log"]), None);
}
