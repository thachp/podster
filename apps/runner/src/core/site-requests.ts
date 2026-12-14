/**
 * Site requests (issue 1046; RUNNER-POLICY.md section 12; the architect's ruling 101). When a task's egress proxy refuses
 * a host as `host_not_listed`, Runner may ask the agent's controllers, on Podster's Today, to add that site on this
 * machine. Only the machine's owner adds one, at the terminal, with `podster config network`; Podster has no Allow.
 * Pure: the lifecycle files and records, `config-network-command.ts` asks the owner and writes.
 *
 * - **What triggers one.** Only the proxy's own refusal, read back when the run's container is removed: no tool for the
 *   model, and no task text, message or output is ever read for a host. The run itself carries on without the site.
 * - **When Runner files nothing** (`planSiteRequests`): a host `isHost` doesn't take; a host the machine already allows
 *   for the room (then only the room's rules forbid it, which the machine's owner can't change, or it was allowed after
 *   the run started); a host left out in the room in the last 30 days (here, or on the web); one already asked about for
 *   the task; past 3 hosts a run or 10 requests a room in a rolling day. No agent text is ever sent: the room, task, run,
 *   host and `room_lists` only.
 * - **`room_lists`** is worked out here from the room's rules as Runner stored them, never by Podster: `listed`,
 *   `not_listed`, or `no_limit` when the room has no list. It changes only the card's wording: every evaluation filters
 *   by the room's list anyway.
 * - **Two records, two writers.** The requests Runner filed live in its run record (`runs.json`, written only by `run`).
 *   The owner's answers live in `site-answers.json`, written only by `config network`, which `run` reads afresh on every
 *   evaluation, as it reads `trust.json`. So the two processes never write one file.
 * - **Allow for this task** (`added_once`) is an answer bound to an open request Runner still holds: the run record drops
 *   a task's requests when the task leaves the machine (submitted, given up, found canceled or taken back) or after 30
 *   days, and the grant goes with them. A request Podster declined is kept its 30 days, only to suppress asking again. It reaches the task's next run only: a check-in counts only answers given before
 *   the run's decision was issued, so a running run is never widened (ruling 49). The room's list still filters it.
 * - **Allow in this room** (`added`) adds exactly that host to that room's `rooms[].network` in `policy.json`
 *   (`applyNetworkAllow`), and nothing else: every other room and field is checked unchanged after the edit.
 *
 * Logs carry IDs and codes, never a host.
 */
import { isHost, isPolicyId, MAX_HOSTS, parsePolicyConfig, type RoomPolicy, type RoomRules } from "./policy.js";

/** The capability Runner files a request with. Only this module and the capability list name it. */
export const SITE_REQUEST_CAPABILITY = "request_runner_site";
/**
 * The capability Runner closes its own request with, once the machine's owner answered at the terminal (RUNNER-POLICY.md
 * 12.2, step 5). `config network` calls it before it applies any answer (the architect's ruling 2026-12-13). Only this
 * module and the capability list name it.
 */
export const SITE_CLOSE_CAPABILITY = "close_runner_site_request";
/** Both site request capabilities: a deployment with RUNNER_SITE_REQUESTS off lists neither. */
export const SITE_CAPABILITIES = [SITE_REQUEST_CAPABILITY, SITE_CLOSE_CAPABILITY] as const;
/** The owner's answers, in Runner's home. Written only by `config network`. */
export const SITE_ANSWERS_FILE = "site-answers.json";

const DAY_MS = 24 * 60 * 60 * 1000;
/** RUNNER-POLICY.md 12.5. **Proposed** figures, as the design gives them. */
export const SITE_LIMITS = Object.freeze({ per_run: 3, per_room_day: 10, left_out_ms: 30 * DAY_MS, expiry_ms: 7 * DAY_MS, kept_ms: 30 * DAY_MS, max_requests: 500, max_answers: 1_000 });

export type RoomLists = "listed" | "not_listed" | "no_limit";
export const ROOM_LISTS: readonly RoomLists[] = ["listed", "not_listed", "no_limit"];
/**
 * `filing`: stored with its key before it's first sent. `open`: Podster took it. `declined`: Podster refused it as left out
 * in the last 30 days (`site_request_declined`). `refused`: any other refusal. `unknown`: no answer after every try.
 */
export type SiteRequestState = "filing" | "open" | "declined" | "refused" | "unknown";
const STATES: readonly SiteRequestState[] = ["filing", "open", "declined", "refused", "unknown"];
export type SiteRequest = {
  /** The idempotency key, made and stored before the request is first sent; also what an answer names. */
  key: string;
  workspace_id: string;
  task_id: string;
  run_id: string;
  host: string;
  room_lists: RoomLists;
  state: SiteRequestState;
  /** Podster's `srq_…` ID once it took the request; else null. */
  request_id: string | null;
  filed_at: number;
  expires_at: number;
};

