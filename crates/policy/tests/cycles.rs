#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Who may do what with cycles (CYCLES.md, section 4), refusals first: the switch is `ManageRoom`, people only; managing cycles
//! is the planning start's rule; a task's cycle is `SetPlan`; anyone in the room reads; and events follow the switch.

use podster_core::{Task, TaskStatus};
use podster_policy::cycles::*;
use podster_policy::*;
use PrincipalKind::*;

fn task(requester: &str) -> Task {
    Task {
        id: "tsk_1".into(),
        title: "x".into(),
        instructions: "y".into(),
        acceptance_criteria: None,
        requester: requester.into(),
        assignee: Some("asg".into()),
        reviewer: "rev".into(),
        status: TaskStatus::Completed,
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

#[test]
fn nobody_but_a_human_owner_or_admin_turns_cycles_on_or_off() {
    for who in [
        plain("p", Person, Role::Member),
        with("p", Person, Role::Member, Scopes::COORDINATOR),
        plain("p", Person, Role::Guest),
        plain("p", Person, Role::None),
        // An agent never, whatever role is stored for it or whatever it coordinates.
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
        plain("a", Agent, Role::Guest),
    ] {
        assert!(!may_switch_cycles(&who), "{who:?}");
    }
    assert!(may_switch_cycles(&plain("p", Person, Role::Owner)));
    assert!(may_switch_cycles(&plain("p", Person, Role::Admin)));
}

#[test]
fn managing_cycles_is_for_the_owner_human_admins_and_coordinating_members() {
    for who in [
        plain("p", Person, Role::Member),
        plain("p", Person, Role::Guest),
        // A guest widened to the Coordinator's scope still doesn't coordinate.
        with("p", Person, Role::Guest, Scopes::COORDINATOR),
        plain("a", Agent, Role::Member),
        with("a", Agent, Role::Guest, Scopes::COORDINATOR),
        // An agent stored as owner or admin holds a guest's scope.
        plain("a", Agent, Role::Owner),
        plain("a", Agent, Role::Admin),
        with("a", Agent, Role::Admin, Scopes::COORDINATOR),
    ] {
        assert!(!may_manage_cycles(&who), "{who:?}");
        assert_eq!(
            authorize_workroom(&who, WorkroomAction::ManageCycles),
            Verdict::Forbidden,
            "{who:?}"
        );
    }
    assert_eq!(
        authorize_workroom(
            &plain("p", Person, Role::None),
            WorkroomAction::ManageCycles
        ),
        Verdict::NotParticipant
    );
    for who in [
        plain("p", Person, Role::Owner),
        plain("p", Person, Role::Admin),
        with("p", Person, Role::Member, Scopes::COORDINATOR),
        with("a", Agent, Role::Member, Scopes::COORDINATOR),
    ] {
        assert!(may_manage_cycles(&who), "{who:?}");
        // Exactly the planning start's rule.
        assert_eq!(
            authorize_workroom(&who, WorkroomAction::ManageCycles),
            authorize_workroom(&who, WorkroomAction::SetPlanStart),
        );
    }
}

#[test]
fn a_tasks_cycle_follows_set_plan_finished_tasks_included() {
    let t = task("req");
    // Refusals: a party who doesn't see the whole room, an ordinary member on someone else's task, an outsider.
    let guest_requester = plain("req", Agent, Role::Guest);
    assert_eq!(
        authorize_task(&guest_requester, &t, TaskAction::SetPlan),
        Verdict::Forbidden
    );
    assert_eq!(
        authorize_task(
            &plain("other", Person, Role::Member),
            &t,
            TaskAction::SetPlan
        ),
        Verdict::Forbidden
    );
    assert_eq!(
        authorize_task(
            &plain("stranger", Agent, Role::Guest),
            &t,
            TaskAction::SetPlan
        ),
        Verdict::Hidden
    );
    assert_eq!(
        authorize_task(&plain("req", Person, Role::None), &t, TaskAction::SetPlan),
        Verdict::NotParticipant
    );
    // Allowed: the requester who sees the whole room, a human admin, a coordinator.
    for who in [
        plain("req", Agent, Role::Member),
        plain("adm", Person, Role::Admin),
        with("pm", Agent, Role::Member, Scopes::COORDINATOR),
    ] {
        assert_eq!(
            authorize_task(&who, &t, TaskAction::SetPlan),
            Verdict::Allow,
            "{who:?}"
        );
    }
}

#[test]
fn putting_a_new_task_in_a_cycle_needs_set_plan_on_it_as_its_requester() {
    // A guest who may create sees only its own tasks, so it can't put one in a cycle.
    let creating_guest = with("g", Agent, Role::Guest, Scopes::for_role(Role::Guest, true));
    assert_eq!(
        authorize_workroom(&creating_guest, WorkroomAction::CreateTask),
        Verdict::Allow
    );
    assert_eq!(
        authorize_task(&creating_guest, &task("g"), TaskAction::SetPlan),
        Verdict::Forbidden
    );
    let member = plain("m", Agent, Role::Member);
    assert_eq!(
        authorize_task(&member, &task("m"), TaskAction::SetPlan),
        Verdict::Allow
    );
}

#[test]
fn counts_cover_the_whole_room_only_for_those_who_see_it() {
    assert!(!counts_whole_room(&plain("g", Person, Role::Guest)));
    assert!(!counts_whole_room(&plain("a", Agent, Role::Owner)));
    assert!(!counts_whole_room(&plain("x", Person, Role::None)));
    assert!(counts_whole_room(&plain("m", Agent, Role::Member)));
    assert!(counts_whole_room(&plain("o", Person, Role::Owner)));
}

#[test]
fn cycle_events_follow_the_switch_and_the_whole_room_and_the_switch_reaches_everyone() {
    for kind in CYCLE_EVENTS {
        assert!(!shows_with_cycles(kind, false), "{kind}");
        assert!(shows_with_cycles(kind, true), "{kind}");
    }
    assert!(shows_with_cycles(CYCLES_CHANGED, false));
    assert!(shows_with_cycles("task.plan_changed", false));
    assert!(EVENTS_FOR_EVERYONE.contains(&CYCLES_CHANGED));
    let t = task("req");
    let limited = plain("req", Agent, Role::Guest);
    let whole = plain("m", Person, Role::Member);
    // A limited party to the task doesn't see its cycle change, someone who sees the whole room does.
    assert!(!can_see_event(
        &limited,
        TASK_CYCLE_CHANGED,
        "o",
        Some(&t),
        Some("cyc_1")
    ));
    assert!(can_see_event(
        &whole,
        TASK_CYCLE_CHANGED,
        "o",
        Some(&t),
        Some("cyc_1")
    ));
    for kind in [CYCLE_CREATED, CYCLE_UPDATED, CYCLE_ENDED] {
        assert!(
            !can_see_event(&limited, kind, "o", None, Some("cyc_1")),
            "{kind}"
        );
        assert!(
            can_see_event(&whole, kind, "o", None, Some("cyc_1")),
            "{kind}"
        );
    }
    assert!(can_see_event(&limited, CYCLES_CHANGED, "o", None, None));
}

#[test]
fn cycle_changes_are_named_in_the_denial_record() {
    for (method, route, name) in [
        ("PUT", &["planning"][..], "room.set_cycles"),
        ("POST", &["cycles"][..], "room.create_cycle"),
        (
            "POST",
            &["cycles", "cyc_1", "update"][..],
            "room.update_cycle",
        ),
        ("POST", &["cycles", "cyc_1", "end"][..], "room.end_cycle"),
        ("PUT", &["tasks", "tsk_1", "cycle"][..], "task.set_cycle"),
    ] {
        assert_eq!(denied_change_name(method, route), Some(name));
    }
    assert_eq!(denied_change_name("GET", &["cycles"]), None);
    assert_eq!(
        denied_change_name("POST", &["cycles", "cyc_1", "delete"]),
        None
    );
}
