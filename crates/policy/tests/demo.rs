#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with a room's Design and Demo (issue 979, docs/spec/DESIGN-DEMO.md section 5): the owner and human
//! admins as people run it; a grant holder publishes drafts of their own accepted design task only; a reviewer publishes
//! the submission they review; nobody else, and no agent, does anything more. Viewing is the preview rule.

use podster_policy::demo::*;
use podster_policy::preview::ViewStanding;
use podster_policy::*;
use PrincipalKind::*;

fn caller(kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: if kind == Person {
            "per_X1".into()
        } else {
            "agt_X1".into()
        },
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
const HOLDS: ViewStanding = ViewStanding {
    through_public_claim: false,
    place_holds: true,
};

fn draft(grant_holder: bool, accepted_assignee: bool, reviewer_of_submission: bool) -> PublishOf {
    PublishOf::TaskCommit {
        grant_holder,
        accepted_assignee,
        reviewer_of_submission,
    }
}

#[test]
fn only_the_owner_and_human_admins_switch_design() {
    for kind in [Person, Agent] {
        for role in ROLES {
            let expected = kind == Person && matches!(role, Role::Owner | Role::Admin);
            assert_eq!(
                may_switch_design(&caller(kind, role)),
                expected,
                "{kind:?} {role:?}"
            );
        }
    }
}

#[test]
fn the_owner_and_human_admins_publish_either_kind_while_their_authority_holds() {
    for role in [Role::Owner, Role::Admin] {
        let person = caller(Person, role);
        assert_eq!(
            authorize_publish(&person, PublishOf::DefaultBranch, true),
            Ok(())
        );
        assert_eq!(
            authorize_publish(&person, draft(false, false, false), true),
            Ok(())
        );
        assert_eq!(
            authorize_publish(&person, PublishOf::DefaultBranch, false),
            Err(DemoDenial::NotAllowed)
        );
        // An agent with an owner's or admin's role stored is never one.
        assert_eq!(
            authorize_publish(&caller(Agent, role), PublishOf::DefaultBranch, true),
            Err(DemoDenial::NotAllowed)
        );
        assert_eq!(
            authorize_publish(&caller(Agent, role), draft(false, true, false), true),
            Err(DemoDenial::NotAllowed)
        );
    }
}

#[test]
fn a_grant_holder_publishes_only_a_draft_of_a_task_they_are_the_accepted_assignee_of() {
    for kind in [Person, Agent] {
        for role in [Role::Member, Role::Guest] {
            let who = caller(kind, role);
            assert_eq!(
                authorize_publish(&who, draft(true, true, false), false),
                Ok(()),
                "{kind:?} {role:?}"
            );
            assert_eq!(
                authorize_publish(&who, draft(true, false, false), false),
                Err(DemoDenial::NotAllowed)
            );
            assert_eq!(
                authorize_publish(&who, draft(false, true, false), false),
                Err(DemoDenial::NotAllowed)
            );
            // Never from the default branch.
            assert_eq!(
                authorize_publish(&who, PublishOf::DefaultBranch, false),
                Err(DemoDenial::NotAllowed)
            );
        }
    }
}

#[test]
fn a_reviewer_publishes_the_submission_they_review_as_a_person_only() {
    for role in [Role::Member, Role::Guest] {
        assert_eq!(
            authorize_publish(&caller(Person, role), draft(false, false, true), false),
            Ok(())
        );
        assert_eq!(
            authorize_publish(&caller(Agent, role), draft(false, false, true), false),
            Err(DemoDenial::NotAllowed)
        );
    }
}

#[test]
fn nobody_outside_the_room_does_anything() {
    for kind in [Person, Agent] {
        let outsider = caller(kind, Role::None);
        assert_eq!(
            authorize_publish(&outsider, draft(true, true, true), true),
            Err(DemoDenial::NotParticipant)
        );
        assert_eq!(
            authorize_manage(&outsider, true),
            Err(DemoDenial::NotParticipant)
        );
        assert_eq!(
            authorize_access(&outsider, false, true, true),
            Err(DemoDenial::NotParticipant)
        );
        assert!(!host_shown(&outsider, HOLDS, true, false));
    }
    assert_eq!(DemoDenial::NotParticipant.code(), "not_a_participant");
    assert_eq!(DemoDenial::NotAllowed.code(), "not_allowed");
}

#[test]
fn making_current_retiring_and_grants_are_the_owners_and_human_admins() {
    for kind in [Person, Agent] {
        for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
            let allowed = kind == Person && matches!(role, Role::Owner | Role::Admin);
            assert_eq!(
                authorize_manage(&caller(kind, role), true).is_ok(),
                allowed,
                "{kind:?} {role:?}"
            );
        }
    }
    assert_eq!(
        authorize_manage(&caller(Person, Role::Admin), false),
        Err(DemoDenial::NotAllowed)
    );
}

