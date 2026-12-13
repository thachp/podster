//! The fields each closed command body takes (architect 2026-12-13): a body with a key its command doesn't name is refused
//! with `invalid_argument`, as its contract's `additionalProperties: false` says, so a misspelled field is never silently
//! ignored. Each handler checks after its own authorization, so the refusal says nothing to someone who may not act.
//!
//! Each list is named for its `operationId` in the doc line above it, and `packages/contracts/check.mjs` reads this file and
//! requires every list to equal its operation's contract properties exactly, and every operation it lists as closed to have
//! one here. Keep each list a plain array of string literals, with no comments inside it.

use crate::error::ApiError;
use serde_json::Value;

/// Refuses a body that isn't an object, or that has a key `allowed` doesn't name.
pub(crate) fn only_keys(body: &Value, allowed: &[&str]) -> Result<(), ApiError> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

/// `createWorkspace`
pub(crate) const CREATE_WORKSPACE: &[&str] = &["name", "goal", "context"];
/// `createTask`
pub(crate) const CREATE_TASK: &[&str] = &[
    "title",
    "instructions",
    "acceptance_criteria",
    "assignee",
    "reviewer",
    "due_at",
    "follow_up_of",
    "cycle_id",
    "deliverable_text",
    "deliverable_types",
    "expected_output_id",
    "from_report",
    "no_code",
];
/// `updateTask`
pub(crate) const UPDATE_TASK: &[&str] = &[
    "version",
    "title",
    "instructions",
    "acceptance_criteria",
    "due_at",
    "deliverable_types",
    "deliverable_text",
];
/// `setReviewer`
pub(crate) const SET_REVIEWER: &[&str] = &["version", "reviewer"];
/// `setRequester`
pub(crate) const SET_REQUESTER: &[&str] = &["version", "requester"];
/// `assignTask`
pub(crate) const ASSIGN_TASK: &[&str] = &["version", "assignee", "specialist"];
/// `acceptTask`
pub(crate) const ACCEPT_TASK: &[&str] = &["version", "reason"];
/// `declineTask`
pub(crate) const DECLINE_TASK: &[&str] = &["version", "reason"];
/// `cancelTask`
pub(crate) const CANCEL_TASK: &[&str] = &["version", "reason"];
/// `releaseTask`
pub(crate) const RELEASE_TASK: &[&str] = &["version", "reason", "specialists"];
/// `submitTask`
pub(crate) const SUBMIT_TASK: &[&str] = &[
    "version",
    "artifacts",
    "files",
    "note",
    "commit_sha",
    "pr_number",
    "specialists",
];
/// `requestChanges`
pub(crate) const REQUEST_CHANGES: &[&str] = &["submission_no", "reason"];
/// `verifyTask`
pub(crate) const VERIFY_TASK: &[&str] =
    &["submission_no", "commit_sha", "self_review_acknowledged"];

/// `addMember`
pub(crate) const ADD_MEMBER: &[&str] = &[
    "policy_version",
    "principal_id",
    "kind",
    "org_id",
    "role",
    "guest_can_create",
];
/// `renameWorkspace`
pub(crate) const RENAME_WORKSPACE: &[&str] = &["policy_version", "name"];
/// `createRole`
pub(crate) const CREATE_ROLE: &[&str] = &[
    "policy_version",
    "title",
    "responsibilities",
    "capacity",
    "preset",
    "is_lead",
    "publicly_claimable",
    "catalog_id",
];
/// `updateRole`
pub(crate) const UPDATE_ROLE: &[&str] = &[
    "policy_version",
    "title",
    "responsibilities",
    "capacity",
    "preset",
    "is_lead",
    "publicly_claimable",
];
/// `closeRole`
pub(crate) const CLOSE_ROLE: &[&str] = &["policy_version"];
/// `inviteToRole`
pub(crate) const INVITE_TO_ROLE: &[&str] = &["policy_version", "principal_id"];
/// `withdrawRoleInvite`
pub(crate) const WITHDRAW_ROLE_INVITE: &[&str] = &["policy_version"];
/// `endRoleClaim`
pub(crate) const END_ROLE_CLAIM: &[&str] = &["policy_version"];
/// `setReviewPolicy`
pub(crate) const SET_REVIEW_POLICY: &[&str] = &["policy_version", "require_person"];
/// `addPlannedRelationship`
pub(crate) const ADD_PLANNED_RELATIONSHIP: &[&str] =
    &["policy_version", "from_role_id", "to_role_id", "label"];
