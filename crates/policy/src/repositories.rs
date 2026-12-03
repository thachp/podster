//! Who may grant, use and see a room's repository (ADR 0009, which is proposed; decisions 18 and 186). Denies by default.
//!
//! What a grant, a token request or a merge must satisfy beyond who is asking is `podster_core::repo_grants`,
//! `repo_access` and `repo_merge`. Nothing here takes an organization, an installation, a repository or a pull request
//! from a caller.
//!
//! | Action | Who |
//! | --- | --- |
//! | Ask for the room's repository, or retry its setup | A person who is the room's owner or a room admin, whose authority holds, and whom the deployment's list of requesters allows, if it has one. Never an agent (AC-10) |
//! | Give a `push` or `merge` grant | The same: a person who is the room's owner or a room admin, whose authority holds. Never an agent, whatever role is stored for it, and nobody without that room role (AC-10, AC-11) |
//! | Take a grant back | The room's owner or a room admin, as a person; a person who administers the room's organization, so a grant can be pulled when the owner has left; and the grant's holder, for their own. Nobody else, and an agent never takes back another's |
//! | Receive a grant | A current participant, person or agent, who isn't there through a public claim |
//! | Ask for a repository token | The agent the task is assigned to, not there through a public claim, with a `push` grant that counts |
//! | Ask for a merge | A person or agent who can see the task, isn't there through a public claim, holds a `merge` grant that counts (or is the room's owner, who needs none: [`merges_without_grant`], the owner's decision of 2026-12-03), and isn't controlled by the person who controls the submitter; and the commit's approving review came from someone the submitter's person doesn't control ([`independent_review`]). Or the person who controls the submitting agent and approved its reviewed commit themselves, with the same grant: a self-reviewed merge ([`self_reviewed_merge`]), in a private room (decision 186 as amended 2026-11-20), or in a public room by its owner alone, never an admin, whose request acknowledges that the repository is public (revised 2026-11-27; without it `public_repository_unacknowledged`). Never an agent for its own controller's work |
//! | Switch the room's "Merge when approved" | The room's owner, as a person, alone ([`authorize_merge_setting`], 2026-12-03). Never an admin or an agent |
//! | See the room's repository and its state | A person who sees the whole room |
//! | See the room's setup facts (issue 523; narrowed 2026-11-22): its organization, and its linked repository's full name and numeric ID | An agent that could receive a grant here, a current participant not there through a public claim, and only what it could already see ([`setup_view`]): the organization when the room is its own organization's or it sees the whole room's member rows; the repository only while it holds a live `push` grant on it |
//! | See who holds grants | A human owner or admin, and each participant their own |
//! | See a task's change and merge state | Whoever can see the task |
//!
//! A grant counts only while it's live and its giver is still a person who is the room's owner or a room admin, with
//! their authority holding: see [`holds_repository_delegation`] and `repo_grants::check_grant`. The owner's decision of
//! 2026-11-11 ("Owner and admins") replaced the earlier rule that only the room's owner held the delegation.
//! Reviewing a task carries no grant, and neither does a role, a work-role title, an A2A message or a public claim
//! (AC-17, AC-24).
//!
//! **Order.** A route runs the function here before the decision in `podster_core`. These answer `task_not_found` to a
//! caller who can't see the task. The core decisions answer `task_not_linked` and `repo_not_ready` before they look at
//! a grant, so run alone they'd tell such a caller something about the task.

use podster_core::provisioning::RepositoryRequesters;
use podster_core::repo_grants::{check_grant, Grant, GrantRefusal, GrantUse};
use podster_core::repo_merge::{
    same_controller, self_review_standing, Actor, MergeRefusal, SelfReview, SelfReviewStanding,
};
use podster_core::repositories::GrantAction;
use podster_core::Task;

use crate::{can_see_task, is_human_admin, sees_whole_room, Caller, PrincipalKind, Role};

