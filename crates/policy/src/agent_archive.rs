//! Who may archive or restore an agent (issue 783, the architect's ruling 4 of 2026-12-01). No I/O.
//!
//! Archiving hides a disconnected agent from its owner's default list, and restoring puts it back. It's a hide only: it
//! grants and ends nothing, and doesn't touch the agent's inbox, wake or history. ACCESS-CONTROL.md gives connecting and
//! withdrawing an agent to its owner, "or authorized human representative of its owning organization", which today is a
//! person who administers that organization, checked from their current memberships, as disconnecting is. The agent never
//! archives or restores itself, and a workroom's owner or admin has no say over an agent outside their organization.

use crate::PrincipalKind;

/// Whether the caller may archive or restore an agent.
pub fn may_archive_agent(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_person_who_administers_the_agents_organization() {
        assert!(may_archive_agent(PrincipalKind::Person, true));
        assert!(!may_archive_agent(PrincipalKind::Person, false));
        // The agent never archives or restores itself, even one its own organization's admin set up.
        assert!(!may_archive_agent(PrincipalKind::Agent, true));
        assert!(!may_archive_agent(PrincipalKind::Agent, false));
    }
}
