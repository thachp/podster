//! Who may do what with a room's Testing (`docs/spec/TESTING.md`, sections 2, 3 and 7; issue 976, the architect's ruling
//! 71). Denies by default. Decided from the room's current state on every read and write; a work role, a specialist label
//! or an agent's description never grants reporting, and nothing a reporter writes is read here.
//!
//! | Act | Who |
//! | --- | --- |
//! | Turn Testing on or off ([`may_switch_testing`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only |
//! | Read a task's reports ([`may_read_reports`]) | Whoever may read the task now, or a named tester on it |
//! | Report on a task ([`authorize_report`]) | The owner, human admins, and people and agents with the Member or Coordinator preset, on tasks they can read; a guest, person or agent, or a public participant, only where named tester; the assignee, labelled |
//! | Name a task's testers ([`authorize_set_testers`]) | Whoever may set its reviewer: its requester or a human admin |
//! | Be named tester ([`may_be_tester`]) | A current participant |
//! | Name a preview build as the version tested ([`may_name_preview`]) | A person who may view the room's previews; never an agent, which gets no preview ticket |
//! | Link a task to a report ([`may_link`]) | The report's reporter, who may read the task linked |
//! | Erase what a report says ([`may_erase`]) | The reporter, the owner or a human admin, as people |
//! | Upload an evidence file for a report on a task ([`authorize_evidence_upload`]) | Whoever may report on it now |
//! | See an evidence file ([`evidence_file_view`]) | Once a report holds it, whoever may read that report; before, its uploader alone |
//! | Remove an evidence file ([`authorize_evidence_removal`]) | Before a report holds it, its uploader too; once one does, the owner or a human admin, as any file |
//!
//! A named tester reads that task and reports on it, and nothing else: no other task, thread or file.
use crate::files::{authorize_file_removal, FileView};
use crate::{
    authorize_task, authorize_workroom, can_see_task, is_human_admin, Caller, PrincipalKind, Role,
    Task, TaskAction, Verdict, WorkroomAction,
};

/// Testing was turned on or off (section 9.4). Everyone in the room may see it; which way is in the audit log.
pub const TESTING_SETTINGS_CHANGED: &str = "testing.settings_changed";
/// A task's named testers changed. On the task; IDs only.
pub const TASK_TESTERS_CHANGED: &str = "task.testers_changed";
/// A report was filed on a task. Its subject is the report's ID; it reaches the task's requester, assignee and reviewer.
pub const TEST_REPORT_SUBMITTED: &str = "test_report.submitted";
/// A task was linked to a report, as a bug or a follow-up. Its subject is the report's ID.
pub const TEST_REPORT_LINKED: &str = "test_report.linked";
/// What a report says was erased. Its subject is the report's ID.
pub const TEST_REPORT_ERASED: &str = "test_report.erased";
/// The personal-notification kind a requester gets for a new report (section 9.4): stored in their notice list and
/// answered as `kind` by `listNotifications`. Named here with the events, so the API's source names no `test_` string
/// (its takedown guard reads one as a test-only switch).
pub const REPORT_NOTICE: &str = "test_report";

/// Whether an event is one of Testing's own: the switch and every `test_report.*` event. None can change a key of the public
/// discovery index, so none marks it (the 2026-12-12 staging follow-up). `task.testers_changed` is a task event, which
/// marks nothing already.
pub fn is_testing_event(kind: &str) -> bool {
    kind == TESTING_SETTINGS_CHANGED || kind.starts_with("test_report.")
}

/// Whether a `test_report` notification still shows to the caller, each time they read their list: a person who is the
/// task's requester now and may read its reports now. A requester replaced since, an agent, or anyone who can no longer read
/// the task doesn't see it. Reports are never removed short of the room's erasure, so the task standing is enough.
pub fn may_see_report_notice(caller: &Caller, task: &Task, named_tester: bool) -> bool {
    caller.kind == PrincipalKind::Person
        && task.requester == caller.id
        && may_read_reports(caller, task, named_tester)
}

