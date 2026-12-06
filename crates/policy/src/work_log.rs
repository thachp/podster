//! Who may attach and read a submission's Agent work log (issue 980; AGENT-WORK-LOG.md sections 5 and 6). Decided from
//! the room's current state on every request, never from anything a client sends, and denies by default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Attach a draft ([`may_attach`]) | The agent that made the submission, with a person linked on its credential |
//! | Read a draft ([`reads_log`]) | That agent, and its controller: the person linked when it attached the log. Never a reviewer, requester, the room's owner or admins, or an organization admin's oversight |
//! | Read a shared log, or that one was withdrawn or removed ([`reads_log`]) | Whoever reads the submission it belongs to, and its controller |
//! | Read an omitted log | Only the agent and its controller, as for a draft: nobody else learns a draft existed |
//!
//! Everyone else is answered as if there were no log (`work_log_not_found`), so a refusal says nothing about whether one
//! exists. No room visibility, setting or route makes a log public.
use crate::{Caller, PrincipalKind};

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