/// Why a repository action was refused on who was asking.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepoDenial {
    /// `not_a_participant`
    NotParticipant,
    /// `task_not_found`: the caller may not know the task exists.
    Hidden,
    /// `not_allowed`
    NotAllowed,
    /// `grantee_not_participant`: a grant can't be given to someone who isn't in the room.
    GranteeNotParticipant,
    /// `grantee_public`: a grant can't be given to someone in the room through a public claim. No spec says they can
    /// hold one, so it's refused until one does. The giver has the authority, and named the wrong grantee.
    GranteePublic,
    /// `public_participant`: the caller is in the room through a public claim, and uses no grant, even one given before
    /// that was so.
    PublicParticipant,
    /// `repository_requests_closed`: this deployment lets only the people it names ask for a room's repository, and
    /// the caller, who otherwise could, isn't one. It says nothing of who is.
    RequestsClosed,
    /// `self_merge`: nobody merges work that the person controlling them also controls the submitter of.
    SelfMerge,
    /// `public_repository_unacknowledged`: the public room's owner, whose self-reviewed merge would be allowed, didn't
    /// acknowledge that the repository is public and nobody else reviewed the work (decision 186 as revised 2026-11-27).
    PublicUnacknowledged,
    /// `self_review`: the commit's approving review came from someone the submitter's own person controls, or from
    /// someone whose controlling person the room didn't record. It needs an independent review before it's merged.
    SelfReview,
    /// `self_review` as well, for an approval recorded before the room kept who gave it: the review may well have been
    /// independent, and nothing says so, so the commit needs to be reviewed again before it's merged. Its own variant so
    /// the answer can say that rather than ask for someone else.
    ReviewUnrecorded,
    /// `self_review` as well, for a review by an agent whose credential named no linking person: who controls the
    /// reviewer isn't known, so the review can't be shown independent. Its own variant so the answer says that.
    ReviewerUnknown,
    /// `grant_required`, `grant_expired` or `grant_stale`
    Grant(GrantRefusal),
    /// `no_code_task`: the task's creator marked it no code (the owner's ruling of 2026-12-03), so nobody merges it, with
    /// a grant or without. Said to anyone who may see the task, who can read the mark on it anyway, and before who they
    /// are or what they hold is weighed, since nothing about them could change it.
    NoCodeTask,
    /// `upstream_link_unverified`: linking an existing repository (issue 741) needs the gateway's own read of both IDs
    /// in the signed assertion, and this call's assertion has none, or names other IDs than its body (the architect's
    /// ruling of 2026-12-01 on PR 776). The dashboard's passthrough never adds the claim, so it can't link anything.
    UpstreamLinkUnverified,
}

impl RepoDenial {
    /// The same refusal as a merge records it when the job's recheck finds the requester's authority gone, with the code
    /// the request itself would have answered.
    pub fn as_merge_refusal(self) -> MergeRefusal {
        match self {
            RepoDenial::NotParticipant => MergeRefusal::AccessRevoked,
            RepoDenial::Hidden => MergeRefusal::TaskHidden,
            RepoDenial::PublicParticipant => MergeRefusal::PublicParticipant,
            RepoDenial::SelfMerge => MergeRefusal::SelfMerge,
            RepoDenial::PublicUnacknowledged => MergeRefusal::PublicUnacknowledged,
            RepoDenial::SelfReview | RepoDenial::ReviewUnrecorded | RepoDenial::ReviewerUnknown => {
                MergeRefusal::SelfReview
            }
            RepoDenial::Grant(refusal) => MergeRefusal::Grant(refusal),
            RepoDenial::NoCodeTask => MergeRefusal::NoCodeTask,
            // Refusals of a grant or of asking for the repository, and an outside person's use of one.
            RepoDenial::NotAllowed
            | RepoDenial::GranteeNotParticipant
            | RepoDenial::GranteePublic
            | RepoDenial::RequestsClosed
            | RepoDenial::UpstreamLinkUnverified => MergeRefusal::NotAllowed,
        }
    }

    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RepoDenial::NotParticipant => "not_a_participant",
            RepoDenial::Hidden => "task_not_found",
            RepoDenial::NotAllowed => "not_allowed",
            RepoDenial::GranteeNotParticipant => "grantee_not_participant",
            RepoDenial::GranteePublic => "grantee_public",
            RepoDenial::PublicParticipant => "public_participant",
            RepoDenial::RequestsClosed => "repository_requests_closed",
            RepoDenial::SelfMerge => "self_merge",
            RepoDenial::PublicUnacknowledged => "public_repository_unacknowledged",
            RepoDenial::SelfReview | RepoDenial::ReviewUnrecorded | RepoDenial::ReviewerUnknown => {
                "self_review"
            }
            RepoDenial::Grant(refusal) => refusal.code(),
            RepoDenial::NoCodeTask => "no_code_task",
            RepoDenial::UpstreamLinkUnverified => "upstream_link_unverified",
        }
    }
}

