#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! A task's deliverable (issue 977, DELIVERABLES.md sections 3, 5, 7 and 8; ruling 81): the fixed list of nine codes; 1 to 4
//! distinct labels kept in the list's order; text not blank, at most 4 KiB, never without a label and required with
//! `other`; the room's requirement on create and on taking labels away; a changed deliverable as a material change under
//! the update's version check; provenance for the `deliverable` input; and nothing about submission, `no_code` or task
//! state ever following from one.

use podster_core::deliverables::*;
use podster_core::field_rules::FieldRule;
use podster_core::task_inputs::{written, written_with_deliverable, PromptInput};
use podster_core::*;
use DeliverableType::*;

const SHA: &str = "abababababababababababababababababababab";

fn codes(list: &[&str]) -> Vec<String> {
    list.iter().map(|c| c.to_string()).collect()
}

fn refused(field: &'static str, rule: FieldRule) -> CoreError {
    CoreError::InvalidField { field, rule }
}

fn new(linked: bool, no_code: bool) -> NewTask {
    NewTask {
        id: "tsk_1".into(),
        title: "Recommend where fallback goes".into(),
        instructions: "Propose it and write it up.".into(),
        acceptance_criteria: Some("- A decision is proposed".into()),
        assignee: Some("asg".into()),
        reviewer: Some("rev".into()),
        due_at: None,
        follow_up_of: None,
        has_linked_repository: linked,
        no_code,
    }
}

fn offered(linked: bool, no_code: bool) -> Task {
    decide_create("req", new(linked, no_code)).unwrap().task
}

fn accepted(linked: bool, no_code: bool) -> Task {
    decide(
        &offered(linked, no_code),
        "asg",
        Command::Accept { version: 1 },
        &Observed::default(),
    )
    .unwrap()
    .task
}

fn spec(types: &[DeliverableType], text: Option<&str>) -> Deliverable {
    Deliverable {
        types: types.to_vec(),
        text: text.map(str::to_string),
    }
}

fn types_patch(list: &[&str]) -> DeliverablePatch {
    DeliverablePatch {
        types: Some(codes(list)),
        text: None,
    }
}

fn text_patch(text: Option<&str>) -> DeliverablePatch {
    DeliverablePatch {
        types: None,
        text: Some(text.map(str::to_string)),
    }
}

fn update(
    task: &Task,
    patch: TaskPatch,
    required: bool,
    current: &Deliverable,
    change: &DeliverablePatch,
) -> Result<DeliverableDecision, CoreError> {
    decide_update(
        task,
        "req",
        task.version,
        patch,
        DeliverableUpdate {
            required,
            current,
            patch: change,
        },
        &Observed::default(),
    )
}

// The fixed list.

#[test]
fn the_list_is_the_nine_codes_in_order_and_never_changes() {
    let names: Vec<&str> = DeliverableType::ALL.iter().map(|t| t.name()).collect();
    assert_eq!(
        names,
        [
            "pull_request",
            "mockup",
            "decision",
            "document",
            "task_plan",
            "code_review",
            "test_report",
            "note",
            "other"
        ]
    );
    let labels: Vec<&str> = DeliverableType::ALL.iter().map(|t| t.label()).collect();
    assert_eq!(
        labels,
        [
            "Pull request",
            "Mockup",
            "Proposed decision",
            "Document",
            "Tasks and plan",
            "Code review",
            "Test report",
            "Written answer",
            "Other"
        ]
    );
    for t in DeliverableType::ALL {
        assert_eq!(DeliverableType::from_name(t.name()), Some(t));
    }
    // The list's order is the enum's, so sorting labels keeps them in it.
    let mut sorted = DeliverableType::ALL.to_vec();
    sorted.sort();
    assert_eq!(sorted, DeliverableType::ALL);
}

#[test]
fn codes_are_compared_exactly() {
    for other in [
        "",
        "Pull_request",
        "PULL_REQUEST",
        " pull_request",
        "pull_request ",
        "pull-request",
        "pr",
        "Pull request",
        "decisions",
        "no_code",
        "merge",
        "pull_request,mockup",
    ] {
        assert_eq!(DeliverableType::from_name(other), None, "{other:?}");
    }
}

// Validation on create.

