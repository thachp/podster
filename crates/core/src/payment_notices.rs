//! The payer's paid-task notifications (issue 846, slice P9b; docs/spec/PAID-TASKS-SCREENS.md section 3, "Today cards", and
//! the owner's answer to its question 5): fund it, release it, and a debit that didn't go through. No I/O.
//!
//! - **When one is made.** A task offered to someone while its budget isn't funded yet asks its payer to fund it; work
//!   approved on a funded task asks its payer to release it. A debit that failed after Checkout already makes an ID-only
//!   event to its payer (slice P5), which carries the third.
//! - **When one shows.** Each is about a state, not a moment: every time the payer reads their notifications, it shows only
//!   while the record and the task are still as it says. A card that would ask for what can't be done now isn't shown.
//! - **Only the payer**, a person, ever has one. Who that is, and whether they may still read the task, is the room's.

use crate::payments::Status;
use crate::TaskStatus;

/// A payer's paid-task notification.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// The task is offered and its budget isn't funded: fund it before work starts.
    Fund,
    /// The work was approved and the task is funded: release the payment.
    Release,
    /// The payer's debit failed after Checkout, so nothing was paid: fund it again or remove the budget.
    Failed,
}

impl Notice {
    pub const ALL: [Notice; 3] = [Notice::Fund, Notice::Release, Notice::Failed];

    /// The notification's kind, as a person's store and the API name it.
    pub fn kind(self) -> &'static str {
        match self {
            Notice::Fund => "payment_fund",
            Notice::Release => "payment_release",
            Notice::Failed => "payment_failed",
        }
    }

    pub fn from_kind(kind: &str) -> Option<Notice> {
        Notice::ALL.into_iter().find(|n| n.kind() == kind)
    }

    /// The room event that carries it to the payer: one of its own for the first two, and slice P5's failed debit.
    pub fn event(self) -> &'static str {
        match self {
            Notice::Fund => "payment.fund_due",
            Notice::Release => "payment.release_due",
            Notice::Failed => "payment.failed",
        }
    }

    /// The notification a payment event makes for the person it's delivered to, when that person is the record's payer.
    pub fn of_event(kind: &str) -> Option<Notice> {
        Notice::ALL.into_iter().find(|n| n.event() == kind)
    }
}

/// What a notification is checked against, each time it's read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    /// The record's state now.
    pub status: Status,
    /// Whether the record's last debit failed after Checkout (`failure_code` `payment_failed`).
    pub failed: bool,
    /// The task's state now.
    pub task: TaskStatus,
    /// Whether the task is offered to someone now.
    pub has_assignee: bool,
    /// Whether new money may go in now: `PAID_TASKS` on and the room private.
    pub switched_on: bool,
}

/// Whether a new budget, or a new offer, owes the payer a "fund it" notification: the task is offered to someone and its
/// record is a budget that nobody has started to fund.
pub fn fund_due(status: Status, failed: bool, task: TaskStatus, has_assignee: bool) -> bool {
    status == Status::Budgeted && !failed && task == TaskStatus::Offered && has_assignee
}

/// Whether a task's move owes the payer a "release it" notification: the work was just approved, and the record is funded.
pub fn release_due(before: TaskStatus, after: TaskStatus, status: Status) -> bool {
    before != TaskStatus::Completed && after == TaskStatus::Completed && status == Status::Funded
}