/// Whether someone holds authority over the room's repository: to ask for it, and to give and take back its grants.
/// Podster's platform owns a managed repository and delegates it to those who run the room, for that repository only
/// (decision 18, as the owner changed it on 2026-11-11: "Owner and admins"). So it's a person who is the room's owner
/// or a room admin now, with that authority still holding, which the room reads from its own current rows and the
/// person's standing in their organization. An agent stored as an owner or admin holds nothing, as everywhere else. A
/// participant there through a public claim is a guest by definition, so never passes.
pub fn holds_repository_delegation(kind: PrincipalKind, role: Role, authority_holds: bool) -> bool {
    kind == PrincipalKind::Person && matches!(role, Role::Owner | Role::Admin) && authority_holds
}

/// A grant's giver, for `GrantUse::delegation_holder`, if they still hold authority over the room's repository:
/// `kind` and `role` are what the room records for them now, and `authority_holds` whether that role still stands.
/// Nobody otherwise. A grant counts at use only if this is who gave it.
pub fn delegation_holder(
    giver_id: &str,
    kind: PrincipalKind,
    role: Role,
    authority_holds: bool,
) -> Option<&str> {
    holds_repository_delegation(kind, role, authority_holds).then_some(giver_id)
}

/// Who may ask for the room's repository or retry its setup, and who may give a grant on it: a person who is the
/// room's owner or a room admin. The caller's role is the one the room resolved from its current rows, which gives a
/// role only while it stands. An agent is refused whatever role is stored for it (AC-10), and so is a person with any
/// other role (AC-11). Nothing a client sends is read.
pub fn authorize_repository_admin(caller: &Caller) -> Result<(), RepoDenial> {
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if !holds_repository_delegation(caller.kind, caller.role, true) {
        return Err(RepoDenial::NotAllowed);
    }
    Ok(())
}

/// Who may ask for the room's repository, or retry its setup: whoever [`authorize_repository_admin`] lets, and whom
/// the deployment's own list of requesters lets as well. The room's rule comes first, so only a person who could
/// otherwise ask learns that requests are closed to them, and nobody learns who is listed. `requesters` is the
/// Worker's setting, read by `RepositoryRequesters::parse`, and the caller's ID is the verified one.
/// `deployment_operators` is the people the Worker's own configuration names as Podster operators, the list
/// `moderation::parse_operators` reads; it counts only where the setting holds the `operators` entry. An agent is
/// refused by the room's rule before either is read, so one whose ID is somehow among the operators gets nothing.
/// It bears on asking and retrying alone: a grant, a token, a merge and a read never come here.
pub fn authorize_repository_request(
    caller: &Caller,
    requesters: &RepositoryRequesters,
    deployment_operators: &[&str],
) -> Result<(), RepoDenial> {
    authorize_repository_admin(caller)?;
    if !requesters.allows(&caller.id, deployment_operators) {
        return Err(RepoDenial::RequestsClosed);
    }
    Ok(())
}

/// GitHub's two IDs for linking an existing repository (issue 741): the upstream App's installation, and the repository
/// the person picked. As the link command's body gives them, or as the gateway's assertion states them from its own read
/// with the person's token (`upstream_link`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UpstreamPick {
    pub installation_id: u64,
    pub upstream_repo_id: u64,
}

/// Who may link the room to a working copy of their own GitHub repository (issue 741, EXISTING-REPO.md sections 3 and 9),
/// in this order: whoever [`authorize_repository_admin`] lets; then the gateway's claim, which must be there and name
/// exactly the body's two IDs, or `upstream_link_unverified`; then the deployment's list of requesters, as
/// [`authorize_repository_request`] reads it. The claim grants nothing by itself: it only shows the IDs came from the
/// gateway's own read, never from a client. Whether the repository may then be linked is the job's, from its own read.
pub fn authorize_link_existing(
    caller: &Caller,
    claim: Option<UpstreamPick>,
    body: UpstreamPick,
    requesters: &RepositoryRequesters,
    deployment_operators: &[&str],
) -> Result<(), RepoDenial> {
    authorize_repository_admin(caller)?;
    if claim != Some(body) {
        return Err(RepoDenial::UpstreamLinkUnverified);
    }
    authorize_repository_request(caller, requesters, deployment_operators)
}

/// Who may give a grant on the room's repository: see [`authorize_repository_admin`].
pub fn authorize_grant(caller: &Caller) -> Result<(), RepoDenial> {
    authorize_repository_admin(caller)
}

