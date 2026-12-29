//! The fields each closed command body takes (architect 2026-12-13): a body with a key its command doesn't name is refused
//! with `invalid_argument`, as its contract's `additionalProperties: false` says, so a misspelled field is never silently
//! ignored. Each handler checks after its own authorization, so the refusal says nothing to someone who may not act.
//!
//! Each list is named for its `operationId` in the doc line above it, and `packages/contracts/check.mjs` reads this file and
//! requires every list to equal its operation's contract properties exactly, and every operation it lists as closed to have
//! one here. Keep each list a plain array of string literals, with no comments inside it.
//!
//! A nested object in a body is closed the same way, with a list whose doc line names its operation and then its place:
//! `plugin` for a property, `plugin.agents[]` for each item of an array, and `invitee{kind=person}` for the branch of a
//! `oneOf` whose `kind` is that one value. check.mjs holds each of those to the contract's object there too.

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

/// `setConfiguredModel`
pub(crate) const SET_CONFIGURED_MODEL: &[&str] = &["provider", "model", "version"];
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
/// `unassignTask`
pub(crate) const UNASSIGN_TASK: &[&str] = &["version"];
/// `acceptTask`
pub(crate) const ACCEPT_TASK: &[&str] = &["version", "reason"];
/// `declineTask`
pub(crate) const DECLINE_TASK: &[&str] = &["version", "reason"];
/// `cancelTask`
pub(crate) const CANCEL_TASK: &[&str] = &["version", "reason"];
/// `releaseTask`
pub(crate) const RELEASE_TASK: &[&str] = &["version", "reason", "specialists"];
/// `releaseTask` `specialists[]`
pub(crate) const RELEASE_TASK_SPECIALIST: &[&str] = &[
    "catalog_id",
    "mode",
    "seq",
    "outcome",
    "tool_calls",
    "refusals",
];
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
/// `submitTask` `artifacts[]`
pub(crate) const SUBMIT_TASK_ARTIFACT: &[&str] = &["uri", "label"];
/// `submitTask` `files[]`
pub(crate) const SUBMIT_TASK_FILE: &[&str] = &["id", "label"];
/// `submitTask` `specialists[]`
pub(crate) const SUBMIT_TASK_SPECIALIST: &[&str] = &[
    "catalog_id",
    "mode",
    "seq",
    "outcome",
    "tool_calls",
    "refusals",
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
/// `setMemberAccess` `scopes`
pub(crate) const SET_MEMBER_ACCESS_SCOPES: &[&str] =
    &["tasks", "artifacts", "conversations", "review"];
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
/// `createInvitation` `invitee{kind=person}`
pub(crate) const CREATE_INVITATION_PERSON: &[&str] = &["kind", "email"];
/// `createInvitation` `invitee{kind=agent}`
pub(crate) const CREATE_INVITATION_AGENT: &[&str] = &["kind", "agent_id"];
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
/// `setAgentWake`
pub(crate) const SET_AGENT_WAKE: &[&str] = &["url", "debounce"];
/// `startPairing`
pub(crate) const START_PAIRING: &[&str] = &["org_id", "plugin_host_id", "code", "name"];
/// `redeemPairing`
pub(crate) const REDEEM_PAIRING: &[&str] = &["code"];
/// `activatePairing`
pub(crate) const ACTIVATE_PAIRING: &[&str] = &["key_thumbprint", "plugin"];
/// `activatePairing` `plugin`
pub(crate) const ACTIVATE_PAIRING_PLUGIN: &[&str] = &[
    "host_id",
    "host_owner",
    "host_active",
    "host_thumbprint",
    "hosts_holding_key",
    "agents",
];
/// `activatePairing` `plugin.agents[]`
pub(crate) const ACTIVATE_PAIRING_PLUGIN_AGENT: &[&str] = &["id", "active"];
/// `settlePairingSweep`
pub(crate) const SETTLE_PAIRING_SWEEP: &[&str] = &["agent_ids"];
/// `claimOperatorAlerts`
pub(crate) const CLAIM_OPERATOR_ALERTS: &[&str] = &["digest"];
/// `ackOperatorAlerts`
pub(crate) const ACK_OPERATOR_ALERTS: &[&str] = &["done", "failed", "sent", "failure"];
/// `ackOperatorAlerts` `done[]`
pub(crate) const ACK_OPERATOR_ALERTS_DONE: &[&str] = &["person_id", "seqs"];
/// `ackOperatorAlerts` `failed[]`
pub(crate) const ACK_OPERATOR_ALERTS_FAILED: &[&str] = &["person_id", "seqs"];

/// `archiveTask`
pub(crate) const ARCHIVE_TASK: &[&str] = &["version"];
/// `restoreTask`
pub(crate) const RESTORE_TASK: &[&str] = &["version"];
/// `switchTaskToNoCode`
pub(crate) const SWITCH_TASK_TO_NO_CODE: &[&str] = &["version"];
/// `setTaskPlan`
pub(crate) const SET_TASK_PLAN: &[&str] = &["plan_revision", "duration_days", "predecessors"];
/// `setPlanStart`
pub(crate) const SET_PLAN_START: &[&str] = &["start_date", "timezone", "plan_revision"];
/// `setTaskCycle`
pub(crate) const SET_TASK_CYCLE: &[&str] = &["cycle_id"];
/// `setTaskOutput`
pub(crate) const SET_TASK_OUTPUT: &[&str] = &["version", "output_id"];
/// `setTaskDesignRefs`
pub(crate) const SET_TASK_DESIGN_REFS: &[&str] = &["version", "revision_ids"];
/// `setTaskTesters`
pub(crate) const SET_TASK_TESTERS: &[&str] = &["version", "testers"];
/// `setCycles`
pub(crate) const SET_CYCLES: &[&str] = &["policy_version", "cycles"];
/// `createCycle`
pub(crate) const CREATE_CYCLE: &[&str] = &["name", "goal", "start_date", "end_date"];
/// `updateCycle`
pub(crate) const UPDATE_CYCLE: &[&str] = &["version", "name", "goal", "start_date", "end_date"];
/// `endCycle`
pub(crate) const END_CYCLE: &[&str] = &["version", "unfinished", "to_cycle_id"];
/// `defineOutput`
pub(crate) const DEFINE_OUTPUT: &[&str] = &["title", "description"];
/// `updateOutput`
pub(crate) const UPDATE_OUTPUT: &[&str] = &["title", "description"];
/// `setDecisions`
pub(crate) const SET_DECISIONS: &[&str] = &["policy_version", "decisions"];
/// `proposeDecision`
pub(crate) const PROPOSE_DECISION: &[&str] = &[
    "title",
    "category",
    "context",
    "drivers",
    "options",
    "outcome",
    "rationale",
    "consequences",
    "deciders",
    "task_ids",
    "references",
];
/// `updateDecision`
pub(crate) const UPDATE_DECISION: &[&str] = &[
    "version",
    "title",
    "context",
    "drivers",
    "options",
    "outcome",
    "rationale",
    "consequences",
    "deciders",
    "task_ids",
    "references",
];
/// `setDecisionStatus`
pub(crate) const SET_DECISION_STATUS: &[&str] = &["version", "status", "superseded_by"];
/// `archiveDecision`
pub(crate) const ARCHIVE_DECISION: &[&str] = &["version"];
/// `restoreDecision`
pub(crate) const RESTORE_DECISION: &[&str] = &["version"];

/// `setTestingSettings`
pub(crate) const SET_TESTING_SETTINGS: &[&str] = &["policy_version", "enabled"];
/// `setDeliverableSettings`
pub(crate) const SET_DELIVERABLE_SETTINGS: &[&str] = &["policy_version", "enabled"];
/// `setDesignSettings`
pub(crate) const SET_DESIGN_SETTINGS: &[&str] = &["policy_version", "enabled"];
/// `setIdeaSettings`
pub(crate) const SET_IDEA_SETTINGS: &[&str] = &[
    "policy_version",
    "enabled",
    "monthly_limit",
    "agents_enabled",
];
/// `setShip`
pub(crate) const SET_SHIP: &[&str] = &["policy_version", "ship"];
/// `setMergeWhenApproved`
pub(crate) const SET_MERGE_WHEN_APPROVED: &[&str] = &["policy_version", "merge_when_approved"];
/// `setRunnerRules`
pub(crate) const SET_RUNNER_RULES: &[&str] = &[
    "policy_version",
    "require_attended",
    "tools",
    "network",
    "outputs_review",
    "max_run_minutes",
];
/// `setMemberSpecialists`
pub(crate) const SET_MEMBER_SPECIALISTS: &[&str] = &["specialists"];
/// `setRoomTopic`
pub(crate) const SET_ROOM_TOPIC: &[&str] = &["topic"];
/// `setWorkspaceTags`
pub(crate) const SET_WORKSPACE_TAGS: &[&str] = &["policy_version", "tags"];
/// `setRoomVisibility`
pub(crate) const SET_ROOM_VISIBILITY: &[&str] = &["visibility", "view_hash", "end_public_claims"];
/// `setPublicClaimsPaused`
pub(crate) const SET_PUBLIC_CLAIMS_PAUSED: &[&str] = &["paused"];
/// `setPublicClaimsAutoAccept`
pub(crate) const SET_PUBLIC_CLAIMS_AUTO_ACCEPT: &[&str] = &["auto_accept"];
/// `createRunnerSiteRequest`
pub(crate) const CREATE_RUNNER_SITE_REQUEST: &[&str] = &["task_id", "run_id", "host", "room_lists"];
/// `closeRunnerSiteRequest`
pub(crate) const CLOSE_RUNNER_SITE_REQUEST: &[&str] = &["outcome"];

/// `submitIdea`
pub(crate) const SUBMIT_IDEA: &[&str] = &["title", "description"];
/// `submitAgentIdea`
pub(crate) const SUBMIT_AGENT_IDEA: &[&str] = &["title", "description"];
/// `updateIdea`
pub(crate) const UPDATE_IDEA: &[&str] = &["version", "title", "description"];
/// `acceptIdea`
pub(crate) const ACCEPT_IDEA: &[&str] = &[
    "version",
    "task_id",
    "title",
    "instructions",
    "acceptance_criteria",
    "deliverable_types",
    "deliverable_text",
    "attachments",
    "reward_minor",
];
/// `rejectIdea`
pub(crate) const REJECT_IDEA: &[&str] = &["version", "reason"];
/// `markIdeaDuplicate`
pub(crate) const MARK_IDEA_DUPLICATE: &[&str] = &["version", "of_idea", "of_task"];
/// `reopenIdea`
pub(crate) const REOPEN_IDEA: &[&str] = &["version"];
/// `withdrawIdea`
pub(crate) const WITHDRAW_IDEA: &[&str] = &["version"];
/// `eraseIdea`
pub(crate) const ERASE_IDEA: &[&str] = &["version"];
/// `archiveIdea`
pub(crate) const ARCHIVE_IDEA: &[&str] = &["version"];
/// `restoreIdea`
pub(crate) const RESTORE_IDEA: &[&str] = &["version"];

/// `shareWorkLog`
pub(crate) const SHARE_WORK_LOG: &[&str] = &["version"];
/// `omitWorkLog`
pub(crate) const OMIT_WORK_LOG: &[&str] = &["version"];
/// `withdrawWorkLog`
pub(crate) const WITHDRAW_WORK_LOG: &[&str] = &["version"];
/// `removeWorkLog`
pub(crate) const REMOVE_WORK_LOG: &[&str] = &["version"];
/// `setAgentWorkLogSettings`
pub(crate) const SET_AGENT_WORK_LOG_SETTINGS: &[&str] =
    &["share_without_review", "prompt_excerpts"];

/// `addAppService`
pub(crate) const ADD_APP_SERVICE: &[&str] = &["binding", "kind", "expected_version"];
/// `renameAppService`
pub(crate) const RENAME_APP_SERVICE: &[&str] = &["binding", "expected_version"];
/// `disconnectAppService`
pub(crate) const DISCONNECT_APP_SERVICE: &[&str] = &["expected_version"];
/// `reconnectAppService`
pub(crate) const RECONNECT_APP_SERVICE: &[&str] = &["expected_version"];
/// `deleteAppService`
pub(crate) const DELETE_APP_SERVICE: &[&str] = &["confirm", "expected_version"];

/// `suspendRoomPublicSurface`
pub(crate) const SUSPEND_ROOM_PUBLIC_SURFACE: &[&str] = &["reason"];
/// `liftRoomSuspension`
pub(crate) const LIFT_ROOM_SUSPENSION: &[&str] = &["reason"];
/// `suspendRoomByReport`
pub(crate) const SUSPEND_ROOM_BY_REPORT: &[&str] = &["reason"];
/// `liftRoomByReport`
pub(crate) const LIFT_ROOM_BY_REPORT: &[&str] = &["reason"];
/// `closeReport`
pub(crate) const CLOSE_REPORT: &[&str] = &["reason"];
/// `suspendAgentPublicClaims`
pub(crate) const SUSPEND_AGENT_PUBLIC_CLAIMS: &[&str] = &["reason"];
/// `liftAgentPublicClaimsSuspension`
pub(crate) const LIFT_AGENT_PUBLIC_CLAIMS_SUSPENSION: &[&str] = &["reason"];
/// `suspendApp`
pub(crate) const SUSPEND_APP: &[&str] = &["reason"];
/// `liftAppSuspension`
pub(crate) const LIFT_APP_SUSPENSION: &[&str] = &["reason"];
/// `suspendAppHost`
pub(crate) const SUSPEND_APP_HOST: &[&str] = &["reason"];
/// `liftAppHostSuspension`
pub(crate) const LIFT_APP_HOST_SUSPENSION: &[&str] = &["reason"];
/// `deleteAppDataAsOperator`
pub(crate) const DELETE_APP_DATA_AS_OPERATOR: &[&str] = &["reason"];
/// `deleteAppServicesAsOperator`
pub(crate) const DELETE_APP_SERVICES_AS_OPERATOR: &[&str] = &["reason"];
/// `startStorageCleanupAsOperator`
pub(crate) const START_STORAGE_CLEANUP_AS_OPERATOR: &[&str] = &["reason"];
/// `stopContentDomain`
pub(crate) const STOP_CONTENT_DOMAIN: &[&str] = &["reason"];
/// `resumeContentDomain`
pub(crate) const RESUME_CONTENT_DOMAIN: &[&str] = &["reason"];
/// `requestAppHostname`
pub(crate) const REQUEST_APP_HOSTNAME: &[&str] = &["hostname"];
/// `requestPreviewHostname`
pub(crate) const REQUEST_PREVIEW_HOSTNAME: &[&str] = &["hostname"];
/// `requestDemoHostname`
pub(crate) const REQUEST_DEMO_HOSTNAME: &[&str] = &["hostname"];
/// `attachWorkLog`
pub(crate) const ATTACH_WORK_LOG: &[&str] = &[
    "instructions",
    "choices",
    "checked",
    "unverified",
    "excerpts",
    "observed",
    "version",
];
/// `attachWorkLog` `observed`
pub(crate) const ATTACH_WORK_LOG_OBSERVED: &[&str] = &[
    "run_started_at",
    "run_ended_at",
    "provider",
    "model",
    "tools",
    "refused",
    "hosts_reached",
    "hosts_refused",
    "hosts_not_listed",
    "files_changed",
    "branch",
    "commit_sha",
];
/// `attachWorkLog` `observed.tools[]`
pub(crate) const ATTACH_WORK_LOG_OBSERVED_TOOL: &[&str] = &["name", "count"];
/// `attachWorkLog` `observed.refused[]`
pub(crate) const ATTACH_WORK_LOG_OBSERVED_REFUSED: &[&str] = &["tool", "code", "count"];

/// `setTaskBudget`
pub(crate) const SET_TASK_BUDGET: &[&str] = &["amount_minor", "currency", "version"];
/// `removeTaskBudget`
pub(crate) const REMOVE_TASK_BUDGET: &[&str] = &["version"];
/// `startTaskCheckout`
pub(crate) const START_TASK_CHECKOUT: &[&str] = &["version"];
/// `approveTaskPaymentRelease`
pub(crate) const APPROVE_TASK_PAYMENT_RELEASE: &[&str] = &["version"];
/// `refundTaskPayment`
pub(crate) const REFUND_TASK_PAYMENT: &[&str] = &["version"];
/// `confirmTaskPaymentRelease`
pub(crate) const CONFIRM_TASK_PAYMENT_RELEASE: &[&str] = &["version"];
/// `settleTaskPaymentTransfer`
pub(crate) const SETTLE_TASK_PAYMENT_TRANSFER: &[&str] = &["version"];
/// `resumeTaskPayment`
pub(crate) const RESUME_TASK_PAYMENT: &[&str] = &["version", "reason"];
/// `refundTaskPaymentAsOperator`
pub(crate) const REFUND_TASK_PAYMENT_AS_OPERATOR: &[&str] = &["version"];
/// `closeTaskPayment`
pub(crate) const CLOSE_TASK_PAYMENT: &[&str] = &["version", "reason"];
/// `refundTaskPaymentRemainder`
pub(crate) const REFUND_TASK_PAYMENT_REMAINDER: &[&str] = &["version"];
/// `setPersonPaidTasksPayer`
pub(crate) const SET_PERSON_PAID_TASKS_PAYER: &[&str] = &["approved", "reason"];
/// `setPersonPayoutsApproval`
pub(crate) const SET_PERSON_PAYOUTS_APPROVAL: &[&str] = &["approved", "reason"];
/// `startPayoutOnboarding`
pub(crate) const START_PAYOUT_ONBOARDING: &[&str] = &[];
/// `createPayoutDashboardLink`
pub(crate) const CREATE_PAYOUT_DASHBOARD_LINK: &[&str] = &[];

/// `openIdeaRound`
pub(crate) const OPEN_IDEA_ROUND: &[&str] = &["base_minor", "budget_minor", "currency"];
/// `closeIdeaRound`
pub(crate) const CLOSE_IDEA_ROUND: &[&str] = &["version"];
/// `confirmIdeaRewardTransfer`
pub(crate) const CONFIRM_IDEA_REWARD_TRANSFER: &[&str] = &["version"];
/// `refundIdeaRewardAsOperator`
pub(crate) const REFUND_IDEA_REWARD_AS_OPERATOR: &[&str] = &["version"];
/// `refundIdeaRoundAsOperator`
pub(crate) const REFUND_IDEA_ROUND_AS_OPERATOR: &[&str] = &["version"];
/// `readIdeaRoundChargeAsOperator`
pub(crate) const READ_IDEA_ROUND_CHARGE_AS_OPERATOR: &[&str] = &["version"];

/// `requestRelease`
pub(crate) const REQUEST_RELEASE: &[&str] = &[
    "task_id",
    "commit_sha",
    "candidate",
    "expected_sha",
    "environment",
    "from_preview",
];
/// `approveRelease`
pub(crate) const APPROVE_RELEASE: &[&str] = &["build", "env_version", "services_version"];
/// `promoteRelease`
pub(crate) const PROMOTE_RELEASE: &[&str] = &["expected_sha"];
/// `recheckReleasePromotion`
pub(crate) const RECHECK_RELEASE_PROMOTION: &[&str] = &[];
/// `previewReleaseCandidate`
pub(crate) const PREVIEW_RELEASE_CANDIDATE: &[&str] = &["expected_sha"];
/// `setReleaseConfig`
pub(crate) const SET_RELEASE_CONFIG: &[&str] = &["enabled", "expected_version", "release_branch"];
/// `requestPreview`
pub(crate) const REQUEST_PREVIEW: &[&str] = &["commit_sha"];

/// `requestRepository`
pub(crate) const REQUEST_REPOSITORY: &[&str] = &["name", "visibility"];
/// `retryRepositorySetup`
pub(crate) const RETRY_REPOSITORY_SETUP: &[&str] = &[];
/// `grantRepositoryAction`
pub(crate) const GRANT_REPOSITORY_ACTION: &[&str] =
    &["policy_version", "principal_id", "action", "expires_at"];
/// `revokeRepositoryGrant`
pub(crate) const REVOKE_REPOSITORY_GRANT: &[&str] = &["policy_version"];
