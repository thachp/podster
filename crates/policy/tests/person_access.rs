#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Ruling 114: the owner and human admins set a person member's preset to Member or Coordinator, preset only.

use podster_policy::person_access::*;
use podster_policy::*;
use PrincipalKind::*;

fn caller(kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: "c".into(),
        kind,
        role,
        scopes,
    }
}

fn plain(kind: PrincipalKind, role: Role) -> Caller {
    caller(kind, role, Scopes::for_role(role, false))
}

fn change(who: &Caller, preset: Preset) -> Result<Preset, PersonPresetRefusal> {
    person_preset_change(who, false, false, true, Role::Member, Some(preset), false)
}

#[test]
fn the_owner_and_human_admins_set_member_or_coordinator() {
    for who in [plain(Person, Role::Owner), plain(Person, Role::Admin)] {
        assert_eq!(change(&who, Preset::Coordinator), Ok(Preset::Coordinator));
        assert_eq!(change(&who, Preset::Member), Ok(Preset::Member));
    }
}

#[test]
fn nobody_else_does_agents_and_coordinators_included() {
    for who in [
        plain(Person, Role::Member),
        caller(Person, Role::Member, Scopes::COORDINATOR),
        plain(Person, Role::Guest),
        plain(Person, Role::None),
        plain(Agent, Role::Owner),
        plain(Agent, Role::Admin),
        caller(Agent, Role::Member, Scopes::COORDINATOR),
        plain(Agent, Role::Member),
    ] {
        assert_eq!(
            change(&who, Preset::Coordinator),
            Err(PersonPresetRefusal::NotAllowed),
            "{who:?}"
        );
    }
}

#[test]
fn never_on_oneself_the_owner_a_guest_or_an_admin() {
    let owner = plain(Person, Role::Owner);
    let refused = Err(PersonPresetRefusal::NotAllowed);
    assert_eq!(
        person_preset_change(
            &owner,
            true,
            false,
            true,
            Role::Member,
            Some(Preset::Coordinator),
            false
        ),
        refused
    );
    assert_eq!(
        person_preset_change(
            &owner,
            false,
            true,
            true,
            Role::Member,
            Some(Preset::Coordinator),
            false
        ),
        refused
    );
    for role in [Role::Guest, Role::Admin, Role::Owner, Role::None] {
        assert_eq!(
            person_preset_change(
                &owner,
                false,
                false,
                true,
                role,
                Some(Preset::Coordinator),
                false
            ),
            refused,
            "{role:?}"
        );
    }
}

#[test]
fn preset_only_and_only_member_or_coordinator() {
    let admin = plain(Person, Role::Admin);
    let invalid = Err(PersonPresetRefusal::InvalidArgument);
    for preset in [Preset::Guest, Preset::PublicParticipant] {
        assert_eq!(change(&admin, preset), invalid, "{preset:?}");
    }
    assert_eq!(
        person_preset_change(&admin, false, false, true, Role::Member, None, true),
        invalid
    );
    assert_eq!(
        person_preset_change(
            &admin,
            false,
            false,
            true,
            Role::Member,
            Some(Preset::Coordinator),
            true
        ),
        invalid
    );
    assert_eq!(
        person_preset_change(&admin, false, false, true, Role::Member, None, false),
        invalid
    );
}

#[test]
fn never_a_person_here_from_another_organization_whatever_preset() {
    let owner = plain(Person, Role::Owner);
    for preset in [Preset::Coordinator, Preset::Member] {
        assert_eq!(
            person_preset_change(
                &owner,
                false,
                false,
                false,
                Role::Member,
                Some(preset),
                false
            ),
            Err(PersonPresetRefusal::NotAllowed),
            "{preset:?}"
        );
    }
}