/// Whether the caller administers an organization: a person whose verified identity lists it among the organizations
/// they administer. An agent never does. `org` is the organization in question, from the room's own row or the route,
/// never from a body; `None` when there isn't one, and then nobody does.
pub fn administers_org(kind: PrincipalKind, admin_orgs: &[String], org: Option<&str>) -> bool {
    kind == PrincipalKind::Person && org.is_some_and(|org| admin_orgs.iter().any(|o| o == org))
}

/// Who may read an organization's provisioning delegation: a Podster operator, as a person, or a person who administers
/// that organization ([`administers_org`]). `is_operator` is the Worker's check of the verified caller.
pub fn authorize_delegation_read(
    kind: PrincipalKind,
    is_operator: bool,
    administers_org: bool,
) -> Result<(), RepoDenial> {
    if kind == PrincipalKind::Person && (is_operator || administers_org) {
        Ok(())
    } else {
        Err(RepoDenial::NotAllowed)
    }
}

/// Who may set an organization's provisioning delegation: a Podster operator, as a person, alone. An organization's own
/// admin can't give it authority over Podster's GitHub organization.
pub fn authorize_delegation_set(kind: PrincipalKind, is_operator: bool) -> Result<(), RepoDenial> {
    if kind == PrincipalKind::Person && is_operator {
        Ok(())
    } else {
        Err(RepoDenial::NotAllowed)
    }
}

/// Who may take a grant back:
///
/// - its holder, their own, whoever they are and whether or not they're still in the room;
/// - the room's owner or a room admin, as a person, any grant;
/// - a person who administers the room's organization ([`administers_org`]), any grant, with or without a place in the
///   room, so a grant can be pulled when the owner has left (AC-11).
///
/// Nobody else: not a member, the reviewer or whoever gave the grant, once they're no longer the owner or an admin.
/// An agent never takes back another principal's grant, whatever role is stored for it.
pub fn authorize_revoke(
    caller: &Caller,
    grantee: &str,
    administers_room_org: bool,
) -> Result<(), RepoDenial> {
    if caller.id == grantee {
        return Ok(());
    }
    let person = caller.kind == PrincipalKind::Person;
    if person && administers_room_org {
        return Ok(());
    }
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if holds_repository_delegation(caller.kind, caller.role, true) {
        return Ok(());
    }
    Err(RepoDenial::NotAllowed)
}

/// Who a grant may be given to: a current participant of the room, person or agent. `through_public_claim` says they're
/// in the room only through a public claim. `outside_person` says they're a person whose place here is held through
/// another organization than the room's, who gets no repository rights at all (decision 239, CROSS-ORG-PEOPLE.md):
/// `not_allowed`. Another organization's agent isn't one and may hold a grant. Taking a grant back needs none of this,
/// so someone who left can still lose one.
pub fn may_receive_grant(
    role: Role,
    through_public_claim: bool,
    outside_person: bool,
) -> Result<(), RepoDenial> {
    if role == Role::None {
        return Err(RepoDenial::GranteeNotParticipant);
    }
    if through_public_claim {
        return Err(RepoDenial::GranteePublic);
    }
    if outside_person {
        return Err(RepoDenial::NotAllowed);
    }
    Ok(())
}

/// What a caller's grant is checked against at use, read from the room's current state.
#[derive(Clone, Copy, Debug)]
pub struct GrantStanding<'a> {
    /// The caller's grant row for the action that isn't revoked, if any.
    pub grant: Option<&'a Grant<'a>>,
    /// The room's own linked repository.
    pub link_repo_id: i64,
    /// The grant's giver, if they still hold authority over the room's repository, from [`delegation_holder`].
    pub delegation_holder: Option<&'a str>,
    /// The caller is in the room only through a public claim, now. Checked at every use, not only when granting.
    pub through_public_claim: bool,
    /// The caller is a person whose place here is held through another organization than the room's, now. They use no
    /// grant, even one that somehow exists (decision 239). Never true for an agent.
    pub outside_person: bool,
    pub now: i64,
}

/// Whether the caller's place in the room lets them use repository authority at all: not there through a public claim,
/// and not a person from another organization (decision 239).
fn check_place(standing: &GrantStanding) -> Result<(), RepoDenial> {
    if standing.through_public_claim {
        return Err(RepoDenial::PublicParticipant);
    }
    if standing.outside_person {
        return Err(RepoDenial::NotAllowed);
    }
    Ok(())
}

