//! Who may disconnect an agent everywhere (issue 887's staging follow-up). No I/O.
//!
//! ACCESS-CONTROL.md gives disconnecting an agent to "Agent owner or authorized human representative of its owning
//! organization". The representative is a person who administers that organization, from their current memberships. The
//! owner is the person who linked one of the agent's credentials and still holds that link: the gateway's directory states
//! it, and the agent's Principal checks that they're still in the agent's organization on a membership from before the link.
//! So an owner who is no longer an admin can still disconnect their own agent. Reconnecting stays with admins, and the
//! agent never disconnects itself through this.

use crate::PrincipalKind;

/// Whether the caller may disconnect an agent: a person who administers its organization, or its owner.
pub fn may_disconnect_agent(
    kind: PrincipalKind,
    administers_agent_org: bool,
    owns_agent: bool,
) -> bool {
    kind == PrincipalKind::Person && (administers_agent_org || owns_agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_admin_or_the_agents_owner_disconnects_it() {
        assert!(may_disconnect_agent(PrincipalKind::Person, true, false));
        assert!(may_disconnect_agent(PrincipalKind::Person, false, true));
        assert!(may_disconnect_agent(PrincipalKind::Person, true, true));
    }

    #[test]
    fn nobody_else_does() {
        assert!(!may_disconnect_agent(PrincipalKind::Person, false, false));
        // The agent itself never disconnects this way, whatever its credential says.
        assert!(!may_disconnect_agent(PrincipalKind::Agent, true, true));
        assert!(!may_disconnect_agent(PrincipalKind::Agent, false, true));
    }
}
