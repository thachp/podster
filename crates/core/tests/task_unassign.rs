#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Taking a task back from its assignee (TASK-UNASSIGN.md sections 4, 5 and 8; ruling 132): from `offered` or `accepted`
//! to `open` with nobody, never by the assignee itself, one ID-only `task.unassigned` event to the former assignee and the
//! requester, and refused while a paid task's payee is locked.

use podster_core::payments::{
    task_move_allowed, task_move_allowed_with, PaymentRefusal, Status, TaskMove,
};
use podster_core::*;
use TaskStatus::*;

fn task(status: TaskStatus) -> Task {
    Task {
        id: "t".into(),
        title: "title".into(),
        instructions: "instructions".into(),
        acceptance_criteria: None,
        requester: "req".into(),
        assignee: (status != Open).then(|| "asg".to_string()),
        reviewer: "rev".into(),
        status,
        version: 5,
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

const UNASSIGN: Command = Command::Unassign { version: 5 };

#[test]
fn offered_and_accepted_go_back_to_open_with_nobody() {
    for from in [Offered, Accepted] {
        let before = task(from);
        let decision = decide(&before, "adm", UNASSIGN, &Observed::default()).unwrap();
        assert_eq!(decision.task.status, Open, "{from:?}");
        assert_eq!(decision.task.assignee, None, "{from:?}");
        assert_eq!(decision.task.version, 6);
        // Nothing else on the task changes.
        assert_eq!(
            Task {
                status: from,
                assignee: before.assignee.clone(),
                version: 5,
                ..decision.task.clone()
            },
            before
        );
    }
}

#[test]
fn one_event_tells_the_former_assignee_and_the_requester_never_the_actor_or_reviewer() {
    let decision = decide(&task(Accepted), "adm", UNASSIGN, &Observed::default()).unwrap();
    assert_eq!(decision.events.len(), 1);
    let event = &decision.events[0];
    assert_eq!(event.kind, EventKind::TaskUnassigned);
    assert_eq!(event.kind.name(), "task.unassigned");
    assert_eq!(event.reason, None, "no reason, as with assign (Q5)");
    assert_eq!(
        event
            .recipients
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["asg", "req"]
    );
    // The requester acting isn't told of their own act.
    let by_requester = decide(&task(Offered), "req", UNASSIGN, &Observed::default()).unwrap();
    assert_eq!(
        by_requester.events[0]
            .recipients
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["asg"]
    );
    // Not a handoff: nobody is handed anything.
    assert_eq!(
        handoff_of(EventKind::TaskUnassigned, "adm", &decision.task),
        None
    );
}

#[test]
fn open_submitted_and_finished_tasks_are_invalid_transitions() {
    for from in [Open, Submitted, Completed, Canceled] {
        assert_eq!(
            decide(&task(from), "adm", UNASSIGN, &Observed::default()).unwrap_err(),
            CoreError::InvalidTransition,
            "{from:?}"
        );
    }
}

#[test]
fn a_stale_version_is_a_conflict() {
    assert_eq!(
        decide(
            &task(Accepted),
            "adm",
            Command::Unassign { version: 4 },
            &Observed::default()
        )
        .unwrap_err(),
        CoreError::VersionConflict
    );
}

#[test]
fn the_assignee_never_takes_it_back_from_itself() {
    // Even when it's also the requester: it declines or releases with a reason instead.
    for from in [Offered, Accepted] {
        let mut own = task(from);
        own.requester = "asg".into();
        assert_eq!(
            decide(&own, "asg", UNASSIGN, &Observed::default()).unwrap_err(),
            CoreError::NotAllowed,
            "{from:?}"
        );
    }
}

#[test]
fn a_locked_payee_refuses_it_and_a_budget_alone_does_not() {
    for status in [
        Status::CheckoutOpen,
        Status::Funded,
        Status::NeedsReview,
        Status::Disputed,
    ] {
        assert_eq!(
            task_move_allowed(Some((status, Some("asg"))), TaskMove::Unassign),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
        // Locked to an agent's controller too (slice P5b).
        assert_eq!(
            task_move_allowed_with(
                Some((status, Some("per_owner"))),
                Some("agt_a"),
                TaskMove::Unassign
            ),
            Err(PaymentRefusal::Locked),
            "{status:?}"
        );
    }
    for record in [
        None,
        Some((Status::Budgeted, None)),
        Some((Status::Refunded, Some("asg"))),
    ] {
        assert_eq!(
            task_move_allowed(record, TaskMove::Unassign),
            Ok(()),
            "{record:?}"
        );
    }
}

#[test]
fn a_queued_offer_or_change_request_for_the_former_assignee_is_never_sent_after() {
    use podster_core::a2a::{may_send_kind, AttemptKind, AttemptState, NoSend};
    for (kind, from) in [
        (AttemptKind::Offer, Offered),
        (AttemptKind::ChangeRequest, Accepted),
    ] {
        let before = task(from);
        // Sendable while the task is still with the agent on that trigger.
        assert_eq!(
            may_send_kind(
                kind,
                &before,
                Some("evt_1"),
                "asg",
                "evt_1",
                AttemptState::Queued,
                false
            ),
            Ok(())
        );
        let after = decide(&before, "adm", UNASSIGN, &Observed::default())
            .unwrap()
            .task;
        assert_eq!(
            may_send_kind(
                kind,
                &after,
                Some("evt_1"),
                "asg",
                "evt_1",
                AttemptState::Queued,
                false
            ),
            Err(NoSend::OfferMovedOn),
            "{kind:?}"
        );
    }
}