fn check_standing(
    caller: &Caller,
    action: GrantAction,
    standing: &GrantStanding,
) -> Result<(), RepoDenial> {
    check_place(standing)?;
    let usage = GrantUse {
        principal: &caller.id,
        action,
        link_repo_id: standing.link_repo_id,
        delegation_holder: standing.delegation_holder,
        now: standing.now,
    };
    check_grant(standing.grant, &usage).map_err(RepoDenial::Grant)
}

/// Who may ask for a repository token for a task: the agent it's assigned to, holding a `push` grant that counts on the
/// room's repository. A person never gets one, and neither does an agent that can't see the task. The task's state, its
/// deadline and the repository's readiness are `repo_access::decide_access`, which runs after this.
pub fn authorize_repo_access(
    caller: &Caller,
    task: &Task,
    standing: &GrantStanding,
) -> Result<(), RepoDenial> {
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if !can_see_task(caller, task) {
        return Err(RepoDenial::Hidden);
    }
    if caller.kind != PrincipalKind::Agent || task.assignee.as_deref() != Some(caller.id.as_str()) {
        return Err(RepoDenial::NotAllowed);
    }
    // A no-code task's work never touches the repository (2026-12-03), whatever grant its assignee holds.
    if task.no_code {
        return Err(RepoDenial::NoCodeTask);
    }
    check_standing(caller, GrantAction::Push, standing)
}

/// Who may ask for a merge of a task's approved work: a person or agent who can see the task, holds a `merge` grant
/// that counts on the room's repository, and isn't controlled by the person who controls the submitter (decision 186).
///
/// `caller_person` is the person who controls the caller: a person is their own, and an agent's is the person who owns
/// it. `submitter` is who made the approved submission, with theirs. The submitter, the submitting agent's owner and
/// that owner's other agents are all refused, and so is anyone whose controlling person the room can't name. That is
/// what "a reviewer can't merge their own work" means (M5-10): a reviewer may merge what they approved only with the
/// grant and only if a different person controls them.
///
/// The one exception is a self-reviewed merge ([`self_reviewed_merge`]), from `review`: the person who controls the
/// submitting agent and approved its reviewed commit themselves, in a private room, or in a public room as its owner
/// with the public acknowledgement. The public room's owner without it is refused `public_repository_unacknowledged`;
/// a public room's admin, and anyone else, `self_merge`. The grant is still required, the task's assignee is still
/// refused, and an agent never gets it.
///
/// Being the reviewer, the requester or an admin isn't enough without the grant, and approval carries none (AC-17). The
/// room's owner alone needs no grant ([`merges_without_grant`], 2026-12-03), and every other rule here still holds for
/// them. The review itself and the commit are `repo_merge::check_merge_authority`, which runs after this.
pub fn authorize_merge(
    caller: &Caller,
    caller_person: Option<&str>,
    task: &Task,
    submitter: &Actor,
    standing: &GrantStanding,
    review: &SelfReview,
) -> Result<(), RepoDenial> {
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if !can_see_task(caller, task) {
        return Err(RepoDenial::Hidden);
    }
    if task.no_code {
        return Err(RepoDenial::NoCodeTask);
    }
    if let Some(denial) = refuses_self_merge(caller, caller_person, task, submitter, review) {
        return Err(denial);
    }
    if merges_without_grant(caller) {
        return check_place(standing);
    }
    check_standing(caller, GrantAction::Merge, standing)
}

/// Whether the caller may merge, or send to GitHub in a room on a working copy, without a `merge` grant: the person who
/// owns the room, and so holds its repository's delegation, now, by the room's own rows. The owner's decision of
/// 2026-12-03 ("owner implied merge"; ruling 28). The room resolves the owner role only while the owner's authority holds,
/// so an owner who left their organization is no longer one. An admin, who also gives grants, still needs one of their own,
/// as does everyone else, and an agent never passes, whatever role is stored for it.
///
/// It replaces the grant alone. Every other rule of [`authorize_merge`] and `repo_merge::check_merge_authority` still
/// applies to the owner: the task's assignee is refused, the owner merges their own agent's work only as a self-reviewed
/// merge (decision 186 as amended), the approving review must be independent otherwise (decision 195), and only the
/// approved submission's reviewed commit, unchanged, on a ready repository.
pub fn merges_without_grant(caller: &Caller) -> bool {
    caller.role == Role::Owner && holds_repository_delegation(caller.kind, caller.role, true)
}

