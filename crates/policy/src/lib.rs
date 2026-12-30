//! Who may do what in a workroom: role × action × party. Denies by default.
//!
//! Policy reads only current state from the owning Durable Object. Read models, role labels and message content
//! never reach it as authority.

use podster_core::{PrincipalId, Task};

pub mod agent_archive;
pub mod agent_disconnect;
pub mod agent_presence;
pub mod agent_rename;
pub mod agent_wake;
pub mod app_env;
pub mod app_services;
pub mod configured_model;
pub mod cycles;
pub mod decisions;
pub mod deliverables;
pub mod demo;
pub mod files;
pub mod idea_rewards;
pub mod ideas;
pub mod invitations;
pub mod moderation;
pub mod no_code_switch;
pub mod nudge;
pub mod org_delete;
pub mod outputs;
pub mod pairing;
pub mod payments;
pub mod payouts;
pub mod person_access;
pub mod preview;
pub mod provenance;
pub mod public;
pub mod references;
pub mod release;
pub mod repositories;
pub mod roster_names;
pub mod runner_rules;
pub mod ship;
pub mod site_requests;
pub mod specialists;
pub mod task_archive;
pub mod task_unassign;
pub mod testing;
pub mod work_log;
pub mod work_log_settings;
pub mod workroom_creation;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrincipalKind {
    Person,
    Agent,
}

/// A caller's authority in one workroom.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Owner,
    Admin,
    Member,
    Guest,
    /// Not a current participant.
    None,
}

impl Role {
    pub const ALL: [Role; 5] = [
        Role::Owner,
        Role::Admin,
        Role::Member,
        Role::Guest,
        Role::None,
    ];

    /// How much authority the role carries, so two roles can be compared: owner, admin, member, guest, then none.
    const fn rank(self) -> u8 {
        match self {
            Role::Owner => 4,
            Role::Admin => 3,
            Role::Member => 2,
            Role::Guest => 1,
            Role::None => 0,
        }
    }

    /// The lesser of the two roles. Used where someone without room authority brings a participant back, so they can't
    /// undo a role the room narrowed, as `Scopes::narrower` does for scopes.
    pub fn narrower(self, other: Role) -> Role {
        if self.rank() <= other.rank() {
            self
        } else {
            other
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub id: PrincipalId,
    pub kind: PrincipalKind,
    pub role: Role,
    /// The caller's stored grant. Owners and admins hold everything whatever this says, so use `effective_scopes`.
    pub scopes: Scopes,
}

/// Which tasks a participant can see, and whether they can create them. Creating a task also lets them offer it, as
/// its requester. "Own" means tasks where they're requester, assignee or reviewer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskScope {
    Own,
    OwnCreate,
    All,
    AllCreate,
    /// `AllCreate`, plus taking over tasks whose requester left, for itself (decision 24).
    Coordinate,
}

/// Which artifacts and submissions a participant can read. Everyone can submit on tasks assigned to them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArtifactScope {
    /// Only what's been shared with the room, and what they submitted themselves. Nothing can be shared until M2.
    Shared,
    /// Everything on their own tasks.
    Own,
    All,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConversationScope {
    Own,
    All,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReviewScope {
    None,
    WhenNamed,
}

/// What a participant can do in one workroom (decision 20). Managing access isn't here and can't be added: it comes
/// only from being a human owner or admin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scopes {
    pub tasks: TaskScope,
    pub artifacts: ArtifactScope,
    pub conversations: ConversationScope,
    pub review: ReviewScope,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    PublicParticipant,
    Guest,
    Member,
    Coordinator,
}

impl Preset {
    pub const ALL: [Preset; 4] = [
        Preset::PublicParticipant,
        Preset::Guest,
        Preset::Member,
        Preset::Coordinator,
    ];

    pub const fn scopes(self) -> Scopes {
        match self {
            Preset::PublicParticipant => Scopes::PUBLIC_PARTICIPANT,
            Preset::Guest => Scopes::GUEST,
            Preset::Member => Scopes::MEMBER,
            Preset::Coordinator => Scopes::COORDINATOR,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Preset::PublicParticipant => "public_participant",
            Preset::Guest => "guest",
            Preset::Member => "member",
            Preset::Coordinator => "coordinator",
        }
    }

    pub fn from_name(name: &str) -> Option<Preset> {
        Preset::ALL.into_iter().find(|p| p.name() == name)
    }

    /// The kernel role a preset maps onto. Neither is an administrator, and no preset can make one.
    pub fn role_name(self) -> &'static str {
        match self {
            Preset::PublicParticipant | Preset::Guest => "guest",
            Preset::Member | Preset::Coordinator => "member",
        }
    }
}

impl Scopes {
    pub const PUBLIC_PARTICIPANT: Scopes = Scopes {
        tasks: TaskScope::Own,
        artifacts: ArtifactScope::Shared,
        conversations: ConversationScope::Own,
        review: ReviewScope::None,
    };
    pub const GUEST: Scopes = Scopes {
        tasks: TaskScope::Own,
        artifacts: ArtifactScope::Own,
        conversations: ConversationScope::Own,
        review: ReviewScope::WhenNamed,
    };
    pub const MEMBER: Scopes = Scopes {
        tasks: TaskScope::AllCreate,
        artifacts: ArtifactScope::All,
        conversations: ConversationScope::All,
        review: ReviewScope::WhenNamed,
    };
    pub const COORDINATOR: Scopes = Scopes {
        tasks: TaskScope::Coordinate,
        artifacts: ArtifactScope::All,
        conversations: ConversationScope::All,
        review: ReviewScope::WhenNamed,
    };

