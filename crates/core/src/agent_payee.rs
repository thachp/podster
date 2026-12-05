//! Paying the person who controls an agent (issue 846, slice P5b; PAID-TASKS.md section 1 and the owner's ruling of
//! 2026-12-04, decision 282: "only people are paid, people are owner of agents"). No I/O.
//!
//! - **Who is paid.** A task offered to an agent pays the person who controls that agent: the person who linked the
//!   credential the agent's latest command in the room came with, as the gateway's assertion named them (decision 195's
//!   "controlling person", recorded per request), never a field a client sends. The room keeps that person for each agent
//!   ([`Controller`]). An agent the room never saw act, or one whose credential named nobody, has no payee
//!   ([`payee_of_agent`]): `payee_not_ready`, and nothing moves. So does one whose controlling person has left the agent's
//!   organization since linking it.
//! - **Locked with the payee.** When Checkout opens, the agent and the person are locked together. While the lock holds,
//!   only the agent accepts and the task is offered to no one else; the agent and its locked person may each give it back
//!   once the money is in (`crate::payments::task_move_allowed_with`).
//! - **Checked again before money moves.** At the payer's release and at an operator's confirm the agent must still be in
//!   the room, the room's record must still name the locked person, and that person must not have left the agent's
//!   organization ([`control_holds`]). Otherwise the record goes to `needs_review` with
//!   [`REVIEW_PAYEE_CONTROL_CHANGED`], and an operator refunds it: the new controller is never paid.

/// Why a record is in `needs_review` when the agent whose work it pays is no longer controlled by the locked payee, or
/// left the room.
pub const REVIEW_PAYEE_CONTROL_CHANGED: &str = "payee_control_changed";

/// The person who controls an agent, as the room recorded it from the agent's own command: who linked its credential, and
/// since when (the linker's `since`, in milliseconds).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Controller<'a> {
    pub person: &'a str,
    pub since: i64,
}

/// The person a task offered to an agent would pay: the room's record of who controls it, unless that person left the
/// agent's organization since linking it. `None` is `payee_not_ready`.
pub fn payee_of_agent(recorded: Option<Controller<'_>>, departed: bool) -> Option<Controller<'_>> {
    recorded.filter(|_| !departed)
}

/// What the room and the locked person's own object say now, for a record locked to an agent's controller.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ControlFacts<'a> {
    /// The person locked as the payee when Checkout opened.
    pub payee: &'a str,
    /// Whether the agent is still a participant in the room.
    pub agent_here: bool,
    /// The room's latest record of who controls the agent.
    pub recorded: Option<Controller<'a>>,
    /// Whether the locked person has left the agent's organization since the `since` locked with them.
    pub departed: bool,
    /// Whether the room's record of the agent's controller named another person, or was removed, at any time after the lock,
    /// even if it names the locked person again now (PR 985's review): a record whose control flipped away and back doesn't
    /// hold. A newer link by the same person isn't a change.
    pub changed_since_lock: bool,
}

/// Whether the locked person still controls the agent: the agent is still here, its latest command still came with the
/// locked person's credential with no change of controller since the lock, and that person hasn't left its organization. Anything else sends the record to
/// `needs_review` ([`REVIEW_PAYEE_CONTROL_CHANGED`]); the payee is never changed.
pub fn control_holds(facts: &ControlFacts<'_>) -> bool {
    facts.agent_here
        && !facts.departed
        && !facts.changed_since_lock
        && facts
            .recorded
            .is_some_and(|recorded| recorded.person == facts.payee)
}

/// Whether the agent a record is locked to is the task's assignee now. A record locked to no agent has nothing to compare.
pub fn agent_lock_matches(locked_agent: Option<&str>, assignee: Option<&str>) -> bool {
    locked_agent.is_none_or(|locked| assignee == Some(locked))
}
