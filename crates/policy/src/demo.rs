//! Who may do what with a room's Design and its Demo (issue 979, `docs/spec/DESIGN-DEMO.md` section 5; the architect's
//! decisions accepted by ruling 71 and the owner's answers by ruling 72). Decided from current state. Denies by default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Switch Design ([`may_switch_design`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only |
//! | Publish a draft from a task's commit ([`authorize_publish`]) | The owner or a human admin (people); a Demo grant holder, person or agent, only for a task they're the accepted assignee of; the task's reviewer, as a person, for the submission they review |
//! | Publish from the default branch | The owner or a human admin, people only |
//! | Make current, retire, give or take a grant ([`authorize_manage`]) | The owner or a human admin, people only |
//! | List who holds a Demo grant ([`may_list_grants`]) | The room's own people, as the Revisions are shown: the owner, human admins and members, not through a public claim; never a guest or an agent |
//! | Read the default branch's head, to publish from it ([`authorize_main_head`]) | Who may publish from the default branch: the owner or a human admin, people only |
//! | Set access ([`authorize_access`]) | Back to Room only: the owner or a human admin. Public: in a public room the owner or a human admin, in a private room the owner alone; people only (Q3) |
//! | Read, ask for, check or remove the custom Demo hostname ([`authorize_hostname`]) | The owner alone, as a person whose place holds (section 5's table; G6 decision 1) |
//! | View a gated Demo ([`may_view`]) | The preview rule: a person with a role of their own, not through a public claim, whose place holds |
//! | Be shown a host ([`host_shown`]) | Who may view; anyone while the Demo is public, but a draft's only to who may view (Q2) |
//!
//! A Demo grant authorizes publishing drafts of its holder's own accepted design task, and nothing else: no release,
//! preview, merge, deploy grant or repository access, so nothing outside this module reads it. Agents never make current,
//! change access, grants or hostnames, and never get a ticket. An organization admin's oversight of their agent gives
//! nothing here.
use crate::preview::{PreviewDenial, ViewStanding};
use crate::release::holds_release_authority;
use crate::{authorize_workroom, Caller, PrincipalKind, Role, Verdict, WorkroomAction};

/// The room's Design switch was turned on or off (issue 979, DESIGN-DEMO.md section 9.4). Everyone in the room sees it, as
/// Ship's; which way is in the audit log, and who did it is the event's actor, an ID.
pub const DESIGN_CHANGED: &str = "design.settings_changed";

/// Why a Demo act was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DemoDenial {
    /// `not_a_participant`: no role in the room.
    NotParticipant,
    /// `not_allowed`: anyone else.
    NotAllowed,
}

impl DemoDenial {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            DemoDenial::NotParticipant => "not_a_participant",
            DemoDenial::NotAllowed => "not_allowed",
        }
    }
}

/// Whether the caller may turn the room's Design on or off: the rule for every room setting, people only.
pub fn may_switch_design(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// What a publish is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublishOf {
    /// A design task's commit, as a draft.
    TaskCommit {
        /// The caller holds a Demo grant now.
        grant_holder: bool,
        /// The caller is the task's accepted assignee now.
        accepted_assignee: bool,
        /// The caller is the reviewer of the task's submission that names this commit, while it waits for review.
        reviewer_of_submission: bool,
    },
    /// A commit of the default branch.
    DefaultBranch,
}

/// Whether `caller` may publish. `authority_holds` is whether their owner or admin place still stands, read from their
/// own organization.
pub fn authorize_publish(
    caller: &Caller,
    of: PublishOf,
    authority_holds: bool,
) -> Result<(), DemoDenial> {
    if caller.role == Role::None {
        return Err(DemoDenial::NotParticipant);
    }
    if holds_release_authority(caller.kind, caller.role, authority_holds) {
        return Ok(());
    }
    match of {
        PublishOf::DefaultBranch => Err(DemoDenial::NotAllowed),
        PublishOf::TaskCommit {
            grant_holder,
            accepted_assignee,
            reviewer_of_submission,
        } => {
            // A grant holder, person or agent, for their own accepted task; or the reviewer, as a person.
            let own_task = grant_holder && accepted_assignee;
            let reviewing = reviewer_of_submission && caller.kind == PrincipalKind::Person;
            if own_task || reviewing {
                Ok(())
            } else {
                Err(DemoDenial::NotAllowed)
            }
        }
    }
}

/// Whether `caller` may make a revision current, retire one, or give or take a Demo grant: the owner or a human admin,
/// as people, whose place still stands.
pub fn authorize_manage(caller: &Caller, authority_holds: bool) -> Result<(), DemoDenial> {
    if caller.role == Role::None {
        return Err(DemoDenial::NotParticipant);
    }
    if holds_release_authority(caller.kind, caller.role, authority_holds) {
        Ok(())
    } else {
        Err(DemoDenial::NotAllowed)
    }
}

