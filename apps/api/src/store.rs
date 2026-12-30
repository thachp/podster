//! SQLite access for a workspace: schema, row mapping and writes shared by commands.
use crate::error::ApiError;
use podster_core::{
    handoff_of, AttentionReason, Decision, EventKind, HandoffKind, Task, TaskField, TaskStatus,
};
use podster_policy::{
    ArtifactScope, Caller, ConversationScope, PrincipalKind, ReviewScope, Role, Scopes, TaskScope,
};
use serde_json::Value;
use std::{cell::RefCell, rc::Rc};
use wasm_bindgen::{closure::Closure, JsCast, JsValue};
use worker::{SqlStorage, SqlStorageValue as V, State};

type R<T> = std::result::Result<T, ApiError>;

/// Steps 1 to 116, frozen: a new step is a file in `src/migrations/room/` (apps/api/build.rs), never an entry here.
/// `.github/scripts/check-migrations.mjs` refuses any change to this list.
///
/// Every step from 48 on must run safely a second time, as tests rewind and re-run steps; apps/api/test/migration-rerun.spec.ts enforces it.
const LEGACY_MIGRATIONS: &[&str] = &["
CREATE TABLE workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_org_id TEXT NOT NULL, owner_person_id TEXT NOT NULL,
  policy_version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE member (principal_id TEXT PRIMARY KEY, kind TEXT NOT NULL, org_id TEXT NOT NULL, role TEXT NOT NULL,
  guest_can_create INTEGER NOT NULL DEFAULT 0, join_generation INTEGER, added_by TEXT NOT NULL, added_at INTEGER NOT NULL,
  revoked_at INTEGER, revocation_reason TEXT, owner_consented_at INTEGER);
CREATE TABLE principal_fence (principal_id TEXT PRIMARY KEY, min_generation INTEGER NOT NULL);
CREATE TABLE invitation (id TEXT PRIMARY KEY, invited_org_id TEXT, role TEXT NOT NULL, guest_can_create INTEGER NOT NULL DEFAULT 0, token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, accepted_by TEXT, accepted_request TEXT, accepted_response TEXT);
CREATE TABLE index_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, principal_id TEXT NOT NULL, org_id TEXT NOT NULL, role TEXT, removed INTEGER NOT NULL);
CREATE TABLE task (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, title TEXT NOT NULL, instructions TEXT NOT NULL,
  acceptance_criteria TEXT, requester_id TEXT NOT NULL, assignee_id TEXT, reviewer_id TEXT NOT NULL, status TEXT NOT NULL,
  version INTEGER NOT NULL, due_at INTEGER, follow_up_of TEXT, has_linked_repository INTEGER NOT NULL DEFAULT 0,
  submission_no INTEGER NOT NULL DEFAULT 0, submission_commit TEXT, assignee_departed INTEGER NOT NULL DEFAULT 0,
  needs_reviewer INTEGER NOT NULL DEFAULT 0, needs_requester INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX task_status ON task (status);
CREATE TABLE submission (task_id TEXT NOT NULL, submission_no INTEGER NOT NULL, task_version INTEGER NOT NULL, note TEXT, commit_sha TEXT,
  submitted_by TEXT NOT NULL, submitted_org TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (task_id, submission_no));
CREATE TABLE artifact (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, submission_no INTEGER NOT NULL, uri TEXT NOT NULL, label TEXT NOT NULL,
  submitted_by TEXT NOT NULL, submitted_org TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX artifact_task ON artifact (task_id, submission_no);
CREATE TABLE message (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, task_id TEXT NOT NULL, sender_id TEXT NOT NULL, sender_org TEXT NOT NULL,
  body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX message_task ON message (task_id, seq);
CREATE TABLE event (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, type TEXT NOT NULL, actor_id TEXT NOT NULL, actor_org TEXT, task_id TEXT,
  reason TEXT, prior_status TEXT, new_status TEXT, task_version INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX event_task ON event (task_id, seq);
CREATE TABLE outbox (event_id TEXT NOT NULL, recipient_principal_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, recipient_principal_id));
CREATE TABLE idempotency (actor_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY (actor_id, key));
CREATE TABLE audit_event (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, actor_kind TEXT NOT NULL, action TEXT NOT NULL, target_id TEXT NOT NULL, outcome TEXT NOT NULL,
  reason_code TEXT, prior_json TEXT, new_json TEXT, policy_version INTEGER NOT NULL, created_at INTEGER NOT NULL);
", "
ALTER TABLE workspace ADD COLUMN owner_left_at INTEGER;
ALTER TABLE workspace ADD COLUMN owner_since INTEGER;
", "
CREATE TABLE org_revocation (org_id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL);
", "
CREATE TABLE denial (day INTEGER NOT NULL, actor_id TEXT NOT NULL, actor_kind TEXT NOT NULL, action TEXT NOT NULL, code TEXT NOT NULL,
  count INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, first_actor_id TEXT NOT NULL, last_actor_id TEXT NOT NULL,
  PRIMARY KEY (day, actor_id, actor_kind, action, code));
CREATE INDEX denial_last_at ON denial (last_at);
", "
UPDATE workspace SET owner_since = created_at WHERE owner_since IS NULL;
INSERT INTO index_outbox (principal_id, org_id, role, removed) SELECT owner_person_id, owner_org_id, 'owner', 0 FROM workspace WHERE owner_left_at IS NOT NULL;
", "
ALTER TABLE workspace ADD COLUMN goal TEXT;
ALTER TABLE workspace ADD COLUMN context TEXT;
ALTER TABLE workspace ADD COLUMN brief_by TEXT;
UPDATE member SET guest_can_create = 0 WHERE role <> 'guest';
UPDATE invitation SET guest_can_create = 0 WHERE role <> 'guest';
CREATE TABLE access_grant (principal_id TEXT PRIMARY KEY, tasks TEXT NOT NULL, artifacts TEXT NOT NULL, conversations TEXT NOT NULL, review TEXT NOT NULL,
  granted_by TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at)
  SELECT principal_id,
    CASE WHEN role = 'guest' AND guest_can_create <> 0 THEN 'own_create' WHEN role = 'guest' THEN 'own' ELSE 'all_create' END,
    CASE WHEN role = 'guest' THEN 'own' ELSE 'all' END,
    CASE WHEN role = 'guest' THEN 'own' ELSE 'all' END,
    'when_named', added_by, added_at
  FROM member;
", "
CREATE TABLE work_role (id TEXT PRIMARY KEY, title TEXT NOT NULL, responsibilities TEXT NOT NULL, capacity INTEGER NOT NULL, preset TEXT NOT NULL,
  is_lead INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE UNIQUE INDEX one_lead ON work_role (is_lead) WHERE is_lead = 1 AND closed_at IS NULL;
CREATE TABLE role_claim (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, principal_id TEXT NOT NULL, status TEXT NOT NULL, claimed_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT,
  copied_preset TEXT NOT NULL, grant_version INTEGER NOT NULL, prior_role TEXT NOT NULL, prior_tasks TEXT NOT NULL, prior_artifacts TEXT NOT NULL, prior_conversations TEXT NOT NULL, prior_review TEXT NOT NULL);
CREATE UNIQUE INDEX one_claim_per_principal ON role_claim (principal_id) WHERE status = 'active';
CREATE INDEX role_claim_role ON role_claim (role_id, status);
CREATE TABLE role_invite (role_id TEXT NOT NULL, principal_id TEXT NOT NULL, invited_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (role_id, principal_id));
CREATE INDEX role_invite_principal ON role_invite (principal_id);
ALTER TABLE invitation ADD COLUMN work_role_id TEXT;
", "
ALTER TABLE workspace ADD COLUMN require_person_review INTEGER NOT NULL DEFAULT 0;
", "
CREATE TABLE handoff (seq INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, task_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX handoff_edge ON handoff (from_id, to_id, kind, created_at);
CREATE INDEX handoff_line ON handoff (from_id, to_id, seq);
CREATE INDEX handoff_task ON handoff (task_id);
CREATE INDEX event_actor ON event (actor_id, created_at);
", "
CREATE TABLE relationship (id TEXT PRIMARY KEY, from_role_id TEXT NOT NULL, to_role_id TEXT NOT NULL, label TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER, ended_by TEXT, end_reason TEXT);
CREATE UNIQUE INDEX relationship_line ON relationship (from_role_id, to_role_id) WHERE ended_at IS NULL;
CREATE INDEX relationship_to ON relationship (to_role_id) WHERE ended_at IS NULL;
CREATE INDEX relationship_shown ON relationship (created_at, id) WHERE ended_at IS NULL;
", "
ALTER TABLE workspace ADD COLUMN plan_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workspace ADD COLUMN plan_changed_at INTEGER;
ALTER TABLE task ADD COLUMN duration_days INTEGER;
CREATE TABLE task_dependency (successor_id TEXT NOT NULL, predecessor_id TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (successor_id, predecessor_id)) WITHOUT ROWID;
CREATE INDEX task_requester ON task (requester_id);
CREATE INDEX task_assignee ON task (assignee_id);
CREATE INDEX task_reviewer ON task (reviewer_id);
CREATE TABLE task_plan_change (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, actor_id TEXT NOT NULL, plan_revision INTEGER NOT NULL, old_duration_days INTEGER, new_duration_days INTEGER, added TEXT NOT NULL, removed TEXT NOT NULL, created_at INTEGER NOT NULL);
", "
ALTER TABLE event ADD COLUMN subject_id TEXT;
", "
ALTER TABLE task ADD COLUMN approved_submission_no INTEGER;
UPDATE task SET approved_submission_no = submission_no WHERE status = 'completed' AND submission_no > 0;
", "
ALTER TABLE workspace ADD COLUMN plan_start_date TEXT;
ALTER TABLE workspace ADD COLUMN plan_timezone TEXT;
", "
CREATE TABLE stored_object (id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, state TEXT NOT NULL, media_type TEXT, object_key TEXT, attempt_id TEXT, token_hash TEXT NOT NULL, uploaded_by TEXT NOT NULL, uploader_json TEXT, created_at INTEGER NOT NULL, upload_expires_at INTEGER NOT NULL, stored_at INTEGER, scanning_since INTEGER);
CREATE INDEX stored_object_space ON stored_object (state, upload_expires_at, size);
", "
ALTER TABLE stored_object ADD COLUMN scan_reason TEXT;
ALTER TABLE stored_object ADD COLUMN scan_sha256 TEXT;
ALTER TABLE stored_object ADD COLUMN scan_database_json TEXT;
ALTER TABLE stored_object ADD COLUMN scanned_at INTEGER;
CREATE INDEX stored_object_scanning ON stored_object (state, scanning_since);
ALTER TABLE workspace ADD COLUMN audit_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audit_event ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
UPDATE audit_event SET seq = policy_version;
UPDATE workspace SET audit_seq = COALESCE((SELECT MAX(seq) FROM audit_event), 0);
CREATE UNIQUE INDEX audit_event_seq ON audit_event (seq);
", "
ALTER TABLE task ADD COLUMN submission_files INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stored_object ADD COLUMN for_task TEXT;
CREATE INDEX stored_object_task ON stored_object (for_task) WHERE for_task IS NOT NULL;
CREATE TABLE submission_file (task_id TEXT NOT NULL, submission_no INTEGER NOT NULL, object_id TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
  label TEXT NOT NULL, submitted_by TEXT NOT NULL, submitted_org TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (task_id, submission_no, object_id)) WITHOUT ROWID;
CREATE INDEX submission_file_object ON submission_file (object_id);
ALTER TABLE task ADD COLUMN left_accepted_at INTEGER;
", "
CREATE TABLE asset_link (task_id TEXT NOT NULL, object_id TEXT NOT NULL, linked_by TEXT NOT NULL, linked_at INTEGER NOT NULL, PRIMARY KEY (task_id, object_id)) WITHOUT ROWID;
CREATE INDEX asset_link_object ON asset_link (object_id, task_id);
", "
ALTER TABLE stored_object ADD COLUMN removed_at INTEGER;
ALTER TABLE stored_object ADD COLUMN removed_by TEXT;
ALTER TABLE stored_object ADD COLUMN removed_by_kind TEXT;
ALTER TABLE stored_object ADD COLUMN removed_from TEXT;
ALTER TABLE stored_object ADD COLUMN attempt_started_at INTEGER;
ALTER TABLE stored_object ADD COLUMN purge_due_at INTEGER;
CREATE INDEX stored_object_abandoned ON stored_object (upload_expires_at) WHERE state = 'uploading';
CREATE INDEX stored_object_purge ON stored_object (purge_due_at) WHERE purge_due_at IS NOT NULL;
CREATE TABLE storage_sweep (id INTEGER PRIMARY KEY CHECK (id = 1), due_at INTEGER, cursor TEXT, cycle_due_at INTEGER, settles_at INTEGER);
INSERT INTO storage_sweep (id, due_at, settles_at) SELECT 1, CASE WHEN EXISTS (SELECT 1 FROM stored_object WHERE object_key IS NOT NULL) THEN CAST(strftime('%s', 'now') AS INTEGER) * 1000 + 3600000 END, CAST(strftime('%s', 'now') AS INTEGER) * 1000 + 3600000;
", "
CREATE TABLE expected_output (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, removed_at INTEGER, removed_by TEXT, current_task_id TEXT, current_submission_no INTEGER, current_approved_at INTEGER);
CREATE INDEX expected_output_shown ON expected_output (created_at, id) WHERE removed_at IS NULL;
CREATE TABLE expected_output_version (seq INTEGER PRIMARY KEY AUTOINCREMENT, output_id TEXT NOT NULL, task_id TEXT NOT NULL, submission_no INTEGER NOT NULL,
  approved_at INTEGER NOT NULL, approved_by TEXT NOT NULL, UNIQUE (output_id, task_id, submission_no));
CREATE INDEX expected_output_history ON expected_output_version (output_id, seq);
ALTER TABLE task ADD COLUMN expected_output_id TEXT;
CREATE INDEX task_expected_output ON task (expected_output_id) WHERE expected_output_id IS NOT NULL;
", "
ALTER TABLE stored_object ADD COLUMN submitted_at INTEGER;
UPDATE stored_object SET submitted_at = (SELECT MIN(s.created_at) FROM submission_file s WHERE s.object_id = stored_object.id) WHERE EXISTS (SELECT 1 FROM submission_file s WHERE s.object_id = stored_object.id);
CREATE INDEX stored_object_unsubmitted ON stored_object (for_task) WHERE for_task IS NOT NULL AND submitted_at IS NULL AND state <> 'removed';
", "
CREATE TABLE a2a_attempt (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, agent_id TEXT NOT NULL, offer_id TEXT NOT NULL, state TEXT NOT NULL,
  queued INTEGER NOT NULL DEFAULT 0, queue_failures INTEGER NOT NULL DEFAULT 0, next_queue_at INTEGER NOT NULL, lease_until INTEGER,
  tries INTEGER NOT NULL DEFAULT 0, endpoint_url TEXT, endpoint_version INTEGER, remote_task_id TEXT, ended_reason TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX a2a_attempt_outbox ON a2a_attempt (next_queue_at) WHERE queued = 0;
CREATE INDEX a2a_attempt_task ON a2a_attempt (task_id, created_at);
", "
ALTER TABLE a2a_attempt ADD COLUMN reading_ended INTEGER NOT NULL DEFAULT 1;
ALTER TABLE a2a_attempt ADD COLUMN read_until INTEGER;
ALTER TABLE a2a_attempt ADD COLUMN next_read_at INTEGER;
ALTER TABLE a2a_attempt ADD COLUMN read_no INTEGER NOT NULL DEFAULT 0;
ALTER TABLE a2a_attempt ADD COLUMN read_queued INTEGER NOT NULL DEFAULT 0;
ALTER TABLE a2a_attempt ADD COLUMN read_queued_at INTEGER;
ALTER TABLE a2a_attempt ADD COLUMN last_read_no INTEGER NOT NULL DEFAULT 0;
ALTER TABLE a2a_attempt ADD COLUMN last_state TEXT;
ALTER TABLE a2a_attempt ADD COLUMN working_seen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE a2a_attempt ADD COLUMN read_ended_reason TEXT;
ALTER TABLE a2a_attempt ADD COLUMN cancel_state TEXT;
CREATE INDEX a2a_attempt_reads ON a2a_attempt (next_read_at) WHERE reading_ended = 0;
CREATE INDEX a2a_attempt_cancels ON a2a_attempt (cancel_state) WHERE cancel_state = 'due';
CREATE TABLE a2a_held (attempt_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, read_no INTEGER NOT NULL, note TEXT, links_json TEXT NOT NULL,
  working_seen INTEGER NOT NULL, created_at INTEGER NOT NULL, dropped_links INTEGER NOT NULL DEFAULT 0);
ALTER TABLE event ADD COLUMN origin TEXT;
ALTER TABLE event ADD COLUMN origin_ref TEXT;
ALTER TABLE audit_event ADD COLUMN origin TEXT;
ALTER TABLE audit_event ADD COLUMN origin_ref TEXT;
ALTER TABLE message ADD COLUMN origin TEXT;
", "
ALTER TABLE a2a_attempt ADD COLUMN kind TEXT NOT NULL DEFAULT 'offer';
ALTER TABLE a2a_attempt ADD COLUMN remote_context_id TEXT;
ALTER TABLE a2a_attempt ADD COLUMN reference_task_id TEXT;
ALTER TABLE a2a_attempt ADD COLUMN reference_context_id TEXT;
", "
ALTER TABLE workspace ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE workspace ADD COLUMN public_handle TEXT;
ALTER TABLE workspace ADD COLUMN published_at INTEGER;
ALTER TABLE workspace ADD COLUMN topic TEXT;
ALTER TABLE workspace ADD COLUMN public_claims_paused INTEGER NOT NULL DEFAULT 0;
ALTER TABLE work_role ADD COLUMN publicly_claimable INTEGER NOT NULL DEFAULT 0;
", "
CREATE TABLE public_index_outbox (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL, pending INTEGER NOT NULL, written TEXT);
INSERT INTO public_index_outbox (id, seq, pending) SELECT 1, COALESCE((SELECT MAX(seq) FROM event), 0), 1 FROM workspace WHERE visibility = 'public';
", "
ALTER TABLE member ADD COLUMN joined_via TEXT;
ALTER TABLE role_claim ADD COLUMN public INTEGER NOT NULL DEFAULT 0;
CREATE TABLE public_claim_block (org_id TEXT PRIMARY KEY, blocked_by TEXT NOT NULL, blocked_at INTEGER NOT NULL);
CREATE INDEX role_claim_public ON role_claim (claimed_at) WHERE public = 1;
", "
ALTER TABLE workspace ADD COLUMN suspended_at INTEGER;
ALTER TABLE workspace ADD COLUMN suspension_reason TEXT;
", "
CREATE TABLE repo_request (id TEXT PRIMARY KEY, singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1), state TEXT NOT NULL, name TEXT NOT NULL, visibility TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0, provider_name TEXT, provider_repo_id INTEGER, reason TEXT, requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE repo_request_attempt (request_id TEXT NOT NULL, attempt INTEGER NOT NULL, provider_name TEXT NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (request_id, attempt)) WITHOUT ROWID;
CREATE TABLE repo_link (id TEXT PRIMARY KEY, singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1), request_id TEXT NOT NULL, provider TEXT NOT NULL, provider_repo_id INTEGER NOT NULL UNIQUE,
  provider_org_id INTEGER NOT NULL, full_name TEXT NOT NULL, visibility TEXT NOT NULL, default_branch TEXT NOT NULL, status TEXT NOT NULL, status_reason TEXT, created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL, verified_at INTEGER, updated_at INTEGER NOT NULL);
CREATE TABLE provider_grant (id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, provider TEXT NOT NULL, provider_repo_id INTEGER NOT NULL, action TEXT NOT NULL, delegated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER, revoked_by TEXT);
CREATE UNIQUE INDEX provider_grant_live ON provider_grant (principal_id, provider_repo_id, action) WHERE revoked_at IS NULL;
CREATE TABLE task_change (task_id TEXT PRIMARY KEY, provider_repo_id INTEGER NOT NULL, pr_number INTEGER NOT NULL, submission_no INTEGER NOT NULL, reviewed_commit_sha TEXT,
  observed_head_sha TEXT, head_observed_at INTEGER, checks_state TEXT, checks_json TEXT, checks_observed_at INTEGER, merge_state TEXT NOT NULL DEFAULT 'not_requested', merge_reason TEXT,
  merge_sha TEXT, merge_requested_by TEXT, merge_requested_at INTEGER, merge_observed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  head_repo_id INTEGER, base_ref TEXT, reviewed_base_sha TEXT, merge_base_sha TEXT, pr_state TEXT, pr_observed_at INTEGER);
CREATE UNIQUE INDEX task_change_pr ON task_change (provider_repo_id, pr_number);
", "
CREATE TABLE provider_delivery (delivery_id TEXT PRIMARY KEY, body_sha256 TEXT NOT NULL, received_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX provider_delivery_expiry ON provider_delivery (expires_at);
CREATE INDEX provider_delivery_body ON provider_delivery (body_sha256);
ALTER TABLE task_change ADD COLUMN nudged_at INTEGER;
ALTER TABLE repo_link ADD COLUMN indexed_at INTEGER;
", "
ALTER TABLE repo_request ADD COLUMN runs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE repo_request ADD COLUMN retry_after INTEGER;
ALTER TABLE repo_request ADD COLUMN job_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE repo_request ADD COLUMN job_not_before INTEGER;
", "
CREATE TABLE repo_token (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, task_id TEXT NOT NULL, grant_id TEXT NOT NULL, provider_repo_id INTEGER NOT NULL,
  state TEXT NOT NULL, lease_until INTEGER, sealed TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, issued_at INTEGER,
  revoke_attempts INTEGER NOT NULL DEFAULT 0, revoke_next_at INTEGER);
CREATE UNIQUE INDEX repo_token_held ON repo_token (agent_id, task_id) WHERE state = 'held';
CREATE UNIQUE INDEX repo_token_minting ON repo_token (agent_id, task_id) WHERE state = 'minting';
CREATE TABLE repo_token_mint (at INTEGER NOT NULL, agent_id TEXT NOT NULL);
CREATE INDEX repo_token_mint_at ON repo_token_mint (at);
", "
ALTER TABLE task_change ADD COLUMN observed_base_sha TEXT;
ALTER TABLE task_change ADD COLUMN read_at INTEGER;
ALTER TABLE task_change ADD COLUMN unchanged_reads INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_change ADD COLUMN merged_by_id INTEGER;
ALTER TABLE task_change ADD COLUMN read_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_change ADD COLUMN not_found_reads INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_change ADD COLUMN unwatched_at INTEGER;
ALTER TABLE task_change ADD COLUMN commit_changed_at INTEGER;
ALTER TABLE task_change ADD COLUMN pr_draft INTEGER;
ALTER TABLE repo_link ADD COLUMN read_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE repo_link ADD COLUMN reads_not_before INTEGER;
CREATE TABLE repo_read (at INTEGER NOT NULL, kind TEXT NOT NULL, caller TEXT);
CREATE INDEX repo_read_at ON repo_read (at);
", "
ALTER TABLE task_change ADD COLUMN submitter_id TEXT;
ALTER TABLE task_change ADD COLUMN submitter_person TEXT;
ALTER TABLE task_change ADD COLUMN merge_requester_person TEXT;
ALTER TABLE task_change ADD COLUMN merge_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_change ADD COLUMN merge_next_at INTEGER;
ALTER TABLE task_change ADD COLUMN merge_step TEXT;
ALTER TABLE task_change ADD COLUMN merge_marked_at INTEGER;
ALTER TABLE task_change ADD COLUMN merge_mark_set_at INTEGER;
ALTER TABLE task_change ADD COLUMN merge_called_at INTEGER;
ALTER TABLE task_change ADD COLUMN merge_finished_at INTEGER;
CREATE TABLE merge_request (at INTEGER NOT NULL, task_id TEXT NOT NULL);
CREATE INDEX merge_request_at ON merge_request (at);
", "
ALTER TABLE task_change ADD COLUMN reviewer_id TEXT;
ALTER TABLE task_change ADD COLUMN reviewer_person TEXT;
", "
ALTER TABLE repo_link ADD COLUMN gone_seen_at INTEGER;
ALTER TABLE repo_request ADD COLUMN limited_since INTEGER;
ALTER TABLE repo_request ADD COLUMN limited_call TEXT;
", "
CREATE TABLE app_label (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'), current INTEGER UNIQUE CHECK (current = 1),
  created_at INTEGER NOT NULL, retired_at INTEGER, indexed_at INTEGER, suspended_at INTEGER, suspension_reason TEXT,
  CHECK ((current IS NULL) = (retired_at IS NOT NULL)), CHECK ((suspended_at IS NULL) = (suspension_reason IS NULL)), UNIQUE (label, current)) WITHOUT ROWID;
CREATE TABLE release (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE CHECK (length(id) = 36 AND id GLOB 'rel_*' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^0-9a-f]*'), environment TEXT NOT NULL DEFAULT 'production' CHECK (environment = 'production'), task_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('awaiting_approval', 'queued', 'uploading', 'uncertain', 'live', 'served', 'replaced', 'unpublished', 'declined', 'failed')),
  label TEXT NOT NULL REFERENCES app_label (label), config_version INTEGER NOT NULL CHECK (typeof(config_version) = 'integer' AND config_version >= 1), release_epoch INTEGER NOT NULL CHECK (typeof(release_epoch) = 'integer' AND release_epoch >= 0),
  script_name TEXT, script_release_id TEXT REFERENCES release (id),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128), requested_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER, declined_by TEXT, declined_at INTEGER,
  upload_started_at INTEGER, result_url TEXT, failure_code TEXT CHECK (failure_code IS NULL OR length(failure_code) BETWEEN 1 AND 64), finished_at INTEGER, served_at INTEGER, updated_at INTEGER NOT NULL,
  CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'), CHECK ((script_name IS NULL) = (script_release_id IS NULL)),
  CHECK (script_name IS NULL OR script_name = label || '.' || script_release_id),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)), CHECK ((declined_by IS NULL) = (declined_at IS NULL)), CHECK (approved_by IS NULL OR declined_by IS NULL),
  CHECK ((state = 'declined') = (declined_by IS NOT NULL)),
  CHECK (state NOT IN ('live', 'served') OR (script_name IS NOT NULL AND approved_by IS NOT NULL)));
CREATE INDEX release_by_state ON release (state, requested_at);
CREATE TABLE release_config (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  environments_json TEXT NOT NULL DEFAULT '[\"production\"]' CHECK (environments_json = '[\"production\"]'), approval_policy TEXT NOT NULL DEFAULT 'person' CHECK (approval_policy = 'person'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(version) = 'integer' AND version >= 1), release_epoch INTEGER NOT NULL DEFAULT 0 CHECK (typeof(release_epoch) = 'integer' AND release_epoch >= 0), set_by TEXT NOT NULL, set_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  kept_previous TEXT, in_flight_release TEXT REFERENCES release (id), in_flight_script TEXT, in_flight_epoch INTEGER CHECK (in_flight_epoch IS NULL OR (typeof(in_flight_epoch) = 'integer' AND in_flight_epoch >= 0)), in_flight_at INTEGER,
  CHECK ((in_flight_release IS NULL) = (in_flight_script IS NULL)), CHECK ((in_flight_release IS NULL) = (in_flight_epoch IS NULL)), CHECK ((in_flight_release IS NULL) = (in_flight_at IS NULL)),
  CHECK (kept_previous IS NULL OR (length(kept_previous) BETWEEN 38 AND 63 AND substr(kept_previous, -37, 4) = '.rel' AND substr(kept_previous, -33, 1) = '_' AND substr(kept_previous, -32) NOT GLOB '*[^0-9a-f]*' AND substr(kept_previous, 1, length(kept_previous) - 37) NOT GLOB '*[^a-z0-9]*')),
  CHECK (in_flight_script IS NULL OR (length(in_flight_script) BETWEEN 38 AND 63 AND substr(in_flight_script, -37, 4) = '.rel' AND substr(in_flight_script, -33, 1) = '_' AND substr(in_flight_script, -32) NOT GLOB '*[^0-9a-f]*' AND substr(in_flight_script, 1, length(in_flight_script) - 37) NOT GLOB '*[^a-z0-9]*')));
CREATE TABLE serve_state (host TEXT PRIMARY KEY CHECK (length(host) BETWEEN 1 AND 253), kind TEXT NOT NULL CHECK (kind IN ('default', 'custom')), label TEXT, label_current INTEGER CHECK (label_current = 1),
  release_id TEXT REFERENCES release (id), script_name TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(version) = 'integer' AND version >= 1), closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)), flight_version INTEGER CHECK (flight_version IS NULL OR (typeof(flight_version) = 'integer' AND flight_version >= 1)), flight_before TEXT, updated_at INTEGER NOT NULL,
  FOREIGN KEY (label, label_current) REFERENCES app_label (label, current), CHECK ((label IS NULL) = (label_current IS NULL)),
  CHECK ((script_name IS NULL) = (release_id IS NULL)), CHECK ((script_name IS NULL) = (label IS NULL)), CHECK (script_name IS NULL OR script_name = label || '.' || release_id),
  CHECK (kind = 'custom' OR closed = 0), CHECK (closed = 0 OR script_name IS NULL),
  CHECK (flight_before IS NULL OR (length(flight_before) BETWEEN 38 AND 63 AND substr(flight_before, -37, 4) = '.rel' AND substr(flight_before, -33, 1) = '_' AND substr(flight_before, -32) NOT GLOB '*[^0-9a-f]*' AND substr(flight_before, 1, length(flight_before) - 37) NOT GLOB '*[^a-z0-9]*'))) WITHOUT ROWID;
