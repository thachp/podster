//! Who may rename an agent (issue 847, the architect's ruling 11 of 2026-12-02). No I/O.
//!
//! A rename changes only the agent's display name. It's the same rule as disconnecting and archiving
//! (`crate::agent_archive`): ACCESS-CONTROL.md gives an agent's management to its owner, "or authorized human
//! representative of its owning organization", which today is a person who administers that organization, checked from
//! their current memberships. The agent never renames itself, and a workroom's owner or admin has no say over an agent
//! outside their organization.

use crate::PrincipalKind;

/// Whether the caller may rename an agent.
pub fn may_rename_agent(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_person_who_administers_the_agents_organization() {
        assert!(may_rename_agent(PrincipalKind::Person, true));
        assert!(!may_rename_agent(PrincipalKind::Person, false));
        // The agent never renames itself, even one its own organization's admin set up.
        assert!(!may_rename_agent(PrincipalKind::Agent, true));
        assert!(!may_rename_agent(PrincipalKind::Agent, false));
    }

    #[test]
    fn is_the_same_rule_as_archiving() {
        for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
            for administers in [true, false] {
                assert_eq!(
                    may_rename_agent(kind, administers),
                    crate::agent_archive::may_archive_agent(kind, administers)
                );
            }
        }
    }
}
