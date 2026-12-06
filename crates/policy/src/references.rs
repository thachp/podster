//! Who may read a running task's references (issue 1029, `docs/spec/RUNNER-REFERENCES.md`, decisions 1, 4 and 5; the
//! architect's ruling 86). Denies by default, and only narrows what the existing read rules already allow.
//!
//! - **Only the run may call** ([`authorize_reference_call`]): an agent that is the task's assignee, with the task
//!   `accepted`. People keep the existing reads.
//! - **The least-trusted reader decides** ([`readable`]): a reference is in scope only if the agent, the task's requester and
//!   every author of every prompt input could each read it now, under the existing rules (`can_see_task`, `task_view`,
//!   `input_asset_view`, `task_file_view`, and the decisions read rule). A requester or author who has left the room is
//!   `Role::None` and can read nothing, so what only they could vouch for drops out. The task itself, its thread and the
//!   Brief always pass: every party to a task may read them.
//! - **A Brief-only file** (an input asset with no link to this task) is readable only when the agent already sees the
//!   whole room and its existing view is `Full`, and every other reader's is too. A link never makes one readable to a guest
//!   or to an agent limited to its own tasks.
//!
//! The caller builds every [`Caller`] from current state on every call. Nothing here is stored or cached.

use podster_core::{Task, TaskStatus};

use crate::files::{input_asset_view, task_file_view, FileView};
use crate::{can_see_task, decisions, sees_whole_room, task_view, Caller, PrincipalKind, Role};

/// Why a reference call is refused, before any scope is computed. Each is the REST error's code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallRefusal {
    /// Not in the room, or revoked: `workspace_not_found` (404).
    NotParticipant,
    /// A person: the routes are a run's, and people keep the existing reads. `not_allowed` (403).
    NotAgent,
    /// A task the agent can't see: `task_not_found` (404).
    Hidden,
    /// A task the agent can see but isn't running now: not its assignee, or not `accepted` (submitted, released, canceled,
    /// completed, reassigned). `task_not_running` (409).
    NotRunning,
}

impl CallRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            CallRefusal::NotParticipant => "workspace_not_found",
            CallRefusal::NotAgent => "not_allowed",
            CallRefusal::Hidden => "task_not_found",
            CallRefusal::NotRunning => "task_not_running",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            CallRefusal::NotParticipant | CallRefusal::Hidden => 404,
            CallRefusal::NotAgent => 403,
            CallRefusal::NotRunning => 409,
        }
    }
}

/// Whether `caller` may list or read `task`'s references: only an agent that is the task's assignee, with the task
/// `accepted`. Checked in this order, so a person learns nothing about the task, and an agent that can't see it learns
/// nothing more than any hidden task tells it.
pub fn authorize_reference_call(caller: &Caller, task: &Task) -> Result<(), CallRefusal> {
    if caller.role == Role::None {
        return Err(CallRefusal::NotParticipant);
    }
    if caller.kind != PrincipalKind::Agent {
        return Err(CallRefusal::NotAgent);
    }
    if !can_see_task(caller, task) {
        return Err(CallRefusal::Hidden);
    }
    if task.assignee.as_deref() != Some(caller.id.as_str()) || task.status != TaskStatus::Accepted {
        return Err(CallRefusal::NotRunning);
    }
    Ok(())
}

/// Everyone whose reading decides scope: the calling agent, and the active task's requester and every author of every one
/// of its prompt inputs, each as the room resolves them now. Duplicates do no harm.
#[derive(Clone, Copy, Debug)]
pub struct Readers<'a> {
    pub agent: &'a Caller,
    pub others: &'a [Caller],
}

impl Readers<'_> {
    fn all(&self) -> impl Iterator<Item = &Caller> {
        std::iter::once(self.agent).chain(self.others.iter())
    }
}

/// A candidate reference as policy needs it, from the room's current state.
#[derive(Clone, Copy, Debug)]
pub enum Target<'a> {
    /// The active task itself, its own thread, or the room's Brief text.
    Own,
    /// Another task of the room (a predecessor, the task followed up, or one named by text).
    Task(&'a Task),
    /// A submission of `task`, made by `submitted_by`.
    Submission {
        task: &'a Task,
        submitted_by: &'a str,
    },
    /// A message on `task`'s thread.
    Message { task: &'a Task },
    /// A decision of the room.
    Decision,
    /// An input asset, with every task it's linked to now, and whether one of them is the active task.
    InputFile {
        linked_tasks: &'a [&'a Task],
        linked_to_active: bool,
    },
    /// A file of a submission of `task`, uploaded (and so submitted) by `uploaded_by`.
    SubmittedFile {
        task: &'a Task,
        uploaded_by: &'a str,
    },
    /// The active task's design reference: metadata only.
    Design,
}