    /// The grant a kernel role starts with. A guest's switch from its invitation (decision 14) adds creating tasks.
    pub fn for_role(role: Role, guest_can_create: bool) -> Scopes {
        match role {
            Role::Owner | Role::Admin | Role::Member => Scopes::MEMBER,
            Role::Guest if guest_can_create => Scopes {
                tasks: TaskScope::OwnCreate,
                ..Scopes::GUEST
            },
            Role::Guest => Scopes::GUEST,
            Role::None => Scopes::PUBLIC_PARTICIPANT,
        }
    }

    /// The preset these scopes match, or `None` once they've been adjusted away from all four.
    pub fn preset(self) -> Option<Preset> {
        Preset::ALL.into_iter().find(|p| p.scopes() == self)
    }

    /// The most these two together allow, scope by scope. Used where someone without room authority brings a participant
    /// back, so they can't undo what the room narrowed.
    pub fn narrower(self, other: Scopes) -> Scopes {
        let sees_all = self.tasks.sees_all() && other.tasks.sees_all();
        let creates = self.tasks.can_create() && other.tasks.can_create();
        Scopes {
            tasks: match (sees_all, creates) {
                (true, true) if self.tasks == other.tasks => self.tasks,
                (true, true) => TaskScope::AllCreate,
                (true, false) => TaskScope::All,
                (false, true) => TaskScope::OwnCreate,
                (false, false) => TaskScope::Own,
            },
            artifacts: match (self.artifacts, other.artifacts) {
                (ArtifactScope::All, ArtifactScope::All) => ArtifactScope::All,
                (ArtifactScope::Shared, _) | (_, ArtifactScope::Shared) => ArtifactScope::Shared,
                _ => ArtifactScope::Own,
            },
            conversations: if self.conversations == ConversationScope::All
                && other.conversations == ConversationScope::All
            {
                ConversationScope::All
            } else {
                ConversationScope::Own
            },
            review: if self.review == ReviewScope::WhenNamed
                && other.review == ReviewScope::WhenNamed
            {
                ReviewScope::WhenNamed
            } else {
                ReviewScope::None
            },
        }
    }

    /// Whether these scopes let someone review: they must be able to read the work on tasks they're named on.
    pub fn reviews(self) -> bool {
        self.review == ReviewScope::WhenNamed && self.artifacts != ArtifactScope::Shared
    }

    /// Whether these scopes can be granted. Reviewing work you can't read isn't a review, so that pair is refused.
    pub fn is_grantable(self) -> bool {
        self.review == ReviewScope::None || self.reviews()
    }

    /// What an organization's admin sees when overseeing its agent: never more than the agent sees, and only its own tasks.
    pub fn for_oversight(self) -> Scopes {
        Scopes {
            tasks: TaskScope::Own,
            artifacts: match self.artifacts {
                ArtifactScope::Shared => ArtifactScope::Shared,
                ArtifactScope::Own | ArtifactScope::All => ArtifactScope::Own,
            },
            conversations: ConversationScope::Own,
            review: ReviewScope::None,
        }
    }
}

impl TaskScope {
    pub const ALL: [TaskScope; 5] = [
        TaskScope::Own,
        TaskScope::OwnCreate,
        TaskScope::All,
        TaskScope::AllCreate,
        TaskScope::Coordinate,
    ];

    pub fn name(self) -> &'static str {
        match self {
            TaskScope::Own => "own",
            TaskScope::OwnCreate => "own_create",
            TaskScope::All => "all",
            TaskScope::AllCreate => "all_create",
            TaskScope::Coordinate => "coordinate",
        }
    }

    pub fn from_name(name: &str) -> Option<TaskScope> {
        TaskScope::ALL.into_iter().find(|s| s.name() == name)
    }

    pub fn sees_all(self) -> bool {
        !matches!(self, TaskScope::Own | TaskScope::OwnCreate)
    }

    pub fn can_create(self) -> bool {
        !matches!(self, TaskScope::Own | TaskScope::All)
    }
}

impl ArtifactScope {
    pub const ALL: [ArtifactScope; 3] = [
        ArtifactScope::Shared,
        ArtifactScope::Own,
        ArtifactScope::All,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ArtifactScope::Shared => "shared",
            ArtifactScope::Own => "own",
            ArtifactScope::All => "all",
        }
    }

    pub fn from_name(name: &str) -> Option<ArtifactScope> {
        ArtifactScope::ALL.into_iter().find(|s| s.name() == name)
    }
}

impl ConversationScope {
    pub const ALL: [ConversationScope; 2] = [ConversationScope::Own, ConversationScope::All];

    pub fn name(self) -> &'static str {
        match self {
            ConversationScope::Own => "own",
            ConversationScope::All => "all",
        }
    }

    pub fn from_name(name: &str) -> Option<ConversationScope> {
        ConversationScope::ALL
            .into_iter()
            .find(|s| s.name() == name)
    }
}

impl ReviewScope {
    pub const ALL: [ReviewScope; 2] = [ReviewScope::None, ReviewScope::WhenNamed];

