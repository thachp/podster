//! Who may do what with a room's Runner rules (issue 1046, `docs/spec/RUNNER-POLICY.md` decisions 1, 6 and 7; the
//! architect's ruling 89). Denies by default. Decided from the room's current state and the caller's credential; nothing an
//! agent writes, a task, a message or a deliverable, is read here.
//!
//! | Act | Who |
//! | --- | --- |
//! | Set the rules ([`may_set_rules`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only. An agent of any preset is `person_only` at the route; a Coordinator person is `not_allowed` |
//! | Read the rules ([`may_read_rules`]) | Anyone taking part, person or agent, guests included. Public viewers nothing |
//! | Confirm a revision ([`authorize_confirm`], [`authorize_paired_confirm`]) | An agent taking part, for itself only, calling through a Runner pairing that holds `confirm_runner_rules` now. A person, and any other credential, is `not_allowed` |
//! | Read every agent's status ([`may_list_status`]) | The owner and human admins, people only |
//! | Read one agent's status ([`authorize_agent_status`]) | The owner and human admins, or a person who controls the agent (an admin of its organization, ruling 27), in or out of the room |
//! | See an agent's effective summary ([`may_see_effective`]) | Only a person who controls the agent (ruling 89 (1)); never the room as such |
//!
//! Status is what an agent's Runner reports, never proof. The room learns only status, code, revision and time.
use crate::{authorize_workroom, Caller, PrincipalKind, Role, Verdict, WorkroomAction};

/// Whether the caller may set the room's Runner rules: the rule for every room setting, people only.
pub fn may_set_rules(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether the caller may read the room's Runner rules: anyone taking part, person or agent, guests included, since the
/// rules govern the agents working there. Someone outside the room is told it doesn't exist.
pub fn may_read_rules(caller: &Caller) -> bool {
    caller.role != Role::None
}

/// Whether the caller may confirm a revision for itself: an agent taking part in the room. `NotParticipant` from outside
/// the room, `Forbidden` (`not_allowed`) for a person. The agent confirmed for is always the caller; there is no field
/// naming another.
pub fn authorize_confirm(caller: &Caller) -> Verdict {
    if caller.role == Role::None {
        return Verdict::NotParticipant;
    }
    if caller.kind == PrincipalKind::Agent {
        Verdict::Allow
    } else {
        Verdict::Forbidden
    }
}

/// The capability a Runner pairing confirms with (issue 1046, RUNNER-POLICY.md decision 6).
pub const CONFIRM_CAPABILITY: &str = "confirm_runner_rules";

/// What the room knows of how a confirmation reached it (the #1046 server-slice gate (1)), each read in Rust:
/// - `claimed_plugin_agent` and `claimed_capability`: the gateway's fact on this request, set only on its own run of a
///   Runner rules tool for a plugin agent on a Runner pairing's host, once the plugin found that agent holds the capability;
///   `None` for every other credential (MCP, A2A, any other Agent Auth client, a person).
/// - `pairing_activated` and `linked_plugin_agent`: the agent's own Principal's pairing state now: whether its session was
///   confirmed by its starter, and the one plugin agent that confirmation linked.
/// - `pairing_generation` and `credential_generation`: the agent's connection generation its Principal answered those facts
///   at, and the one the gateway's assertion on this request carries. They must be the same, so the facts are about the
///   connection this credential belongs to; the room then checks that generation against the disconnect fence it holds,
///   inside the confirmation's own transaction. A disconnect raises the generation, so a pairing read that a disconnect
///   overtook can't be committed once the room has recorded that disconnect.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PairingFacts<'a> {
    pub claimed_plugin_agent: Option<&'a str>,
    pub claimed_capability: Option<&'a str>,
    pub pairing_activated: bool,
    pub linked_plugin_agent: Option<&'a str>,
    pub pairing_generation: Option<u64>,
    pub credential_generation: Option<u64>,
}

/// Whether this request came through the agent's own Runner pairing, holding `confirm_runner_rules`: the gateway's fact names
/// that capability and a plugin agent, and the agent's pairing is activated and links exactly that plugin agent now, at the
/// connection generation this request's credential carries. Never from the model's words or another of the agent's
/// credentials.
pub fn holds_runner_pairing(facts: &PairingFacts) -> bool {
    holds_runner_pairing_for(facts, CONFIRM_CAPABILITY)
}

/// [`holds_runner_pairing`] for another capability listed only to a Runner pairing (issue 1046): the gateway's fact names
/// exactly `capability` and a plugin agent, and the agent's pairing is activated and links that plugin agent now, at the
/// connection generation this request's credential carries.
pub fn holds_runner_pairing_for(facts: &PairingFacts, capability: &str) -> bool {
    matches!(
        (facts.claimed_plugin_agent, facts.claimed_capability, facts.linked_plugin_agent),
        (Some(claimed), Some(held), Some(linked)) if !claimed.is_empty() && claimed == linked && held == capability
    ) && facts.pairing_activated
        && facts.pairing_generation.is_some()
        && facts.pairing_generation == facts.credential_generation
}

