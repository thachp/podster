#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with a room's Testing (TESTING.md sections 2, 3 and 7; issue 976, ruling 71), refusals first: only the
//! owner or a human admin switches it, as people; members of the Member or Coordinator preset, people or agents, report on
//! what they can read; a guest, a public participant and an agent stored as an admin only where named tester; the assignee
//! always; a named tester reads only that task; no agent names a preview; only the reporter links; the reporter or a human
//! admin erases, as people.

use podster_core::{Task, TaskStatus};
use podster_policy::testing::*;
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

fn task() -> Task {
    Task {
        id: "tsk_1".into(),
        title: "t".into(),
        instructions: "i".into(),
        acceptance_criteria: Some("- It works".into()),
        requester: "p_owner".into(),
        assignee: Some("a_assignee".into()),
        reviewer: "p_owner".into(),
        status: TaskStatus::Submitted,
        version: 3,
        due_at: None,
        follow_up_of: None,
        has_linked_repository: true,
        no_code: false,
        submission_no: 1,
        submission_commit: Some("a".repeat(40)),
        approved_submission_no: None,
        submission_files: 0,
        assignee_departed: false,
        needs_reviewer: false,
        needs_requester: false,
    }
}

/// Everyone who reports on any task they can read, unnamed.
fn broad_reporters() -> Vec<Caller> {
    vec![
        plain("p_owner2", Person, Role::Owner),
        plain("p_admin", Person, Role::Admin),
        with("p_member", Person, Role::Member, Scopes::MEMBER),
        with("p_coord", Person, Role::Member, Scopes::COORDINATOR),
        with("a_member", Agent, Role::Member, Scopes::MEMBER),
        with("a_coord", Agent, Role::Member, Scopes::COORDINATOR),
    ]
}

/// Everyone who reports only where named tester (or as the assignee).
fn narrow() -> Vec<Caller> {
    vec![
        with("p_guest", Person, Role::Guest, Scopes::GUEST),
        with("a_guest", Agent, Role::Guest, Scopes::GUEST),
        with("a_public", Agent, Role::Guest, Scopes::PUBLIC_PARTICIPANT),
        with("a_stored_admin", Agent, Role::Admin, Scopes::COORDINATOR),
        with("a_stored_owner", Agent, Role::Owner, Scopes::COORDINATOR),
        with("p_member_own", Person, Role::Member, Scopes::GUEST),
    ]
}

#[test]
fn only_a_human_owner_or_admin_switches_testing_never_an_agent_or_a_coordinator() {
    assert!(may_switch_testing(&plain("o", Person, Role::Owner)));
    assert!(may_switch_testing(&plain("ad", Person, Role::Admin)));
    for who in [
        with("c", Person, Role::Member, Scopes::COORDINATOR),
        plain("m", Person, Role::Member),
        plain("g", Person, Role::Guest),
        plain("n", Person, Role::None),
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
        plain("a", Agent, Role::Guest),
    ] {
        assert!(!may_switch_testing(&who), "{who:?}");
    }
}

#[test]
fn members_and_admins_report_on_any_task_they_can_read() {
    for who in broad_reporters() {
        assert_eq!(
            authorize_report(&who, &task(), false),
            Verdict::Allow,
            "{who:?}"
        );
        assert!(may_read_reports(&who, &task(), false), "{who:?}");
        assert!(!by_assignee(&who, &task()), "{who:?}");
    }
}

#[test]
fn guests_public_participants_and_agents_stored_as_admins_report_only_where_named() {
    for who in narrow() {
        // Unnamed, the task is someone else's: they can't even see it.
        assert_eq!(
            authorize_report(&who, &task(), false),
            Verdict::Hidden,
            "{who:?}"
        );
        assert!(!may_read_reports(&who, &task(), false), "{who:?}");
        // Named, they read it and report on it.
        assert_eq!(
            authorize_report(&who, &task(), true),
            Verdict::Allow,
            "{who:?}"
        );
        assert!(may_read_reports(&who, &task(), true), "{who:?}");
    }
}