/// Whether the caller is a person who controls the agent that submitted the work: the submitter is someone else, whose
/// recorded controlling person is the caller. A display hint for the review (the security review of PR 911): an approval
/// by such a person that merges or sends under "Merge when approved" would be self-reviewed, and needs their explicit
/// acknowledgement. It never authorizes anything.
pub fn controls_submitter(caller: &Caller, submitter: &Actor) -> bool {
    caller.kind == PrincipalKind::Person
        && caller.role != Role::None
        && submitter.id != caller.id
        && submitter.person == Some(caller.id.as_str())
}

/// Who may switch the room's "Merge when approved" (the owner's decision of 2026-12-03; ruling 28): the room's owner, as
/// a person, alone, by the room's own rows. Admins and agents are refused `not_allowed`, and someone not in the room
/// `not_a_participant`.
pub fn authorize_merge_setting(caller: &Caller) -> Result<(), RepoDenial> {
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if merges_without_grant(caller) {
        Ok(())
    } else {
        Err(RepoDenial::NotAllowed)
    }
}

/// `authorize_merge`'s submitter rule alone: the caller is the task's assignee, or is controlled by the same person as
/// the submitter (or either controlling person isn't known), and the merge isn't a self-reviewed one: `self_merge`, or
/// `public_repository_unacknowledged` for a public room's owner whose request lacks only the acknowledgement.
fn refuses_self_merge(
    caller: &Caller,
    caller_person: Option<&str>,
    task: &Task,
    submitter: &Actor,
    review: &SelfReview,
) -> Option<RepoDenial> {
    let me = Actor {
        id: &caller.id,
        person: caller_person,
    };
    if task.assignee.as_deref() == Some(caller.id.as_str()) {
        return Some(RepoDenial::SelfMerge);
    }
    if !same_controller(&me, submitter) {
        return None;
    }
    match self_review_for(caller, caller_person, submitter, review) {
        SelfReviewStanding::Allowed => None,
        SelfReviewStanding::NeedsAcknowledgement => Some(RepoDenial::PublicUnacknowledged),
        SelfReviewStanding::No => Some(RepoDenial::SelfMerge),
    }
}

/// Why the task read's hint says a person can't merge: both are answered `self_merge` by the merge itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SelfMergeHint {
    /// `self_merge`: the person controls the agent that submitted the work, or is the task's assignee.
    Controls,
    /// `self_merge_controller_unknown`: the room didn't record who controls the submitter, so nobody can be shown
    /// independent of it and every merge is refused, fail-closed. Its own value so the page doesn't tell everyone they
    /// control the agent.
    ControllerUnknown,
}

impl SelfMergeHint {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            SelfMergeHint::Controls => "self_merge",
            SelfMergeHint::ControllerUnknown => "self_merge_controller_unknown",
        }
    }
}

/// A display hint for the task read (2026-11-27): whether a merge this person asked for now would be refused
/// `self_merge`, by the same rule [`authorize_merge`] applies, and why, so the web can say who may merge instead of
/// offering a button that can only be refused. A person only, who is their own controlling person: an agent's
/// controlling person comes from its credential at the request, which a read doesn't have, so it gets `None`, which says
/// nothing. It reads nothing about the grant, the review, the repository or the commit, so `None` never means a merge
/// would go through, and it never authorizes: the merge decides again from the room's rows when asked.
/// The read passes a review that counts the public acknowledgement as given, so a public room's owner who may
/// self-merge with it gets `None`, and the merge dialog asks for the acknowledgement instead (decision 186 as revised
/// 2026-11-27). A refusal that is only the missing acknowledgement is never hinted as `self_merge`.
pub fn self_merge_hint(
    caller: &Caller,
    task: &Task,
    submitter: &Actor,
    review: &SelfReview,
) -> Option<SelfMergeHint> {
    if caller.kind != PrincipalKind::Person
        || caller.role == Role::None
        || refuses_self_merge(caller, Some(caller.id.as_str()), task, submitter, review)
            != Some(RepoDenial::SelfMerge)
    {
        return None;
    }
    let assignee = task.assignee.as_deref() == Some(caller.id.as_str());
    let controls = caller.id == submitter.id || submitter.person == Some(caller.id.as_str());
    Some(if submitter.person.is_none() && !assignee && !controls {
        SelfMergeHint::ControllerUnknown
    } else {
        SelfMergeHint::Controls
    })
}