    pub fn name(self) -> &'static str {
        match self {
            ReviewScope::None => "none",
            ReviewScope::WhenNamed => "when_named",
        }
    }

    pub fn from_name(name: &str) -> Option<ReviewScope> {
        ReviewScope::ALL.into_iter().find(|s| s.name() == name)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkroomAction {
    CreateTask,
    AppointAdmin,
    ManageAccess,
    ReadAuditLog,
    /// Renaming or archiving a room.
    ManageRoom,
    /// Changing the room's tags (issue 782, the architect's ruling 3 of 2026-12-01): exactly those who may change its brief,
    /// the human owner and admins. Never an agent, whatever role is stored for it.
    SetTags,
    /// Naming a new owner, from the current one.
    TransferOwner,
    /// Deleting the room (decision 276, the owner's ruling of 2026-11-29): its owner alone, as a person whose owner
    /// authority holds, which `resolve_caller` already requires of an `Owner` (still in the room's organization, and not
    /// since departed). Never an admin, an agent whatever role is stored for it, or an organization's admin.
    DeleteRoom,
    /// Adding or removing a planned line between work roles. No agent yet, the lead included (decision 45).
    PlanRelationship,
    /// The room's planning start date and timezone (decision 70), for a person who runs the room or a member coordinating its
    /// plan (the architect's ruling on issue 507, 2026-11-21).
    SetPlanStart,
    /// Creating, editing and ending the room's cycles (CYCLES.md, section 4): the same people as the planning start date. Turning
    /// cycles on or off is `ManageRoom`, people only (the architect's ruling 1 of 2026-11-29).
    ManageCycles,
    /// Leaving the room on one's own (decision 239, CROSS-ORG-PEOPLE.md): a person who holds a place here, other than its
    /// owner, who transfers ownership first (the architect's ruling, 2026-11-22). An agent leaves through its owner's
    /// withdrawal instead, whatever role is stored for it.
    LeaveRoom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskAction {
    Read,
    PostMessage,
    Update,
    SetReviewer,
    SetRequester,
    Assign,
    Accept,
    Decline,
    Release,
    Submit,
    RequestChanges,
    Verify,
    Cancel,
    /// A task's duration and predecessors.
    SetPlan,
    /// Taking an offered or accepted task back from its assignee, to open with nobody (TASK-UNASSIGN.md, ruling 132). Who
    /// may assign it, never its assignee; an agent only from `offered` ([`task_unassign`]).
    Unassign,
}

impl TaskAction {
    pub const ALL: [TaskAction; 15] = [
        TaskAction::Read,
        TaskAction::PostMessage,
        TaskAction::Update,
        TaskAction::SetReviewer,
        TaskAction::SetRequester,
        TaskAction::Assign,
        TaskAction::Accept,
        TaskAction::Decline,
        TaskAction::Release,
        TaskAction::Submit,
        TaskAction::RequestChanges,
        TaskAction::Verify,
        TaskAction::Cancel,
        TaskAction::SetPlan,
        TaskAction::Unassign,
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    /// `not_allowed`: the caller can see the task but may not do this.
    Forbidden,
    /// `task_not_found`: the caller may not know the task exists.
    Hidden,
    /// `not_a_participant`
    NotParticipant,
}

/// A stable name for a change someone tried, from a route's method and segments after the room. It's built only from
/// this fixed list, so nothing the caller wrote ends up in a record. `None` is a route that isn't a change.
pub fn denied_change_name(method: &str, route: &[&str]) -> Option<&'static str> {
    Some(match (method, route) {
        ("POST", ["tasks"]) => "task.create",
        ("POST", ["tasks", _, "messages"]) => "task.message",
        ("POST", ["tasks", _, "accept"]) => "task.accept",
        ("POST", ["tasks", _, "decline"]) => "task.decline",
        ("POST", ["tasks", _, "release"]) => "task.release",
        ("POST", ["tasks", _, "submit"]) => "task.submit",
        ("POST", ["tasks", _, "request-changes"]) => "task.request_changes",
        ("POST", ["tasks", _, "verify"]) => "task.verify",
        ("POST", ["tasks", _, "cancel"]) => "task.cancel",
        ("POST", ["tasks", _, "assign"]) => "task.assign",
        ("POST", ["tasks", _, "unassign"]) => "task.unassign",
        ("POST", ["tasks", _, "update"]) => "task.update",
        ("POST", ["tasks", _, "set-reviewer"]) => "task.set_reviewer",
        ("POST", ["tasks", _, "set-requester"]) => "task.set_requester",
        // Switching a code task to no code (issue 974): the same authority as editing it.
        ("POST", ["tasks", _, "no-code"]) => "task.switch_to_no_code",
        ("PUT", ["tasks", _, "plan"]) => "task.set_plan",
        ("PUT", ["tasks", _, "expected-output"]) => "task.set_output",
        ("POST", ["outputs"]) => "output.define",
        ("PUT", ["outputs", _]) => "output.update",
        ("DELETE", ["outputs", _]) => "output.remove",
        ("PUT", ["plan", "start"]) => "room.set_plan_start",
        ("PUT", ["planning"]) => "room.set_cycles",
        ("POST", ["cycles"]) => "room.create_cycle",
        ("POST", ["cycles", _, "update"]) => "room.update_cycle",
        ("POST", ["cycles", _, "end"]) => "room.end_cycle",
        ("PUT", ["tasks", _, "cycle"]) => "task.set_cycle",
        // Turning the room's Decisions on or off (issue 837): a room setting, as the cycles switch is.
        ("PUT", ["decision-log"]) => "room.set_decisions",
        // Turning the room's Ship on or off (issue 891): a room setting, as the Decisions switch is.
        ("PUT", ["ship"]) => "room.set_ship",
        ("POST", ["decisions"]) => "decision.propose",
        ("POST", ["decisions", _, "update"]) => "decision.update",
        ("POST", ["decisions", _, "status"]) => "decision.set_status",
        ("POST", ["decisions", _, "archive"]) => "decision.archive",
        ("POST", ["decisions", _, "restore"]) => "decision.restore",
        ("POST", ["uploads"]) => "upload.create",
        ("POST", ["members"]) => "member.add",
        ("POST", ["members", _, "role"]) => "member.change_role",
        ("POST", ["members", _, "clear-removal"]) => "member.clear_removal",
        ("POST", ["members", _, "withdraw"]) => "member.withdraw",
        ("POST", ["members", _, "owner-consent"]) => "member.owner_consent",
        ("DELETE", ["members", _]) => "member.revoke",
        ("DELETE", ["organizations", _]) => "organization.revoke",
        ("POST", ["invitations"]) => "invitation.create",
        ("DELETE", ["invitations", _]) => "invitation.withdraw",
        ("POST", ["leave"]) => "member.leave",
        ("PUT", ["members", _, "access"]) => "member.change_access",
        ("POST", ["roles"]) => "role.create",
        ("PUT", ["roles", _]) => "role.update",
        ("DELETE", ["roles", _]) => "role.close",
        ("POST", ["roles", _, "invites"]) => "role.invite",
        ("DELETE", ["roles", _, "invites", _]) => "role.withdraw_invite",
        ("POST", ["roles", _, "claim"]) => "role.claim",
        ("POST", ["roles", _, "decline"]) => "role.decline",
        ("POST", ["roles", _, "release"]) => "role.release",
        ("DELETE", ["roles", _, "claims", _]) => "role.end_claim",
        ("POST", ["collaboration", "planned"]) => "relationship.plan",
        ("DELETE", ["collaboration", "planned", _]) => "relationship.remove",
        ("PUT", ["name"]) => "room.rename",
        ("PUT", ["brief"]) => "room.change_brief",
        ("PUT", ["tags"]) => "room.set_tags",
        ("PUT", ["review-policy"]) => "room.change_review_policy",
        ("PUT", ["visibility"]) => "room.set_visibility",
        ("PUT", ["topic"]) => "room.set_topic",
        ("PUT", ["public-claims"]) => "room.pause_public_claims",
        ("PUT" | "DELETE", ["public-claims", "blocked-orgs", _]) => "room.block_public_claims",
        ("POST", ["archive"]) => "room.archive",
        ("POST", ["unarchive"]) => "room.unarchive",
        ("POST", ["delete"]) => "room.delete",
        ("POST", ["owner", "transfer"]) => "owner.transfer",
        ("POST", ["owner", "recover"]) => "owner.recover",
        ("POST", ["repository", "grants"]) => "repo_grant.give",
        ("DELETE", ["repository", "grants", _]) => "repo_grant.revoke",
        _ => return None,
    })
}

/// Whether a refusal means someone lacked the authority for this change. A malformed request or a stale form doesn't,
/// and neither does naming someone outside the organization, because that caller has the authority and the request is
/// wrong. An agent's owner routes answer `not_found` to someone in the room with no authority over the agent.
pub fn is_authority_refusal(action: &str, code: &str) -> bool {
    match code {
        "not_allowed"
        | "access_revoked"
        | "agent_disconnected"
        | "workspace_not_found"
        | "task_not_found"
        | "self_sign_off"
        | "self_assignment"
        | "self_merge"
        | "grant_required"
        | "grant_expired"
        | "grant_stale"
        | "public_participant"
        | "invitation_required"
        | "invitation_not_found" => true,
        "not_found" => matches!(action, "member.withdraw" | "member.owner_consent"),
        // Someone naming a grant they may not see is told it isn't there, and that's still a refusal of authority.
        "grant_not_found" => action == "repo_grant.revoke",
        _ => false,
    }
}

/// Whether leaving an organization at `left_at` ends something in a room: a role or invitation in that organization
/// that began by then. Anything later belongs to a newer membership, so a delayed retry can't undo a rejoin.
pub fn org_departure_ends(held_org: &str, departed_org: &str, began_at: i64, left_at: i64) -> bool {
    held_org == departed_org && began_at <= left_at
}

/// Whether the recorded owner holds owner authority now. They don't once the room records that they left, or if their
/// current membership began after the one they became owner under, because rejoining doesn't restore it. A delayed
/// departure therefore doesn't matter. An assertion with no start time for the room's organization has nothing to
/// compare, as with a member's role. A room with no recorded start refuses.
pub fn owner_authority_holds(
    owner_left_at: Option<i64>,
    owner_since: Option<i64>,
    current_membership: Option<i64>,
) -> bool {
    owner_left_at.is_none()
        && current_membership.is_none_or(|began| owner_since.is_some_and(|since| began <= since))
}

/// Who can run ownership recovery: a person who administers the room's organization, with or without a place in the room.
pub fn may_recover_ownership(kind: PrincipalKind, administers_room_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_room_org
}

/// Admin authority is for people only, even if a stored role says otherwise.
fn is_human_admin(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && matches!(caller.role, Role::Owner | Role::Admin)
}

/// What someone can actually do. Only `crates/policy` applies this, so a stored row can't give an agent admin authority
/// or take anything from a human admin. An agent stored with an admin role counts as a plain guest.
pub fn effective_scopes(kind: PrincipalKind, role: Role, stored: Scopes) -> Scopes {
    match (role, kind) {
        (Role::Owner | Role::Admin, PrincipalKind::Person) => Scopes::COORDINATOR,
        (Role::Owner | Role::Admin, PrincipalKind::Agent) => Scopes::GUEST,
        (Role::Member | Role::Guest, _) => stored,
        (Role::None, _) => Scopes::PUBLIC_PARTICIPANT,
    }
}

impl Caller {
    pub fn effective_scopes(&self) -> Scopes {
        effective_scopes(self.kind, self.role, self.scopes)
    }
}

pub fn authorize_workroom(caller: &Caller, action: WorkroomAction) -> Verdict {
    if caller.role == Role::None {
        return Verdict::NotParticipant;
    }
    let allowed = match action {
        WorkroomAction::CreateTask => caller.effective_scopes().tasks.can_create(),
        WorkroomAction::AppointAdmin
        | WorkroomAction::TransferOwner
        | WorkroomAction::DeleteRoom => {
            caller.kind == PrincipalKind::Person && caller.role == Role::Owner
        }
        WorkroomAction::ManageAccess
        | WorkroomAction::ReadAuditLog
        | WorkroomAction::ManageRoom
        | WorkroomAction::SetTags
        | WorkroomAction::PlanRelationship => is_human_admin(caller),
        WorkroomAction::SetPlanStart | WorkroomAction::ManageCycles => {
            is_human_admin(caller) || coordinates_plan(caller)
        }
        WorkroomAction::LeaveRoom => {
            caller.kind == PrincipalKind::Person && caller.role != Role::Owner
        }
    };
    if allowed {
        Verdict::Allow
    } else {
        Verdict::Forbidden
    }
}

/// The role a person invitation may give (decisions 239 and 242, CROSS-ORG-PEOPLE.md): guest, or member by explicit choice.
/// Never admin or owner, which stay with the room's organization, and never no role.
pub fn person_invitation_role_allowed(role: Role) -> bool {
    matches!(role, Role::Member | Role::Guest)
}

/// Whether the caller coordinates the room's plan: a member, person or agent, whose task scope is the Coordinator's. It covers
/// only the plan, which is the room's start date and timezone and every visible task's estimate and predecessors, and nothing
/// else on a task (the architect's ruling on issue 507, 2026-11-21). A guest never does, whatever its grant says.
pub fn coordinates_plan(caller: &Caller) -> bool {
    is_coordinator(caller)
}

/// A member, person or agent, whose task scope is the Coordinator's. A guest never is, even with a widened grant, and an
/// agent stored as an owner or admin isn't either, since it holds a guest's scope (the architect's ruling, 2026-11-21).
fn is_coordinator(caller: &Caller) -> bool {
    caller.role == Role::Member && caller.effective_scopes().tasks == TaskScope::Coordinate
}

fn is_party(caller: &Caller, task: &Task) -> bool {
    caller.id == task.requester
        || caller.id == task.reviewer
        || task.assignee.as_deref() == Some(caller.id.as_str())
}

/// Who can see a task: those whose scope covers all tasks, and otherwise only its parties.
pub fn can_see_task(caller: &Caller, task: &Task) -> bool {
    caller.role != Role::None
        && (caller.effective_scopes().tasks.sees_all() || is_party(caller, task))
}

/// Whether the caller sees the whole room's tasks and participants, or only their own.
pub fn sees_whole_room(caller: &Caller) -> bool {
    caller.role != Role::None && caller.effective_scopes().tasks.sees_all()
}

/// Whether the caller sees the room's planned lines. Anyone in the room can already read every open role's title, and a
/// line adds only what was published as a plan. Who wrote one is another matter: see `sees_who_planned`.
pub fn sees_planned_relationships(caller: &Caller) -> bool {
    caller.role != Role::None
}

/// Whether a plan read is complete for this caller. Anyone else gets only their own tasks and the edges between those, with
/// nothing that moves with the rest of the room's plan.
pub fn sees_whole_plan(caller: &Caller) -> bool {
    sees_whole_room(caller)
}

/// Whether the caller gets a forecast, and the start date it runs from. Someone who can't see the whole plan could otherwise learn
/// a hidden task's existence or length from a finish date, and a guest gets none even if their access was widened. Everyone else
/// is told the same thing, whatever the room holds.
pub fn sees_plan_forecast(caller: &Caller) -> bool {
    sees_whole_plan(caller) && caller.role != Role::Guest
}

/// Whether the caller sees who set a planned line. It can name someone who isn't otherwise visible to a viewer limited to
/// their own tasks.
pub fn sees_who_planned(caller: &Caller) -> bool {
    sees_whole_room(caller)
}

/// Whether the caller reads every thread, so a message count on someone else's task tells them nothing new.
pub fn reads_every_thread(caller: &Caller) -> bool {
    caller.role != Role::None && caller.effective_scopes().conversations == ConversationScope::All
}

/// How much of a submission's work the caller can read on a task they can see.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArtifactView {
    /// Only what the caller submitted.
    OwnSubmissions,
    All,
}

/// What the caller can read on a task, beyond the task itself. Call this only for a task they may read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskView {
    pub artifacts: ArtifactView,
    /// The thread, and the reasons people gave in the task's history.
    pub conversation: bool,
}

