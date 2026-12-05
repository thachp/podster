//! Paying the person who controls an agent (issue 846, slice P5b; decision 282): who is paid, and when control has
//! changed so that nothing moves.

use podster_core::agent_payee::{
    agent_lock_matches, control_holds, payee_of_agent, ControlFacts, Controller,
    REVIEW_PAYEE_CONTROL_CHANGED,
};
use podster_core::payment_operator::NEVER_RESUMED;
use podster_core::payment_release::{independent_of_payee, Review};
use podster_core::payments::{task_move_allowed_with, PaymentRefusal, Status, TaskMove};

const PERSON: &str = "per_Sam";

fn facts() -> ControlFacts<'static> {
    ControlFacts {
        payee: PERSON,
        agent_here: true,
        recorded: Some(Controller {
            person: PERSON,
            since: 5,
        }),
        departed: false,
        changed_since_lock: false,
    }
}

#[test]
fn an_agent_with_no_recorded_or_departed_controller_has_no_payee() {
    let sam = Controller {
        person: PERSON,
        since: 5,
    };
    assert_eq!(payee_of_agent(Some(sam), false), Some(sam));
    assert_eq!(payee_of_agent(Some(sam), true), None);
    assert_eq!(payee_of_agent(None, false), None);
}

#[test]
fn control_holds_only_while_the_agent_is_here_and_still_the_locked_persons() {
    assert!(control_holds(&facts()));
    // The same person under a newer link still controls it.
    assert!(control_holds(&ControlFacts {
        recorded: Some(Controller {
            person: PERSON,
            since: 9
        }),
        ..facts()
    }));
    for changed in [
        ControlFacts {
            agent_here: false,
            ..facts()
        },
        ControlFacts {
            departed: true,
            ..facts()
        },
        // Sam, then someone else, then Sam again: still a change since the lock.
        ControlFacts {
            changed_since_lock: true,
            ..facts()
        },
        ControlFacts {
            recorded: None,
            ..facts()
        },
        ControlFacts {
            recorded: Some(Controller {
                person: "per_Other",
                since: 5,
            }),
            ..facts()
        },
    ] {
        assert!(!control_holds(&changed), "{changed:?}");
    }
}

#[test]
fn the_lock_names_the_assignee_agent() {
    assert!(agent_lock_matches(None, Some("per_A")));
    assert!(agent_lock_matches(Some("agt_A"), Some("agt_A")));
    assert!(!agent_lock_matches(Some("agt_A"), Some("agt_B")));
    assert!(!agent_lock_matches(Some("agt_A"), None));
}

const AGENT: &str = "agt_Coding";

#[test]
fn a_task_locked_to_an_agents_controller_is_the_agents_to_accept_and_both_may_give_it_back() {
    for status in [Status::CheckoutOpen, Status::Funded, Status::NeedsReview] {
        let record = Some((status, Some(PERSON)));
        let check = |task_move| task_move_allowed_with(record, Some(AGENT), task_move);
        // The person paid doesn't accept for the agent, and the task goes to no one else, the person included.
        assert_eq!(
            check(TaskMove::Accept { by: PERSON }),
            Err(PaymentRefusal::Locked)
        );
        assert_eq!(
            check(TaskMove::Offer { to: PERSON }),
            Err(PaymentRefusal::Locked)
        );
        assert_eq!(
            check(TaskMove::Offer { to: "agt_Other" }),
            Err(PaymentRefusal::Locked)
        );
        assert_eq!(check(TaskMove::Offer { to: AGENT }), Ok(()));
        assert_eq!(
            check(TaskMove::Accept { by: AGENT }),
            if status == Status::Funded {
                Ok(())
            } else {
                Err(PaymentRefusal::NotFunded)
            }
        );
        // The way out (P7): the agent, or the person paid for its work, once the money is in.
        for by in [AGENT, PERSON] {
            assert_eq!(
                check(TaskMove::GiveBack { by }),
                if status == Status::CheckoutOpen {
                    Err(PaymentRefusal::Locked)
                } else {
                    Ok(())
                }
            );
        }
        assert_eq!(
            check(TaskMove::GiveBack { by: "per_Other" }),
            Err(PaymentRefusal::Locked)
        );
    }
}

#[test]
fn the_approver_is_neither_the_person_paid_nor_the_agent_nor_another_of_their_agents() {
    let review = |reviewer, person| Review {
        submission_no: 1,
        reviewer,
        reviewer_person: person,
    };
    assert!(independent_of_payee(
        &review("per_Reviewer", Some("per_Reviewer")),
        PERSON,
        Some(AGENT)
    ));
    assert!(independent_of_payee(
        &review("agt_Review", Some("per_Other")),
        PERSON,
        Some(AGENT)
    ));
    for not_independent in [
        review(PERSON, Some(PERSON)),
        review(AGENT, Some(PERSON)),
        // The agent itself, even under a credential someone else linked.
        review(AGENT, Some("per_Other")),
        review("agt_SamsOther", Some(PERSON)),
        review("agt_Unlinked", None),
    ] {
        assert!(
            !independent_of_payee(&not_independent, PERSON, Some(AGENT)),
            "{not_independent:?}"
        );
    }
}

#[test]
fn a_record_whose_agent_changed_hands_is_refunded_never_resumed() {
    assert!(NEVER_RESUMED.contains(&REVIEW_PAYEE_CONTROL_CHANGED));
    assert_eq!(REVIEW_PAYEE_CONTROL_CHANGED, "payee_control_changed");
}
