import type { GatewayResult } from "@/lib/gateway/result";
import type { RunnerRulesCode } from "../w/[id]/settings/runner-rules-model";

/**
 * Today's Runner rules cards (issue 1046; the demo's `rpHoldCard` and `rpCard`), from one person-only read,
 * `listRunnerRulesAttention`. Its rows are only the caller's own controlled agents that a room's rules hold, as the API
 * decided them from each room's current state; this groups them by room and decides nothing.
 */
export const RULES_ATTENTION_PATH = "/api/v1/me/runner-rules/attention";

export type RulesAttentionRow = { workspace_id: string; workspace_name: string | null; agent_id: string; revision: number; status: "pending" | "not_applied"; code: RunnerRulesCode };

/**
 * `off` while the switch is off (404) or the read is refused, which shows nothing; `failed` when it didn't answer, which
 * shows no cards and one quiet line; `read` with what the API answered and what it says is missing.
 */
export type RulesAttention = { state: "off" } | { state: "failed" } | { state: "read"; rows: RulesAttentionRow[]; sites: SiteRequestRow[]; sitesLeftOut: number; truncated: boolean; incomplete: boolean };

/**
 * One open site request of an agent the viewer controls (RUNNER-POLICY.md section 12.6, ruling 101). No agent text: IDs, the
 * host as Runner's `isHost` grammar took it and Runner's own report of the room's list. The host is shown as inert text only.
 */
export type SiteRequestRow = {
  workspace_id: string;
  workspace_name: string | null;
  agent_id: string;
  request_id: string;
  task_id: string;
  task_title: string | null;
  host: string;
  room_lists: "listed" | "not_listed" | "no_limit";
  created_at: number;
  expires_at: number;
};

/** One room's held agents, as one card: `failed` for Couldn't apply (`rpCard`), `held` for Pending (`rpHoldCard`). */
export type RulesCard = { kind: "failed" | "held"; workspace: string; workspaceName: string | null; revision: number; agents: string[]; code: RunnerRulesCode };

const isRow = (row: unknown): row is RulesAttentionRow => {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.workspace_id === "string" &&
    typeof r.agent_id === "string" &&
    (r.workspace_name === null || typeof r.workspace_name === "string") &&
    typeof r.revision === "number" &&
    (r.status === "pending" || r.status === "not_applied") &&
    (r.code === null || r.code === "runner_update_needed" || r.code === "rules_invalid")
  );
};

/** Runner's `isHost` grammar, as the server takes it (RUNNER-POLICY.md 12.3): a host in any other form isn't the contract's. */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9-]{1,63}\.)+[a-z0-9-]{1,63}$/;
const isWholeNumber = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isSiteRow = (row: unknown): row is SiteRequestRow => {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.workspace_id === "string" &&
    (r.workspace_name === null || typeof r.workspace_name === "string") &&
    typeof r.agent_id === "string" &&
    typeof r.request_id === "string" &&
    typeof r.task_id === "string" &&
    (r.task_title === null || typeof r.task_title === "string") &&
    typeof r.host === "string" &&
    HOST.test(r.host) &&
    (r.room_lists === "listed" || r.room_lists === "not_listed" || r.room_lists === "no_limit") &&
    isWholeNumber(r.created_at) &&
    isWholeNumber(r.expires_at)
  );
};

export function rulesAttentionOf(result: GatewayResult<unknown> | null): RulesAttention {
  if (!result) return { state: "failed" };
  if (!result.ok) return result.status === 404 || result.status === 403 ? { state: "off" } : { state: "failed" };
  const data = result.data as Record<string, unknown> | null;
  if (typeof data !== "object" || data === null || !Array.isArray(data.agents) || typeof data.truncated !== "boolean" || typeof data.incomplete !== "boolean") return { state: "failed" };
  // One row that isn't the contract's shape makes the whole answer unreadable: dropping it could let Today say all caught up.
  if (!data.agents.every(isRow)) return { state: "failed" };
  // Site requests (RUNNER-POLICY.md 12.6) are held to the same rule: the gateway empties them while its switch is off, so they're always present.
  if (!Array.isArray(data.site_requests) || !data.site_requests.every(isSiteRow) || !isWholeNumber(data.site_requests_left_out)) return { state: "failed" };
  return { state: "read", rows: data.agents, sites: data.site_requests, sitesLeftOut: data.site_requests_left_out, truncated: data.truncated, incomplete: data.incomplete };
}