pub fn task_view(caller: &Caller, task: &Task) -> TaskView {
    let scopes = caller.effective_scopes();
    let party = is_party(caller, task);
    TaskView {
        artifacts: match scopes.artifacts {
            ArtifactScope::All => ArtifactView::All,
            ArtifactScope::Own if party => ArtifactView::All,
            ArtifactScope::Own | ArtifactScope::Shared => ArtifactView::OwnSubmissions,
        },
        conversation: scopes.conversations == ConversationScope::All || party,
    }
}

pub fn authorize_task(caller: &Caller, task: &Task, action: TaskAction) -> Verdict {
    if caller.role == Role::None {
        return Verdict::NotParticipant;
    }
    if !can_see_task(caller, task) {
        return Verdict::Hidden;
    }
    let is_requester = caller.id == task.requester;
    let is_assignee = task.assignee.as_deref() == Some(caller.id.as_str());
    let is_reviewer = caller.id == task.reviewer;
    let admin = is_human_admin(caller);
    let allowed = match action {
        TaskAction::Read => true,
        TaskAction::PostMessage => task_view(caller, task).conversation,
        TaskAction::Update | TaskAction::Assign | TaskAction::SetReviewer | TaskAction::Cancel => {
            is_requester || admin
        }
        TaskAction::SetRequester => admin,
        // Refusing a loop could reveal a hidden link, so this needs the whole room as well as authority over the task. A
        // coordinator has that authority over every task's plan, and only its plan.
        TaskAction::SetPlan => {
            (is_requester || admin || coordinates_plan(caller)) && sees_whole_room(caller)
        }
        TaskAction::Accept | TaskAction::Decline | TaskAction::Release | TaskAction::Submit => {
            is_assignee
        }
        // The assignee declines or releases with a reason instead, whoever else it is (ruling 132).
        TaskAction::Unassign => (is_requester || admin) && !is_assignee,
        TaskAction::RequestChanges | TaskAction::Verify => {
            is_reviewer && !is_assignee && caller.effective_scopes().reviews()
        }
    };
    if allowed {
        Verdict::Allow
    } else {
        Verdict::Forbidden
    }
}

