-- Deleting an organization (decision 278). `status` is 'active', 'deleted' (restorable by an operator for 7 days) or
-- 'erased' (its name and details gone, an ID-only tombstone kept). `deleted_at` is when the directory cut its access.
ALTER TABLE organization ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE organization ADD COLUMN deleted_at INTEGER;
-- The delete's lock and recovery handle, one row an organization, taken first, in the statement that checks who may.
-- While it's held, promotions, invitations, joining and removals refuse `organization_deleting` in their own statements.
-- `state` is 'pending' (the API hasn't answered for sure), 'sweeping' (access cut, agents and departures being finished)
-- or 'done'. A restore removes it. IDs only.
CREATE TABLE org_deletion (org_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX org_deletion_state ON org_deletion (state, updated_at);
