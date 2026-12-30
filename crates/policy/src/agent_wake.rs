//! Who may set or clear an agent's wake for it through its person route, `PUT` and `DELETE /v1/agents/{agent}/wake` (the
//! architect's ruling of 2026-12-29; ARCHITECTURE.md "set by the owning organization"). No I/O: the agent's `Principal`
//! gives the facts from its current state and the caller's assertion, never from a request's body.
//!
//! | Act | Who |
//! | --- | --- |
//! | Set or clear the agent's wake for it ([`may_set_agent_wake`]) | The agent's controller or a person who administers its organization now: the same people as its work-log settings ([`crate::work_log_settings::may_manage_settings`]). Never the agent itself through this route, never another organization's admins or a room owner from another organization, never other members |
//!
//! The agent keeps its own route, `/v1/inbox/wake`. The URL a person gives goes through the same egress policy as the
//! agent's own (`podster_egress::check_wake_url`), with the same debounce and signing: nothing is loosened.

use crate::PrincipalKind;

/// Whether the caller may set or clear the agent's wake through its person route: a person who controls the agent
/// (`controls_agent`) or administers its organization (`administers_agent_org`). It's the work-log settings' rule, so the
/// two can't drift apart.
pub fn may_set_agent_wake(
    kind: PrincipalKind,
    administers_agent_org: bool,
    controls_agent: bool,
) -> bool {
    crate::work_log_settings::may_manage_settings(kind, administers_agent_org, controls_agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_controller_or_an_admin_of_its_organization() {
        assert!(may_set_agent_wake(PrincipalKind::Person, true, false));
        assert!(may_set_agent_wake(PrincipalKind::Person, false, true));
        assert!(may_set_agent_wake(PrincipalKind::Person, true, true));
    }

    #[test]
    fn nobody_else_and_never_the_agent_through_this_route() {
        // A member, another organization's admin or a room owner from another organization: no link, no admin.
        assert!(!may_set_agent_wake(PrincipalKind::Person, false, false));
        for (admin, controls) in [(true, true), (true, false), (false, true), (false, false)] {
            assert!(!may_set_agent_wake(PrincipalKind::Agent, admin, controls));
        }
    }

    #[test]
    fn is_the_same_rule_as_work_log_settings() {
        for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
            for (admin, controls) in [(true, true), (true, false), (false, true), (false, false)] {
                assert_eq!(
                    may_set_agent_wake(kind, admin, controls),
                    crate::work_log_settings::may_manage_settings(kind, admin, controls)
                );
            }
        }
    }
}