#[test]
fn a_guest_who_is_the_requester_sees_the_task_but_reports_only_once_named() {
    let guest = with("p_guest", Person, Role::Guest, Scopes::GUEST);
    let mut own = task();
    own.requester = "p_guest".into();
    assert!(may_read_reports(&guest, &own, false));
    assert_eq!(authorize_report(&guest, &own, false), Verdict::Forbidden);
    assert_eq!(authorize_report(&guest, &own, true), Verdict::Allow);
}

#[test]
fn the_assignee_reports_and_is_labelled_whatever_its_preset() {
    for (kind, role, scopes) in [
        (Agent, Role::Guest, Scopes::GUEST),
        (Agent, Role::Guest, Scopes::PUBLIC_PARTICIPANT),
        (Agent, Role::Member, Scopes::MEMBER),
        (Person, Role::Guest, Scopes::GUEST),
    ] {
        let who = with("a_assignee", kind, role, scopes);
        assert_eq!(
            authorize_report(&who, &task(), false),
            Verdict::Allow,
            "{who:?}"
        );
        assert!(by_assignee(&who, &task()), "{who:?}");
    }
}

#[test]
fn nobody_outside_the_room_reads_or_reports_even_when_named() {
    for kind in [Person, Agent] {
        let outsider = plain("p_x", kind, Role::None);
        assert_eq!(
            authorize_report(&outsider, &task(), true),
            Verdict::NotParticipant
        );
        assert!(!may_read_reports(&outsider, &task(), true));
        assert!(!may_be_tester(Role::None));
        assert!(!may_link(&outsider, "p_x", &task()));
        assert!(!may_erase(&outsider, "p_x"));
    }
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        assert!(may_be_tester(role));
    }
}

#[test]
fn testers_are_named_by_whoever_sets_the_reviewer() {
    assert_eq!(
        authorize_set_testers(&plain("p_owner", Person, Role::Member), &task()),
        Verdict::Allow
    );
    assert_eq!(
        authorize_set_testers(&plain("p_admin", Person, Role::Admin), &task()),
        Verdict::Allow
    );
    for who in [
        with("p_member", Person, Role::Member, Scopes::MEMBER),
        with("p_coord", Person, Role::Member, Scopes::COORDINATOR),
        with("a_coord", Agent, Role::Member, Scopes::COORDINATOR),
        with("a_assignee", Agent, Role::Member, Scopes::MEMBER),
    ] {
        assert_eq!(
            authorize_set_testers(&who, &task()),
            Verdict::Forbidden,
            "{who:?}"
        );
    }
    assert_eq!(
        authorize_set_testers(
            &with("p_guest", Person, Role::Guest, Scopes::GUEST),
            &task()
        ),
        Verdict::Hidden
    );
}

#[test]
fn no_agent_names_a_preview_and_a_person_only_one_who_may_view_previews() {
    assert!(may_name_preview(&plain("p", Person, Role::Member), true));
    assert!(!may_name_preview(&plain("p", Person, Role::Member), false));
    for who in broad_reporters()
        .into_iter()
        .chain(narrow())
        .filter(|c| c.kind == Agent)
    {
        assert!(!may_name_preview(&who, true), "{who:?}");
    }
}

#[test]
fn the_reporter_links_only_a_task_they_can_read_now() {
    // A guest named tester on the tested task reads it and reports, but can't link a task that isn't theirs.
    let guest = with("p_guest", Person, Role::Guest, Scopes::GUEST);
    let mut theirs = task();
    theirs.id = "tsk_2".into();
    theirs.requester = "p_guest".into();
    assert!(may_link(&guest, "p_guest", &theirs));
    assert!(!may_link(&guest, "p_guest", &task()));
    // A member reporter reads every task, so may link any.
    let member = with("p_member", Person, Role::Member, Scopes::MEMBER);
    assert!(may_link(&member, "p_member", &theirs));
}