/// Whether the caller may turn the room's Testing on or off: the rule for every room setting, people only.
pub fn may_switch_testing(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether someone may be named tester: a current participant of the room, person or agent.
pub fn may_be_tester(role: Role) -> bool {
    role != Role::None
}

/// Whether the caller may read the task's reports and evidence: whoever may read the task now, or a named tester on it.
/// Anyone else is told the report doesn't exist.
pub fn may_read_reports(caller: &Caller, task: &Task, named_tester: bool) -> bool {
    caller.role != Role::None && (can_see_task(caller, task) || named_tester)
}

/// Whether the caller reports on any task they can read: the owner and human admins, and members, people or agents, whose
/// task scope covers the whole room (the Member and Coordinator presets). An agent stored as an owner or admin holds a guest's
/// scope, so it doesn't.
fn reports_on_any(caller: &Caller) -> bool {
    is_human_admin(caller)
        || (caller.role == Role::Member && caller.effective_scopes().tasks.sees_all())
}

/// Whether the caller may file a report on the task. `Hidden` when they may not read it, as if it didn't exist;
/// `Forbidden` when they may read it but not report. A guest, a public participant and an agent stored as an owner or admin
/// report only where named tester; the assignee always may, and the report says so.
pub fn authorize_report(caller: &Caller, task: &Task, named_tester: bool) -> Verdict {
    if caller.role == Role::None {
        return Verdict::NotParticipant;
    }
    if !may_read_reports(caller, task, named_tester) {
        return Verdict::Hidden;
    }
    let assignee = task.assignee.as_deref() == Some(caller.id.as_str());
    let readable = can_see_task(caller, task);
    if (reports_on_any(caller) && readable) || named_tester || assignee {
        Verdict::Allow
    } else {
        Verdict::Forbidden
    }
}

/// Whether the caller may name the task's testers: whoever may set its reviewer.
pub fn authorize_set_testers(caller: &Caller, task: &Task) -> Verdict {
    authorize_task(caller, task, TaskAction::SetReviewer)
}

/// Whether a report from the caller is "by the assignee": recorded with the report, shown on every view.
pub fn by_assignee(caller: &Caller, task: &Task) -> bool {
    task.assignee.as_deref() == Some(caller.id.as_str())
}

/// Whether the caller may name a preview build as the version they tested: a person who may view the room's previews
/// (`may_view_previews`, the preview plan's 5.7). An agent never may (`version_not_viewable`): it gets no preview ticket.
pub fn may_name_preview(caller: &Caller, may_view_previews: bool) -> bool {
    caller.kind == PrincipalKind::Person && may_view_previews
}

/// Whether the caller may link `linked` to a report: its reporter alone, who may read the task being linked now. That
/// they still read the tested task, and so the report, is [`may_read_reports`], asked first.
pub fn may_link(caller: &Caller, reporter: &str, linked: &Task) -> bool {
    caller.role != Role::None && caller.id == reporter && can_see_task(caller, linked)
}

/// Whether the caller may erase what a report says: its reporter, the room's owner or a human admin, as people.
pub fn may_erase(caller: &Caller, reporter: &str) -> bool {
    caller.kind == PrincipalKind::Person
        && caller.role != Role::None
        && (caller.id == reporter || is_human_admin(caller))
}

/// Whether the caller may upload an evidence file for a report they're about to file on the task (slice T5): exactly who
/// may report on it now, by [`authorize_report`], so the same `Hidden` and `Forbidden` answers. Asked when the upload is
/// made and at the start and end of every attempt.
pub fn authorize_evidence_upload(caller: &Caller, task: &Task, named_tester: bool) -> Verdict {
    authorize_report(caller, task, named_tester)
}

/// What [`evidence_file_view`] needs about an evidence file and the caller.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EvidenceFacts<'a> {
    /// Who uploaded it.
    pub uploaded_by: &'a str,
    /// Whether a report holds it yet.
    pub bound: bool,
    /// Whether the caller is a named tester on the report's task now.
    pub named_tester: bool,
    /// The caller reads as an organization admin's oversight of its own agent (decision 7), not as themselves.
    pub oversight: bool,
}

/// How much of a report's evidence file the caller gets (slice T5). Once a report holds it, whoever may read that report
/// now ([`may_read_reports`]); an organization admin's oversight only where it already sees the task, never through a
/// tester row, and the route narrows that to name and status. Before a report holds it, only its uploader, while they may
/// still read the task's reports. Nobody else, an owner or admin who can't read the task included.
pub fn evidence_file_view(caller: &Caller, task: &Task, facts: EvidenceFacts<'_>) -> FileView {
    if caller.role == Role::None {
        return FileView::Hidden;
    }
    let reads = if facts.oversight {
        can_see_task(caller, task)
    } else {
        may_read_reports(caller, task, facts.named_tester)
    };
    let sees = reads && (facts.bound || (!facts.oversight && caller.id == facts.uploaded_by));
    if sees {
        FileView::Full
    } else {
        FileView::Hidden
    }
}

/// Who may remove an evidence file (the security review of PR 1345). Before a report holds it, its uploader may, as well as
/// anyone `authorize_file_removal` allows who can see it, so an unfiled upload never holds the room's space for want of
/// someone able to remove it. Once a report holds it, it's the room's record: only the owner or a human admin, as for any
/// file. `view` is the caller's current [`evidence_file_view`]; a file they can't see answers as if it didn't exist.
pub fn authorize_evidence_removal(
    caller: &Caller,
    view: FileView,
    uploaded_by: &str,
    bound: bool,
) -> Verdict {
    if caller.role != Role::None && view != FileView::Hidden && !bound && caller.id == uploaded_by {
        return Verdict::Allow;
    }
    authorize_file_removal(caller, view)
}
