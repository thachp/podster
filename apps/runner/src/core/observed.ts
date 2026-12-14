/**
 * The "Observed by Runner" part of a work log (issue 980; AGENT-WORK-LOG.md section 2; the architect's ruling 104):
 * what Runner saw of a run, from its own records only, never from the model's words, thinking or tool inputs and outputs.
 *
 * - **What.** The run's start and end, the provider and model its driver runs, each tool's name and call count from the
 *   gate, the calls the gate refused by tool and code, the egress hosts reached and the listed hosts refused (a host off
 *   the room's allow-list is only counted, never named), the paths git reported changed (at most 200), and the branch and
 *   commit Runner pushed. "Tests: not run by Runner" is fixed words, Podster's and the review screen's, not a field.
 * - **Where it's kept.** `ObservedRun` is held with the run's entry in Runner's record (`observed_run`): Runner's facts,
 *   IDs, codes, counts, host names and paths, never the agent's words. A restart keeps it, so a log attached after one
 *   still carries it.
 * - **What is sent.** `draftObserved` builds the wire part, held to the server's limits (`crates/core`
 *   `work_log::check_observed`), dropping a path or host that would break them rather than sending one Podster would
 *   refuse; a path holding what looks like a secret, or a character that wouldn't show, is dropped too. It is sent only
 *   with `attach_work_log` through this pairing, where the room takes it only after proving the pairing in Rust.
 */
import { findsSecret, markHidden } from "./results.js";

/** As `crates/core` `work_log`'s limits (ruling 104, Q1). */
export const OBSERVED_LIMITS = Object.freeze({ tools: 50, refused: 50, hosts: 50, files: 200, path_bytes: 1024, branch_bytes: 255, count: 100_000, name_chars: 64, code_chars: 64, model_chars: 100, host_bytes: 253 });

/** A tool and how many times the gate let it run. */
export type ToolCount = { name: string; count: number };
/** Calls of one tool the gate refused with one code, and how many. */
export type RefusedCount = { tool: string; code: string; count: number };

/** What the run's egress proxy decided, by host, as the sandbox read it from the proxy's log at the kill. */
export type EgressSeen = { reached: string[]; refused: { host: string; code: string }[] };

/** Runner's record of what a run did, kept with its entry. Each part is filled in as Runner learns it. */
export type ObservedRun = {
  started_at: number;
  ended_at: number;
  /** The provider and model of the run's driver, as its profile names them: what the owner's policy chose. */
  provider: string;
  model: string;
  /** The room listed hosts, so the run had an egress proxy whose decisions must be read before any part is sent. */
  egress: boolean;
  tools: ToolCount[];
  refused: RefusedCount[];
  /** Absent until the egress is read after the stop: a run with no egress proxy reached nothing. */
  hosts_reached?: string[];
  hosts_refused?: string[];
  hosts_not_listed?: number;
  /** The paths git reported changed from the pinned commit, absent until Runner published. */
  files_changed?: string[];
};

/** The part as `attach_work_log` sends it: closed, as the contract's `observed`. */
export type ObservedPart = {
  run_started_at: number;
  run_ended_at: number;
  provider: string;
  model: string;
  tools: ToolCount[];
  refused: RefusedCount[];
  hosts_reached: string[];
  hosts_refused: string[];
  hosts_not_listed: number;
  files_changed: string[];
  branch: string | null;
  commit_sha: string | null;
};

