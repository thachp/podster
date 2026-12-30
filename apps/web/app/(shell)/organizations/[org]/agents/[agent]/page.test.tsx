import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";
import { onTab } from "./inbox-model";

const replies = new Map<string, GatewayResult<unknown>>();
const queries = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    queries.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Bakery", personal: 0, role: "admin" }] } }),
}));

const { default: OrganizationAgent } = await import("./page");

const AGENT = "agt_menu";
const event = (seq: number, extra: object = {}) => ({ seq, event_id: `evt_${seq}`, workspace_id: "ws_bp", type: "task.offered", task_id: `tsk_${seq}`, actor_id: "per_owner", created_at: Date.UTC(2026, 10, 28, 15, 12), ...extra });
const show = async (org = "org_a", agent = AGENT) => render((await OrganizationAgent({ params: Promise.resolve({ org, agent }) })) as ReactElement);

beforeEach(() => {
  setUrl(`/organizations/org_a/agents/${AGENT}`);
  replies.clear();
  queries.length = 0;
  replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_a", name: "Menu ‮Agent", generation: 1, status: "active", inbox_unread: 1, wake: null } });
  replies.set(`/api/v1/agents/${AGENT}/inbox`, { ok: true, data: { events: [event(3), event(2, { type: "task.changes_requested" }), event(1, { task_id: null, type: "member.added" })], acked_seq: 2, unread: 1, dropped: 0, next_before: null } });
  replies.set(`/api/v1/agents/${AGENT}/rooms`, { ok: true, data: { rooms: [{ workspace_id: "ws_bp", workspace_name: "Bakery preorders", role: "member", status: "active", left: false }], truncated: false } });
});

