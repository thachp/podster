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
export type RulesAttention = { state: "off" } | { state: "failed" } | { state: "read"; rows: RulesAttentionRow[]; truncated: boolean; incomplete: boolean };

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

export function rulesAttentionOf(result: GatewayResult<unknown> | null): RulesAttention {
  if (!result) return { state: "failed" };
  if (!result.ok) return result.status === 404 || result.status === 403 ? { state: "off" } : { state: "failed" };
  const data = result.data as Record<string, unknown> | null;
  if (typeof data !== "object" || data === null || !Array.isArray(data.agents) || typeof data.truncated !== "boolean" || typeof data.incomplete !== "boolean") return { state: "failed" };
  // One row that isn't the contract's shape makes the whole answer unreadable: dropping it could let Today say all caught up.
  if (!data.agents.every(isRow)) return { state: "failed" };
  return { state: "read", rows: data.agents, truncated: data.truncated, incomplete: data.incomplete };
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
