/**
 * A room's Runner rules on this machine (issue 1046; RUNNER-POLICY.md decisions 4 to 9; the architect's ruling 89): what
 * Runner stored of each room's rules, read from Podster's `get_runner_rules`, and what it owes Podster in reply through
 * `confirm_runner_rules`. Pure: the lifecycle (`lifecycle.ts`) reads, stores and sends, and `policy.ts` applies the rules.
 *
 * - **Rules only narrow.** The policy takes the stricter of the stored rules and the machine's `policy.json`, which is
 *   never rewritten. So a stale, replayed or forged answer can at worst narrow or stop runs here, never widen them.
 * - **Forward only.** Runner keeps the highest revision it took per room. A lower one is ignored (`rules_stale`) and never
 *   confirmed; the same revision with other content is `rules_invalid`, and the room can't be used until a higher one comes.
 * - **Fail closed.** A schema or field this Runner doesn't know is `runner_update_needed`, and an answer that fails Runner's
 *   own check `rules_invalid`: the room is unusable on this machine (no run starts, an active one stops at its next
 *   check-in) until a revision it can apply comes, and Podster is told `not_applied` with the code. An answer that can't be
 *   tied to a revision (another room, a revision below the one Podster named, not an answer at all) is a failed read, and
 *   only leaves the task waiting.
 * - **Confirmation.** `applied` is owed once a revision is stored, and sent only when every active run in the room has
 *   passed a check-in under it, or been stopped; with it goes the effective summary ruling 89 (1) allows: attended or not,
 *   shell or not, outputs held or not, the run limit in minutes, and the **number** of allowed sites, never their names.
 *   Each confirmation is sent with a key stored before it's first sent, retried with it, and a newer one replaces it.
 * - **The confirmed repository** (decision 7 as the architect ruled it on 2026-12-14, ruling 103). An applied confirmation
 *   also says which repository the machine's owner last confirmed at the terminal for the room: GitHub's numeric ID from
 *   `policy.json`'s `rooms[].repository`, never its name, or null for none, so the agent's controller sees "Changed.
 *   Confirm it in your terminal" when the room links another. When that local repository changes after Podster took an
 *   applied confirmation, an applied one is owed again for the same revision, with a new key (`owedForRepository`).
 *
 * Nothing here logs. The record holds revisions, codes, a hash and the rules, which are Podster's room settings, never a
 * task's words.
 */
import { isPolicyId, MAX_RULE_MINUTES, parseRoomRules, ROOM_RULES_KEYS, type RoomPolicy, type RoomRules } from "./policy.js";
import { sha256Hex } from "./prompt.js";

/** The two capabilities a pairing needs to read and confirm room rules; pairings made before they were listed hold neither. */
export const ROOM_RULES_CAPABILITIES = ["get_runner_rules", "confirm_runner_rules"] as const;
/** The rules' schema this Runner knows. */
export const RULES_SCHEMA = 1;
/** Why Runner couldn't apply a revision, as Podster takes it. */
export type RulesFailCode = "runner_update_needed" | "rules_invalid";
/** Rooms a record keeps, at most: past this, those least recently changed go first. */
export const ROOM_RULES_KEPT = 500;

/**
 * A confirmation owed to Podster: its revision, outcome and code, and the key stored before it's first sent. An applied
 * one also stores its effective summary before it's first sent (`null` when the local policy couldn't give one; absent
 * until then), so a retry under the same key always sends the same body.
 */
export type OwedConfirmation = {
  revision: number;
  outcome: "applied" | "not_applied";
  code: RulesFailCode | null;
  key: string;
  summary?: RulesSummary | null;
  /**
   * With an applied one's summary, stored with it before it's first sent (ruling 103): the room's repository in the local
   * policy, as its ID alone, or null for none. Absent when the summary is null or absent, or for one owed before Runner
   * reported repositories: then the confirmation doesn't carry one, so a retry sends the same body.
   */
  repository?: ConfirmedRepository | null;
};

/** What an applied confirmation reports of the repository the machine's owner confirmed (ruling 103): its ID alone. */
export type ConfirmedRepository = { provider_repo_id: number };

