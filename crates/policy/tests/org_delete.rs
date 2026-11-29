#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

//! Who may delete an organization (decision 278): its original creator while still an admin on their original membership,
//! or its only admin; never an agent, and never a personal organization.

use podster_policy::org_delete::{authorize_org_delete, OrgDeleteDenied, OrgDeleteFacts};
use podster_policy::PrincipalKind::{Agent, Person};

/// An admin of a team with two admins, who didn't create it.
fn admin() -> OrgDeleteFacts {
    OrgDeleteFacts {
        personal: false,
        caller_is_member: true,
        caller_is_admin: true,
        caller_is_original_creator: false,
        admin_count: 2,
    }
}

#[test]
fn the_original_creator_may_delete_over_other_admins() {
    let creator = OrgDeleteFacts {
        caller_is_original_creator: true,
        admin_count: 3,
        ..admin()
    };
    assert_eq!(authorize_org_delete(Person, &creator), Ok(()));
}

#[test]
fn the_only_admin_may_delete_without_having_created_it() {
    let only = OrgDeleteFacts {
        admin_count: 1,
        ..admin()
    };
    assert_eq!(authorize_org_delete(Person, &only), Ok(()));
}

#[test]
fn a_second_admin_who_didnt_create_it_may_not() {
    assert_eq!(
        authorize_org_delete(Person, &admin()),
        Err(OrgDeleteDenied::NotAllowed)
    );
}

#[test]
fn a_demoted_creator_is_a_member_and_may_not_even_alone() {
    // The gateway asserts the original-creator fact only for an admin, so a demoted creator arrives as a member.
    let demoted = OrgDeleteFacts {
        caller_is_admin: false,
        caller_is_original_creator: false,
        admin_count: 1,
        ..admin()
    };
    assert_eq!(
        authorize_org_delete(Person, &demoted),
        Err(OrgDeleteDenied::NotAllowed)
    );
    // And a member is refused whatever else is said.
    let member_said_creator = OrgDeleteFacts {
        caller_is_admin: false,
        caller_is_original_creator: true,
        ..admin()
    };
    assert_eq!(
        authorize_org_delete(Person, &member_said_creator),
        Err(OrgDeleteDenied::NotAllowed)
    );
}

#[test]
fn a_rejoined_creator_counts_only_as_the_only_admin() {
    // Their new membership isn't the original one, so the creator's right is gone.
    let rejoined = OrgDeleteFacts {
        caller_is_original_creator: false,
        admin_count: 2,
        ..admin()
    };
    assert_eq!(
        authorize_org_delete(Person, &rejoined),
        Err(OrgDeleteDenied::NotAllowed)
    );
    let rejoined_alone = OrgDeleteFacts {
        admin_count: 1,
        ..rejoined
    };
    assert_eq!(authorize_org_delete(Person, &rejoined_alone), Ok(()));
}

#[test]
fn an_agent_never_may() {
    for facts in [
        admin(),
        OrgDeleteFacts {
            caller_is_original_creator: true,
            admin_count: 1,
            ..admin()
        },
    ] {
        assert_eq!(
            authorize_org_delete(Agent, &facts),
            Err(OrgDeleteDenied::NotAllowed)
        );
    }
}

#[test]
fn a_personal_organization_never_may_be_deleted() {
    let personal = OrgDeleteFacts {
        personal: true,
        caller_is_original_creator: true,
        admin_count: 1,
        ..admin()
    };
    assert_eq!(
        authorize_org_delete(Person, &personal),
        Err(OrgDeleteDenied::PersonalOrganization)
    );
}

#[test]
fn someone_outside_learns_nothing() {
    let outsider = OrgDeleteFacts {
        caller_is_member: false,
        caller_is_admin: false,
        admin_count: 1,
        ..admin()
    };
    assert_eq!(
        authorize_org_delete(Person, &outsider),
        Err(OrgDeleteDenied::NotFound)
    );
    // Even for a personal organization, which an outsider can't tell apart.
    assert_eq!(
        authorize_org_delete(
            Person,
            &OrgDeleteFacts {
                personal: true,
                ..outsider
            }
        ),
        Err(OrgDeleteDenied::NotFound)
    );
}

#[test]
fn refusals_carry_their_codes() {
    assert_eq!(OrgDeleteDenied::NotFound.code(), "not_found");
    assert_eq!(OrgDeleteDenied::NotFound.status(), 404);
    assert_eq!(
        OrgDeleteDenied::PersonalOrganization.code(),
        "personal_organization"
    );
    assert_eq!(OrgDeleteDenied::PersonalOrganization.status(), 403);
    assert_eq!(OrgDeleteDenied::NotAllowed.code(), "not_allowed");
    assert_eq!(OrgDeleteDenied::NotAllowed.status(), 403);
}
