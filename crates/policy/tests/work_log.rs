#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Who may attach and read a submission's Agent work log (AGENT-WORK-LOG.md sections 5 and 6): the agent attaches; a
//! draft is its and its controller's alone, never a reviewer's, the owner's or an oversight read's; a shared one goes to
//! whoever reads the submission.

use podster_policy::work_log::*;
use podster_policy::*;
use PrincipalKind::*;

fn who(id: &str, kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: id.into(),
        kind,
        role,
        scopes: Scopes::for_role(role, false),
    }
}

const AGENT: &str = "agt_wl";
const CONTROLLER: &str = "per_WlCtl";

fn facts(state: &str, reads_submission: bool, oversight: bool) -> LogFacts<'_> {
    LogFacts {
        state,
        attached_by: AGENT,
        controller: CONTROLLER,
        reads_submission,
        oversight,
    }
}

#[test]
fn only_the_submitting_agent_with_a_linked_person_attaches() {
    let agent = who(AGENT, Agent, Role::Member);
    assert!(may_attach(&agent, AGENT, Some(CONTROLLER)));
    assert!(
        !may_attach(&agent, AGENT, None),
        "no person linked on its credential"
    );
    assert!(!may_attach(&agent, AGENT, Some("")));
    assert!(
        !may_attach(&agent, "agt_other", Some(CONTROLLER)),
        "another agent's submission"
    );
    assert!(
        !may_attach(&who(AGENT, Person, Role::Owner), AGENT, Some(CONTROLLER)),
        "a person, even under the same ID"
    );
    assert!(
        !may_attach(
            &who(CONTROLLER, Person, Role::Member),
            AGENT,
            Some(CONTROLLER)
        ),
        "its controller attaches nothing"
    );
}

#[test]
fn a_draft_is_the_agents_and_its_controllers_alone() {
    let agent = who(AGENT, Agent, Role::Member);
    let controller = who(CONTROLLER, Person, Role::Member);
    for state in ["draft", "omitted"] {
        assert!(reads_log(&agent, &facts(state, true, false)));
        assert!(reads_log(&controller, &facts(state, false, false)));
        // Everyone who reads the submission: the reviewer, requester, owner, human admins and an all-scope member.
        for reader in [
            who("per_Owner", Person, Role::Owner),
            who("per_Admin", Person, Role::Admin),
            who("per_Rev", Person, Role::Member),
            who("agt_rev", Agent, Role::Member),
            who("per_Guest", Person, Role::Guest),
        ] {
            assert!(
                !reads_log(&reader, &facts(state, true, false)),
                "{state} {}",
                reader.id
            );
        }
        // An organization admin's oversight reads as the agent, and never sees its draft.
        assert!(
            !reads_log(&agent, &facts(state, true, true)),
            "{state} under oversight"
        );
        // The controller's ID on an agent is not the controller.
        assert!(!reads_log(
            &who(CONTROLLER, Agent, Role::Member),
            &facts(state, true, false)
        ));
    }
}

#[test]
fn a_shared_or_ended_log_goes_to_whoever_reads_the_submission() {
    for state in ["shared", "withdrawn", "removed"] {
        assert!(reads_log(
            &who("per_Rev", Person, Role::Member),
            &facts(state, true, false)
        ));
        assert!(
            reads_log(&who(AGENT, Agent, Role::Member), &facts(state, true, true)),
            "{state}: oversight where it reads the task"
        );
        assert!(
            !reads_log(
                &who("per_Out", Person, Role::Guest),
                &facts(state, false, false)
            ),
            "{state}: not reading the submission"
        );
        assert!(
            reads_log(
                &who(CONTROLLER, Person, Role::Guest),
                &facts(state, false, false)
            ),
            "{state}: its controller"
        );
    }
}

#[test]
fn an_unknown_state_is_read_by_nobody() {
    assert!(!reads_log(
        &who(AGENT, Agent, Role::Member),
        &facts("published", true, false)
    ));
    assert!(!reads_log(
        &who(CONTROLLER, Person, Role::Owner),
        &facts("", true, false)
    ));
}

#[test]
fn organization_oversight_never_sees_a_draft_or_an_omitted_log() {
    // An oversight read is the organization's admin reading as its agent: whoever the caller is, under oversight a draft
    // and an omitted log are never read, even where the agent, its controller or any reader would be.
    for state in ["draft", "omitted"] {
        for reader in [
            who(AGENT, Agent, Role::Member),
            who(CONTROLLER, Person, Role::Member),
            who("per_OrgAdmin", Person, Role::Admin),
            who("per_Owner", Person, Role::Owner),
        ] {
            assert!(
                !reads_log(&reader, &facts(state, true, true)),
                "{state} {}",
                reader.id
            );
        }
    }
    // A shared one is read under oversight wherever the agent reads the submission.
    assert!(reads_log(
        &who(AGENT, Agent, Role::Member),
        &facts("shared", true, true)
    ));
    assert!(!reads_log(
        &who("agt_x", Agent, Role::Member),
        &facts("shared", false, true)
    ));
}
