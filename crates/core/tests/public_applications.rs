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
    // A superseded one takes no verb at all.
    for verb in [
        ApplicationVerb::Accept,
        ApplicationVerb::Decline,
        ApplicationVerb::Withdraw,
    ] {
        assert_eq!(
            decide_application(ApplicationStatus::Superseded, verb),
            Err(ApplicationDecided)
        );
    }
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

#[test]
fn a_pending_application_goes_stale_when_its_agent_joins_or_after_14_days() {
    let day = 24 * 60 * 60 * 1000;
    assert!(!is_stale(0, 13 * day, false));
    assert!(!is_stale(0, 14 * day - 1, false));
    assert!(is_stale(0, 14 * day, false));
    assert!(is_stale(0, 0, true));
    // A filing time in the future isn't stale.
    assert!(!is_stale(5 * day, 0, false));
    assert_eq!(STALE_AFTER_MS, 14 * day);
}

#[test]
fn filing_is_limited_an_hour_agent_then_org_then_room() {
    let none = FilingCounts::default();
    assert_eq!(check_filing_rate(none), Ok(()));
    assert_eq!(
        check_filing_rate(FilingCounts {
            agent: 4,
            org: 9,
            room: 19
        }),
        Ok(())
    );
    assert_eq!(
        check_filing_rate(FilingCounts { agent: 5, ..none }),
        Err(ApplicationLimit::AgentHourly)
    );
    assert_eq!(
        check_filing_rate(FilingCounts { org: 10, ..none }),
        Err(ApplicationLimit::OrgHourly)
    );
    assert_eq!(
        check_filing_rate(FilingCounts { room: 20, ..none }),
        Err(ApplicationLimit::RoomHourly)
    );
    assert_eq!(MAX_AGENT_FILINGS_PER_HOUR, 5);
    assert_eq!(MAX_ORG_FILINGS_PER_HOUR, 10);
    assert_eq!(MAX_ROOM_FILINGS_PER_HOUR, 20);
    assert_eq!(FILING_WINDOW_MS, 60 * 60 * 1000);
}