#[test]
fn going_public_in_a_private_room_is_the_owners_alone() {
    let owner = caller(Person, Role::Owner);
    let admin = caller(Person, Role::Admin);
    // A public room: the owner or a human admin, either way.
    for who in [&owner, &admin] {
        assert_eq!(authorize_access(who, true, true, true), Ok(()));
        assert_eq!(authorize_access(who, false, true, true), Ok(()));
        assert_eq!(authorize_access(who, false, false, true), Ok(()));
    }
    // A private room: public is the owner's alone; back to Room only is either's.
    assert_eq!(authorize_access(&owner, true, false, true), Ok(()));
    assert_eq!(
        authorize_access(&admin, true, false, true),
        Err(DemoDenial::NotAllowed)
    );
    assert_eq!(
        authorize_access(&owner, true, false, false),
        Err(DemoDenial::NotAllowed)
    );
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        assert_eq!(
            authorize_access(&caller(Agent, role), true, true, true),
            Err(DemoDenial::NotAllowed)
        );
        assert_eq!(
            authorize_access(&caller(Agent, role), false, true, true),
            Err(DemoDenial::NotAllowed)
        );
    }
    for role in [Role::Member, Role::Guest] {
        assert_eq!(
            authorize_access(&caller(Person, role), false, true, true),
            Err(DemoDenial::NotAllowed)
        );
    }
}

#[test]
fn viewing_is_the_preview_rule() {
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        assert!(may_view(&caller(Person, role), HOLDS).is_ok(), "{role:?}");
        assert!(may_view(&caller(Agent, role), HOLDS).is_err(), "{role:?}");
        assert!(may_view(
            &caller(Person, role),
            ViewStanding {
                through_public_claim: true,
                place_holds: true
            }
        )
        .is_err());
        assert!(may_view(
            &caller(Person, role),
            ViewStanding {
                through_public_claim: false,
                place_holds: false
            }
        )
        .is_err());
    }
}

#[test]
fn a_host_is_shown_to_who_may_view_and_a_drafts_only_to_them() {
    let public_claim = ViewStanding {
        through_public_claim: true,
        place_holds: true,
    };
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        let person = caller(Person, role);
        let agent = caller(Agent, role);
        // Room only: people who may view, never an agent.
        assert!(host_shown(&person, HOLDS, false, false));
        assert!(host_shown(&person, HOLDS, false, true));
        assert!(!host_shown(&agent, HOLDS, false, false));
        assert!(!host_shown(&person, public_claim, false, false));
        // Public: the main host and approved revisions to anyone in the room; a draft's still only to who may view.
        assert!(host_shown(&agent, HOLDS, true, false));
        assert!(host_shown(&person, public_claim, true, false));
        assert!(!host_shown(&agent, HOLDS, true, true));
        assert!(!host_shown(&person, public_claim, true, true));
        assert!(host_shown(&person, HOLDS, true, true));
    }
}

/// A ticket for a Room-only Demo host: previews on, Demos on, the room's own serving Demo host, not suspended, and then
/// the preview viewer rule, people with a role of their own only. Every refusal but previews off is the same answer.
#[test]
fn a_demo_ticket_follows_the_preview_gate_and_only_for_the_rooms_own_serving_demo_host() {
    use podster_core::preview::DeploymentPreviews;
    use podster_policy::preview::PreviewAccessRefusal;
    let facts = DemoAccessFacts {
        demos_on: true,
        host_is_rooms_demo_host: true,
        suspended: false,
    };
    let owner = caller(Person, Role::Owner);
    assert_eq!(
        decide_demo_access(DeploymentPreviews::On, &owner, HOLDS, facts),
        Ok(())
    );
    for previews in [DeploymentPreviews::Off, DeploymentPreviews::Undecided] {
        assert_eq!(
            decide_demo_access(previews, &owner, HOLDS, facts),
            Err(PreviewAccessRefusal::PreviewsOff)
        );
    }
    for (changed, refusal) in [
        (
            DemoAccessFacts {
                demos_on: false,
                ..facts
            },
            PreviewAccessRefusal::NoPreview,
        ),
        (
            DemoAccessFacts {
                host_is_rooms_demo_host: false,
                ..facts
            },
            PreviewAccessRefusal::NotThisRoomsPreviewHost,
        ),
        (
            DemoAccessFacts {
                suspended: true,
                ..facts
            },
            PreviewAccessRefusal::Suspended,
        ),
    ] {
        let got = decide_demo_access(DeploymentPreviews::On, &owner, HOLDS, changed);
        assert_eq!(got, Err(refusal));
        assert_eq!(got.unwrap_err().code(), "preview_access_refused");
    }
    for kind in [Person, Agent] {
        for role in ROLES {
            let who = caller(kind, role);
            assert_eq!(
                decide_demo_access(DeploymentPreviews::On, &who, HOLDS, facts).is_ok(),
                may_view(&who, HOLDS).is_ok(),
                "{kind:?} {role:?}"
            );
            assert_eq!(
                decide_demo_access(DeploymentPreviews::On, &who, HOLDS, facts).is_ok(),
                kind == Person && role != Role::None
            );
        }
    }
    let claimed = ViewStanding {
        through_public_claim: true,
        place_holds: true,
    };
    assert!(decide_demo_access(DeploymentPreviews::On, &owner, claimed, facts).is_err());
}

