//! Who may set, fund, remove and read a task's payment record, and who sees its events (issue 846, docs/spec/PAID-TASKS.md
//! sections 1, 3.4 and 4.4; slice P5). No I/O.
//!
//! - **People only.** An agent, a coordinator included, is `person_only` on every payment route, before anything else is
//!   looked at (`crate::payouts::authorize_person`). An agent learns only `paid` and `funded`, on `get_task`.
//! - **A payer** is the room's owner, a human admin, or the task's requester when that's a person. Whoever sets the budget
//!   becomes the record's payer, and only that payer opens Checkout (`podster_core::payments::decide_checkout`).
//! - **The whole record** is for its payer, its payee, the room's owner and human admins, and Podster's operators.
//! - **Payment events** name the payer as their subject and carry IDs only. They're shown to people only: the room's owner
//!   and human admins, the actor, and the payer, never to an agent, so no agent learns who pays.

use crate::{is_human_admin, Caller, PrincipalKind};
use podster_core::Task;

/// Whether this caller may set a budget on this task, as its payer.
pub fn may_set_budget(caller: &Caller, task: &Task) -> bool {
    caller.kind == PrincipalKind::Person && (is_human_admin(caller) || task.requester == caller.id)
}

/// Whether this caller may take away an unfunded budget: its payer, the room's owner or a human admin.
pub fn may_remove_budget(caller: &Caller, payer: &str) -> bool {
    caller.kind == PrincipalKind::Person && (is_human_admin(caller) || caller.id == payer)
}

/// Whether this caller may approve a record's release (slice P6): its payer, a person. An owner or admin who isn't the payer
/// can't release someone else's money.
pub fn may_approve_release(caller: &Caller, payer: &str) -> bool {
    caller.kind == PrincipalKind::Person && caller.id == payer
}

/// Whether this caller may confirm a release (slice P6): a person the deployment's `OPERATORS` names. Who the record pays
/// and is paid by is `podster_core::payment_release::decide_confirm`'s: never an operator who is either.
pub fn may_confirm_release(kind: PrincipalKind, is_operator: bool) -> bool {
    kind == PrincipalKind::Person && is_operator
}

/// Whether this caller may ask for a record's refund (slice P7): its payer, or a person the deployment's `OPERATORS` names.
/// An owner or admin who isn't the payer can't refund someone else's money. When each may is
/// `podster_core::payment_refunds::decide_refund`'s: the payer before acceptance, an operator before a confirmed release.
pub fn may_refund(caller: &Caller, payer: &str, is_operator: bool) -> bool {
    caller.kind == PrincipalKind::Person && (caller.id == payer || is_operator)
}

/// Whether this caller reads the whole record, amounts included.
pub fn sees_record(caller: &Caller, payer: &str, payee: Option<&str>, is_operator: bool) -> bool {
    caller.kind == PrincipalKind::Person
        && (is_human_admin(caller)
            || is_operator
            || caller.id == payer
            || payee == Some(caller.id.as_str()))
}

/// Whether this caller may give back (decline or release) a paid task assigned to an agent, on that agent's behalf (slice
/// P5b; decision 282): a person who is the record's locked payee, the person who controls the agent locked with them, while
/// the task is still that agent's and the room still counts them as controlling it (`control_holds`, PR 985's review). It opens the route only; when the payee's way out applies is
/// `podster_core::payments::task_move_allowed_with`'s (the money in, never while Checkout is open). The agent itself is the
/// assignee and needs nothing here.
pub fn may_give_back_for_agent(
    caller: &Caller,
    payee: Option<&str>,
    locked_agent: Option<&str>,
    assignee: Option<&str>,
    control_holds: bool,
) -> bool {
    caller.kind == PrincipalKind::Person
        && control_holds
        && payee == Some(caller.id.as_str())
        && locked_agent.is_some()
        && assignee == locked_agent
}

/// Whether an event type is a payment record's.
pub fn is_payment_event(kind: &str) -> bool {
    kind.starts_with("payment.")
}

