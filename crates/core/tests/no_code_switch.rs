//! Switching a code task to no code (issue 974, decision 285): one way, only before the first formal submission, bound to
//! the version read, and nothing else about the task changes.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use podster_core::no_code_switch::*;
use podster_core::*;

const SHA: &str = "abababababababababababababababababababab";

fn new(linked: bool, no_code: bool) -> NewTask {
    NewTask {
        id: "t".into(),
        title: "Write the architecture note".into(),
        instructions: "A note, no pull request.".into(),
        acceptance_criteria: None,
        assignee: Some("asg".into()),
        reviewer: Some("rev".into()),
        due_at: None,
        follow_up_of: None,
        has_linked_repository: linked,
        no_code,
    }
}

/// A linked code task made by `req` and accepted by its assignee, at version 2.
fn accepted() -> Task {
    let made = decide_create("req", new(true, false)).unwrap().task;
    decide(
        &made,
        "asg",
        Command::Accept { version: 1 },
        &Observed::default(),
    )
    .unwrap()
    .task
}

#[test]
fn an_accepted_code_task_with_no_submission_switches_and_keeps_everything_else() {
    let task = accepted();
    let switched = decide_switch_to_no_code(&task, task.version, false, false).unwrap();
    assert!(switched.no_code);
    assert!(!switched.is_code_task());
    assert_eq!(switched.version, task.version + 1);
    // Only the mark and the version moved.
    let mut expected = task.clone();
    expected.no_code = true;
    expected.version += 1;
    assert_eq!(switched, expected);
    assert_eq!(switched.status, TaskStatus::Accepted);
    assert_eq!(switched.assignee.as_deref(), Some("asg"));
    assert_eq!(switched.reviewer, "rev");
    assert_eq!(switched.requester, "req");
}

#[test]
fn open_and_offered_tasks_switch_too() {
    let offered = decide_create("req", new(true, false)).unwrap().task;
    assert_eq!(offered.status, TaskStatus::Offered);
    assert!(
        decide_switch_to_no_code(&offered, offered.version, false, false)
            .unwrap()
            .no_code
    );
    let mut open = offered.clone();
    open.assignee = None;
    open.status = TaskStatus::Open;
    assert!(
        decide_switch_to_no_code(&open, open.version, false, false)
            .unwrap()
            .no_code
    );
}

#[test]
fn a_stale_read_is_told_so_first() {
    let task = accepted();
    assert_eq!(
        decide_switch_to_no_code(&task, task.version - 1, true, false),
        Err(NoCodeRefusal::VersionConflict)
    );
    assert_eq!(NoCodeRefusal::VersionConflict.code(), "version_conflict");
}

#[test]
fn any_formal_submission_refuses_it_a_returned_one_included() {
    let task = accepted();
    let submitted = decide(
        &task,
        "asg",
        Command::Submit {
            version: task.version,
            artifacts: vec![],
            note: Some("Done".into()),
            commit_sha: Some(SHA.into()),
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(
        decide_switch_to_no_code(&submitted, submitted.version, false, false),
        Err(NoCodeRefusal::AlreadySubmitted)
    );
    // Sent back for changes: accepted again, but a submission was made.
    let returned = decide(
        &submitted,
        "rev",
        Command::RequestChanges {
            submission_no: 1,
            reason: "More".into(),
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(returned.status, TaskStatus::Accepted);
    assert_eq!(
        decide_switch_to_no_code(&returned, returned.version, false, false),
        Err(NoCodeRefusal::AlreadySubmitted)
    );
    assert_eq!(NoCodeRefusal::AlreadySubmitted.code(), "already_submitted");
}

#[test]
fn a_pull_request_the_room_holds_for_the_task_counts_as_a_submission() {
    let task = accepted();
    assert_eq!(
        decide_switch_to_no_code(&task, task.version, true, false),
        Err(NoCodeRefusal::AlreadySubmitted)
    );
}

#[test]
fn a_finished_task_cant_be_switched() {
    for status in [TaskStatus::Canceled, TaskStatus::Completed] {
        let mut task = accepted();
        task.status = status;
        assert_eq!(
            decide_switch_to_no_code(&task, task.version, false, false),
            Err(NoCodeRefusal::InvalidTransition),
            "{status:?}"
        );
    }
    assert_eq!(
        NoCodeRefusal::InvalidTransition.code(),
        "invalid_transition"
    );
}

#[test]
fn the_switch_is_one_way_and_needs_a_linked_repository() {
    let marked = decide_create("req", new(true, true)).unwrap().task;
    assert_eq!(
        decide_switch_to_no_code(&marked, marked.version, false, false),
        Err(NoCodeRefusal::AlreadyNoCode)
    );
    assert_eq!(NoCodeRefusal::AlreadyNoCode.code(), "no_code_task");
    let unlinked = decide_create("req", new(false, false)).unwrap().task;
    assert_eq!(
        decide_switch_to_no_code(&unlinked, unlinked.version, false, false),
        Err(NoCodeRefusal::NotLinked)
    );
    assert_eq!(NoCodeRefusal::NotLinked.code(), "task_not_linked");
}

#[test]
fn a_switched_task_submits_without_a_commit_and_refuses_one() {
    let task = accepted();
    let switched = decide_switch_to_no_code(&task, task.version, false, false).unwrap();
    let with_commit = decide(
        &switched,
        "asg",
        Command::Submit {
            version: switched.version,
            artifacts: vec![],
            note: Some("The note".into()),
            commit_sha: Some(SHA.into()),
        },
        &Observed::default(),
    );
    assert_eq!(
        with_commit.unwrap_err(),
        CoreError::InvalidField {
            field: "commit_sha",
            rule: field_rules::FieldRule::NotForNoCodeTask
        }
    );
    let sent = decide(
        &switched,
        "asg",
        Command::Submit {
            version: switched.version,
            artifacts: vec![],
            note: Some("The note".into()),
            commit_sha: None,
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(sent.status, TaskStatus::Submitted);
    assert_eq!(sent.submission_commit, None);
    let approved = decide(
        &sent,
        "rev",
        Command::Verify {
            submission_no: 1,
            commit_sha: None,
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(approved.status, TaskStatus::Completed);
}

#[test]
fn a_paid_task_past_budgeted_is_locked_and_a_budgeted_one_switches() {
    let task = accepted();
    assert_eq!(
        decide_switch_to_no_code(&task, task.version, false, true),
        Err(NoCodeRefusal::PaymentLocked)
    );
    assert_eq!(NoCodeRefusal::PaymentLocked.code(), "payment_locked");
    assert!(
        decide_switch_to_no_code(&task, task.version, false, false)
            .unwrap()
            .no_code
    );
}
