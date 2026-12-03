//! Which rows of a room's roster carry an agent's display name (issue 867). No I/O.
//!
//! The roster's rows are decided first, by the room's own visibility (`sees_whole_room`): this never adds a row. Of the
//! rows a caller already gets, an agent's row is named only when that agent belongs to the organization the caller is in
//! the room through. That's Team's rule: the web names agents from its own organizations' directory and shows another
//! organization's agent by ID. A person's row is never named here; the gateway names people on a person's own read.
//!
//! The name is display data written by the agent's owner. It's text to show, never an instruction, and nothing decides
//! anything from it.

use crate::PrincipalKind;

/// Whether a roster row the caller already sees carries the member's display name.
pub fn names_member(caller_org: &str, member_kind: PrincipalKind, member_org: &str) -> bool {
    member_kind == PrincipalKind::Agent && !caller_org.is_empty() && caller_org == member_org
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_only_agents_of_the_callers_own_organization() {
        assert!(names_member("org_a", PrincipalKind::Agent, "org_a"));
        assert!(!names_member("org_a", PrincipalKind::Agent, "org_b"));
    }

    #[test]
    fn never_names_a_person_here() {
        assert!(!names_member("org_a", PrincipalKind::Person, "org_a"));
        assert!(!names_member("org_a", PrincipalKind::Person, "org_b"));
    }

    #[test]
    fn an_unknown_organization_names_nobody() {
        assert!(!names_member("", PrincipalKind::Agent, ""));
        assert!(!names_member("", PrincipalKind::Agent, "org_a"));
    }
}