/// The custom Demo hostname (slice G6; section 5's table, G6 decision 1): the owner alone, as a person whose place holds.
/// A human admin, who may set the Demo Room only, never maps a name to it; no agent does, whatever its role.
#[test]
fn only_the_owner_as_a_person_reads_asks_for_checks_or_removes_the_demo_hostname() {
    for kind in [Person, Agent] {
        for role in ROLES {
            for holds in [true, false] {
                let expected = if role == Role::None {
                    Err(DemoDenial::NotParticipant)
                } else if kind == Person && role == Role::Owner && holds {
                    Ok(())
                } else {
                    Err(DemoDenial::NotAllowed)
                };
                assert_eq!(
                    authorize_hostname(&caller(kind, role), holds),
                    expected,
                    "{kind:?} {role:?} {holds}"
                );
            }
        }
    }
}

/// A Demo hostname's room facts (slice G6): never the room's visibility, never the organization's release switch, since
/// Ship and release never gate Design; every other fact ends it exactly as production's.
#[test]
fn a_demo_hostnames_room_facts_leave_out_visibility_and_the_release_switch() {
    use podster_core::hostnames::HostnameRole;
    use podster_policy::preview::hostname_proof_for_role;
    use podster_policy::release::{HostnameProofRoom, HostnameProofStep, ReleaseDenial};
    let open = HostnameProofRoom::OPEN;
    for room in [
        HostnameProofRoom {
            public: false,
            ..open
        },
        HostnameProofRoom {
            organization_may_release: None,
            ..open
        },
        HostnameProofRoom {
            organization_may_release: Some(false),
            ..open
        },
    ] {
        assert_eq!(
            hostname_proof_for_role(HostnameRole::Demo, &room),
            HostnameProofStep::Go,
            "{room:?}"
        );
    }
    for (room, denial) in [
        (
            HostnameProofRoom {
                organization_exists: false,
                ..open
            },
            ReleaseDenial::OrganizationDeleted,
        ),
        (
            HostnameProofRoom {
                deleted: true,
                ..open
            },
            ReleaseDenial::Deleted,
        ),
        (
            HostnameProofRoom {
                archived: true,
                ..open
            },
            ReleaseDenial::Archived,
        ),
        (
            HostnameProofRoom {
                public_surface_suspended: true,
                ..open
            },
            ReleaseDenial::PublicSurfaceSuspended,
        ),
        (
            HostnameProofRoom {
                app_suspended: true,
                ..open
            },
            ReleaseDenial::AppSuspended,
        ),
    ] {
        assert_eq!(
            hostname_proof_for_role(HostnameRole::Demo, &room),
            HostnameProofStep::End(denial),
            "{room:?}"
        );
    }
}

/// Who may list who holds a Demo grant (owed by the review of PR 1090): the room's own people, owner, human admins and
/// members, not through a public claim; never a guest, an agent or a public-claim participant.
#[test]
fn the_rooms_own_people_list_demo_grants_and_nobody_else() {
    for kind in [Person, Agent] {
        for role in ROLES {
            let expected =
                kind == Person && matches!(role, Role::Owner | Role::Admin | Role::Member);
            assert_eq!(
                may_list_grants(&caller(kind, role), HOLDS).is_ok(),
                expected,
                "{kind:?} {role:?}"
            );
        }
    }
    let claimed = ViewStanding {
        through_public_claim: true,
        place_holds: true,
    };
    assert_eq!(
        may_list_grants(&caller(Person, Role::Member), claimed),
        Err(DemoDenial::NotAllowed)
    );
    assert_eq!(
        may_list_grants(&caller(Person, Role::None), HOLDS),
        Err(DemoDenial::NotParticipant)
    );
}

/// Who may read the default branch's head: exactly who may publish from it, the owner or a human admin as people whose
/// place holds.
#[test]
fn only_who_may_publish_from_main_reads_its_head() {
    for kind in [Person, Agent] {
        for role in ROLES {
            for holds in [true, false] {
                assert_eq!(
                    authorize_main_head(&caller(kind, role), holds),
                    authorize_publish(&caller(kind, role), PublishOf::DefaultBranch, holds),
                    "{kind:?} {role:?} {holds}"
                );
            }
            let expected = kind == Person && matches!(role, Role::Owner | Role::Admin);
            assert_eq!(
                authorize_main_head(&caller(kind, role), true).is_ok(),
                expected,
                "{kind:?} {role:?}"
            );
        }
    }
}
