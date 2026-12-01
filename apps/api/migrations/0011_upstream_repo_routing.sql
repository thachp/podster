-- Which room a person's own GitHub repository is linked to, so the upstream App's webhook deliveries can be routed there
-- (docs/spec/EXISTING-REPO.md, section 9; issue 741, slice E3). `repo_room_index` already routes by the room's copy; its
-- row gains the upstream repository's ID and its installation's, both null for a managed repository and for every row
-- written before this migration. IDs only. A read model: it never authorizes. The room checks both IDs against its own
-- link before it keeps anything, so a wrong or stale row here can only send a delivery to a room that drops it. An
-- installation event names many repositories, so each column is indexed on its own. Nothing writes these columns yet.
ALTER TABLE repo_room_index ADD COLUMN upstream_repo_id INTEGER;
ALTER TABLE repo_room_index ADD COLUMN upstream_installation_id INTEGER;
CREATE INDEX repo_room_index_upstream_repo ON repo_room_index (upstream_repo_id) WHERE upstream_repo_id IS NOT NULL;
CREATE INDEX repo_room_index_upstream_installation ON repo_room_index (upstream_installation_id) WHERE upstream_installation_id IS NOT NULL;
