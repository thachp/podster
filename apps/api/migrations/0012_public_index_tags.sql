-- Explore's tags (issue 838, the architect's ruling 10 of 2026-12-02): a listed room's tags, as a JSON array of the strings its
-- room keeps, in their order. A read model, as every key here is: Explore filters and suggests from it, and each result is
-- still confirmed by its room. The room writes them only while its row is `listed` (public, published, not suspended,
-- deleted or archived) and an empty array for any other row, so a private or unlisted room's tags never reach it. A row
-- written before this column has none until its room writes it again, which the room's periodic check does, since its
-- copy of the row no longer matches. Forward-only: a new nullable column.
ALTER TABLE public_workroom_index ADD COLUMN tags TEXT;
