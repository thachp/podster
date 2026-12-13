import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Server components, called and their result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
let me = "per_Owner";

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => replies.get(path) ?? { ok: false, status: 404, code: "not_found" },
  getIdentity: async () => ({ ok: true, data: { id: me, orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
}));
vi.mock("@/lib/workroom", () => ({
  loadWorkroom: async () => ({ id: "ws_1", name: "Order tracker", owner: "per_Owner", status: "active", policy_version: 3, members: [{ principal_id: "per_Rosa", kind: "person", org_id: "org_b", role: "guest", name: "Rosa Kim" }] }),
  isArchived: (r: { status: string }) => r.status === "archived",
}));

const { default: RewardsPage } = await import("./page");
const BASE = "/api/v1/workspaces/ws_1/ideas";
const show = async () => render(await RewardsPage({ params: Promise.resolve({ id: "ws_1" }) }));

const round = (over: Record<string, unknown> = {}) => ({
  id: "ird_aaaa", status: "funded", version: 4, funder_id: "per_Owner", base_minor: 2000, budget_minor: 10000, currency: "usd", fee_minor: 0, payment_method: "card",
  funded_minor: 10000, committed_minor: 2500, reserved_minor: 2000, available_minor: 5500, opened_at: 0, funded_at: Date.UTC(2026, 11, 8, 12), closes_at: Date.UTC(2027, 0, 7, 12), closed_at: null, close_reason: null,
  refund_minor: null, refund_status: null, failure_code: null, ...over,
});
const owed = (over: Record<string, unknown> = {}) => ({
  id: "irw_1", idea_id: "idea_1", idea_key: "IDEA-0004", round_id: "ird_aaaa", payee_id: "per_Rosa", status: "awaiting_payee", version: 2, shown_minor: 2000, final_minor: 2500, currency: "usd",
  committed_by: "per_Owner", committed_at: 0, payee_ready_by: 0, release_confirmed_at: null, transferred_at: null, payout_status: null, review_reason: null, refund_status: null, ...over,
});
const rewards = (over: Record<string, unknown> = {}) => ({ ok: true as const, data: { switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: true, close: false }, ...over } });

beforeEach(() => {
  setUrl("/w/ws_1/ideas/rewards");
  replies.clear();
  me = "per_Owner";
  replies.set(`${BASE}/settings`, { ok: true, data: { enabled: true, can: {} } });
});
afterEach(() => vi.unstubAllGlobals());