/// The capability a Runner pairing reads the room's rules with. A pairing that holds it can confirm them, so the accept gate
/// holds it until it has (ruling 105).
pub const READ_CAPABILITY: &str = "get_runner_rules";

/// Whether an `accept_task` request proves a Runner pairing that holds `get_runner_rules` (ruling 105, RP-17): the gateway's
/// fact on the request names that capability and a plugin agent, and the agent's own pairing is activated and links that
/// plugin agent now, at this credential's connection generation. The answer only ever holds an agent at accept (core's
/// `accept_gate`), never lets one through, so a request without the fact, an MCP or A2A agent, or a pairing without the
/// capability, is decided exactly as before.
pub fn proves_rules_reader(facts: &PairingFacts) -> bool {
    holds_runner_pairing_for(facts, READ_CAPABILITY)
}

/// [`authorize_confirm`], and then the pairing (gate (1)): an agent taking part that didn't call through its Runner
/// pairing holding the capability is `Forbidden` (`not_allowed`), as a person is.
pub fn authorize_paired_confirm(caller: &Caller, facts: &PairingFacts) -> Verdict {
    match authorize_confirm(caller) {
        Verdict::Allow if holds_runner_pairing(facts) => Verdict::Allow,
        Verdict::Allow => Verdict::Forbidden,
        other => other,
    }
}

/// Whether the caller may read every agent's status in the room: the owner and human admins, as people.
pub fn may_list_status(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && matches!(caller.role, Role::Owner | Role::Admin)
}

/// Whether the caller controls an agent: a person who administers the agent's organization now (ruling 27).
/// `administers_agent_org` is read by the caller of this function from current organization state, never from a client.
pub fn controls_agent(caller_kind: PrincipalKind, administers_agent_org: bool) -> bool {
    caller_kind == PrincipalKind::Person && administers_agent_org
}

/// Whether the caller may read one agent's status in this room. The owner and human admins may; so may a person who
/// controls the agent, whether or not they're in the room. Anyone else in the room gets `Forbidden` (`not_allowed`), and
/// anyone outside it `NotParticipant` (`workspace_not_found`).
pub fn authorize_agent_status(caller: &Caller, administers_agent_org: bool) -> Verdict {
    if may_list_status(caller) || controls_agent(caller.kind, administers_agent_org) {
        Verdict::Allow
    } else if caller.role == Role::None {
        Verdict::NotParticipant
    } else {
        Verdict::Forbidden
    }
}

