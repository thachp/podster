import { render, screen, within } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import type { GatewayResult } from "@/lib/gateway/result";
import { AttentionScreen } from "./attention-screen";
import { loadAttention, type Attention } from "./load-attention";
import { RULES_ATTENTION_PATH, rulesAttentionOf, rulesCardsOf, siteGroupsOf, type RulesAttention, type RulesAttentionRow, type SiteRequestRow } from "./runner-rules-today";

const row = (over: Partial<RulesAttentionRow> = {}): RulesAttentionRow => ({ workspace_id: "ws_1", workspace_name: "Order tracker", agent_id: "agt_c", revision: 4, status: "pending", code: null, ...over });
const answer = (rows: RulesAttentionRow[], over: { truncated?: boolean; incomplete?: boolean; site_requests?: unknown[]; site_requests_left_out?: unknown } = {}) => ({ ok: true as const, data: { agents: rows, site_requests: [], site_requests_left_out: 0, truncated: false, incomplete: false, ...over } });
const site = (over: Partial<SiteRequestRow> = {}): SiteRequestRow => ({ workspace_id: "ws_1", workspace_name: "Order tracker", agent_id: "agt_c", request_id: "srq_1", task_id: "tsk_1", task_title: "Show order totals per day", host: "data.iana.org", room_lists: "listed", created_at: 1_700_000_000_000, expires_at: 1_700_604_800_000, ...over });

const attention = (runnerRules: RulesAttention | undefined): Attention => ({
  inbox: { events: [], acked_seq: 0, unread: 0, dropped: 0 },
  updates: { items: [], more: false, maybeMore: false, incomplete: false },
  reviews: [],
  failedRooms: 0,
  fullRooms: 0,
  uncheckedRooms: 0,
  roomNames: { ws_1: "Order tracker" },
  taskTitles: {},
  approvals: { state: "unavailable" },
  roomRoles: {},
  flagged: [],
  moving: [],
  live: { state: "skipped" },
  roomTasksRead: null,
  runnerRules,
});
const names = { agt_c: "Coding Agent", agt_p: "Planner" };
const show = (rules: RulesAttention | undefined) => render(<AttentionScreen attention={attention(rules)} me="per_me" names={names} room={null} />);
const decisions = () => screen.getByRole("region", { name: "Decisions waiting on you" });
const CAUGHT_UP = /You're all caught up/;

beforeEach(() => setUrl("/attention"));