describe("an agent the organization owns, for its admins", () => {
  it("shows its whole inbox as IDs, type and time, never a message", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Menu Agent" })).toBeInTheDocument();
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("tsk_3")).toBeInTheDocument();
    expect(within(rows[0]).getByText("evt_3")).toBeInTheDocument();
    expect(within(rows[0]).getByText("ws_bp")).toBeInTheDocument();
    expect(within(rows[0]).getByText("per_owner")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Offered")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Waiting")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Handled")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Nov 28, 3:12 PM UTC")).toBeInTheDocument();
    // Never orange: nothing here is the viewer's decision.
    expect(document.querySelector('[data-meaning="needs-you"]')).toBeNull();
    expect(screen.getByText("Bakery preorders")).toBeInTheDocument();
    expect(queries.filter((path) => path.includes("/inbox"))).toEqual([`/api/v1/agents/${AGENT}/inbox?order=newest&limit=20`]);
    expect(queries.some((path) => path.includes("ack"))).toBe(false);
  });

  it("narrows to Waiting and Handled by the agent's own cursor, with real tabs", async () => {
    await show();
    await userEvent.click(screen.getByRole("tab", { name: "Waiting" }));
    expect(screen.getByRole("tab", { name: "Waiting" })).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([expect.stringContaining("evt_3")]);
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Handled" })).toHaveFocus();
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
    expect(onTab([event(5), event(4)], 4, "handled").map((e) => e.seq)).toEqual([4]);
  });

  it("is the same not-found page for a refused agent, another organization's agent and a bad ID (decision 31)", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: false, status: 403, code: "not_allowed" });
    await expect(show()).rejects.toBeInstanceOf(NotFoundSignal);
    replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_other", name: "X", generation: 1, status: "active", inbox_unread: 0, wake: null } });
    await expect(show()).rejects.toBeInstanceOf(NotFoundSignal);
    await expect(show("org_a", "../me")).rejects.toBeInstanceOf(NotFoundSignal);
    await expect(show("nope", AGENT)).rejects.toBeInstanceOf(NotFoundSignal);
    // A refused agent's inbox is never asked for.
    expect(queries.some((path) => path.includes("/inbox"))).toBe(false);
  });

  it("shows an outage as a failure, not as not-found", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: false, status: 503, code: "unavailable" });
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
  });

  it("offers no way to act for the agent: no pause, answer or acknowledge", async () => {
    await show();
    expect(screen.queryByRole("button", { name: /pause|answer|mark|acknowledge/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Manage connection" })).toHaveAttribute("href", `/agents?agent=${AGENT}`);
  });

  it("ruling 118: shows the agent's self-reported configured model to its organization's admins, as text, labelled", async () => {
    const at = Date.now() - 60_000;
    replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_a", name: "Menu Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, paired: true, configured_model: { provider: "openai", model: "gpt-6-luna", version: null, source: "runner", reported_at: at, changed_at: at } } });
    await show();
    const section = screen.getByRole("region", { name: "Configured model (self-reported)" });
    expect(section).toHaveTextContent("OpenAI · gpt-6-luna · version not reported");
    expect(section).toHaveTextContent("Reported by its Runner,");
    expect(section).toHaveTextContent("You see it as an admin of Bakery. Workrooms never do.");
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("ruling 118: says Couldn't load when the read didn't carry it, never Not reported", async () => {
    await show();
    expect(screen.getByRole("region", { name: "Configured model (self-reported)" })).toHaveTextContent("Couldn't load");
  });

  it("rulings 122 and 124: shows its organization's admins the A2A endpoint with token and secret rotation", async () => {
    const endpoint = { url: "https://menu-agent.example/a2a", version: 1, enabled: true, consecutive_failures: 0, has_token: false, token_state: "none", set_at: 1, delivery: "offers", next_token_state: "none", next_expires_at: null, next_secret_state: "none", next_secret_expires_at: null, next_secret_answering: false };
    replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_a", name: "Menu Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, a2a_endpoint: endpoint } });
    await show();
    const section = screen.getByRole("heading", { name: "A2A endpoint" }).closest("section")!;
    expect(within(section).getByRole("button", { name: "Stage a new token" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Stage a new secret" })).toBeInTheDocument();
    expect(section).toHaveTextContent("Workrooms never see this endpoint.");
    expect(section.textContent).not.toContain("a2asec_");
  });

  it("rulings 122 and 124: shows no A2A endpoint when the agent read carries none", async () => {
    await show();
    expect(screen.queryByRole("heading", { name: "A2A endpoint" })).toBeNull();
  });

  it("keeps a secret shown once on screen when reading the agent again fails, and says it couldn't refresh", async () => {
    const endpoint = { url: "https://menu-agent.example/a2a", version: 1, enabled: true, consecutive_failures: 0, has_token: false, token_state: "none", set_at: 1, delivery: "offers", next_token_state: "none", next_expires_at: null, next_secret_state: "none", next_secret_expires_at: null, next_secret_answering: false };
    replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_a", name: "Menu Agent", generation: 1, status: "active", inbox_unread: 0, wake: null, a2a_endpoint: endpoint } });
    const secret = "a2asec_" + "e".repeat(64);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === `/api/agents/${AGENT}/a2a-endpoint` && init.method === "PUT") return Response.json({ ...endpoint, next_secret_state: "staged", next_secret_expires_at: Date.now() + 86_400_000, next_signing_secret: secret });
      return Response.json({ error: { code: "unavailable" } }, { status: 503 });
    }));
    await show();
    const section = screen.getByRole("heading", { name: "A2A endpoint" }).closest("section")!;
    await userEvent.click(within(section).getByRole("button", { name: "Stage a new secret" }));
    expect(await within(section).findByText(secret)).toBeInTheDocument();
    expect(await screen.findByText(/Couldn't refresh, so this may be out of date/)).toBeInTheDocument();
    expect(within(section).getByText(secret)).toBeInTheDocument();
    await userEvent.click(within(section).getByRole("button", { name: "I've copied it" }));
    expect(document.body.textContent).not.toContain(secret);
    vi.unstubAllGlobals();
  });
});