export type SiteOutcome = "added_once" | "added" | "left_out";
const OUTCOMES: readonly SiteOutcome[] = ["added_once", "added", "left_out"];
export type SiteAnswer = { key: string; workspace_id: string; task_id: string; host: string; outcome: SiteOutcome; at: number };
export type SiteAnswers = { version: 1; answers: SiteAnswer[] };
export const emptyAnswers = (): SiteAnswers => ({ version: 1, answers: [] });

/** Why Runner filed nothing for a host. Logged as the code, with IDs; never the host. */
export type SkipCode = "host_invalid" | "room_forbids" | "allowed_since" | "left_out" | "already_asked" | "run_limit" | "room_day_limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A run ID Podster takes: a lower-case UUID, as `crypto.randomUUID()` makes. */
export const isRunId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const KEY = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_ID = /^srq_[0-9a-f]{32}$/;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** What the room's stored rules say of a host: the card's wording only. No list at all is `no_limit`. */
export function roomListsOf(host: string, rules: RoomRules | null): RoomLists {
  if (rules === null || rules.network === null) return "no_limit";
  return rules.network.includes(host) ? "listed" : "not_listed";
}

export type PlanInput = {
  /** The hosts the proxy refused as `host_not_listed` in this run. */
  hosts: readonly string[];
  workspace_id: string;
  task_id: string;
  run_id: string;
  /** The room's `rooms[].network` in `policy.json` as it reads now. */
  local: readonly string[];
  /** The hosts allowed for this task only, as they stand now. */
  granted: readonly string[];
  /** The room's rules as Runner stored them; null for none. */
  rules: RoomRules | null;
  requests: readonly SiteRequest[];
  answers: readonly SiteAnswer[];
  now: number;
};

/** Which refused hosts to file, with `room_lists`, and why each other one is skipped. Sorted, each host once. */
export function planSiteRequests(input: PlanInput): { file: { host: string; room_lists: RoomLists }[]; skipped: SkipCode[] } {
  const file: { host: string; room_lists: RoomLists }[] = [];
  const skipped: SkipCode[] = [];
  const inRoom = (r: { workspace_id: string }) => r.workspace_id === input.workspace_id;
  const since = input.now - SITE_LIMITS.left_out_ms;
  let thisRun = input.requests.filter((r) => r.run_id === input.run_id).length;
  let today = input.requests.filter((r) => inRoom(r) && r.filed_at > input.now - DAY_MS).length;
  for (const host of [...new Set(input.hosts)].sort()) {
    if (!isHost(host)) {
      skipped.push("host_invalid");
      continue;
    }
    if (input.local.includes(host) || input.granted.includes(host)) {
      // Allowed here already: the room's list leaves it out, which the machine's owner can't change (decision 15), or it
      // was allowed after this run started.
      skipped.push(input.rules?.network && !input.rules.network.includes(host) ? "room_forbids" : "allowed_since");
      continue;
    }
    const leftOut =
      input.answers.some((a) => inRoom(a) && a.host === host && a.outcome === "left_out" && a.at > since) ||
      input.requests.some((r) => inRoom(r) && r.host === host && r.state === "declined" && r.filed_at > since);
    if (leftOut) {
      skipped.push("left_out");
      continue;
    }
    if (input.requests.some((r) => inRoom(r) && r.task_id === input.task_id && r.host === host)) {
      skipped.push("already_asked");
      continue;
    }
    if (thisRun >= SITE_LIMITS.per_run) {
      skipped.push("run_limit");
      continue;
    }
    if (today >= SITE_LIMITS.per_room_day) {
      skipped.push("room_day_limit");
      continue;
    }
    thisRun += 1;
    today += 1;
    file.push({ host, room_lists: roomListsOf(host, input.rules) });
  }
  return { file, skipped };
}

/**
 * The hosts the machine's owner allowed for this task only: `added_once` answers naming a request Runner still holds for
 * the task, with the same room and host. With `before`, only answers given at or before it (a check-in: the run's own
 * decision time), so a running run is never widened.
 */
export function grantedHosts(requests: readonly SiteRequest[], answers: readonly SiteAnswer[], workspace_id: string, task_id: string, before?: number): string[] {
  // Only a request the owner could answer: Podster took it, or may have.
  const held = new Map(requests.filter((r) => r.workspace_id === workspace_id && r.task_id === task_id && (r.state === "open" || r.state === "unknown")).map((r) => [r.key, r]));
  const hosts = answers.filter((a) => {
    const r = held.get(a.key);
    return a.outcome === "added_once" && a.workspace_id === workspace_id && a.task_id === task_id && r !== undefined && r.host === a.host && (before === undefined || a.at <= before);
  });
  return [...new Set(hosts.map((a) => a.host))].filter(isHost).sort();
}