describe("Today's Runner rules cards (issue 1046)", () => {
  it("shows the demo's hold card for held agents, quiet and counted as the demo counts it, naming them and linking each agent's sheet and the room", () => {
    const { container } = show(rulesAttentionOf(answer([row(), row({ agent_id: "agt_p" })])));
    const card = within(decisions()).getByRole("article");
    expect(card).toHaveTextContent("Coding Agent and Planner can't accept tasks in Order tracker yet");
    expect(card).toHaveTextContent("The Runner rules changed · revision 4");
    expect(card).toHaveTextContent("Podster refuses new tasks there (runner_rules_pending) until your Runner confirms this revision. It does that at its next check-in while Runner is running. Work already accepted waits for the new rules.");
    expect(within(card).getByRole("link", { name: "Coding Agent" })).toHaveAttribute("href", "/agents?agent=agt_c");
    expect(within(card).getByRole("link", { name: "Planner" })).toHaveAttribute("href", "/agents?agent=agt_p");
    expect(within(card).getByRole("link", { name: "Open Order tracker" })).toHaveAttribute("href", "/w/ws_1");
    // Its Runner confirms on its own, so never orange; the demo still counts it in Today's heading, and draws it without a
    // shadow and with the planned dot.
    expect(card).toHaveAttribute("data-needs-you", "false");
    expect(container.querySelectorAll('[data-needs-you="true"]')).toHaveLength(0);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One thing needs you");
    expect(card).toHaveClass("shadow-none");
    expect(card.querySelector(".bg-planned")).not.toBeNull();
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
  });

  it("names a room the viewer isn't in as plain text, never a link they couldn't open", () => {
    render(<AttentionScreen attention={{ ...attention(rulesAttentionOf(answer([row({ workspace_id: "ws_x", workspace_name: "Their room" }), row({ workspace_id: "ws_y", workspace_name: "Their other room", status: "not_applied", code: "runner_update_needed" })]))), roomNames: {} }} me="per_me" names={names} room={null} />);
    expect(screen.getByText("Their room")).not.toHaveAttribute("href");
    expect(screen.getByText("Their other room")).not.toHaveAttribute("href");
    expect(screen.queryByRole("link", { name: /Open Their/ })).toBeNull();
    // The agents' sheets are the controller's own, so those stay links.
    expect(screen.getAllByRole("link", { name: "Coding Agent" })).toHaveLength(2);
  });

  it("shows only the Couldn't apply card in a room that has both, as the demo hides its hold card then", () => {
    const { container } = show(rulesAttentionOf(answer([row({ agent_id: "agt_p", status: "not_applied", code: "runner_update_needed" }), row()])));
    expect(screen.getByRole("region", { name: "Your agents can't run in Order tracker" })).toBeInTheDocument();
    expect(container.querySelector('[data-slot="decision-card"]')).toBeNull();
    expect(screen.queryByText(/can't accept tasks in/)).toBeNull();
  });

  it("shows the demo's Couldn't apply card, orange, with the update command, and I updated reads Today again", async () => {
    show(rulesAttentionOf(answer([row({ status: "not_applied", code: "runner_update_needed" })])));
    const card = screen.getByRole("region", { name: "Your agents can't run in Order tracker" });
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(card).toHaveTextContent("Runner needs an update");
    expect(card).toHaveTextContent("Runner rules, revision 4, use something its Runner doesn't know. Nothing runs there on its machine until you update. Your other workrooms carry on.");
    expect(card).toHaveTextContent("npx podster@latest runner start");
    expect(within(card).getByRole("link", { name: "Coding Agent" })).toHaveAttribute("href", "/agents?agent=agt_c");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One thing needs you");
    const before = routerCalls.refresh;
    await userEvent.click(within(card).getByRole("button", { name: "I updated" }));
    expect(routerCalls.refresh).toBe(before + 1);
  });

  it("says invalid rules plainly, with no update command", () => {
    show(rulesAttentionOf(answer([row({ status: "not_applied", code: "rules_invalid" })])));
    const card = screen.getByRole("region", { name: "Your agents can't run in Order tracker" });
    expect(card).toHaveTextContent("Runner found the rules invalid");
    expect(within(card).queryByRole("button", { name: "I updated" })).toBeNull();
  });

  it("shows nothing at all while the switch is off (404) or the read is refused", () => {
    for (const result of [{ ok: false as const, status: 404, code: "not_found" }, { ok: false as const, status: 403, code: "person_only" }]) {
      const { unmount, container } = show(rulesAttentionOf(result));
      expect(container.querySelector('[data-slot="callout"]')).toBeNull();
      expect(screen.queryByText(/Runner rules/)).toBeNull();
      expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument();
      unmount();
    }
  });

  it("shows no cards when the read fails, and one quiet line instead of all caught up", () => {
    // A malformed row inside a valid answer counts as a failed read: dropping it could claim all caught up.
    for (const result of [{ ok: false as const, status: 503, code: "unavailable" }, null, { ok: true as const, data: { agents: "x" } }, answer([row(), { ...row(), status: "applied" } as never])]) {
      const { unmount } = show(rulesAttentionOf(result as GatewayResult<unknown> | null));
      expect(within(decisions()).queryByRole("article")).toBeNull();
      expect(screen.getByText("Couldn't check whether Runner rules are holding any of your agents.")).toBeInTheDocument();
      expect(screen.queryByText(CAUGHT_UP)).toBeNull();
      unmount();
    }
  });

  it("says when rooms didn't answer or weren't asked, and never claims all caught up", () => {
    show(rulesAttentionOf(answer([], { incomplete: true, truncated: true })));
    expect(screen.getByText("Some workrooms didn't answer, so Runner rules holding your agents there may be missing.")).toBeInTheDocument();
    expect(screen.getByText("Checked Runner rules in your first workrooms only, so some agents they hold may be missing.")).toBeInTheDocument();
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
  });

  it("groups rows into one card per room and kind, Couldn't apply replacing a room's hold card", () => {
    const cards = rulesCardsOf([row(), row({ agent_id: "agt_p", status: "not_applied", code: "runner_update_needed" }), row({ workspace_id: "ws_2", workspace_name: "Other" }), row({ workspace_id: "ws_2", workspace_name: "Other", agent_id: "agt_p" })]);
    expect(cards.map((card) => [card.workspace, card.kind, card.agents])).toEqual([
      ["ws_1", "failed", ["agt_p"]],
      ["ws_2", "held", ["agt_c", "agt_p"]],
    ]);
  });

  it("shows an agent held before its Runner ever confirmed (ruling 105) on the same hold card as the demo's", () => {
    // The API's row for it: pending, nothing confirmed, never reported.
    const never = { ...row(), confirmed_revision: 0, updated_at: null };
    const read = rulesAttentionOf(answer([never, row({ agent_id: "agt_p", confirmed_revision: 3, updated_at: 1 } as Partial<RulesAttentionRow>)]));
    expect(read.state).toBe("read");
    if (read.state !== "read") return;
    expect(rulesCardsOf(read.rows).map((card) => [card.workspace, card.kind, card.agents])).toEqual([["ws_1", "held", ["agt_c", "agt_p"]]]);
    show(read);
    expect(within(decisions()).getByRole("article")).toHaveTextContent("Coding Agent and Planner can't accept tasks in Order tracker yet");
  });
});

describe("Today's site request cards (issue 1046, RUNNER-POLICY.md section 12)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the demo's card, orange and counted, with the host as inert text and Runner's room sentence", () => {
    const { container } = show(rulesAttentionOf(answer([], { site_requests: [site({ host: "evil-link.example.com" })] })));
    const card = within(decisions()).getByRole("article");
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(card).toHaveTextContent("Coding Agent tried to reach a new site · “Show order totals per day”");
    expect(card).toHaveTextContent("Add evil-link.example.com on your machine");
    expect(card).toHaveTextContent("Its run tried to reach evil-link.example.com, which your machine doesn't allow yet.");
    expect(card).toHaveTextContent("This workroom's rules list it, so once you add it, its next run here can reach it.");
    expect(card).toHaveTextContent("npx podster config network");
    // The host is never a link, and nothing on the card links anywhere.
    expect(within(card).queryByRole("link")).toBeNull();
    expect(container.querySelector('a[href*="evil-link"]')).toBeNull();
    expect(within(card).getByRole("button", { name: "Leave evil-link.example.com out" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One thing needs you");
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
  });

  it("names a task the viewer can't read as a task in the room, words each room report, and notes punycode", () => {
    show(rulesAttentionOf(answer([], { site_requests: [site({ task_title: null, room_lists: "not_listed" }), site({ request_id: "srq_2", host: "xn--bcher-kva.example", room_lists: "no_limit" })] })));
    const [first, second] = within(decisions()).getAllByRole("article");
    expect(first).toHaveTextContent("Coding Agent tried to reach a new site · a task in Order tracker");
    expect(first).toHaveTextContent("unless the room's owner lists it too.");
    expect(first).not.toHaveTextContent("punycode");
    expect(second).toHaveTextContent("This workroom's rules don't limit sites");
    expect(second).toHaveTextContent("This name is in punycode (xn--)");
  });

  it("Leave it out declines through the person's route, once per request key, and reads Today again", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ request_id: "srq_1", state: "declined" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    show(rulesAttentionOf(answer([], { site_requests: [site()] })));
    const before = routerCalls.refresh;
    await userEvent.click(screen.getByRole("button", { name: "Leave data.iana.org out" }));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/v1/workspaces/ws_1/runner-site-requests/srq_1/decline");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("idempotency-key")).toMatch(/\S/);
    expect(routerCalls.refresh).toBe(before + 1);
  });

  it("keeps one decline key per site request: two cards send different keys, and a retry after a failure sends the same one", async () => {
    const calls: { url: string; key: string | null }[] = [];
    let failFirst = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, key: new Headers(init.headers).get("idempotency-key") });
      if (failFirst) {
        failFirst = false;
        return new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ state: "declined" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    show(rulesAttentionOf(answer([], { site_requests: [site(), site({ request_id: "srq_2", host: "h2.example.com" })] })));
    const first = screen.getByRole("button", { name: "Leave data.iana.org out" });
    await userEvent.click(first);
    // A lost answer can't say whether the decline was recorded, so the retry must be the same request.
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't tell whether this was recorded.");
    await userEvent.click(first);
    await userEvent.click(screen.getByRole("button", { name: "Leave h2.example.com out" }));
    expect(calls.map((call) => call.url)).toEqual([
      "/api/v1/workspaces/ws_1/runner-site-requests/srq_1/decline",
      "/api/v1/workspaces/ws_1/runner-site-requests/srq_1/decline",
      "/api/v1/workspaces/ws_1/runner-site-requests/srq_2/decline",
    ]);
    const [failed, retried, other] = calls.map((call) => call.key);
    expect(failed).toMatch(/\S/);
    expect(retried).toBe(failed);
    expect(other).toMatch(/\S/);
    expect(other).not.toBe(failed);
  });

  it("says a refused Leave it out changed nothing", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "not_allowed" } }), { status: 403, headers: { "content-type": "application/json" } }));
    show(rulesAttentionOf(answer([], { site_requests: [site()] })));
    await userEvent.click(screen.getByRole("button", { name: "Leave data.iana.org out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing changed.");
  });

  it("shows the left-out line only when the read counted some", () => {
    const { unmount } = show(rulesAttentionOf(answer([], { site_requests: [site()], site_requests_left_out: 4 })));
    expect(screen.getByText("4 more site requests from your agents aren't shown.")).toBeInTheDocument();
    unmount();
    show(rulesAttentionOf(answer([], { site_requests: [site()] })));
    expect(screen.queryByText(/aren't shown|isn't shown/)).toBeNull();
  });

  it("shows nothing while the list is empty", () => {
    const { container } = show(rulesAttentionOf(answer([])));
    expect(container.querySelector('[data-slot="decision-card"]')).toBeNull();
    expect(screen.queryByText(/tried to reach/)).toBeNull();
    expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument();
  });

  it("refuses the whole read when the site requests aren't the contract's shape", () => {
    const bad: unknown[][] = [
      [{ ...site(), host: "Data.IANA.org" }],
      [{ ...site(), host: "<b>x</b>.example" }],
      [{ ...site(), host: "10.0.0.1:443" }],
      [{ ...site(), room_lists: "maybe" }],
      [{ ...site(), task_title: 7 }],
      [{ ...site(), request_id: undefined }],
    ];
    for (const site_requests of bad) expect(rulesAttentionOf(answer([], { site_requests }))).toEqual({ state: "failed" });
    expect(rulesAttentionOf(answer([], { site_requests: "x" as never }))).toEqual({ state: "failed" });
    expect(rulesAttentionOf(answer([], { site_requests_left_out: -1 }))).toEqual({ state: "failed" });
    expect(rulesAttentionOf(answer([], { site_requests_left_out: 1.5 }))).toEqual({ state: "failed" });
    expect(rulesAttentionOf({ ok: true, data: { agents: [], truncated: false, incomplete: false } })).toEqual({ state: "failed" });
  });

  it("shows at most three cards per agent per room, then says how many more", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => site({ request_id: `srq_${n}`, host: `h${n}.example.com` }));
    expect(siteGroupsOf(rows).map((group) => [group.shown.length, group.more])).toEqual([[3, 2]]);
    show(rulesAttentionOf(answer([], { site_requests: rows })));
    expect(within(decisions()).getAllByRole("article")).toHaveLength(3);
    expect(screen.getByText("And 2 more sites Coding Agent tried to reach in Order tracker.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Three things need you");
  });
});

