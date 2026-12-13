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
 * task (CDN fronting included), and takes only a typed y. Nothing is sent to Podster: the server's close isn't built yet,
 * so the card on Today stays until it expires or someone leaves it out there. No secret, key or token is read or shown;
 * every host shown passed `isHost` when Runner stored it, and again here. No lock: `run` never writes either file this
 * command writes, and reads both afresh.
 */
import type { PolicyText } from "../core/room-facts.js";
import { isHost } from "../core/policy.js";
import type { RunsState } from "../core/runs.js";
import {
  addAnswer,
  applyNetworkAllow,
  CHANNEL_WARNING,
  isPunycode,
  openRequests,
  parseSiteAnswers,
  PUNYCODE_NOTE,
  ROOM_LISTS_TEXT,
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
  for (const [i, request] of open.entries()) {
    terminal.write(requestScreen(request, i + 1, open.length));
    const choice = (await terminal.question(CHOICES)).trim().toLowerCase();
    let outcome: SiteOutcome | null = null;
    if (choice === "l") outcome = "left_out";
    else if (choice === "t" || choice === "r") {
      const where = choice === "t" ? `for task ${request.task_id} only` : `in room ${request.workspace_id}, for every task there, by adding it to policy.json`;
      terminal.write(["", `  You're about to allow ${request.host} ${where}.`, ...CHANNEL_WARNING.map((l) => `  ${l}`), ...(request.room_lists === "not_listed" ? ["  The room's rules don't list it, so runs there still can't reach it unless the room's owner lists it too."] : []), ""].join("\n"));
      const sure = (await terminal.question(`Allow ${request.host}? [y/N] `)).trim().toLowerCase();
      if (sure === "y" || sure === "yes") {
        if (choice === "t") outcome = "added_once";
        else {
          const added = await allowInRoom(deps, request);
          if (added) outcome = "added";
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
          : `Added ${request.host} to the room's network in policy.json. Runs there reach it from their next evaluation.`,
    );
  }
  say(`${answered} of ${open.length} answered. Podster's card for each stays on Today until it ends or someone leaves it out there.`);
  return 0;
}

/** Adds the host to the room's local list. True once policy.json holds it. */
async function allowInRoom(deps: ConfigNetworkDeps, request: SiteRequest): Promise<boolean> {
  const { say } = deps;
  const text = await deps.policy.read().catch(() => null);
  if (text === null) {
    say("Runner can't read policy.json, so nothing was added. Nothing was recorded for this request.");
    return false;
  }
  const change = applyNetworkAllow(text, request.workspace_id, request.host, deps.home);
  if (!change.ok) {
    if (change.problem === "already_listed") {
      say(`policy.json already lists ${request.host} for this room.`);
      return true;
    }
    const why: Record<Exclude<typeof change.problem, "already_listed">, string> = {
      policy_invalid: "policy.json isn't a policy Runner can use as it stands",
      room_missing: `policy.json has no entry for room ${request.workspace_id}`,
      host_invalid: "the host isn't one Runner can list",
      too_many_hosts: "the room already lists 50 hosts, the most it can",
    };
    say(`Nothing was added: ${why[change.problem]}. Nothing was recorded for this request.`);
    return false;
  }
  const written = await deps.policy.write(change.text, text);
  if (written === "written") return true;
  say(
    written === "changed"
      ? "policy.json changed while you answered, so Runner didn't write it. Run `podster config network` again. Nothing was recorded for this request."
      : "policy.json was written, but something else wrote it at the same time. Check it, then run `podster config network` again. Nothing was recorded for this request.",
  );
  return false;
}