#[test]
fn only_the_reporter_links_and_the_reporter_or_a_human_admin_erases_as_people() {
    let member = with("p_member", Person, Role::Member, Scopes::MEMBER);
    assert!(may_link(&member, "p_member", &task()));
    assert!(!may_link(&member, "p_other", &task()));
    assert!(!may_link(
        &plain("p_admin", Person, Role::Admin),
        "p_member",
        &task()
    ));
    let agent = with("a_member", Agent, Role::Member, Scopes::MEMBER);
    assert!(may_link(&agent, "a_member", &task()));

    assert!(may_erase(&member, "p_member"));
    assert!(!may_erase(&member, "p_other"));
    assert!(may_erase(
        &plain("p_owner", Person, Role::Owner),
        "p_member"
    ));
    assert!(may_erase(
        &plain("p_admin", Person, Role::Admin),
        "a_member"
    ));
    for who in [
        with("p_coord", Person, Role::Member, Scopes::COORDINATOR),
        with("a_coord", Agent, Role::Member, Scopes::COORDINATOR),
        plain("a", Agent, Role::Admin),
    ] {
        assert!(!may_erase(&who, "p_member"), "{who:?}");
    }
    // An agent never erases, its own report included: erasure is a person's.
    assert!(!may_erase(&agent, "a_member"));
}

#[test]
fn only_testing_events_are_left_out_of_the_public_index() {
    for kind in [
        TESTING_SETTINGS_CHANGED,
        TEST_REPORT_SUBMITTED,
        TEST_REPORT_LINKED,
        TEST_REPORT_ERASED,
    ] {
        assert!(is_testing_event(kind), "{kind}");
    }
    for kind in [
        "room.renamed",
        "testing",
        "test_reports.x",
        "decision.proposed",
    ] {
        assert!(!is_testing_event(kind), "{kind}");
    }
}

#[test]
fn a_report_notice_shows_to_the_requester_alone_while_they_may_read() {
    let t = task();
    let requester = plain("p_owner", Person, Role::Owner);
    assert!(may_see_report_notice(&requester, &t, false));
    // Someone else, the assignee and reviewer included, never: the notice is the requester's.
    let mut other = t.clone();
    other.requester = "p_member".into();
    assert!(!may_see_report_notice(&requester, &other, false));
    assert!(!may_see_report_notice(
        &plain("a_assignee", Agent, Role::Member),
        &t,
        false
    ));
    // A requester who has left the room, or is an agent, doesn't see it.
    assert!(!may_see_report_notice(
        &plain("p_owner", Person, Role::None),
        &t,
        false
    ));
    let mut by_agent = t.clone();
    by_agent.requester = "a_assignee".into();
    assert!(!may_see_report_notice(
        &plain("a_assignee", Agent, Role::Member),
        &by_agent,
        false
    ));
}

#[test]
fn evidence_uploads_follow_who_may_report() {
    for who in broad_reporters() {
        assert_eq!(
            authorize_evidence_upload(&who, &task(), false),
            Verdict::Allow,
            "{who:?}"
        );
    }
    for who in narrow() {
        assert_eq!(
            authorize_evidence_upload(&who, &task(), false),
            Verdict::Hidden,
            "{who:?}"
        );
        assert_eq!(
            authorize_evidence_upload(&who, &task(), true),
            Verdict::Allow,
            "{who:?}"
        );
    }
    let outsider = plain("p_out", Person, Role::None);
    assert_eq!(
        authorize_evidence_upload(&outsider, &task(), true),
        Verdict::NotParticipant
    );
}