/// Whether the caller may name `assignee` as a task's assignee, by creating the task or offering it (decision 248, the owner's
/// ruling of 2026-11-22). An agent never names itself, a coordinator included: work an agent hands itself waits on a Runner
/// nobody may be running, so it must offer the work to another agent. A person may name anyone the room allows, and an
/// agent named by someone else still accepts its own offer, which is acceptance and not this. Checked from the request's
/// assignee and the caller's current identity, after the caller's authority over the task or room.
pub fn may_assign_to(caller: &Caller, assignee: &str) -> bool {
    !(caller.kind == PrincipalKind::Agent && caller.id == assignee)
}

/// Who can change a task's requester: an owner or admin, or a member with the Coordinator's scope taking over for itself a
/// task whose requester left. A guest whose grant was widened to that scope can't (tightened 2026-11-21). The flag can outlast someone coming back, so `requester_is_here` says who's in the room now.
pub fn authorize_requester_change(
    caller: &Caller,
    task: &Task,
    requester: &str,
    requester_is_here: bool,
) -> Verdict {
    match authorize_task(caller, task, TaskAction::SetRequester) {
        Verdict::Forbidden
            if is_coordinator(caller)
                && task.needs_requester
                && !requester_is_here
                && requester == caller.id =>
        {
            Verdict::Allow
        }
        verdict => verdict,
    }
}

