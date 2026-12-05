#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may switch a code task to no code (issue 974, decision 284): whoever may edit the task's instructions, its requester
//! or the room's owner or a human admin, and nobody else.

use podster_core::{Task, TaskStatus};
use podster_policy::no_code_switch::*;
use podster_policy::*;
use PrincipalKind::*;

fn task() -> Task {
    Task {
        id: "t".into(),
        title: "x".into(),
        instructions: "y".into(),
        acceptance_criteria: None,
        requester: "req".into(),
        assignee: Some("asg".into()),
        reviewer: "rev".into(),
        status: TaskStatus::Accepted,
        version: 2,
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

fn caller(id: &str, kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role,
        scopes: Scopes::for_role(role, false),
    }
}

#[test]
fn the_requester_the_owner_and_human_admins_may() {
    for who in [
        caller("req", Person, Role::Member),
        // An agent that asked for the work may take its code away, as it may edit what it asked for.
        caller("req", Agent, Role::Member),
        caller("own", Person, Role::Owner),
        caller("adm", Person, Role::Admin),
    ] {
        assert_eq!(
            authorize_switch_to_no_code(&who, &task()),
            Verdict::Allow,
            "{who:?}"
        );
    }
}

#[test]
fn the_assignee_the_reviewer_and_other_members_may_not() {
    for who in [
        caller("asg", Agent, Role::Member),
        caller("asg", Person, Role::Member),
        caller("rev", Person, Role::Member),
        caller("other", Person, Role::Member),
    ] {
        assert_eq!(
            authorize_switch_to_no_code(&who, &task()),
            Verdict::Forbidden,
            "{who:?}"
        );
    }
}

#[test]
fn an_agent_stored_as_an_admin_has_no_admin_authority() {
    assert_ne!(
        authorize_switch_to_no_code(&caller("agt", Agent, Role::Admin), &task()),
        Verdict::Allow
    );
}

#[test]
fn someone_outside_the_room_or_who_cant_see_the_task_learns_nothing() {
    assert_eq!(
        authorize_switch_to_no_code(&caller("x", Person, Role::None), &task()),
        Verdict::NotParticipant
    );
    // A guest sees only its own tasks.
    assert_eq!(
        authorize_switch_to_no_code(&caller("x", Agent, Role::Guest), &task()),
        Verdict::Hidden
    );
}

#[test]
fn a_refused_switch_is_named_from_the_route_only() {
    assert_eq!(
        denied_change_name("POST", &["tasks", "tsk_1", "no-code"]),
        Some("task.switch_to_no_code")
    );
    assert_eq!(TASK_SWITCHED_TO_NO_CODE, "task.switched_to_no_code");
}