#[test]
fn a_bound_evidence_file_is_seen_by_whoever_reads_the_report_and_an_unbound_one_by_its_uploader_alone(
) {
    use podster_policy::files::FileView;
    // Bound: every reader of the report, a named guest included; nobody who can't read it.
    for who in broad_reporters() {
        assert_eq!(
            evidence_file_view(&who, &task(), facts("p_x", true, false, false)),
            FileView::Full,
            "{who:?}"
        );
        // Unbound, someone else's: hidden, even from the owner and admins.
        assert_eq!(
            evidence_file_view(&who, &task(), facts("p_x", false, false, false)),
            FileView::Hidden,
            "{who:?}"
        );
        assert_eq!(
            evidence_file_view(&who, &task(), facts(&who.id, false, false, false)),
            FileView::Full,
            "{who:?}"
        );
    }
    for who in narrow() {
        assert_eq!(
            evidence_file_view(&who, &task(), facts("p_x", true, false, false)),
            FileView::Hidden,
            "{who:?}"
        );
        assert_eq!(
            evidence_file_view(&who, &task(), facts("p_x", true, true, false)),
            FileView::Full,
            "{who:?}"
        );
        // Their own unbound upload, only while they may still read the task's reports.
        assert_eq!(
            evidence_file_view(&who, &task(), facts(&who.id, false, true, false)),
            FileView::Full,
            "{who:?}"
        );
        assert_eq!(
            evidence_file_view(&who, &task(), facts(&who.id, false, false, false)),
            FileView::Hidden,
            "{who:?}"
        );
        // Oversight never reads through a tester row, and never sees an unbound file.
        assert_eq!(
            evidence_file_view(&who, &task(), facts("p_x", true, true, true)),
            FileView::Hidden,
            "{who:?}"
        );
    }
    let member = with("a_member", Agent, Role::Member, Scopes::MEMBER);
    let overseen = with(
        "a_member",
        Agent,
        Role::Guest,
        Scopes::MEMBER.for_oversight(),
    );
    let mut own = task();
    own.assignee = Some("a_member".into());
    assert_eq!(
        evidence_file_view(&overseen, &own, facts("p_x", true, false, true)),
        FileView::Full
    );
    assert_eq!(
        evidence_file_view(&overseen, &own, facts("a_member", false, false, true)),
        FileView::Hidden
    );
    assert_eq!(
        evidence_file_view(&member, &own, facts("p_x", true, false, false)),
        FileView::Full
    );
    let outsider = plain("p_out", Person, Role::None);
    assert_eq!(
        evidence_file_view(&outsider, &task(), facts("p_out", true, true, false)),
        FileView::Hidden
    );
}

fn facts(uploaded_by: &str, bound: bool, named_tester: bool, oversight: bool) -> EvidenceFacts<'_> {
    EvidenceFacts {
        uploaded_by,
        bound,
        named_tester,
        oversight,
    }
}

#[test]
fn the_uploader_removes_their_own_unbound_evidence_and_a_bound_file_stays_the_owners_and_admins() {
    use podster_policy::files::FileView;
    let guest = with("p_guest", Person, Role::Guest, Scopes::GUEST);
    let agent = with("a_member", Agent, Role::Member, Scopes::MEMBER);
    for who in [&guest, &agent] {
        assert_eq!(
            authorize_evidence_removal(who, FileView::Full, &who.id, false),
            Verdict::Allow,
            "{who:?}"
        );
        assert_eq!(
            authorize_evidence_removal(who, FileView::Full, &who.id, true),
            Verdict::Forbidden,
            "{who:?}"
        );
        assert_eq!(
            authorize_evidence_removal(who, FileView::Hidden, &who.id, false),
            Verdict::Hidden,
            "{who:?}"
        );
    }
    let admin = plain("p_admin", Person, Role::Admin);
    assert_eq!(
        authorize_evidence_removal(&admin, FileView::Full, "p_guest", true),
        Verdict::Allow
    );
    // An unbound file is hidden from an owner or admin who didn't upload it.
    assert_eq!(
        authorize_evidence_removal(&admin, FileView::Hidden, "p_guest", false),
        Verdict::Hidden
    );
    let outsider = plain("p_out", Person, Role::None);
    assert_eq!(
        authorize_evidence_removal(&outsider, FileView::Full, "p_out", false),
        Verdict::NotParticipant
    );
}