/** One room's record. Revisions only move forward. */
export type RoomRulesRecord = {
  workspace_id: string;
  /** The highest revision taken, with its rules and the SHA-256 of their canonical form; null before any. */
  stored: { revision: number; rules: RoomRules; hash: string } | null;
  /** The highest revision Runner couldn't apply, and why; null when none is above `stored`. */
  failed: { revision: number; code: RulesFailCode } | null;
  /** The highest revision Podster took a confirmation for; 0 for none. */
  confirmed: number;
  /** A confirmation owed, or null. */
  owed: OwedConfirmation | null;
  /**
   * The repository ID Podster last took with an applied confirmation that reported one (ruling 103), null for one that
   * reported none; absent when no confirmation Podster took reported it (before this Runner, or since a new pairing).
   */
  confirmed_repo?: number | null;
  updated_at: number;
};

/** What a `get_runner_rules` answer says, read strictly for the room asked about. */
export type RulesAnswer =
  | { kind: "rules"; revision: number; rules: RoomRules; hash: string }
  | { kind: "none" }
  | { kind: "failed"; revision: number; code: RulesFailCode }
  | { kind: "unreadable" };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
/** The answer's keys this Runner knows: `policy_version` and `can` go only to people who may change the rules. */
const ANSWER_KEYS = ["workspace_id", "revision", "schema", "rules", "policy_version", "can"];

/** The canonical text of a set of rules, keys in schema order, so equal rules always hash alike. */
export function rulesText(rules: RoomRules): string {
  return JSON.stringify(ROOM_RULES_KEYS.map((k) => [k, rules[k]]));
}

/**
 * Reads a `get_runner_rules` answer for `workspace`. Another room, no answer, or no whole revision is `unreadable`.
 * Revision 0 is `none`. A schema or a key this Runner doesn't know is `runner_update_needed`; rules that fail the check
 * are `rules_invalid`. Nothing in the answer is read but these fields.
 */
export async function readRulesAnswer(answer: unknown, workspace: string): Promise<RulesAnswer> {
  try {
    if (!isObj(answer) || answer.workspace_id !== workspace || !isCount(answer.revision)) return { kind: "unreadable" };
    const revision = answer.revision;
    if (revision === 0) return { kind: "none" };
    const failed = (code: RulesFailCode): RulesAnswer => ({ kind: "failed", revision, code });
    if (Object.keys(answer).some((k) => !ANSWER_KEYS.includes(k)) || answer.schema !== RULES_SCHEMA) return failed("runner_update_needed");
    const raw = answer.rules;
    if (isObj(raw) && Object.keys(raw).some((k) => !(ROOM_RULES_KEYS as readonly string[]).includes(k))) return failed("runner_update_needed");
    const rules = parseRoomRules(raw);
    if (rules === null) return failed("rules_invalid");
    return { kind: "rules", revision, rules, hash: await sha256Hex(new TextEncoder().encode(rulesText(rules))) };
  } catch {
    return { kind: "unreadable" };
  }
}

export const emptyRoomRules = (workspace_id: string, now: number): RoomRulesRecord => ({ workspace_id, stored: null, failed: null, confirmed: 0, owed: null, updated_at: now });

/** The highest revision a record knows of, stored or failed. */
export const knownRevision = (r: RoomRulesRecord | undefined) => Math.max(r?.stored?.revision ?? 0, r?.failed?.revision ?? 0);

/** Why a room's record leaves it unusable here: the code of a failed revision no stored one has passed, or null. */
export function unusable(r: RoomRulesRecord | undefined): RulesFailCode | null {
  return r?.failed && r.failed.revision >= (r.stored?.revision ?? 0) ? r.failed.code : null;
}

/**
 * The record after an answer, and what happened: `taken` (a newer revision stored, or a newer failure recorded, with its
 * confirmation owed), `same` (the revision already held, unchanged), `stale` (lower than one already taken: ignored, never
 * confirmed). `newId` gives an owed confirmation's key. An unreadable or `none` answer changes nothing.
 */
