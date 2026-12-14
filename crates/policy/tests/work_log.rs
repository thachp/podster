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

fn submitted() -> podster_core::Task {
    podster_core::Task {
        id: "tsk_wl".into(),
        title: "x".into(),
        instructions: "y".into(),
        acceptance_criteria: None,
        requester: "per_Owner".into(),
        assignee: Some(AGENT.into()),
        reviewer: "per_Owner".into(),
        status: podster_core::TaskStatus::Submitted,
        version: 3,
        due_at: None,
        follow_up_of: None,
        has_linked_repository: false,
        no_code: false,
        submission_no: 1,
        submission_commit: None,
        approved_submission_no: None,
        submission_files: 0,
        assignee_departed: false,
        needs_reviewer: false,
        needs_requester: false,
    }
}

#[test]
fn only_the_controller_reviews_a_draft_while_it_still_controls_the_agent() {
    let now = Some(CONTROLLER);
    assert!(may_review(
        &who(CONTROLLER, Person, Role::Member),
        CONTROLLER,
        now
    ));
    assert!(may_review(
        &who(CONTROLLER, Person, Role::Guest),
        CONTROLLER,
        now
    ));
    // The room's record of the agent's controller must still name them: not another person, not nobody.
    assert!(!may_review(
        &who(CONTROLLER, Person, Role::Member),
        CONTROLLER,
        Some("per_Next")
    ));
    assert!(!may_review(
        &who(CONTROLLER, Person, Role::Member),
        CONTROLLER,
        None
    ));
    assert!(
        !may_review(&who(CONTROLLER, Person, Role::None), CONTROLLER, now),
        "no longer in the room"
    );
    assert!(
        !may_review(&who(CONTROLLER, Agent, Role::Member), CONTROLLER, now),
        "an agent under the person's ID"
    );
    assert!(
        !may_review(&who(AGENT, Agent, Role::Member), CONTROLLER, now),
        "the agent itself, while share-without-review isn't built"
    );
    assert!(
        !may_review(&who("per_Owner", Person, Role::Owner), CONTROLLER, now),
        "the room's owner"
    );
}

#[test]
fn control_moves_only_when_the_record_names_another_person() {
    assert!(control_moved(CONTROLLER, Some("per_Next")));
    assert!(!control_moved(CONTROLLER, Some(CONTROLLER)));
    assert!(!control_moved(CONTROLLER, None), "no record");
    assert!(
        !control_moved(CONTROLLER, Some("")),
        "a record naming nobody"
    );
}

#[test]
fn the_controller_always_withdraws_and_its_org_admins_only_once_control_moved() {
    let admin = who("per_OrgAdmin", Person, Role::Member);
    // The recorded controller may take content back whoever controls the agent now.
    for current in [Some(CONTROLLER), Some("per_Next"), None] {
        assert!(
            may_withdraw(
                &who(CONTROLLER, Person, Role::Member),
                CONTROLLER,
                current,
                false
            ),
            "{current:?}"
        );
    }
    assert!(
        !may_withdraw(
            &who(CONTROLLER, Person, Role::None),
            CONTROLLER,
            Some(CONTROLLER),
            false
        ),
        "not in the room"
    );
    assert!(
        !may_withdraw(&admin, CONTROLLER, Some(CONTROLLER), true),
        "control hasn't moved"
    );
    assert!(
        !may_withdraw(&admin, CONTROLLER, None, true),
        "no record isn't a move"
    );
    assert!(
        !may_withdraw(&admin, CONTROLLER, Some(""), true),
        "a record naming nobody isn't a move"
    );
    assert!(may_withdraw(&admin, CONTROLLER, Some("per_Next"), true));
    assert!(
        !may_withdraw(&admin, CONTROLLER, Some("per_Next"), false),
        "not an admin of the agent's organization"
    );
    assert!(
        !may_withdraw(
            &who("per_OrgAdmin", Person, Role::None),
            CONTROLLER,
            Some("per_Next"),
            true
        ),
        "not in the room"
    );
    assert!(!may_withdraw(
        &who(AGENT, Agent, Role::Member),
        CONTROLLER,
        Some("per_Next"),
        true
    ));
    assert!(
        !may_withdraw(
            &who("per_Owner", Person, Role::Owner),
            CONTROLLER,
            Some(CONTROLLER),
            false
        ),
        "the owner removes, it doesn't withdraw"
    );
}

#[test]
fn the_owner_or_a_human_admin_removes() {
    assert!(may_remove(&who("per_Owner", Person, Role::Owner)));
    assert!(may_remove(&who("per_Admin", Person, Role::Admin)));
    for caller in [
        who("per_Mem", Person, Role::Member),
        who("agt_admin", Agent, Role::Admin),
        who(CONTROLLER, Person, Role::Guest),
    ] {
        assert!(!may_remove(&caller), "{}", caller.id);
    }
}

