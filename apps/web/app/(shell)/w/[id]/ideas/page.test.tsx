import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Server components, called and their result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const asked: string[] = [];
let room: Record<string, unknown>;
let me = "per_Owner";

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    asked.push(path);
    return replies.get(path) ?? replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: me, orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room, isArchived: (r: { status: string }) => r.status === "archived" }));

const { default: Ideas } = await import("./page");
const BASE = "/api/v1/workspaces/ws_1/ideas";
const show = async (query: Record<string, string> = {}) => render(await Ideas({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve(query) }));

const settings = (over: Record<string, unknown> = {}, can: Record<string, boolean> = {}) => ({ ok: true as const, data: { enabled: true, monthly_limit: 3, sent_this_month: 1, remaining: 2, resets_at: Date.UTC(2027, 0, 1), blocked: false, blocks: [], ...over, can: { submit: true, triage: true, switch: true, block: true, ...can } } });
const summary = (n: number, extra: object = {}) => ({ id: `idea_${n}`, key: `IDEA-000${n}`, title: `Idea ${n}`, status: "new", submitter_id: "per_Rosa", version: 1, created_at: Date.UTC(2026, 10, n), updated_at: 0, archived_at: null, erased: false, ...extra });
const list = (ideas: object[]) => ({ ok: true as const, data: { ideas, next_before: null, enabled: true, can: { submit: true, triage: true } } });

beforeEach(() => {
  setUrl("/w/ws_1/ideas");
  replies.clear();
  asked.length = 0;
  me = "per_Owner";
  room = { id: "ws_1", name: "Order tracker", owner: "per_Owner", owner_name: "Elena Lopez", status: "active", policy_version: 3, members: [{ principal_id: "per_Rosa", kind: "person", org_id: "org_b", role: "guest", name: "Rosa Kim" }] };
});

describe("Ideas, for someone who triages", () => {
  it("opens on the inbox's new ideas, naming who sent each and linking each to its Sheet", async () => {
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([summary(2), summary(1, { status: "accepted" })]));
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Ideas" })).toBeInTheDocument();
    const tabs = screen.getByRole("navigation", { name: "Ideas" });
    expect(within(tabs).getByRole("link", { name: "Inbox · 1 new" })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).getByRole("link", { name: "Your ideas" })).toHaveAttribute("href", "/w/ws_1/ideas?tab=mine");
    const rows = within(screen.getByRole("list", { name: "Ideas" })).getAllByRole("link");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("IDEA-0002");
    expect(rows[0]).toHaveTextContent("Rosa Kim · guest · sent 2026-11-02");
    expect(rows[0]).toHaveAttribute("href", "/w/ws_1/ideas?idea=idea_2");
    expect(screen.getByRole("button", { name: "Send an idea" })).toBeInTheDocument();
  });

  it("labels an agent's idea as an agent's, through MCP (issue 952)", async () => {
    room = { ...room, members: [...(room.members as object[]), { principal_id: "agt_coder", kind: "agent", org_id: "org_a", role: "member" }] };
    replies.set("/api/agents", { ok: true, data: { agents: [{ id: "agt_coder", name: "Coding Agent" }] } });
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([summary(4, { submitter_id: "agt_coder", submitter_kind: "agent" })]));
    await show();
    const rows = within(screen.getByRole("list", { name: "Ideas" })).getAllByRole("link");
    expect(rows[0]).toHaveTextContent("Coding Agent · agent, through MCP · sent 2026-11-04");
  });

  it("reads the archived ones only when asked, and lists who's blocked with Unblock", async () => {
    replies.set(`${BASE}/settings`, settings({ blocks: [{ person_id: "per_Rosa", blocked_by: "per_Owner", blocked_at: 1 }] }));
    replies.set(`${BASE}?view=archived&limit=100`, list([summary(3, { status: "rejected", archived_at: 5 })]));
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    await show({ show: "archived" });
    expect(asked).toContain(`${BASE}?view=archived&limit=100`);
    expect(within(screen.getByRole("list", { name: "Ideas" })).getByRole("link")).toHaveTextContent("Rejected · archived");
    const blocked = screen.getByRole("region", { name: "Blocked from sending ideas" });
    expect(blocked).toHaveTextContent("Rosa Kim");
    expect(within(blocked).getByRole("button", { name: "Unblock" })).toBeInTheDocument();
  });

  it("says Ideas is off and links the owner to Settings, while pending ones can still be decided", async () => {
    replies.set(`${BASE}/settings`, settings({ enabled: false }, { submit: false }));
    replies.set(`${BASE}?view=inbox&limit=100`, list([summary(2)]));
    await show();
    expect(screen.getByText(/New ideas are refused. Everything sent stays, and you can still decide on the new one./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Turn on in Settings" })).toHaveAttribute("href", "/w/ws_1/settings");
    expect(screen.queryByRole("button", { name: "Send an idea" })).toBeNull();
  });
});