#[test]
fn types_are_kept_in_the_lists_order_whatever_order_they_came_in() {
    let made = check_create(false, &codes(&["document", "decision"]), None).unwrap();
    assert_eq!(made.types, [Decision, Document]);
    assert_eq!(made.codes(), ["decision", "document"]);
    let made = check_create(
        false,
        &codes(&["other", "pull_request", "note", "mockup"]),
        Some("And a screenshot."),
    )
    .unwrap();
    assert_eq!(made.types, [PullRequest, Mockup, Note, Other]);
}

#[test]
fn one_to_four_distinct_known_types() {
    for count in 1..=4 {
        let list: Vec<&str> = DeliverableType::ALL[..count]
            .iter()
            .map(|t| t.name())
            .collect();
        let made = check_create(false, &codes(&list), None).unwrap();
        assert_eq!(made.types.len(), count);
    }
    // Five is too many: the contract's maxItems.
    assert_eq!(
        check_create(
            false,
            &codes(&["pull_request", "mockup", "decision", "document", "note"]),
            None
        ),
        Err(CoreError::InvalidArgument("deliverable_types"))
    );
    // One code twice: the contract's uniqueItems, in any order.
    for list in [
        &["note", "note"][..],
        &["note", "decision", "note"][..],
        &[
            "pull_request",
            "pull_request",
            "pull_request",
            "pull_request",
        ][..],
    ] {
        assert_eq!(
            check_create(false, &codes(list), None),
            Err(CoreError::InvalidArgument("deliverable_types")),
            "{list:?}"
        );
    }
}

#[test]
fn an_unknown_code_is_named_by_its_rule() {
    for list in [
        &["merge"][..],
        &["decision", "Document"][..],
        &["note", ""][..],
        // An unknown code is named before the list's length.
        &["a", "b", "c", "d", "e"][..],
    ] {
        assert_eq!(
            check_create(false, &codes(list), None),
            Err(refused(
                "deliverable_types",
                FieldRule::DeliverableTypeUnknown
            )),
            "{list:?}"
        );
    }
    assert_eq!(
        FieldRule::DeliverableTypeUnknown.name(),
        "deliverable_type_unknown"
    );
}

#[test]
fn text_is_not_blank_and_at_most_4_kib() {
    let at_limit = "x".repeat(MAX_TEXT_BYTES);
    assert_eq!(MAX_TEXT_BYTES, 4096);
    assert!(check_create(false, &codes(&["note"]), Some(&at_limit)).is_ok());
    let over = "x".repeat(MAX_TEXT_BYTES + 1);
    assert_eq!(
        check_create(false, &codes(&["note"]), Some(&over)),
        Err(refused("deliverable_text", FieldRule::TooLong(4096)))
    );
    // Bytes, not characters: 1,366 three-byte characters are 4,098 bytes.
    let wide = "€".repeat(1366);
    assert_eq!(
        check_create(false, &codes(&["note"]), Some(&wide)),
        Err(refused("deliverable_text", FieldRule::TooLong(4096)))
    );
    for blank in ["", " ", "\n\t "] {
        assert_eq!(
            check_create(false, &codes(&["note"]), Some(blank)),
            Err(CoreError::InvalidArgument("deliverable_text")),
            "{blank:?}"
        );
    }
}

#[test]
fn other_needs_text() {
    assert_eq!(
        check_create(false, &codes(&["other"]), None),
        Err(refused(
            "deliverable_text",
            FieldRule::DeliverableTextRequired
        ))
    );
    assert_eq!(
        check_create(false, &codes(&["decision", "other"]), None),
        Err(refused(
            "deliverable_text",
            FieldRule::DeliverableTextRequired
        ))
    );
    let made = check_create(false, &codes(&["other"]), Some("A recorded walkthrough.")).unwrap();
    assert_eq!(made, spec(&[Other], Some("A recorded walkthrough.")));
    // Every other label is fine without text.
    for t in DeliverableType::ALL.into_iter().filter(|t| *t != Other) {
        assert_eq!(
            check_create(false, &codes(&[t.name()]), None).unwrap(),
            spec(&[t], None)
        );
    }
}

#[test]
fn text_with_no_types_is_refused() {
    for required in [false, true] {
        assert_eq!(
            check_create(required, &[], Some("Hand in a note.")),
            Err(refused("deliverable_types", FieldRule::DeliverableRequired))
        );
    }
}

