//! Who may fund, promise, read and move a room's idea rewards (issue 919 phase 2, slice R5; docs/spec/IDEAS.md sections
//! 7.2 to 7.6; the owner's Q3 and Q4; decision 282; the architect's ruling 92). Denies by default. No I/O.
//!
//! **People only.** An agent, the Coordinator agent included, never funds, grants, receives, reads or moves a reward,
//! whatever its role, preset or scope: every reward route answers it `person_only` ([`person_only`]). Whether a sender may
//! be paid at all is `podster_core::idea_rewards::eligible`'s: never an agent, the owner, a human admin or the funder.
//!
//! | Act | Who |
//! | --- | --- |
//! | Open, fund or close a round; read the Rewards page ([`may_fund`]) | The room's owner, as a person; not a human admin |
//! | Read the Send form's reward line ([`may_read_offer`]) | Any person who may send an idea |
//! | Promise a reward, raise it or add one at acceptance ([`may_promise`]) | Those who triage: the owner, a human admin, a person Coordinator |
//! | Confirm a transfer, refund a reward or a round ([`may_operate`]) | A person the deployment's `OPERATORS` names |
//! | See payee readiness and the payout ([`sees_payout`]) | The payee, the room's owner, human admins and operators (ruling 92) |
//! | See a round's or reward's event ([`sees_reward_event`]) | The owner and human admins, and the person it's about |
use crate::{ideas, is_human_admin, Caller, PrincipalKind, Role};

/// Whether the caller may reach the reward routes at all: people only, checked before anything else.
pub fn person_only(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
}

/// Whether the caller may open, fund and close the room's rounds and read its Rewards page: the room's owner, as a person
/// (the owner's Q3). Not a human admin: spending the room's money is the owner's. Whether the owner is an approved payer
/// is core's (`payer_not_approved`).
pub fn may_fund(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && caller.role == Role::Owner
}

/// Whether the caller may read what the Send idea form says about a reward: any person who may send an idea.
pub fn may_read_offer(caller: &Caller) -> bool {
    ideas::may_submit(caller)
}

/// Whether the caller may promise a reward by accepting an idea, raise it or add one: those who triage, as people. They
/// never triage their own idea (`self_triage`), and who may be paid is core's.
pub fn may_promise(caller: &Caller) -> bool {
    ideas::may_triage(caller)
}

/// Whether the caller may confirm a reward's transfer or refund a reward or a round: a person the deployment's `OPERATORS`
/// names. Never one who funded the round or is paid the reward (core's `self_review`).
pub fn may_operate(kind: PrincipalKind, is_operator: bool) -> bool {
    kind == PrincipalKind::Person && is_operator
}

/// Whether the caller sees a promised reward's payee readiness and payout (ruling 92): the payee, the room's owner, human
/// admins and operators, as for paid tasks. Anyone else, a Coordinator or other triager included, sees a neutral `pending`
/// until it's transferred, then `transferred`, or `ended` if refunded without a transfer (ruling 97;
/// `podster_core::idea_rewards::view`). Never an agent.
pub fn sees_payout(caller: &Caller, payee: &str, is_operator: bool) -> bool {
    caller.kind == PrincipalKind::Person
        && (is_operator || is_human_admin(caller) || caller.id == payee)
}

/// Whether the caller is one of those who control the room's money and so are never paid for an idea (the owner's Q3):
/// the room's owner or a human admin, as a person. Core's `eligible` takes it as `is_owner`/`is_human_admin`; the funder
/// is the room's record's.
pub fn controls_budget(caller: &Caller) -> bool {
    is_human_admin(caller)
}

/// Whether an event is a round's or a reward's.
pub fn is_reward_event(kind: &str) -> bool {
    kind.starts_with("idea_round.") || kind.starts_with("idea_reward.")
}

/// Whether the caller sees a round's or reward's event, whose subject is the round's funder or the reward's payee: the
/// room's owner and human admins, and that person. Never a Coordinator or other triager, so no payout state reaches them
/// through history, and never an agent.
pub fn sees_reward_event(caller: &Caller, subject: Option<&str>) -> bool {
    caller.kind == PrincipalKind::Person
        && (is_human_admin(caller) || subject == Some(caller.id.as_str()))
}
