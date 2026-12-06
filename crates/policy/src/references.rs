//! Who may read a running task's references (issue 1029, `docs/spec/RUNNER-REFERENCES.md`, decisions 1, 4 and 5; the
//! architect's ruling 86). Denies by default, and only narrows what the existing read rules already allow.
//!
//! - **Only the run may call** ([`authorize_reference_call`]): an agent that is the task's assignee, with the task
//!   `accepted`. People keep the existing reads.
//! - **The least-trusted reader decides** ([`readable`]): a reference is in scope only if the agent, the task's requester,
//!   its named reviewer and every author of every prompt input could each read it now, under the existing rules
//!   (`can_see_task`, `task_view`, `input_asset_view`, `task_file_view`, and the decisions read rule). A reader who has left
//!   the room is `Role::None` and can read nothing, so what only they could vouch for drops out. The task itself, its thread
//!   and the Brief always pass: every party to a task may read them.
//! - **So does what a read shows** ([`projection`], [`shows_linked_task`]; ruling 86's addendum): the answer is the
//!   narrowest of those readers' projections, so a run's words can't carry a name or a linked task one of them couldn't see.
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

/// Everyone whose reading decides scope and what a read shows: the calling agent, the active task's named reviewer (who
/// reads the run's result), and its requester and every author of every one of its prompt inputs in `others`, each as the
/// room resolves them now. Duplicates do no harm.
#[derive(Clone, Copy, Debug)]
pub struct Readers<'a> {
    pub agent: &'a Caller,
    pub reviewer: &'a Caller,
    pub others: &'a [Caller],
}

impl Readers<'_> {
    fn all(&self) -> impl Iterator<Item = &Caller> {
        [self.agent, self.reviewer]
            .into_iter()
            .chain(self.others.iter())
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

/// What a reference read may show: the narrowest projection across every reader (ruling 86's addendum). The server builds
/// each answer from the agent's existing read and then removes whatever a `false` here withholds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Projection {
    /// Name who wrote a record or changed its status (a decision's authors and status changers), and on a task anyone who
    /// isn't one of its parties: only when every reader may be told those names (`decisions::names_actors` for a decision,
    /// `sees_whole_room` for a task, which is the same rule today).
    pub names_actors: bool,
    /// A task's thread and the reasons people gave in its history: only when every reader's `task_view` has the
    /// conversation.
    pub conversation: bool,
    /// Every submission's work on a task, not only the reader's own: only when every reader's `task_view` gives `All`.
    /// Otherwise a submission shows only if [`readable`] lets every reader read it.
    pub all_artifacts: bool,
}

/// The projection of a read of `task` (a task, a submission or a message), or of a record with no task (a decision, a
/// file, a design reference or the Brief) when `task` is `None`.
pub fn projection(readers: Readers<'_>, task: Option<&Task>) -> Projection {
    match task {
        Some(task) => Projection {
            names_actors: readers.all().all(sees_whole_room),
            conversation: readers
                .all()
                .all(|r| can_see_task(r, task) && task_view(r, task).conversation),
            all_artifacts: readers.all().all(|r| {
                can_see_task(r, task) && task_view(r, task).artifacts == crate::ArtifactView::All
            }),
        },
        None => Projection {
            names_actors: readers
                .all()
                .all(|r| r.role != Role::None && decisions::names_actors(r)),
            conversation: false,
            all_artifacts: false,
        },
    }
}