describe("loadAttention's Runner rules read", () => {
  const stub = (rules: GatewayResult<unknown> | Error) => {
    const asked: string[] = [];
    const query = async <T,>(path: string) => {
      asked.push(path);
      if (path === RULES_ATTENTION_PATH) {
        if (rules instanceof Error) throw rules;
        return rules as GatewayResult<T>;
      }
      if (path === "/api/v1/workspaces") return { ok: true, data: { workspaces: [] } } as GatewayResult<T>;
      return { ok: false, status: 404, code: "not_found" } as GatewayResult<T>;
    };
    return { query, asked };
  };

  it("reads once across rooms and keeps the API's rows", async () => {
    const { query, asked } = stub(answer([row()]));
    const result = await loadAttention(query, "per_me");
    expect(asked.filter((path) => path === RULES_ATTENTION_PATH)).toHaveLength(1);
    expect(result.runnerRules).toEqual({ state: "read", rows: [row()], sites: [], sitesLeftOut: 0, truncated: false, incomplete: false });
  });

  it("is off on a 404, and failed when the read throws", async () => {
    expect((await loadAttention(stub({ ok: false, status: 404, code: "not_found" }).query, "per_me")).runnerRules).toEqual({ state: "off" });
    expect((await loadAttention(stub(new Error("down")).query, "per_me")).runnerRules).toEqual({ state: "failed" });
  });
});