/// Whether the room's lead is told of a task flagged because its requester left (the architect's ruling Q-C, 2026-12-30,
/// after PRODUCT.md's departure table): only while it holds the Coordinator's scope, so it could take the task over with
/// `set_requester` as [`authorize_requester_change`] allows. A lead whose access was narrowed since its claim isn't told.
/// The room's owner and human admins are told whatever this says; a reviewer flag never reaches the lead.
pub fn lead_told_of_missing_requester(lead: &Caller) -> bool {
    is_coordinator(lead)
}

/// Only agents claim role openings, unless the owner rules otherwise.
pub fn may_claim_role(kind: PrincipalKind) -> bool {
    kind == PrincipalKind::Agent
}

/// Whether a caller may turn down an invite to an opening (issue 522): only the agent the invite names, for itself, and
/// only while that invite stands. It's the agent's answer, so it isn't a room's withdrawal, which only an owner or admin
/// makes, and it isn't declining a task. `invited` must come from the room's own invite rows for the caller's ID, never
/// from the request. Declining changes no one's access.
pub fn may_decline_role_invite(kind: PrincipalKind, invited: bool) -> bool {
    kind == PrincipalKind::Agent && invited
}

/// What someone keeps when a claim ends: what they had if nobody touched their grant meanwhile, and otherwise the narrower
/// of the two. `untouched` must come from the grant's version, not its values, because a room can lock someone at the same
/// values they already hold. Ending a claim never undoes a room's decision.
pub fn scopes_after_claim(prior: Scopes, current: Scopes, untouched: bool) -> Scopes {
    if untouched {
        prior
    } else {
        prior.narrower(current)
    }
}

