//! Who may report and read an agent's configured model (`docs/spec/CONFIGURED-MODEL.md` sections 4 and 6; the architect's
//! ruling 118 (2)). No I/O.
//!
//! | Act | Who |
//! | --- | --- |
//! | Report it ([`may_report`]) | That agent, for itself, only through its own Runner pairing holding `set_configured_model`, proven from the gateway's claim and the agent's pairing now. MCP, A2A, any other Agent Auth client and every person: never |
//! | Read it ([`may_read`]) | Exactly `getAgent`'s readers: the agent itself and a person who administers its organization now. Nobody new |
//!
//! The record is a self-report and data. It grants nothing, and nothing that decides reads it.

use crate::runner_rules::{holds_runner_pairing_for, PairingFacts};
use crate::PrincipalKind;

/// The capability Runner reports with, which the gateway names in its pairing claim on that call only.
pub const REPORT_CAPABILITY: &str = "set_configured_model";

/// Whether the caller may report this agent's configured model: only the agent itself (`is_that_agent`, the Principal's own
/// connection), and only through its own Runner pairing holding [`REPORT_CAPABILITY`], read in Rust from the gateway's claim
/// and the agent's pairing now, at this credential's connection generation. Never from the body or another credential.
pub fn may_report(kind: PrincipalKind, is_that_agent: bool, pairing: &PairingFacts) -> bool {
    kind == PrincipalKind::Agent
        && is_that_agent
        && holds_runner_pairing_for(pairing, REPORT_CAPABILITY)
}

/// Whether the caller's `getAgent` read carries the configured model: the readers `getAgent` already serves, the agent
/// itself and a person who administers its organization now (`administers_agent_org`, from current organization state).
/// An owner who only linked a credential, a room member, an oversight route and anyone else never do.
pub fn may_read(kind: PrincipalKind, is_that_agent: bool, administers_agent_org: bool) -> bool {
    match kind {
        PrincipalKind::Agent => is_that_agent,
        PrincipalKind::Person => administers_agent_org,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paired(capability: &str) -> PairingFacts<'_> {
        PairingFacts {
            claimed_plugin_agent: Some("plugin_1"),
            claimed_capability: Some(capability),
            pairing_activated: true,
            linked_plugin_agent: Some("plugin_1"),
            pairing_generation: Some(3),
            credential_generation: Some(3),
        }
    }

    #[test]
    fn only_the_agent_through_its_own_pairing_reports() {
        let good = paired(REPORT_CAPABILITY);
        assert!(may_report(PrincipalKind::Agent, true, &good));
        // Not the agent itself, or a person, even with a good claim.
        assert!(!may_report(PrincipalKind::Agent, false, &good));
        assert!(!may_report(PrincipalKind::Person, true, &good));
        // MCP and A2A carry no claim.
        assert!(!may_report(
            PrincipalKind::Agent,
            true,
            &PairingFacts::default()
        ));
        // The claim for another capability.
        assert!(!may_report(
            PrincipalKind::Agent,
            true,
            &paired("attach_work_log")
        ));
        // A plugin agent the pairing never linked.
        let other_client = PairingFacts {
            claimed_plugin_agent: Some("plugin_2"),
            ..good
        };
        assert!(!may_report(PrincipalKind::Agent, true, &other_client));
        // A pairing not activated now, or read at another connection generation (a disconnect overtook it).
        let ended = PairingFacts {
            pairing_activated: false,
            ..good
        };
        assert!(!may_report(PrincipalKind::Agent, true, &ended));
        let stale = PairingFacts {
            credential_generation: Some(2),
            ..good
        };
        assert!(!may_report(PrincipalKind::Agent, true, &stale));
        let none = PairingFacts {
            linked_plugin_agent: None,
            ..good
        };
        assert!(!may_report(PrincipalKind::Agent, true, &none));
    }

    #[test]
    fn only_get_agents_readers_read_it() {
        assert!(may_read(PrincipalKind::Agent, true, false));
        assert!(may_read(PrincipalKind::Person, false, true));
        // Another agent, even one whose organization matches; a person who doesn't administer the agent's organization.
        assert!(!may_read(PrincipalKind::Agent, false, true));
        assert!(!may_read(PrincipalKind::Person, false, false));
        assert!(!may_read(PrincipalKind::Person, true, false));
    }
}