/// **Whether `caller` may list who holds a Demo grant** (owed by the review of PR 1090; the demo's "Demo grants" list): the
/// room's own people, as the Revisions and the publishing counts are shown, so the owner, human admins and members, as
/// people whose own role is in the room and not through a public claim. Guests and public-claim participants see no
/// revisions and so no grants, and an agent reads `get_demo`, never this: whether it holds a grant is its owner's to see.
/// The list names principals and who gave each grant, IDs only; it grants nothing.
pub fn may_list_grants(caller: &Caller, standing: ViewStanding) -> Result<(), DemoDenial> {
    if caller.role == Role::None {
        return Err(DemoDenial::NotParticipant);
    }
    let insider = caller.kind == PrincipalKind::Person
        && matches!(caller.role, Role::Owner | Role::Admin | Role::Member)
        && !standing.through_public_claim;
    if insider {
        Ok(())
    } else {
        Err(DemoDenial::NotAllowed)
    }
}

/// **Whether `caller` may read the default branch's head** for "Publish from main" (owed by the review of PR 1090): exactly
/// who may publish from the default branch ([`authorize_publish`] with [`PublishOf::DefaultBranch`]), the owner or a human
/// admin as people. The read spends the release App's shared GitHub budget, so nobody who couldn't use the answer is
/// read for.
pub fn authorize_main_head(caller: &Caller, authority_holds: bool) -> Result<(), DemoDenial> {
    authorize_publish(caller, PublishOf::DefaultBranch, authority_holds)
}

/// Whether `caller` may set the Demo's access to `public` (Anyone with the link) or back to Room only, in a room that is
/// public or private now (the owner's answer to Q3). Going public in a private room is the owner's alone.
pub fn authorize_access(
    caller: &Caller,
    to_public: bool,
    room_is_public: bool,
    authority_holds: bool,
) -> Result<(), DemoDenial> {
    authorize_manage(caller, authority_holds)?;
    if to_public && !room_is_public && caller.role != Role::Owner {
        return Err(DemoDenial::NotAllowed);
    }
    Ok(())
}

/// **Who may read, ask for, check or remove the room's custom Demo hostname** (slice G6; DESIGN-DEMO.md section 5's table,
/// "Set access, custom hostname: Owner; admins for room access"): the room's owner alone, as a person whose owner place
/// still holds in their own organization. A human admin may set the Demo Room only, but never maps a name to it, and
/// neither does an agent, whatever role or grant it holds (G6 decision 1). Removing the name only takes down, so it
/// passes no switch; an operator holds a name down by its own suspension, and a room's delete, archive or suspension
/// ends the claim on Podster's own authority, not through this.
pub fn authorize_hostname(caller: &Caller, authority_holds: bool) -> Result<(), DemoDenial> {
    if caller.role == Role::None {
        return Err(DemoDenial::NotParticipant);
    }
    if caller.kind == PrincipalKind::Person && caller.role == Role::Owner && authority_holds {
        Ok(())
    } else {
        Err(DemoDenial::NotAllowed)
    }
}

/// Who may view a gated Demo host: exactly who may view a preview (the plan's 5.7). Not agents, not public-claim
/// participants, not an organization's oversight.
pub fn may_view(caller: &Caller, standing: ViewStanding) -> Result<(), PreviewDenial> {
    crate::preview::may_view(caller, standing)
}

/// Whether a host is named to `caller` in a read: a draft's only to who may view (drafts stay Room only whatever the
/// Demo's access); another revision's, or the main host, to anyone in the room while the Demo is public, and otherwise
/// only to who may view. An agent so never gets a draft's host.
pub fn host_shown(caller: &Caller, standing: ViewStanding, demo_public: bool, draft: bool) -> bool {
    if caller.role == Role::None {
        return false;
    }
    if demo_public && !draft {
        return true;
    }
    may_view(caller, standing).is_ok()
}

/// What the room knows, from its own state, of a Demo host a ticket is asked for (slice G5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DemoAccessFacts {
    /// `DESIGN_DEMOS` is exactly `true` for the deployment.
    pub demos_on: bool,
    /// The host is one of the room's Demo hosts that serves now: its main host while a revision is current, or a served
    /// or approved revision's own host. A retired, failed or uploading revision's host, another room's host, a preview
    /// or production host and an unknown one are all not.
    pub host_is_rooms_demo_host: bool,
    /// An operator suspended the host's label, the room's app or its public surface.
    pub suspended: bool,
}

/// **Who gets a ticket for a Room-only Demo host** (slice G5; DESIGN-DEMO.md section 6, "the preview gate unchanged"):
/// the access route's own rule first, previews on for the deployment, as for any ticket; then Demos on; then the host
/// must be one of the room's serving Demo hosts and not suspended; then [`may_view`], the preview rule. Every refusal but
/// previews off is one answer, `preview_access_refused`, as the preview's are, so the route never says which hosts exist
/// or who may see them. A public Demo's host has no gate, so a ticket for it is still decided this way and is harmless.
pub fn decide_demo_access(
    previews: podster_core::preview::DeploymentPreviews,
    caller: &Caller,
    standing: ViewStanding,
    facts: DemoAccessFacts,
) -> Result<(), crate::preview::PreviewAccessRefusal> {
    use crate::preview::PreviewAccessRefusal;
    if !previews.allows_previews() {
        return Err(PreviewAccessRefusal::PreviewsOff);
    }
    if !facts.demos_on {
        return Err(PreviewAccessRefusal::NoPreview);
    }
    if !facts.host_is_rooms_demo_host {
        return Err(PreviewAccessRefusal::NotThisRoomsPreviewHost);
    }
    if facts.suspended {
        return Err(PreviewAccessRefusal::Suspended);
    }
    may_view(caller, standing).map_err(PreviewAccessRefusal::Viewer)
}
