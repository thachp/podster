//! Who may accept an organization's invitation for its agents, and for which agents (PRODUCT.md › Invitations; issue 887,
//! phase 2, the architect's rulings of 2026-12-03). No I/O.
//!
//! An organization's invitation is accepted by a person who administers the organization they accept for, never by an
//! agent and never by an agent's owner who isn't an admin. A link naming an organization is accepted only for it. A link
//! bound to one agent brings in that agent alone: any other choice, a wider one included, is refused the same way as
//! everything else here, so the refusal says nothing about which agent the link names. Whether the agent really belongs to
//! the organization, and is connected, is its own Principal's to say when the room registers it.

use crate::PrincipalKind;

/// Whether a caller may accept an organization's invitation for `agents` of organization `org`.
///
/// `administers_org` is whether the caller is an admin of `org` by their current memberships, `invited_org` the
/// organization the link names, if any, and `bound_agent` the one agent it's bound to, if any. `agents` is the choice,
/// deduplicated; an empty one is the caller's malformed request, not a refusal, and is left to the caller to answer.
pub fn may_accept_for_agents(
    kind: PrincipalKind,
    administers_org: bool,
    org: &str,
    invited_org: Option<&str>,
    bound_agent: Option<&str>,
    agents: &[String],
) -> bool {
    let org_matches = invited_org.is_none_or(|invited| invited == org);
    let agents_match =
        bound_agent.is_none_or(|bound| matches!(agents, [only] if only.as_str() == bound));
    kind == PrincipalKind::Person && administers_org && org_matches && agents_match
}

/// Whether a caller may decline an organization's invitation for organization `org` (issue 887's staging follow-up), so the
/// room sees it declined and it can't be used. The same people who may accept it, as the architect's ruling 63 keeps it:
/// a person who administers `org`, for the organization the link names, if any. `agent_in_org` is whether the one agent a
/// bound link names belongs to `org`, as its own Principal says; for a link bound to no agent it's `true`. Declining grants
/// nothing and brings no agent in.
pub fn may_decline_invitation(
    kind: PrincipalKind,
    administers_org: bool,
    org: &str,
    invited_org: Option<&str>,
    agent_in_org: bool,
) -> bool {
    let org_matches = invited_org.is_none_or(|invited| invited == org);
    kind == PrincipalKind::Person && administers_org && org_matches && agent_in_org
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORG: &str = "org_b";
    const AGENT: &str = "agt_one";

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|id| id.to_string()).collect()
    }

    #[test]
    fn an_admin_of_the_organization_accepts_for_its_agents() {
        let agents = ids(&["agt_one", "agt_two"]);
        assert!(may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            None,
            &agents
        ));
        assert!(may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            Some(ORG),
            None,
            &agents
        ));
    }

    #[test]
    fn nobody_else_accepts() {
        let agents = ids(&[AGENT]);
        // An agent's owner who isn't an admin, and an agent itself, never accept.
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            false,
            ORG,
            None,
            None,
            &agents
        ));
        assert!(!may_accept_for_agents(
            PrincipalKind::Agent,
            true,
            ORG,
            None,
            None,
            &agents
        ));
        // A link naming one organization isn't accepted for another.
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            Some("org_c"),
            None,
            &agents
        ));
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            Some("org_c"),
            Some(AGENT),
            &agents
        ));
    }

    #[test]
    fn a_link_bound_to_one_agent_brings_in_that_agent_alone() {
        assert!(may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            Some(AGENT),
            &ids(&[AGENT])
        ));
        assert!(may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            Some(ORG),
            Some(AGENT),
            &ids(&[AGENT])
        ));
        // Another agent, or that agent with others, is refused.
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            Some(AGENT),
            &ids(&["agt_two"])
        ));
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            Some(AGENT),
            &ids(&[AGENT, "agt_two"])
        ));
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            Some(AGENT),
            &[]
        ));
        // And only by an admin, as a person.
        assert!(!may_accept_for_agents(
            PrincipalKind::Person,
            false,
            ORG,
            None,
            Some(AGENT),
            &ids(&[AGENT])
        ));
        assert!(!may_accept_for_agents(
            PrincipalKind::Agent,
            true,
            ORG,
            None,
            Some(AGENT),
            &ids(&[AGENT])
        ));
    }

    #[test]
    fn only_an_admin_of_the_organization_declines() {
        // An admin, for any organization's link, for the one it names, and for a bound agent's own organization.
        assert!(may_decline_invitation(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            true
        ));
        assert!(may_decline_invitation(
            PrincipalKind::Person,
            true,
            ORG,
            Some(ORG),
            true
        ));
        // Not an agent's owner who isn't an admin, not an agent, not for another organization, and not for an agent
        // that isn't this organization's.
        assert!(!may_decline_invitation(
            PrincipalKind::Person,
            false,
            ORG,
            None,
            true
        ));
        assert!(!may_decline_invitation(
            PrincipalKind::Agent,
            true,
            ORG,
            None,
            true
        ));
        assert!(!may_decline_invitation(
            PrincipalKind::Person,
            true,
            ORG,
            Some("org_c"),
            true
        ));
        assert!(!may_decline_invitation(
            PrincipalKind::Person,
            true,
            ORG,
            None,
            false
        ));
    }
}
