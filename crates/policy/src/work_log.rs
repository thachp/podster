//! Who may attach and read a submission's Agent work log (issue 980; AGENT-WORK-LOG.md sections 5 and 6). Decided from
//! the room's current state on every request, never from anything a client sends, and denies by default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Attach a draft ([`may_attach`]) | The agent that made the submission, with a person linked on its credential |
//! | Attach Runner's observed part ([`may_attach_observed`]) | That agent, only through its own Runner pairing, proven from the gateway's claim and the agent's pairing now (ruling 104) |
//! | Read a draft ([`reads_log`]) | That agent, and its controller: the person linked when it attached the log. Never a reviewer, requester, the room's owner or admins, or an organization admin's oversight |
//! | Read a shared log, or that one was withdrawn or removed ([`reads_log`]) | Whoever reads the submission it belongs to, and its controller |
//! | Read an omitted log | Only the agent and its controller, as for a draft: nobody else learns a draft existed |
//! | Edit, share or omit a draft ([`may_review`]) | Its controller, as a person in the room, while the room's record of the agent's controller still names them |
//! | Withdraw a shared log ([`may_withdraw`]) | Its controller, as a person in the room, even after control moved; or, once that record names another person, an admin of the agent's organization, as a person in the room |
//! | Remove a shared log ([`may_remove`]) | The room's owner or a human admin, as a person |
//!
//! A log's events ([`sees_event`]) are ID-only. `drafted` is seen by its actor, the agent that attached the draft, and its
//! subject, the controller; `omitted` only by its actor, the controller, who left the draft out. Neither is sent to anyone
//! but the controller. `shared`, `withdrawn` and `removed` go to whoever reads the submission's work, and to the
//! controller.
//!
//! Everyone else is answered as if there were no log (`work_log_not_found`), so a refusal says nothing about whether one
//! exists. No room visibility, setting or route makes a log public.
use crate::{can_see_task, is_human_admin, task_view, ArtifactView, Caller, PrincipalKind, Role};
use podster_core::Task;

/// An agent attached a draft. Its subject is the controller, the one person told (their `work_log_review` notification).
pub const WORK_LOG_DRAFTED: &str = "submission.work_log_drafted";
/// The controller shared a draft. Its subject is the controller.
pub const WORK_LOG_SHARED: &str = "submission.work_log_shared";
/// The controller left a draft out. Its subject is the controller.
pub const WORK_LOG_OMITTED: &str = "submission.work_log_omitted";
/// A shared log was withdrawn. Its subject is the controller.
pub const WORK_LOG_WITHDRAWN: &str = "submission.work_log_withdrawn";
/// A shared log was removed by the room's owner or a human admin. Its subject is the controller.
pub const WORK_LOG_REMOVED: &str = "submission.work_log_removed";

/// Every work-log event.
pub const WORK_LOG_EVENTS: [&str; 5] = [
    WORK_LOG_DRAFTED,
    WORK_LOG_SHARED,
    WORK_LOG_OMITTED,
    WORK_LOG_WITHDRAWN,
    WORK_LOG_REMOVED,
];

/// Whether an event is a work-log event, which [`sees_event`] decides alone.
pub fn is_work_log_event(kind: &str) -> bool {
    WORK_LOG_EVENTS.contains(&kind)
}

/// Whether the caller sees a work-log event in the room's activity, by its kind, actor (who moved the log), task and
/// subject (the log's controller). A draft's events never reach anyone a draft doesn't, so a reviewer can't learn one
/// existed; the others go to whoever reads the task's submitted work, as the shared log does.
pub fn sees_event(
    caller: &Caller,
    kind: &str,
    actor: &str,
    task: Option<&Task>,
    subject: Option<&str>,
) -> bool {
    if caller.role == Role::None {
        return false;
    }
    let controller = caller.kind == PrincipalKind::Person && subject == Some(caller.id.as_str());
    match kind {
        WORK_LOG_DRAFTED | WORK_LOG_OMITTED => controller || actor == caller.id,
        WORK_LOG_SHARED | WORK_LOG_WITHDRAWN | WORK_LOG_REMOVED => {
            controller
                || task.is_some_and(|task| {
                    can_see_task(caller, task)
                        && task_view(caller, task).artifacts == ArtifactView::All
                })
        }
        _ => false,
    }
}