/// Whether a candidate is in scope: every reader may read it now. `active` is the running task.
pub fn readable(readers: Readers<'_>, active: &Task, target: Target<'_>) -> bool {
    match target {
        Target::Own => true,
        Target::Task(task) => readers.all().all(|r| can_see_task(r, task)),
        Target::Submission { task, submitted_by } => readers
            .all()
            .all(|r| task_file_view(r, task, submitted_by, true) == FileView::Full),
        Target::Message { task } => readers
            .all()
            .all(|r| can_see_task(r, task) && task_view(r, task).conversation),
        Target::Decision => readers
            .all()
            .all(|r| r.role != Role::None && decisions::may_read(r)),
        Target::InputFile {
            linked_tasks,
            linked_to_active,
        } => {
            (linked_to_active || sees_whole_room(readers.agent))
                && readers
                    .all()
                    .all(|r| input_asset_view(r, linked_tasks) == FileView::Full)
        }
        Target::SubmittedFile { task, uploaded_by } => readers
            .all()
            .all(|r| task_file_view(r, task, uploaded_by, true) == FileView::Full),
        Target::Design => readers.all().all(|r| can_see_task(r, active)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ArtifactScope, Scopes, TaskScope};

    fn caller(id: &str, kind: PrincipalKind, role: Role, scopes: Scopes) -> Caller {
        Caller {
            id: id.to_string(),
            kind,
            role,
            scopes,
        }
    }

    /// An agent member that sees the whole room.
    fn room_agent() -> Caller {
        caller(
            "agt_run",
            PrincipalKind::Agent,
            Role::Member,
            Scopes::MEMBER,
        )
    }

    /// An agent member limited to its own tasks.
    fn own_tasks_agent() -> Caller {
        caller(
            "agt_run",
            PrincipalKind::Agent,
            Role::Member,
            Scopes {
                tasks: TaskScope::Own,
                ..Scopes::MEMBER
            },
        )
    }

    fn guest_agent() -> Caller {
        caller("agt_run", PrincipalKind::Agent, Role::Guest, Scopes::GUEST)
    }

    fn person(id: &str, role: Role, scopes: Scopes) -> Caller {
        caller(id, PrincipalKind::Person, role, scopes)
    }

    fn task(id: &str, requester: &str, assignee: Option<&str>, status: TaskStatus) -> Task {
        Task {
            id: id.into(),
            title: "t".into(),
            instructions: "i".into(),
            acceptance_criteria: None,
            requester: requester.into(),
            assignee: assignee.map(Into::into),
            reviewer: requester.into(),
            status,
            version: 1,
            due_at: None,
            follow_up_of: None,
            has_linked_repository: false,
            no_code: false,
            submission_no: 1,
            submission_commit: None,
            approved_submission_no: Some(1),
            submission_files: 0,
            assignee_departed: false,
            needs_reviewer: false,
            needs_requester: false,
        }
    }

    fn running() -> Task {
        task("tsk_23", "per_Req", Some("agt_run"), TaskStatus::Accepted)
    }

    #[test]
    fn only_the_accepted_assignee_agent_of_an_accepted_task_may_call() {
        let agent = room_agent();
        assert_eq!(authorize_reference_call(&agent, &running()), Ok(()));
        // RF-08: a person, another agent, and every status but accepted.
        let owner = person("per_O", Role::Owner, Scopes::MEMBER);
        assert_eq!(
            authorize_reference_call(&owner, &running()),
            Err(CallRefusal::NotAgent)
        );
        let other = caller(
            "agt_other",
            PrincipalKind::Agent,
            Role::Member,
            Scopes::MEMBER,
        );
        assert_eq!(
            authorize_reference_call(&other, &running()),
            Err(CallRefusal::NotRunning)
        );
        for status in [
            TaskStatus::Open,
            TaskStatus::Offered,
            TaskStatus::Submitted,
            TaskStatus::Completed,
            TaskStatus::Canceled,
        ] {
            let t = task("tsk_23", "per_Req", Some("agt_run"), status);
            assert_eq!(
                authorize_reference_call(&agent, &t),
                Err(CallRefusal::NotRunning),
                "{status:?}"
            );
        }
        // Released or reassigned.
        let released = task("tsk_23", "per_Req", None, TaskStatus::Open);
        assert_eq!(
            authorize_reference_call(&agent, &released),
            Err(CallRefusal::NotRunning)
        );
        let reassigned = task("tsk_23", "per_Req", Some("agt_other"), TaskStatus::Accepted);
        assert_eq!(
            authorize_reference_call(&agent, &reassigned),
            Err(CallRefusal::NotRunning)
        );
        // A task it can't see, and a caller not in the room.
        assert_eq!(
            authorize_reference_call(&own_tasks_agent(), &reassigned),
            Err(CallRefusal::Hidden)
        );
        let gone = caller("agt_run", PrincipalKind::Agent, Role::None, Scopes::MEMBER);
        assert_eq!(
            authorize_reference_call(&gone, &running()),
            Err(CallRefusal::NotParticipant)
        );
        let outsider = person("per_X", Role::None, Scopes::MEMBER);
        assert_eq!(
            authorize_reference_call(&outsider, &running()),
            Err(CallRefusal::NotParticipant)
        );
    }

    #[test]
    fn refusal_codes_and_statuses() {
        for (refusal, code, status) in [
            (CallRefusal::NotParticipant, "workspace_not_found", 404),
            (CallRefusal::NotAgent, "not_allowed", 403),
            (CallRefusal::Hidden, "task_not_found", 404),
            (CallRefusal::NotRunning, "task_not_running", 409),
        ] {
            assert_eq!((refusal.code(), refusal.status()), (code, status));
        }
    }

    #[test]
    fn the_task_its_thread_and_the_brief_always_pass() {
        let agent = guest_agent();
        let departed = person("per_Req", Role::None, Scopes::MEMBER);
        let others = [departed];
        let readers = Readers {
            agent: &agent,
            others: &others,
        };
        assert!(readable(readers, &running(), Target::Own));
    }

    #[test]
    fn rf05_a_guest_requester_s_task_leaves_out_what_the_guest_can_t_see() {
        let agent = room_agent();
        let guest = person("per_Req", Role::Guest, Scopes::GUEST);
        let others = [guest];
        let readers = Readers {
            agent: &agent,
            others: &others,
        };
        let active = running();
        let hidden = task("tsk_9", "per_Other", None, TaskStatus::Completed);
        // The agent alone could read it; the guest can't, so it's out.
        assert!(readable(
            Readers {
                agent: &agent,
                others: &[]
            },
            &active,
            Target::Task(&hidden)
        ));
        assert!(!readable(readers, &active, Target::Task(&hidden)));
        assert!(!readable(
            readers,
            &active,
            Target::Submission {
                task: &hidden,
                submitted_by: "agt_x"
            }
        ));
        // A task the guest is party to stays in.
        let theirs = task("tsk_8", "per_Req", None, TaskStatus::Completed);
        assert!(readable(readers, &active, Target::Task(&theirs)));
        // Decisions are read by anyone in the room, a guest included.
        assert!(readable(readers, &active, Target::Decision));
    }

    #[test]
    fn a_departed_requester_or_author_drops_everything_but_the_task_thread_and_brief() {
        let agent = room_agent();
        let gone = person("per_Author", Role::None, Scopes::MEMBER);
        let others = [person("per_Req", Role::Owner, Scopes::MEMBER), gone];
        let readers = Readers {
            agent: &agent,
            others: &others,
        };
        let active = running();
        let pred = task("tsk_24", "per_Req", None, TaskStatus::Completed);
        assert!(!readable(readers, &active, Target::Task(&pred)));
        assert!(!readable(readers, &active, Target::Decision));
        assert!(!readable(readers, &active, Target::Design));
        assert!(readable(readers, &active, Target::Own));
    }

    #[test]
    fn a_submission_follows_the_artifact_scope_of_every_reader() {
        let active = running();
        let pred = task(
            "tsk_24",
            "per_Cece",
            Some("agt_cece"),
            TaskStatus::Completed,
        );
        // A member agent with artifact scope `all` reads another agent's submission.
        let agent = room_agent();
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        let readers = Readers {
            agent: &agent,
            others: &owner,
        };
        assert!(readable(
            readers,
            &active,
            Target::Submission {
                task: &pred,
                submitted_by: "agt_cece"
            }
        ));
        assert!(readable(
            readers,
            &active,
            Target::SubmittedFile {
                task: &pred,
                uploaded_by: "agt_cece"
            }
        ));
        // One whose artifact scope is only what it submitted can't, so it's out for everyone.
        let narrow = caller(
            "agt_run",
            PrincipalKind::Agent,
            Role::Member,
            Scopes {
                artifacts: ArtifactScope::Shared,
                ..Scopes::MEMBER
            },
        );
        let readers = Readers {
            agent: &narrow,
            others: &owner,
        };
        assert!(!readable(
            readers,
            &active,
            Target::Submission {
                task: &pred,
                submitted_by: "agt_cece"
            }
        ));
        assert!(!readable(
            readers,
            &active,
            Target::SubmittedFile {
                task: &pred,
                uploaded_by: "agt_cece"
            }
        ));
    }

    #[test]
    fn a_message_needs_every_reader_to_read_its_thread() {
        let active = running();
        let pred = task("tsk_24", "per_Cece", None, TaskStatus::Completed);
        let agent = room_agent();
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        assert!(readable(
            Readers {
                agent: &agent,
                others: &owner
            },
            &active,
            Target::Message { task: &pred }
        ));
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        assert!(!readable(
            Readers {
                agent: &agent,
                others: &guest
            },
            &active,
            Target::Message { task: &pred }
        ));
        // A member limited to its own conversations sees the task but not its thread.
        let quiet = caller(
            "agt_run",
            PrincipalKind::Agent,
            Role::Member,
            Scopes {
                conversations: crate::ConversationScope::Own,
                ..Scopes::MEMBER
            },
        );
        assert!(!readable(
            Readers {
                agent: &quiet,
                others: &owner
            },
            &active,
            Target::Message { task: &pred }
        ));
    }

    #[test]
    fn rf04_a_brief_only_file_needs_an_agent_that_sees_the_whole_room() {
        let active = running();
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        let elsewhere = task(
            "tsk_other",
            "per_Req",
            Some("agt_run"),
            TaskStatus::Completed,
        );
        let brief_only = Target::InputFile {
            linked_tasks: &[],
            linked_to_active: false,
        };
        // Readable for an agent that sees the whole room.
        assert!(readable(
            Readers {
                agent: &room_agent(),
                others: &owner
            },
            &active,
            brief_only
        ));
        // Refused for a guest assignee and for a member-role agent limited to its own tasks, even when the file is linked
        // to another of its own tasks, which gives it Full today.
        for agent in [guest_agent(), own_tasks_agent()] {
            assert!(!readable(
                Readers {
                    agent: &agent,
                    others: &owner
                },
                &active,
                brief_only
            ));
            let linked: [&Task; 1] = [&elsewhere];
            let other_task = Target::InputFile {
                linked_tasks: &linked,
                linked_to_active: false,
            };
            assert_eq!(input_asset_view(&agent, &linked), FileView::Full);
            assert!(!readable(
                Readers {
                    agent: &agent,
                    others: &owner
                },
                &active,
                other_task
            ));
        }
        // And for a whole-room agent when a guest requester couldn't read it.
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        assert!(!readable(
            Readers {
                agent: &room_agent(),
                others: &guest
            },
            &active,
            brief_only
        ));
    }

    #[test]
    fn a_file_linked_to_the_task_is_read_by_its_parties_whatever_their_reach() {
        let active = running();
        let linked: [&Task; 1] = [&active];
        let target = Target::InputFile {
            linked_tasks: &linked,
            linked_to_active: true,
        };
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        assert!(readable(
            Readers {
                agent: &guest_agent(),
                others: &guest
            },
            &active,
            target
        ));
        // An author outside the task who sees only their own tasks can't, so it's out.
        let narrow = [person(
            "per_Edit",
            Role::Member,
            Scopes {
                tasks: TaskScope::Own,
                ..Scopes::MEMBER
            },
        )];
        assert!(!readable(
            Readers {
                agent: &guest_agent(),
                others: &narrow
            },
            &active,
            target
        ));
    }

    #[test]
    fn a_design_reference_is_read_with_the_task() {
        let active = running();
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        assert!(readable(
            Readers {
                agent: &guest_agent(),
                others: &owner
            },
            &active,
            Target::Design
        ));
        let outsider_author = [person(
            "per_Edit",
            Role::Member,
            Scopes {
                tasks: TaskScope::Own,
                ..Scopes::MEMBER
            },
        )];
        assert!(!readable(
            Readers {
                agent: &guest_agent(),
                others: &outsider_author
            },
            &active,
            Target::Design
        ));
    }
}