export function applyAnswer(record: RoomRulesRecord, answer: RulesAnswer, now: number, newId: () => string): { record: RoomRulesRecord; result: "taken" | "same" | "stale" | "ignored" } {
  if (answer.kind === "unreadable" || answer.kind === "none") return { record, result: "ignored" };
  const known = knownRevision(record);
  if (answer.revision < known) return { record, result: "stale" };
  const owe = (outcome: OwedConfirmation["outcome"], code: RulesFailCode | null): OwedConfirmation | null => (answer.revision > record.confirmed ? { revision: answer.revision, outcome, code, key: newId() } : record.owed);
  if (answer.kind === "failed") {
    if (record.failed?.revision === answer.revision) return { record, result: "same" };
    return { record: { ...record, failed: { revision: answer.revision, code: answer.code }, owed: owe("not_applied", answer.code), updated_at: now }, result: "taken" };
  }
  if (record.stored?.revision === answer.revision) {
    if (record.stored.hash === answer.hash) return { record, result: "same" };
    // The same revision with other content: never taken, and the room can't be used until a higher one comes.
    if (record.failed?.revision === answer.revision) return { record, result: "same" };
    return { record: { ...record, failed: { revision: answer.revision, code: "rules_invalid" }, owed: owe("not_applied", "rules_invalid"), updated_at: now }, result: "taken" };
  }
  // A revision a failure already holds stays failed: a second answer for it with other content is the same mismatch.
  if (record.failed?.revision === answer.revision) return { record, result: "same" };
  return { record: { ...record, stored: { revision: answer.revision, rules: answer.rules, hash: answer.hash }, failed: null, owed: owe("applied", null), updated_at: now }, result: "taken" };
}

/**
 * Each room's rules kept, with nothing confirmed and nothing owed: what a new pairing on this home starts from (`forget`,
 * or another agent's record found at open), so it confirms the revisions it holds as itself (`owedFor`).
 */
export function forPairing(rooms: Record<string, RoomRulesRecord>): Record<string, RoomRulesRecord> {
  return Object.fromEntries(Object.entries(rooms).map(([k, { confirmed_repo: _, ...r }]) => [k, { ...r, confirmed: 0, owed: null }]));
}

/**
 * A confirmation to owe for the highest revision a record holds that Podster hasn't taken one for, when none is owed:
 * `not_applied` for a revision the room can't be used at, else `applied`. Null when nothing is to be owed.
 */
export function owedFor(record: RoomRulesRecord, newId: () => string): OwedConfirmation | null {
  if (record.owed) return null;
  const failed = unusable(record);
  const revision = knownRevision(record);
  if (revision < 1 || revision <= record.confirmed) return null;
  return failed ? { revision, outcome: "not_applied", code: failed, key: newId() } : { revision, outcome: "applied", code: null, key: newId() };
}

/**
 * The record after Podster took a confirmation: `confirmed` moves forward, and the owed one goes if it was this one. An
 * applied one that reported a repository (`repository` not undefined) records it as the one Podster holds now.
 */
export function confirmedAt(record: RoomRulesRecord, revision: number, now: number, repository?: ConfirmedRepository | null): RoomRulesRecord {
  const taken = { ...record, confirmed: Math.max(record.confirmed, revision), owed: record.owed && record.owed.revision <= revision ? null : record.owed, updated_at: now };
  return repository === undefined ? taken : { ...taken, confirmed_repo: repository === null ? null : repository.provider_repo_id };
}

/**
 * An applied confirmation to owe again for the revision Podster already took one for, when the room's repository in the
 * local policy (`local`: its ID, or null for none) isn't the one Podster holds (ruling 103): the machine's owner confirmed
 * a new one at the terminal, or the record predates the report. Null when the revision isn't applied here, something is
 * owed already, or nothing changed. Podster takes an applied for the same revision again and replaces what it holds.
 */
export function owedForRepository(record: RoomRulesRecord, local: number | null, newId: () => string): OwedConfirmation | null {
  if (!mayReportRepository(record) || record.confirmed_repo === local) return null;
  return { revision: knownRevision(record), outcome: "applied", code: null, key: newId() };
}

/** Whether a room's record could owe a repository report: its highest revision applied and taken, nothing owed. */
export function mayReportRepository(record: RoomRulesRecord): boolean {
  const stored = record.stored;
  return !record.owed && stored !== null && unusable(record) === null && knownRevision(record) === stored.revision && record.confirmed >= stored.revision;
}

/** A repository ID as Podster takes it: a whole number from 1 to 2^53 - 1. */
const isRepoId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
function isConfirmedRepository(v: unknown): v is ConfirmedRepository {
  return isObj(v) && Object.keys(v).length === 1 && isRepoId(v.provider_repo_id);
}

/** The effective summary ruling 89 (1) lets Runner report with an applied confirmation: counts and flags, never a host. */
export type RulesSummary = { attended: boolean; shell: boolean; outputs_held: boolean; run_limit_minutes: number; allowed_sites: number };
export function summaryOf(room: RoomPolicy, runTimeMs: number, trusted: boolean): RulesSummary {
  return {
    attended: room.mode !== "unattended" || !trusted,
    shell: room.tools.includes("shell"),
    outputs_held: room.outputs !== "share",
    run_limit_minutes: Math.min(Math.max(Math.ceil(runTimeMs / 60_000), 1), MAX_RULE_MINUTES),
    allowed_sites: room.network.length,
  };
}

