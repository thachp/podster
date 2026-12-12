#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may fund, promise, read and move idea rewards (IDEAS.md sections 7.2 to 7.6; decision 282; ruling 92): no agent
//! reaches any of it, only the owner funds, triagers promise, operators move money, and payout states are the payee's,
//! the owner's, human admins' and operators' alone, never a Coordinator's.

use podster_policy::idea_rewards::*;
use podster_policy::*;
use PrincipalKind::*;

fn with(id: &str, kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role,
        scopes,
    }
}

fn plain(id: &str, kind: PrincipalKind, role: Role) -> Caller {
    with(id, kind, role, Scopes::for_role(role, false))
}

fn every_agent() -> Vec<Caller> {
    vec![
        plain("per_S", Agent, Role::Owner),
        plain("per_S", Agent, Role::Admin),
        with("per_S", Agent, Role::Admin, Scopes::COORDINATOR),
        plain("per_S", Agent, Role::Member),
        with("per_S", Agent, Role::Member, Scopes::COORDINATOR),
        plain("per_S", Agent, Role::Guest),
    ]
}

#[test]
fn no_agent_reaches_a_reward_whatever_it_is_called_or_stored_as() {
    for who in every_agent() {
        assert!(!person_only(&who), "{who:?}");
        assert!(!may_fund(&who), "{who:?}");
        assert!(!may_read_offer(&who), "{who:?}");
        assert!(!may_promise(&who), "{who:?}");
        assert!(!may_operate(who.kind, true), "{who:?}");
        // Even named as the payee, an agent never sees a payout.
        assert!(!sees_payout(&who, "per_S", true), "{who:?}");
        assert!(!sees_reward_event(&who, Some("per_S")), "{who:?}");
        assert!(
            !can_see_event(
                &who,
                "idea_reward.transferred",
                "podster",
                None,
                Some("per_S")
            ),
            "{who:?}"
        );
    }
}

#[test]
fn only_the_owner_funds_and_triagers_promise() {
    assert!(may_fund(&plain("per_O", Person, Role::Owner)));
    for who in [
        plain("per_A", Person, Role::Admin),
        with("per_C", Person, Role::Member, Scopes::COORDINATOR),
        plain("per_M", Person, Role::Member),
        plain("per_G", Person, Role::Guest),
    ] {
        assert!(!may_fund(&who), "{who:?}");
    }
    assert!(may_promise(&plain("per_A", Person, Role::Admin)));
    assert!(may_promise(&with(
        "per_C",
        Person,
        Role::Member,
        Scopes::COORDINATOR
    )));
    assert!(!may_promise(&plain("per_M", Person, Role::Member)));
    assert!(may_read_offer(&plain("per_G", Person, Role::Guest)));
    assert!(!may_read_offer(&plain("per_X", Person, Role::None)));
    assert!(may_operate(Person, true));
    assert!(!may_operate(Person, false));
}

#[test]
fn ruling_92_the_payout_is_the_payees_the_owners_human_admins_and_operators_only() {
    assert!(sees_payout(
        &plain("per_S", Person, Role::Guest),
        "per_S",
        false
    ));
    assert!(sees_payout(
        &plain("per_O", Person, Role::Owner),
        "per_S",
        false
    ));
    assert!(sees_payout(
        &plain("per_A", Person, Role::Admin),
        "per_S",
        false
    ));
    assert!(sees_payout(
        &plain("per_Op", Person, Role::None),
        "per_S",
        true
    ));
    // A Coordinator triages, and still sees only `pending` and `transferred`.
    let coordinator = with("per_C", Person, Role::Member, Scopes::COORDINATOR);
    assert!(may_promise(&coordinator));
    assert!(!sees_payout(&coordinator, "per_S", false));
    assert!(!sees_payout(
        &plain("per_M", Person, Role::Member),
        "per_S",
        false
    ));
    // Nor does a round's or reward's event reach them through history.
    for kind in [
        "idea_round.funded",
        "idea_reward.committed",
        "idea_reward.transferred",
    ] {
        assert!(is_reward_event(kind));
        assert!(
            !can_see_event(&coordinator, kind, "podster", None, Some("per_S")),
            "{kind}"
        );
        assert!(
            can_see_event(
                &plain("per_S", Person, Role::Member),
                kind,
                "podster",
                None,
                Some("per_S")
            ),
            "{kind}"
        );
        assert!(
            can_see_event(
                &plain("per_A", Person, Role::Admin),
                kind,
                "podster",
                None,
                Some("per_S")
            ),
            "{kind}"
        );
    }
    assert!(!is_reward_event("idea.accepted"));
}

#[test]
fn only_the_owner_and_human_admins_control_the_budget_never_an_agent_or_a_coordinator() {
    assert!(controls_budget(&plain("per_O", Person, Role::Owner)));
    assert!(controls_budget(&plain("per_A", Person, Role::Admin)));
    assert!(!controls_budget(&with(
        "per_C",
        Person,
        Role::Member,
        Scopes::COORDINATOR
    )));
    assert!(!controls_budget(&plain("per_M", Person, Role::Member)));
    assert!(!controls_budget(&plain("per_G", Person, Role::Guest)));
    for agent in every_agent() {
        assert!(!controls_budget(&agent));
    }
}