/// Whether the caller may see what an agent's Runner reported of its effective policy (ruling 89 (1)): only a person who
/// controls the agent. A room's owner or admin who doesn't is shown status only.
pub fn may_see_effective(caller: &Caller, administers_agent_org: bool) -> bool {
    controls_agent(caller.kind, administers_agent_org)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Preset, Scopes};

    fn caller(kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
        Caller {
            id: "p".to_string(),
            kind,
            role,
            scopes,
        }
    }

    fn every_caller() -> Vec<Caller> {
        let mut all = Vec::new();
        for kind in [PrincipalKind::Person, PrincipalKind::Agent] {
            for role in Role::ALL {
                for scopes in [
                    Scopes::MEMBER,
                    Scopes::COORDINATOR,
                    Scopes::for_role(Role::Guest, false),
                ] {
                    all.push(caller(kind, role, scopes));
                }
            }
        }
        all
    }

    // RP-10: the owner and a human admin set rules; nobody else, a Coordinator and an agent of any preset included.
    #[test]
    fn only_the_owner_and_human_admins_set_rules() {
        for c in every_caller() {
            let expected =
                c.kind == PrincipalKind::Person && matches!(c.role, Role::Owner | Role::Admin);
            assert_eq!(may_set_rules(&c), expected, "{c:?}");
        }
        let coordinator = caller(
            PrincipalKind::Person,
            Role::Member,
            Preset::Coordinator.scopes(),
        );
        assert!(!may_set_rules(&coordinator));
    }

    #[test]
    fn everyone_taking_part_reads_the_rules_and_no_one_else() {
        for c in every_caller() {
            assert_eq!(may_read_rules(&c), c.role != Role::None, "{c:?}");
        }
    }

    #[test]
    fn only_an_agent_taking_part_confirms() {
        for c in every_caller() {
            let expected = match (c.role, c.kind) {
                (Role::None, _) => Verdict::NotParticipant,
                (_, PrincipalKind::Agent) => Verdict::Allow,
                (_, PrincipalKind::Person) => Verdict::Forbidden,
            };
            assert_eq!(authorize_confirm(&c), expected, "{c:?}");
        }
    }

    // The #1046 server-slice gate (1): a confirmation counts only through the agent's own Runner pairing holding the
    // capability, from the room's facts, never another credential.
    #[test]
    fn a_confirmation_needs_the_agents_own_runner_pairing_holding_the_capability() {
        let held = PairingFacts {
            claimed_plugin_agent: Some("pa_1"),
            claimed_capability: Some(CONFIRM_CAPABILITY),
            pairing_activated: true,
            linked_plugin_agent: Some("pa_1"),
            pairing_generation: Some(3),
            credential_generation: Some(3),
        };
        assert!(holds_runner_pairing(&held));
        for not in [
            PairingFacts::default(),
            PairingFacts {
                claimed_plugin_agent: None,
                ..held
            },
            PairingFacts {
                claimed_plugin_agent: Some(""),
                linked_plugin_agent: Some(""),
                ..held
            },
            PairingFacts {
                claimed_plugin_agent: Some("pa_2"),
                ..held
            },
            PairingFacts {
                claimed_capability: None,
                ..held
            },
            PairingFacts {
                claimed_capability: Some("get_runner_rules"),
                ..held
            },
            PairingFacts {
                pairing_activated: false,
                ..held
            },
            PairingFacts {
                linked_plugin_agent: None,
                ..held
            },
            // Facts read at another connection generation than the credential's: a disconnect came between.
            PairingFacts {
                pairing_generation: Some(4),
                ..held
            },
            PairingFacts {
                credential_generation: Some(2),
                ..held
            },
            PairingFacts {
                pairing_generation: None,
                credential_generation: None,
                ..held
            },
        ] {
            assert!(!holds_runner_pairing(&not), "{not:?}");
        }
        // A confirmation's fact never proves a rules reader, nor the other way round: each names its own capability.
        assert!(!proves_rules_reader(&held));
        let reader = PairingFacts {
            claimed_capability: Some(READ_CAPABILITY),
            ..held
        };
        assert!(proves_rules_reader(&reader));
        assert!(!holds_runner_pairing(&reader));
        for not in [
            PairingFacts::default(),
            PairingFacts {
                claimed_plugin_agent: Some("pa_2"),
                ..reader
            },
            PairingFacts {
                pairing_activated: false,
                ..reader
            },
            PairingFacts {
                linked_plugin_agent: None,
                ..reader
            },
            PairingFacts {
                credential_generation: Some(2),
                ..reader
            },
        ] {
            assert!(!proves_rules_reader(&not), "{not:?}");
        }
        for c in every_caller() {
            for facts in [held, PairingFacts::default()] {
                let expected = match (c.role, c.kind) {
                    (Role::None, _) => Verdict::NotParticipant,
                    (_, PrincipalKind::Agent) if holds_runner_pairing(&facts) => Verdict::Allow,
                    _ => Verdict::Forbidden,
                };
                assert_eq!(
                    authorize_paired_confirm(&c, &facts),
                    expected,
                    "{c:?} {facts:?}"
                );
            }
        }
    }

    // RP-11: the room's status read is the owner's and human admins'.
    #[test]
    fn only_the_owner_and_human_admins_list_every_status() {
        for c in every_caller() {
            let expected =
                c.kind == PrincipalKind::Person && matches!(c.role, Role::Owner | Role::Admin);
            assert_eq!(may_list_status(&c), expected, "{c:?}");
        }
    }

    // RP-11: the agent's controller reads its row from outside the room; anyone else is refused as decision 1 says.
    #[test]
    fn one_agents_status_is_for_admins_and_its_controller() {
        for c in every_caller() {
            for controls in [false, true] {
                let admin =
                    c.kind == PrincipalKind::Person && matches!(c.role, Role::Owner | Role::Admin);
                let controller = c.kind == PrincipalKind::Person && controls;
                let expected = if admin || controller {
                    Verdict::Allow
                } else if c.role == Role::None {
                    Verdict::NotParticipant
                } else {
                    Verdict::Forbidden
                };
                assert_eq!(
                    authorize_agent_status(&c, controls),
                    expected,
                    "{c:?} {controls}"
                );
            }
        }
    }

    // Ruling 89 (1): the effective summary is the controller's alone, never the room's.
    #[test]
    fn only_the_controller_sees_the_effective_summary() {
        for c in every_caller() {
            assert!(!may_see_effective(&c, false), "{c:?}");
            assert_eq!(
                may_see_effective(&c, true),
                c.kind == PrincipalKind::Person,
                "{c:?}"
            );
        }
    }
}