const TOOL = /^[A-Za-z0-9_.-]{1,64}$/;
const CODE = /^[a-z0-9_]{1,64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const PROVIDER = /^[a-z]{1,32}$/;
const MODEL = /^[A-Za-z0-9._:-]{1,100}$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/** A lowercase DNS name, as the server takes it. */
export const isObservedHost = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= OBSERVED_LIMITS.host_bytes && v.split(".").every((l) => LABEL.test(l));

/**
 * A tool's name for the tally (ruling 104, review of PR 1233): a name in `known`, Runner's own tool set, as it is; any other
 * name the model asks for counts as `other`, so no model-chosen name is ever stored or sent.
 */
export function toolLabel(name: unknown, known: ReadonlySet<string>): string {
  return typeof name === "string" && known.has(name) && TOOL.test(name) ? name : "other";
}

/** A refusal's code for the tally: Runner's own codes are `[a-z0-9_]`; anything else reads as `refused`. */
export function codeLabel(code: unknown): string {
  return typeof code === "string" && CODE.test(code) ? code : "refused";
}

/** Adds one to a tally, keeping at most `max` distinct keys; past it, the call goes to `other`. */
export function tally(map: Map<string, number>, key: string, max: number, other: string): void {
  const at = map.has(key) || map.size < max - 1 ? key : other;
  map.set(at, Math.min((map.get(at) ?? 0) + 1, OBSERVED_LIMITS.count));
}

/** The gate's tallies as lists, sorted, each count at least 1. */
export function toolCounts(map: ReadonlyMap<string, number>): ToolCount[] {
  return [...map].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function refusedCounts(map: ReadonlyMap<string, number>): RefusedCount[] {
  return [...map]
    .filter(([, n]) => n > 0)
    .map(([key, count]) => {
      const [tool, code] = key.split("\u0000");
      return { tool, code, count };
    })
    .sort((a, b) => (`${a.tool}\u0000${a.code}` < `${b.tool}\u0000${b.code}` ? -1 : 1));
}

/**
 * The hosts from what the proxy decided, against the room's allow-list the run had: reached names, refused names that are
 * on the list, and how many hosts off the list were refused, never their names (ruling 104, Q2).
 */
export function hostsFrom(seen: EgressSeen, listed: readonly string[]): { hosts_reached: string[]; hosts_refused: string[]; hosts_not_listed: number } {
  const onList = new Set(listed);
  const reached = [...new Set(seen.reached.filter(isObservedHost))].sort().slice(0, OBSERVED_LIMITS.hosts);
  const refusedListed = [...new Set(seen.refused.filter((r) => r.code !== "host_not_listed" && onList.has(r.host) && isObservedHost(r.host)).map((r) => r.host))].sort().slice(0, OBSERVED_LIMITS.hosts);
  const notListed = new Set(seen.refused.filter((r) => r.code === "host_not_listed" || !onList.has(r.host)).map((r) => r.host)).size;
  return { hosts_reached: reached, hosts_refused: refusedListed, hosts_not_listed: Math.min(notListed, OBSERVED_LIMITS.count) };
}

/**
 * A changed path as it may be sent: relative, no `..` segment, within its bytes, with nothing hidden and nothing that
 * looks like a secret. Anything else is dropped, never cut or redacted, so a path is never shown other than it is.
 */
export function sendablePath(path: string): boolean {
  return path.length > 0 && bytes(path) <= OBSERVED_LIMITS.path_bytes && !path.startsWith("/") && !path.split("/").includes("..") && markHidden(path) === path && !/[\u0000-\u001f\u007f]/.test(path) && !findsSecret(path);
}

/** The paths git reported, as sent: sendable ones only, each once, at most 200, in git's order. */
export function changedPaths(paths: readonly string[]): string[] {
  return [...new Set(paths.filter(sendablePath))].slice(0, OBSERVED_LIMITS.files);
}

/** Git's ref rules, as `crates/core` `work_log` holds a branch to them. Runner's own `podster/<task>` always passes. */
function isRefName(b: string): boolean {
  return (
    b.length > 0 &&
    bytes(b) <= OBSERVED_LIMITS.branch_bytes &&
    b !== "@" &&
    !b.startsWith("-") &&
    !b.startsWith("/") &&
    !b.endsWith("/") &&
    !b.endsWith(".") &&
    !b.includes("..") &&
    !b.includes("@{") &&
    !b.includes("//") &&
    !/[\u0000- ~^:?*[\\\u007f]/.test(b) &&
    b.split("/").every((s) => !s.startsWith(".") && !s.endsWith(".lock"))
  );
}

/** Whether a stored record reads as one Runner wrote; anything else is no record, and no part is sent. */
export function isObservedRun(v: unknown): v is ObservedRun {
  if (!isObj(v)) return false;
  const known = ["started_at", "ended_at", "provider", "model", "egress", "tools", "refused", "hosts_reached", "hosts_refused", "hosts_not_listed", "files_changed"];
  if (!Object.keys(v).every((k) => known.includes(k))) return false;
  const strings = (x: unknown, max: number) => x === undefined || (Array.isArray(x) && x.length <= max && x.every((s) => typeof s === "string"));
  return (
    isCount(v.started_at) &&
    isCount(v.ended_at) &&
    typeof v.provider === "string" &&
    typeof v.model === "string" &&
    typeof v.egress === "boolean" &&
    Array.isArray(v.tools) &&
    v.tools.length <= OBSERVED_LIMITS.tools &&
    v.tools.every((t) => isObj(t) && typeof t.name === "string" && isCount(t.count)) &&
    Array.isArray(v.refused) &&
    v.refused.length <= OBSERVED_LIMITS.refused &&
    v.refused.every((r) => isObj(r) && typeof r.tool === "string" && typeof r.code === "string" && isCount(r.count)) &&
    strings(v.hosts_reached, OBSERVED_LIMITS.hosts) &&
    strings(v.hosts_refused, OBSERVED_LIMITS.hosts) &&
    (v.hosts_not_listed === undefined || isCount(v.hosts_not_listed)) &&
    strings(v.files_changed, OBSERVED_LIMITS.files)
  );
}

/**
 * The part to send for a run, from Runner's record and what it pushed (`pushed` null for a no-code or unlinked task), or
 * null when the record can't make one the server would take or that would be true: a run without times, a pushed commit that
 * isn't a full SHA-1, or a run with an egress proxy whose decisions Runner never read (a restart before its stop was
 * confirmed), which would claim it reached nothing. Every list is held to its limit; what can't be sent is left out.
 */
export function draftObserved(run: ObservedRun, pushed: { branch: string; commit: string } | null): ObservedPart | null {
  if (run.started_at <= 0 || run.ended_at < run.started_at) return null;
  if (run.egress && run.hosts_reached === undefined) return null;
  if (!PROVIDER.test(run.provider) || !MODEL.test(run.model)) return null;
  if (pushed && (!COMMIT.test(pushed.commit) || !isRefName(pushed.branch))) return null;
  const counted = (n: number) => n >= 1 && n <= OBSERVED_LIMITS.count;
  return {
    run_started_at: run.started_at,
    run_ended_at: run.ended_at,
    provider: run.provider,
    model: run.model,
    tools: run.tools.filter((t) => TOOL.test(t.name) && counted(t.count)).slice(0, OBSERVED_LIMITS.tools),
    refused: run.refused.filter((r) => TOOL.test(r.tool) && CODE.test(r.code) && counted(r.count)).slice(0, OBSERVED_LIMITS.refused),
    hosts_reached: (run.hosts_reached ?? []).filter(isObservedHost).slice(0, OBSERVED_LIMITS.hosts),
    hosts_refused: (run.hosts_refused ?? []).filter(isObservedHost).slice(0, OBSERVED_LIMITS.hosts),
    hosts_not_listed: Math.min(run.hosts_not_listed ?? 0, OBSERVED_LIMITS.count),
    files_changed: pushed ? changedPaths(run.files_changed ?? []) : [],
    branch: pushed ? pushed.branch : null,
    commit_sha: pushed ? pushed.commit : null,
  };
}