/** The room's local hosts with the task's grants after them, each once, at most `MAX_HOSTS` (the local ones first). */
export function withGrants(local: readonly string[], granted: readonly string[]): string[] {
  const all = [...local];
  for (const host of granted) if (!all.includes(host) && isHost(host)) all.push(host);
  return all.slice(0, MAX_HOSTS);
}

/**
 * The requests kept: filed in the last 30 days, and for a task Runner still holds, except one Podster declined, which is
 * kept for its 30 days whatever its task does, so Runner doesn't ask about that host in the room again. At most
 * `max_requests`, newest kept.
 */
export function pruneSiteRequests(requests: readonly SiteRequest[], held: (workspace_id: string, task_id: string) => boolean, now: number): SiteRequest[] {
  const kept = requests.filter((r) => (r.state === "declined" || held(r.workspace_id, r.task_id)) && r.filed_at > now - SITE_LIMITS.kept_ms);
  return kept.slice(Math.max(0, kept.length - SITE_LIMITS.max_requests));
}

/** The requests the machine's owner can still answer: Podster took them or may have, not expired, not answered here. */
export function openRequests(requests: readonly SiteRequest[], answers: readonly SiteAnswer[], now: number): SiteRequest[] {
  const answered = new Set(answers.map((a) => a.key));
  return requests.filter((r) => (r.state === "open" || r.state === "unknown") && r.expires_at > now && !answered.has(r.key));
}

/** The answers with one more, older than 30 days dropped, at most `max_answers`, newest kept. */
export function addAnswer(record: SiteAnswers, answer: SiteAnswer, now: number): SiteAnswers {
  const kept = [...record.answers.filter((a) => a.at > now - SITE_LIMITS.kept_ms && a.key !== answer.key), answer];
  return { version: 1, answers: kept.slice(Math.max(0, kept.length - SITE_LIMITS.max_answers)) };
}

function checkRequest(v: unknown): boolean {
  if (!isObj(v) || !keysAre(v, ["key", "workspace_id", "task_id", "run_id", "host", "room_lists", "state", "request_id", "filed_at", "expires_at"])) return false;
  return (
    typeof v.key === "string" && KEY.test(v.key) &&
    isPolicyId(v.workspace_id) && isPolicyId(v.task_id) && isRunId(v.run_id) && isHost(v.host) &&
    (ROOM_LISTS as readonly unknown[]).includes(v.room_lists) && (STATES as readonly unknown[]).includes(v.state) &&
    (v.request_id === null || (typeof v.request_id === "string" && REQUEST_ID.test(v.request_id))) &&
    isCount(v.filed_at) && isCount(v.expires_at)
  );
}

/** Checks the run record's `site_requests`: null when whole, else the field that's wrong. */
export function checkSiteRequests(v: unknown): string | null {
  if (!Array.isArray(v) || v.length > SITE_LIMITS.max_requests) return "site_requests";
  for (let i = 0; i < v.length; i++) if (!checkRequest(v[i])) return `site_requests[${i}]`;
  return null;
}

/** `site-answers.json` as read from disk, strictly: null for anything that isn't exactly its shape. Missing is none. */
export function parseSiteAnswers(v: unknown): SiteAnswers | null {
  if (v === null || v === undefined) return emptyAnswers();
  if (!isObj(v) || !keysAre(v, ["version", "answers"]) || v.version !== 1 || !Array.isArray(v.answers) || v.answers.length > SITE_LIMITS.max_answers) return null;
  for (const a of v.answers as unknown[]) {
    if (!isObj(a) || !keysAre(a, ["key", "workspace_id", "task_id", "host", "outcome", "at"])) return null;
    if (typeof a.key !== "string" || !KEY.test(a.key) || !isPolicyId(a.workspace_id) || !isPolicyId(a.task_id) || !isHost(a.host) || !(OUTCOMES as readonly unknown[]).includes(a.outcome) || !isCount(a.at)) return null;
  }
  return { version: 1, answers: (v.answers as SiteAnswer[]).map((a) => ({ ...a })) };
}

/** Every state Podster answers a request in. */
const SERVER_STATES = ["open", "added", "added_once", "left_out", "declined", "expired", "withdrawn"] as const;
export type ServerSiteState = (typeof SERVER_STATES)[number];

/**
 * What Podster's answer to a close means for the owner's answer (the architect's ruling 2026-12-13): `closed` only when it
 * names this request and the state is the outcome sent, whether this close closed it or an earlier one did; `declined`
 * when the controller left it out on the web first; `ended` for any other closed state (expired, withdrawn, another
 * answer); `unclear` for anything else, an answer Runner can't read included. Only `closed` lets Runner apply anything.
 */
export type CloseReading = { kind: "closed" } | { kind: "declined" } | { kind: "ended"; state: ServerSiteState } | { kind: "unclear" };

