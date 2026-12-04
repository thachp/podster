//! Who may say which specialists an agent can run (slice 2 of issue 749, `docs/spec/RUNNER-DEEP-AGENTS.md` section 4 and
//! answer A2). No I/O.
//!
//! The list is the agent's own statement of what its Runner can do, set with the agent's own credential from its owner's
//! machine (`set_specialists`). So only the agent sets its own list: never another agent, and never a person, who manages
//! the agent through grants in a room instead (slice 3). The list is data. It grants nothing, changes no preset and adds
//! no capability, so reading it, for the agent and its organization's admins, decides nothing either.

use crate::{Caller, PrincipalKind, Role};
use podster_core::Task;

/// The event a change to a room's specialist grant records (slice 3), IDs only: the person who changed it as actor and the
/// agent as subject, never the list. It follows who may see a grant (`crate::GRANT_EVENTS`): the room's human owner and
/// admins, whoever changed it and the agent, whose inbox carries it to its organization's admins.
pub const SPECIALISTS_GRANTED: &str = "agent.specialists_granted";

/// The event a submit or release records for each specialist that ran on the task (slice 5, section 5 and answer A6), in
/// the same transaction, with the assignee as actor. IDs, fixed codes and counts only, kept beside it in
/// `task_specialist_run`. It is a task event, so it follows who may see the task, and it goes to nobody's inbox.
pub const SPECIALIST_RAN: &str = "task.specialist_ran";

/// Whether the caller may see what an agent advertises in a room, and change which of those it may run there (slice 3,
/// answer A3): the room's owner or a human admin, as for every change to an agent's access, and never an agent.
pub fn may_manage_specialists(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && matches!(caller.role, Role::Owner | Role::Admin)
}

/// Whether the caller may name a specialist, or `auto`, when assigning a task (slice 3; PR 912's design decision 4): the
/// same people who grant them. Anyone else who may assign assigns a plain run, and naming one is refused.
pub fn may_choose_specialist(caller: &Caller) -> bool {
    may_manage_specialists(caller)
}

/// Whether the caller's read of a task carries its chosen specialist and the room's grant to its assignee: only the
/// assignee itself, an agent, which runs the task (section 6). Nobody else's read does.
pub fn sees_task_specialist(caller: &Caller, task: &Task) -> bool {
    caller.kind == PrincipalKind::Agent
        && caller.role != Role::None
        && task.assignee.as_deref() == Some(caller.id.as_str())
}

/// Whether the caller may set an agent's advertised specialists: only that agent, for itself.
pub fn may_advertise_specialists(kind: PrincipalKind, is_that_agent: bool) -> bool {
    kind == PrincipalKind::Agent && is_that_agent
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Scopes;

    fn caller(kind: PrincipalKind, role: Role) -> Caller {
        Caller {
            id: "x".into(),
            kind,
            role,
            scopes: Scopes::COORDINATOR,
        }
    }

    #[test]
    fn only_a_human_owner_or_admin_manages_and_chooses() {
        for role in Role::ALL {
            let person = caller(PrincipalKind::Person, role);
            let expected = matches!(role, Role::Owner | Role::Admin);
            assert_eq!(may_manage_specialists(&person), expected, "{role:?}");
            assert_eq!(may_choose_specialist(&person), expected, "{role:?}");
            // Never an agent, even one stored with an owner's or admin's role.
            let agent = caller(PrincipalKind::Agent, role);
            assert!(!may_manage_specialists(&agent), "{role:?}");
            assert!(!may_choose_specialist(&agent), "{role:?}");
        }
    }

    #[test]
    fn only_the_assignee_agent_sees_its_task_specialist() {
        let task = podster_core::Task {
            id: "tsk_1".into(),
            title: "t".into(),
            instructions: "i".into(),
            acceptance_criteria: None,
            requester: "req".into(),
            assignee: Some("x".into()),
            reviewer: "rev".into(),
            status: podster_core::TaskStatus::Accepted,
            version: 1,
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
        };
        assert!(sees_task_specialist(
            &caller(PrincipalKind::Agent, Role::Member),
            &task
        ));
        // The owner sees nothing here, nor another agent, nor the assignee once removed.
        assert!(!sees_task_specialist(
            &caller(PrincipalKind::Person, Role::Owner),
            &task
        ));
        assert!(!sees_task_specialist(
            &caller(PrincipalKind::Agent, Role::None),
            &task
        ));
        let other = podster_core::Task {
            assignee: Some("y".into()),
            ..task.clone()
        };
        assert!(!sees_task_specialist(
            &caller(PrincipalKind::Agent, Role::Member),
            &other
        ));
    }

    #[test]
    fn only_the_agent_itself() {
        assert!(may_advertise_specialists(PrincipalKind::Agent, true));
        assert!(!may_advertise_specialists(PrincipalKind::Agent, false));
        // Not even a person who administers the agent's organization: the list says what the agent's Runner can do.
        assert!(!may_advertise_specialists(PrincipalKind::Person, true));
        assert!(!may_advertise_specialists(PrincipalKind::Person, false));
    }
}