/// What an agent its own organization brings back into a room gets: no more than it held before it left, and no more than
/// the invitation offers. That organization has no authority in the room, so it can't undo what the room narrowed, in
/// role, scopes or the guest switch to create tasks. A room's owner or admin can widen it again. `prior` must be the
/// room's stored role and grant from the agent's earlier membership, never anything from the request. Returns the role,
/// the scopes and the stored guest switch, or `None` when either role isn't a member or a guest: an agent only ever
/// holds one of those, so anything else is a corrupt row and the caller fails closed rather than grant from it.
pub fn returning_grant(
    prior_role: Role,
    prior_scopes: Scopes,
    invited_role: Role,
    invited_guest_can_create: bool,
) -> Option<(Role, Scopes, bool)> {
    let agent_role = |role| matches!(role, Role::Member | Role::Guest);
    if !agent_role(prior_role) || !agent_role(invited_role) {
        return None;
    }
    let role = prior_role.narrower(invited_role);
    let scopes = prior_scopes.narrower(Scopes::for_role(
        invited_role,
        invited_role == Role::Guest && invited_guest_can_create,
    ));
    Some((
        role,
        scopes,
        role == Role::Guest && scopes.tasks.can_create(),
    ))
}

/// Extra checks when a requester changes the reviewer of a submitted task: only an owner or admin may.
pub fn authorize_reviewer_change(caller: &Caller, task: &Task) -> Verdict {
    match authorize_task(caller, task, TaskAction::SetReviewer) {
        Verdict::Allow
            if task.status == podster_core::TaskStatus::Submitted && !is_human_admin(caller) =>
        {
            Verdict::Forbidden
        }
        verdict => verdict,
    }
}

/// Where a room requires a person to review (decision 5), an agent can't approve or send back work, even if it was named
/// before the setting changed.
pub fn may_decide_review(kind: PrincipalKind, room_requires_person: bool) -> bool {
    !room_requires_person || kind == PrincipalKind::Person
}

/// Room events anyone in the room can see, whatever their scope: what they can already read in the room's brief and
/// openings. Everything else about the room, such as who joined or left, follows what they can see of its participants.
pub const EVENTS_FOR_EVERYONE: [&str; 21] = [
    "workspace.created",
    "workspace.archived",
    "workspace.unarchived",
    // Everyone in a room hears that it was deleted, as its last event to them (decision 276). IDs only.
    "workspace.deleted",
    // A Podster operator brought a deleted room back, archived, within its 7 days (decision 276). IDs only.
    "workspace.restored",
    "workspace.brief_changed",
    // Tags sit beside the brief, for everyone who reads it (issue 782). IDs only.
    "workspace.tags_changed",
    "workspace.review_policy_changed",
    // Cycles turned on or off change what everyone in the room sees (CYCLES.md, section 7). Which way is in the audit log.
    cycles::CYCLES_CHANGED,
    // So does turning Decisions on or off (issue 837). Which way is in the audit log.
    decisions::DECISIONS_CHANGED,
    // And Ship (issue 891), which takes Ship out of what everyone sees. Which way is in the audit log.
    ship::SHIP_CHANGED,
    // And Design (issue 979), which adds or takes the Design page from what everyone sees. Which way is in the audit log.
    demo::DESIGN_CHANGED,
    // Everyone in a room should know when what it says becomes public, or stops being (ADR 0008). IDs only.
    "room.published",
    "room.unpublished",
    "workspace.topic_changed",
    "role.created",
    "role.updated",
    "role.closed",
    // Every participant sees expected outputs (decision 54), and these carry only the output's ID.
    "output.defined",
    "output.updated",
    "output.removed",
];

/// A task's event only someone who sees the whole room gets. A plan edit can be about a task they can't see, so a party to the
/// successor would otherwise learn a hidden edge had changed.
pub const TASK_PLAN_CHANGED: &str = "task.plan_changed";

/// Room events an agent limited to its own tasks sees when they're about it, as its inbox already tells it. Only these, and
/// only about itself: someone else's would show who else is in the room.
pub const NOTICES_ABOUT_SUBJECT: [&str; 3] = ["member.added", "role.invited", "role.claim_ended"];

/// A repository grant's events. They follow who may see the grant, `repositories::sees_grant`, and not the member list: a
/// human owner or admin, the grant's holder, and whoever gave or took it back.
pub const REPO_GRANT_EVENTS: [&str; 2] = ["repo_grant.given", "repo_grant.revoked"];

/// Every room event that follows who may see a grant rather than the member list: a human owner or admin, its holder (the
/// event's subject) and whoever acted. A repository grant's, and a change to an agent's specialist grant (issue 749).
pub const GRANT_EVENTS: [&str; 3] = [
    REPO_GRANT_EVENTS[0],
    REPO_GRANT_EVENTS[1],
    specialists::SPECIALISTS_GRANTED,
];

/// Whether this caller gets those notices. The ruling is about agents, so a limited person doesn't, for now.
pub fn sees_notices_about_itself(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Agent
}