/**
 * What a room's rules took away here, as fixed codes and counts, for the owner's terminal (decision 7): never a host's
 * name. Empty when nothing narrowed.
 */
export function narrowedBy(local: RoomPolicy, localRunTimeMs: number, room: RoomPolicy, runTimeMs: number): string[] {
  const out: string[] = [];
  if (local.mode === "unattended" && room.mode !== "unattended") out.push("approval required");
  if (local.tools.includes("shell") && !room.tools.includes("shell")) out.push("shell off");
  const tools = local.tools.filter((t) => t !== "shell" && !room.tools.includes(t)).length;
  if (tools > 0) out.push(`${tools} tool${tools === 1 ? "" : "s"} removed`);
  const sites = local.network.length - room.network.length;
  if (sites > 0) out.push(`${sites} site${sites === 1 ? "" : "s"} removed`);
  if (local.outputs === "share" && room.outputs !== "share") out.push("outputs held for review");
  if (runTimeMs < localRunTimeMs) out.push(`run limit ${Math.ceil(runTimeMs / 60_000)} min`);
  return out;
}

/** A stored record's rooms, checked whole (`runs.ts`'s `checkRuns`): the field that's wrong, or null. */
export function checkRoomRules(v: unknown): string | null {
  if (!isObj(v)) return "room_rules";
  for (const [key, r] of Object.entries(v)) {
    const at = `room_rules[${JSON.stringify(key.slice(0, 80))}]`;
    if (!isObj(r) || r.workspace_id !== key || !isPolicyId(key)) return at;
    if (!isCount(r.confirmed) || !isCount(r.updated_at)) return `${at}.numbers`;
    if (!(r.confirmed_repo === undefined || r.confirmed_repo === null || isRepoId(r.confirmed_repo))) return `${at}.confirmed_repo`;
    const s = r.stored;
    if (s !== null && (!isObj(s) || !isCount(s.revision) || s.revision < 1 || typeof s.hash !== "string" || !/^[0-9a-f]{64}$/.test(s.hash) || parseRoomRules(s.rules) === null)) return `${at}.stored`;
    const f = r.failed;
    if (f !== null && (!isObj(f) || !isCount(f.revision) || f.revision < 1 || (f.code !== "runner_update_needed" && f.code !== "rules_invalid"))) return `${at}.failed`;
    const o = r.owed;
    if (o !== null && (!isObj(o) || !isCount(o.revision) || o.revision < 1 || (o.outcome !== "applied" && o.outcome !== "not_applied") || typeof o.key !== "string" || o.key.length < 1 || o.key.length > 128 || (o.outcome === "applied" ? o.code !== null : o.code !== "runner_update_needed" && o.code !== "rules_invalid") || !(o.summary === undefined || o.summary === null || (o.outcome === "applied" && isSummary(o.summary))) || !(o.repository === undefined || (isObj(o.summary) && (o.repository === null || isConfirmedRepository(o.repository)))))) return `${at}.owed`;
  }
  return null;
}

function isSummary(v: unknown): v is RulesSummary {
  if (!isObj(v)) return false;
  const keys = ["attended", "shell", "outputs_held", "run_limit_minutes", "allowed_sites"];
  if (Object.keys(v).length !== keys.length || !keys.every((k) => Object.hasOwn(v, k))) return false;
  return typeof v.attended === "boolean" && typeof v.shell === "boolean" && typeof v.outputs_held === "boolean" && isCount(v.run_limit_minutes) && v.run_limit_minutes >= 1 && v.run_limit_minutes <= MAX_RULE_MINUTES && isCount(v.allowed_sites) && v.allowed_sites <= 50;
}

/** Bounded: those least recently changed go first. */
export function boundedRules(rooms: Record<string, RoomRulesRecord>): Record<string, RoomRulesRecord> {
  const entries = Object.entries(rooms);
  if (entries.length <= ROOM_RULES_KEPT) return rooms;
  entries.sort(([, a], [, b]) => b.updated_at - a.updated_at);
  return Object.fromEntries(entries.slice(0, ROOM_RULES_KEPT));
}