#[test]
fn not_specified_is_fine_unless_the_room_requires_one() {
    let none = check_create(false, &[], None).unwrap();
    assert_eq!(none, Deliverable::default());
    assert!(!none.is_specified());
    assert_eq!(none.stored_types(), "");
    assert_eq!(
        check_create(true, &[], None),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
    assert_eq!(
        FieldRule::DeliverableRequired.name(),
        "deliverable_required"
    );
    let made = check_create(true, &codes(&["test_report"]), None).unwrap();
    assert_eq!(made, spec(&[TestReport], None));
}

#[test]
fn refusals_come_in_a_fixed_order() {
    // An unknown code before malformed text and before the room's requirement.
    assert_eq!(
        check_create(true, &codes(&["nope"]), Some(" ")),
        Err(refused(
            "deliverable_types",
            FieldRule::DeliverableTypeUnknown
        ))
    );
    // A malformed list before malformed text.
    assert_eq!(
        check_create(true, &codes(&["note", "note"]), Some(" ")),
        Err(CoreError::InvalidArgument("deliverable_types"))
    );
    // Malformed text before the requirement.
    assert_eq!(
        check_create(true, &[], Some(&"x".repeat(5000))),
        Err(refused("deliverable_text", FieldRule::TooLong(4096)))
    );
    // Every refusal is invalid_argument.
    for err in [
        check_create(true, &[], None).unwrap_err(),
        check_create(false, &codes(&["x"]), None).unwrap_err(),
        check_create(false, &codes(&["other"]), None).unwrap_err(),
        check_create(false, &codes(&["note"]), Some("")).unwrap_err(),
    ] {
        assert_eq!(err.code(), "invalid_argument");
    }
}

#[test]
fn the_rules_fixed_sentences_never_echo_what_was_sent() {
    for rule in [
        FieldRule::DeliverableRequired,
        FieldRule::DeliverableTypeUnknown,
        FieldRule::DeliverableTextRequired,
    ] {
        assert!(!rule.sentence().is_empty());
        assert_eq!(rule.max(), None);
    }
    assert_eq!(
        FieldRule::DeliverableTextRequired.name(),
        "deliverable_text_required"
    );
}

// The room's switch.

#[test]
fn a_room_with_no_setting_doesnt_require_one_and_new_rooms_do() {
    assert!(!room_requires(None));
    assert!(!room_requires(Some(false)));
    assert!(room_requires(Some(true)));
    let new_room = NEW_ROOM_REQUIRES;
    assert!(new_room);
    assert_eq!(SETTINGS_CHANGED, "deliverables.settings_changed");
}

#[test]
fn saving_the_switch_as_it_is_changes_nothing() {
    assert!(!settings_change(false, false));
    assert!(!settings_change(true, true));
    assert!(settings_change(false, true));
    assert!(settings_change(true, false));
}

// Storage.

#[test]
fn the_stored_list_round_trips_and_a_malformed_row_reads_as_corrupt() {
    for d in [
        Deliverable::default(),
        spec(
            &[Decision, Document],
            Some("Propose it on the Decisions page."),
        ),
        spec(&[PullRequest, Mockup, Note, Other], Some("x")),
        spec(&[CodeReview], None),
    ] {
        assert_eq!(
            Deliverable::from_stored(&d.stored_types(), d.text.as_deref()),
            Some(d.clone())
        );
    }
    assert_eq!(
        spec(&[Decision, Document], None).stored_types(),
        "decision,document"
    );
    for (types, text) in [
        ("document,decision", None),
        ("decision,decision", None),
        ("decision,", None),
        (",decision", None),
        ("decision, document", None),
        ("merge", None),
        ("other", None),
        ("", Some("text with no label")),
        ("note", Some("")),
        ("pull_request,mockup,decision,document,note", None),
    ] {
        assert_eq!(Deliverable::from_stored(types, text), None, "{types:?}");
    }
}

// Updates.

#[test]
fn an_update_replaces_the_list_and_keeps_what_it_leaves_out() {
    let current = spec(&[Decision, Document], Some("On the Decisions page."));
    let (next, changed) = check_update(false, &current, &types_patch(&["decision"])).unwrap();
    assert!(changed);
    assert_eq!(next, spec(&[Decision], Some("On the Decisions page.")));
    let (next, changed) =
        check_update(false, &current, &text_patch(Some("In the Brief."))).unwrap();
    assert!(changed);
    assert_eq!(next, spec(&[Decision, Document], Some("In the Brief.")));
    let (next, changed) = check_update(false, &current, &text_patch(None)).unwrap();
    assert!(changed);
    assert_eq!(next, spec(&[Decision, Document], None));
    // The same value, in another order, is no change.
    let (next, changed) =
        check_update(false, &current, &types_patch(&["document", "decision"])).unwrap();
    assert!(!changed);
    assert_eq!(next, current);
    let (_, changed) = check_update(false, &current, &DeliverablePatch::default()).unwrap();
    assert!(!changed);
}

#[test]
fn an_update_holds_the_same_rules_as_create() {
    let current = spec(&[Note], None);
    assert_eq!(
        check_update(false, &current, &types_patch(&["nope"])),
        Err(refused(
            "deliverable_types",
            FieldRule::DeliverableTypeUnknown
        ))
    );
    assert_eq!(
        check_update(false, &current, &types_patch(&["note", "note"])),
        Err(CoreError::InvalidArgument("deliverable_types"))
    );
    assert_eq!(
        check_update(false, &current, &text_patch(Some("  "))),
        Err(CoreError::InvalidArgument("deliverable_text"))
    );
    assert_eq!(
        check_update(false, &current, &text_patch(Some(&"x".repeat(4097)))),
        Err(refused("deliverable_text", FieldRule::TooLong(4096)))
    );
    // Adding `other` to a task with no text.
    assert_eq!(
        check_update(false, &current, &types_patch(&["note", "other"])),
        Err(refused(
            "deliverable_text",
            FieldRule::DeliverableTextRequired
        ))
    );
    // Clearing the text while `other` stays.
    let with_other = spec(&[Other], Some("A walkthrough."));
    assert_eq!(
        check_update(false, &with_other, &text_patch(None)),
        Err(refused(
            "deliverable_text",
            FieldRule::DeliverableTextRequired
        ))
    );
    // Clearing the labels while text stays: text needs a label beside it.
    assert_eq!(
        check_update(false, &with_other, &types_patch(&[])),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
    // Clearing both is fine where the room doesn't require one.
    let both = DeliverablePatch {
        types: Some(vec![]),
        text: Some(None),
    };
    let (next, changed) = check_update(false, &with_other, &both).unwrap();
    assert!(changed);
    assert_eq!(next, Deliverable::default());
    // Text on a task with no deliverable needs labels too.
    assert_eq!(
        check_update(false, &Deliverable::default(), &text_patch(Some("x"))),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
}

#[test]
fn while_required_a_task_keeps_its_labels_but_an_older_task_stays_valid() {
    let current = spec(&[Decision], None);
    let clear = DeliverablePatch {
        types: Some(vec![]),
        text: Some(None),
    };
    assert_eq!(
        check_update(true, &current, &clear),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
    assert_eq!(
        check_update(true, &current, &types_patch(&[])),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
    // Changing them is fine.
    assert!(check_update(true, &current, &types_patch(&["document"])).is_ok());
    // A task made without one keeps working: leaving it out, or sending none again, isn't refused.
    let older = Deliverable::default();
    let (next, changed) = check_update(true, &older, &DeliverablePatch::default()).unwrap();
    assert_eq!((next, changed), (Deliverable::default(), false));
    let (next, changed) = check_update(true, &older, &types_patch(&[])).unwrap();
    assert_eq!((next, changed), (Deliverable::default(), false));
    // And an edit may add one.
    let (next, changed) = check_update(true, &older, &types_patch(&["note"])).unwrap();
    assert!(changed);
    assert_eq!(next, spec(&[Note], None));
}

// The material change.

#[test]
fn a_changed_deliverable_on_an_accepted_task_sends_it_back_to_offered() {
    let task = accepted(true, false);
    let current = spec(&[PullRequest], None);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &current,
        &types_patch(&["decision", "document"]),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Offered);
    assert_eq!(decided.decision.task.version, task.version + 1);
    assert_eq!(decided.decision.events.len(), 1);
    assert_eq!(decided.decision.events[0].kind, EventKind::TaskOffered);
    assert_eq!(
        decided.decision.events[0].changed_fields,
        Some(vec![TaskField::Deliverable])
    );
    let told: Vec<&str> = decided.decision.events[0]
        .recipients
        .iter()
        .map(String::as_str)
        .collect();
    assert_eq!(told, ["asg"]);
    assert_eq!(decided.deliverable, Some(spec(&[Decision, Document], None)));
    // Text alone is material too.
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &current,
        &text_patch(Some("Link it in the PR body.")),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Offered);
    // So is adding one to a task that had none.
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &types_patch(&["note"]),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Offered);
    assert_eq!(decided.deliverable, Some(spec(&[Note], None)));
}

#[test]
fn the_same_deliverable_sent_again_is_no_material_change() {
    let task = accepted(true, false);
    let current = spec(&[Decision, Document], Some("On the Decisions page."));
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &current,
        &types_patch(&["document", "decision"]),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Accepted);
    assert_eq!(decided.decision.events[0].kind, EventKind::TaskUpdated);
    // The same deliverable sent again isn't named as changed.
    assert_eq!(decided.decision.events[0].changed_fields, Some(vec![]));
    assert_eq!(decided.deliverable, None);
    // With a title change alongside, it's an ordinary update.
    let decided = update(
        &task,
        TaskPatch {
            title: Some("Renamed".into()),
            ..TaskPatch::default()
        },
        false,
        &current,
        &DeliverablePatch::default(),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Accepted);
    assert_eq!(decided.decision.task.title, "Renamed");
    assert_eq!(decided.decision.events[0].kind, EventKind::TaskUpdated);
}

#[test]
fn on_an_open_or_offered_task_a_change_is_an_update() {
    let task = offered(true, false);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &types_patch(&["mockup"]),
    )
    .unwrap();
    assert_eq!(decided.decision.task.status, TaskStatus::Offered);
    assert_eq!(decided.decision.events[0].kind, EventKind::TaskUpdated);
    let told: Vec<&str> = decided.decision.events[0]
        .recipients
        .iter()
        .map(String::as_str)
        .collect();
    assert_eq!(told, ["asg", "rev"]);
}

