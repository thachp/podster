/**
 * Our own answer for one record with its own `version` (an idea, a decision, a cycle), held until the page's read catches up.
 *
 * A command on such a record answers the record as our change left it, at the version after it. The page's copy stays behind
 * until `router.refresh` lands, so a second change sent from it before then would carry the old version and be refused as
 * stale although nobody else changed anything (issue 1380, the pattern of PR 1382). So a form shows, and sends the version of,
 * that answer until the read reaches it. Someone else's change still moves the server past what we hold, so it's still refused
 * as a conflict: nothing here guesses or counts a version up, it only keeps what the server said.
 */
export type Versioned = { id: string; version: number };

/**
 * Only ever forward: a new answer replaces the one held unless that one is for the same record at the same or a later version,
 * so an answer that arrives late never moves a form back.
 */
export const forwardRecord = <T extends Versioned>(shown: T | null, next: T | null): T | null => (next === null || (shown !== null && shown.id === next.id && shown.version >= next.version) ? shown : next);

/** What a form shows and sends: the page's read, or our own answer for the same record that the read hasn't caught up with. */
export const newerRecord = <T extends Versioned>(read: T, answered: T | null | undefined): T => (answered && answered.id === read.id && answered.version > read.version ? answered : read);

/** Whether a command's answer looks like a record: an object with a string `id` and a numeric `version`. */
export const isVersioned = (data: unknown): data is Versioned => data !== null && typeof data === "object" && typeof (data as { id?: unknown }).id === "string" && typeof (data as { version?: unknown }).version === "number";
