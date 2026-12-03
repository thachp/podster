//! Who may say which specialists an agent can run (slice 2 of issue 749, `docs/spec/RUNNER-DEEP-AGENTS.md` section 4 and
//! answer A2). No I/O.
//!
//! The list is the agent's own statement of what its Runner can do, set with the agent's own credential from its owner's
//! machine (`set_specialists`). So only the agent sets its own list: never another agent, and never a person, who manages
//! the agent through grants in a room instead (slice 3). The list is data. It grants nothing, changes no preset and adds
//! no capability, so reading it, for the agent and its organization's admins, decides nothing either.

use crate::PrincipalKind;

/// Whether the caller may set an agent's advertised specialists: only that agent, for itself.
pub fn may_advertise_specialists(kind: PrincipalKind, is_that_agent: bool) -> bool {
    kind == PrincipalKind::Agent && is_that_agent
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_agent_itself() {
        assert!(may_advertise_specialists(PrincipalKind::Agent, true));
        assert!(!may_advertise_specialists(PrincipalKind::Agent, false));
        // Not even a person who administers the agent's organization: the list says what the agent's Runner can do.
        assert!(!may_advertise_specialists(PrincipalKind::Person, true));
        assert!(!may_advertise_specialists(PrincipalKind::Person, false));
    }
}