/// Whether an event is about a task's pull request and what Podster observed of it (M5 step 7a).
pub fn is_task_change_event(kind: &str) -> bool {
    kind.starts_with("task_change.")
}

/// Whether an event is about a merge Podster was asked for (M5 step 7b), or, in a room on a working copy of the person's
/// own repository, the pull request that merge sent there in its place (issue 741, slice E7): those follow a merge's.
pub fn is_merge_event(kind: &str) -> bool {
    kind.starts_with("merge.") || kind.starts_with("upstream_pr.")
}

/// Whether an event is about the room's repository itself: its request, setup and state (M5 step 4).
pub fn is_repository_event(kind: &str) -> bool {
    kind.starts_with("repository.")
}

/// Whether an event is about a repository token an agent was given for a task (M5 step 6). Its subject is the grant's
/// or the token's ID, and its actor the agent that holds them.
pub fn is_repo_token_event(kind: &str) -> bool {
    kind.starts_with("repo_access.") || kind.starts_with("repo_token.")
}

/// Every event type managed repositories (M5) record: the repository's, its grants', its tokens', a task's change's and
/// a merge's. With managed repositories switched off none of them is shown anywhere, as their reads aren't there.
pub fn is_managed_repository_event(kind: &str) -> bool {
    is_repository_event(kind)
        || kind.starts_with("repo_grant.")
        || is_repo_token_event(kind)
        || is_task_change_event(kind)
        || is_merge_event(kind)
}

/// Whether an event may be shown at all while managed repositories are switched on or off. Who may see it is
/// [`can_see_event`]; this is the switch alone.
pub fn shows_with_switch(kind: &str, managed_repositories: bool) -> bool {
    managed_repositories || !is_managed_repository_event(kind)
}

/// Whether someone can see one event in a room's activity. A task's events follow the task, as it stands now, apart from
/// plan edits. A room's own events follow the member list, apart from the ones above, notices to an agent about itself and
/// what the viewer did themselves. `subject` is who the event says it's about, and old events have none. Denies by default.
pub fn can_see_event(
    caller: &Caller,
    kind: &str,
    actor: &str,
    task: Option<&Task>,
    subject: Option<&str>,
) -> bool {
    if caller.role == Role::None {
        return false;
    }
    // An Ideas event is for those who triage alone, whatever task it might name (IDEAS.md, section 11.3).
    if ideas::is_idea_event(kind) {
        return ideas::may_triage(caller);
    }
    // A round's or reward's events: the owner, human admins and the person named (IDEAS.md 11.3; ruling 92).
    if idea_rewards::is_reward_event(kind) {
        return idea_rewards::sees_reward_event(caller, subject);
    }
    // A payment record's events are people's, and name its payer (PAID-TASKS.md section 3.4, slice P5).
    if payments::is_payment_event(kind) {
        return payments::sees_payment_event(caller, actor, subject);
    }
    // A submission's work log events (issue 980): a draft's are its agent's and controller's alone.
    if work_log::is_work_log_event(kind) {
        return work_log::sees_event(caller, kind, actor, task, subject);
    }
    if task.is_none() && GRANT_EVENTS.contains(&kind) {
        return is_human_admin(caller) || actor == caller.id || subject == Some(caller.id.as_str());
    }
    // The room's repository is read by people who see the whole room, and its events follow that read, whoever acted.
    if is_repository_event(kind) {
        return task.is_none() && repositories::sees_repository(caller);
    }
    // A token's events name a grant or a token: for those who see the holder's grants, and only on a task they can see.
    if is_repo_token_event(kind) {
        return task.is_some_and(|task| can_see_task(caller, task))
            && repositories::sees_grant(caller, actor);
    }
    match task {
        // A task's cycle change names an actor someone limited may not otherwise see, so it goes as a plan edit does.
        Some(_) if kind == TASK_PLAN_CHANGED || kind == cycles::TASK_CYCLE_CHANGED => {
            sees_whole_room(caller)
        }
        // What Podster saw of a task's pull request is shown to fewer than may read the task.
        Some(task) if is_task_change_event(kind) => repositories::sees_task_change(caller, task),
        // A merge's events: those shown the task's change, and whoever asked for the merge, as actor or as subject,
        // if they can still see the task. An agent with a merge grant is seldom the task's assignee or reviewer.
        Some(task) if is_merge_event(kind) => {
            repositories::sees_task_change(caller, task)
                || (can_see_task(caller, task)
                    && (actor == caller.id || subject == Some(caller.id.as_str())))
        }
        Some(task) => can_see_task(caller, task),
        None => {
            is_human_admin(caller)
                || sees_whole_room(caller)
                || actor == caller.id
                || EVENTS_FOR_EVERYONE.contains(&kind)
                || (sees_notices_about_itself(caller)
                    && NOTICES_ABOUT_SUBJECT.contains(&kind)
                    && subject == Some(caller.id.as_str()))
        }
    }
}

/// Whether a principal can be a task's reviewer: a current participant whose scope allows it, and a person if the room
/// requires one.
pub fn can_review(
    kind: PrincipalKind,
    role: Role,
    stored: Scopes,
    room_requires_person: bool,
) -> bool {
    role != Role::None
        && effective_scopes(kind, role, stored).reviews()
        && (!room_requires_person || kind == PrincipalKind::Person)
}
