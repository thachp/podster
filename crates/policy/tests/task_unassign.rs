#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may take a task back from its assignee (TASK-UNASSIGN.md section 3; ruling 132): its requester or the room's owner or
//! a human admin; never the assignee itself; a Coordinator only as requester (Q1); from `accepted`, people only (Q2).

use podster_core::{Task, TaskStatus};
use podster_policy::task_unassign::*;
use podster_policy::*;
use PrincipalKind::*;

fn task(status: TaskStatus) -> Task {
    Task {
        id: "t".into(),
        title: "x".into(),
        instructions: "y".into(),
        acceptance_criteria: None,
        requester: "req".into(),
        assignee: Some("asg".into()),
        reviewer: "rev".into(),
        status,
        version: 2,
        due_at: None,
        follow_up_of: None,
        has_linked_repository: false,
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

fn caller(id: &str, kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role,
        scopes: Scopes::for_role(role, false),
    }
}

fn coordinator(id: &str, kind: PrincipalKind) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role: Role::Member,
        scopes: Scopes {
            tasks: TaskScope::Coordinate,
            ..Scopes::MEMBER
        },
    }
}

const ALLOW: UnassignVerdict = UnassignVerdict::Task(Verdict::Allow);
const FORBIDDEN: UnassignVerdict = UnassignVerdict::Task(Verdict::Forbidden);

#[test]
fn the_requester_the_owner_and_human_admins_may_from_offered_and_accepted() {
    for status in [TaskStatus::Offered, TaskStatus::Accepted] {
        for who in [
            caller("req", Person, Role::Member),
            caller("req", Person, Role::Guest),
            caller("own", Person, Role::Owner),
            caller("adm", Person, Role::Admin),
            // A Coordinator that requested the task may, as any requester.
            coordinator("req", Person),
        ] {
            assert_eq!(
                authorize_unassign(&who, &task(status)),
                ALLOW,
                "{who:?} {status:?}"
            );
        }
    }
}

#[test]
fn an_agent_requester_may_take_back_an_offer_but_not_accepted_work() {
    for who in [
        caller("req", Agent, Role::Member),
        coordinator("req", Agent),
    ] {
        assert_eq!(
            authorize_unassign(&who, &task(TaskStatus::Offered)),
            ALLOW,
            "{who:?}"
        );
        assert_eq!(
            authorize_unassign(&who, &task(TaskStatus::Accepted)),
            UnassignVerdict::PersonOnly,
            "{who:?}"
        );
    }
}

#[test]
fn the_assignee_never_takes_it_back_from_itself_whoever_else_it_is() {
    for status in [TaskStatus::Offered, TaskStatus::Accepted] {
        let mut own = task(status);
        own.requester = "asg".into();
        for who in [
            caller("asg", Agent, Role::Member),
            caller("asg", Person, Role::Member),
            caller("asg", Person, Role::Admin),
            caller("asg", Person, Role::Owner),
        ] {
            assert_eq!(
                authorize_unassign(&who, &own),
                FORBIDDEN,
                "{who:?} {status:?}"
            );
            assert_eq!(
                authorize_unassign(&who, &task(status)),
                FORBIDDEN,
                "{who:?} {status:?}"
            );
        }
    }
}

#[test]
fn nobody_else_may_and_coordinators_get_no_assignee_authority() {
    for status in [TaskStatus::Offered, TaskStatus::Accepted] {
        for who in [
            caller("rev", Person, Role::Member),
            caller("rev", Agent, Role::Member),
            caller("other", Person, Role::Member),
            caller("other", Agent, Role::Member),
            coordinator("other", Person),
            coordinator("other", Agent),
            // An agent stored as an admin or owner holds a guest's authority, and can't see a task it isn't party to.
        ] {
            assert_eq!(
                authorize_unassign(&who, &task(status)),
                FORBIDDEN,
                "{who:?} {status:?}"
            );
        }
        for role in [Role::Admin, Role::Owner, Role::Guest] {
            assert_eq!(
                authorize_unassign(&caller("other", Agent, role), &task(status)),
                UnassignVerdict::Task(Verdict::Hidden),
                "{role:?}"
            );
        }
        assert_eq!(
            authorize_unassign(&caller("req", Person, Role::None), &task(status)),
            UnassignVerdict::Task(Verdict::NotParticipant)
        );
    }
}

#[test]
fn other_statuses_pass_policy_and_are_left_to_core() {
    // `invalid_transition` is core's answer; an agent requester isn't `person_only` there.
    for status in [
        TaskStatus::Open,
        TaskStatus::Submitted,
        TaskStatus::Completed,
        TaskStatus::Canceled,
    ] {
        assert_eq!(
            authorize_unassign(&caller("req", Agent, Role::Member), &task(status)),
            ALLOW,
            "{status:?}"
        );
    }
}

#[test]
fn a_refused_take_back_is_recorded_by_a_fixed_name() {
    assert_eq!(
        denied_change_name("POST", &["tasks", "tsk_1", "unassign"]),
        Some("task.unassign")
    );
}
