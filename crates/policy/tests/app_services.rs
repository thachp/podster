#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may read and who may change a room's managed app services (decision 279, question 1): the room's owner and admins
//! as people change them, never an agent; people and agents with a role but a guest's read names; guests and
//! public-claim participants nothing.

use podster_policy::app_services::*;
use podster_policy::*;
use PrincipalKind::*;

fn caller(kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: "per_X1".into(),
        kind,
        role,
        scopes: Scopes::for_role(role, false),
    }
}

const ROLES: [Role; 5] = [
    Role::Owner,
    Role::Admin,
    Role::Member,
    Role::Guest,
    Role::None,
];

#[test]
fn only_the_owner_and_admins_as_people_whose_authority_holds_change_them() {
    assert_eq!(
        authorize_app_service_change(&caller(Person, Role::Owner), true),
        Ok(())
    );
    assert_eq!(
        authorize_app_service_change(&caller(Person, Role::Admin), true),
        Ok(())
    );
    // The same owner, once their place in their organization no longer holds.
    assert_eq!(
        authorize_app_service_change(&caller(Person, Role::Owner), false),
        Err(ServiceDenial::NotAllowed)
    );
    for who in [caller(Person, Role::Member), caller(Person, Role::Guest)] {
        assert_eq!(
            authorize_app_service_change(&who, true),
            Err(ServiceDenial::NotAllowed)
        );
    }
    assert_eq!(
        authorize_app_service_change(&caller(Person, Role::None), true),
        Err(ServiceDenial::NotParticipant)
    );
}

#[test]
fn never_an_agent_whatever_role_is_stored_for_it() {
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        assert_eq!(
            authorize_app_service_change(&caller(Agent, role), true),
            Err(ServiceDenial::NotAllowed),
            "{role:?}"
        );
    }
    assert_eq!(
        authorize_app_service_change(&caller(Agent, Role::None), true),
        Err(ServiceDenial::NotParticipant)
    );
}

#[test]
fn all_for_people_names_for_agents_with_a_role_but_a_guests_and_nothing_through_a_public_claim() {
    for kind in [Person, Agent] {
        for role in ROLES {
            let expected = match role {
                Role::Owner | Role::Admin | Role::Member if kind == Person => ServicesView::Full,
                Role::Owner | Role::Admin | Role::Member => ServicesView::Names,
                Role::Guest | Role::None => ServicesView::Nothing,
            };
            assert_eq!(
                app_services_view(&caller(kind, role), false),
                expected,
                "{kind:?} {role:?}"
            );
            assert_eq!(
                app_services_view(&caller(kind, role), true),
                ServicesView::Nothing,
                "{kind:?} {role:?}"
            );
        }
    }
}

#[test]
fn denial_codes() {
    assert_eq!(ServiceDenial::NotParticipant.code(), "not_a_participant");
    assert_eq!(ServiceDenial::NotAllowed.code(), "not_allowed");
}
