/**
 * `podster config network` (issue 1046; RUNNER-POLICY.md 12.2, step 5; the architect's ruling 101): the machine's owner
 * answers the site requests Runner filed, at a terminal on this machine. It's the only Allow there is: Podster can only
 * leave a site out.
 *
 * For each request Runner still holds, open and not expired, it shows the room, the task, the host exactly as the task
 * tried it (punycode raw, with a note), and what the room's rules say of it, then offers:
 *
 * - **Allow for this task** (`t`): recorded in `site-answers.json`, never `policy.json`. The task's next run here reaches
 *   the host, until the task leaves the machine, and the room's rules still filter it.
 * - **Allow in this room** (`r`): the host added to that room's `rooms[].network` in `policy.json`, and nothing else
 *   (`applyNetworkAllow` checks every other room and field unchanged), written whole and only while the file still holds
 *   the text the change was made from (`policyText`).
 * - **Leave it out** (`l`): recorded, and Runner doesn't ask about that host in the room for 30 days.
 * - **Skip** (anything else): nothing recorded; it's offered again next time, until it expires.
 *
 * Before either Allow it shows the whole host again with RUNNER.md's warning that a listed site is a channel out of the
 * task (CDN fronting included), and takes only a typed y.
 *
 * **Close first** (the architect's ruling 2026-12-13): before it writes any answer, to `policy.json` or to
 * `site-answers.json`, Runner closes Podster's request with that answer (`closeRunnerSiteRequest`), through the agent's
 * own pairing, as `run` uses it: no other credential, and no token is read, shown or logged here. It applies the answer
 * only when Podster's reply names that request closed with that same answer, by this close or an earlier one (a close
 * again changes nothing on the server). A request the controller already left out on the web answers `declined`, and
 * then nothing is applied or recorded. A close that fails, is refused, isn't held by this pairing or answers anything
 * else applies nothing either, and says why. A Leave it out for a request Podster never confirmed (no request ID) has no
 * row to close and is recorded here only, since it narrows; an Allow for one is refused.
 *
 * No secret, key or token is read or shown; every host shown passed `isHost` when Runner stored it, and again here. Logs
 * carry the room, task and request IDs and a code, never a host. No lock: `run` never writes either file this command
 * writes, and reads both afresh.
 */
import { randomUUID } from "node:crypto";
import { GatewayError, roomAccessEnded, roomAccessEndedWords } from "../core/errors.js";
import { AuthorityEnded } from "../core/poller.js";
import type { PolicyText } from "../core/room-facts.js";
import { isHost } from "../core/policy.js";
import type { Logger } from "../core/runtime.js";
import type { RunsState } from "../core/runs.js";
import {
  addAnswer,
  applyNetworkAllow,
  CHANNEL_WARNING,
  isPunycode,
  openRequests,
  parseSiteAnswers,
  PUNYCODE_NOTE,
  readCloseAnswer,
  ROOM_LISTS_TEXT,
  SITE_CLOSE_CAPABILITY,
  SITE_ANSWERS_FILE,
  type SiteAnswers,
  type SiteOutcome,
  type SiteRequest,
} from "../core/site-requests.js";
import type { Terminal } from "./prompter.js";

export type ConfigNetworkDeps = {
  home: string;
  terminal: Terminal;
  now: () => number;
  say: (line: string) => void;
  /** Runner's run record, where the requests it filed are. */
  runs: () => Promise<RunsState>;
  /** `policy.json` as text, and a write that happens only while it still holds the text read. */
  policy: PolicyText;
  /** `site-answers.json`: read (null when missing) and written whole. */
  answers: { read(): Promise<unknown>; write(record: SiteAnswers): Promise<void> };
  /** The agent's own connection to Podster, opened only when an answer needs a close. */
  closer: () => Promise<SiteCloser>;
  /** A fresh idempotency key for one close. */
  newKey?: () => string;
  log?: Logger;
};

