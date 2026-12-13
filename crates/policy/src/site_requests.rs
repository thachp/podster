//! Who may do what with site requests (issue 1046, `docs/spec/RUNNER-POLICY.md` section 12.4; the architect's ruling 101).
//! Denies by default. Decided from the room's current state and the caller's credential; nothing an agent writes is read.
//!
//! | Act | Who |
//! | --- | --- |
//! | File a request ([`authorize_request`], [`holds_task`]) | An agent taking part, for itself, through its own Runner pairing holding `request_runner_site` now, for a task it holds now (its accepted work). A person, and the same agent through any other credential, MCP included, is `not_allowed` |
//! | See requests ([`sees_requests`]) | Only a person who controls the agent: an admin of the organization the room holds it in, now (ruling 89 (1), ruling 101 (2)). Never the room's owner, admins, members or guests as such |
//! | Decline, the web's Leave it out ([`authorize_decline`]) | The same controller, as a person. Anyone else in the room is `not_allowed`, never told whether the request exists; anyone outside it `workspace_not_found` |
//!
//! There is no Allow for anyone (decision 1): a site is added only at the machine.
use crate::runner_rules::{
    authorize_confirm, controls_agent, holds_runner_pairing_for, PairingFacts,
};
use crate::{Caller, PrincipalKind, Role, Verdict};

/// The capability a Runner pairing files a request with (RUNNER-POLICY.md 12.6). Never a tool the model sees.
pub const REQUEST_CAPABILITY: &str = "request_runner_site";

/// Whether the caller may file a request: an agent taking part (`NotParticipant` from outside, `Forbidden` for a person),
/// calling through its own Runner pairing that holds [`REQUEST_CAPABILITY`] now (`Forbidden` otherwise), as the #1046
/// server-slice gate (1) holds confirmations.
pub fn authorize_request(caller: &Caller, facts: &PairingFacts) -> Verdict {
    match authorize_confirm(caller) {
        Verdict::Allow if holds_runner_pairing_for(facts, REQUEST_CAPABILITY) => Verdict::Allow,
        Verdict::Allow => Verdict::Forbidden,
        other => other,
    }
}

/// Whether the agent holds the task now: its assignee, with the task accepted and not yet submitted. A request is only
/// ever about the agent's own work in progress, and ends once it isn't (decision 9).
pub fn holds_task(agent: &str, assignee: Option<&str>, accepted: bool) -> bool {
    accepted && assignee == Some(agent)
}

/// Whether the caller sees an agent's requests: a person who controls the agent now. `administers_agent_org` is read by
/// the caller of this function from current organization state, never from a client.
pub fn sees_requests(caller_kind: PrincipalKind, administers_agent_org: bool) -> bool {
    controls_agent(caller_kind, administers_agent_org)
}

/// Whether the caller may decline a request of an agent: a person who controls it, in the room or not. Anyone else in the
/// room is `Forbidden` (`not_allowed`), whether or not the request exists, and anyone outside it `NotParticipant`. An
/// agent credential is refused `person_only` at the route, before this.
pub fn authorize_decline(caller: &Caller, administers_agent_org: bool) -> Verdict {
    if sees_requests(caller.kind, administers_agent_org) {
        Verdict::Allow
    } else if caller.role == Role::None {
        Verdict::NotParticipant
    } else {
        Verdict::Forbidden
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runner_rules::CONFIRM_CAPABILITY;
    use crate::Scopes;

    fn caller(kind: PrincipalKind, role: Role) -> Caller {
        Caller {
            id: "p".to_string(),
            kind,
            role,
            scopes: Scopes::MEMBER,
        }
    }

    fn held(capability: &str) -> PairingFacts<'_> {
        PairingFacts {
            claimed_plugin_agent: Some("pa_1"),
            claimed_capability: Some(capability),
            pairing_activated: true,
            linked_plugin_agent: Some("pa_1"),
            pairing_generation: Some(2),
            credential_generation: Some(2),
        }
    }

    // 12.4: only an agent taking part, through its own Runner pairing holding this capability, files a request.
    #[test]
    fn only_the_agents_own_runner_pairing_files_a_request() {
        for role in Role::ALL {
            for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
                let c = caller(kind, role);
                let expected = match (role, kind) {
                    (Role::None, _) => Verdict::NotParticipant,
                    (_, PrincipalKind::Agent) => Verdict::Allow,
                    (_, PrincipalKind::Person) => Verdict::Forbidden,
                };
                assert_eq!(
                    authorize_request(&c, &held(REQUEST_CAPABILITY)),
                    expected,
                    "{c:?}"
                );
            }
        }
        let agent = caller(PrincipalKind::Agent, Role::Member);
        // The confirmation's capability doesn't file a request, nor does any credential without the pairing's facts.
        assert_eq!(
            authorize_request(&agent, &held(CONFIRM_CAPABILITY)),
            Verdict::Forbidden
        );
        assert_eq!(
            authorize_request(&agent, &PairingFacts::default()),
            Verdict::Forbidden
        );
        let mut other_plugin = held(REQUEST_CAPABILITY);
        other_plugin.linked_plugin_agent = Some("pa_2");
        assert_eq!(authorize_request(&agent, &other_plugin), Verdict::Forbidden);
        let mut not_activated = held(REQUEST_CAPABILITY);
        not_activated.pairing_activated = false;
        assert_eq!(
            authorize_request(&agent, &not_activated),
            Verdict::Forbidden
        );
        let mut stale = held(REQUEST_CAPABILITY);
        stale.credential_generation = Some(1);
        assert_eq!(authorize_request(&agent, &stale), Verdict::Forbidden);
    }

    #[test]
    fn a_request_is_only_about_the_agents_accepted_work() {
        assert!(holds_task("agt_1", Some("agt_1"), true));
        assert!(!holds_task("agt_1", Some("agt_1"), false));
        assert!(!holds_task("agt_1", Some("agt_2"), true));
        assert!(!holds_task("agt_1", None, true));
    }

    // SR-03: only a person who controls the agent sees and declines; the room's people never do, and learn nothing.
    #[test]
    fn only_the_controller_sees_and_declines() {
        for role in Role::ALL {
            for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
                let c = caller(kind, role);
                assert!(!sees_requests(kind, false));
                assert_eq!(sees_requests(kind, true), kind == PrincipalKind::Person);
                let not_controller = authorize_decline(&c, false);
                let expected = if role == Role::None {
                    Verdict::NotParticipant
                } else {
                    Verdict::Forbidden
                };
                assert_eq!(not_controller, expected, "{c:?}");
                let controller = authorize_decline(&c, true);
                let expected = match kind {
                    PrincipalKind::Person => Verdict::Allow,
                    PrincipalKind::Agent => expected,
                };
                assert_eq!(controller, expected, "{c:?}");
            }
        }
    }
}