describe("Ideas, for a guest who sends them", () => {
  beforeEach(() => {
    me = "per_Rosa";
    room = { ...room, policy_version: null };
  });

  it("shows only their own ideas, the month's line, and no inbox or reward", async () => {
    replies.set(`${BASE}/settings`, settings({}, { triage: false, switch: false, block: false }));
    replies.set(`${BASE}?view=mine&limit=100`, list([summary(4)]));
    await show({ tab: "inbox" });
    expect(asked.some((path) => path.includes("view=inbox"))).toBe(false);
    expect(screen.queryByRole("navigation", { name: "Ideas" })).toBeNull();
    const row = within(screen.getByRole("list", { name: "Ideas" })).getByRole("link");
    expect(row).toHaveTextContent("Waiting for review");
    expect(row).not.toHaveTextContent("Rosa Kim");
    expect(screen.getByText("2 of 3 ideas left this month.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "your profile" })).toHaveAttribute("href", "/profiles/people/per_Rosa?room=ws_1");
    expect(document.body.textContent).not.toMatch(/reward/i);
  });

  it("offers no Send while they're blocked, and a disabled one once the month is used", async () => {
    replies.set(`${BASE}/settings`, settings({ blocked: true }, { submit: false, triage: false, switch: false, block: false }));
    replies.set(`${BASE}?view=mine&limit=100`, list([]));
    const first = await show();
    expect(screen.queryByRole("button", { name: /Send an idea|No ideas left/ })).toBeNull();
    expect(screen.getByText("You can't send ideas in this workroom. The ones you sent stay here.")).toBeInTheDocument();
    first.unmount();
    replies.set(`${BASE}/settings`, settings({ remaining: 0, sent_this_month: 3 }, { submit: false, triage: false, switch: false, block: false }));
    await show();
    expect(screen.getByRole("button", { name: "No ideas left this month" })).toBeDisabled();
  });

  it("opens an idea it can't see as not found, saying nothing about it", async () => {
    replies.set(`${BASE}/settings`, settings({}, { triage: false, switch: false, block: false }));
    replies.set(`${BASE}?view=mine&limit=100`, list([]));
    replies.set(`${BASE}/idea_9`, { ok: false, status: 404, code: "idea_not_found" });
    await show({ idea: "idea_9" });
    expect(await screen.findByText(/That idea isn't one you can open./)).toBeInTheDocument();
  });
});

describe("Ideas, while idea rewards are off or on (slice R8)", () => {
  it("shows the owner no Rewards link while the API says rewards are off with nothing to settle", async () => {
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: false, round: null, ended_rounds: [], owed: [], can: { open: false, close: false } } });
    await show();
    expect(screen.queryByRole("link", { name: "Rewards" })).toBeNull();
    expect(asked).not.toContain(`${BASE}/rewards/offer`);
  });

  it("links the owner to Rewards while they're on", async () => {
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: true, close: false } } });
    await show();
    expect(screen.getByRole("link", { name: "Rewards" })).toHaveAttribute("href", "/w/ws_1/ideas/rewards");
  });

  it("tells a sender the reward on offer under Your ideas, and never asks for the owner's figures", async () => {
    me = "per_Rosa";
    room = { ...room, policy_version: null };
    replies.set(`${BASE}/settings`, settings({}, { triage: false, switch: false, block: false }));
    replies.set(`${BASE}?view=mine&limit=100`, list([]));
    replies.set(`${BASE}/rewards/offer`, { ok: true, data: { state: "offered", amount_minor: 2000, currency: "usd" } });
    await show();
    expect(screen.getByText("$20 for an idea that's accepted, fixed when you send it. Only accepted ideas are paid.")).toBeInTheDocument();
    expect(asked).not.toContain(`${BASE}/rewards`);
  });
  const sendForm = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    return screen.findByRole("form", { name: "Send an idea" });
  };

  it("tells the owner nothing is paid for their ideas while rewards are on, with no round open", async () => {
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: true, close: false } } });
    await show();
    expect(await sendForm()).toHaveTextContent("Nothing is paid for ideas from the owner or a human admin.");
    expect(asked).not.toContain(`${BASE}/rewards/offer`);
  });

  const asAdmin = () => {
    me = "per_Admin";
    room = { ...room, members: [...(room.members as object[]), { principal_id: "per_Admin", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
  };

  it("tells a human admin the same from their own offer, and never asks for the owner's figures", async () => {
    asAdmin();
    replies.set(`${BASE}/settings`, settings({}, { switch: false }));
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    replies.set(`${BASE}/rewards/offer`, { ok: true, data: { state: "not_eligible", amount_minor: null, currency: "usd" } });
    await show();
    const form = await sendForm();
    expect(form).toHaveTextContent("Nothing is paid for ideas from the owner or a human admin.");
    expect(form.textContent).not.toMatch(/owes you nothing/);
    expect(asked).not.toContain(`${BASE}/rewards`);
  });

  const fullIdea = (reward: object) => ({
    ok: true as const,
    data: {
      ...summary(1), description: "Let me search by name.", reject_reason: null, erased_at: null, archived_by: null, task: null, duplicate_of: null, history: [],
      can: { edit: false, withdraw: false, erase: false, triage: true, reopen: false, archive: false }, reward,
    },
  });
  const adminOpens = async (reward: object) => {
    asAdmin();
    replies.set(`${BASE}/settings`, settings({}, { switch: false }));
    replies.set(`${BASE}?view=inbox&limit=100`, list([summary(1)]));
    replies.set(`${BASE}/rewards/offer`, { ok: true, data: { state: "not_eligible", amount_minor: null, currency: "usd" } });
    replies.set(`${BASE}/idea_1`, fullIdea(reward));
    await show({ idea: "idea_1" });
    return screen.findByRole("region", { name: "Reward" });
  };

  it("lets a human admin raise a set-aside reward from their own not_eligible offer, with none of the owner's figures", async () => {
    const part = await adminOpens({ state: "set_aside", shown_minor: 2000, currency: "usd", round_id: "ird_1", reward: null });
    expect(part).toHaveTextContent("$20 if it's accepted. Shown to Rosa when it was sent. You can raise it when you accept, never lower it.");
    await userEvent.click(screen.getByRole("button", { name: "Accept…" }));
    expect(screen.getByRole("textbox", { name: /Reward if you accept/ })).toHaveValue("20");
    expect(screen.getByText(/Raising it uses what's left in the round, up to \$100 an idea./)).toBeInTheDocument();
    expect(asked).not.toContain(`${BASE}/rewards`);
  });

  it("never offers a human admin a reward to add to an idea that reopened with none", async () => {
    const part = await adminOpens({ state: "ended_on_reopen", shown_minor: 2000, currency: "usd", round_id: "ird_1", reward: null });
    expect(part).toHaveTextContent("No reward: it reopened when the round couldn't set the $20 aside again.");
    await userEvent.click(screen.getByRole("button", { name: "Accept…" }));
    expect(screen.queryByRole("textbox", { name: /reward/i })).toBeNull();
    expect(asked).not.toContain(`${BASE}/rewards`);
  });

  it("says nothing about rewards to the owner while they're off", async () => {
    replies.set(`${BASE}/settings`, settings());
    replies.set(`${BASE}?view=inbox&limit=100`, list([]));
    replies.set(`${BASE}/rewards`, { ok: true, data: { switched_on: false, round: null, ended_rounds: [], owed: [], can: { open: false, close: false } } });
    await show();
    expect((await sendForm()).textContent).not.toMatch(/Nothing is paid|reward/i);
  });
});