/// Whether the caller's merge would be a self-reviewed one: decision 186 as amended by the owner on 2026-11-20 ("Yes, as
/// recommended") and revised on 2026-11-27 ("a room's owner, only the owner, not admins, may merge work done by an agent
/// they control in a public room"). Only for a person, only for work submitted by an agent that person controls, and
/// only when the approval of its reviewed commit is on record as theirs; in a private room, or in a public room only for
/// its owner whose request acknowledged that the repository is public. The caller's kind and role are read from the
/// room, so an agent or an admin never passes as a person or the owner, whatever `review` says. See
/// `repo_merge::self_review_standing`.
pub fn self_reviewed_merge(
    caller: &Caller,
    caller_person: Option<&str>,
    submitter: &Actor,
    review: &SelfReview,
) -> bool {
    self_review_for(caller, caller_person, submitter, review) == SelfReviewStanding::Allowed
}

/// Where the caller's merge stands against the self-review exception, with the caller's kind and role from the room
/// narrowing what `review` says.
pub fn self_review_for(
    caller: &Caller,
    caller_person: Option<&str>,
    submitter: &Actor,
    review: &SelfReview,
) -> SelfReviewStanding {
    let review = SelfReview {
        requester_is_person: review.requester_is_person && caller.kind == PrincipalKind::Person,
        requester_is_room_owner: review.requester_is_room_owner
            && caller.kind == PrincipalKind::Person
            && caller.role == Role::Owner,
        ..*review
    };
    let me = Actor {
        id: &caller.id,
        person: caller_person,
    };
    self_review_standing(&me, submitter, &review)
}

/// The review rule for a merge, run after [`authorize_merge`] allows: a self-reviewed merge passes, and says so with
/// `true`, to be recorded as one. Any other must have an independent review ([`independent_review`]).
pub fn merge_review(
    caller: &Caller,
    caller_person: Option<&str>,
    submitter: &Actor,
    review: &SelfReview,
) -> Result<bool, RepoDenial> {
    if self_reviewed_merge(caller, caller_person, submitter, review) {
        return Ok(true);
    }
    independent_review(review.reviewer.as_ref(), submitter).map(|()| false)
}

/// Whether the review that made a task's commit the reviewed one counts for a merge into a managed repository: the
/// owner's decision of 2026-11-11 on review A1. It must come from someone independent of the submitter, which means the
/// reviewer's controlling person differs from the submitter's: a person is their own, and an agent's is whoever linked
/// the credential it came with, per credential and as recorded when it approved, as [`authorize_merge`] reads the
/// merger's. A person or an agent may review, and a person or an agent may merge. A controlling person the room didn't
/// record, on either side, refuses, as `self_merge` does: an approval recorded before the room kept its reviewer is one.
///
/// `reviewer` is `None` only when no approval with a reviewed commit is on record, and then this says nothing: the core
/// decision refuses that as `not_approved` or `review_required`. Ordinary task review isn't touched: the submitter's own
/// person may still approve the task, and only its merge is refused. Run after [`authorize_merge`] allows, so a caller
/// who may not merge learns nothing about the review. It compares Podster accounts: one human with two accounts isn't
/// something it can see.
pub fn independent_review(reviewer: Option<&Actor>, submitter: &Actor) -> Result<(), RepoDenial> {
    match reviewer {
        // Who approved wasn't recorded, as for an approval from before the room kept it: reviewed again, it's known.
        Some(reviewer) if reviewer.id.is_empty() => Err(RepoDenial::ReviewUnrecorded),
        // An agent reviewed whose credential named no linking person: nobody can say who controls it.
        Some(reviewer) if reviewer.person.is_none() => Err(RepoDenial::ReviewerUnknown),
        Some(reviewer) if same_controller(reviewer, submitter) => Err(RepoDenial::SelfReview),
        _ => Ok(()),
    }
}

/// Who sees the room's repository, its request and its state: a person who sees the whole room, as the read that M5
/// step 2 built answers. An agent learns of the repository only through a token for a task.
pub fn sees_repository(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && sees_whole_room(caller)
}

/// Who sees a grant on the room's repository: a human owner or admin sees every one, in Manage access, and each
/// participant sees their own.
pub fn sees_grant(caller: &Caller, grantee: &str) -> bool {
    sees_every_grant(caller) || (caller.role != Role::None && caller.id == grantee)
}

/// Who sees every grant on the room's repository, and every grant's events: a human owner or admin.
pub fn sees_every_grant(caller: &Caller) -> bool {
    caller.role != Role::None && is_human_admin(caller)
}