describe("Rewards for ideas, for the room's owner", () => {
  it("shows the funded round's figures as the room computed them, the promised rewards, and Close", async () => {
    replies.set(`${BASE}/rewards`, rewards({ round: round(), owed: [owed()], can: { open: false, close: true } }));
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Rewards for ideas" })).toBeInTheDocument();
    expect(screen.getByText("Test mode")).toBeInTheDocument();
    const facts = screen.getByRole("region", { name: "This round" });
    expect(facts).toHaveTextContent("Reward$20 for each accepted idea");
    expect(facts).toHaveTextContent("Promised$25");
    expect(facts).toHaveTextContent("Set aside$20 for ideas nobody has decided on");
    expect(facts).toHaveTextContent("Left to promise$55");
    const list = screen.getByRole("list", { name: "Promised rewards" });
    expect(list).toHaveTextContent("Rosa Kim · $25 (raised from $20)");
    expect(list).toHaveTextContent("$25 · Waiting for payouts");
    expect(within(list).getByRole("link", { name: "IDEA-0004" })).toHaveAttribute("href", "/w/ws_1/ideas?idea=idea_1");
    expect(screen.queryByRole("form", { name: "Open a funded round" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close the round…" }));
    expect(screen.getByRole("group", { name: "Close the round?" })).toHaveTextContent("What isn't promised comes back to you as one refund. The $25 promised is still paid.");
    expect(screen.getByRole("group", { name: "Close the round?" })).not.toHaveTextContent("$75");
  });

  it("closes at the round's version and says the refund is only requested", async () => {
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      // The server's refund ($60) differs from funded minus promised ($75): the page says the server's (the 1170 review, L1).
      return new Response(JSON.stringify(round({ status: "closed", refund_minor: 6000, refund_status: "requested" })), { status: 200 });
    });
    replies.set(`${BASE}/rewards`, rewards({ round: round(), can: { open: false, close: true } }));
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Close the round…" }));
    await userEvent.click(screen.getByRole("button", { name: "Close and refund" }));
    expect(sent).toEqual([{ url: `${BASE}/rounds/ird_aaaa/close`, body: { version: 4 } }]);
    expect(await screen.findByText("Closed. Refund of $60 requested; it shows Refunded once Stripe confirms.")).toBeInTheDocument();
    expect(screen.queryByText(/\$75/)).toBeNull();
  });

  it("waits for Stripe while the Checkout page is open, and opens nothing else", async () => {
    replies.set(`${BASE}/rewards`, rewards({ round: round({ status: "checkout_open", funded_minor: 0, funded_at: null }), can: { open: false, close: false } }));
    await show();
    expect(screen.getByRole("region", { name: "Waiting for Stripe" })).toHaveTextContent("$100 on Stripe's Checkout page. The round opens when Podster reads that the payment went through");
    expect(screen.queryByRole("button", { name: /Fund through Stripe|Close the round/ })).toBeNull();
  });

  it("keeps the form inert while idea rewards are switched off, and still shows what's settling", async () => {
    replies.set(`${BASE}/rewards`, rewards({ switched_on: false, can: { open: false, close: false }, ended_rounds: [round({ status: "closed", closed_at: null, refund_minor: 7500, refund_status: "requested" })] }));
    await show();
    expect(screen.getByText("Idea rewards are switched off on Podster.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Last round" })).toHaveTextContent("$75 refund requested");
    expect(screen.getByRole("button", { name: "Fund through Stripe" })).toBeDisabled();
  });

  it("opens Stripe's Checkout only at an address the contract allows, after checking the figures", async () => {
    const sent: { url: string; body: unknown }[] = [];
    const tab = { closed: false, opener: {}, close: vi.fn(), location: { replace: vi.fn() } };
    vi.stubGlobal("open", () => tab);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_1", expires_at: 1, round: round({ status: "checkout_open" }) }), { status: 200 });
    });
    replies.set(`${BASE}/rewards`, rewards());
    await show();
    const base = screen.getByRole("textbox", { name: /Reward for each accepted idea/ });
    await userEvent.clear(base);
    await userEvent.type(base, "200");
    await userEvent.click(screen.getByRole("button", { name: "Fund through Stripe" }));
    expect(screen.getByRole("alert")).toHaveTextContent("A reward is $5 to $100 in this pilot.");
    expect(sent).toEqual([]);
    await userEvent.clear(base);
    await userEvent.type(base, "10");
    await userEvent.click(screen.getByRole("button", { name: "Fund through Stripe" }));
    expect(sent).toEqual([{ url: `${BASE}/rounds`, body: { base_minor: 1000, budget_minor: 10000 } }]);
    expect(tab.location.replace).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_test_1");
    expect(await screen.findByText("Stripe Checkout opened in a new tab, in test mode. Podster never sees your card.")).toBeInTheDocument();
  });

  it("follows no address outside Stripe's Checkout", async () => {
    const tab = { closed: false, opener: {}, close: vi.fn(), location: { replace: vi.fn() } };
    vi.stubGlobal("open", () => tab);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ url: "https://evil.example/pay", expires_at: 1, round: round({ status: "checkout_open" }) }), { status: 200 }));
    replies.set(`${BASE}/rewards`, rewards());
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Fund through Stripe" }));
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalled();
    expect(await screen.findByText("Couldn't open Stripe's page. Nothing was paid.")).toBeInTheDocument();
  });
});

describe("Rewards for ideas, in a public room (the 1170 review, L3)", () => {
  it("tells the owner it's for private workrooms only instead of offering a fund form", async () => {
    replies.set(`${BASE}/rewards`, rewards({ can: { open: false, close: false } }));
    replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { visibility: "public" } });
    await show();
    expect(screen.getByText(/Private workrooms only: this workroom is public, so no round can be opened here./)).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Open a funded round" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fund through Stripe" })).toBeNull();
  });
});

describe("Rewards for ideas, for anyone else", () => {
  it("tells a triager the page is the owner's", async () => {
    me = "per_Ana";
    replies.set(`${BASE}/rewards`, { ok: false, status: 403, code: "not_allowed" });
    await show();
    expect(screen.getByText(/Only the workroom's owner funds rewards and sees this page./)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says rewards aren't available where the API answers rewards_off", async () => {
    replies.set(`${BASE}/rewards`, { ok: false, status: 404, code: "rewards_off" });
    await show();
    expect(screen.getByText("Idea rewards aren't available in this workroom.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