/// Whether this caller sees a payment event, whose subject is the record's payer.
pub fn sees_payment_event(caller: &Caller, actor: &str, subject: Option<&str>) -> bool {
    caller.kind == PrincipalKind::Person
        && (is_human_admin(caller) || actor == caller.id || subject == Some(caller.id.as_str()))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::{Role, Scopes};
    use podster_core::TaskStatus;

    fn caller(id: &str, kind: PrincipalKind, role: Role) -> Caller {
        Caller {
            id: id.to_string(),
            kind,
            role,
            scopes: Scopes::MEMBER,
        }
    }

    fn task(requester: &str) -> Task {
        Task {
            id: "tsk_1".into(),
            title: "t".into(),
            instructions: "i".into(),
            acceptance_criteria: None,
            requester: requester.into(),
            assignee: None,
            reviewer: requester.into(),
            status: TaskStatus::Open,
            version: 1,
            due_at: None,
            follow_up_of: None,
            has_linked_repository: false,
            no_code: false,
            submission_no: 0,
            submission_commit: None,
            approved_submission_no: None,
            submission_files: 0,
            assignee_departed: false,
            needs_reviewer: false,
            needs_requester: false,
        }
    }

    #[test]
    fn a_payer_is_the_owner_an_admin_or_the_person_who_asked() {
        let t = task("per_Req");
        assert!(may_set_budget(
            &caller("per_O", PrincipalKind::Person, Role::Owner),
            &t
        ));
        assert!(may_set_budget(
            &caller("per_A", PrincipalKind::Person, Role::Admin),
            &t
        ));
        assert!(may_set_budget(
            &caller("per_Req", PrincipalKind::Person, Role::Member),
            &t
        ));
        assert!(!may_set_budget(
            &caller("per_M", PrincipalKind::Person, Role::Member),
            &t
        ));
        // An agent never pays, a coordinator or the requester included.
        assert!(!may_set_budget(
            &caller("agt_C", PrincipalKind::Agent, Role::Admin),
            &t
        ));
        assert!(!may_set_budget(
            &caller("per_Req", PrincipalKind::Agent, Role::Member),
            &t
        ));
    }

    #[test]
    fn the_record_and_its_events_are_peoples() {
        let payer = caller("per_P", PrincipalKind::Person, Role::Member);
        let payee = caller("per_E", PrincipalKind::Person, Role::Member);
        let other = caller("per_X", PrincipalKind::Person, Role::Member);
        let agent = caller("agt_A", PrincipalKind::Agent, Role::Admin);
        assert!(sees_record(&payer, "per_P", Some("per_E"), false));
        assert!(sees_record(&payee, "per_P", Some("per_E"), false));
        assert!(!sees_record(&other, "per_P", Some("per_E"), false));
        assert!(sees_record(&other, "per_P", Some("per_E"), true));
        assert!(!sees_record(&agent, "agt_A", None, true));
        assert!(may_remove_budget(&payer, "per_P"));
        assert!(!may_remove_budget(&other, "per_P"));
        assert!(is_payment_event("payment.funded"));
        assert!(!is_payment_event("task.accepted"));
        assert!(sees_payment_event(&payer, "podster", Some("per_P")));
        assert!(!sees_payment_event(&payee, "podster", Some("per_P")));
        assert!(!sees_payment_event(&agent, "agt_A", Some("agt_A")));
    }

    #[test]
    fn only_the_payer_approves_a_release_and_only_an_operator_confirms_one() {
        let payer = caller("per_P", PrincipalKind::Person, Role::Member);
        let owner = caller("per_O", PrincipalKind::Person, Role::Owner);
        let admin = caller("per_A", PrincipalKind::Person, Role::Admin);
        let agent = caller("per_P", PrincipalKind::Agent, Role::Admin);
        assert!(may_approve_release(&payer, "per_P"));
        assert!(!may_approve_release(&owner, "per_P"));
        assert!(!may_approve_release(&admin, "per_P"));
        assert!(!may_approve_release(&agent, "per_P"));
        assert!(may_confirm_release(PrincipalKind::Person, true));
        assert!(!may_confirm_release(PrincipalKind::Person, false));
        assert!(!may_confirm_release(PrincipalKind::Agent, true));
    }

    #[test]
    fn the_person_paid_for_an_agents_task_may_give_it_back_for_the_agent() {
        let sam = caller("per_S", PrincipalKind::Person, Role::Member);
        let other = caller("per_X", PrincipalKind::Person, Role::Admin);
        let agent = caller("per_S", PrincipalKind::Agent, Role::Member);
        let check = |c: &Caller, payee, locked, assignee, holds| {
            may_give_back_for_agent(c, payee, locked, assignee, holds)
        };
        let ok = |c: &Caller| check(c, Some("per_S"), Some("agt_A"), Some("agt_A"), true);
        assert!(ok(&sam));
        // Nobody else, an admin included, and never an agent, whatever it's called.
        assert!(!ok(&other));
        assert!(!ok(&agent));
        // Only while the task is still the locked agent's, only for a record locked to an agent, and only while the room
        // still counts Sam as controlling it.
        assert!(!check(
            &sam,
            Some("per_S"),
            Some("agt_A"),
            Some("agt_B"),
            true
        ));
        assert!(!check(&sam, Some("per_S"), Some("agt_A"), None, true));
        assert!(!check(&sam, Some("per_S"), None, Some("per_S"), true));
        assert!(!check(&sam, None, Some("agt_A"), Some("agt_A"), true));
        assert!(!check(
            &sam,
            Some("per_S"),
            Some("agt_A"),
            Some("agt_A"),
            false
        ));
    }

    #[test]
    fn only_the_payer_or_an_operator_asks_for_a_refund() {
        let payer = caller("per_P", PrincipalKind::Person, Role::Member);
        let owner = caller("per_O", PrincipalKind::Person, Role::Owner);
        let admin = caller("per_A", PrincipalKind::Person, Role::Admin);
        let agent = caller("per_P", PrincipalKind::Agent, Role::Admin);
        assert!(may_refund(&payer, "per_P", false));
        assert!(may_refund(&owner, "per_P", true));
        assert!(!may_refund(&owner, "per_P", false));
        assert!(!may_refund(&admin, "per_P", false));
        // An agent never moves money, a coordinator included, whatever it's called or flagged.
        assert!(!may_refund(&agent, "per_P", false));
        assert!(!may_refund(&agent, "per_P", true));
    }
}