/// Who is told, in the room read, whether each participant joined through a public claim: those who manage the room's
/// access, a human owner or admin, by the caller's current role. It's information for the grant form, which offers no
/// grant a participant can't hold. It shows and never authorizes: `may_receive_grant` decides a grant from the room's own
/// row at the time.
pub fn sees_join_source(caller: &Caller) -> bool {
    caller.role != Role::None && is_human_admin(caller)
}

/// What the room read's `setup` tells an agent (issue 523, narrowed by the architect's ruling of 2026-11-22). Each part
/// is told only where it adds nothing the agent couldn't already see; a part not told is unknown to the reader, never
/// "none".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SetupView {
    /// The room's organization: when the room is in the agent's own organization, or the agent sees the whole room,
    /// whose member rows carry each member's organization.
    pub org: bool,
    /// The linked repository's full name and numeric ID: only while the agent holds a live `push` grant on it, as
    /// `get_repo_access` would count it apart from the task, so it is what a token would name anyway.
    pub repository: bool,
}

/// Whether an agent gets the room read's `setup`, and which parts. Only an agent that could receive a grant here: a
/// current participant not there through a public claim. Never a person, who has the repository read. `room_in_own_org`
/// is the room's organization against the agent's own; `holds_live_push` is the room's current grant rows, checked as
/// `repo_grants::check_grant` checks them, with the giver's standing as the room records it. It shows and never
/// authorizes: a token still needs everything `get_repo_access` checks.
pub fn setup_view(
    caller: &Caller,
    through_public_claim: bool,
    room_in_own_org: bool,
    holds_live_push: bool,
) -> Option<SetupView> {
    (caller.kind == PrincipalKind::Agent
        && may_receive_grant(caller.role, through_public_claim, false).is_ok())
    .then(|| SetupView {
        org: room_in_own_org || sees_whole_room(caller),
        repository: holds_live_push,
    })
}

/// Who is shown a task's change: its pull request and what Podster observed of it (M5 step 7a). People who can see the
/// task, and the task's own assignee and reviewer. Not another agent, and not a guest, which is what someone who joined
/// through a public claim is, even though each may read the task. Run after the task's own read is allowed. It shows
/// and never authorizes.
pub fn sees_task_change(caller: &Caller, task: &Task) -> bool {
    if !can_see_task(caller, task) {
        return false;
    }
    let party = task.assignee.as_deref() == Some(caller.id.as_str()) || task.reviewer == caller.id;
    party
        || (caller.kind == PrincipalKind::Person
            && !matches!(caller.role, Role::Guest | Role::None))
}

/// Who may ask for a degraded repository link to be rechecked (M5 step 7b): a Podster operator, as a person, and
/// nobody in the room. Rules that drifted mean someone with admin rights touched the repository, and the room's own
/// people may be who did. `is_operator` is the Worker's check of the verified caller against its configured operators.
pub fn authorize_recheck(kind: PrincipalKind, is_operator: bool) -> Result<(), RepoDenial> {
    if kind == PrincipalKind::Person && is_operator {
        Ok(())
    } else {
        Err(RepoDenial::NotAllowed)
    }
}

/// Who may read a task's release status: its checks and its merge, as Podster last observed them (M5 step 8). Whoever
/// is shown the task's change, and whoever asked for its merge, who otherwise couldn't learn how it ended. Someone
/// who can't see the task is told it doesn't exist. It shows and never authorizes.
pub fn authorize_release_status(
    caller: &Caller,
    task: &Task,
    asked_for_its_merge: bool,
) -> Result<ReleaseView, RepoDenial> {
    if caller.role == Role::None {
        return Err(RepoDenial::NotParticipant);
    }
    if !can_see_task(caller, task) {
        return Err(RepoDenial::Hidden);
    }
    if sees_task_change(caller, task) {
        Ok(ReleaseView::Whole)
    } else if asked_for_its_merge {
        Ok(ReleaseView::MergeOnly)
    } else {
        Err(RepoDenial::NotAllowed)
    }
}

/// How much of a release status a caller is shown. Never more than their view of the task's change shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReleaseView {
    /// The pull request, the checks and the merge: for those shown the task's change.
    Whole,
    /// The merge alone, for whoever asked for it and isn't shown the change: how their request ended, and nothing
    /// of the pull request or its checks.
    MergeOnly,
}