CREATE UNIQUE INDEX serve_state_default ON serve_state (kind) WHERE kind = 'default';
CREATE TABLE unpublish (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  cause TEXT NOT NULL CHECK (cause IN ('release_off', 'release_off_for_deployment', 'workspace_archived', 'workspace_deleted', 'release_needs_public_room', 'organization_deleted', 'public_surface_suspended', 'app_suspended', 'release_not_delegated', 'repo_not_ready', 'no_releaser')),
  label TEXT REFERENCES app_label (label), release_epoch INTEGER NOT NULL UNIQUE CHECK (typeof(release_epoch) = 'integer' AND release_epoch >= 1), at INTEGER NOT NULL, scripts_gone_at INTEGER);
CREATE TABLE hostname_request (id TEXT PRIMARY KEY, hostname TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'ending', 'refused', 'expired', 'ended')),
  open INTEGER UNIQUE CHECK (open = 1), challenge TEXT NOT NULL CHECK (length(challenge) = 64 AND challenge NOT GLOB '*[^0-9a-f]*'), generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation >= 0),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128), requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER,
  ended_at INTEGER, end_reason TEXT, updated_at INTEGER NOT NULL,
  CHECK (length(hostname) BETWEEN 4 AND 253 AND hostname NOT GLOB '*[^a-z0-9.-]*' AND hostname GLOB '*?.?*' AND hostname NOT GLOB '.*' AND hostname NOT GLOB '*.' AND hostname NOT GLOB '*..*'),
  CHECK ((open IS NOT NULL) = (state IN ('pending', 'claimed', 'ending'))));
", "
CREATE TABLE serve_apply (host TEXT PRIMARY KEY REFERENCES serve_state (host),
  applied_version INTEGER CHECK (applied_version IS NULL OR (typeof(applied_version) = 'integer' AND applied_version >= 1)), applied_script TEXT, applied_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0), attempt_version INTEGER CHECK (attempt_version IS NULL OR (typeof(attempt_version) = 'integer' AND attempt_version >= 1)), next_attempt_at INTEGER, refused_version INTEGER CHECK (refused_version IS NULL OR (typeof(refused_version) = 'integer' AND refused_version >= 1)), last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64), updated_at INTEGER NOT NULL,
  CHECK ((applied_version IS NULL) = (applied_at IS NULL)), CHECK ((attempts = 0) = (attempt_version IS NULL)), CHECK (next_attempt_at IS NULL OR attempt_version IS NOT NULL),
  CHECK (refused_version IS NULL OR (last_code IS NOT NULL AND attempt_version IS NULL)), CHECK (applied_script IS NULL OR applied_version IS NOT NULL),
  CHECK (applied_script IS NULL OR (length(applied_script) BETWEEN 38 AND 63 AND substr(applied_script, -37, 4) = '.rel' AND substr(applied_script, -33, 1) = '_' AND substr(applied_script, -32) NOT GLOB '*[^0-9a-f]*' AND substr(applied_script, 1, length(applied_script) - 37) NOT GLOB '*[^a-z0-9]*'))) WITHOUT ROWID;
CREATE TABLE script_delete (script_name TEXT PRIMARY KEY, label TEXT NOT NULL REFERENCES app_label (label), unpublish_epoch INTEGER REFERENCES unpublish (release_epoch),
  queued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0), next_attempt_at INTEGER NOT NULL,
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64), gone_at INTEGER,
  CHECK (length(script_name) BETWEEN 38 AND 63 AND substr(script_name, -37, 4) = '.rel' AND substr(script_name, -33, 1) = '_' AND substr(script_name, -32) NOT GLOB '*[^0-9a-f]*' AND substr(script_name, 1, length(script_name) - 37) NOT GLOB '*[^a-z0-9]*'),
  CHECK (script_name = label || substr(script_name, -37))) WITHOUT ROWID;
CREATE INDEX script_delete_due ON script_delete (next_attempt_at) WHERE gone_at IS NULL;
", "
CREATE TABLE release_bookkeeping (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), failures INTEGER NOT NULL CHECK (typeof(failures) = 'integer' AND failures >= 1),
  first_failed_at INTEGER NOT NULL, last_failed_at INTEGER NOT NULL, last_code TEXT NOT NULL CHECK (length(last_code) BETWEEN 1 AND 64),
  CHECK (first_failed_at <= last_failed_at));
", "
CREATE TABLE release_switch_applied (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), granted INTEGER NOT NULL DEFAULT 1 CHECK (granted IN (0, 1)),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (typeof(generation) = 'integer' AND generation >= 0),
  last_take INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_take) = 'integer' AND last_take >= 0 AND last_take <= generation), applied_at INTEGER);
INSERT INTO release_switch_applied (singleton) VALUES (1);
", "
CREATE TABLE release_hold (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (typeof(generation) = 'integer' AND generation >= 0),
  cause TEXT CHECK (cause IS NULL OR cause = 'no_releaser'), held_at INTEGER, until INTEGER,
  settle_failures INTEGER NOT NULL DEFAULT 0 CHECK (typeof(settle_failures) = 'integer' AND settle_failures >= 0), settle_retry_at INTEGER,
  CHECK ((cause IS NULL) = (held_at IS NULL)), CHECK ((held_at IS NULL) = (until IS NULL)),
  CHECK (until IS NOT NULL OR (settle_failures = 0 AND settle_retry_at IS NULL)),
  CHECK (until IS NULL OR (typeof(until) = 'integer' AND held_at < until)));
INSERT INTO release_hold (singleton) VALUES (1);
", "
CREATE TABLE release_upload (release_id TEXT PRIMARY KEY REFERENCES release (id), script_name TEXT NOT NULL,
  files INTEGER NOT NULL CHECK (typeof(files) = 'integer' AND files >= 1), bytes INTEGER NOT NULL CHECK (typeof(bytes) = 'integer' AND bytes >= 0), uploaded_at INTEGER NOT NULL,
  CHECK (length(script_name) BETWEEN 38 AND 63 AND substr(script_name, -36) = release_id)) WITHOUT ROWID;
", "
CREATE TABLE release_job (release_id TEXT PRIMARY KEY REFERENCES release (id),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_attempt_at INTEGER CHECK (next_attempt_at IS NULL OR typeof(next_attempt_at) = 'integer'),
  leased_step TEXT CHECK (leased_step IS NULL OR leased_step IN ('start', 'upload', 'commit')),
  leased_epoch INTEGER CHECK (leased_epoch IS NULL OR typeof(leased_epoch) = 'integer'),
  leased_hold INTEGER CHECK (leased_hold IS NULL OR typeof(leased_hold) = 'integer'),
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64), updated_at INTEGER NOT NULL,
  CHECK ((leased_step IS NULL) = (leased_epoch IS NULL)), CHECK ((leased_step IS NULL) = (leased_hold IS NULL))) WITHOUT ROWID;
CREATE TABLE release_upload_attempt (release_id TEXT NOT NULL REFERENCES release (id), at INTEGER NOT NULL CHECK (typeof(at) = 'integer'));
CREATE INDEX release_upload_attempt_at ON release_upload_attempt (at);
", "
ALTER TABLE release_job ADD COLUMN stalls INTEGER NOT NULL DEFAULT 0 CHECK (typeof(stalls) = 'integer' AND stalls >= 0);
CREATE TABLE release_drive_failure (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  failures INTEGER NOT NULL CHECK (typeof(failures) = 'integer' AND failures >= 1), last_failed_at INTEGER NOT NULL);
", "
CREATE TABLE release_job_next (release_id TEXT PRIMARY KEY REFERENCES release (id),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_attempt_at INTEGER CHECK (next_attempt_at IS NULL OR typeof(next_attempt_at) = 'integer'),
  leased_step TEXT CHECK (leased_step IS NULL OR leased_step IN ('start', 'upload', 'commit', 'marker')),
  leased_epoch INTEGER CHECK (leased_epoch IS NULL OR typeof(leased_epoch) = 'integer'),
  leased_hold INTEGER CHECK (leased_hold IS NULL OR typeof(leased_hold) = 'integer'),
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64), updated_at INTEGER NOT NULL,
  stalls INTEGER NOT NULL DEFAULT 0 CHECK (typeof(stalls) = 'integer' AND stalls >= 0),
  live_at INTEGER CHECK (live_at IS NULL OR typeof(live_at) = 'integer'),
  switched_at INTEGER CHECK (switched_at IS NULL OR typeof(switched_at) = 'integer'),
  CHECK ((leased_step IS NULL) = (leased_epoch IS NULL)), CHECK ((leased_step IS NULL) = (leased_hold IS NULL)),
  CHECK (switched_at IS NULL OR live_at IS NOT NULL)) WITHOUT ROWID;
INSERT INTO release_job_next (release_id, attempts, next_attempt_at, leased_step, leased_epoch, leased_hold, last_code, updated_at, stalls)
  SELECT release_id, attempts, next_attempt_at, leased_step, leased_epoch, leased_hold, last_code, updated_at, stalls FROM release_job;
DROP TABLE release_job;
ALTER TABLE release_job_next RENAME TO release_job;
", "
CREATE TABLE release_uncertain (release_id TEXT PRIMARY KEY REFERENCES release (id), script_name TEXT NOT NULL,
  files INTEGER NOT NULL CHECK (typeof(files) = 'integer' AND files >= 1), bytes INTEGER NOT NULL CHECK (typeof(bytes) = 'integer' AND bytes >= 0),
  since INTEGER NOT NULL CHECK (typeof(since) = 'integer'), settles INTEGER NOT NULL DEFAULT 0 CHECK (typeof(settles) = 'integer' AND settles >= 0),
  settled_at INTEGER CHECK (settled_at IS NULL OR typeof(settled_at) = 'integer'), last_code TEXT NOT NULL CHECK (length(last_code) BETWEEN 1 AND 64),
  CHECK (length(script_name) BETWEEN 38 AND 63 AND substr(script_name, -36) = release_id)) WITHOUT ROWID;
", "
CREATE TABLE hostname_provider (request_id TEXT PRIMARY KEY REFERENCES hostname_request (id),
  release_epoch INTEGER CHECK (release_epoch IS NULL OR (typeof(release_epoch) = 'integer' AND release_epoch >= 0)),
  create_sent_at INTEGER CHECK (create_sent_at IS NULL OR typeof(create_sent_at) = 'integer'),
  provider_id TEXT CHECK (provider_id IS NULL OR (length(provider_id) = 36 AND provider_id NOT GLOB '*[^0-9a-f-]*')),
  provider_status TEXT CHECK (provider_status IS NULL OR (length(provider_status) BETWEEN 1 AND 32 AND provider_status NOT GLOB '*[^a-z_]*')),
  object_ending_at INTEGER CHECK (object_ending_at IS NULL OR typeof(object_ending_at) = 'integer'),
  gone_at INTEGER CHECK (gone_at IS NULL OR typeof(gone_at) = 'integer'),
  first_gone_at INTEGER CHECK (first_gone_at IS NULL OR typeof(first_gone_at) = 'integer'),
  deleted_at INTEGER CHECK (deleted_at IS NULL OR typeof(deleted_at) = 'integer'),
  CHECK (provider_id IS NULL OR create_sent_at IS NOT NULL), CHECK (gone_at IS NULL OR create_sent_at IS NOT NULL),
  CHECK (first_gone_at IS NULL OR create_sent_at IS NOT NULL), CHECK (deleted_at IS NULL OR create_sent_at IS NOT NULL)) WITHOUT ROWID;
INSERT INTO hostname_provider (request_id, release_epoch) SELECT id, (SELECT release_epoch FROM release_config) FROM hostname_request WHERE open = 1;
", "
CREATE TABLE IF NOT EXISTS app_label_approval (label TEXT PRIMARY KEY REFERENCES app_label (label),
  approved_at INTEGER NOT NULL CHECK (typeof(approved_at) = 'integer'), indexed_at INTEGER CHECK (indexed_at IS NULL OR typeof(indexed_at) = 'integer')) WITHOUT ROWID;
INSERT OR IGNORE INTO app_label_approval (label, approved_at) SELECT label, min(approved_at) FROM release WHERE approved_by IS NOT NULL GROUP BY label;
CREATE TABLE IF NOT EXISTS serve_retired (host TEXT PRIMARY KEY REFERENCES serve_state (host), retired_at INTEGER NOT NULL CHECK (typeof(retired_at) = 'integer')) WITHOUT ROWID;
DROP INDEX IF EXISTS serve_state_default;
CREATE UNIQUE INDEX IF NOT EXISTS serve_state_default_serving ON serve_state (kind) WHERE kind = 'default' AND script_name IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS serve_state_one_default BEFORE INSERT ON serve_state
  WHEN NEW.kind = 'default' AND EXISTS (SELECT 1 FROM serve_state WHERE kind = 'default' AND host NOT IN (SELECT host FROM serve_retired))
  BEGIN SELECT RAISE(ABORT, 'one default host'); END;
", "
CREATE TABLE IF NOT EXISTS release_rollback (release_id TEXT PRIMARY KEY REFERENCES release (id), rollback_to TEXT NOT NULL REFERENCES release (id),
  CHECK (release_id != rollback_to)) WITHOUT ROWID;
", "
CREATE TABLE IF NOT EXISTS release_requester (release_id TEXT PRIMARY KEY REFERENCES release (id),
  requester_person TEXT NOT NULL CHECK (length(requester_person) BETWEEN 1 AND 128),
  org_id TEXT CHECK (org_id IS NULL OR length(org_id) BETWEEN 1 AND 128),
  linked_since INTEGER CHECK (linked_since IS NULL OR typeof(linked_since) = 'integer'),
  generation INTEGER CHECK (generation IS NULL OR (typeof(generation) = 'integer' AND generation >= 0)),
  CHECK ((org_id IS NULL) = (linked_since IS NULL) AND (linked_since IS NULL) = (generation IS NULL))) WITHOUT ROWID;
