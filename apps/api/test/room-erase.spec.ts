import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// What a deleted room's erasure empties, 7 days on (decision 276; room_delete.rs `erase_if_due`), held against the room's
// real schema rather than a list someone remembered to update:
//
// - completeness: every table of a fully migrated room is either erased or in KEPT below, with the reason it stays;
// - the lists: everything the erasure emptied before each feature got its own `ERASED` list (main at 262b554b) is still
//   emptied, and anything more is in ADDED_SINCE_FEATURE_LISTS or a table a migration file (steps 117 on) made;
// - order: each table is emptied before any table it names, read from the schema's foreign keys, and a room holding a row
//   on both sides of every such reference erases with foreign keys enforced.
//
// A migration that adds a table either adds it to its feature's `ERASED` list (or the core list in room_delete.rs) or
// adds it to KEPT here, sorted, with its reason. A table that names an erased one gets a seed row in SEEDS.

const BINDINGS = env as any;
let key: any;
const ORG = "org_er_room";
const OWNER = { id: "per_er_owner", org: ORG };
const NAME = "Erase check";

/**
 * Every table the erasure keeps, sorted, and why. What a deleted room's alarm still needs to take its app, previews and
 * hostnames down, the outboxes it still drains, and ID-only records.
 */
const KEPT: Record<string, string> = {
  access_grant: "each participant's grant scopes, by ID; the delete ended every place",
  app_label: "the app's labels, which the takedown still names (release and serve records)",
  app_label_approval: "a label's approval, by ID, which the takedown still reads",
  app_service_deletion: "each billed database owed its deletion, IDs only (issue 892)",
  app_service_resource: "each database's record, IDs only, so a billed database is never forgotten (issue 892)",
  app_storage_flag: "a label's storage-cap key outside the room, by label only, kept until the size job has removed it (issue 892)",
  app_store: "the app's stores, which the takedown deletes after the erasure",
  audit_event: "the room's record, IDs only; the erasure clears what it kept beside each entry",
  copy_retirement: "a working copy's retirement, the record the erasure leaves (slice E8)",
  custom_hostname_role: "a custom hostname's role, which the takedown removes",
  custom_marker: "a custom hostname's marker, which the takedown removes",
  demo_config: "the Demo's configuration, naming the scripts the takedown removes (issue 979)",
  demo_custom_host: "the custom Demo hostname's host and applier, which the takedown still needs before the claim is freed (step 119)",
  demo_custom_marker: "the custom Demo hostname's marker check, codes only, which the takedown's applier still reads (step 121)",
  demo_job: "the Demo's jobs, owed their takedown whether or not the room is deleted (step 113)",
  demo_orphan: "the Demo's orphaned scripts, each removed by its own job (step 115)",
  demo_revision: "the Demo's revisions: IDs, a commit and a label, for the takedown (issue 979)",
  demo_rewrite: "the Demo's rewrite job (step 114)",
  demo_suspension: "a Demo label's suspension, kept as an app label's is, so a restored room is still held",
  event: "events are IDs only and stay as the room's record",
  event_changed_fields: "which fields an update changed, by name only, beside its event, which stays",
  hostname_provider: "a hostname's provider record, which the takedown removes",
  hostname_recheck: "a hostname's recheck job",
  hostname_request: "the room's hostnames, which the takedown removes",
  index_outbox: "the membership index's outbox, which the alarm still drains",
  member: "who held a place, IDs and roles; the delete ended every place",
  merge_public_ack: "a task's public-merge acknowledgement, a task ID and a time",
  org_revocation: "an organization's revocation, an ID and a time",
  outbox: "deliveries the alarm still drains, IDs only",
  outbox_idea_notice: "idea notices the alarm still drains, IDs only",
  outbox_notice: "notices the alarm still drains, IDs only",
  payment_ledger_close_owed: "a payment's owed ledger write, by ID, for the operator's ledger",
  payment_ledger_order: "a payment's ledger sequence, by ID",
  payment_ledger_reopen_owed: "a payment's owed ledger reopen, by ID",
  preview_access_ask: "times of preview access asks, a rate count",
  preview_apply: "a preview slot's apply job, which the takedown still needs",
  preview_merge_check: "a preview's merge check, by release ID",
  preview_merge_mark: "a preview's merge mark, by release ID",
  preview_slot: "the room's preview slots, which the takedown removes",
  principal_fence: "an agent's generation fence, by ID",
  provider_delivery: "the provider's webhook deliveries, a hash and times, for replay protection",
  provider_grant: "repository grants, by ID, which the delete revoked",
  public_claim_block: "an organization blocked from public claims, by ID",
  public_index_outbox: "the discovery index's outbox, which the alarm still drains for the tombstone",
  release: "the app's releases, which the takedown names",
  release_bookkeeping: "the release job's failure count",
  release_build: "a release's build record, for the takedown",
  release_build_storage: "a release's build storage, for the takedown",
  release_config: "a release's configuration, for the takedown",
  release_drive_failure: "the release driver's failure count",
  release_environment: "a release's environment, for the takedown",
  release_from_preview: "a release made from a preview, by ID",
  release_hold: "the release hold",
  release_job: "a release's job, for the takedown",
  release_requester: "who asked for a release, by ID",
  release_rollback: "a release's rollback, by ID",
  release_script_kind: "a release script's kind, for the takedown",
  release_services: "what a release was bound to, IDs only once erased, so the deletion job still holds a database (PR 994)",
  release_store_binding: "a release's store bindings, for the takedown",
  release_switch_applied: "the release switch's state",
  release_uncertain: "a release whose outcome is unknown, for the takedown",
  release_upload: "a release's upload, for the takedown",
  release_upload_attempt: "a release upload's attempts, for the takedown",
  repo_read: "repository read times, a rate count",
  room_deletion: "the deletion's own record, which says when the erasure ran",
  room_slot_owed: "the organization's room slot, owed back",
  room_track_record: "approved work as ID-only lines (decision 276)",
  schema_version: "the room's schema version",
  script_delete: "scripts owed their deletion, for the takedown",
  serve_apply: "the serve job, for the takedown",
  serve_retired: "retired serve entries, for the takedown",
  serve_state: "what the room serves, for the takedown",
  storage_sweep: "the storage sweep, which purges every file the erasure removed",
  stored_object: "each file's record, renamed to '' and removed by the erasure, so the sweep purges its bytes",
  task_specialist_run: "a specialist run, by event ID",
  unpublish: "the app's unpublish, for the takedown",
  workspace: "the room's own row: the erasure clears its name, goal and context, and it says the room is deleted",
  // Made only when needed, outside the migrations, so a fully migrated room may not have them yet.
  agent_init_abandoned: "an abandoned agent set-up's marker",
  held_access: "fences and departures held while a migration fails, IDs only (held.rs)",
  migration_failure: "the migration failure count (held.rs)",
};
/** KEPT tables a fully migrated room needn't have yet. */
const LAZY = new Set(["agent_init_abandoned", "held_access", "migration_failure"]);

