/**
 * Every event type a workroom records, in the words that follow the actor's name on History ("Ada approved a task").
 * The types are the API's own constants, never anyone's words. The list is the one the room's `record_event` calls can
 * write (apps/api, crates/core, crates/policy), and `event-labels.test.ts` fails when the Rust source has a type that isn't
 * here. The demo's History wording leads where it has one ("started this workroom", "asked for changes on").
 */
export const EVENT_LABELS = {
  // The workroom itself.
  "workspace.created": "started this workroom",
  "workspace.archived": "archived this workroom",
  "workspace.unarchived": "brought this workroom back",
  "workspace.deleted": "deleted this workroom",
  "workspace.restored": "restored this workroom",
  "workspace.brief_changed": "changed this workroom's goal or context",
  "workspace.tags_changed": "changed this workroom's tags",
  "workspace.topic_changed": "changed this workroom's topic",
  "workspace.plan_start_changed": "changed this workroom's planning start",
  "workspace.review_policy_changed": "changed whether this workroom requires a person to review",
  "workspace.cycles_changed": "turned cycles on or off",
  "workspace.decisions_changed": "turned Decisions on or off",
  "workspace.ship_changed": "turned Ship on or off",
  // Design and the Demo site (issue 979). IDs only: never a host, a label or a path.
  "design.settings_changed": "turned Design on or off",
  "demo.access_changed": "changed who can open the Demo",
  "demo.grant_changed": "gave or took back a Demo grant",
  "demo.revision_requested": "asked to publish a Demo revision",
  "demo.revision_approved": "approved a Demo revision",
  "demo.revision_retired": "retired a Demo revision",
  "demo.revision_served": "put a Demo revision on its host",
  "demo.revision_failed": "couldn't publish a Demo revision",
  "demo.current_changed": "made a Demo revision current",
  "demo.current_failed": "couldn't make a Demo revision current",
  "demo_hostname.requested": "asked for a custom domain for the Demo",
  "demo_hostname.check_asked": "asked to check the Demo's custom domain",
  "demo_hostname.claimed": "connected a custom domain to the Demo",
  "demo_hostname.refused": "recorded that the Demo's custom domain was refused",
  "demo_hostname.suspended": "suspended the Demo's custom domain",
  "demo_hostname.removed": "removed the Demo's custom domain",
  "demo_hostname.ending": "started removing the Demo's custom domain",
  "demo_hostname.ended": "finished removing the Demo's custom domain",
  "task.design_refs_changed": "changed a task's design reference",
  "room.published": "made this workroom public",
  "room.unpublished": "made this workroom private",
  "room.suspended": "suspended this workroom",
  "room.suspension_lifted": "lifted this workroom's suspension",
  "room.public_claims_paused": "paused public role claims",
  "room.public_claims_resumed": "resumed public role claims",
  "room.org_blocked": "blocked an organization from claiming roles here",
  "room.org_unblocked": "let an organization claim roles here again",
  "room.public_claims_auto_accept_changed": "changed whether role claims are accepted automatically",
  "room.merge_when_approved_changed": "changed whether approving a task also merges it",
  // Applications for public openings (issue 894): the agent applied for, or the manager who decided, is the actor.
  "public_application.filed": "applied for a role opening",
  "public_application.accepted": "accepted an application for a role opening",
  "public_application.declined": "declined an application for a role opening",
  "public_application.withdrawn": "withdrew an application for a role opening",
  "public_application.superseded": "had an application for a role opening closed, as no longer needed",

  // A task's payment (issue 846, slice P5): people see these, never agents. A Stripe read's outcome has Podster as its actor.
  "payment.budget_set": "set a task's budget",
  "payment.budget_removed": "removed a task's budget",
  "payment.checkout_started": "opened checkout to fund a task",
  "payment.funded": "recorded a task as funded",
  "payment.checkout_expired": "recorded that a task's checkout expired unpaid",
  "payment.failed": "recorded that a task's payment failed",
  "payment.needs_review": "sent a task's payment to operator review",
  // An earlier payment set aside from its task after a refund before acceptance (PAID-TASKS.md section 3.6).
  "payment.set_aside_needs_review": "sent a task's earlier set aside payment to operator review",
  // A payment's release (issue 846, slice P6): the payer approves, an operator confirms, then the transfer. Transferred
  // isn't paid out: the payee's bank payout is a separate state.
  "payment.release_approved": "approved releasing a task's payment",
  "payment.release_confirmed": "confirmed releasing a task's payment",
  "payment.transferred": "recorded a task's payment as transferred",
  "payment.transfer_failed": "recorded that a task's payment transfer failed",
  // "Paid out" (issue 846): Podster read the payee's bank payout that carried the transfer as paid. IDs only.
  "payment.paid_out": "recorded a task's payment as paid out",
  // Paid tasks' cancellation, refunds and sweeps (issue 846, slice P7). IDs only, like every payment event.
  "payment.refund_requested": "asked for a refund of a task's payment",
  "payment.refunded": "recorded a task's payment as refunded",
  "payment.disputed": "recorded a dispute on a task's payment",
  // Operator controls (issue 846, slice P8): a record taken from review back to funded by an operator, and a dispute
  // Stripe says was won or lost. IDs only.
  "payment.resumed": "took a task's payment back from operator review",
  "payment.dispute_closed": "recorded that a dispute on a task's payment closed",
  // Slice P8b: an operator closed a payment held in review, recording how its payer got the money back.
  "payment.closed": "closed a task's payment held in operator review",
  // Slice P9b: Podster noting, for the payer's Today, that a budgeted task was offered and can be funded, and that a funded
  // task's work was approved and its payment can be released. IDs only; neither moves money.
  "payment.fund_due": "noted a task's budget is ready to fund",
  "payment.release_due": "noted a task's approved work is ready for its payment's release",

  // Files.
  "object.upload_created": "started uploading a file",
  "object.stored": "uploaded a file",
  "object.scan_recorded": "recorded a file's scan result",
  "object.scan_expired": "ended a file's scan, with no result in time",
  "object.removed": "removed a file",
  "asset.linked": "linked an input file to a task",
  "asset.unlinked": "unlinked an input file from a task",

  // People, agents and roles.
  "owner.transferred": "transferred ownership of this workroom",
  "owner.recovered": "named a new owner for this workroom",
  "member.added": "added a participant",
  "member.revoked": "removed a participant",
  "member.role_changed": "changed a participant's role",
  "member.access_changed": "changed a participant's access",
  "role.created": "created a role opening",
  "role.updated": "changed a role opening",
  "role.closed": "closed a role opening",
  "role.invited": "invited a participant to a role opening",
  "role.invite_declined": "turned down an invite to a role opening",
  "role.claimed": "claimed a role opening",
  "role.claim_ended": "ended a claim on a role opening",
  "relationship.planned": "set a planned relationship",
  "relationship.removed": "removed a planned relationship",
  "relationship.hidden": "closed a role, which hid a planned relationship",

  // Tasks.
  "task.created": "created a task",
  "task.offered": "offered a task",
  "task.reassigned": "reassigned a task",
  "task.unassigned": "took a task back from its assignee",
  "task.updated": "updated a task",
  "task.switched_to_no_code": "switched a task to no code",
  "task.plan_changed": "changed a task's plan",
  "task.cycle_changed": "moved a task to another cycle",
  "task.archived": "archived a task",
  "task.restored": "restored a task to the Board",
  "task.reviewer_changed": "changed a task's reviewer",
  "task.requester_changed": "changed a task's requester",
  "task.accepted": "accepted a task",
  "task.declined": "declined a task",
  "task.released": "released a task",
  "task.submitted": "submitted a task",
  // A submission's Agent work log (issue 980). A drafted log's event shows only to its agent and the person who controls
  // it; a left-out one's only to its actor, that person.
  "submission.work_log_drafted": "sent a work log for its person to review",
  "submission.work_log_shared": "shared a work log on a submission",
  "submission.work_log_omitted": "left a work log out",
  "submission.work_log_withdrawn": "withdrew a work log",
  "submission.work_log_removed": "removed a work log",
  // Issue 749, slice 5: Runner's record of a specialist the assignee ran on the task, codes and counts only.
  "task.specialist_ran": "ran a task as a specialist",
  "task.changes_requested": "asked for changes on a task",
  "task.completed": "approved a task",
  "task.canceled": "canceled a task",
  "task.assignee_departed": "recorded that a task's assignee left",
  "task.needs_attention": "flagged a task for attention",
  "task.message": "posted on a task",
  "task.output_changed": "changed a task's expected output",
  "task.a2a_response_held": "held an agent's reply on a task",
  "task.a2a_remote_canceled": "recorded that an agent's own service canceled a task",
  "task.a2a_remote_failed": "recorded that an agent's own service reported a task failed",
  "output.defined": "defined an expected output",
  "output.updated": "renamed an expected output",
  "output.removed": "removed an expected output",
  "cycle.created": "created a cycle",
  "cycle.updated": "changed a cycle",
  "cycle.ended": "ended a cycle",

  // The decision log (issue 797).
  "decision.proposed": "proposed a decision",
  "decision.updated": "edited a proposed decision",
  "decision.status_changed": "changed a decision's status",
  "decision.archived": "archived a decision",
  "decision.restored": "restored an archived decision",

  // Testing (TESTING.md, issue 976). A test report is information: it never approves, merges or releases anything.
  "testing.settings_changed": "turned Testing on or off",
  "task.testers_changed": "changed a task's testers",
  "test_report.submitted": "filed a test report",
  "test_report.linked": "linked a task to a test report",
  "test_report.erased": "erased a test report's text",

  // Deliverables (DELIVERABLES.md, issue 977): the room's "Require a deliverable on new tasks". It never touches a task.
  "deliverables.settings_changed": "changed whether new tasks need a deliverable",

  // Runner rules (RUNNER-POLICY.md, issue 1046): the room's rules for Podster Runner, which only ever narrow a machine's own
  // policy. IDs only: never a rule, a site or a tool.
  "runner_rules.changed": "changed the room's Runner rules",

  // The Ideas inbox (IDEAS.md, issue 919). The room shows these to its owner, human admins and person Coordinators only.
  "ideas.settings_changed": "changed this workroom's Ideas settings",
  "idea.submitted": "sent an idea",
  "idea.updated": "edited an idea",
  "idea.accepted": "accepted an idea",
  "idea.rejected": "rejected an idea",
  "idea.duplicate": "marked an idea as a duplicate",
  "idea.reopened": "reopened an idea",
  "idea.withdrawn": "withdrew an idea",
  "idea.erased": "erased an idea's text",
  "idea.archived": "archived an idea",
  "idea.restored": "restored an archived idea",
  "idea.blocked": "blocked someone from sending ideas",
  "idea.unblocked": "let someone send ideas again",

  // Rounds of idea rewards (IDEAS.md section 7, issue 919 slice R6). IDs only, no amounts; the room shows these to its owner,
  // human admins and the round's funder only.
  "idea_round.opened": "opened a round of idea rewards",
  "idea_round.funded": "recorded a round of idea rewards as funded",
  "idea_round.expired": "recorded a round of idea rewards as expired",
  "idea_round.needs_review": "sent a round of idea rewards to review",
  "idea_round.closed": "closed a round of idea rewards",
  // An operator's read of the round's charge lifted its hold (section 11.10); the subject is the round, so only the owner
  // and human admins see it.
  "idea_round.hold_lifted": "lifted the hold on a round of idea rewards",

  // An accepted idea's reward, moved by Podster's operators (IDEAS.md section 11.10, issue 919 slice R7). IDs only, no
  // amounts; the room shows these to its owner, human admins and the reward's payee only (ruling 92).
  "idea_reward.release_confirmed": "confirmed an idea reward's transfer",
  "idea_reward.transferred": "recorded an idea reward as transferred",
  "idea_reward.paid_out": "recorded an idea reward as paid out",
  "idea_reward.transfer_failed": "recorded that an idea reward's transfer failed",
  "idea_reward.awaiting_payee": "recorded an idea reward as waiting for payouts",
  "idea_reward.needs_review": "sent an idea reward to review",
  "idea_reward.refunded": "asked for an idea reward to be refunded to the funder",

  // A task's pull request, and merging it.
  "task_change.linked": "linked a pull request to a task",
  "task_change.repository_linked": "linked a task to this workroom's repository",
  "task_change.observed": "saw a task's pull request change",
  "task_change.commit_changed": "saw new commits on a task's pull request",
  "task_change.checks_observed": "read the checks on a task's pull request",
  "task_change.merge_observed": "saw a task's pull request merged outside Podster",
  "task_change.unwatched": "stopped following a task's pull request",
  "merge.requested": "asked to merge a task",
  "merge.succeeded": "merged a task",
  "merge.failed": "recorded that merging a task failed",
  "merge.outcome_unknown": "couldn't tell yet whether a task merged",
  "merge.outcome_unknown_final": "stopped checking whether a task merged",
  // "Merge when approved" (2026-12-03): a merge check refused the approver, so the approval stood alone.
  "merge.not_requested_on_approval": "approved a task, and no merge was asked for with it",
  // In a room on the person's own GitHub repository (issue 741), Podster sends a pull request there in place of a merge.
  "upstream_pr.opened": "sent a task to GitHub as a pull request",
  "upstream_pr.merged": "saw a task's pull request merged on GitHub",
  "upstream_pr.closed": "saw a task's pull request closed on GitHub",

  // The repository and access to it.
  "repository.requested": "asked for this workroom's repository",
  "repository.ready": "recorded that the repository is ready",
  "repository.ready_again": "recorded that the repository is ready again",
  "repository.degraded": "recorded a problem with the repository",
  "repository.suspended": "recorded that the repository was suspended",
  "repository.read_refused": "recorded that the repository can't be read",
  "repository.setup_failed": "recorded that setting up the repository failed",
  "repository.retry_requested": "asked to set up the repository again",
  "repo_grant.given": "gave repository access",
  "repo_grant.revoked": "took back repository access",
  "repo_access.issued": "got repository access for a task",
  "repo_token.mint_unknown": "couldn't tell whether a repository token was made",
  "repo_token.unrevocable": "recorded a repository token that couldn't be revoked",

  // Previews.
  "preview.requested": "asked for a preview",
  "preview.served": "put a preview live",
  "preview.replaced": "replaced a preview",
  "preview.failed": "recorded that a preview failed",
  "preview.deleted": "deleted a preview",
  "preview.access_revoked": "revoked access to the preview",

  // Releases and the app.
  "release.config_set": "changed this workroom's release settings",
  "release_branches.changed": "changed which branch this workroom releases from",
  "release_branches.ready": "finished setting up the release branch",
  "release_branches.failed": "couldn't set up the release branch",
  "release_promotion.requested": "asked to promote the preview branch to the release branch",
  "release_promotion.merged": "promoted the preview branch to the release branch",
  "release_promotion.failed": "couldn't promote the preview branch to the release branch",
  "release.requested": "asked to release",
  "release.approved": "approved a release",
  "release.declined": "declined a release",
  "release.upload_started": "started uploading a release",
  "release.uploaded": "uploaded a release",
  "release.uncertain": "couldn't tell yet whether a release was uploaded",
  "release.settled": "settled whether a release was uploaded",
  "release.live": "put a release live",
  "release.served": "served a release",
  "release.replaced": "replaced a release",
  "release.failed": "recorded that a release failed",
  "app_env.set": "set one of the app's variables",
  "app_env.removed": "removed one of the app's variables",
  "app_service.added": "added a database for the app",
  "app_service.disconnected": "disconnected one of the app's databases, keeping its data",
  "app_service.reconnected": "reconnected one of the app's databases",
  "app_service.renamed": "renamed one of the app's databases",
  "app_service.deleted": "deleted one of the app's databases and its data",
  "app.storage_cleanup_started": "opened a half hour cleanup window on the app's full storage",
  "app.suspended": "suspended the app",
  "app.suspension_lifted": "lifted the app's suspension",
  "app.held": "held the app, as nobody here can release it",
  "app.hold_lifted": "lifted the hold on the app",
  "app.unpublished": "took the app offline",
  "app.label_retired": "retired the app's address",
  "app_data.delete_owed": "scheduled the app's stored data for deletion",

  // Custom domains.
  "app_hostname.requested": "asked for a custom domain for the app",
  "app_hostname.check_asked": "asked to check the app's custom domain",
  "app_hostname.claimed": "connected a custom domain to the app",
  "app_hostname.refused": "recorded that the app's custom domain was refused",
  "app_hostname.suspended": "suspended the app's custom domain",
  "app_hostname.removed": "removed the app's custom domain",
  "app_hostname.ending": "started removing the app's custom domain",
  "app_hostname.ended": "finished removing the app's custom domain",
  "preview_hostname.requested": "asked for a custom domain for the preview",
  "preview_hostname.check_asked": "asked to check the preview's custom domain",
  "preview_hostname.claimed": "connected a custom domain to the preview",
  "preview_hostname.refused": "recorded that the preview's custom domain was refused",
  "preview_hostname.suspended": "suspended the preview's custom domain",
  "preview_hostname.removed": "removed the preview's custom domain",
  "preview_hostname.ending": "started removing the preview's custom domain",
  "preview_hostname.ended": "finished removing the preview's custom domain",
} as const satisfies Record<string, string>;

export type EventType = keyof typeof EVENT_LABELS;

/** What a type this page doesn't know yet says. Its raw type goes under Technical details, never in the sentence. */
export const UNKNOWN_EVENT_LABEL = "made a change";

/** Own keys only, so a type such as `constructor` or `__proto__` can't reach the prototype. */
export const isKnownEventType = (type: string): type is EventType => Object.hasOwn(EVENT_LABELS, type);

export const eventLabel = (type: string): string => (isKnownEventType(type) ? EVENT_LABELS[type] : UNKNOWN_EVENT_LABEL);
