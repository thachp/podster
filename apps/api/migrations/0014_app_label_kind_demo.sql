-- A Demo's labels (issue 979, docs/spec/DESIGN-DEMO.md sections 6 and 9.1, slice G2): `app_label_kind` admits a third
-- kind, `demo`, for the labels of a room's Demo revisions and its main Demo host, drawn from the one never-reused space
-- `app_label_index` holds. As before, a label with no row here is `production`, a row is written once and never changed,
-- and the table only routes: it never authorizes and never decides what is served, and a host's kind comes from its serve
-- entry, never from this table or the host's name. SQLite can't change a column's check in place, so the table is rebuilt
-- with every row it held, under the same name and shape. Nothing writes a `demo` row until slice G4. Forward-only.
CREATE TABLE app_label_kind_next (
  label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  kind TEXT NOT NULL CHECK (kind IN ('production', 'preview', 'demo'))
) WITHOUT ROWID;
INSERT INTO app_label_kind_next (label, kind) SELECT label, kind FROM app_label_kind;
DROP TABLE app_label_kind;
ALTER TABLE app_label_kind_next RENAME TO app_label_kind;
