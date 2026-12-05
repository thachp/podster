//! Who may read or change a person's payout standing (issue 846, docs/spec/PAID-TASKS.md sections 1, 3.4 and 4.4; slice
//! P4). No I/O.
//!
//! - **People only.** An agent, a coordinator included, never reads or changes anyone's payouts (section 3.4): it's
//!   `person_only` before anything else is looked at, so it learns nothing about who's an operator or what's set.
//! - **Only the person themself** reads their own standing and sets up their own payouts, addressed by their verified ID,
//!   so no one names another person's. Setting up needs an operator's `payouts_approved`.
//! - **Operators only** set or clear the flags, and anyone else is answered as a route that doesn't exist. No operator
//!   sets or clears their own (the architect's ruling M2 on PR 904): another operator does.

use crate::PrincipalKind;

/// Why a payout route is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PayoutRefusal {
    /// An agent's credential.
    PersonOnly,
    /// Not an operator, on an operator's route: as a route that doesn't exist.
    NotFound,
    /// Not approved for payouts, or an operator naming themself.
    NotAllowed,
    /// No Express Dashboard to open (slice P9b): not approved for payouts, or the account isn't ready.
    PayeeNotReady,
}

impl PayoutRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            PayoutRefusal::PersonOnly => "person_only",
            PayoutRefusal::NotFound => "not_found",
            PayoutRefusal::NotAllowed => "not_allowed",
            PayoutRefusal::PayeeNotReady => "payee_not_ready",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            PayoutRefusal::PersonOnly | PayoutRefusal::NotAllowed => 403,
            PayoutRefusal::NotFound => 404,
            PayoutRefusal::PayeeNotReady => 409,
        }
    }
}

/// Any payout route: a person's, never an agent's.
pub fn authorize_person(kind: PrincipalKind) -> Result<(), PayoutRefusal> {
    match kind {
        PrincipalKind::Person => Ok(()),
        PrincipalKind::Agent => Err(PayoutRefusal::PersonOnly),
    }
}

/// Setting up one's own payouts: a person an operator approved.
pub fn authorize_onboarding(
    kind: PrincipalKind,
    payouts_approved: bool,
) -> Result<(), PayoutRefusal> {
    authorize_person(kind)?;
    if payouts_approved {
        Ok(())
    } else {
        Err(PayoutRefusal::NotAllowed)
    }
}

/// Opening one's own payouts on Stripe's Express Dashboard (slice P9b; the owner's answer to question 6 of
/// PAID-TASKS-SCREENS.md): a person who is ready to be paid now, approved by an operator and with an account Podster last
/// read as ready. Anyone else has nothing there to open. It keeps working while `PAID_TASKS` is off, as reads do.
pub fn authorize_dashboard(
    kind: PrincipalKind,
    payouts_approved: bool,
    account_ready: bool,
) -> Result<(), PayoutRefusal> {
    authorize_person(kind)?;
    if payouts_approved && account_ready {
        Ok(())
    } else {
        Err(PayoutRefusal::PayeeNotReady)
    }
}

/// Setting or clearing a person's flag: an operator, on someone else.
pub fn authorize_flag_change(
    kind: PrincipalKind,
    is_operator: bool,
    names_self: bool,
) -> Result<(), PayoutRefusal> {
    authorize_person(kind)?;
    if !is_operator {
        return Err(PayoutRefusal::NotFound);
    }
    if names_self {
        return Err(PayoutRefusal::NotAllowed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use PrincipalKind::{Agent, Person};

    #[test]
    fn an_agent_is_refused_everywhere_first() {
        assert_eq!(authorize_person(Agent), Err(PayoutRefusal::PersonOnly));
        for approved in [true, false] {
            assert_eq!(
                authorize_onboarding(Agent, approved),
                Err(PayoutRefusal::PersonOnly)
            );
        }
        for operator in [true, false] {
            for own in [true, false] {
                assert_eq!(
                    authorize_flag_change(Agent, operator, own),
                    Err(PayoutRefusal::PersonOnly)
                );
            }
        }
    }

    #[test]
    fn onboarding_needs_approval() {
        assert_eq!(authorize_onboarding(Person, true), Ok(()));
        assert_eq!(
            authorize_onboarding(Person, false),
            Err(PayoutRefusal::NotAllowed)
        );
    }

    #[test]
    fn flags_are_another_operators() {
        assert_eq!(authorize_flag_change(Person, true, false), Ok(()));
        assert_eq!(
            authorize_flag_change(Person, true, true),
            Err(PayoutRefusal::NotAllowed)
        );
        // Someone who isn't an operator learns nothing, their own path included.
        assert_eq!(
            authorize_flag_change(Person, false, false),
            Err(PayoutRefusal::NotFound)
        );
        assert_eq!(
            authorize_flag_change(Person, false, true),
            Err(PayoutRefusal::NotFound)
        );
    }

    #[test]
    fn the_dashboard_is_for_a_ready_payee_only() {
        assert_eq!(authorize_dashboard(Person, true, true), Ok(()));
        for (approved, ready) in [(true, false), (false, true), (false, false)] {
            assert_eq!(
                authorize_dashboard(Person, approved, ready),
                Err(PayoutRefusal::PayeeNotReady)
            );
        }
        for (approved, ready) in [(true, true), (false, false)] {
            assert_eq!(
                authorize_dashboard(Agent, approved, ready),
                Err(PayoutRefusal::PersonOnly)
            );
        }
    }

    #[test]
    fn statuses() {
        assert_eq!(PayoutRefusal::PayeeNotReady.status(), 409);
        assert_eq!(PayoutRefusal::PayeeNotReady.code(), "payee_not_ready");
        assert_eq!(PayoutRefusal::PersonOnly.status(), 403);
        assert_eq!(PayoutRefusal::NotAllowed.status(), 403);
        assert_eq!(PayoutRefusal::NotFound.status(), 404);
    }
}