/// Whether a notification still shows, as the record and the task are now. Funding is asked for only while it can be
/// done; a release while the work stays approved and the money is in; a failed debit until it's funded again or removed.
pub fn visible(notice: Notice, facts: Facts) -> bool {
    match notice {
        Notice::Fund => {
            facts.switched_on
                && fund_due(facts.status, facts.failed, facts.task, facts.has_assignee)
        }
        Notice::Release => facts.status == Status::Funded && facts.task == TaskStatus::Completed,
        Notice::Failed => facts.status == Status::CheckoutOpen && facts.failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(status: Status, task: TaskStatus) -> Facts {
        Facts {
            status,
            failed: false,
            task,
            has_assignee: true,
            switched_on: true,
        }
    }

    #[test]
    fn kinds_and_events_round_trip() {
        for notice in Notice::ALL {
            assert_eq!(Notice::from_kind(notice.kind()), Some(notice));
            assert_eq!(Notice::of_event(notice.event()), Some(notice));
        }
        assert_eq!(Notice::from_kind("mention"), None);
        assert_eq!(Notice::of_event("payment.funded"), None);
        assert_eq!(Notice::of_event("payment.budget_set"), None);
    }

    #[test]
    fn funding_is_asked_for_only_on_an_offered_unfunded_budget() {
        assert!(fund_due(Status::Budgeted, false, TaskStatus::Offered, true));
        assert!(!fund_due(Status::Budgeted, false, TaskStatus::Open, false));
        assert!(!fund_due(
            Status::Budgeted,
            false,
            TaskStatus::Accepted,
            true
        ));
        assert!(!fund_due(Status::Budgeted, true, TaskStatus::Offered, true));
        assert!(!fund_due(
            Status::CheckoutOpen,
            false,
            TaskStatus::Offered,
            true
        ));
        assert!(!fund_due(Status::Funded, false, TaskStatus::Offered, true));
        assert!(!fund_due(
            Status::Budgeted,
            false,
            TaskStatus::Offered,
            false
        ));
    }

    #[test]
    fn release_is_asked_for_once_the_funded_work_is_approved() {
        assert!(release_due(
            TaskStatus::Submitted,
            TaskStatus::Completed,
            Status::Funded
        ));
        assert!(!release_due(
            TaskStatus::Completed,
            TaskStatus::Completed,
            Status::Funded
        ));
        assert!(!release_due(
            TaskStatus::Submitted,
            TaskStatus::Accepted,
            Status::Funded
        ));
        for status in Status::ALL.into_iter().filter(|s| *s != Status::Funded) {
            assert!(!release_due(
                TaskStatus::Submitted,
                TaskStatus::Completed,
                status
            ));
        }
    }

    #[test]
    fn each_shows_only_while_its_state_holds() {
        assert!(visible(
            Notice::Fund,
            facts(Status::Budgeted, TaskStatus::Offered)
        ));
        // Switched off, or in a public room, funding can't be done, so it isn't asked for.
        let off = Facts {
            switched_on: false,
            ..facts(Status::Budgeted, TaskStatus::Offered)
        };
        assert!(!visible(Notice::Fund, off));
        assert!(!visible(
            Notice::Fund,
            facts(Status::CheckoutOpen, TaskStatus::Offered)
        ));
        assert!(!visible(
            Notice::Fund,
            facts(Status::Budgeted, TaskStatus::Canceled)
        ));

        assert!(visible(
            Notice::Release,
            facts(Status::Funded, TaskStatus::Completed)
        ));
        // A release waits while paid tasks are off, and nothing is lost, so it still shows.
        let off = Facts {
            switched_on: false,
            ..facts(Status::Funded, TaskStatus::Completed)
        };
        assert!(visible(Notice::Release, off));
        assert!(!visible(
            Notice::Release,
            facts(Status::ReleaseApproved, TaskStatus::Completed)
        ));
        assert!(!visible(
            Notice::Release,
            facts(Status::Funded, TaskStatus::Accepted)
        ));

        let failed = Facts {
            failed: true,
            ..facts(Status::CheckoutOpen, TaskStatus::Offered)
        };
        assert!(visible(Notice::Failed, failed));
        assert!(!visible(
            Notice::Failed,
            facts(Status::CheckoutOpen, TaskStatus::Offered)
        ));
        assert!(!visible(
            Notice::Failed,
            Facts {
                failed: true,
                ..facts(Status::Funded, TaskStatus::Offered)
            }
        ));
    }
}