/**
 * Tables the erasure empties that it didn't on main at 262b554b, and why (PR 1053's lifecycle review). Sorted.
 */
const ADDED_SINCE_FEATURE_LISTS: Record<string, string> = {
  preview_session: "names who viewed the room's preview, and expired rows are only deleted lazily",
  repo_token: "defence in depth: every token has expired by the erasure, and repo_token_upkeep deletes each within an hour",
  repo_token_mint: "names the agent each token was minted for",
};

/** What the erasure emptied, in order, before each feature got its own list (main at 262b554b). Never edited. */
const ERASED_BEFORE_FEATURE_LISTS = [
  "app_env", "app_env_state", "app_env_change", "release_env", "app_service", "app_service_state", "app_service_change",
  "message", "submission_file", "artifact", "submission_work_log", "submission", "task_dependency", "task_plan_change",
  "task_change", "merge_request", "a2a_held", "a2a_attempt", "handoff", "relationship", "role_invite", "role_claim",
  "work_role_catalog", "work_role", "expected_output_version", "expected_output", "asset_link", "invitation_invitee",
  "invitation_agent", "invitation", "idempotency", "denial", "task_cycle_change", "task_cycle", "cycle", "cycle_settings",
  "upstream_pr", "task_base", "repo_request_source", "repo_request_attempt", "repo_request", "upstream_check",
  "repo_link_source", "repo_link", "room_tag", "task_key", "task_key_board", "decision_status_change", "decision_archive",
  "decision", "decision_settings", "task_archive", "task_no_code", "release_branch_move", "release_branches",
  "release_promotion", "release_candidate", "release_promotion_job", "release_branch_setup", "ship_setting",
  "public_application", "public_claim_setting", "task_payment_funding", "task_payment_checkout_call", "task_payment_review",
  "task_payment_transfer", "task_payment_refund", "task_payment_refund_earlier", "task_payment_acceptance",
  "task_payment_review_cause", "task_payment_resume", "task_payment_refund_watch", "task_payment_close", "task_payment_agent",
  "task_payment_remainder", "task_payment", "agent_controller", "merge_approval_setting", "specialist_grant",
  "task_specialist", "task_from_idea", "idea_attachment", "idea_status_change", "idea_agent_controller", "idea", "idea_block",
  "idea_settings", "idea_agent_settings", "qa_report_task", "qa_report_evidence", "qa_report_item", "qa_report",
  "task_tester", "testing_setting", "task_design_ref", "demo_grant", "design_setting", "task_deliverable",
  "deliverable_setting", "task", "task_input_author", "task_input_text", "task_requester_org",
];