#[test]
fn a_drafts_events_reach_only_its_agent_and_controller() {
    let task = submitted();
    let controller = who(CONTROLLER, Person, Role::Member);
    let agent = who(AGENT, Agent, Role::Member);
    let owner = who("per_Owner", Person, Role::Owner);
    let member = who("per_Mem", Person, Role::Member);
    for kind in [WORK_LOG_DRAFTED, WORK_LOG_OMITTED] {
        assert!(sees_event(
            &controller,
            kind,
            AGENT,
            Some(&task),
            Some(CONTROLLER)
        ));
        assert!(
            !sees_event(&owner, kind, AGENT, Some(&task), Some(CONTROLLER)),
            "{kind}"
        );
        assert!(
            !sees_event(&member, kind, AGENT, Some(&task), Some(CONTROLLER)),
            "{kind}"
        );
        assert!(can_see_event(
            &controller,
            kind,
            AGENT,
            Some(&task),
            Some(CONTROLLER)
        ));
        assert!(
            !can_see_event(&owner, kind, AGENT, Some(&task), Some(CONTROLLER)),
            "{kind} through can_see_event"
        );
    }
    assert!(
        sees_event(
            &agent,
            WORK_LOG_DRAFTED,
            AGENT,
            Some(&task),
            Some(CONTROLLER)
        ),
        "the agent that attached it"
    );
    for kind in [WORK_LOG_SHARED, WORK_LOG_WITHDRAWN, WORK_LOG_REMOVED] {
        assert!(
            can_see_event(&owner, kind, CONTROLLER, Some(&task), Some(CONTROLLER)),
            "{kind}"
        );
        assert!(
            can_see_event(&agent, kind, CONTROLLER, Some(&task), Some(CONTROLLER)),
            "{kind}"
        );
        assert!(
            !can_see_event(
                &who("per_Gone", Person, Role::None),
                kind,
                CONTROLLER,
                Some(&task),
                Some(CONTROLLER)
            ),
            "{kind}"
        );
    }
    assert!(WORK_LOG_EVENTS.iter().all(|k| is_work_log_event(k)));
    assert!(!is_work_log_event("task.submitted"));
}

fn paired<'a>(
    claimed: Option<&'a str>,
    capability: Option<&'a str>,
) -> runner_rules::PairingFacts<'a> {
    runner_rules::PairingFacts {
        claimed_plugin_agent: claimed,
        claimed_capability: capability,
        pairing_activated: true,
        linked_plugin_agent: Some("plg_1"),
        pairing_generation: Some(3),
        credential_generation: Some(3),
    }
}

#[test]
fn only_a_proven_runner_pairing_attaches_the_observed_part() {
    let agent = who(AGENT, Agent, Role::Member);
    let proven = paired(Some("plg_1"), Some(ATTACH_CAPABILITY));
    assert!(may_attach_observed(
        &agent,
        AGENT,
        Some(CONTROLLER),
        &proven
    ));
    // MCP, A2A and any other Agent Auth client carry no claim.
    let none = runner_rules::PairingFacts::default();
    assert!(
        !may_attach_observed(&agent, AGENT, Some(CONTROLLER), &none),
        "no pairing claim"
    );
    assert!(
        !may_attach_observed(
            &agent,
            AGENT,
            Some(CONTROLLER),
            &paired(Some("plg_2"), Some(ATTACH_CAPABILITY))
        ),
        "another plugin agent"
    );
    assert!(
        !may_attach_observed(
            &agent,
            AGENT,
            Some(CONTROLLER),
            &paired(Some("plg_1"), Some("confirm_runner_rules"))
        ),
        "a claim for another capability"
    );
    let unactivated = runner_rules::PairingFacts {
        pairing_activated: false,
        ..proven
    };
    assert!(!may_attach_observed(
        &agent,
        AGENT,
        Some(CONTROLLER),
        &unactivated
    ));
    let stale = runner_rules::PairingFacts {
        credential_generation: Some(2),
        ..proven
    };
    assert!(
        !may_attach_observed(&agent, AGENT, Some(CONTROLLER), &stale),
        "a pairing a disconnect overtook"
    );
    // The attach rule still holds underneath.
    assert!(!may_attach_observed(&agent, AGENT, None, &proven));
    assert!(!may_attach_observed(
        &agent,
        "agt_other",
        Some(CONTROLLER),
        &proven
    ));
    assert!(!may_attach_observed(
        &who(AGENT, Person, Role::Owner),
        AGENT,
        Some(CONTROLLER),
        &proven
    ));
}