", "
CREATE TABLE IF NOT EXISTS app_store (label TEXT PRIMARY KEY REFERENCES app_label (label),
  kind TEXT NOT NULL CHECK (kind = 'd1'),
  store_name TEXT NOT NULL UNIQUE CHECK (length(store_name) = 46 AND substr(store_name, 1, 14) = 'podster-store-' AND substr(store_name, 15) NOT GLOB '*[^0-9a-f]*'),
  store_id TEXT UNIQUE CHECK (store_id IS NULL OR (length(store_id) = 36 AND store_id NOT GLOB '*[^0-9a-f-]*' AND length(replace(store_id, '-', '')) = 32
    AND substr(store_id, 9, 1) = '-' AND substr(store_id, 14, 1) = '-' AND substr(store_id, 19, 1) = '-' AND substr(store_id, 24, 1) = '-')),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer'),
  create_sent_at INTEGER CHECK (create_sent_at IS NULL OR typeof(create_sent_at) = 'integer'),
  made_at INTEGER CHECK (made_at IS NULL OR typeof(made_at) = 'integer'),
  delete_owed_at INTEGER CHECK (delete_owed_at IS NULL OR typeof(delete_owed_at) = 'integer'),
  delete_cause TEXT CHECK (delete_cause IS NULL OR (length(delete_cause) BETWEEN 1 AND 64 AND delete_cause NOT GLOB '*[^a-z_]*')),
  gone_at INTEGER CHECK (gone_at IS NULL OR typeof(gone_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((store_id IS NULL) = (made_at IS NULL)), CHECK (made_at IS NULL OR create_sent_at IS NOT NULL),
  CHECK ((delete_owed_at IS NULL) = (delete_cause IS NULL)), CHECK (gone_at IS NULL OR delete_owed_at IS NOT NULL)) WITHOUT ROWID;
", "
CREATE TABLE IF NOT EXISTS release_script_kind (release_id TEXT PRIMARY KEY REFERENCES release (id), script_name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('static', 'code')), recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer'),
  CHECK (length(script_name) BETWEEN 38 AND 63 AND substr(script_name, -36) = release_id)) WITHOUT ROWID;
INSERT OR IGNORE INTO release_script_kind (release_id, script_name, kind, recorded_at) SELECT release_id, script_name, 'static', uploaded_at FROM release_upload;
INSERT OR IGNORE INTO release_script_kind (release_id, script_name, kind, recorded_at) SELECT release_id, script_name, 'static', since FROM release_uncertain;
",
// Step 53 (S4 of the store plan): the record of an app's store gains `first_gone_at`, the first counted read of gone,
// which S2 kept in `updated_at` while a create was outstanding, and the deletion job's own wait (`delete_next_at`,
// `delete_attempts`). SQLite can't add a column only if it is missing, so the table is rebuilt whole, forward-only,
// with every check it had. Run again over a rebuilt table it is rebuilt again, every row kept: a create outstanding
// gets its note back from `updated_at`, which every write of the note also sets, and a deletion's note of gone is
// dropped, which only makes the job read gone twice again (later, never sooner). `600000` is
// `podster_core::app_store::GONE_SPAN_MS`, ten minutes. The copy is a plain `INSERT`, so a row the new checks refuse
// aborts the step rather than being dropped. `release_store_binding` records each release whose script was bound to
// its label's store, written in the transaction just before the script is: a release so bound is counted as able to
// reach the store until it ends, and can't go live once the store is owed a deletion.
"
CREATE TABLE IF NOT EXISTS app_store_next (label TEXT PRIMARY KEY REFERENCES app_label (label),
  kind TEXT NOT NULL CHECK (kind = 'd1'),
  store_name TEXT NOT NULL UNIQUE CHECK (length(store_name) = 46 AND substr(store_name, 1, 14) = 'podster-store-' AND substr(store_name, 15) NOT GLOB '*[^0-9a-f]*'),
  store_id TEXT UNIQUE CHECK (store_id IS NULL OR (length(store_id) = 36 AND store_id NOT GLOB '*[^0-9a-f-]*' AND length(replace(store_id, '-', '')) = 32
    AND substr(store_id, 9, 1) = '-' AND substr(store_id, 14, 1) = '-' AND substr(store_id, 19, 1) = '-' AND substr(store_id, 24, 1) = '-')),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer'),
  create_sent_at INTEGER CHECK (create_sent_at IS NULL OR typeof(create_sent_at) = 'integer'),
  made_at INTEGER CHECK (made_at IS NULL OR typeof(made_at) = 'integer'),
  delete_owed_at INTEGER CHECK (delete_owed_at IS NULL OR typeof(delete_owed_at) = 'integer'),
  delete_cause TEXT CHECK (delete_cause IS NULL OR (length(delete_cause) BETWEEN 1 AND 64 AND delete_cause NOT GLOB '*[^a-z_]*')),
  gone_at INTEGER CHECK (gone_at IS NULL OR typeof(gone_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  first_gone_at INTEGER CHECK (first_gone_at IS NULL OR typeof(first_gone_at) = 'integer'),
  delete_next_at INTEGER CHECK (delete_next_at IS NULL OR typeof(delete_next_at) = 'integer'),
  delete_attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(delete_attempts) = 'integer' AND delete_attempts >= 0),
  CHECK ((store_id IS NULL) = (made_at IS NULL)), CHECK (made_at IS NULL OR create_sent_at IS NOT NULL),
  CHECK ((delete_owed_at IS NULL) = (delete_cause IS NULL)), CHECK (gone_at IS NULL OR delete_owed_at IS NOT NULL),
  CHECK (delete_next_at IS NULL OR (delete_owed_at IS NOT NULL AND gone_at IS NULL))) WITHOUT ROWID;
INSERT INTO app_store_next (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, delete_owed_at, delete_cause, gone_at, updated_at, first_gone_at, delete_next_at)
  SELECT label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, delete_owed_at, delete_cause, gone_at, updated_at,
    CASE WHEN store_id IS NULL AND create_sent_at IS NOT NULL AND updated_at >= create_sent_at + 600000 THEN updated_at END,
    CASE WHEN delete_owed_at IS NOT NULL AND gone_at IS NULL THEN delete_owed_at END
  FROM app_store;
DROP TABLE app_store;
ALTER TABLE app_store_next RENAME TO app_store;
CREATE TABLE IF NOT EXISTS release_store_binding (release_id TEXT PRIMARY KEY REFERENCES release (id),
  label TEXT NOT NULL REFERENCES app_label (label),
  store_id TEXT NOT NULL CHECK (length(store_id) = 36 AND store_id NOT GLOB '*[^0-9a-f-]*'),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer')) WITHOUT ROWID;
",
// Step 54 (M7 step 4, decision 228, and the architect's rulings on #443's reviews and re-review): who wrote each of a
// task's prompt inputs, from the commands that wrote them, for the provenance `get_task` shows Runner's run policy.
// `task_input_author` keeps every author and organization pair that ever wrote an input (F1, G3), and a lasting unknown
// author, `unknown` 1 with an empty ID and organization, wherever a write found words nobody recorded (G1). No row of it
// is ever removed or rewritten: triggers refuse a delete, and any update but of `written_at` (H1). An organization of
// none is kept as an empty string, since it is part of the key.
// `task_input_text` keeps the latest write: the SHA-256 of the words written, or for a change request its
// `task.changes_requested` event (F2). `task_requester_org` keeps the requester's organization as of when they took the
// part (F3). Every existing task's title, instructions and criteria get the unknown author, since nobody's writes were
// recorded before this step, unless the step already recorded that input; change requests are backfilled from their events,
// which is exact. Every statement is safe to run again, so a renumbering on rebase can't break a room.
"
CREATE TABLE IF NOT EXISTS task_input_author (task_id TEXT NOT NULL,
  input TEXT NOT NULL CHECK (input IN ('title', 'instructions', 'acceptance_criteria', 'change_request')),
  author_id TEXT NOT NULL CHECK (length(author_id) <= 128),
  author_org TEXT NOT NULL CHECK (length(author_org) <= 128),
  unknown INTEGER NOT NULL DEFAULT 0 CHECK (unknown IN (0, 1)),
  first_written_at INTEGER NOT NULL CHECK (typeof(first_written_at) = 'integer'),
  written_at INTEGER NOT NULL CHECK (typeof(written_at) = 'integer' AND written_at >= first_written_at),
  CHECK ((unknown = 1) = (author_id = '')), CHECK (unknown = 0 OR author_org = ''),
  PRIMARY KEY (task_id, input, author_id, author_org)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS task_input_author_kept BEFORE DELETE ON task_input_author
  BEGIN SELECT RAISE(ABORT, 'a task input author is kept'); END;
CREATE TRIGGER IF NOT EXISTS task_input_author_unchanged BEFORE UPDATE ON task_input_author
  WHEN NEW.task_id IS NOT OLD.task_id OR NEW.input IS NOT OLD.input OR NEW.author_id IS NOT OLD.author_id
    OR NEW.author_org IS NOT OLD.author_org OR NEW.unknown IS NOT OLD.unknown OR NEW.first_written_at IS NOT OLD.first_written_at
  BEGIN SELECT RAISE(ABORT, 'a task input author is kept as written'); END;
CREATE TABLE IF NOT EXISTS task_input_text (task_id TEXT NOT NULL,
  input TEXT NOT NULL CHECK (input IN ('title', 'instructions', 'acceptance_criteria', 'change_request')),
  text_sha256 TEXT CHECK (text_sha256 IS NULL OR (length(text_sha256) = 64 AND text_sha256 NOT GLOB '*[^0-9a-f]*')),
  event_id TEXT CHECK (event_id IS NULL OR length(event_id) BETWEEN 1 AND 128),
  written_at INTEGER NOT NULL CHECK (typeof(written_at) = 'integer'),
  CHECK ((input = 'change_request') = (event_id IS NOT NULL)), CHECK ((input = 'change_request') = (text_sha256 IS NULL)),
  PRIMARY KEY (task_id, input)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_requester_org (task_id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL CHECK (length(requester_id) BETWEEN 1 AND 128),
  org TEXT CHECK (org IS NULL OR length(org) BETWEEN 1 AND 128),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer')) WITHOUT ROWID;
INSERT OR IGNORE INTO task_input_author (task_id, input, author_id, author_org, unknown, first_written_at, written_at)
  SELECT t.id, i.input, '', '', 1, t.created_at, t.created_at
  FROM task t JOIN (SELECT 'title' AS input UNION ALL SELECT 'instructions' UNION ALL SELECT 'acceptance_criteria') i
  WHERE (i.input <> 'acceptance_criteria' OR t.acceptance_criteria IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM task_input_text x WHERE x.task_id = t.id AND x.input = i.input);
INSERT OR IGNORE INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at)
  SELECT e.task_id, 'change_request', e.actor_id, COALESCE(e.actor_org, ''), min(e.created_at), max(e.created_at)
  FROM event e WHERE e.type = 'task.changes_requested' AND e.task_id IS NOT NULL
    AND length(e.actor_id) BETWEEN 1 AND 128 AND length(COALESCE(e.actor_org, '')) <= 128
  GROUP BY e.task_id, e.actor_id, COALESCE(e.actor_org, '');
INSERT OR IGNORE INTO task_input_text (task_id, input, event_id, written_at)
  SELECT e.task_id, 'change_request', e.id, e.created_at FROM event e
  WHERE e.type = 'task.changes_requested' AND e.task_id IS NOT NULL
    AND e.seq = (SELECT max(seq) FROM event WHERE task_id = e.task_id AND type = 'task.changes_requested');
",
// Step 55 (M6 step 8d): a committed claim's daily recheck records when it last looked, one row a request, so the next
// look waits a day whatever that look said. Its last match is `proved_at` and its first definite no since is
// `definite_no_since`, both on the request since step 2. A table, not a column, so the step runs again safely: SQLite
// can't add a column only if it is missing. Forward-only: an open claim has no row, so its first recheck is a day after
// its proof.
"
CREATE TABLE IF NOT EXISTS hostname_recheck (request_id TEXT PRIMARY KEY REFERENCES hostname_request (id),
  rechecked_at INTEGER NOT NULL CHECK (typeof(rechecked_at) = 'integer')) WITHOUT ROWID;
",
// Step 56 (M6 step 8e): a custom host's marker, one row a custom host: the version, script and apply it is checking,
// when the room first saw that switch (the marker's wait runs from it, so it must outlive an eviction), the fetch's
// lease and attempts, when that host's own marker recorded the release served there, and its set-back and how many in a
// row. A table, not columns, so the step runs again safely. Forward-only: a room with no row checks its custom host's
// marker afresh on its next pass, as a new switch.
"
CREATE TABLE IF NOT EXISTS custom_marker (host TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer'),
  script_name TEXT NOT NULL,
  applied_at INTEGER,
  switched_at INTEGER NOT NULL CHECK (typeof(switched_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER,
  leased_until INTEGER,
  served_at INTEGER,
  set_back_at INTEGER,
  set_backs INTEGER NOT NULL DEFAULT 0 CHECK (typeof(set_backs) = 'integer' AND set_backs >= 0),
  last_code TEXT,
  updated_at INTEGER NOT NULL) WITHOUT ROWID;
",
// Step 57 (decision 239, CROSS-ORG-PEOPLE.md): a person invitation's addressee, one row an invitation. An invitation with no
// row is an organization's, as every one before this step. `email` is the address, lowercased, kept only while the
// invitation is pending and erased when it ends. A table, not columns, so the step runs again safely. Forward-only:
// nothing existing gets a row.
"
CREATE TABLE IF NOT EXISTS invitation_invitee (invitation_id TEXT PRIMARY KEY REFERENCES invitation (id),
  kind TEXT NOT NULL CHECK (kind = 'person'),
  email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254)) WITHOUT ROWID;
",
// Step 58 (decision 186 as revised 2026-11-27): a public room's owner may self-merge only with the request's public
// acknowledgement, and the merge job decides again on every pass, so the room keeps that acknowledgement, one row a task,
// at the time of the request it came with. A request without one deletes the row. A table, not a column, so the step
// runs again safely. Forward-only: nothing existing gets a row, so a request already under way rests on none.
"
CREATE TABLE IF NOT EXISTS merge_public_ack (task_id TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer')) WITHOUT ROWID;
",
// Steps 59 to 63 (M8 step 5; docs/m8-preview-plan.md, 9.4; decisions 250 to 259): the schema previews need, and nothing
// that runs yet. Each is a new table, so each runs again safely, and none writes a row: a room from before them has no
// preview, and every release and custom hostname it holds stays production's.
//
// Step 59 (decision 250): a release's environment, one row a release. `release.environment` can only say `production`,
// and SQLite can't change a check without rebuilding the table, so a preview release is the one with a row here naming
// `preview`. No row is `production` (`podster_core::preview::recorded_environment`).
"
CREATE TABLE IF NOT EXISTS release_environment (release_id TEXT PRIMARY KEY REFERENCES release (id),
  environment TEXT NOT NULL CHECK (environment IN ('production', 'preview'))) WITHOUT ROWID;
",
// Step 60 (the plan's 3.1, 3.2 and 5.6; decision 257): the room's preview slot, as `podster_core::preview::PreviewSlot`
// holds it. At most one is current, as `app_label` keeps one current label; a deleted slot keeps its row, `current`
// cleared and `deleted_at` set, so its ID and preview label are never drawn again. Its serve state is production's shape
// in columns of its own, never in `serve_state` or `release_config`, so nothing a preview writes can name a production
// host: the serve epoch; the default host's release and version (its host is the preview label's, so it isn't stored),
// and at most one custom host's name, release, version and closed flag; the flight's release, epoch and time, and each
// host's flight version and what it served before, which only a flight holds. A host's script is always the slot's
// label, a dot and the release named, so only the release is kept. The access epoch only goes up, and never past
// `podster_core::preview::MAX_ACCESS_EPOCH`.
"
CREATE TABLE IF NOT EXISTS preview_slot (id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'pvw_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  label TEXT NOT NULL UNIQUE CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  current INTEGER UNIQUE CHECK (current = 1),
  access_epoch INTEGER NOT NULL DEFAULT 0 CHECK (typeof(access_epoch) = 'integer' AND access_epoch BETWEEN 0 AND 999999999999999),
  serve_epoch INTEGER NOT NULL DEFAULT 0 CHECK (typeof(serve_epoch) = 'integer' AND serve_epoch >= 0),
  default_release_id TEXT REFERENCES release (id),
  default_version INTEGER NOT NULL DEFAULT 0 CHECK (typeof(default_version) = 'integer' AND default_version >= 0),
  default_flight_version INTEGER CHECK (default_flight_version IS NULL OR (typeof(default_flight_version) = 'integer' AND default_flight_version >= 0)),
  default_flight_before TEXT REFERENCES release (id),
  custom_host TEXT CHECK (custom_host IS NULL OR (length(custom_host) BETWEEN 4 AND 253 AND custom_host NOT GLOB '*[^a-z0-9.-]*' AND custom_host GLOB '*?.?*'
    AND custom_host NOT GLOB '.*' AND custom_host NOT GLOB '*.' AND custom_host NOT GLOB '*..*')),
  custom_release_id TEXT REFERENCES release (id),
  custom_version INTEGER CHECK (custom_version IS NULL OR (typeof(custom_version) = 'integer' AND custom_version >= 0)),
  custom_closed INTEGER CHECK (custom_closed IS NULL OR custom_closed IN (0, 1)),
  custom_flight_version INTEGER CHECK (custom_flight_version IS NULL OR (typeof(custom_flight_version) = 'integer' AND custom_flight_version >= 0)),
  custom_flight_before TEXT REFERENCES release (id),
  in_flight_release TEXT REFERENCES release (id),
  in_flight_epoch INTEGER CHECK (in_flight_epoch IS NULL OR (typeof(in_flight_epoch) = 'integer' AND in_flight_epoch >= 0)),
  in_flight_at INTEGER CHECK (in_flight_at IS NULL OR typeof(in_flight_at) = 'integer'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  deleted_at INTEGER CHECK (deleted_at IS NULL OR typeof(deleted_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((current IS NULL) = (deleted_at IS NOT NULL)),
  CHECK ((custom_host IS NULL) = (custom_version IS NULL)), CHECK ((custom_host IS NULL) = (custom_closed IS NULL)),
  CHECK (custom_host IS NOT NULL OR (custom_release_id IS NULL AND custom_flight_version IS NULL AND custom_flight_before IS NULL)),
  CHECK (custom_closed IS NOT 1 OR custom_release_id IS NULL),
  CHECK ((in_flight_release IS NULL) = (in_flight_epoch IS NULL)), CHECK ((in_flight_release IS NULL) = (in_flight_at IS NULL)),
  CHECK (in_flight_release IS NOT NULL OR (default_flight_version IS NULL AND default_flight_before IS NULL
    AND custom_flight_version IS NULL AND custom_flight_before IS NULL))) WITHOUT ROWID;
",
// Step 61 (the plan's 4.1 and 4.3; decisions 254 and 259): a release's build, recorded by the job once it fetched and
// checked the tree, and what a production release made from a preview names: the preview release and its build, both
// fixed once written. The approval is checked against `release_from_preview.build_id`, never the slot's current
// preview, so replacing the preview can't move it. A release with no `release_from_preview` row wasn't made from one.
"
CREATE TABLE IF NOT EXISTS release_build (release_id TEXT PRIMARY KEY REFERENCES release (id),
  build_id TEXT NOT NULL CHECK (length(build_id) = 36 AND substr(build_id, 1, 4) = 'bld_' AND substr(build_id, 5) NOT GLOB '*[^0-9a-f]*'),
  tree_sha TEXT NOT NULL CHECK (length(tree_sha) = 40 AND tree_sha NOT GLOB '*[^0-9a-f]*'),
  form_version TEXT NOT NULL CHECK (length(form_version) BETWEEN 1 AND 256)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS release_from_preview (release_id TEXT PRIMARY KEY REFERENCES release (id),
  preview_release_id TEXT NOT NULL REFERENCES release (id),
  build_id TEXT NOT NULL CHECK (length(build_id) = 36 AND substr(build_id, 1, 4) = 'bld_' AND substr(build_id, 5) NOT GLOB '*[^0-9a-f]*'),
  CHECK (release_id != preview_release_id)) WITHOUT ROWID;
",
// Step 62 (the plan's 5.3, steps 2 and 3, and 5.4): a preview session the room signed, by its ID, with the person it
// maps to, since no token carries a person's ID; the alarm prunes it once expired. A session lasts at most an hour
// (`podster_core::preview_access::SESSION_MAX_TTL_MS`). And the room's count of asks to `/v1/preview-access`, one row an
// ask, for its 300 an hour; a person's 30 a minute is counted in their own Principal object, not here.
"
CREATE TABLE IF NOT EXISTS preview_session (sid TEXT PRIMARY KEY CHECK (length(sid) = 36 AND substr(sid, 1, 4) = 'pvs_' AND substr(sid, 5) NOT GLOB '*[^0-9a-f]*'),
  person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 1 AND 128),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at > created_at AND expires_at <= created_at + 3600000)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS preview_session_expiry ON preview_session (expires_at);
CREATE TABLE IF NOT EXISTS preview_access_ask (at INTEGER NOT NULL CHECK (typeof(at) = 'integer'));
CREATE INDEX IF NOT EXISTS preview_access_ask_at ON preview_access_ask (at);
",
// Step 63 (the plan's section 7): what each of the room's custom hostname requests maps to, one row a request. No row is
// `production` (`podster_core::hostnames::recorded_role`), so every request made before previews stays production's.
// Only the room records a role: the hostname's own object holds one claim a name, whatever it maps to (decision 201).
"
CREATE TABLE IF NOT EXISTS custom_hostname_role (request_id TEXT PRIMARY KEY REFERENCES hostname_request (id),
  role TEXT NOT NULL CHECK (role IN ('production', 'preview'))) WITHOUT ROWID;
",
// Step 64 (M8 step 5, beyond the plan's 9.4): a preview label must be a row of `app_label`, since a preview is a
// release record (the plan's 3.1) and `release.label`, `script_delete.label`, `app_store.label` and
// `release_store_binding.label` all reference it, which the room enforces. As it stood, a label that isn't the current
// one had to be retired, and only one is current, so a live preview label could be neither. The table gains `kind`, and
// a preview label is never `current`: `current` stays the production label alone, so every read of `current = 1` still
// means production. A preview label is live until `retired_at` is set, and `label` stays the primary key, so no label is
// ever drawn twice across both kinds. SQLite can't change a check in place, so the table is rebuilt, forward-only, every
// row kept and every other check as it was; references to it are deferred to the end of the room's migration
// transaction, so every row that names a label is checked again against the new table before anything is committed.
// Run again, it is rebuilt again: a label is `preview` exactly when a preview slot (step 60) holds it, which no
// rebuild loses. Forward-only: every existing label is `production`.
"
PRAGMA defer_foreign_keys = ON;
CREATE TABLE app_label_copy (label TEXT PRIMARY KEY, current INTEGER, created_at INTEGER NOT NULL, retired_at INTEGER, indexed_at INTEGER,
  suspended_at INTEGER, suspension_reason TEXT) WITHOUT ROWID;
INSERT INTO app_label_copy (label, current, created_at, retired_at, indexed_at, suspended_at, suspension_reason)
  SELECT label, current, created_at, retired_at, indexed_at, suspended_at, suspension_reason FROM app_label;
DROP TABLE app_label;
CREATE TABLE app_label (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  kind TEXT NOT NULL DEFAULT 'production' CHECK (kind IN ('production', 'preview')), current INTEGER UNIQUE CHECK (current = 1),
  created_at INTEGER NOT NULL, retired_at INTEGER, indexed_at INTEGER, suspended_at INTEGER, suspension_reason TEXT,
  CHECK (kind = 'production' OR current IS NULL), CHECK (kind = 'preview' OR (current IS NULL) = (retired_at IS NOT NULL)),
  CHECK ((suspended_at IS NULL) = (suspension_reason IS NULL)), UNIQUE (label, current)) WITHOUT ROWID;
INSERT INTO app_label (label, kind, current, created_at, retired_at, indexed_at, suspended_at, suspension_reason)
  SELECT label, CASE WHEN label IN (SELECT label FROM preview_slot) THEN 'preview' ELSE 'production' END,
    current, created_at, retired_at, indexed_at, suspended_at, suspension_reason FROM app_label_copy;
DROP TABLE app_label_copy;
",
// Step 65 (M8 step 6; the preview plan's 3.1 and 3.2): what the room's preview applier last confirmed at each preview
// host, as `serve_apply` is for production's hosts, which a preview host can never be (its label is never `current`, so
// `serve_state` can't name its script). One row a host, made with the slot that holds the host and kept after the slot
// is deleted until the host's entry is confirmed absent. `confirmed` is 1 only when the entry was read back exactly as
// `applied_value`, or read back absent with `applied_value` null; what the room wants is worked out from the slot by
// `podster_core::serve_entry`, never stored, so a value here that isn't it is simply owed again. A new table, so the
// step runs again safely; it writes no row, since no room before it has a preview.
"
CREATE TABLE IF NOT EXISTS preview_apply (host TEXT PRIMARY KEY CHECK (length(host) BETWEEN 4 AND 253 AND host NOT GLOB '*[^a-z0-9.-]*' AND host GLOB '*?.?*'
    AND host NOT GLOB '.*' AND host NOT GLOB '*.' AND host NOT GLOB '*..*'),
  slot_id TEXT NOT NULL REFERENCES preview_slot (id),
  applied_value TEXT CHECK (applied_value IS NULL OR (length(applied_value) BETWEEN 1 AND 512 AND substr(applied_value, 1, 8) = 'preview:')),
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
  applied_at INTEGER CHECK (applied_at IS NULL OR typeof(applied_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_attempt_at INTEGER CHECK (next_attempt_at IS NULL OR typeof(next_attempt_at) = 'integer'),
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (confirmed = 0 OR applied_at IS NOT NULL)) WITHOUT ROWID;
",
// Step 66 (M8 step 9; the preview plan's 5.2.1): the storage warning of a release's build, recorded by the job in the same
// transaction as its `release_build` row (step 61), which had no place for it: whether any of the build's text files
// names browser storage (`podster_core::preview_build::names_browser_storage`). A string search of agent content kept as
// one flag, never the text it found. No row, with a `release_build` row, can't happen; with neither, the job hasn't
// fetched the build. A new table, so the step runs again safely; no room before it has one to write.
"
CREATE TABLE IF NOT EXISTS release_build_storage (release_id TEXT PRIMARY KEY REFERENCES release (id),
  names_storage INTEGER NOT NULL CHECK (names_storage IN (0, 1))) WITHOUT ROWID;
",
// Step 67 (M8 step 10; the preview plan's section 7, decision 257): a room may hold one open custom hostname request of
// each role, production's and its preview's, where `open`'s own `UNIQUE` held one a room. The table is rebuilt with the
// request's role beside it, `role`, and `UNIQUE (role, open)` in place of the column's own, so each role still holds at
// most one open request by the table's own constraint. **The role's record stays step 63's** `custom_hostname_role`,
// which the room writes in the same transaction as every request it makes: `role` is filled from it here, no row being
// `production` (`podster_core::hostnames::recorded_role`), so a rerun gives every row the same role again. SQLite can't
// change a constraint in place, so the table is rebuilt as step 64 rebuilt `app_label`: forward-only, every row and every
// other check kept, the references to it deferred to the end of the migration and checked there. Every existing
// request is production's.
"
PRAGMA defer_foreign_keys = ON;
CREATE TABLE hostname_request_copy (id TEXT PRIMARY KEY, hostname TEXT, state TEXT, open INTEGER, challenge TEXT, generation INTEGER, requested_by TEXT,
  requested_at INTEGER, expires_at INTEGER, claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER, ended_at INTEGER,
  end_reason TEXT, updated_at INTEGER);
INSERT INTO hostname_request_copy (id, hostname, state, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at,
    checked_at, definite_no_since, ended_at, end_reason, updated_at)
  SELECT id, hostname, state, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at,
    checked_at, definite_no_since, ended_at, end_reason, updated_at FROM hostname_request;
DROP TABLE hostname_request;
CREATE TABLE hostname_request (id TEXT PRIMARY KEY, hostname TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'ending', 'refused', 'expired', 'ended')),
  role TEXT NOT NULL DEFAULT 'production' CHECK (role IN ('production', 'preview')),
  open INTEGER CHECK (open = 1), challenge TEXT NOT NULL CHECK (length(challenge) = 64 AND challenge NOT GLOB '*[^0-9a-f]*'), generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation >= 0),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128), requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER,
  ended_at INTEGER, end_reason TEXT, updated_at INTEGER NOT NULL,
  CHECK (length(hostname) BETWEEN 4 AND 253 AND hostname NOT GLOB '*[^a-z0-9.-]*' AND hostname GLOB '*?.?*' AND hostname NOT GLOB '.*' AND hostname NOT GLOB '*.' AND hostname NOT GLOB '*..*'),
  CHECK ((open IS NOT NULL) = (state IN ('pending', 'claimed', 'ending'))), UNIQUE (role, open));
INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at,
    checked_at, definite_no_since, ended_at, end_reason, updated_at)
  SELECT c.id, c.hostname, c.state, coalesce((SELECT r.role FROM custom_hostname_role r WHERE r.request_id = c.id), 'production'), c.open, c.challenge,
    c.generation, c.requested_by, c.requested_at, c.expires_at, c.claimed_at, c.proved_at, c.checked_at, c.definite_no_since, c.ended_at, c.end_reason,
    c.updated_at FROM hostname_request_copy c;
DROP TABLE hostname_request_copy;
",
// Step 68 (DEMO-TO-WEB.md slice 7's later contract item, 2026-11-29; `podster_core::preview_merges`): what the room knows of
// which recorded task merges a preview release contains. `preview_merge_mark` is written once, in `requestPreview`'s own
// transaction: the room's newest event then (the `preview.requested` event itself), so a merge every request for which
// came after it is known not to be in the preview, by event order and never a clock. `preview_merge_check` is written by
// the release job, once per merge commit compared with the preview's commit through the release App's own read:
// `contains` 1 for the preview holding the merge, 0 for not. Ancestry never changes, so a row is never rewritten. IDs,
// commit IDs and flags only. New tables, so the step runs again safely; a preview asked for before it has no mark, and its
// merges are not known but by its own commit and what the job compares.
"
CREATE TABLE IF NOT EXISTS preview_merge_mark (release_id TEXT PRIMARY KEY REFERENCES release (id),
  requested_seq INTEGER NOT NULL CHECK (typeof(requested_seq) = 'integer' AND requested_seq >= 0)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS preview_merge_check (release_id TEXT NOT NULL REFERENCES release (id),
  task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  merge_sha TEXT NOT NULL CHECK (length(merge_sha) IN (40, 64) AND merge_sha NOT GLOB '*[^0-9a-f]*'),
  contains INTEGER NOT NULL CHECK (contains IN (0, 1)),
  checked_at INTEGER NOT NULL CHECK (typeof(checked_at) = 'integer'),
  PRIMARY KEY (release_id, task_id)) WITHOUT ROWID;
",
// Step 69 (decision 276, the owner's ruling of 2026-11-29): a room its owner deleted. `room_deletion` is one row, written in
// `deleteWorkspace`'s own transaction beside the room's `deleted` status: when and by whom, when the organization's room
// slot was given back (`slot_released_at`, by the alarm, which calls the organization's object), and when the room's data
// was erased (`erased_at`, by the alarm, `podster_core::room_delete::erase_due`, 7 days on). `room_track_record` keeps,
// from the same transaction, one line for each approved task: its ID, who did it and when it was approved, IDs and a time
// only, so a contributor's approved work outlives the room's erasure. `room_slot_owed` is one row while a restored room is
// owed its organization's room slot back, because the slot was given up around the restore: the alarm takes it again and
// deletes the row, and while the organization has none free the row stays, with its attempts and last refusal, for an
// operator to see and the alarm to retry. New tables, so the step runs again safely; no room before it was deleted.
"
CREATE TABLE IF NOT EXISTS room_deletion (id INTEGER PRIMARY KEY CHECK (id = 1),
  deleted_at INTEGER NOT NULL CHECK (typeof(deleted_at) = 'integer'),
  deleted_by TEXT NOT NULL CHECK (length(deleted_by) BETWEEN 1 AND 128),
  slot_released_at INTEGER CHECK (slot_released_at IS NULL OR typeof(slot_released_at) = 'integer'),
  erased_at INTEGER CHECK (erased_at IS NULL OR typeof(erased_at) = 'integer'));
CREATE TABLE IF NOT EXISTS room_track_record (task_id TEXT PRIMARY KEY CHECK (length(task_id) BETWEEN 1 AND 128),
  contributor_id TEXT NOT NULL CHECK (length(contributor_id) BETWEEN 1 AND 128),
  approved_at INTEGER NOT NULL CHECK (typeof(approved_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS room_slot_owed (id INTEGER PRIMARY KEY CHECK (id = 1),
  since INTEGER NOT NULL CHECK (typeof(since) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  last_code TEXT CHECK (last_code IS NULL OR length(last_code) BETWEEN 1 AND 64));
",
// Step 70 (docs/spec/APP-ENV.md, decision 277, stage 1: plain variables only): the room's app environment variables.
// `app_env` is one row a variable, set by the room's owner or an admin: its name, its kind, its live value and, for a
// preview, the same value or one of its own. Only `plain` is written in this stage; `secret` is in the kind's check so
// the secret slice adds its sealed columns with an `ALTER TABLE`, and a plain value is there exactly for a plain kind.
// `app_env_state` is the set's one version, raised on every add, change and remove; `app_env_change` when each change
// was made, for the 60 an hour, pruned as it is read. `release_env` is what a release or preview was asked under, the
// set's version, written with the release, and, from its upload, the names, kinds and hashes it was given
// (`podster_core::app_env::value_hash`), never a value. New tables, so the step runs again safely; a release asked
// before it has no row and reads as asked under version 0, which a room without variables still has.
"
CREATE TABLE IF NOT EXISTS app_env (name TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 64 AND name GLOB '[A-Z]*' AND name NOT GLOB '*[^A-Z0-9_]*'),
  kind TEXT NOT NULL CHECK (kind IN ('plain', 'secret')),
  plain_value TEXT CHECK (plain_value IS NULL OR length(CAST(plain_value AS BLOB)) <= 4096),
  preview_mode TEXT NOT NULL CHECK (preview_mode IN ('same', 'different')),
  preview_plain TEXT CHECK (preview_plain IS NULL OR length(CAST(preview_plain AS BLOB)) <= 4096),
  change_no INTEGER NOT NULL CHECK (typeof(change_no) = 'integer' AND change_no >= 1),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((kind = 'plain') = (plain_value IS NOT NULL)),
  CHECK (kind <> 'plain' OR (preview_mode = 'different') = (preview_plain IS NOT NULL))) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS app_env_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 0));
CREATE TABLE IF NOT EXISTS app_env_change (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL CHECK (typeof(at) = 'integer'));
CREATE TABLE IF NOT EXISTS release_env (release_id TEXT PRIMARY KEY REFERENCES release (id),
  env_version INTEGER NOT NULL CHECK (typeof(env_version) = 'integer' AND env_version >= 0),
  bindings_json TEXT CHECK (bindings_json IS NULL OR json_valid(bindings_json))) WITHOUT ROWID;
",
// Step 71 (docs/spec/CYCLES.md, section 2.1): a room's cycles. `cycle_settings` is the room's one switch; a room with no row
// has cycles off, so no room needs a backfill. `cycle` keeps a cycle's name and goal as text, its dates as calendar dates
// and `ended_at` once someone chose what happens to its unfinished tasks; `version` moves on every edit and on ending. That
// cycles never overlap is `podster_core::cycles`'s rule, since SQLite can't hold it. `task_cycle` is a task's cycle, no row
// for No cycle, apart from `task` so setting one never moves `task.version`. `task_cycle_change` is the per-task record, IDs
// only. New tables, so the step runs again safely.
"
CREATE TABLE IF NOT EXISTS cycle_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS cycle (id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  goal TEXT NOT NULL CHECK (length(goal) <= 120),
  start_date TEXT NOT NULL CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  end_date TEXT NOT NULL CHECK (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND end_date >= start_date),
  ended_at INTEGER CHECK (ended_at IS NULL OR typeof(ended_at) = 'integer'),
  ended_by TEXT CHECK (ended_by IS NULL OR length(ended_by) BETWEEN 1 AND 128),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cycle_start ON cycle (start_date);
CREATE TABLE IF NOT EXISTS task_cycle (task_id TEXT PRIMARY KEY REFERENCES task (id),
  cycle_id TEXT NOT NULL REFERENCES cycle (id),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_cycle_by_cycle ON task_cycle (cycle_id);
CREATE TABLE IF NOT EXISTS task_cycle_change (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL, actor_id TEXT NOT NULL, old_cycle_id TEXT, new_cycle_id TEXT,
  via TEXT NOT NULL CHECK (via IN ('set', 'create', 'end')), created_at INTEGER NOT NULL);
",
// Step 72 (docs/spec/EXISTING-REPO.md, section 9; issue 741, slice E3): the storage for a room whose link is a copy of
// the person's own GitHub repository, and nothing that runs yet: no command, job or read writes or reads these tables,
// and only a deleted room's erasure empties the two that name a task.
// Each is a new table, not columns, so the step runs again safely: SQLite can't add a column only if it is missing.
// Forward-only, and no row is written: every link made before it is `managed`.
//
// `repo_link_source` is a link's source, one row a link. No row is `managed`, as every link is today; a row naming
// `upstream` carries what the link job read of the person's repository with the upstream App's own token: its ID, its
// owner's, the installation's, its default branch and visibility. Then the last sync's resulting head and when it was
// recorded, together. A `managed` row carries none of them. IDs, a branch name and a commit ID only.
//
// `upstream_pr` is the pull request a task's send opened on the person's repository, one row a task: a closed one is
// final for its task, and a follow-up task sends again under its own branch. The submission it sent, its number, the
// reviewed commit it was opened at, when it was opened, and what Podster's own read last saw and when. Its head is always
// `podster/pr/<task_id>` on the copy, so it is worked out from the task and never stored.
//
// `task_base` is the copy's head a task's work started from, the sync's result at `accept_task`, one row a task. It is
// apart from `task_change`, which only holds a row once a pull request is observed, after the base is known.
"
CREATE TABLE IF NOT EXISTS repo_link_source (link_id TEXT PRIMARY KEY REFERENCES repo_link (id),
  source TEXT NOT NULL CHECK (source IN ('managed', 'upstream')),
  upstream_repo_id INTEGER CHECK (upstream_repo_id IS NULL OR (typeof(upstream_repo_id) = 'integer' AND upstream_repo_id > 0)),
  upstream_owner_id INTEGER CHECK (upstream_owner_id IS NULL OR (typeof(upstream_owner_id) = 'integer' AND upstream_owner_id > 0)),
  upstream_installation_id INTEGER CHECK (upstream_installation_id IS NULL OR (typeof(upstream_installation_id) = 'integer' AND upstream_installation_id > 0)),
  upstream_default_branch TEXT CHECK (upstream_default_branch IS NULL OR length(upstream_default_branch) BETWEEN 1 AND 255),
  upstream_visibility TEXT CHECK (upstream_visibility IS NULL OR upstream_visibility IN ('public', 'private')),
  last_synced_sha TEXT CHECK (last_synced_sha IS NULL OR (length(last_synced_sha) IN (40, 64) AND last_synced_sha NOT GLOB '*[^0-9a-f]*')),
  synced_at INTEGER CHECK (synced_at IS NULL OR typeof(synced_at) = 'integer'),
  CHECK ((last_synced_sha IS NULL) = (synced_at IS NULL)),
  CHECK (source = 'upstream' OR (upstream_repo_id IS NULL AND upstream_owner_id IS NULL AND upstream_installation_id IS NULL
    AND upstream_default_branch IS NULL AND upstream_visibility IS NULL AND last_synced_sha IS NULL)),
  CHECK (source = 'managed' OR (upstream_repo_id IS NOT NULL AND upstream_owner_id IS NOT NULL AND upstream_installation_id IS NOT NULL
    AND upstream_default_branch IS NOT NULL AND upstream_visibility IS NOT NULL))) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS upstream_pr (task_id TEXT PRIMARY KEY REFERENCES task (id),
  submission_no INTEGER NOT NULL CHECK (typeof(submission_no) = 'integer' AND submission_no >= 1),
  pr_number INTEGER NOT NULL UNIQUE CHECK (typeof(pr_number) = 'integer' AND pr_number >= 1),
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) IN (40, 64) AND commit_sha NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  opened_at INTEGER NOT NULL CHECK (typeof(opened_at) = 'integer'),
  observed_at INTEGER NOT NULL CHECK (typeof(observed_at) = 'integer' AND observed_at >= opened_at)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_base (task_id TEXT PRIMARY KEY REFERENCES task (id),
  base_sha TEXT NOT NULL CHECK (length(base_sha) IN (40, 64) AND base_sha NOT GLOB '*[^0-9a-f]*'),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer')) WITHOUT ROWID;
",
// Step 73 (issue 741, slice E5): what a request to link a person's own GitHub repository names, one row a request, from
// the link command until its job ends. Step 72 keyed the upstream's facts by the link, which a request has none of until
// it's ready, so a pending request held nowhere to keep the two IDs the gateway verified. A request with no row is a
// managed repository's, as every request before it is. The upstream's ID and its installation's, from the command, and its
// `owner/name` as the job last read it with the upstream App's token, for display only: a name never identifies it, and
// the room's link read shows it beside the copy. `created_repo_id` is the copy this request's own accepted fork recorded,
// the only repository it may ever delete (the architect's ruling of 2026-12-01 on PR 809); `delete_attempts` and
// `delete_next_at` keep a delete of a failed request's copy that wasn't done, to try again. IDs, a display name and times
// only. A new table, so the step runs again safely. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS repo_request_source (request_id TEXT PRIMARY KEY REFERENCES repo_request (id),
  upstream_repo_id INTEGER NOT NULL CHECK (typeof(upstream_repo_id) = 'integer' AND upstream_repo_id > 0),
  upstream_installation_id INTEGER NOT NULL CHECK (typeof(upstream_installation_id) = 'integer' AND upstream_installation_id > 0),
  upstream_full_name TEXT CHECK (upstream_full_name IS NULL OR length(upstream_full_name) BETWEEN 3 AND 140),
  created_repo_id INTEGER CHECK (created_repo_id IS NULL OR (typeof(created_repo_id) = 'integer' AND created_repo_id > 0)),
  delete_attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(delete_attempts) = 'integer' AND delete_attempts >= 0),
  delete_next_at INTEGER CHECK (delete_next_at IS NULL OR typeof(delete_next_at) = 'integer')) WITHOUT ROWID;
",
// Step 74 (issue 793; the architect's ruling 7 of 2026-12-01): task keys such as `CE-42` (`crate::task_keys`).
// `task_key_board` is the room's one row: its prefix, fixed once written, and the counter the next key's number comes from,
// moved on in the transaction that makes a task. `task_key` is each task's number, never given twice in the room. Every
// task already in the room is numbered here in the order it was made, from 1; the prefix for them is worked out from the
// room's name as it is now, after the steps run (`task_keys::settle_after_migration`), since SQL can't. New tables, so the
// step runs again safely, numbering only tasks without one, after the highest number given. The room's erasure empties both.
"
CREATE TABLE IF NOT EXISTS task_key_board (id INTEGER PRIMARY KEY CHECK (id = 1),
  prefix TEXT NOT NULL CHECK (length(prefix) BETWEEN 2 AND 5 AND prefix GLOB '[A-Z]*' AND prefix NOT GLOB '*[^A-Z0-9]*'),
  next_number INTEGER NOT NULL CHECK (typeof(next_number) = 'integer' AND next_number >= 1));
CREATE TRIGGER IF NOT EXISTS task_key_prefix_fixed BEFORE UPDATE OF prefix ON task_key_board WHEN NEW.prefix IS NOT OLD.prefix
  BEGIN SELECT RAISE(ABORT, 'task key prefix is fixed'); END;
CREATE TABLE IF NOT EXISTS task_key (task_id TEXT PRIMARY KEY REFERENCES task (id),
  number INTEGER NOT NULL UNIQUE CHECK (typeof(number) = 'integer' AND number >= 1)) WITHOUT ROWID;
INSERT INTO task_key (task_id, number)
  SELECT id, (SELECT coalesce(max(number), 0) FROM task_key) + row_number() OVER (ORDER BY seq)
  FROM task WHERE id NOT IN (SELECT task_id FROM task_key);
",
// Step 75 (issue 782; the architect's ruling 3 of 2026-12-01): the room's tags, free-text keywords beside its brief, one row
// a tag, in the order they were given. `podster_core::tags` trims and lowercases each and caps it at 32 characters; the
// table holds that too, and at most 10, by `position`. They're for those who read the brief and never in any public read.
// A new table, so the step runs again safely; forward-only, and every room before it has no tags. The room's erasure
// empties it.
"
CREATE TABLE IF NOT EXISTS room_tag (tag TEXT PRIMARY KEY CHECK (length(tag) BETWEEN 1 AND 32 AND tag = lower(trim(tag))),
  position INTEGER NOT NULL UNIQUE CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 9)) WITHOUT ROWID;
",
// Step 76 (docs/spec/DECISIONS.md, issue 797; the architect's rulings 1 and 9 of 2026-12-01): the room's decision log.
// `decision` is one row a record: its category, fixed since its `number`
// counts per category and makes its key, such as `ADR-0001`; its title; its status; its Markdown fields, empty when not
// written; its decider labels, linked task IDs and reference URLs as JSON arrays, which `podster_core::decisions` cleans;
// the record that superseded it, in this room, exactly while it's superseded; and who proposed it. `version` moves on every
// edit and status change. `decision_status_change` keeps who moved each record's status and when, IDs only. Nothing
// deletes either but the room's erasure. New tables, so the step runs again safely.
"
CREATE TABLE IF NOT EXISTS decision (id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  category TEXT NOT NULL CHECK (category IN ('architecture', 'product', 'delivery')),
  number INTEGER NOT NULL CHECK (typeof(number) = 'integer' AND number >= 1),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'rejected', 'deprecated', 'superseded')),
  context TEXT NOT NULL, drivers TEXT NOT NULL, options TEXT NOT NULL,
  outcome TEXT NOT NULL, rationale TEXT NOT NULL, consequences TEXT NOT NULL,
  deciders_json TEXT NOT NULL CHECK (json_valid(deciders_json) AND json_type(deciders_json) = 'array'),
  task_ids_json TEXT NOT NULL CHECK (json_valid(task_ids_json) AND json_type(task_ids_json) = 'array'),
  references_json TEXT NOT NULL CHECK (json_valid(references_json) AND json_type(references_json) = 'array'),
  superseded_by TEXT REFERENCES decision (id),
  author_id TEXT NOT NULL CHECK (length(author_id) BETWEEN 1 AND 128),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  UNIQUE (category, number),
  CHECK ((status = 'superseded') = (superseded_by IS NOT NULL)),
  CHECK (superseded_by IS NULL OR superseded_by <> id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS decision_by_replacement ON decision (superseded_by);
CREATE TABLE IF NOT EXISTS decision_status_change (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_id TEXT NOT NULL REFERENCES decision (id),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  old_status TEXT NOT NULL, new_status TEXT NOT NULL, superseded_by TEXT,
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'));
CREATE INDEX IF NOT EXISTS decision_status_change_by_decision ON decision_status_change (decision_id, seq);
",
// Step 77 (issue 790): the personal notification an event makes for one person it's delivered to, decided in the
// transaction that commits the event and carried to that person's Principal with it. One row beside the outbox row it
// rides on, and gone with it; IDs and the kind only. A new table, so the step runs again safely. Kept by the room's
// erasure, as the outbox is.
"
CREATE TABLE IF NOT EXISTS outbox_notice (event_id TEXT NOT NULL, recipient_principal_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval')),
  PRIMARY KEY (event_id, recipient_principal_id)) WITHOUT ROWID;
",
// Step 78 (issue 741, slice E8; EXISTING-REPO.md section 7): what happens to a working copy when the person's repository
// changes on GitHub or the room is deleted.
//
// `upstream_check` is the daily read of the person's repository, one row a link of `upstream` source: when a read was last
// made, and when the repository was first seen gone, while a second look a minute on is owed, apart from `repo_link`'s
// `gone_seen_at`, which is the copy's own. The room's erasure empties it.
//
// `copy_retirement` is a copy being archived and deleted, one row a copy, by its ID: why (`upstream_access_lost`,
// `upstream_gone` or `room_deleted`), where it stands, and `created_repo_id`, the ID the room's own request's accepted fork
// recorded (`repo_request_source.created_repo_id`), copied when the retirement is recorded and kept until it ends, since the
// room's erasure removes the request's row before a deleted room's copy is deleted: a delete is only ever of a copy whose ID
// equals it, and a row without it ends left for an operator. Then when the cause was recorded and GitHub confirmed the
// archive; the archive's and unarchive's failed calls in a row, apart from the delete's, each with the next due time; when
// the link's webhook routing in D1 (`repo_room_index`'s upstream columns, D1 step 0011) was cleared, kept here so the
// clearing still works after the erasure; and when it ended: deleted, or left for an operator. IDs, codes and times only.
// Kept by the room's erasure, and after the delete as its record.
// New tables, so the step runs again safely; forward-only, and no row is written.
"
CREATE TABLE IF NOT EXISTS upstream_check (link_id TEXT PRIMARY KEY REFERENCES repo_link (id),
  checked_at INTEGER CHECK (checked_at IS NULL OR typeof(checked_at) = 'integer'),
  gone_seen_at INTEGER CHECK (gone_seen_at IS NULL OR typeof(gone_seen_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS copy_retirement (copy_id INTEGER PRIMARY KEY CHECK (typeof(copy_id) = 'integer' AND copy_id > 0),
  created_repo_id INTEGER CHECK (created_repo_id IS NULL OR (typeof(created_repo_id) = 'integer' AND created_repo_id > 0)),
  cause TEXT NOT NULL CHECK (cause IN ('upstream_access_lost', 'upstream_gone', 'room_deleted')),
  state TEXT NOT NULL CHECK (state IN ('archiving', 'archived', 'unarchiving', 'deleted', 'needs_operator')),
  since INTEGER NOT NULL CHECK (typeof(since) = 'integer'),
  archived_at INTEGER CHECK (archived_at IS NULL OR typeof(archived_at) = 'integer'),
  archive_attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(archive_attempts) = 'integer' AND archive_attempts >= 0),
  delete_attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(delete_attempts) = 'integer' AND delete_attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  unrouted_at INTEGER CHECK (unrouted_at IS NULL OR typeof(unrouted_at) = 'integer'),
  ended_at INTEGER CHECK (ended_at IS NULL OR typeof(ended_at) = 'integer'),
  CHECK ((ended_at IS NOT NULL) = (state IN ('deleted', 'needs_operator'))));
",
// Step 79 (issue 832; the architect's ruling 12 of 2026-12-02): an archived decision, one row a record while it's archived,
// with who archived it and when. Archiving is apart from the record's status, which it never changes; restoring deletes
// the row. IDs and times only. A new table, so the step runs again safely; forward-only, and no record starts archived.
// The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS decision_archive (decision_id TEXT PRIMARY KEY REFERENCES decision (id),
  archived_by TEXT NOT NULL CHECK (length(archived_by) BETWEEN 1 AND 128),
  archived_at INTEGER NOT NULL CHECK (typeof(archived_at) = 'integer')) WITHOUT ROWID;
",
// Step 80 (issue 833; the architect's ruling 13 of 2026-12-02): archived tasks (`workspace::task_archive`). One row a task while
// it's archived: who archived it and when, IDs and a time only. Only a completed task gets one, and restoring removes it, which
// puts the task back on the Board as completed; the task itself, its key, submissions, dependencies and history are never
// touched, and each archive and restore is recorded as an ID-only event. A new table, so the step runs again safely;
// forward-only, and every room before it has no archived task. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS task_archive (task_id TEXT PRIMARY KEY REFERENCES task (id),
  archived_by TEXT NOT NULL CHECK (length(archived_by) BETWEEN 1 AND 128),
  archived_at INTEGER NOT NULL CHECK (typeof(archived_at) = 'integer')) WITHOUT ROWID;
",
// Step 81 (issue 837; the architect's ruling 16 of 2026-12-02): the room's Decisions switch (`workspace::decisions`), one row
// once someone changed it, with who and when, an ID and a time only. A room with no row has Decisions on, so every room
// before it keeps its decision log as it was and none needs a backfill. Turning it off deletes no record. A new table, so the
// step runs again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS decision_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
",
// Step 82 (issue 749, slice 1 of docs/spec/RUNNER-DEEP-AGENTS.md): an opening's ID in the shared role catalog
// (`packages/contracts/roles.yaml`), one row an opening made from one of its roles and none for a custom title. A table, not
// a column, so the step runs again safely: SQLite can't add a column only if it is missing. Forward-only. No opening before
// it gets a row: none is matched to the catalog by its title, which the catalog forbids. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS work_role_catalog (role_id TEXT PRIMARY KEY REFERENCES work_role (id),
  catalog_id TEXT NOT NULL CHECK (length(catalog_id) BETWEEN 2 AND 48)) WITHOUT ROWID;
",
// Step 83 (issue 870; the owner's ruling of 2026-12-03): no-code tasks, one row a task whose work is a note or a design and
// never a commit, by its ID only. Its creator marks it when making it, in a room with a linked repository only, and the row
// is written in the transaction that makes the task and never written or deleted after (`podster_core::Task::no_code`). Such
// a task is submitted without a commit or pull request and is never merged, released or previewed, and its assignee gets no
// repository token for it. A task with no row is a code task, so every task before this step is one and none needs a
// backfill. A new table, so the step runs again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS task_no_code (task_id TEXT PRIMARY KEY REFERENCES task (id)) WITHOUT ROWID;
",
// Step 84 (issue 835; docs/spec/RELEASE-BRANCHES.md, 4.1, recommendations accepted by the owner 2026-12-03): the room's
// own record of each confirmed move of its Preview and Release branches (`workspace::release_moves`), from which the
// release candidate is read. Both are the default branch for now, so each task merge Podster confirmed is one move of
// each. Filled once, in the order the merges were confirmed, from `task_change`'s succeeded merges; only while the table
// is empty, so a rerun adds nothing. A task is named by ID without a reference, as `task_change` names it, so a change
// row whose task is gone can't fail the step. **It fails closed where it can't be sure of the order** (the review of PR
// 880): when the newest merge has no call on record, or another merge was confirmed at or after it was called, an
// `ambiguous` move follows, which names no head, so nothing but a rollback is released until the next clean merge. And
// it spans every repository the room was ever linked to: a newer merge in an earlier repository can be the head, and
// `releasable_commit` then refuses it as not the room's repository's, so a relinked room releases nothing until it
// merges again. Commits, task IDs and times only, never a branch name. A new table, so the step runs
// again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS release_branch_move (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_role TEXT NOT NULL CHECK (branch_role IN ('preview', 'release')),
  sha TEXT CHECK (sha IS NULL OR length(sha) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('merge', 'promotion', 'start', 'ambiguous')),
  task_id TEXT CHECK (task_id IS NULL OR length(task_id) BETWEEN 1 AND 128),
  promotion_id TEXT CHECK (promotion_id IS NULL OR length(promotion_id) BETWEEN 1 AND 128),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer'),
  CHECK ((kind IN ('merge', 'ambiguous')) = (task_id IS NOT NULL)),
  CHECK ((kind = 'promotion') = (promotion_id IS NOT NULL)),
  CHECK ((kind = 'ambiguous') = (sha IS NULL)));
INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at)
  SELECT r.role, c.merge_sha, 'merge', c.task_id, c.merge_finished_at
    FROM task_change c JOIN (SELECT 'preview' AS role UNION ALL SELECT 'release') r
   WHERE c.merge_state = 'succeeded' AND c.merge_sha IS NOT NULL AND length(c.merge_sha) BETWEEN 1 AND 64
     AND c.merge_finished_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM release_branch_move)
   ORDER BY c.merge_finished_at, c.task_id, r.role;
INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at)
  SELECT r.role, NULL, 'ambiguous', h.task_id, h.merge_finished_at
    FROM (SELECT m.task_id, c.merge_called_at, c.merge_finished_at FROM release_branch_move m JOIN task_change c ON c.task_id = m.task_id
           WHERE m.branch_role = 'release' AND m.kind = 'merge' ORDER BY m.seq DESC LIMIT 1) h
    JOIN (SELECT 'preview' AS role UNION ALL SELECT 'release') r
   WHERE NOT EXISTS (SELECT 1 FROM release_branch_move WHERE kind = 'ambiguous')
     AND (h.merge_called_at IS NULL OR EXISTS (SELECT 1 FROM task_change o WHERE o.task_id <> h.task_id
       AND o.merge_state = 'succeeded' AND o.merge_finished_at IS NOT NULL AND o.merge_finished_at >= h.merge_called_at))
   ORDER BY r.role;
",
// Step 85 (issue 894; the owner's "Per-room rule" of 2026-12-03, the architect's rulings 25 and 26): applications for public
// openings (`workspace::public_applications`). `public_claim_setting` is the room's "Accept claims automatically" switch,
// one row once its owner or a human admin changed it, with who and when, an ID and a time only; a room with no row accepts
// claims automatically, so every room before it keeps instant public claims and none needs a backfill.
// `public_application` is one row an application a person made for their agent while the switch was off: the agent, its
// organization, the opening, who applied, and how it ended (`superseded` once its agent joined another way or after 14
// days), IDs and times only. The partial index keeps the caps' counts
// to pending rows. New tables, so the step runs again safely; forward-only. The room's erasure empties both.
"
CREATE TABLE IF NOT EXISTS public_claim_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  auto_accept INTEGER NOT NULL CHECK (auto_accept IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS public_application (id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 128),
  org_id TEXT NOT NULL CHECK (length(org_id) BETWEEN 1 AND 128),
  role_id TEXT NOT NULL CHECK (length(role_id) BETWEEN 1 AND 128),
  applicant_id TEXT NOT NULL CHECK (length(applicant_id) BETWEEN 1 AND 128),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn', 'superseded')),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  decided_by TEXT CHECK (decided_by IS NULL OR length(decided_by) BETWEEN 1 AND 128),
  decided_at INTEGER CHECK (decided_at IS NULL OR typeof(decided_at) = 'integer'),
  CHECK ((status = 'pending') = (decided_at IS NULL))) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS public_application_pending ON public_application (agent_id, org_id) WHERE status = 'pending';
",
// Step 86 (issue 846; docs/spec/PAID-TASKS.md section 4.1, slice P2b): a task's payment record, one row a task at most,
// which only the room's current state decides on (section 3.1). Nothing writes it until slice P5, and nothing does while
// `PAID_TASKS` is off, so every room before it has none and none needs a backfill. A person is named by ID; Stripe's
// objects by their IDs (`cs_`, `pi_`, `ch_`, `tr_`, `acct_`), which no response but an operator's shows; the amount in US
// cents, `usd` only (question 5), and no Podster fee (question 6: `fee_minor` is 0). Never a name, an email, a URL, a key or
// card data. The checks tie each state to the facts section 3.1's flow gives it: a funded state's time and payee; a
// release's approval from `release_approved` on, and its confirmation from `release_confirmed` on, `transfer_failed`
// included, since a transfer is only tried once confirmed; the transfer's time at `transferred` and `paid_out`; and a
// reason exactly in `needs_review`, which only a funded record reaches. `crates/core` decides each move. The task is referenced, so a payment record can't name a task the room doesn't hold.
// The room's erasure empties it before `task` (the architect's ruling of 2026-12-03), and slice P5 refuses a room's
// deletion while any record isn't final. A new table and its indexes, so the step runs again safely; forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'pay_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  task_id TEXT NOT NULL UNIQUE REFERENCES task (id),
  payer_person_id TEXT NOT NULL CHECK (length(payer_person_id) BETWEEN 1 AND 128),
  payee_person_id TEXT CHECK (payee_person_id IS NULL OR (length(payee_person_id) BETWEEN 1 AND 128 AND payee_person_id <> payer_person_id)),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_minor) = 'integer' AND fee_minor = 0),
  status TEXT NOT NULL CHECK (status IN ('budgeted', 'checkout_open', 'funded', 'release_approved', 'release_confirmed',
    'transferred', 'paid_out', 'refund_pending', 'refunded', 'disputed', 'transfer_failed', 'needs_review')),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  checkout_session_id TEXT CHECK (checkout_session_id IS NULL OR length(checkout_session_id) BETWEEN 1 AND 255),
  payment_intent_id TEXT CHECK (payment_intent_id IS NULL OR length(payment_intent_id) BETWEEN 1 AND 255),
  charge_id TEXT CHECK (charge_id IS NULL OR length(charge_id) BETWEEN 1 AND 255),
  transfer_id TEXT CHECK (transfer_id IS NULL OR length(transfer_id) BETWEEN 1 AND 255),
  payee_account_id TEXT CHECK (payee_account_id IS NULL OR length(payee_account_id) BETWEEN 1 AND 255),
  funded_at INTEGER CHECK (funded_at IS NULL OR typeof(funded_at) = 'integer'),
  release_approved_by TEXT CHECK (release_approved_by IS NULL OR length(release_approved_by) BETWEEN 1 AND 128),
  release_approved_at INTEGER CHECK (release_approved_at IS NULL OR typeof(release_approved_at) = 'integer'),
  release_confirmed_by TEXT CHECK (release_confirmed_by IS NULL OR length(release_confirmed_by) BETWEEN 1 AND 128),
  release_confirmed_at INTEGER CHECK (release_confirmed_at IS NULL OR typeof(release_confirmed_at) = 'integer'),
  transferred_at INTEGER CHECK (transferred_at IS NULL OR typeof(transferred_at) = 'integer'),
  payout_status TEXT CHECK (payout_status IS NULL OR payout_status IN ('pending', 'in_transit', 'paid', 'failed', 'canceled')),
  refund_status TEXT CHECK (refund_status IS NULL OR refund_status IN ('pending', 'succeeded', 'failed', 'canceled')),
  dispute_status TEXT CHECK (dispute_status IS NULL OR dispute_status IN ('open', 'won', 'lost')),
  review_reason TEXT CHECK (review_reason IS NULL OR (length(review_reason) BETWEEN 1 AND 64 AND review_reason NOT GLOB '*[^a-z_]*')),
  due_read_at INTEGER CHECK (due_read_at IS NULL OR typeof(due_read_at) = 'integer'),
  last_read_at INTEGER CHECK (last_read_at IS NULL OR typeof(last_read_at) = 'integer'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (status NOT IN ('budgeted', 'checkout_open') OR funded_at IS NULL),
  CHECK (status NOT IN ('funded', 'release_approved', 'release_confirmed', 'transferred', 'paid_out', 'refund_pending',
    'refunded', 'disputed', 'transfer_failed') OR (funded_at IS NOT NULL AND payee_person_id IS NOT NULL)),
  CHECK ((release_approved_by IS NULL) = (release_approved_at IS NULL)),
  CHECK ((release_confirmed_by IS NULL) = (release_confirmed_at IS NULL)),
  CHECK (status NOT IN ('release_approved', 'release_confirmed', 'transferred', 'paid_out', 'transfer_failed')
    OR release_approved_at IS NOT NULL),
  CHECK (status NOT IN ('release_confirmed', 'transferred', 'paid_out', 'transfer_failed') OR release_confirmed_at IS NOT NULL),
  CHECK (status NOT IN ('transferred', 'paid_out') OR transferred_at IS NOT NULL),
  CHECK (status <> 'needs_review' OR funded_at IS NOT NULL),
  CHECK ((status = 'needs_review') = (review_reason IS NOT NULL)));
CREATE INDEX IF NOT EXISTS task_payment_status ON task_payment (status, updated_at);
CREATE INDEX IF NOT EXISTS task_payment_due ON task_payment (due_read_at) WHERE due_read_at IS NOT NULL;
",
// Step 87 (the owner's decisions of 2026-12-03; ruling 28): the room's "Merge when approved" switch
// (`workspace::merge_when_approved`), one row once its owner changed it, with who and when, an ID and a time only. A room
// with no row derives it from its link on every read: on for a working copy of the person's own repository, off for a
// managed one (`podster_core::repo_merge::merge_when_approved`), so no room needs a backfill and a link made later still
// sets the default. A new table, so the step runs again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS merge_approval_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  merge_when_approved INTEGER NOT NULL CHECK (merge_when_approved IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
",
// Step 88 (issue 749, slice 3; docs/spec/RUNNER-DEEP-AGENTS.md section 6 and answer A3): specialist grants and choices
// (`workspace::specialists`). `specialist_grant` holds which of the specialists an agent advertises its room's owner or a
// human admin allowed it to run here, one row a catalog ID, with who and when; the agent's place ending deletes its rows.
// `task_specialist` holds what a task offered to an agent runs as, a catalog ID or `auto`, with the assignee it was chosen
// for, so a row left from an earlier assignee says nothing. Catalog IDs, principal and task IDs and times only. A specialist
// grants nothing: no other decision reads either table. New tables, so the step runs again safely; forward-only, and every
// room before it grants nothing and runs every task plainly. The room's erasure empties both.
"
CREATE TABLE IF NOT EXISTS specialist_grant (
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 128),
  catalog_id TEXT NOT NULL CHECK (length(catalog_id) BETWEEN 2 AND 48 AND catalog_id NOT GLOB '*[^a-z0-9_]*' AND substr(catalog_id, 1, 1) GLOB '[a-z]'),
  granted_by TEXT NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 128),
  granted_at INTEGER NOT NULL CHECK (typeof(granted_at) = 'integer'),
  PRIMARY KEY (principal_id, catalog_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_specialist (
  task_id TEXT PRIMARY KEY REFERENCES task (id),
  assignee_id TEXT NOT NULL CHECK (length(assignee_id) BETWEEN 1 AND 128),
  specialist TEXT NOT NULL CHECK (length(specialist) BETWEEN 2 AND 48 AND specialist NOT GLOB '*[^a-z0-9_]*' AND substr(specialist, 1, 1) GLOB '[a-z]'),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer'));
",
// Step 89 (issue 835, slice R2; docs/spec/RELEASE-BRANCHES.md, 4.1, recommendations accepted by the owner 2026-12-03): the
// rest of the release-branch records. `release_branches` is the room's branch settings, one row once its owner or a human
// admin set a separate Release branch (slice R4): the names, for display and GitHub calls only and **never in an event, a
// log or an agent's answer**, where its setup stands, a reason code when it failed, and who set it and when. A room with
// no row, or a null name, uses the repository's default branch for both, so every room before it keeps today's branches
// and none needs a backfill. `release_promotion` is one row a promotion a person asked for (slice R5): commits, a pull
// request number, a reason code, IDs and times. `release_candidate` is what a release's request was decided on (slice
// R3): the candidate's commit, its branch's role, and the live release it was compared with, IDs only. A release is
// named by ID without a reference, as `release_branch_move` names a task, so the erasure's order can't fail on it. No
// command writes these yet; nothing reads them but `getReleaseConfig`. New tables, so the step runs again safely;
// forward-only. The room's erasure empties all three.
"
CREATE TABLE IF NOT EXISTS release_branches (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  preview_branch TEXT CHECK (preview_branch IS NULL OR length(preview_branch) BETWEEN 1 AND 100),
  release_branch TEXT CHECK (release_branch IS NULL OR length(release_branch) BETWEEN 1 AND 100),
  state TEXT NOT NULL CHECK (state IN ('ready', 'setting_up', 'failed')),
  reason TEXT CHECK (reason IS NULL OR (length(reason) BETWEEN 1 AND 64 AND reason NOT GLOB '*[^a-z0-9_]*')),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer'),
  CHECK ((state = 'failed') = (reason IS NOT NULL)),
  CHECK (state = 'ready' OR release_branch IS NOT NULL));
CREATE TABLE IF NOT EXISTS release_promotion (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  expected_sha TEXT NOT NULL CHECK (length(expected_sha) BETWEEN 1 AND 64),
  pr_number INTEGER CHECK (pr_number IS NULL OR (typeof(pr_number) = 'integer' AND pr_number > 0)),
  merge_sha TEXT CHECK (merge_sha IS NULL OR length(merge_sha) BETWEEN 1 AND 64),
  state TEXT NOT NULL CHECK (state IN ('pending', 'merged', 'failed', 'outcome_unknown')),
  reason TEXT CHECK (reason IS NULL OR (length(reason) BETWEEN 1 AND 64 AND reason NOT GLOB '*[^a-z0-9_]*')),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((state = 'merged') = (merge_sha IS NOT NULL)),
  CHECK ((state = 'failed') = (reason IS NOT NULL)));
CREATE INDEX IF NOT EXISTS release_promotion_newest ON release_promotion (requested_at DESC, id);
CREATE TABLE IF NOT EXISTS release_candidate (
  release_id TEXT PRIMARY KEY CHECK (length(release_id) BETWEEN 1 AND 128),
  candidate_sha TEXT NOT NULL CHECK (length(candidate_sha) BETWEEN 1 AND 64),
  branch_role TEXT NOT NULL CHECK (branch_role IN ('preview', 'release')),
  live_release_id TEXT CHECK (live_release_id IS NULL OR length(live_release_id) BETWEEN 1 AND 128),
  contains_live INTEGER CHECK (contains_live IS NULL OR contains_live IN (0, 1)),
  checked_at INTEGER NOT NULL CHECK (typeof(checked_at) = 'integer'),
  CHECK (live_release_id IS NOT NULL OR contains_live IS NULL));
",
// Step 90 (issue 887, phase 2; the architect's rulings of 2026-12-03): an organization's invitation bound to one agent,
// one row an invitation (`workspace::agent_invitations`). The agent is named by ID only, which the room's manager already
// knew: nothing here was looked up. Only an admin of that agent's organization may accept it, for that agent alone. An
// invitation with no row is bound to no agent, as every one before this step. Not a kind on `invitation_invitee`, whose
// check allows `person` only and can't change without rebuilding that table. A new table, so the step runs again safely;
// forward-only: nothing existing gets a row. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS invitation_agent (invitation_id TEXT PRIMARY KEY REFERENCES invitation (id),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 128)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS invitation_agent_by_agent ON invitation_agent (agent_id);
",
// Step 91 (issue 891; the architect's rulings 23, 31, 32, 36, 38 and 40): the room's Ship switch (`workspace::ship`), one
// row once its owner or a human admin changed it, with who and when, an ID and a time only. A room with no row has Ship on,
// so every room before it keeps releasing as it did and none needs a backfill; a room on an existing repository, or with a
// request for one on its way, reads as off and locked whatever the row says. Turning it off unpublishes and deletes
// nothing. A new table, so the step runs again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS ship_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
",
// Step 92 (issue 835, slice R4; docs/spec/RELEASE-BRANCHES.md 3.4 and spike R1): the setup job's record of a separate
// Release branch. `covered` is the Release branch the repository's two rulesets cover beside the default branch, once a
// setup has started moving them; a branch the room went back from stays covered, as the design says it stays protected.
// While `moving` is 1 the rulesets may still read back as `covered_before`, and readiness accepts either, so a move cut off
// halfway never degrades the link; only while a setup or a revert is under way. `origin` is what the rulesets covered when
// the current setup began, which a failed setup moves them back to (`reverting` 1 until that is read back, the review of
// PR 940). `releasing` is the separate Release branch releases come from now: set when a setup is read back ready, kept
// while another one sets up or fails, and cleared by going back (spec section 2). `start_sha` is the commit the current
// setup marks and creates the branch at, kept so a later pass finds the branch it made and not one made by anyone else.
// `passes` and `next_at` are the job's count and its next turn, null when none is owed. Names for GitHub calls only,
// **never in an event, a log or an agent's answer**; commits and times otherwise. A new table, so the step runs again
// safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS release_branch_setup (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  covered TEXT CHECK (covered IS NULL OR length(covered) BETWEEN 1 AND 100),
  covered_before TEXT CHECK (covered_before IS NULL OR length(covered_before) BETWEEN 1 AND 100),
  moving INTEGER NOT NULL CHECK (moving IN (0, 1)),
  origin TEXT CHECK (origin IS NULL OR length(origin) BETWEEN 1 AND 100),
  reverting INTEGER NOT NULL DEFAULT 0 CHECK (reverting IN (0, 1)),
  releasing TEXT CHECK (releasing IS NULL OR length(releasing) BETWEEN 1 AND 100),
  start_sha TEXT CHECK (start_sha IS NULL OR length(start_sha) BETWEEN 1 AND 64),
  passes INTEGER NOT NULL CHECK (typeof(passes) = 'integer' AND passes >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (moving = 1 OR covered_before IS NULL));
",
// Step 93 (issue 919, Ideas phase 1, slice I2; docs/spec/IDEAS.md section 11.1, the architect's rulings 33 and 35): the
// room's Ideas inbox (`workspace::ideas`):
// - `idea_settings`, one row once the room's owner changed it: the switch and the monthly limit per person, with who and
//   when, an ID and a time. A room with no row has Ideas off and the limit at 3, so no room needs a backfill.
// - `idea`, one row an idea, never deleted while the room lives: its number (the key `IDEA-0001` is made from it), the
//   sender's title and description, which the sender's erasure sets to null leaving an ID-only row, its status, the task
//   or the other idea it led to, a triager's reject reason, its version, its archive and when.
// - `idea_attachment`, the existing asset rows an idea names (slice I5 writes them; nothing here does yet).
// - `idea_status_change`, who moved each idea's status and when, IDs only.
// - `idea_block`, people the owner or a human admin blocked from sending ideas here, by ID.
// - `task_from_idea`, the link from a task to the ideas accepted into it: a side table, not a column on `task`, so the
//   task table isn't rebuilt or altered. One row an idea at most.
// Only the room's own participants' IDs and the sender's own text: no event, log or agent read carries the text. New tables,
// so the step runs again safely; forward-only. The room's erasure empties all six.
"
CREATE TABLE IF NOT EXISTS idea_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  monthly_limit INTEGER NOT NULL CHECK (typeof(monthly_limit) = 'integer' AND monthly_limit BETWEEN 1 AND 20),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS idea (id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  number INTEGER NOT NULL UNIQUE CHECK (typeof(number) = 'integer' AND number >= 1),
  title TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 120),
  description TEXT CHECK (description IS NULL OR length(CAST(description AS BLOB)) BETWEEN 1 AND 8192),
  status TEXT NOT NULL CHECK (status IN ('new', 'accepted', 'rejected', 'duplicate', 'withdrawn')),
  submitter_id TEXT NOT NULL CHECK (length(submitter_id) BETWEEN 1 AND 128),
  task_id TEXT CHECK (task_id IS NULL OR length(task_id) BETWEEN 1 AND 128),
  duplicate_of_idea TEXT REFERENCES idea (id),
  duplicate_of_task TEXT CHECK (duplicate_of_task IS NULL OR length(duplicate_of_task) BETWEEN 1 AND 128),
  reject_reason TEXT CHECK (reject_reason IS NULL OR length(reject_reason) BETWEEN 1 AND 280),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  archived_at INTEGER CHECK (archived_at IS NULL OR typeof(archived_at) = 'integer'),
  archived_by TEXT CHECK (archived_by IS NULL OR length(archived_by) BETWEEN 1 AND 128),
  erased_at INTEGER CHECK (erased_at IS NULL OR typeof(erased_at) = 'integer'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((status = 'accepted') = (task_id IS NOT NULL)),
  CHECK (status = 'duplicate' OR (duplicate_of_idea IS NULL AND duplicate_of_task IS NULL)),
  CHECK (status <> 'duplicate' OR ((duplicate_of_idea IS NULL) <> (duplicate_of_task IS NULL))),
  CHECK (status = 'rejected' OR reject_reason IS NULL),
  CHECK ((archived_at IS NULL) = (archived_by IS NULL)),
  CHECK (status <> 'new' OR archived_at IS NULL),
  CHECK ((erased_at IS NULL) = (title IS NOT NULL)),
  CHECK ((erased_at IS NULL) = (description IS NOT NULL)));
CREATE INDEX IF NOT EXISTS idea_by_submitter ON idea (submitter_id, created_at);
CREATE INDEX IF NOT EXISTS idea_by_status ON idea (status);
CREATE INDEX IF NOT EXISTS idea_by_created ON idea (created_at);
CREATE TABLE IF NOT EXISTS idea_attachment (idea_id TEXT NOT NULL REFERENCES idea (id),
  asset_id TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 128),
  PRIMARY KEY (idea_id, asset_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS idea_status_change (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id TEXT NOT NULL REFERENCES idea (id),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  old_status TEXT NOT NULL CHECK (old_status IN ('new', 'accepted', 'rejected', 'duplicate', 'withdrawn')),
  new_status TEXT NOT NULL CHECK (new_status IN ('new', 'accepted', 'rejected', 'duplicate', 'withdrawn')),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'));
CREATE INDEX IF NOT EXISTS idea_status_change_by_idea ON idea_status_change (idea_id, seq);
CREATE TABLE IF NOT EXISTS idea_block (person_id TEXT PRIMARY KEY CHECK (length(person_id) BETWEEN 1 AND 128),
  blocked_by TEXT NOT NULL CHECK (length(blocked_by) BETWEEN 1 AND 128),
  blocked_at INTEGER NOT NULL CHECK (typeof(blocked_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_from_idea (idea_id TEXT PRIMARY KEY REFERENCES idea (id),
  task_id TEXT NOT NULL REFERENCES task (id),
  linked_at INTEGER NOT NULL CHECK (typeof(linked_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_from_idea_by_task ON task_from_idea (task_id);
",
// Step 94 (issue 749, slice 5; docs/spec/RUNNER-DEEP-AGENTS.md section 5, answer A6 and the architect's ruling 41). What each
// `task.specialist_ran` event says (`workspace::specialists`), one row an event, written in the same transaction as the
// submit or release that carried it: the specialist's catalog ID, `explicit` or `auto`, its place in the run's order, a
// fixed outcome code and its gate's counts of tool calls and refusals. The `event` table has no column for any of these,
// and events stay IDs only. Never anything the model wrote. Kept with the room's events, which are its record and outlive
// the erasure, so it names the event and no task. A new table, so the step runs again safely; forward-only: no event
// before it has a row.
"
CREATE TABLE IF NOT EXISTS task_specialist_run (event_id TEXT PRIMARY KEY REFERENCES event (id),
  catalog_id TEXT NOT NULL CHECK (length(catalog_id) BETWEEN 2 AND 48 AND catalog_id NOT GLOB '*[^a-z0-9_]*' AND substr(catalog_id, 1, 1) GLOB '[a-z]'),
  mode TEXT NOT NULL CHECK (mode IN ('explicit', 'auto')),
  seq INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq BETWEEN 1 AND 20),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'blocked', 'refused', 'revoked', 'cap_reached', 'failed')),
  tool_calls INTEGER NOT NULL CHECK (typeof(tool_calls) = 'integer' AND tool_calls BETWEEN 0 AND 100000),
  refusals INTEGER NOT NULL CHECK (typeof(refusals) = 'integer' AND refusals BETWEEN 0 AND 100000)) WITHOUT ROWID;
",
// Step 95 (issue 919, Ideas phase 1, slice I5; IDEAS.md section 11.3): the Ideas kinds of a
// person's notification, beside step 77's `outbox_notice`, whose check allows the first three kinds only and can't change
// without rebuilding it. A side table instead, so nothing is rebuilt: one row beside the outbox row it rides on, gone with it,
// IDs and the kind only, never an idea's text. A recipient has at most one notice an event, so a row is in one table or the
// other. `idea_submitted` goes to triagers; the outcomes go to the idea's sender. A new table, so the step runs again safely;
// forward-only. Kept by the room's erasure, as the outbox is.
"
CREATE TABLE IF NOT EXISTS outbox_idea_notice (event_id TEXT NOT NULL, recipient_principal_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('idea_submitted', 'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened')),
  PRIMARY KEY (event_id, recipient_principal_id)) WITHOUT ROWID;
",
// Step 96 (issue 835, slice R5; docs/spec/RELEASE-BRANCHES.md 3.4 and spike R1): the job's record of a promotion a person
// asked for, one row a promotion in step 89's `release_promotion`, which has no place for it. The repository and the
// configuration version it was asked under, so a pass in another repository or after a change of branch is refused; the
// Release branch's head the room had recorded then (`release_before`), which the merge commit's first parent must be; the
// pull request's number once the merge App opened or found it; when the review status was set and when the merge was
// called, each written before its call to GitHub, so a later pass never asks twice without reading first; and the job's
// count and next turn, null when none is owed. Commits, a number, IDs and times: **never a branch name**, which comes from
// the room's settings at each pass. Named by the promotion's ID without a reference, as step 89's tables name theirs. A
// new table, so the step runs again safely; forward-only. The room's erasure empties it.
"
CREATE TABLE IF NOT EXISTS release_promotion_job (promotion_id TEXT PRIMARY KEY CHECK (length(promotion_id) BETWEEN 1 AND 128),
  provider_repo_id INTEGER NOT NULL CHECK (typeof(provider_repo_id) = 'integer' AND provider_repo_id > 0),
  config_version INTEGER NOT NULL CHECK (typeof(config_version) = 'integer' AND config_version >= 0),
  release_before TEXT NOT NULL CHECK (length(release_before) BETWEEN 1 AND 64),
  marked_at INTEGER CHECK (marked_at IS NULL OR typeof(marked_at) = 'integer'),
  called_at INTEGER CHECK (called_at IS NULL OR typeof(called_at) = 'integer'),
  passes INTEGER NOT NULL CHECK (typeof(passes) = 'integer' AND passes >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS release_promotion_job_due ON release_promotion_job (next_at);
",
// Step 97 (issue 846, slice P5; PAID-TASKS.md section 2.3 and the owner's ACH decision of 2026-12-04, ruling 43): what
// funding through Checkout needs beside step 86's record, one row a record, made with it. `checkout_attempt` counts the
// Checkout Sessions opened for the record and names the Stripe idempotency step of the latest (`checkout_<n>`), so a
// retried command makes one session and a new Checkout after an expiry or a failed ACH debit makes a new one.
// `failure_code` is the one fixed code a debit that failed after Checkout completed leaves (`payment_failed`), never
// Stripe's text, cleared when a new Checkout opens. `read_failures` counts failed reads of Stripe in a row, so a record that
// can't be read stops being due after twelve until the next nudge (PR 916's review, F4.1). No record existed before P5
// wrote one, so nothing needs a backfill. A side table rather than new columns, so the step runs again safely; the room's
// erasure empties it before `task_payment`. `payment_ledger_close_owed` holds the pilot ledger's closes the room owes, by
// record ID, written in the transaction that removes a budget or reads an expired session and deleted once the ledger
// confirms (PR 955's review, L2): IDs and a time only, kept past a record's removal, and not erased with the room, so a
// close is never lost. Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_funding (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  checkout_attempt INTEGER NOT NULL DEFAULT 0 CHECK (typeof(checkout_attempt) = 'integer' AND checkout_attempt >= 0),
  failure_code TEXT CHECK (failure_code IS NULL OR failure_code = 'payment_failed'),
  read_failures INTEGER NOT NULL DEFAULT 0 CHECK (typeof(read_failures) = 'integer' AND read_failures >= 0)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS payment_ledger_close_owed (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  ledger TEXT NOT NULL CHECK (length(ledger) BETWEEN 1 AND 128),
  next_attempt_at INTEGER NOT NULL CHECK (typeof(next_attempt_at) = 'integer')) WITHOUT ROWID;
",
// Step 98 (issue 846, slice P6; PAID-TASKS.md section 3.5): what releasing a payment rests on, beside step 86's record, one
// row a record each. `task_payment_review` is the approval `verify_task` made of the task's exact submission, written in
// that command's transaction for a task with a payment record: the submission's number, who approved it and the person who
// controlled them then (a person is their own; an agent's is whoever linked its credential, from the gateway's assertion,
// never a body; null when it named none, which a release refuses as `self_review`). A task approved before this step has
// none, and its release answers `release_not_reviewed`: nothing is guessed. `task_payment_transfer` is the transfer's
// attempt: its number names the Stripe idempotency step (`transfer_<n>`), committed with `first_called_at` before the call,
// and `outcome` what the call came to (`unknown` until an answer is recorded, `failed` when Stripe refused it, `created`),
// so a confirm repeats an unknown attempt under the same key and tries a new one only after a definite refusal. IDs,
// numbers, codes and times only: never an amount beyond the record's, a URL or anything Stripe answered. No record was
// released before P6, so nothing needs a backfill. New tables, so the step runs again safely; the room's erasure empties
// them before `task_payment`. Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_review (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  submission_no INTEGER NOT NULL CHECK (typeof(submission_no) = 'integer' AND submission_no >= 1),
  reviewer_id TEXT NOT NULL CHECK (length(reviewer_id) BETWEEN 1 AND 128),
  reviewer_person TEXT CHECK (reviewer_person IS NULL OR length(reviewer_person) BETWEEN 1 AND 128),
  reviewed_at INTEGER NOT NULL CHECK (typeof(reviewed_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_payment_transfer (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  first_called_at INTEGER NOT NULL CHECK (typeof(first_called_at) = 'integer'),
  outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'failed', 'created')),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
",
// Step 99 (issue 846, slice P7; PAID-TASKS.md section 2.4 and question 8): a funded record's refund, one row a record,
// beside step 86's record. `cause` says who or what asked (`payer`, `operator`, a cancel before acceptance, or the 7-day
// sweep's `offer_expired`) and `requested_by` names them by ID (Podster's own as `podster`). `attempt` names the Stripe
// idempotency step (`refund_<n>`); `first_called_at` is when that attempt's key was first sent, null until then, so it's
// committed before the call; `next_call_at` is when it's sent, or sent again while its outcome is unknown; `outcome` is
// what the call came to (`unknown` until a known answer, `failed` when Stripe refused it or read it back failed,
// `created` once it exists); `refund_id` the `re_` Stripe made, read back until it settles. IDs, numbers, codes and times
// only: never an amount beyond the record's, a URL or anything Stripe answered. A new attempt replaces the row, and the
// attempt it replaces is kept first in `task_payment_refund_earlier`, one row an attempt, with its refund's ID if Stripe
// made one, so no refund Podster asked for is forgotten (PR 966's review). `task_payment_acceptance` is when the task was
// first accepted under the record's funding, written in `accept_task`'s transaction and never cleared, so "before
// acceptance" (the payer's refund, the 7-day sweep) is decided from that fact, not from the task's state now. No record
// was refunded or accepted before P7, and no funded task was accepted before P7 reached a room, so nothing needs a
// backfill. New tables, so the step runs again safely; the room's erasure empties them before `task_payment`.
// Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_refund (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  cause TEXT NOT NULL CHECK (cause IN ('payer', 'operator', 'canceled_before_accept', 'offer_expired')),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  first_called_at INTEGER CHECK (first_called_at IS NULL OR typeof(first_called_at) = 'integer'),
  next_call_at INTEGER CHECK (next_call_at IS NULL OR typeof(next_call_at) = 'integer'),
  outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'failed', 'created')),
  refund_id TEXT CHECK (refund_id IS NULL OR (length(refund_id) BETWEEN 4 AND 255 AND substr(refund_id, 1, 3) = 're_')),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (outcome <> 'created' OR refund_id IS NOT NULL), CHECK (outcome <> 'unknown' OR refund_id IS NULL)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_payment_refund_call ON task_payment_refund (next_call_at) WHERE next_call_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_payment_refund_id ON task_payment_refund (refund_id) WHERE refund_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS task_payment_refund_earlier (payment_id TEXT NOT NULL REFERENCES task_payment (id),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  cause TEXT NOT NULL CHECK (cause IN ('payer', 'operator', 'canceled_before_accept', 'offer_expired')),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'failed', 'created')),
  refund_id TEXT CHECK (refund_id IS NULL OR (length(refund_id) BETWEEN 4 AND 255 AND substr(refund_id, 1, 3) = 're_')),
  ended_at INTEGER NOT NULL CHECK (typeof(ended_at) = 'integer'),
  PRIMARY KEY (payment_id, attempt)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_payment_refund_earlier_id ON task_payment_refund_earlier (refund_id) WHERE refund_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS task_payment_acceptance (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  accepted_at INTEGER NOT NULL CHECK (typeof(accepted_at) = 'integer')) WITHOUT ROWID;
",
// Step 100 (issue 846, slice P8; PAID-TASKS.md sections 2.4, 3.5 and 6): what operators act on, beside step 86's record.
// `task_payment_review_cause` keeps the reason a record was sent to review for when a transfer that may exist made its
// reason `transfer_outcome_unknown` instead (PR 956's review), so the operators' queue shows a transfer that may have been
// made from a charge that failed, was disputed or was refunded outside Podster: a code and a time. `task_payment_resume`
// is each time an operator took a record from review back to `funded`: the operator's ID, their reason code, the review
// reason it ended and when, one row each, so the audit names who and why by ID; the sweeps count their deadlines from
// the latest. `task_payment_refund_watch` is when a refund read as succeeded, and until when its refund is still read, since
// one can fail after succeeding. `payment_ledger_reopen_owed` holds the pilot ledger's reopenings the room owes, for a
// refunded record whose refund then failed, as `payment_ledger_close_owed` holds closes: IDs and a time only, not erased
// with the room, so a reopening is never lost. IDs, codes and times only: never an amount, a URL or anything Stripe
// answered. No record reached review, was resumed or was refunded before P8 with PAID_TASKS ever on, so nothing needs a
// backfill. New tables, so the step runs again safely; the room's erasure empties the first three before `task_payment`.
// Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_review_cause (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  cause TEXT NOT NULL CHECK (length(cause) BETWEEN 1 AND 64 AND cause NOT GLOB '*[^a-z_]*'),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_payment_resume (payment_id TEXT NOT NULL REFERENCES task_payment (id),
  seq INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq >= 1),
  operator_id TEXT NOT NULL CHECK (length(operator_id) BETWEEN 1 AND 128),
  reason TEXT NOT NULL CHECK (reason IN ('payee_ready', 'reviewed', 'requested', 'dispute_won', 'other')),
  ended_review TEXT NOT NULL CHECK (length(ended_review) BETWEEN 1 AND 64 AND ended_review NOT GLOB '*[^a-z_]*'),
  at INTEGER NOT NULL CHECK (typeof(at) = 'integer'),
  PRIMARY KEY (payment_id, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_payment_refund_watch (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  refunded_at INTEGER NOT NULL CHECK (typeof(refunded_at) = 'integer'),
  watch_until INTEGER NOT NULL CHECK (typeof(watch_until) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS payment_ledger_reopen_owed (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  ledger TEXT NOT NULL CHECK (length(ledger) BETWEEN 1 AND 128),
  next_attempt_at INTEGER NOT NULL CHECK (typeof(next_attempt_at) = 'integer')) WITHOUT ROWID;
",
// Step 101 (issue 952; IDEAS.md section 3.1): the room owner's "Allow agent ideas" switch, one row once the owner changed it,
// beside step 93's `idea_settings`: whether member agents may send ideas, with who changed it and when, an ID and a time. A
// room with no row has it off, so no room needs a backfill. It counts only while Ideas itself is on. An agent's idea is an
// ordinary `idea` row whose `submitter_id` is the agent's ID; `idea_agent_controller` keeps, one row an agent's idea, the
// person who controlled the agent when it sent it (the linker on its credential, from the gateway's assertion), so that
// person never triages it. New tables, so the step runs again safely; the room's erasure empties them. Forward-only.
"
CREATE TABLE IF NOT EXISTS idea_agent_settings (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS idea_agent_controller (idea_id TEXT PRIMARY KEY REFERENCES idea (id),
  controller_id TEXT NOT NULL CHECK (length(controller_id) BETWEEN 1 AND 128)) WITHOUT ROWID;
",
// Step 102 (issue 846, slice P8b; PAID-TASKS.md sections 2.4 and 2.5): what P10 needs before paid tasks are switched on.
// `task_payment_close` is an operator's close of a record held in review by design (a transfer made from a charge whose
// money is in doubt, or a debit that failed after funding with no transfer): the operator's ID, their reason code, what the
// record was held for, what Stripe showed (how the payer has their money back) and whether a transfer was made, one row a
// record, so the audit names who, why and on what by ID and code; the record ends `refunded` for accounting. Codes and
// times only: never an amount, a URL or anything Stripe answered. `payment_ledger_order` numbers the calls the room sends
// the pilot's ledger for a record (reserve, close, reopen): `last_seq` the latest number given, `owed_seq` the number the
// close or reopen still owed carries, so the ledger applies a record's calls in the order the room made them and a close
// overtaken by a reopen never lands after it (PR 970's delta review). IDs and numbers only, kept past a record's removal
// and not erased with the room, as the owed rows are. And the acceptance fact (step 99) for any record whose task the room's
// own events show accepted at or after its funding but which holds none, so "before acceptance" never reads a task
// accepted before step 99 as never accepted (P10's gate): `INSERT OR IGNORE`, so a record keeps the fact it has. New
// tables and an insert that adds nothing twice, so the step runs again safely; the room's erasure empties the first before
// `task_payment`. Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_close (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  operator_id TEXT NOT NULL CHECK (length(operator_id) BETWEEN 1 AND 128),
  reason TEXT NOT NULL CHECK (reason IN ('reviewed', 'loss_absorbed', 'other')),
  ended_review TEXT NOT NULL CHECK (length(ended_review) BETWEEN 1 AND 64 AND ended_review NOT GLOB '*[^a-z_]*'),
  finding TEXT NOT NULL CHECK (finding IN ('payment_failed', 'charge_refunded', 'dispute_lost')),
  transfer TEXT NOT NULL CHECK (transfer IN ('made', 'none')),
  closed_at INTEGER NOT NULL CHECK (typeof(closed_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS payment_ledger_order (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  last_seq INTEGER NOT NULL CHECK (typeof(last_seq) = 'integer' AND last_seq >= 1),
  owed_seq INTEGER CHECK (owed_seq IS NULL OR (typeof(owed_seq) = 'integer' AND owed_seq >= 1 AND owed_seq <= last_seq))) WITHOUT ROWID;
INSERT OR IGNORE INTO task_payment_acceptance (payment_id, accepted_at)
  SELECT p.id, min(e.created_at) FROM task_payment p JOIN event e ON e.task_id = p.task_id AND e.type = 'task.accepted'
    AND e.created_at >= p.funded_at WHERE p.funded_at IS NOT NULL GROUP BY p.id;
",
// Step 103 (issue 892, slice 1 of docs/spec/MANAGED-SERVICES-BUILD.md; decision 279): a room's managed app services,
// D1 only. `app_service` is one row a service: its ID, its binding name (the name an app reads on `env`, unique in the
// room), its kind, whether it is connected, and who added it when, an ID and times only. `app_service_state` is the set's version, which rises on
// every change; `app_service_change` is when each change was made, for the room's 20 a day. `app_service_resource` is
// each service's database for one environment: the random name Podster drew before it sent a create (so a lost create is
// found by it), D1's ID once made, its state and why it failed, a code; never shown in any read. It names its service by
// ID with no foreign key, so the room's erasure, which empties the first three, keeps every record of a billed database
// for the deletion job a later slice adds. No room had a service before this step, so nothing needs a backfill. New
// tables, so the step runs again safely; forward-only.
"
CREATE TABLE IF NOT EXISTS app_service (id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'svc_'),
  binding TEXT NOT NULL UNIQUE CHECK (length(binding) BETWEEN 1 AND 64 AND binding NOT GLOB '*[^A-Z0-9_]*' AND substr(binding, 1, 1) GLOB '[A-Z]'),
  kind TEXT NOT NULL CHECK (kind IN ('d1')),
  state TEXT NOT NULL CHECK (state IN ('connected', 'disconnected')),
  added_by TEXT NOT NULL CHECK (length(added_by) BETWEEN 1 AND 128),
  added_at INTEGER NOT NULL CHECK (typeof(added_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS app_service_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 0));
CREATE TABLE IF NOT EXISTS app_service_change (at INTEGER NOT NULL CHECK (typeof(at) = 'integer'));
CREATE TABLE IF NOT EXISTS app_service_resource (service_id TEXT NOT NULL CHECK (length(service_id) = 36 AND substr(service_id, 1, 4) = 'svc_'),
  environment TEXT NOT NULL CHECK (environment IN ('preview', 'production')),
  resource_name TEXT NOT NULL UNIQUE CHECK (length(resource_name) = 44 AND substr(resource_name, 1, 12) = 'podster-svc-' AND substr(resource_name, 13) NOT GLOB '*[^0-9a-f]*'),
  resource_id TEXT UNIQUE CHECK (resource_id IS NULL OR (length(resource_id) = 36 AND resource_id NOT GLOB '*[^0-9a-f-]*')),
  state TEXT NOT NULL CHECK (state IN ('creating', 'made', 'failed')),
  failure TEXT CHECK (failure IS NULL OR failure IN ('service_quota_exceeded', 'service_create_failed')),
  create_sent_at INTEGER CHECK (create_sent_at IS NULL OR typeof(create_sent_at) = 'integer'),
  made_at INTEGER CHECK (made_at IS NULL OR typeof(made_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK ((state = 'made') = (resource_id IS NOT NULL AND made_at IS NOT NULL)),
  CHECK ((state = 'failed') = (failure IS NOT NULL)),
  PRIMARY KEY (service_id, environment)) WITHOUT ROWID;
",
// Step 104 (issue 846, slice P5b; PAID-TASKS.md section 1 and the owner's ruling of 2026-12-04, decision 282: "only people
// are paid, people are owner of agents"). `agent_controller` is, one row an agent, the person who controlled it on its
// latest command in this room: who linked the credential the command came with and since when, from the gateway's
// assertion (decision 195's controlling person, per request), never a body. It changes only when a command comes with
// someone else's credential, and `recorded_at` says when it last did. A paid task offered to an agent pays that person.
// `task_payment_agent` is, one row a record, the agent locked with the record's payee when Checkout opened for a task
// offered to an agent, with the link's `since` the payee was locked under; it goes when the payee is unlocked. A record
// with no row pays its person assignee, as every record before this step. `control_changed_at` is when the agent's
// controller record first named another person, or was removed, after the lock, even if it later names the locked person
// again (PR 985's review): control then never holds again for that record. A newer link by the same person isn't a change. IDs and times only. No agent's controller was
// kept and no record was locked to an agent before this step, so nothing needs a backfill: an agent's controller is
// learned from its next command. New tables, so the step runs again safely; the room's erasure empties them, the second
// before `task_payment`. Forward-only.
"
CREATE TABLE IF NOT EXISTS agent_controller (agent_id TEXT PRIMARY KEY CHECK (length(agent_id) BETWEEN 1 AND 128),
  person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 1 AND 128),
  since INTEGER NOT NULL CHECK (typeof(since) = 'integer'),
  recorded_at INTEGER NOT NULL CHECK (typeof(recorded_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_payment_agent (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  agent_id TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 128),
  controller_since INTEGER NOT NULL CHECK (typeof(controller_since) = 'integer'),
  locked_at INTEGER NOT NULL CHECK (typeof(locked_at) = 'integer'),
  control_changed_at INTEGER CHECK (control_changed_at IS NULL OR typeof(control_changed_at) = 'integer')) WITHOUT ROWID;
",
// Step 105 (issue 846, slice P8c; PAID-TASKS.md section 2.4): an operator's refund of what a partly lost dispute left the
// payer short, on a record with no transfer. `task_payment_remainder` is one row a refund attempt that asked Stripe for
// less than the record's amount: the operator's ID, the attempt (whose Stripe idempotency key is step 99's `refund_<n>`),
// and what Stripe showed when it was asked for, in cents: the charge, what its lost disputes took back, what was refunded
// before, and the remainder asked for, which add up. The attempt's call and its read back take their amount from here; an
// attempt with no row is a full refund, as every one before this step. No record's remainder was refunded before this
// step, so nothing needs a backfill. A new table, so the step runs again safely; the room's erasure empties it before
// `task_payment`. Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_remainder (payment_id TEXT NOT NULL REFERENCES task_payment (id),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  operator_id TEXT NOT NULL CHECK (length(operator_id) BETWEEN 1 AND 128),
  charge_minor INTEGER NOT NULL CHECK (typeof(charge_minor) = 'integer' AND charge_minor > 0),
  lost_minor INTEGER NOT NULL CHECK (typeof(lost_minor) = 'integer' AND lost_minor > 0),
  refunded_minor INTEGER NOT NULL CHECK (typeof(refunded_minor) = 'integer' AND refunded_minor >= 0),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  CHECK (lost_minor + refunded_minor + amount_minor = charge_minor),
  PRIMARY KEY (payment_id, attempt)) WITHOUT ROWID;
",
// Step 106 (issue 892, slice 2 of docs/spec/MANAGED-SERVICES-BUILD.md; decision 279): `release_services` is what a release
// or preview was asked under, the managed services' version (`app_service_state`), written with the release, and, from
// its upload's write check, each service database its script was bound to: binding name, kind, the service's ID and D1's
// ID (`podster_core::app_services::ServiceBinding`). Rule 3(b) judges a script by its own release's record, and a
// rollback switches back only while the kept script's record still holds. **Never in any read.** A release asked before
// this step has no row, so it reads as asked under version 0 and bound to no service, which every room still is, since
// `APP_SERVICES` is set nowhere. New table, so the step runs again safely; the room's erasure empties it. Forward-only.
"
CREATE TABLE IF NOT EXISTS release_services (release_id TEXT PRIMARY KEY REFERENCES release (id),
  services_version INTEGER NOT NULL CHECK (typeof(services_version) = 'integer' AND services_version >= 0),
  bindings_json TEXT CHECK (bindings_json IS NULL OR (json_valid(bindings_json) AND length(bindings_json) <= 4096))) WITHOUT ROWID;
",
// Step 107 (issue 892, slice 3 of docs/spec/MANAGED-SERVICES-BUILD.md; decision 279): `app_service_deletion` is one row
// for each service database owed its deletion, moved out of `app_service_resource` in the transaction that owes it, so
// no upload can make or bind it again and the service's environment can have a new one: the random name, D1's ID if it
// was made or a whole list found it by its name, when its create was sent (a record never sent one was never made), why
// it is owed (`podster_core::app_services::DeletionCause`), the first of the two reads of D1's own not-found ten minutes
// apart and when it counted gone, when the deployment's ledger answered the place's release, and the job's tries and next
// try. IDs, names and times only; **never in a read** but its state. Kept after it is gone, and kept through the room's
// erasure like `app_service_resource`, so a billed database is never forgotten. No database was owed a deletion before
// this step, so nothing needs a backfill. A new table, so the step runs again safely; forward-only.
"
CREATE TABLE IF NOT EXISTS app_service_deletion (resource_name TEXT PRIMARY KEY CHECK (length(resource_name) = 44 AND substr(resource_name, 1, 12) = 'podster-svc-' AND substr(resource_name, 13) NOT GLOB '*[^0-9a-f]*'),
  service_id TEXT NOT NULL CHECK (length(service_id) = 36 AND substr(service_id, 1, 4) = 'svc_'),
  environment TEXT NOT NULL CHECK (environment IN ('preview', 'production')),
  resource_id TEXT UNIQUE CHECK (resource_id IS NULL OR (length(resource_id) = 36 AND resource_id NOT GLOB '*[^0-9a-f-]*')),
  create_sent_at INTEGER CHECK (create_sent_at IS NULL OR typeof(create_sent_at) = 'integer'),
  cause TEXT NOT NULL CHECK (cause IN ('owner_deleted', 'operator_takedown', 'label_retired', 'room_deleted')),
  owed_at INTEGER NOT NULL CHECK (typeof(owed_at) = 'integer'),
  first_gone_at INTEGER CHECK (first_gone_at IS NULL OR typeof(first_gone_at) = 'integer'),
  gone_at INTEGER CHECK (gone_at IS NULL OR typeof(gone_at) = 'integer'),
  place_released_at INTEGER CHECK (place_released_at IS NULL OR typeof(place_released_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (place_released_at IS NULL OR gone_at IS NOT NULL)) WITHOUT ROWID;
",
// Step 108 (issue 976, slice T1 of docs/spec/TESTING.md section 10; the architect's ruling 71): the room's Testing, QA
// reports against a task's acceptance criteria. Nothing writes these until slice T4; a test report never moves a task.
// - `testing_setting`, one row once the owner or a human admin changed the switch, with who and when. A room with no row
//   has Testing off (section 2), so no room needs a backfill.
// - `task_tester`, the named testers of a task (section 3), at most 5 a task, which `crates/core` holds; each names a
//   current participant by ID, with who named them and when.
// - `qa_report`, one row a report, immutable once written (section 4): the task's version the reporter read, the
//   acceptance criteria as tested and their SHA-256 (copied by the room, never sent by a client), the reporter as the
//   assertion named them and whether they were the assignee, the method, the overall result, and exactly one target the
//   room already knew (section 5), with the record that matched a commit. Its notes, tool label and run link are the
//   reporter's own text; its erasure (section 9.5) sets them to null and keeps an ID-only row with its results and target.
// - `qa_report_item`, one result an item of the criteria, at most 50, with the item's SHA-256 and an optional note.
// - `qa_report_evidence`, at most 15 a report: an existing asset's ID (slice T5 binds uploads) or one HTTPS link kept as
//   text, never fetched or followed.
// - `qa_report_task`, the tasks a reporter linked to their report as a bug, or a follow-up `create_task` made from it.
// Text a reporter wrote is never in an event, a log or a read that authorizes; events carry IDs and fixed codes only. New
// tables, so the step runs again safely; forward-only. The room's erasure empties all six; a task's archive keeps them.
// The report tables are `qa_report*`, not `test_report*`: a `test_` name is a test-only table's (takedown.spec.ts).
"
CREATE TABLE IF NOT EXISTS testing_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS task_tester (task_id TEXT NOT NULL REFERENCES task (id),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 128),
  named_by TEXT NOT NULL CHECK (length(named_by) BETWEEN 1 AND 128),
  named_at INTEGER NOT NULL CHECK (typeof(named_at) = 'integer'),
  PRIMARY KEY (task_id, principal_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS qa_report (id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'trp_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  task_id TEXT NOT NULL REFERENCES task (id),
  task_version INTEGER NOT NULL CHECK (typeof(task_version) = 'integer' AND task_version >= 1),
  criteria_text TEXT CHECK (criteria_text IS NULL OR length(CAST(criteria_text AS BLOB)) BETWEEN 1 AND 16384),
  criteria_sha256 TEXT NOT NULL CHECK (length(criteria_sha256) = 64 AND criteria_sha256 NOT GLOB '*[^0-9a-f]*'),
  reporter_id TEXT NOT NULL CHECK (length(reporter_id) BETWEEN 1 AND 128),
  reporter_kind TEXT NOT NULL CHECK (reporter_kind IN ('person', 'agent')),
  by_assignee INTEGER NOT NULL CHECK (by_assignee IN (0, 1)),
  method TEXT NOT NULL CHECK (method IN ('manual', 'automated')),
  tool_label TEXT CHECK (tool_label IS NULL OR (method = 'automated' AND length(tool_label) BETWEEN 1 AND 64)),
  run_link TEXT CHECK (run_link IS NULL OR (method = 'automated' AND substr(run_link, 1, 8) = 'https://' AND length(run_link) BETWEEN 9 AND 2048)),
  overall TEXT NOT NULL CHECK (overall IN ('pass', 'fail', 'blocked')),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('preview', 'release', 'commit', 'submission')),
  release_id TEXT REFERENCES release (id),
  build_id TEXT CHECK (build_id IS NULL OR (length(build_id) = 36 AND substr(build_id, 1, 4) = 'bld_' AND substr(build_id, 5) NOT GLOB '*[^0-9a-f]*')),
  commit_sha TEXT CHECK (commit_sha IS NULL OR (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^0-9a-f]*')),
  commit_match TEXT CHECK (commit_match IS NULL OR commit_match IN ('submission', 'merge', 'preview', 'release')),
  submission_no INTEGER CHECK (submission_no IS NULL OR (typeof(submission_no) = 'integer' AND submission_no >= 1)),
  notes TEXT CHECK (notes IS NULL OR length(CAST(notes AS BLOB)) BETWEEN 1 AND 4096),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  erased_at INTEGER CHECK (erased_at IS NULL OR typeof(erased_at) = 'integer'),
  erased_by TEXT CHECK (erased_by IS NULL OR length(erased_by) BETWEEN 1 AND 128),
  CHECK (target_kind <> 'preview' OR (release_id IS NOT NULL AND build_id IS NOT NULL AND commit_sha IS NOT NULL AND submission_no IS NULL)),
  CHECK (target_kind <> 'release' OR (release_id IS NOT NULL AND commit_sha IS NOT NULL AND submission_no IS NULL)),
  CHECK (target_kind <> 'commit' OR (commit_sha IS NOT NULL AND release_id IS NULL AND build_id IS NULL AND submission_no IS NULL)),
  CHECK (target_kind <> 'submission' OR (submission_no IS NOT NULL AND release_id IS NULL AND build_id IS NULL AND commit_sha IS NULL)),
  CHECK ((target_kind = 'commit') = (commit_match IS NOT NULL)),
  CHECK (reporter_kind = 'person' OR target_kind <> 'preview'),
  CHECK ((erased_at IS NULL) = (erased_by IS NULL)),
  CHECK (erased_at IS NULL OR (notes IS NULL AND tool_label IS NULL AND run_link IS NULL)),
  CHECK (overall <> 'blocked' OR notes IS NOT NULL OR erased_at IS NOT NULL));
CREATE INDEX IF NOT EXISTS qa_report_by_task ON qa_report (task_id, created_at);
CREATE INDEX IF NOT EXISTS qa_report_by_reporter ON qa_report (reporter_id, task_id, created_at);
CREATE TABLE IF NOT EXISTS qa_report_item (report_id TEXT NOT NULL REFERENCES qa_report (id),
  item_no INTEGER NOT NULL CHECK (typeof(item_no) = 'integer' AND item_no BETWEEN 1 AND 50),
  item_sha256 TEXT NOT NULL CHECK (length(item_sha256) = 64 AND item_sha256 NOT GLOB '*[^0-9a-f]*'),
  result TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'not_tested')),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) BETWEEN 1 AND 1024),
  PRIMARY KEY (report_id, item_no)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS qa_report_evidence (report_id TEXT NOT NULL REFERENCES qa_report (id),
  seq INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq BETWEEN 1 AND 15),
  asset_id TEXT CHECK (asset_id IS NULL OR length(asset_id) BETWEEN 1 AND 128),
  link TEXT CHECK (link IS NULL OR (substr(link, 1, 8) = 'https://' AND length(link) BETWEEN 9 AND 2048)),
  CHECK ((asset_id IS NULL) <> (link IS NULL)),
  PRIMARY KEY (report_id, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS qa_report_task (report_id TEXT NOT NULL REFERENCES qa_report (id),
  task_id TEXT NOT NULL REFERENCES task (id),
  relation TEXT NOT NULL CHECK (relation IN ('bug', 'follow_up')),
  linked_by TEXT NOT NULL CHECK (length(linked_by) BETWEEN 1 AND 128),
  linked_at INTEGER NOT NULL CHECK (typeof(linked_at) = 'integer'),
  PRIMARY KEY (report_id, task_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS qa_report_task_by_task ON qa_report_task (task_id);
",
// Step 109 (issue 980; docs/spec/AGENT-WORK-LOG.md section 9.1): `submission_work_log` is one submission's Agent work log,
// at most one a submission, named by the submission it belongs to and copying that submission's commit (none for a
// no-code task). `source` is how it came: `mcp`, sent by the agent, or `runner`, drafted by Runner on its owner's machine.
// `state` is `podster_core::work_log::WorkLogState`'s: a `draft` is seen only by the submitting agent and `controller_id`,
// the person linked on its credential when it attached the log; a `shared` one as the submission is read. The parts are
// JSON written only by the room from core's closed types: what Runner observed (`observed_json`), the agent's four lists
// (`reported_json`) and a person's prompt excerpts (`excerpts_json`). The Recorded-by-Podster part is never stored: it's
// derived at read. Content is held only while `draft` or `shared`; omitting, withdrawing or removing a log erases it in
// the same write and keeps this ID-only row (who ended it and when), so the CHECKs hold it. **Logged nowhere and in no
// event.** No submission had a log before this step, so nothing needs a backfill: older submissions show "Not provided".
// A new table, so the step runs again safely; the room's erasure empties it before `submission`. Forward-only.
"
CREATE TABLE IF NOT EXISTS submission_work_log (task_id TEXT NOT NULL,
  submission_no INTEGER NOT NULL CHECK (typeof(submission_no) = 'integer' AND submission_no >= 1),
  source TEXT NOT NULL CHECK (source IN ('runner', 'mcp')),
  state TEXT NOT NULL CHECK (state IN ('draft', 'shared', 'omitted', 'withdrawn', 'removed')),
  commit_sha TEXT CHECK (commit_sha IS NULL OR (length(commit_sha) BETWEEN 40 AND 64 AND commit_sha NOT GLOB '*[^0-9a-f]*')),
  observed_json TEXT CHECK (observed_json IS NULL OR (json_valid(observed_json) AND length(observed_json) <= 131072)),
  reported_json TEXT CHECK (reported_json IS NULL OR (json_valid(reported_json) AND length(reported_json) <= 65536)),
  excerpts_json TEXT CHECK (excerpts_json IS NULL OR (json_valid(excerpts_json) AND length(excerpts_json) <= 16384)),
  has_excerpts INTEGER NOT NULL CHECK (has_excerpts IN (0, 1)),
  controller_id TEXT NOT NULL CHECK (length(controller_id) BETWEEN 1 AND 128),
  attached_by TEXT NOT NULL CHECK (length(attached_by) BETWEEN 1 AND 128),
  attached_at INTEGER NOT NULL CHECK (typeof(attached_at) = 'integer'),
  shared_by TEXT CHECK (shared_by IS NULL OR length(shared_by) BETWEEN 1 AND 128),
  shared_at INTEGER CHECK (shared_at IS NULL OR typeof(shared_at) = 'integer'),
  ended_by TEXT CHECK (ended_by IS NULL OR length(ended_by) BETWEEN 1 AND 128),
  ended_at INTEGER CHECK (ended_at IS NULL OR typeof(ended_at) = 'integer'),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  CHECK ((state IN ('draft', 'shared')) = (reported_json IS NOT NULL)),
  CHECK (state IN ('draft', 'shared') OR (observed_json IS NULL AND excerpts_json IS NULL)),
  CHECK (has_excerpts = (excerpts_json IS NOT NULL) OR state NOT IN ('draft', 'shared')),
  CHECK (source = 'runner' OR observed_json IS NULL),
  CHECK ((shared_by IS NULL) = (shared_at IS NULL)),
  CHECK ((ended_by IS NULL) = (ended_at IS NULL)),
  CHECK ((state IN ('omitted', 'withdrawn', 'removed')) = (ended_at IS NOT NULL)),
  CHECK ((state IN ('shared', 'withdrawn', 'removed')) = (shared_at IS NOT NULL)),
  PRIMARY KEY (task_id, submission_no),
  FOREIGN KEY (task_id, submission_no) REFERENCES submission (task_id, submission_no)) WITHOUT ROWID;
",
// Step 110 (issue 979, slice G2 of docs/spec/DESIGN-DEMO.md section 9.1; the architect's decisions accepted by ruling 71 and
// the owner's answers by ruling 72): Design and the Demo site. `design_setting` is the room's Design switch, off with no
// row, as every room is before this step; `demo_config` the Demo's access (`room`, the gate, or `public`, its own explicit
// command), its main label, the current revision, the access epoch and who set it; `demo_revision` one immutable record
// for each published revision: its commit, the `mockup` tree's SHA and build ID once read and built, its own label, who
// asked, and for a draft the task and submission it came from, its state (`podster_core::demo`, slice G3) and a failed
// one's fixed code, and when it was served, approved, expires (drafts, 30 days on unless approved) and was retired, by
// whom (none: it expired); `demo_grant` one row a Demo grant names; `task_design_ref` the approved revisions a task names
// as its design reference. IDs, commits, labels, codes and times only: never a path, a file name or a host. Nothing writes
// them until slice G4, behind `DESIGN_DEMOS`. The erasure empties the switch, the grants and the references; the Demo's
// configuration and its revisions, which name scripts and labels the takedown still needs, are kept with the release and
// serve records. New tables, so the step runs again safely; forward-only.
"
CREATE TABLE IF NOT EXISTS design_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
CREATE TABLE IF NOT EXISTS demo_revision (id TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'drv_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^0-9a-f]*'),
  mockup_tree_sha TEXT CHECK (mockup_tree_sha IS NULL OR (length(mockup_tree_sha) = 40 AND mockup_tree_sha NOT GLOB '*[^0-9a-f]*')),
  build_id TEXT CHECK (build_id IS NULL OR (length(build_id) = 36 AND substr(build_id, 1, 4) = 'bld_' AND substr(build_id, 5) NOT GLOB '*[^0-9a-f]*')),
  label TEXT NOT NULL UNIQUE CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  task_id TEXT CHECK (task_id IS NULL OR length(task_id) BETWEEN 1 AND 128),
  submission_no INTEGER CHECK (submission_no IS NULL OR (typeof(submission_no) = 'integer' AND submission_no >= 1)),
  source TEXT NOT NULL CHECK (source IN ('draft', 'default_branch')),
  state TEXT NOT NULL CHECK (state IN ('requested', 'uploading', 'served', 'approved', 'failed', 'retired')),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  served_at INTEGER CHECK (served_at IS NULL OR typeof(served_at) = 'integer'),
  approved_at INTEGER CHECK (approved_at IS NULL OR typeof(approved_at) = 'integer'),
  failure_code TEXT CHECK (failure_code IS NULL OR (length(failure_code) BETWEEN 1 AND 64 AND failure_code NOT GLOB '*[^a-z_]*')),
  expires_at INTEGER CHECK (expires_at IS NULL OR typeof(expires_at) = 'integer'),
  retired_at INTEGER CHECK (retired_at IS NULL OR typeof(retired_at) = 'integer'),
  retired_by TEXT CHECK (retired_by IS NULL OR length(retired_by) BETWEEN 1 AND 128),
  CHECK ((source = 'draft') = (task_id IS NOT NULL)),
  CHECK (source = 'draft' OR (submission_no IS NULL AND expires_at IS NULL AND approved_at IS NULL)),
  CHECK ((state = 'failed') = (failure_code IS NOT NULL)),
  CHECK ((state = 'retired') = (retired_at IS NOT NULL)),
  CHECK (retired_by IS NULL OR retired_at IS NOT NULL),
  CHECK (state <> 'approved' OR approved_at IS NOT NULL),
  CHECK (state NOT IN ('served', 'approved') OR (served_at IS NOT NULL AND build_id IS NOT NULL AND mockup_tree_sha IS NOT NULL))) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS demo_revision_task ON demo_revision (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS demo_revision_requested ON demo_revision (requested_at);
CREATE TABLE IF NOT EXISTS demo_config (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  access TEXT NOT NULL DEFAULT 'room' CHECK (access IN ('room', 'public')),
  main_label TEXT UNIQUE CHECK (main_label IS NULL OR (length(main_label) BETWEEN 1 AND 26 AND main_label NOT GLOB '*[^a-z0-9]*')),
  current_revision_id TEXT REFERENCES demo_revision (id),
  access_epoch INTEGER NOT NULL DEFAULT 0 CHECK (typeof(access_epoch) = 'integer' AND access_epoch >= 0),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer'),
  CHECK (current_revision_id IS NULL OR main_label IS NOT NULL));
CREATE TABLE IF NOT EXISTS demo_grant (principal_id TEXT PRIMARY KEY CHECK (length(principal_id) BETWEEN 1 AND 128),
  granted_by TEXT NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 128),
  granted_at INTEGER NOT NULL CHECK (typeof(granted_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS task_design_ref (task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  revision_id TEXT NOT NULL REFERENCES demo_revision (id),
  linked_by TEXT NOT NULL CHECK (length(linked_by) BETWEEN 1 AND 128),
  linked_at INTEGER NOT NULL CHECK (typeof(linked_at) = 'integer'),
  PRIMARY KEY (task_id, revision_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_design_ref_revision ON task_design_ref (revision_id);
",
// Step 111 (issue 977, slices V1 and V2 of docs/spec/DELIVERABLES.md section 12; the architect's ruling 81): a task's
// Deliverable, what its contributor is asked to hand in. Nothing writes these until slice V3.
// - `task_deliverable`, one row a task that has a deliverable; no row is Not specified, as every task made before this
//   step reads. `types` is 1 to 4 codes of `crates/core`'s fixed list, comma-separated in the list's order, which core
//   checks; the table holds only its shape, and that `other` comes with text. `text` is the requester's own Markdown, at
//   most 4 KiB, never in an event, a log or anything that authorizes. Who wrote it is the provenance record's
//   (`deliverable` below). Types grant nothing.
// - `deliverable_setting`, the room's "Require a deliverable on new tasks" switch, one row once someone set it, with who
//   and when. A room with no row has it off (section 5), so every room that exists when this ships stays off with no
//   backfill; slice V3's room creation writes the row, on, for each room made after it.
// - `task_input_author` and `task_input_text` (step 54) are rebuilt so their closed `input` check takes `deliverable`, in
//   core's order. SQLite can't alter a check, so each is copied whole into a new table under every check it had, and
//   `task_input_author`'s two triggers come back with it. The copy is a plain `INSERT` of every column, so a row the new
//   checks refused would abort the step rather than be dropped, and no row is added: no task gets a `deliverable` author.
//   Run again it rebuilds the same tables from themselves, so a renumbering on rebase can't break a room. Forward-only.
// - `task_input_author_kept` comes back with one exception: a deleted room not yet erased. Step 54's trigger refused every
//   delete, so the erasure's `DELETE FROM task_input_author` (decision 276, `provenance::erase_all`) aborted, and with it
//   the erasure of any room whose tasks had a recorded author. A room in that state answers every request 404 and only its
//   erasure writes, so the authors are still kept for as long as the room can be read or restored.
// The room's erasure empties the two new tables, and the provenance tables as before.
"
CREATE TABLE IF NOT EXISTS task_deliverable (task_id TEXT PRIMARY KEY REFERENCES task (id),
  types TEXT NOT NULL CHECK (length(types) BETWEEN 4 AND 64 AND types NOT GLOB '*[^a-z_,]*'
    AND substr(types, 1, 1) <> ',' AND substr(types, -1, 1) <> ',' AND instr(types, ',,') = 0),
  text TEXT CHECK (text IS NULL OR (length(CAST(text AS BLOB)) BETWEEN 1 AND 4096 AND trim(text) <> '')),
  written_at INTEGER NOT NULL CHECK (typeof(written_at) = 'integer'),
  CHECK (text IS NOT NULL OR instr(',' || types || ',', ',other,') = 0)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deliverable_setting (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  changed_by TEXT NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 128),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
DROP TABLE IF EXISTS task_input_author_next;
CREATE TABLE task_input_author_next (task_id TEXT NOT NULL,
  input TEXT NOT NULL CHECK (input IN ('title', 'instructions', 'acceptance_criteria', 'deliverable', 'change_request')),
  author_id TEXT NOT NULL CHECK (length(author_id) <= 128),
  author_org TEXT NOT NULL CHECK (length(author_org) <= 128),
  unknown INTEGER NOT NULL DEFAULT 0 CHECK (unknown IN (0, 1)),
  first_written_at INTEGER NOT NULL CHECK (typeof(first_written_at) = 'integer'),
  written_at INTEGER NOT NULL CHECK (typeof(written_at) = 'integer' AND written_at >= first_written_at),
  CHECK ((unknown = 1) = (author_id = '')), CHECK (unknown = 0 OR author_org = ''),
  PRIMARY KEY (task_id, input, author_id, author_org)) WITHOUT ROWID;
INSERT INTO task_input_author_next (task_id, input, author_id, author_org, unknown, first_written_at, written_at)
  SELECT task_id, input, author_id, author_org, unknown, first_written_at, written_at FROM task_input_author;
DROP TABLE task_input_author;
ALTER TABLE task_input_author_next RENAME TO task_input_author;
CREATE TRIGGER task_input_author_kept BEFORE DELETE ON task_input_author
  WHEN NOT EXISTS (SELECT 1 FROM room_deletion WHERE erased_at IS NULL)
  BEGIN SELECT RAISE(ABORT, 'a task input author is kept'); END;
CREATE TRIGGER task_input_author_unchanged BEFORE UPDATE ON task_input_author
  WHEN NEW.task_id IS NOT OLD.task_id OR NEW.input IS NOT OLD.input OR NEW.author_id IS NOT OLD.author_id
    OR NEW.author_org IS NOT OLD.author_org OR NEW.unknown IS NOT OLD.unknown OR NEW.first_written_at IS NOT OLD.first_written_at
  BEGIN SELECT RAISE(ABORT, 'a task input author is kept as written'); END;
DROP TABLE IF EXISTS task_input_text_next;
CREATE TABLE task_input_text_next (task_id TEXT NOT NULL,
  input TEXT NOT NULL CHECK (input IN ('title', 'instructions', 'acceptance_criteria', 'deliverable', 'change_request')),
  text_sha256 TEXT CHECK (text_sha256 IS NULL OR (length(text_sha256) = 64 AND text_sha256 NOT GLOB '*[^0-9a-f]*')),
  event_id TEXT CHECK (event_id IS NULL OR length(event_id) BETWEEN 1 AND 128),
  written_at INTEGER NOT NULL CHECK (typeof(written_at) = 'integer'),
  CHECK ((input = 'change_request') = (event_id IS NOT NULL)), CHECK ((input = 'change_request') = (text_sha256 IS NULL)),
  PRIMARY KEY (task_id, input)) WITHOUT ROWID;
INSERT INTO task_input_text_next (task_id, input, text_sha256, event_id, written_at)
  SELECT task_id, input, text_sha256, event_id, written_at FROM task_input_text;
DROP TABLE task_input_text;
ALTER TABLE task_input_text_next RENAME TO task_input_text;
",
// Step 112 (issue 846, P10's staging run): the Checkout Session creates a record's current attempt sent, one row a record.
// `sent` counts the creates sent under the attempt's idempotency key (`checkout_<n>`), each counted in its own transaction
// before the call, and `refused` those Stripe definitely refused (a 4xx other than 409 or 429, `idempotency_error`
// included). The attempt moves on, and with it the key, only when every create sent under it was refused, so a key that
// might have made a session (a 5xx, a timeout, no answer, or a call cut off by a deploy) is always asked again, never
// replaced: one funding never has two sessions. A record moved on to an attempt with nothing sent under it yet holds
// nothing at Stripe, so its payer may remove it. Numbers only. A record with no row, as every record made before this
// step, is treated as having sent nothing under its attempt: before PR 1032 every create was refused (Stripe's endive
// versions refused `payment_method_types`), and no create's body has changed since. A new table, so the step runs again
// safely; the room's erasure empties it before `task_payment`. Forward-only.
"
CREATE TABLE IF NOT EXISTS task_payment_checkout_call (payment_id TEXT PRIMARY KEY REFERENCES task_payment (id),
  attempt INTEGER NOT NULL CHECK (typeof(attempt) = 'integer' AND attempt >= 1),
  sent INTEGER NOT NULL CHECK (typeof(sent) = 'integer' AND sent >= 0),
  refused INTEGER NOT NULL CHECK (typeof(refused) = 'integer' AND refused >= 0 AND refused <= sent)) WITHOUT ROWID;
",
// Step 113 (issue 979, slice G4b-1 of docs/spec/DESIGN-DEMO.md): `demo_job` is the Demo job's own record, one row for each
// thing it owes a revision: its `upload` after a publish, a `current` switch (the main host re-uploaded and switched only on
// a matching build ID), or what a `retire` leaves to take down (its script deleted, its serve entry cleared, its label
// retired). Who asked, when, the job's tries and next try, and for a switch the build ID it recomputed. IDs, codes and
// times only. Nothing works the rows until slice G4b-2, behind `DESIGN_DEMOS` and the Demo namespace; until then they wait.
// Kept through the room's erasure, like the release records, since a retire's row is what the takedown still owes. A new
// table, so the step runs again safely; forward-only.
"
CREATE TABLE IF NOT EXISTS demo_job (revision_id TEXT NOT NULL REFERENCES demo_revision (id),
  kind TEXT NOT NULL CHECK (kind IN ('upload', 'current', 'retire')),
  requested_by TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  requested_at INTEGER NOT NULL CHECK (typeof(requested_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'),
  recomputed_build_id TEXT CHECK (recomputed_build_id IS NULL OR (kind = 'current' AND length(recomputed_build_id) = 36 AND substr(recomputed_build_id, 1, 4) = 'bld_' AND substr(recomputed_build_id, 5) NOT GLOB '*[^0-9a-f]*')),
  PRIMARY KEY (revision_id, kind)) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS demo_job_one_current ON demo_job (kind) WHERE kind = 'current';
",
// Step 114 (issue 979, slice G4b-2; the security review of PR 1039, H2): `demo_rewrite` is one row, owed when the Demo's
// access changes or its access epoch rises, or when an upload or a switch finished under an access or an epoch that had
// moved: every live Demo entry (each served or approved revision's host, and the main host) is written again with the
// access and epoch the room holds now, so a host that went back to Room only, or whose viewers changed, is gated again.
// When it was owed, and the job's tries and next try. Worked at takedown priority, whether or not `DESIGN_DEMOS` is on.
// Times only. A new table, so the step runs again safely; kept through the room's erasure with the Demo's own records.
// Forward-only.
"
CREATE TABLE IF NOT EXISTS demo_rewrite (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  owed_at INTEGER NOT NULL CHECK (typeof(owed_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer'));
",
// Step 115 (issue 979, M2 of the Demo's switch-on: the hourly reconcile of the Demo namespace): `demo_orphan`, one row
// for each script the hourly pass found in the Demo namespace under one of this room's labels that the room's own state
// disowns: no revision of that ID, or a live revision's copy under the main label that isn't current and has no switch
// owed. Inserted only by the room's answer to the pass, from its own state. The Demo job deletes it through the Demo
// provider alone, takedown first, after checking again in a transaction that the room still disowns it, and only a name
// of a Demo script's form. When it was found, and the job's tries and next try. Script names (a label and a revision's
// ID) and times only. A new table, so the step runs again safely; kept through the room's erasure with the Demo's own
// records, since a deleted room's orphan is still owed its deletion. Forward-only.
"
CREATE TABLE IF NOT EXISTS demo_orphan (script TEXT PRIMARY KEY CHECK (length(script) BETWEEN 38 AND 63 AND script GLOB '*.drv_*'),
  found_at INTEGER NOT NULL CHECK (typeof(found_at) = 'integer'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  next_at INTEGER CHECK (next_at IS NULL OR typeof(next_at) = 'integer')) WITHOUT ROWID;
",
// Step 116 (issue 979; the security review of PR 1041): `demo_suspension`, an operator's suspension of one of the
// room's Demo labels, by `suspendApp` or `suspendAppHost` on that label or its host, so a Demo always has an operator
// lever, a private room's included. While any row is here the room's Demo serves nothing: every live revision was
// retired when it was made, and publishing, making current and access changes are refused `app_suspended`. Lifting
// deletes the row and serves nothing again by itself. The label, when, and the operator's reason's code. A new table,
// so the step runs again safely; kept through the room's erasure, as an app label's suspension is, so a restored room
// is still held. Forward-only.
"
CREATE TABLE IF NOT EXISTS demo_suspension (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  suspended_at INTEGER NOT NULL CHECK (typeof(suspended_at) = 'integer'),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 32)) WITHOUT ROWID;
"];

// The legacy list never grows or shrinks: build.rs numbers the first file step 117.
const _: () = assert!(LEGACY_MIGRATIONS.len() == 116);

// `FILE_MIGRATIONS`: steps 117 on, one file each, sorted by number, with no gap or duplicate (apps/api/build.rs).
include!(concat!(env!("OUT_DIR"), "/room_migrations.rs"));

/// How many steps a fully migrated room has run, which is its `schema_version`.
fn migration_count() -> usize {
    LEGACY_MIGRATIONS.len() + FILE_MIGRATIONS.len()
}

/// Every step's SQL, in order: the legacy steps, then the files.
fn migrations() -> impl Iterator<Item = &'static str> {
    LEGACY_MIGRATIONS
        .iter()
        .copied()
        .chain(FILE_MIGRATIONS.iter().map(|(_, _, sql)| *sql))
}

/// Step 83's row is also written, after a task is made, by the switch of an unsubmitted code task to no code (issue 974,
/// decision 285, `workspace::no_code_switch`), and never deleted.
///
/// A column, for a query over `task` by that name, saying whether the task is a no-code task (step 83). Every query whose
/// rows [`task_from_row`] reads selects it, and a row without it is refused rather than read as a code task.
pub const NO_CODE_COLUMN: &str =
    "EXISTS (SELECT 1 FROM task_no_code n WHERE n.task_id = task.id) AS no_code";

/// An alarm time as the moment itself, for the objects outside the room. A wait would be counted from a clock the
/// runtime reads later than the one the moment was worked out from, so the time kept would trail the time meant.
pub fn alarm_at(ms: i64) -> worker::ScheduledTime {
    worker::ScheduledTime::new(js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(
        ms as f64,
    )))
}

pub fn int(value: &Value) -> i64 {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|f| f as i64))
        .unwrap_or(0)
}

pub fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

pub fn opt(value: &Option<String>) -> V {
    match value {
        Some(v) => V::from(v.as_str()),
        None => V::Null,
    }
}

/// SQLite has no boolean type, and values bound as booleans don't read back as 0 or 1, so flags bind as integers.
pub fn flag(value: bool) -> V {
    V::from(i64::from(value))
}

fn opt_int(value: Option<i64>) -> V {
    value.map_or(V::Null, V::from)
}

pub fn rows(sql: &SqlStorage, query: &str, bindings: Vec<V>) -> R<Vec<Value>> {
    Ok(sql.exec(query, bindings)?.to_array::<Value>()?)
}

pub fn exec(sql: &SqlStorage, query: &str, bindings: Vec<V>) -> R<()> {
    sql.exec(query, bindings)?;
    Ok(())
}

/// Whether this object has been created. This only reads, so a request for an unknown room leaves no state.
pub fn is_initialized(sql: &SqlStorage) -> R<bool> {
    let tables = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'",
        vec![],
    )?;
    Ok(!tables.is_empty())
}

/// Whether migrations are pending. This only reads, so queries stay read-only.
pub fn needs_migration(sql: &SqlStorage) -> R<bool> {
    let found = rows(sql, "SELECT version FROM schema_version", vec![])?;
    Ok(found.first().map_or(0, |r| int(&r["version"])) < migration_count() as i64)
}

/// Applies pending migrations. Callers run this inside a transaction, so a failed migration leaves nothing behind.
pub fn migrate(sql: &SqlStorage) -> R<()> {
    exec(
        sql,
        "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)",
        vec![],
    )?;
    let found = rows(sql, "SELECT version FROM schema_version", vec![])?;
    let current = found.first().map_or(0, |r| int(&r["version"])) as usize;
    // Test builds only: a room holding this table can't migrate, which is how a test shows what a failed migration does.
    #[cfg(feature = "failpoints")]
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'fail_migration'",
        vec![],
    )?
    .is_empty()
    {
        return Err(crate::error::ApiError::internal("forced migration failure"));
    }
    // A step may defer the room's references to the end of the transaction (step 64). This runtime doesn't end the real
    // transaction when `transactionSync` returns, so the setting would last the rest of the request, and a reference a
    // later write broke would only fail when it commits, beyond any answer. So the steps run in a closure, every
    // reference is checked at its end, and the setting is turned off on every path out of it, a failed step's included;
    // a reference left unsatisfied fails the migration, which then leaves nothing behind.
    let applied = (|| -> R<()> {
        for migration in migrations().skip(current) {
            exec(sql, migration, vec![])?;
        }
        crate::task_keys::settle_after_migration(sql)?;
        // Test builds only: a room holding this table leaves a reference the room can't satisfy, under deferred checking,
        // as a broken rebuild would, which is how a test shows the check below.
        #[cfg(feature = "failpoints")]
        if !rows(
            sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'fail_migration_reference'",
            vec![],
        )?
        .is_empty()
        {
            exec(sql, "PRAGMA defer_foreign_keys = ON", vec![])?;
            exec(
                sql,
                "INSERT INTO script_delete (script_name, label, queued_at, next_attempt_at) VALUES ('ghost.rel_00000000000000000000000000000000', 'ghost', 1, 1)",
                vec![],
            )?;
        }
        if rows(sql, "PRAGMA foreign_key_check", vec![])?.is_empty() {
            Ok(())
        } else {
            Err(crate::error::ApiError::internal(
                "migration left a reference unsatisfied",
            ))
        }
    })();
    let deferral_off = exec(sql, "PRAGMA defer_foreign_keys = OFF", vec![]);
    applied?;
    deferral_off?;
    if found.is_empty() {
        exec(
            sql,
            "INSERT INTO schema_version (version) VALUES (0)",
            vec![],
        )?;
    }
    exec(
        sql,
        "UPDATE schema_version SET version = ?",
        vec![(migration_count() as i64).into()],
    )
}

/// A current participant's kind and role, from authoritative state.
pub fn participant(sql: &SqlStorage, id: &str) -> R<Option<(String, String)>> {
    let room = rows(
        sql,
        "SELECT owner_person_id, owner_left_at FROM workspace",
        vec![],
    )?;
    if room.first().and_then(|r| r["owner_person_id"].as_str()) == Some(id) {
        // An owner who left the organization is told nothing and can't be given work. Only recovery changes that.
        if room.first().is_some_and(|r| !r["owner_left_at"].is_null()) {
            return Ok(None);
        }
        return Ok(Some(("person".to_string(), "owner".to_string())));
    }
    let found = rows(
        sql,
        "SELECT kind, role FROM member WHERE principal_id = ? AND revoked_at IS NULL",
        vec![id.into()],
    )?;
    Ok(found.first().map(|m| {
        (
            text(&m["kind"]).unwrap_or_default(),
            text(&m["role"]).unwrap_or_default(),
        )
    }))
}

/// Someone's stored access in this room. With no grant they get the narrowest, so a missing row can't widen anything.
pub fn granted_scopes(sql: &SqlStorage, id: &str) -> R<Scopes> {
    let found = rows(
        sql,
        "SELECT tasks, artifacts, conversations, review FROM access_grant WHERE principal_id = ?",
        vec![id.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(Scopes::PUBLIC_PARTICIPANT);
    };
    scopes_from(row, "")
}

/// Reads four scope columns from a row, under an optional prefix.
pub fn scopes_from(row: &Value, prefix: &str) -> R<Scopes> {
    let bad = || ApiError::internal("bad access grant");
    let column = |name: &str| row[format!("{prefix}{name}")].as_str().map(str::to_string);
    Ok(Scopes {
        tasks: column("tasks")
            .as_deref()
            .and_then(TaskScope::from_name)
            .ok_or_else(bad)?,
        artifacts: column("artifacts")
            .as_deref()
            .and_then(ArtifactScope::from_name)
            .ok_or_else(bad)?,
        conversations: column("conversations")
            .as_deref()
            .and_then(ConversationScope::from_name)
            .ok_or_else(bad)?,
        review: column("review")
            .as_deref()
            .and_then(ReviewScope::from_name)
            .ok_or_else(bad)?,
    })
}

/// Records a handoff with its event, so a collaboration line says what happened, whoever holds the task later.
pub fn record_handoff(
    sql: &SqlStorage,
    from: &str,
    to: &str,
    kind: HandoffKind,
    task: &str,
    now: i64,
) -> R<()> {
    exec(
        sql,
        "INSERT INTO handoff (from_id, to_id, kind, task_id, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            from.into(),
            to.into(),
            kind.name().into(),
            task.into(),
            now.into(),
        ],
    )
}

/// Whether this room requires a person to review (decision 5).
pub fn requires_person_review(sql: &SqlStorage) -> R<bool> {
    Ok(
        rows(sql, "SELECT require_person_review FROM workspace", vec![])?
            .first()
            .is_some_and(|room| int(&room["require_person_review"]) != 0),
    )
}

/// How many times someone's grant has been written, so a change can be noticed even if it ends on the same values.
pub fn grant_version(sql: &SqlStorage, id: &str) -> R<i64> {
    Ok(rows(
        sql,
        "SELECT version FROM access_grant WHERE principal_id = ?",
        vec![id.into()],
    )?
    .first()
    .map_or(0, |row| int(&row["version"])))
}

/// Sets someone's access in the caller's transaction, moving the grant's own version.
pub fn write_grant(
    sql: &SqlStorage,
    principal: &str,
    scopes: Scopes,
    granted_by: &str,
    now: i64,
) -> R<()> {
    exec(sql, "INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (principal_id) DO UPDATE SET tasks = excluded.tasks, artifacts = excluded.artifacts, conversations = excluded.conversations, review = excluded.review,
        granted_by = excluded.granted_by, version = version + 1, updated_at = excluded.updated_at", vec![
        principal.into(), scopes.tasks.name().into(), scopes.artifacts.name().into(), scopes.conversations.name().into(), scopes.review.name().into(), granted_by.into(), now.into(),
    ])
}

pub fn task_from_row(row: &Value) -> R<Task> {
    let status = row["status"]
        .as_str()
        .and_then(TaskStatus::from_name)
        .ok_or_else(|| ApiError::internal("bad task status"))?;
    Ok(Task {
        id: text(&row["id"]).unwrap_or_default(),
        title: text(&row["title"]).unwrap_or_default(),
        instructions: text(&row["instructions"]).unwrap_or_default(),
        acceptance_criteria: text(&row["acceptance_criteria"]),
        requester: text(&row["requester_id"]).unwrap_or_default(),
        assignee: text(&row["assignee_id"]),
        reviewer: text(&row["reviewer_id"]).unwrap_or_default(),
        status,
        version: int(&row["version"]) as u64,
        due_at: row["due_at"].is_number().then(|| int(&row["due_at"])),
        follow_up_of: text(&row["follow_up_of"]),
        has_linked_repository: int(&row["has_linked_repository"]) != 0,
        no_code: match &row["no_code"] {
            Value::Number(n) => n.as_i64() != Some(0),
            Value::Bool(b) => *b,
            _ => return Err(ApiError::internal("task row without no_code")),
        },
        submission_no: int(&row["submission_no"]) as u32,
        submission_commit: text(&row["submission_commit"]),
        approved_submission_no: row["approved_submission_no"]
            .is_number()
            .then(|| int(&row["approved_submission_no"]) as u32),
        submission_files: int(&row["submission_files"]).max(0) as u32,
        assignee_departed: int(&row["assignee_departed"]) != 0,
        needs_reviewer: int(&row["needs_reviewer"]) != 0,
        needs_requester: int(&row["needs_requester"]) != 0,
    })
}

pub fn load_task(sql: &SqlStorage, id: &str) -> R<Option<Task>> {
    rows(
        sql,
        &format!("SELECT *, {NO_CODE_COLUMN} FROM task WHERE id = ?"),
        vec![id.into()],
    )?
    .first()
    .map(task_from_row)
    .transpose()
}

/// Inserts a new task and gives it its key in the same transaction, answering the key.
pub fn insert_task(sql: &SqlStorage, t: &Task, now: i64) -> R<String> {
    exec(sql, "INSERT INTO task (id, title, instructions, acceptance_criteria, requester_id, assignee_id, reviewer_id, status, version, due_at, follow_up_of, has_linked_repository, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", vec![
        t.id.as_str().into(), t.title.as_str().into(), t.instructions.as_str().into(), opt(&t.acceptance_criteria), t.requester.as_str().into(),
        opt(&t.assignee), t.reviewer.as_str().into(), t.status.name().into(), (t.version as i64).into(), opt_int(t.due_at), opt(&t.follow_up_of),
        flag(t.has_linked_repository), now.into(), now.into(),
    ])?;
    if t.no_code {
        exec(
            sql,
            "INSERT INTO task_no_code (task_id) VALUES (?)",
            vec![t.id.as_str().into()],
        )?;
    }
    crate::task_keys::assign(sql, &t.id)
}

/// Every change to a task's status goes through here. `left_accepted_at` is when it last moved out of `accepted`, and is cleared
/// when it moves back in, so changes requested restarts the clock. Step 8's sweep reads it to clear files uploaded for the task
/// that no submission named (decision 98). The `CASE` reads the row as it was before this update.
pub fn save_task(sql: &SqlStorage, t: &Task, now: i64) -> R<()> {
    exec(sql, "UPDATE task SET left_accepted_at = CASE WHEN ?1 = 'accepted' THEN NULL WHEN status = 'accepted' THEN ?2 ELSE left_accepted_at END WHERE id = ?3",
        vec![t.status.name().into(), now.into(), t.id.as_str().into()])?;
    exec(sql, "UPDATE task SET title = ?, instructions = ?, acceptance_criteria = ?, requester_id = ?, assignee_id = ?, reviewer_id = ?, status = ?, version = ?, due_at = ?,
      submission_no = ?, submission_commit = ?, approved_submission_no = ?, submission_files = ?, assignee_departed = ?, needs_reviewer = ?, needs_requester = ?, updated_at = ? WHERE id = ?", vec![
        t.title.as_str().into(), t.instructions.as_str().into(), opt(&t.acceptance_criteria), t.requester.as_str().into(), opt(&t.assignee), t.reviewer.as_str().into(),
        t.status.name().into(), (t.version as i64).into(), opt_int(t.due_at), i64::from(t.submission_no).into(), opt(&t.submission_commit), t.approved_submission_no.map_or(V::Null, |no| V::from(i64::from(no))), i64::from(t.submission_files).into(), flag(t.assignee_departed),
        flag(t.needs_reviewer), flag(t.needs_requester), now.into(), t.id.as_str().into(),
    ])?;
    // A work log's draft is for a submission still waiting for review (issue 980, AGENT-WORK-LOG.md section 5): once the
    // task moves on, by a review, a cancel or a new submission, its drafts are erased in the same transaction.
    exec(sql, "DELETE FROM submission_work_log WHERE task_id = ?1 AND state = 'draft' AND (?2 <> 'submitted' OR submission_no <> ?3)",
        vec![t.id.as_str().into(), t.status.name().into(), i64::from(t.submission_no).into()])
}

/// Details recorded with a task transition.
pub struct Transition<'a> {
    pub reason: Option<&'a str>,
    pub prior_status: Option<&'a str>,
    pub new_status: Option<&'a str>,
    pub task_version: Option<u64>,
}

impl Transition<'_> {
    pub const NONE: Transition<'static> = Transition {
        reason: None,
        prior_status: None,
        new_status: None,
        task_version: None,
    };
}

/// Records an event and queues delivery to exactly these recipients, in the caller's transaction.
pub fn record_event(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    task_id: Option<&str>,
    transition: &Transition,
    recipients: impl IntoIterator<Item = String>,
    now: i64,
) -> R<()> {
    record_event_about(sql, kind, actor, None, task_id, transition, recipients, now)
}

/// The same, naming who the event is about, as an ID, which is what lets someone limited see a notice about themselves.
#[allow(clippy::too_many_arguments)]
pub fn record_event_about(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    subject: Option<&str>,
    task_id: Option<&str>,
    transition: &Transition,
    recipients: impl IntoIterator<Item = String>,
    now: i64,
) -> R<()> {
    record_event_with_id(
        sql, kind, actor, subject, task_id, transition, recipients, now,
    )
    .map(|_| ())
}

/// The same, answering the new event's ID.
/// Marks the discovery index due after an event in a public room, or the event that made it private, so the row reaches
/// `public_workroom_index` in `seq` order. A private room writes nothing there. One row holds the newest `seq`, since the
/// projection reads the room as it stands, not the event, and `written` holds the last row sent, so an event that changes
/// none of the index's keys, such as a message, costs no write to D1.
fn mark_public_index(sql: &SqlStorage, kind: &str, event_id: &str) -> R<()> {
    let public = rows(sql, "SELECT visibility FROM workspace", vec![])?
        .first()
        .is_some_and(|r| r["visibility"].as_str() == Some("public"));
    if !public && kind != "room.unpublished" {
        return Ok(());
    }
    // Task and message events can't change any index key, so they don't mark it (step 8's narrowing of step 6's rule).
    // Nor can an Ideas event: the inbox is never on the public surface (IDEAS.md, section 9). Nor a Testing event: the
    // switch and the reports are never on it either (TESTING.md, section 9.4).
    if kind.starts_with("task.")
        || podster_policy::ideas::is_idea_event(kind)
        || podster_policy::testing::is_testing_event(kind)
    {
        return Ok(());
    }
    exec(
        sql,
        "INSERT INTO public_index_outbox (id, seq, pending) SELECT 1, seq, 1 FROM event WHERE id = ?
           ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, pending = 1",
        vec![event_id.into()],
    )
}

/// The organization the room holds someone in: the room's own for its owner, otherwise their member row's, kept after they
/// leave. `None` for someone the room never held. Events record their actor's by this, and so does a task's provenance.
pub fn principal_org(sql: &SqlStorage, id: &str) -> R<Option<String>> {
    let room = rows(
        sql,
        "SELECT owner_person_id, owner_org_id FROM workspace",
        vec![],
    )?;
    Ok(match room.first() {
        Some(r) if r["owner_person_id"].as_str() == Some(id) => text(&r["owner_org_id"]),
        _ => rows(
            sql,
            "SELECT org_id FROM member WHERE principal_id = ?",
            vec![id.into()],
        )?
        .first()
        .and_then(|m| text(&m["org_id"])),
    })
}

/// The personal notifications an event can make (issue 790). Which one, and for whom, is the room's decision.
pub const NOTICE_MENTION: &str = "mention";
pub const NOTICE_REVIEW_REQUEST: &str = "review_request";
pub const NOTICE_APPROVAL: &str = "approval";

/// Makes this recipient's delivery of the event also a personal notification of `notice`, in the caller's transaction.
/// Only a person has a notification store, and only a recipient the event already goes to gets one, so this never widens
/// who hears of an event.
pub fn mark_notice(sql: &SqlStorage, event_id: &str, recipient: &str, notice: &str) -> R<()> {
    if recipient.starts_with(crate::AGENT_ID_PREFIX) {
        return Ok(());
    }
    exec(
        sql,
        "INSERT OR REPLACE INTO outbox_notice (event_id, recipient_principal_id, kind)
           SELECT event_id, recipient_principal_id, ? FROM outbox WHERE event_id = ? AND recipient_principal_id = ?",
        vec![notice.into(), event_id.into(), recipient.into()],
    )
}

/// The Ideas kinds of a personal notification (IDEAS.md section 11.3, step 95): a new idea, for triagers, and what became of
/// one, for its sender. Each names the idea by its event's subject, an ID.
pub const NOTICE_IDEA_SUBMITTED: &str = "idea_submitted";
pub const NOTICE_IDEA_ACCEPTED: &str = "idea_accepted";
pub const NOTICE_IDEA_REJECTED: &str = "idea_rejected";
pub const NOTICE_IDEA_DUPLICATE: &str = "idea_duplicate";
pub const NOTICE_IDEA_REOPENED: &str = "idea_reopened";
pub const IDEA_NOTICES: [&str; 5] = [
    NOTICE_IDEA_SUBMITTED,
    NOTICE_IDEA_ACCEPTED,
    NOTICE_IDEA_REJECTED,
    NOTICE_IDEA_DUPLICATE,
    NOTICE_IDEA_REOPENED,
];

/// The payer's paid-task kinds of a personal notification (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 3's Today
/// cards). Each is about a task. No table carries them: a payment event names its payer as its subject, and its delivery
/// to that payer is the notification ([`crate::workspace`]'s outbox, by `podster_core::payment_notices::Notice::of_event`).
pub const NOTICE_PAYMENT_FUND: &str = "payment_fund";
pub const NOTICE_PAYMENT_RELEASE: &str = "payment_release";
pub const NOTICE_PAYMENT_FAILED: &str = "payment_failed";
/// An agent attached a work-log draft for its controller to review (issue 980, AGENT-WORK-LOG.md section 9.4). About a task.
/// No table carries it: the `submission.work_log_drafted` event names the controller as its subject, and its delivery to
/// them is the notification.
pub const NOTICE_WORK_LOG_REVIEW: &str = "work_log_review";
/// A test report was filed on a task the person requested (issue 976, TESTING.md section 9.4). About a task. No table
/// carries it: the requester's delivery of the ID-only `test_report.submitted` event is the notification. The value is
/// `podster_policy::testing::REPORT_NOTICE`, kept there with the Testing events (takedown.spec.ts reads a `test_` string here
/// as a test-only switch).
pub const NOTICE_TEST_REPORT: &str = podster_policy::testing::REPORT_NOTICE;

/// [`mark_notice`] for an Ideas kind, kept in its own table (step 95). Only a person, and only a recipient the event already
/// goes to.
pub fn mark_idea_notice(sql: &SqlStorage, event_id: &str, recipient: &str, notice: &str) -> R<()> {
    if recipient.starts_with(crate::AGENT_ID_PREFIX) || !IDEA_NOTICES.contains(&notice) {
        return Ok(());
    }
    exec(
        sql,
        "INSERT OR REPLACE INTO outbox_idea_notice (event_id, recipient_principal_id, kind)
           SELECT event_id, recipient_principal_id, ? FROM outbox WHERE event_id = ? AND recipient_principal_id = ?",
        vec![notice.into(), event_id.into(), recipient.into()],
    )
}

#[allow(clippy::too_many_arguments)]
pub fn record_event_with_id(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    subject: Option<&str>,
    task_id: Option<&str>,
    transition: &Transition,
    recipients: impl IntoIterator<Item = String>,
    now: i64,
) -> R<String> {
    let event_id = format!("evt_{}", uuid::Uuid::new_v4().simple());
    let actor_org = principal_org(sql, actor)?;
    exec(sql, "INSERT INTO event (id, type, actor_id, actor_org, task_id, reason, prior_status, new_status, task_version, created_at, subject_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", vec![
        event_id.as_str().into(), kind.into(), actor.into(), opt(&actor_org), task_id.map_or(V::Null, V::from), transition.reason.map_or(V::Null, V::from),
        transition.prior_status.map_or(V::Null, V::from), transition.new_status.map_or(V::Null, V::from),
        transition.task_version.map_or(V::Null, |v| V::from(v as i64)), now.into(), subject.map_or(V::Null, V::from),
    ])?;
    mark_public_index(sql, kind, &event_id)?;
    for recipient in recipients {
        exec(sql, "INSERT INTO outbox (event_id, recipient_principal_id, next_attempt_at) VALUES (?, ?, ?)",
            vec![event_id.as_str().into(), recipient.into(), now.into()])?;
    }
    Ok(event_id)
}

/// Which fields an update's event changed (step 133), by name only, in the caller's transaction.
fn record_changed_fields(sql: &SqlStorage, event_id: &str, fields: &[TaskField]) -> R<()> {
    let names: Vec<&str> = fields.iter().map(|f| f.name()).collect();
    exec(
        sql,
        "INSERT INTO event_changed_fields (event_id, fields) VALUES (?, ?)",
        vec![event_id.into(), names.join(",").into()],
    )
}

/// Event IDs read at once by [`describe_changed_fields`], kept under the storage's limit on bound parameters.
const CHANGED_FIELDS_AT_ONCE: usize = 50;

/// Adds `changed_fields` to each update's entry, for a read that already decided the viewer may see them: the names of the
/// fields it changed, possibly none. One query per 50 entries, so a page costs one. An event recorded before step 133, or
/// that isn't an update, is left as it was.
pub fn describe_changed_fields(sql: &SqlStorage, entries: &mut [Value]) -> R<()> {
    let ids: Vec<String> = entries
        .iter()
        .filter_map(|e| e["id"].as_str().map(str::to_string))
        .collect();
    let mut found = std::collections::HashMap::new();
    for chunk in ids.chunks(CHANGED_FIELDS_AT_ONCE) {
        let marks = vec!["?"; chunk.len()].join(", ");
        let query = format!(
            "SELECT event_id, fields FROM event_changed_fields WHERE event_id IN ({marks})"
        );
        let bindings = chunk.iter().map(|id| V::from(id.as_str())).collect();
        for row in rows(sql, &query, bindings)? {
            if let (Some(id), Some(fields)) = (text(&row["event_id"]), text(&row["fields"])) {
                found.insert(id, fields);
            }
        }
    }
    for entry in entries.iter_mut() {
        let Some(fields) = entry["id"].as_str().and_then(|id| found.get(id)) else {
            continue;
        };
        let names: Vec<&str> = fields.split(',').filter(|f| !f.is_empty()).collect();
        entry["changed_fields"] = serde_json::json!(names);
    }
    Ok(())
}

/// Human owners and admins, who handle tasks a departure left needing attention.
pub fn room_admins(sql: &SqlStorage) -> R<Vec<String>> {
    let mut admins: Vec<String> = rows(
        sql,
        "SELECT owner_person_id FROM workspace WHERE owner_left_at IS NULL",
        vec![],
    )?
    .iter()
    .filter_map(|r| text(&r["owner_person_id"]))
    .collect();
    admins.extend(rows(sql, "SELECT principal_id FROM member WHERE role = 'admin' AND kind = 'person' AND revoked_at IS NULL", vec![])?.iter().filter_map(|r| text(&r["principal_id"])));
    Ok(admins)
}

/// The holder of the room's open lead opening, told of a task whose requester left (the architect's ruling Q-C, 2026-12-30),
/// while it's still here and holds the Coordinator's scope, as policy decides from its current access. No one else.
fn lead_to_tell(sql: &SqlStorage) -> R<Option<String>> {
    let held = rows(
        sql,
        "SELECT c.principal_id FROM role_claim c JOIN work_role r ON r.id = c.role_id
      WHERE r.is_lead = 1 AND r.closed_at IS NULL AND c.status = 'active'",
        vec![],
    )?;
    let Some(lead) = held.first().and_then(|r| text(&r["principal_id"])) else {
        return Ok(None);
    };
    let Some((kind, role)) = participant(sql, &lead)? else {
        return Ok(None);
    };
    let caller = Caller {
        kind: if kind == "person" {
            PrincipalKind::Person
        } else {
            PrincipalKind::Agent
        },
        role: if role == "member" {
            Role::Member
        } else {
            Role::None
        },
        scopes: granted_scopes(sql, &lead)?,
        id: lead,
    };
    Ok(podster_policy::lead_told_of_missing_requester(&caller).then_some(caller.id))
}

/// Records a decision's events. Only current participants other than the actor get inbox events.
pub fn record_decision(
    sql: &SqlStorage,
    decision: &Decision,
    prior_status: TaskStatus,
    actor: &str,
    now: i64,
) -> R<()> {
    for draft in &decision.events {
        // Only to someone still here, as with a message: work can't be handed to someone who has left.
        if let Some((kind, to)) = handoff_of(draft.kind, actor, &decision.task) {
            if participant(sql, to)?.is_some() {
                record_handoff(sql, actor, to, kind, &decision.task.id, now)?;
            }
        }
        let mut recipients: Vec<String> = draft.recipients.iter().cloned().collect();
        if draft.kind == EventKind::TaskNeedsAttention {
            recipients.extend(room_admins(sql)?);
            // A missing requester is also the lead's to take over (ruling Q-C); a missing reviewer is only an owner's or admin's.
            if AttentionReason::of(draft) == Some(AttentionReason::RequesterMissing) {
                recipients.extend(lead_to_tell(sql)?);
            }
        }
        recipients.sort();
        recipients.dedup();
        let mut current = Vec::new();
        for recipient in recipients {
            if recipient != actor && participant(sql, &recipient)?.is_some() {
                current.push(recipient);
            }
        }
        let transition = Transition {
            reason: draft.reason.as_deref(),
            prior_status: Some(prior_status.name()),
            new_status: Some(decision.task.status.name()),
            task_version: Some(decision.task.version),
        };
        // An offer to an agent that's still here, from someone else, also gets an A2A offer attempt, in this transaction. Its
        // Principal decides at send time whether there's an endpoint to send to (ADR 0007, step 12).
        let offered_to = (draft.kind == EventKind::TaskOffered)
            .then_some(decision.task.assignee.as_deref())
            .flatten()
            .filter(|to| to.starts_with(crate::AGENT_ID_PREFIX) && current.iter().any(|r| r == to))
            .map(str::to_string);
        // A change request on work the agent's endpoint completed goes back to that endpoint as a new A2A task, by the same
        // path (decision 114, step 13b). Only while the task is back with the agent, who's still here.
        let changes_for = (draft.kind == EventKind::TaskChangesRequested
            && decision.task.status == TaskStatus::Accepted)
            .then_some(decision.task.assignee.as_deref())
            .flatten()
            .filter(|to| to.starts_with(crate::AGENT_ID_PREFIX) && current.iter().any(|r| r == to))
            .map(str::to_string);
        // A review request (issue 790): work submitted to its reviewer, or a submitted task handed to a new reviewer.
        let review_request = (draft.kind == EventKind::TaskSubmitted
            || (draft.kind == EventKind::TaskReviewerChanged
                && decision.task.status == TaskStatus::Submitted))
            .then(|| decision.task.reviewer.clone())
            .filter(|reviewer| current.iter().any(|r| r == reviewer));
        let event_id = record_event_with_id(
            sql,
            draft.kind.name(),
            actor,
            None,
            Some(&decision.task.id),
            &transition,
            current,
            now,
        )?;
        if let Some(fields) = &draft.changed_fields {
            record_changed_fields(sql, &event_id, fields)?;
        }
        if let Some(reviewer) = review_request {
            mark_notice(sql, &event_id, &reviewer, NOTICE_REVIEW_REQUEST)?;
        }
        if let Some(agent) = offered_to {
            record_offer_attempt(sql, &decision.task.id, &agent, &event_id, now)?;
        }
        if let Some(agent) = changes_for {
            record_change_request_attempt(sql, &decision.task.id, &agent, &event_id, now)?;
        }
    }
    // A canceled task's remote tasks are told, once each, and no longer read (ADR 0007, step 13). Only a sent attempt still
    // being read has a remote task to cancel.
    if decision.task.status == TaskStatus::Canceled && prior_status != TaskStatus::Canceled {
        exec(sql, "UPDATE a2a_attempt SET cancel_state = 'due', reading_ended = 1, read_ended_reason = 'task_canceled', updated_at = ?
          WHERE task_id = ? AND state = 'sent' AND remote_task_id IS NOT NULL AND reading_ended = 0", vec![now.into(), decision.task.id.as_str().into()])?;
    }
    // A task that ended or went to someone else takes its agent's repository token with it (M5 step 6).
    mark_stale_repo_tokens(sql, now)
}

/// Records one A2A offer attempt and its outbox row, which is the attempt itself while `queued` is 0. The ID is also the
/// outbound message's `messageId`, so every retry of it is the same message.
pub fn record_offer_attempt(
    sql: &SqlStorage,
    task: &str,
    agent: &str,
    offer: &str,
    now: i64,
) -> R<()> {
    exec(sql, "INSERT INTO a2a_attempt (id, task_id, agent_id, offer_id, state, next_queue_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)", vec![
        format!("att_{}", uuid::Uuid::new_v4().simple()).into(), task.into(), agent.into(), offer.into(), now.into(), now.into(), now.into(),
    ])
}

/// Records a change-request attempt (decision 114), if the submission it's about came from the agent's endpoint: the task's
/// latest `task.submitted` event was made by reading an attempt's remote task back. The new remote task names that one in `referenceTaskIds`, with its
/// `contextId`. A submission made any other way has no remote task to refer to, so nothing goes out and the agent hears through
/// its inbox, as it does now.
pub fn record_change_request_attempt(
    sql: &SqlStorage,
    task: &str,
    agent: &str,
    change_request: &str,
    now: i64,
) -> R<()> {
    // The submission the change request is about is the task's latest. Only one a read of the agent's own endpoint made counts,
    // and it names its attempt.
    let completed = rows(sql, "SELECT a.remote_task_id, a.remote_context_id FROM a2a_attempt a
        WHERE a.id = (SELECT e.origin_ref FROM event e WHERE e.origin = 'a2a_remote'
          AND e.seq = (SELECT max(seq) FROM event WHERE task_id = ?1 AND type = 'task.submitted'))
        AND a.task_id = ?1 AND a.agent_id = ?2 AND a.state = 'sent' AND a.remote_task_id IS NOT NULL", vec![task.into(), agent.into()])?;
    let Some(reference) = completed.first() else {
        return Ok(());
    };
    exec(sql, "INSERT INTO a2a_attempt (id, task_id, agent_id, offer_id, state, next_queue_at, created_at, updated_at, kind, reference_task_id, reference_context_id)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, 'change_request', ?, ?)", vec![
        format!("att_{}", uuid::Uuid::new_v4().simple()).into(), task.into(), agent.into(), change_request.into(), now.into(), now.into(), now.into(),
        reference["remote_task_id"].as_str().map_or(V::Null, V::from), reference["remote_context_id"].as_str().map_or(V::Null, V::from),
    ])
}

/// Calls the runtime's `storage.transactionSync`, which `worker` doesn't expose. Any error or trap rolls back.
pub fn transaction_sync(state: &State, f: impl FnOnce() -> R<()> + 'static) -> R<()> {
    let storage: JsValue = state
        .as_raw()
        .storage()
        .map_err(|e| ApiError::internal(&format!("{e:?}")))?
        .into();
    transaction_sync_on(&storage, f)
}

thread_local! {
    /// How many `transactionSync` callbacks are running now. A callback runs to its end with no await, so on the Worker's one
    /// thread this is exact: what runs while it is above zero runs inside a transaction of the object that started it.
    static TRANSACTION_DEPTH: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// Whether this code runs inside a `transactionSync` callback now, so its writes already commit or roll back together.
pub fn in_transaction() -> bool {
    TRANSACTION_DEPTH.with(|depth| depth.get() > 0)
}

/// [`transaction_sync`] on an object's storage, as `state.storage()` gives it.
pub fn transaction_sync_on(storage: &JsValue, f: impl FnOnce() -> R<()> + 'static) -> R<()> {
    let failure: Rc<RefCell<Option<ApiError>>> = Rc::new(RefCell::new(None));
    let slot = failure.clone();
    let storage = storage.clone();
    let func: js_sys::Function =
        js_sys::Reflect::get(&storage, &JsValue::from_str("transactionSync"))
            .and_then(|f| f.dyn_into())
            .map_err(|e| ApiError::internal(&format!("{e:?}")))?;
    let cell = RefCell::new(Some(f));
    let body = Closure::<dyn FnMut() -> std::result::Result<JsValue, JsValue>>::new(move || {
        let f = cell
            .borrow_mut()
            .take()
            .ok_or_else(|| JsValue::from_str("transaction ran twice"))?;
        TRANSACTION_DEPTH.with(|depth| depth.set(depth.get() + 1));
        let outcome = f();
        TRANSACTION_DEPTH.with(|depth| depth.set(depth.get().saturating_sub(1)));
        outcome.map(|()| JsValue::UNDEFINED).map_err(|e| {
            *slot.borrow_mut() = Some(e);
            JsValue::from_str("rollback")
        })
    });
    match func.call1(&storage, body.as_ref().unchecked_ref()) {
        Ok(_) => Ok(()),
        Err(e) => Err(failure
            .borrow_mut()
            .take()
            .unwrap_or_else(|| ApiError::internal(&format!("{e:?}")))),
    }
}

/// Marks every agent repository token the room holds whose authority has ended, so the room's alarm revokes it (M5 step 6).
/// Runs inside the transaction of whatever ended it: a grant revoked, or one whose giver the room no longer records as a
/// person who is its owner or an admin (as `repositories::recorded_giver` reads it), the agent removed or
/// disconnected, the task ended or given to someone else, the link no longer ready, or the room archived. It reads only
/// current state, never a list's display field, and touches no token: a sealed copy stays sealed. Cheap, since a room
/// holds at most one token per agent and task.
pub fn mark_stale_repo_tokens(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE repo_token SET state = 'revoke', revoke_next_at = ?1 WHERE state = 'held' AND (
           expires_at <= ?1
           OR NOT EXISTS (SELECT 1 FROM task t WHERE t.id = repo_token.task_id AND t.status = 'accepted' AND t.assignee_id = repo_token.agent_id
             AND t.has_linked_repository = 1 AND NOT EXISTS (SELECT 1 FROM task_no_code n WHERE n.task_id = t.id))
           OR NOT EXISTS (SELECT 1 FROM member m WHERE m.principal_id = repo_token.agent_id AND m.revoked_at IS NULL
             AND NOT (m.joined_via IS 'public' AND m.role = 'guest'))
           OR NOT EXISTS (SELECT 1 FROM provider_grant g WHERE g.id = repo_token.grant_id AND g.principal_id = repo_token.agent_id
             AND g.action = 'push' AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?1)
             AND g.provider_repo_id = repo_token.provider_repo_id
             AND EXISTS (SELECT 1 FROM workspace WHERE status = 'active')
             AND (g.delegated_by = (SELECT owner_person_id FROM workspace WHERE owner_left_at IS NULL)
               OR EXISTS (SELECT 1 FROM member a WHERE a.principal_id = g.delegated_by AND a.kind = 'person'
                 AND a.role IN ('owner', 'admin') AND a.revoked_at IS NULL)))
           OR NOT EXISTS (SELECT 1 FROM repo_link l WHERE l.provider_repo_id = repo_token.provider_repo_id AND l.status = 'ready'))",
        vec![now.into()],
    )
}

/// How long a revoked or expired repository grant is kept after it ended (the M5 security review's F13): long enough
/// for anyone looking into a token or a merge from the time to find the row, and short enough that grant and take-back
/// cycles can't grow the room without limit. The audit record and the events of each grant and take-back are kept
/// whatever happens here. Proposed.
pub const ENDED_GRANT_KEPT_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// At most this many ended grants are dropped in one pass, so a room with a long backlog clears it over a few alarms.
pub const GRANTS_PRUNED_PER_PASS: i64 = 200;

/// Drops repository grants that were revoked, or expired, more than [`ENDED_GRANT_KEPT_MS`] ago and that no token
/// row still names. A live grant is never touched, and neither is any audit or event row. Runs in the caller's
/// transaction.
pub fn prune_ended_grants(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM provider_grant WHERE id IN (SELECT g.id FROM provider_grant g
           WHERE COALESCE(g.revoked_at, CASE WHEN g.expires_at <= ?1 THEN g.expires_at END) <= ?1 - ?2
             AND NOT EXISTS (SELECT 1 FROM repo_token t WHERE t.grant_id = g.id)
           ORDER BY g.created_at LIMIT ?3)",
        vec![now.into(), ENDED_GRANT_KEPT_MS.into(), GRANTS_PRUNED_PER_PASS.into()],
    )
}