export function readCloseAnswer(request: SiteRequest, outcome: SiteOutcome, answer: unknown): CloseReading {
  if (!isObj(answer) || answer.request_id !== request.request_id || request.request_id === null) return { kind: "unclear" };
  const state = answer.state;
  if (!(SERVER_STATES as readonly unknown[]).includes(state)) return { kind: "unclear" };
  if (state === outcome) return { kind: "closed" };
  if (state === "declined") return { kind: "declined" };
  // Still open after a close can't be a close: never taken as one.
  if (state === "open") return { kind: "unclear" };
  return { kind: "ended", state: state as ServerSiteState };
}

/** Why `applyNetworkAllow` changed nothing. */
export type AllowProblem = "policy_invalid" | "room_missing" | "host_invalid" | "already_listed" | "too_many_hosts";

/**
 * `policy.json`'s text with exactly one host added to exactly one room's `rooms[].network`, and the policy's `revision`
 * raised by one. Everything else is the owner's text as parsed: the new policy is checked to load, and to differ from the
 * old one in that room's `network` and the revision only, with the old hosts kept in their order and the new one last.
 */
export function applyNetworkAllow(existing: string, room_id: string, host: string, runnerHome: string): { ok: true; text: string } | { ok: false; problem: AllowProblem } {
  if (!isHost(host)) return { ok: false, problem: "host_invalid" };
  let raw: unknown;
  try {
    raw = JSON.parse(existing);
  } catch {
    return { ok: false, problem: "policy_invalid" };
  }
  const before = parsePolicyConfig(raw, { runner_home: runnerHome });
  if (!before.ok || !isObj(raw) || !Array.isArray(raw.rooms)) return { ok: false, problem: "policy_invalid" };
  const index = before.value.rooms.findIndex((r) => r.room_id === room_id);
  if (index < 0 || !isObj(raw.rooms[index])) return { ok: false, problem: "room_missing" };
  const old = before.value.rooms[index].network;
  if (old.includes(host)) return { ok: false, problem: "already_listed" };
  if (old.length + 1 > MAX_HOSTS) return { ok: false, problem: "too_many_hosts" };
  const rooms = [...raw.rooms];
  rooms[index] = { ...(raw.rooms[index] as Record<string, unknown>), network: [...old, host] };
  const config = { ...raw, revision: before.value.revision + 1, rooms };
  const after = parsePolicyConfig(config, { runner_home: runnerHome });
  if (!after.ok) return { ok: false, problem: "policy_invalid" };
  // Only that room's hosts and the revision moved, and only by that one host.
  const sameRoom = (a: RoomPolicy, b: RoomPolicy) => JSON.stringify({ ...a, network: [] }) === JSON.stringify({ ...b, network: [] });
  const onlyThis =
    JSON.stringify({ ...after.value, revision: 0, rooms: [] }) === JSON.stringify({ ...before.value, revision: 0, rooms: [] }) &&
    after.value.revision === before.value.revision + 1 &&
    after.value.rooms.length === before.value.rooms.length &&
    after.value.rooms.every((r, i) => (i === index ? sameRoom(r, before.value.rooms[i]) && JSON.stringify(r.network) === JSON.stringify([...old, host]) : JSON.stringify(r) === JSON.stringify(before.value.rooms[i])));
  if (!onlyThis) return { ok: false, problem: "policy_invalid" };
  return { ok: true, text: `${JSON.stringify(config, null, 2)}\n` };
}

/** Whether any label of the host is punycode (`xn--`): shown raw, with `PUNYCODE_NOTE` (decision 12). */
export const isPunycode = (host: string) => host.split(".").some((label) => label.startsWith("xn--"));
export const PUNYCODE_NOTE = "This name is in punycode (a label starts with xn--): it stands for a name with letters outside plain ASCII, which can look like another site's. Runner shows it exactly as the task tried it. Check it before you allow it.";

/** The second sentence of a request, from `room_lists` (RUNNER-POLICY.md 12.2, step 4). */
export const ROOM_LISTS_TEXT: Readonly<Record<RoomLists, string>> = Object.freeze({
  listed: "This workroom's rules list it, so once you add it, its next run here can reach it.",
  not_listed: "This workroom's rules don't list it, so even once you add it, runs here can't reach it unless the room's owner lists it too.",
  no_limit: "This workroom's rules don't limit sites, so once you add it, its next run here can reach it.",
});

/** RUNNER.md's warning, shown before any Allow. */
export const CHANNEL_WARNING = [
  "A listed site is fully reachable from the task's container: whatever it accepts is a way out of the task, and the egress proxy can't see what's sent inside the connection.",
  "A site behind a shared CDN can also carry requests meant for other sites on that CDN (domain fronting), so listing it means trusting every site that CDN serves.",
];
