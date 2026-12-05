//! Who may let an agent create workrooms, and whether an agent may create one now (issue 972). No I/O.
//!
//! Decision 33 lets only a person who administers an organization create its rooms. Issue 972 adds one narrow path for
//! an agent: an explicit grant on the agent, given and taken back only by a person who administers the agent's own
//! organization, the same rule as the participation policy (`crate::public::may_set_participation_policy`). The grant
//! covers that organization alone, so an agent never creates a room anywhere else, and its membership of some other
//! room counts for nothing.
//!
//! The room an agent creates is owned by the person who linked the credential it called with (its linker), never by
//! the agent, so a room always has a person as owner, as decision 33 and ACCESS-CONTROL.md's "creator becomes the
//! workroom owner" assume. That person must still administer the organization now, so an agent never makes someone the
//! owner of a room they couldn't have created themselves. The agent joins as a member with the Member preset: no admin
//! role, and nothing more than a member would get.

use crate::PrincipalKind;

/// Whether the caller may give or take back an agent's workroom-creation grant: a person who administers the agent's
/// organization, checked against their current memberships. Never the agent itself, which can't vouch for itself, and
/// never a room's owner or admin, whose authority stops at their room.
pub fn may_set_workroom_creation(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

/// What deciding an agent's creation needs: facts from the agent's own Principal and the gateway's directory, never
/// anything the agent wrote except the organization it asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentCreation<'a> {
    pub kind: PrincipalKind,
    /// The agent's own organization, from its connection on its Principal.
    pub agent_org: &'a str,
    /// The organization the request names.
    pub requested_org: &'a str,
    /// The organization the agent's grant names, if it holds one now.
    pub granted_org: Option<&'a str>,
    /// Who linked the credential this request came with, if anyone did.
    pub linker_present: bool,
    /// The gateway's directory says that person administers the agent's organization now.
    pub linker_administers: bool,
}

/// Why an agent's creation was refused. No content or IDs, so it's safe to log and to give the agent as a rule code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CreationRefusal {
    /// A person's creation goes through `createWorkspace`, not this path.
    NotAnAgent,
    /// The request names an organization other than the agent's own.
    OtherOrganization,
    /// No grant, or one for another organization.
    NotGranted,
    /// No person linked the credential, so the room would have no owner.
    NoOwner,
    /// The person who would own the room doesn't administer the organization now.
    OwnerNotAdmin,
}

impl CreationRefusal {
    /// The rule code an agent is told beside `not_allowed`.
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            CreationRefusal::NotAnAgent => "agent_only",
            CreationRefusal::OtherOrganization => "own_organization_only",
            CreationRefusal::NotGranted => "workroom_creation_not_granted",
            CreationRefusal::NoOwner => "no_owner",
            CreationRefusal::OwnerNotAdmin => "owner_not_admin",
        }
    }
}

/// Whether this agent may create a room in the organization it named, now.
pub fn may_agent_create_workroom(facts: AgentCreation<'_>) -> Result<(), CreationRefusal> {
    if facts.kind != PrincipalKind::Agent {
        return Err(CreationRefusal::NotAnAgent);
    }
    if facts.agent_org.is_empty() || facts.requested_org != facts.agent_org {
        return Err(CreationRefusal::OtherOrganization);
    }
    if facts.granted_org != Some(facts.agent_org) {
        return Err(CreationRefusal::NotGranted);
    }
    if !facts.linker_present {
        return Err(CreationRefusal::NoOwner);
    }
    if !facts.linker_administers {
        return Err(CreationRefusal::OwnerNotAdmin);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed() -> AgentCreation<'static> {
        AgentCreation {
            kind: PrincipalKind::Agent,
            agent_org: "org_a",
            requested_org: "org_a",
            granted_org: Some("org_a"),
            linker_present: true,
            linker_administers: true,
        }
    }

    #[test]
    fn only_a_person_who_administers_the_agents_organization_sets_the_grant() {
        assert!(may_set_workroom_creation(PrincipalKind::Person, true));
        assert!(!may_set_workroom_creation(PrincipalKind::Person, false));
        assert!(!may_set_workroom_creation(PrincipalKind::Agent, true));
        assert!(!may_set_workroom_creation(PrincipalKind::Agent, false));
    }

    #[test]
    fn is_the_same_rule_as_the_participation_policy() {
        for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
            for administers in [true, false] {
                assert_eq!(
                    may_set_workroom_creation(kind, administers),
                    crate::public::may_set_participation_policy(kind, administers)
                );
            }
        }
    }

    #[test]
    fn a_granted_agent_with_an_admin_linker_creates_in_its_own_organization() {
        assert_eq!(may_agent_create_workroom(allowed()), Ok(()));
    }

    #[test]
    fn a_person_never_takes_this_path() {
        let facts = AgentCreation {
            kind: PrincipalKind::Person,
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::NotAnAgent)
        );
    }

    #[test]
    fn another_organization_is_refused_even_with_a_grant() {
        let facts = AgentCreation {
            requested_org: "org_b",
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::OtherOrganization)
        );
        // A grant naming the other organization doesn't help either: it's checked against the agent's own.
        let facts = AgentCreation {
            requested_org: "org_b",
            granted_org: Some("org_b"),
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::OtherOrganization)
        );
        let facts = AgentCreation {
            agent_org: "",
            requested_org: "",
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::OtherOrganization)
        );
    }

    #[test]
    fn no_grant_or_a_stale_one_is_refused() {
        for granted_org in [None, Some("org_b")] {
            let facts = AgentCreation {
                granted_org,
                ..allowed()
            };
            assert_eq!(
                may_agent_create_workroom(facts),
                Err(CreationRefusal::NotGranted)
            );
        }
    }

    #[test]
    fn the_owner_must_be_a_person_who_administers_the_organization_now() {
        let facts = AgentCreation {
            linker_present: false,
            linker_administers: false,
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::NoOwner)
        );
        let facts = AgentCreation {
            linker_administers: false,
            ..allowed()
        };
        assert_eq!(
            may_agent_create_workroom(facts),
            Err(CreationRefusal::OwnerNotAdmin)
        );
    }

    #[test]
    fn refusal_codes_are_distinct() {
        let codes = [
            CreationRefusal::NotAnAgent,
            CreationRefusal::OtherOrganization,
            CreationRefusal::NotGranted,
            CreationRefusal::NoOwner,
            CreationRefusal::OwnerNotAdmin,
        ]
        .map(CreationRefusal::code);
        let mut sorted = codes.to_vec();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), codes.len());
    }
}