describe("its wake address (the architect's ruling of 2026-12-29, apps/demo's wakeOrgSection)", () => {
  const wakeSection = () => screen.getByRole("heading", { name: "Wake address" }).closest("section")!;
  const directory = (over: object = {}) => replies.set("/api/agents", { ok: true, data: { agents: [{ id: AGENT, org_id: "org_a", name: "Menu Agent", description: null, created_at: 1, revoked_at: null, archived_at: null, linked_by_you: true, ...over }], truncated: false } });

  it("shows its organization's admins the wake getAgent gives them, and reads the agent again after a set", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: true, data: { id: AGENT, org_id: "org_a", name: "Menu Agent", generation: 1, status: "active", inbox_unread: 0, paired: true, wake: { url: "https://menu.bakery.co/podster/wake", debounce: 300, enabled: false, last_sent_at: null, consecutive_failures: 3 } } });
    const secret = "whsec_" + "a".repeat(64);
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      sent.push(`${init.method ?? "GET"} ${url}`);
      if (url === `/api/agents/${AGENT}/wake` && init.method === "PUT") return Response.json({ url: "https://menu.bakery.co/new", debounce: 900, enabled: true, secret });
      return Response.json({ id: AGENT, org_id: "org_a", name: "Menu Agent", generation: 1, status: "active", inbox_unread: 0, wake: { url: "https://menu.bakery.co/new", debounce: 900, enabled: true, last_sent_at: null, consecutive_failures: 0 } });
    }));
    await show();
    const section = wakeSection();
    expect(section).toHaveTextContent("menu.bakery.co/…");
    expect(document.body.textContent).not.toContain("https://menu.bakery.co");
    expect(section).toHaveTextContent("Off after 3 failed sends in a row");
    expect(section).toHaveTextContent("Only admins of Bakery and the person who linked it see and change this.");
    await userEvent.click(within(section).getByRole("button", { name: "Set a new address" }));
    await userEvent.type(within(section).getByLabelText("Address"), "https://menu.bakery.co/new");
    await userEvent.click(within(section).getByRole("button", { name: "Set address" }));
    expect(await within(section).findByText(secret)).toBeInTheDocument();
    expect(await within(section).findByText("On · no failed sends")).toBeInTheDocument();
    expect(sent).toEqual([`PUT /api/agents/${AGENT}/wake`, `GET /api/agents/${AGENT}`]);
    await userEvent.click(within(section).getByRole("button", { name: "I've copied it" }));
    expect(document.body.textContent).not.toContain(secret);
    vi.unstubAllGlobals();
  });

  it("gives the person who linked it, who isn't an admin, the wake and nothing else, with no read", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: false, status: 404, code: "agent_not_found" });
    directory();
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Menu Agent" })).toBeInTheDocument();
    const section = wakeSection();
    expect(section).toHaveTextContent("Podster doesn't show an address set before.");
    expect(section).toHaveTextContent("Only you, as the person who linked it, and admins of Bakery see and change this.");
    expect(within(section).getByRole("button", { name: "Set an address" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("heading", { name: "A2A endpoint" })).toBeNull();
    expect(queries.some((path) => path.includes("/inbox") || path.includes("/rooms"))).toBe(false);
  });

  it("shows that person a set's secret once, and drops it for good", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: false, status: 404, code: "agent_not_found" });
    directory();
    const secret = "whsec_" + "b".repeat(64);
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      sent.push(`${init.method ?? "GET"} ${url}`);
      return Response.json({ url: "https://menu.bakery.co/marco", debounce: 900, enabled: true, secret });
    }));
    await show();
    const section = wakeSection();
    await userEvent.click(within(section).getByRole("button", { name: "Set an address" }));
    await userEvent.type(within(section).getByLabelText("Address"), "https://menu.bakery.co/marco");
    await userEvent.click(within(section).getByRole("button", { name: "Set address" }));
    expect(await within(section).findByText(secret)).toBeInTheDocument();
    expect(section).toHaveTextContent("On · set just now");
    expect(section).toHaveTextContent("menu.bakery.co/…");
    expect(document.body.textContent).not.toContain("/marco");
    // No read follows: getAgent answers this person 404.
    expect(sent).toEqual([`PUT /api/agents/${AGENT}/wake`]);
    await userEvent.click(within(section).getByRole("button", { name: "I've copied it" }));
    expect(document.body.textContent).not.toContain(secret);
    await userEvent.click(within(section).getByRole("button", { name: "Set a new address" }));
    expect(document.body.textContent).not.toContain(secret);
    vi.unstubAllGlobals();
  });

  it("is the not-found page for a member who didn't link it, once their link is gone, and for another organization's agent", async () => {
    replies.set(`/api/agents/${AGENT}`, { ok: false, status: 404, code: "agent_not_found" });
    directory({ linked_by_you: false });
    await expect(show()).rejects.toBeInstanceOf(NotFoundSignal);
    directory({ revoked_at: 5 });
    await expect(show()).rejects.toBeInstanceOf(NotFoundSignal);
    directory({ org_id: "org_other" });
    await expect(show()).rejects.toBeInstanceOf(NotFoundSignal);
  });
});
