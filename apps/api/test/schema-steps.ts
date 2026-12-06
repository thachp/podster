import { env } from "cloudflare:test";

// Rewinding a room's schema by the step a test means.
//
// A room's `schema_version` is the number of migration steps it has run (`LEGACY_MIGRATIONS` in apps/api/src/store.rs,
// then the files in apps/api/src/migrations/room): step K's SQL is the K-th, and a room that has run it holds K or more. A test that shows a step runs (or runs again safely) puts the
// room back to just before that step with `rewindTo(sql, K)`, and the room's next request runs step K and every step after
// it. Counting back from the newest step instead (`version = version - 31`) meant every step added had
// to bump such lines across the specs; e2e/test-timing-check.mjs's relative-rewind rule refuses that form.
//
// Steps 1 to 116 are `LEGACY_MIGRATIONS` and never move, so a spec may name one by its number. Steps from 117 on are files
// in apps/api/src/migrations/room, `NNNN_slug.sql`; a spec cites one as `step("slug")`, which vitest.config.ts maps to its
// number, so a step renumbered before it merges needs no edit to the specs that cite it.
//
// The newest step isn't named here. A test that expects a room back at the newest step reads the room's own version
// before it rewinds, since a migrated room holds the number of steps, and compares with that.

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

/** The number of the room migration file `NNNN_<slug>.sql` (steps 117 on). It throws for a slug no file has. */
export function step(slug: string): number {
  const steps = JSON.parse((env as unknown as { TEST_ROOM_STEPS: string }).TEST_ROOM_STEPS) as Record<string, { step: number }>;
  const found = steps[slug];
  if (!found) throw new Error(`step: no room migration file is named NNNN_${slug}.sql`);
  return found.step;
}
