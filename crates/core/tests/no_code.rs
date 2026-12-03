//! No-code tasks (the owner's ruling of 2026-12-03, issue 870): in a room with a linked repository, whoever creates a
//! task may mark it no code. It's submitted without a commit, it never names one, and nothing about it changes after.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use podster_core::*;

const SHA: &str = "abababababababababababababababababababab";

fn new(linked: bool, no_code: bool) -> NewTask {
    NewTask {
        id: "t".into(),
        title: "Recommend where fallback goes".into(),
        instructions: "A design note, no code.".into(),
        acceptance_criteria: None,
        assignee: Some("asg".into()),
        reviewer: Some("rev".into()),
        due_at: None,
        follow_up_of: None,
        has_linked_repository: linked,
        no_code,
    }
}

/// A task made by `req` and accepted by its assignee.
fn accepted(linked: bool, no_code: bool) -> Task {
    let made = decide_create("req", new(linked, no_code)).unwrap().task;
    decide(
        &made,
        "asg",
        Command::Accept { version: 1 },
        &Observed::default(),
    )
    .unwrap()
    .task
}

fn submit(note: &str, sha: Option<&str>) -> Command {
    Command::Submit {
        version: 2,
        artifacts: vec![],
        note: Some(note.into()),
        commit_sha: sha.map(Into::into),
    }
}

#[test]
fn only_a_task_in_a_room_with_a_linked_repository_can_be_marked_no_code() {
    let made = decide_create("req", new(true, true)).unwrap().task;
    assert!(made.no_code && made.has_linked_repository);
    assert!(!made.is_code_task());
    // In a room without a repository there's no code to leave out, so the mark is refused by name.
    assert_eq!(
        decide_create("req", new(false, true)).unwrap_err(),
        CoreError::InvalidField {
            field: "no_code",
            rule: field_rules::FieldRule::NeedsLinkedRepository
        }
    );
    // Unmarked tasks are code tasks in a linked room, and unaffected elsewhere.
    let code = decide_create("req", new(true, false)).unwrap().task;
    assert!(code.is_code_task() && !code.no_code);
    let plain = decide_create("req", new(false, false)).unwrap().task;
    assert!(!plain.is_code_task() && !plain.no_code);
}

#[test]
fn a_no_code_task_submits_with_a_note_only_and_is_approved_without_a_commit() {
    let task = accepted(true, true);
    let sent = decide(
        &task,
        "asg",
        submit("Fallback goes in the router.", None),
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(sent.status, TaskStatus::Submitted);
    assert_eq!(sent.submission_commit, None);
    // Review is unchanged: the reviewer approves the submission, with no commit to name.
    let done = decide(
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
    assert_eq!(done.status, TaskStatus::Completed);
    assert_eq!(done.approved_submission_no, Some(1));
    // The assignee still can't approve their own work.
    assert_eq!(
        decide(
            &sent,
            "asg",
            Command::Verify {
                submission_no: 1,
                commit_sha: None
            },
            &Observed::default()
        )
        .unwrap_err(),
        CoreError::SelfSignOff
    );
}

#[test]
fn a_no_code_task_names_no_commit() {
    let task = accepted(true, true);
    assert_eq!(
        decide(
            &task,
            "asg",
            submit("note", Some(SHA)),
            &Observed::default()
        )
        .unwrap_err(),
        CoreError::InvalidField {
            field: "commit_sha",
            rule: field_rules::FieldRule::NotForNoCodeTask
        }
    );
}

#[test]
fn a_no_code_tasks_approval_names_no_commit() {
    let task = accepted(true, true);
    let sent = decide(&task, "asg", submit("note", None), &Observed::default())
        .unwrap()
        .task;
    assert_eq!(
        decide(
            &sent,
            "rev",
            Command::Verify {
                submission_no: 1,
                commit_sha: Some(SHA.into()),
            },
            &Observed::default()
        )
        .unwrap_err(),
        CoreError::InvalidField {
            field: "commit_sha",
            rule: field_rules::FieldRule::NotForNoCodeTask
        }
    );
}

#[test]
fn a_code_task_in_a_linked_room_still_needs_its_commit() {
    let task = accepted(true, false);
    assert_eq!(
        decide(&task, "asg", submit("note", None), &Observed::default()).unwrap_err(),
        CoreError::InvalidField {
            field: "commit_sha",
            rule: field_rules::FieldRule::RequiredForLinkedRepository
        }
    );
    let sent = decide(
        &task,
        "asg",
        submit("note", Some(SHA)),
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(sent.submission_commit.as_deref(), Some(SHA));
}

#[test]
fn a_task_in_a_room_without_a_repository_is_unaffected() {
    let task = accepted(false, false);
    let sent = decide(&task, "asg", submit("note", None), &Observed::default())
        .unwrap()
        .task;
    assert_eq!(sent.status, TaskStatus::Submitted);
}

#[test]
fn the_no_code_rules_have_their_codes_and_sentences() {
    use field_rules::FieldRule;
    assert_eq!(FieldRule::NotForNoCodeTask.name(), "not_for_no_code_task");
    assert_eq!(
        FieldRule::NeedsLinkedRepository.name(),
        "needs_linked_repository"
    );
    for rule in [
        FieldRule::NotForNoCodeTask,
        FieldRule::NeedsLinkedRepository,
    ] {
        assert_eq!(rule.max(), None);
        assert!(rule.sentence().contains("no code") || rule.sentence().contains("no-code"));
    }
}

#[test]
fn no_command_changes_the_mark() {
    // `TaskPatch` has no such field, and every command on the task keeps it as it was made.
    for no_code in [true, false] {
        let task = accepted(true, no_code);
        let edited = decide(
            &task,
            "req",
            Command::Update {
                version: 2,
                patch: TaskPatch {
                    title: Some("Renamed".into()),
                    ..TaskPatch::default()
                },
            },
            &Observed::default(),
        )
        .unwrap()
        .task;
        assert_eq!(edited.no_code, no_code);
        let released = decide(
            &task,
            "asg",
            Command::Release {
                version: 2,
                reason: "later".into(),
            },
            &Observed::default(),
        )
        .unwrap()
        .task;
        assert_eq!(released.no_code, no_code);
    }
}
