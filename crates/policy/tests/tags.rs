#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Who may change a room's tags (issue 782, the architect's ruling 3 of 2026-12-01): exactly those who may change its
//! brief, and everyone in the room hears that they changed.
use podster_policy::*;
use PrincipalKind::*;

fn caller(kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: "x".into(),
        kind,
        role,
        scopes,
    }
}

#[test]
fn tags_are_changed_by_exactly_those_who_change_the_brief() {
    for kind in [Person, Agent] {
        for role in Role::ALL {
            for preset in Preset::ALL {
                let who = caller(kind, role, preset.scopes());
                assert_eq!(
                    authorize_workroom(&who, WorkroomAction::SetTags),
                    authorize_workroom(&who, WorkroomAction::ManageRoom),
                    "{kind:?} {role:?} {preset:?}"
                );
            }
        }
    }
}

#[test]
fn only_a_human_owner_or_admin_changes_tags() {
    for (kind, role, verdict) in [
        (Person, Role::Owner, Verdict::Allow),
        (Person, Role::Admin, Verdict::Allow),
        (Person, Role::Member, Verdict::Forbidden),
        (Person, Role::Guest, Verdict::Forbidden),
        (Person, Role::None, Verdict::NotParticipant),
        (Agent, Role::Owner, Verdict::Forbidden),
        (Agent, Role::Admin, Verdict::Forbidden),
        (Agent, Role::Member, Verdict::Forbidden),
        (Agent, Role::Guest, Verdict::Forbidden),
        (Agent, Role::None, Verdict::NotParticipant),
    ] {
        // A member holding the Coordinator's scope still can't: tags are the brief's, not the plan's.
        let who = caller(kind, role, Scopes::COORDINATOR);
        assert_eq!(
            authorize_workroom(&who, WorkroomAction::SetTags),
            verdict,
            "{kind:?} {role:?}"
        );
    }
}

#[test]
fn a_refused_tag_change_is_named_and_everyone_hears_of_a_change() {
    assert_eq!(denied_change_name("PUT", &["tags"]), Some("room.set_tags"));
    assert!(EVENTS_FOR_EVERYONE.contains(&"workspace.tags_changed"));
}