/// Whether the caller may edit, share or omit a draft whose recorded controller is `controller`: that person alone, as a
/// person in the room, and only while the room's record of who controls the agent (`current`) still names them. Someone
/// who no longer controls the agent can't release its words.
pub fn may_review(caller: &Caller, controller: &str, current: Option<&str>) -> bool {
    caller.kind == PrincipalKind::Person
        && caller.role != Role::None
        && caller.id.as_str() == controller
        && current == Some(controller)
}

/// Whether control of the agent moved away from `controller`: the room's record of its controller names another person.
/// No record, or one that names nobody, isn't a move.
pub fn control_moved(controller: &str, current: Option<&str>) -> bool {
    current.is_some_and(|person| !person.is_empty() && person != controller)
}

/// Whether the caller may withdraw a shared log: its recorded controller, as a person in the room, whoever controls the
/// agent now (taking content back is the safe direction); or, once [`control_moved`], an admin of the agent's
/// organization (`admins_agent_org`), as a person in the room.
pub fn may_withdraw(
    caller: &Caller,
    controller: &str,
    current: Option<&str>,
    admins_agent_org: bool,
) -> bool {
    caller.kind == PrincipalKind::Person
        && caller.role != Role::None
        && (caller.id.as_str() == controller
            || (control_moved(controller, current) && admins_agent_org))
}

/// Whether the caller may remove a shared log: the room's owner or a human admin.
pub fn may_remove(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && (caller.role == Role::Owner || is_human_admin(caller))
}

/// What [`reads_log`] needs about the log and the caller's view of its submission.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LogFacts<'a> {
    /// The log's state's name, as core's `WorkLogState::name` gives it.
    pub state: &'a str,
    /// The agent that attached it, which is the submission's submitter.
    pub attached_by: &'a str,
    /// The person linked on the agent's credential when it attached the log.
    pub controller: &'a str,
    /// The caller reads this submission as `get_task` shows it: they may read the task, and its submissions are all
    /// theirs to read or this one is their own.
    pub reads_submission: bool,
    /// The caller reads as an organization admin's oversight of its own agent (decision 7), not as themselves.
    pub oversight: bool,
}

/// Whether the caller may attach a log to a submission `submitted_by` made: only the agent itself, and only while a person
/// is linked on its credential (`controller`), who alone reviews the draft. A person never attaches one: their note is
/// their own words.
pub fn may_attach(caller: &Caller, submitted_by: &str, controller: Option<&str>) -> bool {
    caller.kind == PrincipalKind::Agent
        && caller.id.as_str() == submitted_by
        && controller.is_some_and(|c| !c.is_empty())
}

/// The capability Runner attaches a log with, which the gateway names in its pairing claim on that call only.
pub const ATTACH_CAPABILITY: &str = "attach_work_log";

/// Whether the caller may attach Runner's observed part (ruling 104): [`may_attach`], and this request came through the
/// agent's own Runner pairing holding `attach_work_log`, read in Rust from the gateway's claim and the agent's pairing now
/// (`runner_rules::holds_runner_pairing_for`). Never from the body, the model's words or another of the agent's credentials:
/// MCP, A2A and any other Agent Auth client carry no claim, so they never may.
pub fn may_attach_observed(
    caller: &Caller,
    submitted_by: &str,
    controller: Option<&str>,
    pairing: &crate::runner_rules::PairingFacts,
) -> bool {
    may_attach(caller, submitted_by, controller)
        && crate::runner_rules::holds_runner_pairing_for(pairing, ATTACH_CAPABILITY)
}

/// Whether the caller may read this log, in any state it's in.
pub fn reads_log(caller: &Caller, facts: &LogFacts) -> bool {
    let author = caller.kind == PrincipalKind::Agent && caller.id.as_str() == facts.attached_by;
    let controller = caller.kind == PrincipalKind::Person && caller.id.as_str() == facts.controller;
    match facts.state {
        // A draft, or one its controller left out, is the agent's and its controller's alone: an oversight read is the
        // admin reading as the agent, and decision 7's oversight never reaches a draft.
        "draft" | "omitted" => !facts.oversight && (author || controller),
        "shared" | "withdrawn" | "removed" => facts.reads_submission || author || controller,
        _ => false,
    }
}