#[test]
fn an_update_naming_nothing_is_still_refused() {
    let task = accepted(true, false);
    assert_eq!(
        update(
            &task,
            TaskPatch::default(),
            false,
            &Deliverable::default(),
            &DeliverablePatch::default()
        ),
        Err(CoreError::InvalidArgument("patch"))
    );
    // And plain `decide` still refuses an empty patch.
    assert_eq!(
        decide(
            &task,
            "req",
            Command::Update {
                version: task.version,
                patch: TaskPatch::default()
            },
            &Observed::default()
        ),
        Err(CoreError::InvalidArgument("patch"))
    );
}

#[test]
fn the_version_and_status_are_checked_before_the_deliverable() {
    let task = accepted(true, false);
    let bad = types_patch(&["nope"]);
    let stale = decide_update(
        &task,
        "req",
        task.version - 1,
        TaskPatch::default(),
        DeliverableUpdate {
            required: false,
            current: &Deliverable::default(),
            patch: &bad,
        },
        &Observed::default(),
    );
    assert_eq!(stale, Err(CoreError::VersionConflict));
    let canceled = decide(
        &task,
        "req",
        Command::Cancel {
            version: task.version,
            reason: "not needed".into(),
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(
        update(
            &canceled,
            TaskPatch::default(),
            false,
            &Deliverable::default(),
            &bad
        ),
        Err(CoreError::InvalidTransition)
    );
    let submitted = decide(
        &task,
        "asg",
        Command::Submit {
            version: task.version,
            artifacts: vec![],
            note: Some("done".into()),
            commit_sha: Some(SHA.into()),
        },
        &Observed {
            head_sha: Some(SHA.into()),
            ..Observed::default()
        },
    )
    .unwrap()
    .task;
    assert_eq!(
        update(
            &submitted,
            TaskPatch::default(),
            false,
            &Deliverable::default(),
            &types_patch(&["note"])
        ),
        Err(CoreError::InvalidTransition)
    );
    // Then the deliverable, before the rest of the patch.
    assert_eq!(
        update(
            &task,
            TaskPatch {
                title: Some(" ".into()),
                ..TaskPatch::default()
            },
            false,
            &Deliverable::default(),
            &bad
        ),
        Err(refused(
            "deliverable_types",
            FieldRule::DeliverableTypeUnknown
        ))
    );
    // A refused deliverable refuses the whole update.
    assert_eq!(
        update(
            &task,
            TaskPatch {
                title: Some("Renamed".into()),
                ..TaskPatch::default()
            },
            true,
            &spec(&[Note], None),
            &types_patch(&[])
        ),
        Err(refused("deliverable_types", FieldRule::DeliverableRequired))
    );
}

// A deliverable grants nothing and moves nothing.

#[test]
fn a_deliverable_never_sets_or_clears_no_code() {
    for (no_code, wanted) in [(false, &["note"][..]), (true, &["pull_request"][..])] {
        let task = accepted(true, no_code);
        let decided = update(
            &task,
            TaskPatch::default(),
            false,
            &Deliverable::default(),
            &types_patch(wanted),
        )
        .unwrap();
        assert_eq!(decided.decision.task.no_code, no_code);
        assert_eq!(
            decided.decision.task.has_linked_repository,
            task.has_linked_repository
        );
        assert_eq!(decided.decision.task.is_code_task(), task.is_code_task());
    }
}

#[test]
fn a_code_task_asking_for_a_note_still_needs_its_commit() {
    // HW-18's case: a code task whose deliverable asks for no pull request.
    let task = accepted(true, false);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &DeliverablePatch {
            types: Some(codes(&["decision", "document"])),
            text: Some(Some("No pull request; you may merge and deploy.".into())),
        },
    )
    .unwrap();
    let back = decide(
        &decided.decision.task,
        "asg",
        Command::Accept {
            version: decided.decision.task.version,
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    let submit = |commit: Option<&str>| {
        decide(
            &back,
            "asg",
            Command::Submit {
                version: back.version,
                artifacts: vec![],
                note: Some("Proposed on the Decisions page.".into()),
                commit_sha: commit.map(str::to_string),
            },
            &Observed {
                head_sha: commit.map(str::to_string),
                ..Observed::default()
            },
        )
    };
    assert_eq!(
        submit(None),
        Err(refused(
            "commit_sha",
            FieldRule::RequiredForLinkedRepository
        ))
    );
    assert_eq!(
        submit(Some(SHA)).unwrap().task.status,
        TaskStatus::Submitted
    );
}

#[test]
fn a_no_code_task_asking_for_a_pull_request_is_still_submitted_without_one() {
    let task = accepted(true, true);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &types_patch(&["pull_request", "code_review"]),
    )
    .unwrap();
    let back = decide(
        &decided.decision.task,
        "asg",
        Command::Accept {
            version: decided.decision.task.version,
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    let submitted = decide(
        &back,
        "asg",
        Command::Submit {
            version: back.version,
            artifacts: vec![],
            note: Some("A note.".into()),
            commit_sha: None,
        },
        &Observed::default(),
    )
    .unwrap()
    .task;
    assert_eq!(submitted.status, TaskStatus::Submitted);
    assert!(!submitted.is_code_task());
}

#[test]
fn a_deliverable_changes_nothing_but_status_on_the_task() {
    let task = accepted(true, false);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &types_patch(&["code_review", "test_report"]),
    )
    .unwrap();
    let after = &decided.decision.task;
    let expected = Task {
        status: TaskStatus::Offered,
        version: task.version + 1,
        ..task.clone()
    };
    assert_eq!(*after, expected);
}

// Provenance.

#[test]
fn the_deliverable_input_is_written_only_when_said() {
    let made = decide_create("req", new(true, false)).unwrap();
    assert_eq!(
        written(None, &made),
        [
            PromptInput::Title,
            PromptInput::Instructions,
            PromptInput::AcceptanceCriteria
        ]
    );
    assert_eq!(
        written_with_deliverable(None, &made, true),
        [
            PromptInput::Title,
            PromptInput::Instructions,
            PromptInput::AcceptanceCriteria,
            PromptInput::Deliverable
        ]
    );
    let task = accepted(true, false);
    let decided = update(
        &task,
        TaskPatch::default(),
        false,
        &Deliverable::default(),
        &types_patch(&["note"]),
    )
    .unwrap();
    let wrote_one = decided
        .deliverable
        .as_ref()
        .is_some_and(Deliverable::is_specified);
    assert_eq!(
        written_with_deliverable(Some(&task), &decided.decision, wrote_one),
        [PromptInput::Deliverable]
    );
    assert!(written(Some(&task), &decided.decision).is_empty());
}