/**
 * One card per room and kind, rooms in the API's order. A room with a Couldn't apply card shows no hold card, as the demo
 * hides `rpHoldCard` while `rpCard` shows: updating Runner is what the person has to do there.
 */
export function rulesCardsOf(rows: RulesAttentionRow[]): RulesCard[] {
  const cards = new Map<string, RulesCard>();
  for (const kind of ["failed", "held"] as const) {
    for (const row of rows) {
      if ((row.status === "not_applied") !== (kind === "failed")) continue;
      const key = `${row.workspace_id}:${kind}`;
      const card = cards.get(key) ?? { kind, workspace: row.workspace_id, workspaceName: row.workspace_name, revision: row.revision, agents: [], code: kind === "failed" ? row.code : null };
      if (!card.agents.includes(row.agent_id)) card.agents.push(row.agent_id);
      // A room with both reasons says the one that needs an update, which the person can act on.
      if (kind === "failed" && row.code === "runner_update_needed") card.code = row.code;
      cards.set(key, card);
    }
  }
  for (const card of [...cards.values()]) if (card.kind === "held" && cards.has(`${card.workspace}:failed`)) cards.delete(`${card.workspace}:held`);
  const order = [...new Set(rows.map((row) => row.workspace_id))];
  return [...cards.values()].toSorted((a, b) => order.indexOf(a.workspace) - order.indexOf(b.workspace) || (a.kind === "failed" ? -1 : 1));
}

/** The demo's "Coding Agent and Planner": names joined with "and". */
export const joinNames = (names: string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Command to update Runner, as the demo's card. */
export const RUNNER_UPDATE_COMMAND = "npx podster@latest runner start";

/** Today shows at most this many site cards per agent per room, then "and N more" (RUNNER-POLICY.md 12.5), so a flood can't bury other cards. */
export const SITE_CARDS_PER_AGENT = 3;

/** One agent's site requests in one room, in the API's order: the cards shown and how many more it has there. */
export type SiteGroup = { workspace: string; workspaceName: string | null; agent: string; shown: SiteRequestRow[]; more: number };

export function siteGroupsOf(rows: SiteRequestRow[]): SiteGroup[] {
  const groups = new Map<string, SiteGroup>();
  for (const row of rows) {
    const key = `${row.workspace_id}:${row.agent_id}`;
    const group = groups.get(key) ?? { workspace: row.workspace_id, workspaceName: row.workspace_name, agent: row.agent_id, shown: [], more: 0 };
    if (group.shown.length < SITE_CARDS_PER_AGENT) group.shown.push(row);
    else group.more += 1;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The card's second sentence, from Runner's own report of the room's list (RUNNER-POLICY.md 12.2, step 4). */
export const SITE_ROOM_SENTENCE: Record<SiteRequestRow["room_lists"], string> = {
  listed: "This workroom's rules list it, so once you add it, its next run here can reach it.",
  not_listed: "This workroom's rules don't list it, so even once you add it, runs here can't reach it unless the room's owner lists it too.",
  no_limit: "This workroom's rules don't limit sites, so once you add it, its next run here can reach it.",
};

/** A punycode label (decision 12): the host stays raw, with this fixed note. */
export const isPunycode = (host: string) => host.split(".").some((label) => label.startsWith("xn--"));

/** Command the machine's owner runs to answer a site request, as the demo's card. */
export const SITE_CONFIG_COMMAND = "npx podster config network";