/** What closing needs of the agent's connection: the poller, as `run` and `config specialists` use it. */
export type SiteCloser = {
  granted(): Promise<ReadonlySet<string>>;
  request(capability: typeof SITE_CLOSE_CAPABILITY, args: Record<string, unknown>): Promise<unknown>;
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What the owner sees of one request: fixed words around checked IDs and a checked host. */
export function requestScreen(request: SiteRequest, index: number, total: number): string {
  const lines = [
    "",
    `Site request ${index} of ${total}`,
    `  room: ${request.workspace_id}`,
    `  task: ${request.task_id}`,
    `  site: ${request.host}`,
    "  A run of this task tried to reach this site, and this machine's run policy doesn't list it for the room, so the run went on without it.",
    `  ${ROOM_LISTS_TEXT[request.room_lists]}`,
  ];
  if (isPunycode(request.host)) lines.push(`  Note: ${PUNYCODE_NOTE}`);
  lines.push(`  Asked on ${day(request.filed_at)}; it ends on ${day(request.expires_at)} if nobody answers.`, "");
  return lines.join("\n");
}

const CHOICES = "Allow for this task only [t], allow in this room [r], leave it out [l], or skip for now [Enter]: ";

/** 0 when every request shown was answered or skipped; 1 when a record couldn't be read or written; 2 not asked. */
export async function runConfigNetwork(deps: ConfigNetworkDeps): Promise<number> {
  const { terminal, say } = deps;
  if (!terminal.inputIsTTY || !terminal.outputIsTTY) {
    say("Site requests are answered only at a terminal, by you. Run `podster config network` in a terminal. Nothing was changed.");
    return 2;
  }
  let runs: RunsState;
  try {
    runs = await deps.runs();
  } catch (error) {
    say(error instanceof Error ? error.message : "Runner's run record can't be read. Nothing was changed.");
    return 1;
  }
  // A file that can't be read, or isn't JSON, is never taken as no answers: the next write would replace what it holds.
  const UNREADABLE = Symbol("unreadable");
  const raw = await deps.answers.read().catch(() => UNREADABLE);
  let record = raw === UNREADABLE ? null : parseSiteAnswers(raw);
  if (record === null) {
    say(`Runner can't read ${SITE_ANSWERS_FILE} in its home as its own record, so it won't write over it. Move it aside, then run \`podster config network\` again. Nothing was changed.`);
    return 1;
  }
  const open = openRequests(runs.site_requests ?? [], record.answers, deps.now()).filter((r) => isHost(r.host)).sort((a, b) => a.filed_at - b.filed_at);
  if (open.length === 0) {
    say("No site requests are waiting on this machine.");
    return 0;
  }
  let answered = 0;
  let connection: Promise<SiteCloser> | null = null;
  const closer = () => (connection ??= deps.closer());
  for (const [i, request] of open.entries()) {
    terminal.write(requestScreen(request, i + 1, open.length));
    const choice = (await terminal.question(CHOICES)).trim().toLowerCase();
    let outcome: SiteOutcome | null = null;
    // F-5: the room has shell and a repository, so a host added to its list lapses its shell-and-network acknowledgement.
    let lapses = false;
    if (choice === "l") {
      // Leave it out only narrows: one Podster never confirmed has no row to close and is recorded here alone.
      if (request.request_id === null || (await closeFirst(deps, closer, request, "left_out"))) outcome = "left_out";
    } else if (choice === "t" || choice === "r") {
      const where = choice === "t" ? `for task ${request.task_id} only` : `in room ${request.workspace_id}, for every task there, by adding it to policy.json`;
      terminal.write(["", `  You're about to allow ${request.host} ${where}.`, ...CHANNEL_WARNING.map((l) => `  ${l}`), ...(request.room_lists === "not_listed" ? ["  The room's rules don't list it, so runs there still can't reach it unless the room's owner lists it too."] : []), ""].join("\n"));
      const sure = (await terminal.question(`Allow ${request.host}? [y/N] `)).trim().toLowerCase();
      if (sure === "y" || sure === "yes") {
        if (choice === "t") {
          if (await closeFirst(deps, closer, request, "added_once")) outcome = "added_once";
        } else {
          const added = await allowInRoom(deps, closer, request);
          if (added) outcome = "added";
          if (added && added.shell_network) lapses = true;
        }
      } else say("Not allowed. Nothing was recorded for this request.");
    } else {
      say("Skipped. It's offered again next time, until it ends.");
    }
    if (outcome === null) continue;
    const next = addAnswer(record, { key: request.key, workspace_id: request.workspace_id, task_id: request.task_id, host: request.host, outcome, at: deps.now() }, deps.now());
    try {
      await deps.answers.write(next);
    } catch {
      say(`Runner couldn't write ${SITE_ANSWERS_FILE} in its home, so this answer wasn't recorded.${outcome === "added" ? " The host is in policy.json already." : ""}`);
      return 1;
    }
    record = next;
    answered += 1;
    say(
      outcome === "left_out"
        ? `Left out. Runner won't ask about ${request.host} in this room for 30 days.`
        : outcome === "added_once"
          ? `Allowed for task ${request.task_id} only, from its next run on this machine, until the task leaves it.`
          : `Added ${request.host} to the room's network in policy.json. Runs there reach it from their next evaluation.${
              lapses
                ? ` This room has "shell" and a repository, so its shell-and-network acknowledgement no longer covers its hosts: unattended runs there ask you first until you run \`podster trust ${request.workspace_id} --network\` again, unless Runner has read the repository as public.`
                : ""
            }`,
    );
  }
  say(`${answered} of ${open.length} answered.`);
  return 0;
}

/**
 * Closes Podster's request with the owner's answer, before anything is applied. True only when Podster's reply names this
 * request closed with this answer; otherwise it says why, nothing is to be applied, and the request is offered again.
 */
async function closeFirst(deps: ConfigNetworkDeps, closer: () => Promise<SiteCloser>, request: SiteRequest, outcome: SiteOutcome): Promise<boolean> {
  const { say } = deps;
  const fields = { workspace: request.workspace_id, task: request.task_id, ...(request.request_id ? { target: request.request_id } : {}) };
  const refuse = (code: string, why: string, status?: number) => {
    deps.log?.("site_request.closed", "not_closed", { ...fields, code, ...(status === undefined ? {} : { status }) });
    say(`${why} Runner applies an answer only once Podster has closed its request, so nothing was changed or recorded for this one.`);
    return false;
  };
  if (request.request_id === null) return refuse("not_filed", "Podster never confirmed this request, so it has nothing to close.");
  let connection: SiteCloser;
  try {
    connection = await closer();
  } catch {
    return refuse("not_connected", "Runner couldn't open this agent's connection to Podster here (is it paired?).");
  }
  let answer: unknown;
  try {
    if (!(await connection.granted()).has(SITE_CLOSE_CAPABILITY)) {
      return refuse("pair_again_for_site_requests", "This agent's pairing was made before Runner could close a site request. Only a new pairing, which makes a new agent, can.");
    }
    answer = await connection.request(SITE_CLOSE_CAPABILITY, { workspace_id: request.workspace_id, request_id: request.request_id, outcome, idempotency_key: (deps.newKey ?? randomUUID)() });
  } catch (error) {
    if (error instanceof AuthorityEnded) return refuse("authority_ended", "Podster says this agent's connection has ended. Pair again from Podster to go on.");
    // Removed from, or disconnected in, this one room: the fix is in that room, so pairing again isn't it.
    if (roomAccessEnded(error)) return refuse("room_access_ended", roomAccessEndedWords(request.workspace_id), 403);
    if (error instanceof GatewayError && error.status >= 400 && error.status < 500) return refuse(error.code, `Podster refused to close this request (${error.code}).`, error.status);
    return refuse("site_request_unknown", "Podster couldn't be reached, or didn't answer, so Runner can't tell whether the request closed. Run `podster config network` again.");
  }
  const read = readCloseAnswer(request, outcome, answer);
  if (read.kind === "closed") {
    deps.log?.("site_request.closed", "closed", { ...fields, code: outcome });
    return true;
  }
  if (read.kind === "declined") return refuse("declined", `Your controller already left ${request.host} out on Podster, so it stays out.`);
  if (read.kind === "ended") return refuse(read.state, `Podster has this request closed already (${read.state}), not with this answer.`);
  return refuse("site_request_unknown", "Podster's answer didn't say this request closed with this answer.");
}

/**
 * Adds the host to the room's local list: the edit is worked out first, then Podster's request is closed as `added`, and
 * only then is policy.json written. True once policy.json holds it.
 */
/**
 * F-5: whether the room's entry in the policy text has the `shell` tool and a repository, so adding a host there lapses
 * its shell-and-network acknowledgement. False for anything that doesn't read.
 */
function shellNetworkRoom(text: string, room_id: string): boolean {
  try {
    const rooms = (JSON.parse(text) as { rooms?: unknown }).rooms;
    const room = Array.isArray(rooms) ? (rooms as { room_id?: unknown; tools?: unknown; repository?: unknown }[]).find((r) => r?.room_id === room_id) : undefined;
    return !!room && Array.isArray(room.tools) && room.tools.includes("shell") && room.repository !== null && room.repository !== undefined;
  } catch {
    return false;
  }
}

/** Adds the host to the room in policy.json, after closing Podster's request: false when nothing was added. */
async function allowInRoom(deps: ConfigNetworkDeps, closer: () => Promise<SiteCloser>, request: SiteRequest): Promise<false | { shell_network: boolean }> {
  const { say } = deps;
  const text = await deps.policy.read().catch(() => null);
  if (text === null) {
    say("Runner can't read policy.json, so nothing was added. Nothing was recorded for this request.");
    return false;
  }
  const change = applyNetworkAllow(text, request.workspace_id, request.host, deps.home);
  if (!change.ok && change.problem !== "already_listed") {
    const why: Record<Exclude<typeof change.problem, "already_listed">, string> = {
      policy_invalid: "policy.json isn't a policy Runner can use as it stands",
      room_missing: `policy.json has no entry for room ${request.workspace_id}`,
      host_invalid: "the host isn't one Runner can list",
      too_many_hosts: "the room already lists 50 hosts, the most it can",
    };
    say(`Nothing was added: ${why[change.problem]}. Nothing was recorded for this request.`);
    return false;
  }
  if (!(await closeFirst(deps, closer, request, "added"))) return false;
  if (!change.ok) {
    say(`policy.json already lists ${request.host} for this room.`);
    return { shell_network: false };
  }
  const written = await deps.policy.write(change.text, text);
  if (written === "written") return { shell_network: shellNetworkRoom(text, request.workspace_id) };
  say(
    written === "changed"
      ? "policy.json changed while you answered, so Runner didn't write it. Podster's request is closed; run `podster config network` again to add the host. Nothing was recorded for this request."
      : "policy.json was written, but something else wrote it at the same time. Check it, then run `podster config network` again. Nothing was recorded for this request.",
  );
  return false;
}