// A row on both sides of every reference to an erased table, so the order test meets each one.
const T = "tsk_er_kept";
const P = OWNER.id;
const A = "agt_er_member";
const PAY = `pay_${"e1".repeat(16)}`;
const QA = `trp_${"e2".repeat(16)}`;
const hex = (c: string, n = 40) => c.repeat(n);
const SEEDS = [
  `INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('${T}', 'SECRET title', 'SECRET', '${P}', '${A}', '${P}', 'completed', 3, 1, 7)`,
  `INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES ('${T}', 1, 2, 'SECRET note', '${A}', '${ORG}', 1)`,
  `INSERT INTO submission_work_log (task_id, submission_no, source, state, reported_json, has_excerpts, controller_id, attached_by, attached_at, shared_by, shared_at, version) VALUES ('${T}', 1, 'mcp', 'shared', '{"instructions":["SECRET item"],"choices":[],"checked":[],"unverified":[]}', 0, '${P}', '${A}', 1, '${P}', 2, 2)`,
  `INSERT INTO task_archive (task_id, archived_by, archived_at) VALUES ('${T}', '${P}', 8)`,
  `INSERT INTO task_base (task_id, base_sha, recorded_at) VALUES ('${T}', '${hex("b")}', 1)`,
  `INSERT INTO task_no_code (task_id) VALUES ('${T}')`,
  `INSERT INTO task_key (task_id, number) VALUES ('${T}', 1)`,
  `INSERT INTO task_specialist (task_id, assignee_id, specialist, set_by, set_at) VALUES ('${T}', '${A}', 'reviewer', '${P}', 1)`,
  `INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES ('${T}', '${A}', '${P}', 1)`,
  `INSERT INTO task_deliverable (task_id, types, text, written_at) VALUES ('${T}', 'decision,other', 'SECRET deliverable', 5)`,
  `INSERT INTO upstream_pr (task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at) VALUES ('${T}', 1, 12, '${hex("a")}', 'open', 1, 1)`,
  `INSERT INTO cycle (id, name, goal, start_date, end_date, version, created_by, created_at, updated_at) VALUES ('cyc_er_1', 'SECRET name', 'SECRET goal', '2026-11-23', '2026-11-27', 1, '${P}', 1, 1)`,
  `INSERT INTO task_cycle (task_id, cycle_id, set_by, set_at) VALUES ('${T}', 'cyc_er_1', '${P}', 1)`,
  // One record superseding the other, so the erasure clears a record that names another.
  ...([["dec_er_new", 2, "accepted", "NULL"], ["dec_er_old", 1, "superseded", "'dec_er_new'"]] as const).map(([id, number, status, by]) =>
    `INSERT INTO decision (id, category, number, title, status, context, drivers, options, outcome, rationale, consequences, deciders_json, task_ids_json, references_json, superseded_by, author_id, version, created_at, updated_at) VALUES ('${id}', 'architecture', ${number}, 'SECRET title', '${status}', 'SECRET context', '', '', 'SECRET outcome', 'r', 'c', '["SECRET decider"]', '["${T}"]', '[]', ${by}, '${P}', 2, 1, 1)`),
  `INSERT INTO decision_status_change (decision_id, actor_id, old_status, new_status, superseded_by, created_at) VALUES ('dec_er_old', '${P}', 'accepted', 'superseded', 'dec_er_new', 1)`,
  `INSERT INTO decision_archive (decision_id, archived_by, archived_at) VALUES ('dec_er_old', '${P}', 1)`,
  // One idea a duplicate of the other, so the erasure clears an idea that names another.
  `INSERT INTO idea (id, number, title, description, status, submitter_id, task_id, version, created_at, updated_at) VALUES ('idea_er_1', 1, 'SECRET idea', 'SECRET description', 'accepted', '${A}', '${T}', 2, 1, 1)`,
  `INSERT INTO idea (id, number, title, description, status, submitter_id, duplicate_of_idea, version, created_at, updated_at) VALUES ('idea_er_2', 2, 'SECRET again', 'SECRET', 'duplicate', '${A}', 'idea_er_1', 2, 1, 1)`,
  `INSERT INTO idea_attachment (idea_id, asset_id) VALUES ('idea_er_1', 'ast_er_1')`,
  `INSERT INTO idea_status_change (idea_id, actor_id, old_status, new_status, created_at) VALUES ('idea_er_1', '${P}', 'new', 'accepted', 1)`,
  `INSERT INTO idea_agent_controller (idea_id, controller_id) VALUES ('idea_er_1', '${P}')`,
  `INSERT INTO task_from_idea (idea_id, task_id, linked_at) VALUES ('idea_er_1', '${T}', 1)`,
  // A person's accepted idea, paid from a closed round: only final records are erased (issue 919, step idea_rewards).
  `INSERT INTO idea (id, number, title, description, status, submitter_id, task_id, version, created_at, updated_at) VALUES ('idea_er_3', 3, 'SECRET paid', 'SECRET', 'accepted', 'per_er_sender', '${T}', 2, 1, 1)`,
  `INSERT INTO idea_round (id, funder_id, base_minor, budget_minor, currency, payment_method, status, version, funded_minor, committed_minor, received_minor, checkout_session_id, payment_intent_id, charge_id, refund_id, refund_minor, refund_status, close_reason, opened_at, funded_at, closes_at, closed_at, updated_at) VALUES ('ird_${hex("3", 32)}', '${P}', 1000, 5000, 'usd', 'card', 'closed', 4, 5000, 1000, 5000, 'cs_er', 'pi_er', 'ch_er', 're_er', 4000, 'refunded', 'owner', 1, 2, 3, 4, 4)`,
  `INSERT INTO idea_reward (id, idea_id, round_id, payee_person_id, line_state, shown_minor, final_minor, currency, status, version, committed_by, committed_at, release_confirmed_by, release_confirmed_at, payee_account_id, transfer_id, transferred_at, payout_status, created_at, updated_at) VALUES ('irw_${hex("4", 32)}', 'idea_er_3', 'ird_${hex("3", 32)}', 'per_er_sender', 'promised', 1000, 1000, 'usd', 'paid_out', 5, '${P}', 2, 'per_er_operator', 3, 'acct_er', 'tr_er', 3, 'paid', 1, 3)`,
  `INSERT INTO qa_report (id, task_id, task_version, criteria_text, criteria_sha256, reporter_id, reporter_kind, by_assignee, method, overall, target_kind, commit_sha, commit_match, notes, created_at) VALUES ('${QA}', '${T}', 3, '- SECRET criterion', '${hex("e", 64)}', '${A}', 'person', 1, 'manual', 'fail', 'commit', '${hex("c")}', 'merge', 'SECRET notes', 2)`,
  `INSERT INTO qa_report_item (report_id, item_no, item_sha256, result, note) VALUES ('${QA}', 1, '${hex("f", 64)}', 'failed', 'SECRET note')`,
  `INSERT INTO qa_report_evidence (report_id, seq, link) VALUES ('${QA}', 1, 'https://SECRET.example/run')`,
  `INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES ('${QA}', '${T}', 'bug', '${A}', 2)`,
  `INSERT INTO qa_report_file (asset_id, task_id, report_id) VALUES ('ast_er_qa', '${T}', '${QA}')`,
  `INSERT INTO repo_request (id, state, name, visibility, attempt, provider_name, requested_by, requested_at, updated_at) VALUES ('rr_er_1', 'failed', 'app', 'public', 1, 'app', '${P}', 1, 1)`,
  `INSERT INTO repo_request_source (request_id, upstream_repo_id, upstream_installation_id, upstream_full_name) VALUES ('rr_er_1', 5, 6, 'someone/SECRET-repo')`,
  `INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, updated_at) VALUES ('rl_er_1', 'rr_er_1', 'github', 77, 8, 'podsterdev/SECRET-app', 'public', 'main', 'failed', '${P}', 1, 1)`,
  `INSERT INTO repo_link_source (link_id, source) VALUES ('rl_er_1', 'managed')`,
  `INSERT INTO upstream_check (link_id, checked_at) VALUES ('rl_er_1', 1)`,
  // F-6's backfill record (ruling 130): names the link, so the erasure empties it first.
  `INSERT INTO repo_link_branch_rules (link_id, branch_rules_at, failed_passes) VALUES ('rl_er_1', NULL, 2)`,
  // A secret (APP-ENV.md section 4): its sealed row names its variable, so the erasure empties it first.
  `INSERT INTO app_env (name, kind, preview_mode, change_no, set_by, updated_at) VALUES ('ER_SECRET', 'secret', 'same', 1, '${P}', 1)`,
  `INSERT INTO app_env_sealed (name, sealed_value, written_version) VALUES ('ER_SECRET', 'v1:${hex("a", 16)}:${hex("0", 56)}', 1)`,
  `INSERT INTO invitation (id, role, token_hash, expires_at, status, created_by, created_at) VALUES ('inv_er_agent', 'member', '${hex("1", 64)}', 9, 'revoked', '${P}', 1)`,
  `INSERT INTO invitation_agent (invitation_id, agent_id) VALUES ('inv_er_agent', '${A}')`,
  `INSERT INTO invitation_decline (invitation_id, org_id) VALUES ('inv_er_agent', '${ORG}')`,
  `INSERT INTO invitation (id, role, token_hash, expires_at, status, created_by, created_at) VALUES ('inv_er_person', 'member', '${hex("2", 64)}', 9, 'revoked', '${P}', 1)`,
  `INSERT INTO invitation_invitee (invitation_id, kind, email) VALUES ('inv_er_person', 'person', 'SECRET@example.com')`,
  `INSERT INTO runner_rules (singleton, revision, schema, require_attended, tools, network, outputs_review, max_run_minutes, updated_at) VALUES (1, 2, 1, 1, 'read,search', 'secret.example.com', 1, 30, 1)`,
  `INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, updated_at) VALUES ('${A}', 1, 2, 'rules_invalid', 1)`,
  // A held marker (ruling 105's amendment): the erasure empties it with the rules.
  `INSERT INTO runner_rules_held (agent_id, first_held_at, last_held_at, last_held_revision) VALUES ('${A}_held', 1, 2, 2)`,
  // An open site request and a declined one (issue 1046, RUNNER-POLICY.md 12.7): the erasure empties both.
  `INSERT INTO runner_site_request (id, agent_id, task_id, run_id, host, room_lists, state, created_at, expires_at) VALUES ('srq_${hex("5", 32)}', '${A}', '${T}', '123e4567-e89b-42d3-a456-426614174000', 'secret.example.com', 'listed', 'open', 1, 9999999999999)`,
  `INSERT INTO runner_site_request (id, agent_id, task_id, run_id, host, room_lists, state, created_at, expires_at, closed_at) VALUES ('srq_${hex("6", 32)}', '${A}', '${T}', '123e4567-e89b-42d3-a456-426614174001', 'secret.example.org', 'not_listed', 'declined', 1, 9999999999999, 2)`,
  `INSERT INTO work_role (id, title, responsibilities, capacity, preset, created_by, created_at) VALUES ('wr_er_1', 'SECRET role', 'SECRET', 1, 'custom', '${P}', 1)`,
  `INSERT INTO work_role_catalog (role_id, catalog_id) VALUES ('wr_er_1', 'reviewer')`,
  `INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, funded_at, release_approved_by, release_approved_at, release_confirmed_by, release_confirmed_at, transferred_at, created_at, updated_at) VALUES ('${PAY}', '${T}', '${P}', 'per_er_payee', 2500, 'usd', 0, 'paid_out', 7, 2, '${P}', 3, 'per_er_payee', 4, 5, 1, 7)`,
  `INSERT INTO task_payment_funding (payment_id, checkout_attempt) VALUES ('${PAY}', 1)`,
  `INSERT INTO task_payment_checkout_call (payment_id, attempt, sent, refused) VALUES ('${PAY}', 1, 1, 0)`,
  `INSERT INTO task_payment_review (payment_id, submission_no, reviewer_id, reviewer_person, reviewed_at) VALUES ('${PAY}', 1, '${P}', '${P}', 3)`,
  `INSERT INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES ('${PAY}', 1, 4, 'created', 5)`,
  `INSERT INTO task_payment_refund (payment_id, cause, requested_by, requested_at, attempt, first_called_at, next_call_at, outcome, refund_id, updated_at) VALUES ('${PAY}', 'operator', '${P}', 3, 2, 3, NULL, 'failed', NULL, 3)`,
  `INSERT INTO task_payment_refund_earlier (payment_id, attempt, cause, requested_by, outcome, refund_id, ended_at) VALUES ('${PAY}', 1, 'operator', '${P}', 'failed', NULL, 3)`,
  `INSERT INTO task_payment_acceptance (payment_id, accepted_at) VALUES ('${PAY}', 2)`,
  `INSERT INTO task_payment_review_cause (payment_id, cause, set_at) VALUES ('${PAY}', 'payment_failed_after_funding', 3)`,
  `INSERT INTO task_payment_resume (payment_id, seq, operator_id, reason, ended_review, at) VALUES ('${PAY}', 1, 'per_er_op', 'reviewed', 'funded_thirty_days', 3)`,
  `INSERT INTO task_payment_refund_watch (payment_id, refunded_at, watch_until) VALUES ('${PAY}', 3, 4)`,
  `INSERT INTO task_payment_close (payment_id, operator_id, reason, ended_review, finding, transfer, closed_at) VALUES ('${PAY}', 'per_er_op', 'reviewed', 'refunded_outside_podster', 'charge_refunded', 'made', 6)`,
  `INSERT INTO task_payment_agent (payment_id, agent_id, controller_since, locked_at) VALUES ('${PAY}', '${A}', 1, 2)`,
  `INSERT INTO task_payment_remainder (payment_id, attempt, operator_id, charge_minor, lost_minor, refunded_minor, amount_minor, requested_at) VALUES ('${PAY}', 2, 'per_er_op', 2500, 1000, 0, 1500, 6)`,
];

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `er-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray() as any[]);

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

/** A fully migrated room, its alarms the test's. */
async function room() {
  const made = await api("POST", "/v1/workspaces", { name: NAME });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
  return id;
}

/** Every table the erasure empties, in its order, from the test build's route. */
async function erased(): Promise<string[]> {
  const res = await SELF.fetch("https://api.internal/test/room-erased-tables");
  expect(res.status).toBe(200);
  return ((await res.json()) as { erased: string[] }).erased;
}

/** The room's own tables: not SQLite's, the runtime's, or a test build's (`test_*`, `fail_migration*`). */
const tablesOf = async (id: string): Promise<string[]> =>
  (await all(id, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"))
    .map((row) => row.name as string)
    .filter((name) => !/^(sqlite_|_cf_|test_|fail_migration)/.test(name));

/**
 * Each reference from one table to another: the table holding it and the table it names, read from each table's own
 * `REFERENCES` clauses, since the runtime refuses `pragma_foreign_key_list`.
 */
const referencesOf = async (id: string): Promise<{ from: string; to: string }[]> =>
  (await all(id, "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL")).flatMap((row) =>
    [...(row.sql as string).matchAll(/\bREFERENCES\s+"?(\w+)"?/gi)].map((found) => ({ from: row.name as string, to: found[1] })));

/** Tables a room migration file (steps 117 on) makes. */
function tablesMadeByFiles(): Set<string> {
  const steps = JSON.parse(BINDINGS.TEST_ROOM_STEPS) as Record<string, { sql: string }>;
  const made = new Set<string>();
  for (const { sql } of Object.values(steps)) for (const found of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)) made.add(found[1]);
  return made;
}

describe("a deleted room's erasure", () => {
  it("empties or keeps, with a reason, every table of a fully migrated room", async () => {
    const id = await room();
    const tables = await tablesOf(id);
    const order = await erased();
    const erasedSet = new Set(order);
    expect(tables.filter((t) => !erasedSet.has(t) && !(t in KEPT)), "a table neither erased nor in KEPT").toEqual([]);
    expect(order.filter((t) => t in KEPT), "a table both erased and in KEPT").toEqual([]);
    expect(order.filter((t) => !tables.includes(t)), "an erased table the room doesn't have").toEqual([]);
    expect(Object.keys(KEPT).filter((t) => !tables.includes(t) && !LAZY.has(t)), "a KEPT table the room doesn't have").toEqual([]);
    expect(Object.entries(KEPT).filter(([, why]) => why.trim().length < 10).map(([t]) => t), "a KEPT table with no reason").toEqual([]);
    const names = Object.keys(KEPT).filter((t) => !LAZY.has(t));
    expect(names, "KEPT is sorted").toEqual(names.toSorted());
  });

  it("empties everything it emptied before the per-feature lists, once each, and more only for tables added since or made by a migration file", async () => {
    const order = await erased();
    expect(order.filter((t, i) => order.indexOf(t) !== i), "a table erased twice").toEqual([]);
    expect(ERASED_BEFORE_FEATURE_LISTS.filter((t) => !order.includes(t)), "a table no longer erased").toEqual([]);
    const fromFiles = tablesMadeByFiles();
    expect(order.filter((t) => !ERASED_BEFORE_FEATURE_LISTS.includes(t) && !(t in ADDED_SINCE_FEATURE_LISTS) && !fromFiles.has(t)), "an erased table from nowhere").toEqual([]);
    expect(Object.keys(ADDED_SINCE_FEATURE_LISTS).filter((t) => !order.includes(t) || ERASED_BEFORE_FEATURE_LISTS.includes(t)), "a stale addition").toEqual([]);
  });

  it("empties each table before any table it names, and keeps none that names an erased one", async () => {
    const id = await room();
    const order = await erased();
    const late: string[] = [];
    for (const { from, to } of await referencesOf(id)) {
      if (from === to || !order.includes(to)) continue;
      if (!order.includes(from)) late.push(`${from} is kept but names ${to}, which is erased`);
      else if (order.indexOf(from) > order.indexOf(to)) late.push(`${from} is erased after ${to}, which it names`);
    }
    expect(late).toEqual([]);
  });

  it("erases a room holding a row on both sides of every reference to an erased table, with foreign keys enforced", async () => {
    const id = await room();
    const deleted = await api("POST", `/v1/workspaces/${id}/delete`, { policy_version: (await api("GET", `/v1/workspaces/${id}`)).body.policy_version, confirm_name: NAME });
    expect(deleted.status, deleted.text).toBe(200);
    await inRoom(id, (sql) => {
      for (const statement of SEEDS) sql.exec(statement);
    });
    const order = await erased();
    const references = (await referencesOf(id)).filter(({ to }) => order.includes(to));
    const unseeded: string[] = [];
    for (const { from, to } of references) {
      for (const table of [from, to]) if ((await all(id, `SELECT count(*) AS n FROM ${table}`))[0].n === 0) unseeded.push(`${from} -> ${to}: ${table} has no row`);
    }
    expect(unseeded, "SEEDS needs a row on both sides of each reference").toEqual([]);
    // A row out of order is refused: the room enforces its foreign keys, so the erasure's order matters.
    await expect(inRoom(id, (sql) => sql.exec("DELETE FROM task"))).rejects.toThrow(/FOREIGN KEY/);
    const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deletedAt + 7 * 24 * 60 * 60 * 1000);
    });
    await alarmPass(stub(id));
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: deletedAt + 7 * 24 * 60 * 60 * 1000 }]);
    const left: string[] = [];
    for (const table of order) if ((await all(id, `SELECT count(*) AS n FROM ${table}`))[0].n !== 0) left.push(table);
    expect(left, "an erased table still holding rows").toEqual([]);
  });
});
