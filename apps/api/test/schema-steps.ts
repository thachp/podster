// Rewinding a room's schema by the step a test means.
//
// A room's `schema_version` is the number of `MIGRATIONS` steps (apps/api/src/store.rs) it has run: step K's SQL is the
// K-th entry, and a room that has run it holds K or more. A test that shows a step runs (or runs again safely) puts the
// room back to just before that step with `rewindTo(sql, K)`, and the room's next request runs step K and every step after
// it. Counting back from the newest step instead (`version = version - 31`) meant every step appended to MIGRATIONS had
// to bump such lines across the specs; e2e/test-timing-check.mjs's relative-rewind rule refuses that form.
//
// The newest step isn't named here. A test that expects a room back at the newest step reads the room's own version
// before it rewinds, since a migrated room holds MIGRATIONS' length, and compares with that.

/** A room's SQL storage, as `state.storage.sql` or an `inRoom` callback gives it. */
type Sql = { exec(query: string, ...bindings: unknown[]): { one(): Record<string, unknown> } };

/** The room's schema version: the number of steps it has run. */
export const schemaVersionOf = (sql: Sql): number => sql.exec("SELECT version FROM schema_version").one().version as number;

/**
 * Puts the room back to just before step `step`, so its next request runs that step and every one after it. It only
 * moves back: a step the room hasn't run yet is a mistake in the test, and throws.
 */
export function rewindTo(sql: Sql, step: number): void {
  const current = schemaVersionOf(sql);
  if (!Number.isInteger(step) || step < 1 || step > current) throw new Error(`rewindTo: step ${step} isn't one this room has run (it is at ${current})`);
  sql.exec("UPDATE schema_version SET version = ?", step - 1);
}

/**
 * Marks the newest step pending, whichever it is, for a test about a migration that fails (with the `fail_migration`
 * failpoint) and not about any step: its SQL is never run. `releaseNewestStep` marks it done again without running it.
 */
export function holdNewestStep(sql: Sql): void {
  sql.exec("UPDATE schema_version SET version = ?", schemaVersionOf(sql) - 1);
}

/** Marks the step `holdNewestStep` held as done, without running it, as a fixed release whose migration succeeded would. */
export function releaseNewestStep(sql: Sql): void {
  sql.exec("UPDATE schema_version SET version = ?", schemaVersionOf(sql) + 1);
}
