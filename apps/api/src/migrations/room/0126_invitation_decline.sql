-- Step 126 (issue 887; PR 1158's security review): which organization declined an invitation, one row an invitation,
-- written in the same transaction that marks it `declined` (`Workspace::decline_invitation`). A retry of the decline is
-- answered 200 only for that organization; any other gets `invitation_not_found`, as for an invitation that has ended, so
-- an invitation for any organization that one organization declined can't later read as declined by another. An
-- organization ID only, never the person. Read by nothing else: the room's lists and audit still name no one who declined
-- (ruling 64). A new table, so the step runs again safely; forward-only: an invitation declined before this step has no
-- row, and its retry is refused like any other organization's. The room's erasure empties it.
CREATE TABLE IF NOT EXISTS invitation_decline (invitation_id TEXT PRIMARY KEY REFERENCES invitation (id),
  org_id TEXT NOT NULL CHECK (length(org_id) BETWEEN 1 AND 128)) WITHOUT ROWID;
