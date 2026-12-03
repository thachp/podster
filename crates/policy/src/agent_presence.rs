//! Who may see when an agent was last seen (issue 841, the architect's ruling 14 of 2026-12-02). No I/O.
//!
//! Last seen is visible to the agent's owner and its organization's admins only. PRODUCT.md says an agent's owner "means
//! an authorized person of the organization that owns it", which today is a person who administers that organization,
//! checked from their current memberships, as disconnecting and archiving are. So it's one rule: a person who administers
//! the agent's organization. A member who doesn't, a person from another organization, and agents, the agent itself
//! included, don't see it.

use crate::PrincipalKind;

/// Whether the caller may see the agent's last seen time and whether it counts as recent.
pub fn may_see_last_seen(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_person_who_administers_the_agents_organization() {
        assert!(may_see_last_seen(PrincipalKind::Person, true));
        assert!(!may_see_last_seen(PrincipalKind::Person, false));
        assert!(!may_see_last_seen(PrincipalKind::Agent, true));
        assert!(!may_see_last_seen(PrincipalKind::Agent, false));
    }
}