/// Whether a read may show `linked` as linked to what it reads, such as one of a decision's linked tasks: only when every
/// reader may see that task. Any other linked task is left out, with nothing to say it was there.
pub fn shows_linked_task(readers: Readers<'_>, linked: &Task) -> bool {
    readers.all().all(|r| can_see_task(r, linked))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ArtifactScope, Scopes, TaskScope};
    use std::sync::LazyLock;

    /// The running task's named reviewer: its requester, an owner, who reads everything.
    static REVIEWER: LazyLock<Caller> = LazyLock::new(|| Caller {
        id: "per_Req".into(),
        kind: PrincipalKind::Person,
        role: Role::Owner,
        scopes: Scopes::MEMBER,
    });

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
            reviewer: &REVIEWER,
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
            reviewer: &REVIEWER,
            others: &others,
        };
        let active = running();
        let hidden = task("tsk_9", "per_Other", None, TaskStatus::Completed);
        // The agent alone could read it; the guest can't, so it's out.
        assert!(readable(
            Readers {
                agent: &agent,
                reviewer: &REVIEWER,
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
            reviewer: &REVIEWER,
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
            reviewer: &REVIEWER,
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
            reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
                others: &owner
            },
            &active,
            Target::Message { task: &pred }
        ));
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        assert!(!readable(
            Readers {
                agent: &agent,
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                    reviewer: &REVIEWER,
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
                    reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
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
                reviewer: &REVIEWER,
                others: &outsider_author
            },
            &active,
            Target::Design
        ));
    }

    #[test]
    fn the_named_reviewer_is_a_reader() {
        let active = running();
        let agent = room_agent();
        let requester = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        let hidden = task("tsk_9", "per_Other", None, TaskStatus::Completed);
        // A guest reviewer can't see an unrelated task, so neither the scope nor a read may carry it.
        let guest_reviewer = person("per_Rev", Role::Guest, Scopes::GUEST);
        let readers = Readers {
            agent: &agent,
            reviewer: &guest_reviewer,
            others: &requester,
        };
        assert!(!readable(readers, &active, Target::Task(&hidden)));
        assert!(!projection(readers, None).names_actors);
        // A reviewer who has left reads nothing, so only the task, its thread and the Brief remain.
        let gone = person("per_Rev", Role::None, Scopes::MEMBER);
        let readers = Readers {
            agent: &agent,
            reviewer: &gone,
            others: &requester,
        };
        assert!(!readable(readers, &active, Target::Decision));
        assert!(readable(readers, &active, Target::Own));
        // The same reviewer as an owner changes nothing.
        let readers = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &requester,
        };
        assert!(readable(readers, &active, Target::Task(&hidden)));
    }

    #[test]
    fn m1_a_decision_read_names_actors_only_if_every_reader_may_see_them() {
        let agent = room_agent();
        // The agent sees the whole room, so its own getDecision would name the ADR's authors.
        assert!(decisions::names_actors(&agent));
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        let all_trusted = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &owner,
        };
        assert!(projection(all_trusted, None).names_actors);
        // A guest requester's task: the ADR is still in scope, but its authors and status changers aren't named.
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        let readers = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &guest,
        };
        assert!(readable(readers, &running(), Target::Decision));
        assert_eq!(
            projection(readers, None),
            Projection {
                names_actors: false,
                conversation: false,
                all_artifacts: false
            }
        );
        // Its linked tasks show only where every reader sees them.
        let guests_own = task("tsk_8", "per_Req", None, TaskStatus::Completed);
        let elsewhere = task("tsk_9", "per_Other", None, TaskStatus::Completed);
        assert!(shows_linked_task(readers, &guests_own));
        assert!(!shows_linked_task(readers, &elsewhere));
        assert!(shows_linked_task(all_trusted, &elsewhere));
    }

    #[test]
    fn m1_a_task_read_is_the_narrowest_projection() {
        let agent = room_agent();
        let pred = task(
            "tsk_24",
            "per_Cece",
            Some("agt_cece"),
            TaskStatus::Completed,
        );
        let owner = [person("per_Req", Role::Owner, Scopes::MEMBER)];
        let wide = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &owner,
        };
        assert_eq!(
            projection(wide, Some(&pred)),
            Projection {
                names_actors: true,
                conversation: true,
                all_artifacts: true
            }
        );
        // An author limited to its own conversations and to shared artifacts narrows the read for everyone.
        let narrow = [person(
            "per_Edit",
            Role::Member,
            Scopes {
                conversations: crate::ConversationScope::Own,
                artifacts: ArtifactScope::Shared,
                ..Scopes::MEMBER
            },
        )];
        let readers = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &narrow,
        };
        assert_eq!(
            projection(readers, Some(&pred)),
            Projection {
                names_actors: true,
                conversation: false,
                all_artifacts: false
            }
        );
        // A guest requester sees only its own tasks, so nobody beyond a task's parties is named.
        let guest = [person("per_Req", Role::Guest, Scopes::GUEST)];
        let own = task("tsk_8", "per_Req", None, TaskStatus::Completed);
        let readers = Readers {
            agent: &agent,
            reviewer: &REVIEWER,
            others: &guest,
        };
        assert!(!projection(readers, Some(&own)).names_actors);
    }
}
