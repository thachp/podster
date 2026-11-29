#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may read and who may change an app's environment variables (decision 277, stage 1): the room's owner and admins
//! as people change them, never an agent; members and agents with a role read them, values only by preset; guests and
//! public-claim participants nothing.

use podster_policy::app_env::*;
use podster_policy::*;
use PrincipalKind::*;

fn caller(kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: "per_X1".into(),
        kind,
        role,
        scopes,
    }
}

fn plain(kind: PrincipalKind, role: Role) -> Caller {
    caller(kind, role, Scopes::for_role(role, false))
}

#[test]
fn only_the_owner_and_admins_as_people_whose_authority_holds_change_them() {
    assert_eq!(
        authorize_app_env_change(&plain(Person, Role::Owner), true),
        Ok(())
    );
    assert_eq!(
        authorize_app_env_change(&plain(Person, Role::Admin), true),
        Ok(())
    );
    for who in [
        plain(Person, Role::Member),
        plain(Person, Role::Guest),
        // An agent never, whatever role is stored for it.
        plain(Agent, Role::Owner),
        plain(Agent, Role::Admin),
        plain(Agent, Role::Member),
        caller(Agent, Role::Member, Scopes::COORDINATOR),
        plain(Agent, Role::Guest),
    ] {
        assert_eq!(
            authorize_app_env_change(&who, true),
            Err(EnvDenial::NotAllowed),
            "{who:?}"
        );
    }
    // A lapsed owner or admin may not.
    assert_eq!(
        authorize_app_env_change(&plain(Person, Role::Owner), false),
        Err(EnvDenial::NotAllowed)
    );
    assert_eq!(
        authorize_app_env_change(&plain(Person, Role::None), true),
        Err(EnvDenial::NotParticipant)
    );
    assert_eq!(EnvDenial::NotAllowed.code(), "not_allowed");
    assert_eq!(EnvDenial::NotParticipant.code(), "not_a_participant");
}

#[test]
fn people_in_the_room_and_member_or_coordinator_agents_read_values() {
    for who in [
        plain(Person, Role::Owner),
        plain(Person, Role::Admin),
        plain(Person, Role::Member),
        caller(Agent, Role::Member, Scopes::MEMBER),
        caller(Agent, Role::Member, Scopes::COORDINATOR),
    ] {
        assert_eq!(app_env_view(&who, false), EnvView::Values, "{who:?}");
    }
}

#[test]
fn other_agents_with_a_role_read_names_only() {
    let narrowed = Scopes {
        tasks: TaskScope::Own,
        ..Scopes::MEMBER
    };
    for who in [
        caller(Agent, Role::Member, narrowed),
        plain(Agent, Role::Owner),
        plain(Agent, Role::Admin),
    ] {
        assert_eq!(app_env_view(&who, false), EnvView::Names, "{who:?}");
    }
}

#[test]
fn guests_public_claims_and_outsiders_read_nothing() {
    for who in [
        plain(Person, Role::Guest),
        plain(Agent, Role::Guest),
        // A guest whose grant was widened to a member's still reads nothing.
        caller(Agent, Role::Guest, Scopes::MEMBER),
        plain(Person, Role::None),
        plain(Agent, Role::None),
    ] {
        assert_eq!(app_env_view(&who, false), EnvView::Nothing, "{who:?}");
    }
    // Through a public claim, nothing, whatever the role.
    assert_eq!(
        app_env_view(&caller(Agent, Role::Member, Scopes::MEMBER), true),
        EnvView::Nothing
    );
    assert_eq!(
        app_env_view(&plain(Person, Role::Member), true),
        EnvView::Nothing
    );
}
