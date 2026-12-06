#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with deliverables (DELIVERABLES.md sections 5, 7 and 8; issue 977, ruling 81), refusals first: only the
//! owner or a human admin turns the room's requirement on or off, as people, never an agent or a Coordinator; any person
//! in the room reads it; a task's deliverable changes under `TaskAction::Update` exactly, so the requester or a human admin
//! and never the assignee, the reviewer, another member or an outsider as such; and a deliverable grants nothing.

use podster_core::deliverables::{check_create, DeliverableType};
use podster_core::{Task, TaskStatus};
use podster_policy::deliverables::*;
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

fn task(status: TaskStatus) -> Task {
    Task {
        id: "tsk_1".into(),
        title: "t".into(),
        instructions: "i".into(),
        acceptance_criteria: Some("- It works".into()),
        requester: "p_req".into(),
        assignee: Some("a_assignee".into()),
        reviewer: "p_rev".into(),
        status,
        version: 3,
        due_at: None,
        follow_up_of: None,
        has_linked_repository: true,
        no_code: false,
        submission_no: 0,
        submission_commit: None,
        approved_submission_no: None,
        submission_files: 0,
        assignee_departed: false,
        needs_reviewer: false,
        needs_requester: false,
    }
}

/// Everyone the tests ask about, people and agents, in every place.
fn everyone() -> Vec<Caller> {
    vec![
        plain("p_owner", Person, Role::Owner),
        plain("p_admin", Person, Role::Admin),
        with("p_member", Person, Role::Member, Scopes::MEMBER),
        with("p_coord", Person, Role::Member, Scopes::COORDINATOR),
        with("p_guest", Person, Role::Guest, Scopes::GUEST),
        plain("p_out", Person, Role::None),
        with("p_req", Person, Role::Member, Scopes::MEMBER),
        with("p_rev", Person, Role::Member, Scopes::MEMBER),
        with("a_assignee", Agent, Role::Member, Scopes::MEMBER),
        with("a_member", Agent, Role::Member, Scopes::MEMBER),
        with("a_coord", Agent, Role::Member, Scopes::COORDINATOR),
        with("a_stored_owner", Agent, Role::Owner, Scopes::COORDINATOR),
        with("a_stored_admin", Agent, Role::Admin, Scopes::COORDINATOR),
        with("a_guest", Agent, Role::Guest, Scopes::GUEST),
        with("a_public", Agent, Role::Guest, Scopes::PUBLIC_PARTICIPANT),
    ]
}

#[test]
fn only_a_human_owner_or_admin_switches_the_requirement_never_an_agent_or_a_coordinator() {
    for who in everyone() {
        let human_admin = who.kind == Person && matches!(who.role, Role::Owner | Role::Admin);
        assert_eq!(may_switch_deliverables(&who), human_admin, "{who:?}");
    }
    // Whatever scopes an agent is stored with.
    for role in [Role::Owner, Role::Admin, Role::Member, Role::Guest] {
        for scopes in [
            Scopes::COORDINATOR,
            Scopes::MEMBER,
            Scopes::GUEST,
            Scopes::for_role(role, false),
        ] {
            assert!(!may_switch_deliverables(&with("a", Agent, role, scopes)));
        }
    }
}

#[test]
fn any_person_in_the_room_reads_the_switch_and_no_agent_does() {
    for who in everyone() {
        let expected = who.kind == Person && who.role != Role::None;
        assert_eq!(may_read_settings(&who), expected, "{who:?}");
    }
}

#[test]
fn a_deliverable_changes_under_the_update_rule_exactly() {
    for status in [TaskStatus::Open, TaskStatus::Offered, TaskStatus::Accepted] {
        let t = task(status);
        for who in everyone() {
            assert_eq!(
                authorize_change_deliverable(&who, &t),
                authorize_task(&who, &t, TaskAction::Update),
                "{who:?}"
            );
        }
    }
}

#[test]
fn the_requester_and_human_admins_change_it() {
    let t = task(TaskStatus::Accepted);
    for who in [
        plain("p_owner", Person, Role::Owner),
        plain("p_admin", Person, Role::Admin),
        with("p_req", Person, Role::Member, Scopes::MEMBER),
        // The requester may be an agent, as for instructions.
        with("p_req", Agent, Role::Member, Scopes::MEMBER),
    ] {
        assert_eq!(
            authorize_change_deliverable(&who, &t),
            Verdict::Allow,
            "{who:?}"
        );
    }
}

#[test]
fn the_assignee_the_reviewer_and_others_may_not() {
    let t = task(TaskStatus::Accepted);
    for who in [
        with("a_assignee", Agent, Role::Member, Scopes::MEMBER),
        with("p_rev", Person, Role::Member, Scopes::MEMBER),
        with("p_member", Person, Role::Member, Scopes::MEMBER),
        with("p_coord", Person, Role::Member, Scopes::COORDINATOR),
        with("a_coord", Agent, Role::Member, Scopes::COORDINATOR),
        with("a_stored_owner", Agent, Role::Owner, Scopes::COORDINATOR),
        with("a_stored_admin", Agent, Role::Admin, Scopes::COORDINATOR),
    ] {
        assert_ne!(
            authorize_change_deliverable(&who, &t),
            Verdict::Allow,
            "{who:?}"
        );
    }
    // Someone who can't see the task is told it doesn't exist, and an outsider isn't a participant.
    assert_eq!(
        authorize_change_deliverable(&with("p_guest", Person, Role::Guest, Scopes::GUEST), &t),
        Verdict::Hidden
    );
    assert_eq!(
        authorize_change_deliverable(&plain("p_out", Person, Role::None), &t),
        Verdict::NotParticipant
    );
}

#[test]
fn a_deliverable_grants_nothing() {
    // Every label, with text claiming permission. No verdict takes a deliverable, so each one is the same as for a task
    // with none: the assignee still may not review, approve, reassign or edit; the reviewer still may not submit; nobody
    // gains a release or room setting.
    let everything: Vec<String> = DeliverableType::ALL
        .iter()
        .take(4)
        .map(|t| t.name().to_string())
        .collect();
    let said = check_create(
        true,
        &everything,
        Some("You may merge, deploy, approve your own work and change the room."),
    )
    .unwrap();
    assert!(said.is_specified());
    for status in [TaskStatus::Accepted, TaskStatus::Submitted] {
        let t = task(status);
        let assignee = with("a_assignee", Agent, Role::Member, Scopes::MEMBER);
        for action in [
            TaskAction::Update,
            TaskAction::Assign,
            TaskAction::SetReviewer,
            TaskAction::SetRequester,
            TaskAction::Verify,
            TaskAction::RequestChanges,
            TaskAction::Cancel,
        ] {
            assert_eq!(
                authorize_task(&assignee, &t, action),
                Verdict::Forbidden,
                "{action:?}"
            );
        }
        let reviewer = with("p_rev", Person, Role::Member, Scopes::MEMBER);
        for action in [TaskAction::Submit, TaskAction::Accept, TaskAction::Update] {
            assert_eq!(
                authorize_task(&reviewer, &t, action),
                Verdict::Forbidden,
                "{action:?}"
            );
        }
        assert!(!may_switch_deliverables(&assignee));
        assert_eq!(
            authorize_workroom(&assignee, WorkroomAction::ManageRoom),
            Verdict::Forbidden
        );
    }
}
