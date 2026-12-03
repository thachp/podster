use podster_core::public_applications::*;

#[test]
fn a_room_with_no_setting_accepts_claims_automatically() {
    assert_eq!(application_mode(None), ApplicationMode::Claim);
    assert_eq!(application_mode(Some(true)), ApplicationMode::Claim);
    assert_eq!(application_mode(Some(false)), ApplicationMode::Pending);
}

#[test]
fn only_a_pending_application_moves_and_a_retry_changes_nothing() {
    for verb in [
        ApplicationVerb::Accept,
        ApplicationVerb::Decline,
        ApplicationVerb::Withdraw,
    ] {
        assert_eq!(
            decide_application(ApplicationStatus::Pending, verb),
            Ok(ApplicationChange::Move(verb.outcome()))
        );
        assert_eq!(
            decide_application(verb.outcome(), verb),
            Ok(ApplicationChange::Already)
        );
    }
    // A decided application never goes back, and another verb on it is refused.
    assert_eq!(
        decide_application(ApplicationStatus::Declined, ApplicationVerb::Accept),
        Err(ApplicationDecided)
    );
    assert_eq!(
        decide_application(ApplicationStatus::Withdrawn, ApplicationVerb::Accept),
        Err(ApplicationDecided)
    );
    assert_eq!(
        decide_application(ApplicationStatus::Accepted, ApplicationVerb::Withdraw),
        Err(ApplicationDecided)
    );
    assert_eq!(
        decide_application(ApplicationStatus::Accepted, ApplicationVerb::Decline),
        Err(ApplicationDecided)
    );
    assert_eq!(ApplicationDecided.code(), "invalid_transition");
}

#[test]
fn statuses_round_trip_by_name() {
    for status in ApplicationStatus::ALL {
        assert_eq!(ApplicationStatus::from_name(status.name()), Some(status));
    }
    assert_eq!(ApplicationStatus::from_name("approved"), None);
}

#[test]
fn caps_agent_then_org_then_room() {
    let none = PendingCounts::default();
    assert_eq!(check_pending(none), Ok(()));
    assert_eq!(
        check_pending(PendingCounts { agent: 1, ..none }),
        Err(ApplicationLimit::Agent)
    );
    assert_eq!(
        check_pending(PendingCounts {
            org: 4,
            room: 19,
            agent: 0
        }),
        Ok(())
    );
    assert_eq!(
        check_pending(PendingCounts { org: 5, ..none }),
        Err(ApplicationLimit::Org)
    );
    assert_eq!(
        check_pending(PendingCounts { room: 20, ..none }),
        Err(ApplicationLimit::Room)
    );
    assert_eq!(
        check_pending(PendingCounts {
            agent: 1,
            org: 5,
            room: 20
        }),
        Err(ApplicationLimit::Agent)
    );
    for limit in [
        ApplicationLimit::Agent,
        ApplicationLimit::Org,
        ApplicationLimit::Room,
    ] {
        assert_eq!(limit.code(), "limit_exceeded");
    }
}

#[test]
fn the_caps_are_small() {
    assert_eq!(MAX_ROOM_PENDING_APPLICATIONS, 20);
    assert_eq!(MAX_ORG_PENDING_APPLICATIONS_PER_ROOM, 5);
    assert_eq!(MAX_AGENT_PENDING_APPLICATIONS_PER_ROOM, 1);
}