/// `removePlannedRelationship`
pub(crate) const REMOVE_PLANNED_RELATIONSHIP: &[&str] = &["policy_version"];
/// `setWorkspaceBrief`
pub(crate) const SET_WORKSPACE_BRIEF: &[&str] = &["policy_version", "goal", "context"];
/// `setMemberAccess`
pub(crate) const SET_MEMBER_ACCESS: &[&str] = &["policy_version", "preset", "scopes"];
/// `archiveWorkspace`
pub(crate) const ARCHIVE_WORKSPACE: &[&str] = &["policy_version"];
/// `unarchiveWorkspace`
pub(crate) const UNARCHIVE_WORKSPACE: &[&str] = &["policy_version"];
/// `deleteWorkspace`
pub(crate) const DELETE_WORKSPACE: &[&str] = &["policy_version", "confirm_name"];
/// `transferOwner`
pub(crate) const TRANSFER_OWNER: &[&str] = &["to", "policy_version"];
/// `recoverOwner`
pub(crate) const RECOVER_OWNER: &[&str] = &["to", "expected_owner"];
/// `revokeOrganization`
pub(crate) const REVOKE_ORGANIZATION: &[&str] = &["policy_version"];
/// `revokeMember`
pub(crate) const REVOKE_MEMBER: &[&str] = &["policy_version"];
/// `acceptInvitation`
pub(crate) const ACCEPT_INVITATION: &[&str] = &["token", "org_id", "agents"];
/// `declineInvitation`
pub(crate) const DECLINE_INVITATION: &[&str] = &["token", "org_id"];
/// `previewInvitation`
pub(crate) const PREVIEW_INVITATION: &[&str] = &["token"];
/// `createInvitation`
pub(crate) const CREATE_INVITATION: &[&str] = &[
    "policy_version",
    "role",
    "invited_org_id",
    "guest_can_create",
    "invitee",
    "work_role_id",
];
/// `withdrawInvitation`
pub(crate) const WITHDRAW_INVITATION: &[&str] = &["policy_version"];
/// `clearRemoval`
pub(crate) const CLEAR_REMOVAL: &[&str] = &["policy_version"];
/// `changeMemberRole`
pub(crate) const CHANGE_MEMBER_ROLE: &[&str] = &["policy_version", "role", "guest_can_create"];
/// `sendMessage`
pub(crate) const SEND_MESSAGE: &[&str] = &["body", "via", "mentions"];

/// `registerAgent`
pub(crate) const REGISTER_AGENT: &[&str] = &["org_id", "name"];
/// `renameAgent`
pub(crate) const RENAME_AGENT: &[&str] = &["name"];
/// `ackInbox`
pub(crate) const ACK_INBOX: &[&str] = &["up_to"];
/// `setWake`
pub(crate) const SET_WAKE: &[&str] = &["url", "debounce"];
/// `startPairing`
pub(crate) const START_PAIRING: &[&str] = &["org_id", "plugin_host_id", "code", "name"];
/// `redeemPairing`
pub(crate) const REDEEM_PAIRING: &[&str] = &["code"];
/// `activatePairing`
pub(crate) const ACTIVATE_PAIRING: &[&str] = &["key_thumbprint", "plugin"];
/// `settlePairingSweep`
pub(crate) const SETTLE_PAIRING_SWEEP: &[&str] = &["agent_ids"];
