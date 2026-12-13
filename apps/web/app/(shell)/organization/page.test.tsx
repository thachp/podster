import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({ working: "org_personal", orgs: [] as unknown[], ownerless: null as unknown, asked: [] as string[], agents: [] as unknown[], audit: { ok: true, data: { entries: [] } } as unknown, cards: [] as unknown[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/oversight/ownerless") return state.ownerless;
    if (path === "/api/orgs/org_a/members") return { ok: true, data: { members: [{ person_id: "per_me", role: "admin", created_at: 0, name: "Pat" }, { person_id: "per_a", role: "member", created_at: 0, name: "In Acme" }] } };
    if (path.endsWith("/members")) return { ok: true, data: { members: [{ person_id: "per_me", role: "admin", created_at: 0, name: "Pat" }, { person_id: "per_other", role: "member", created_at: 0, name: "Not offered" }] } };
    if (path.endsWith("/invitations")) return { ok: true, data: { invitations: [] } };
    if (path === "/api/agents") return { ok: true, data: { agents: state.agents } };
    if (path === "/api/v1/workspaces/cards") return { ok: true, data: { workspaces: state.cards } };
    if (path.endsWith("/audit")) return state.audit;
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_me", org_id: state.working, orgs: ["org_personal"], admin_orgs: ["org_personal"] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: state.orgs } }),
}));

const { default: OrganizationSettings } = await import("./page");
const show = async (query: Record<string, string> = {}) => render((await OrganizationSettings({ searchParams: Promise.resolve(query) })) as ReactElement);
/** The page shows the organization the person is working in, which Working in switches (issue 740). */
const showWorkingIn = async (org: string, query: Record<string, string> = {}) => {
  state.working = org;
  return show(query);
};
const personal = { id: "org_personal", name: "Pat", personal: 1, role: "admin" };
const OWNERLESS = "/api/v1/oversight/ownerless";
const TITLE = "Workrooms whose owner left";

describe("workrooms whose owner left, on the organization page", () => {
  beforeEach(() => {
    setUrl("/organization");
    state.asked.length = 0;
    state.working = "org_personal";
    state.orgs = [personal];
    state.ownerless = { ok: true, data: { rooms: [], truncated: false } };
    state.agents = [];
    state.cards = [];
    state.audit = { ok: true, data: { entries: [] } };
  });

  it("isn't shown or asked for by someone who only administers their personal organization", async () => {
    await show();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(state.asked).not.toContain(OWNERLESS);
  });

  it("isn't shown or asked for by a plain member of a team organization", async () => {
    state.orgs = [personal, { id: "org_a", name: "Acme", personal: 0, role: "member" }];
    await show();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(state.asked).not.toContain(OWNERLESS);
  });

  it("is shown to an admin of a team organization, with its empty state", async () => {
    state.orgs = [personal, { id: "org_a", name: "Acme", personal: 0, role: "admin" }];
    await show();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.getByText("No workrooms are waiting for a new owner.")).toBeInTheDocument();
  });

  it("shows a failed read as a failure", async () => {
    state.orgs = [personal, { id: "org_a", name: "Acme", personal: 0, role: "admin" }];
    state.ownerless = { ok: false, status: 500, code: "internal" };
    await show();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.queryByText("No workrooms are waiting for a new owner.")).toBeNull();
    expect(screen.getAllByText(/Couldn't refresh/).length).toBeGreaterThan(0);
  });

  it("only offers people from team organizations this person administers", async () => {
    state.orgs = [personal, { id: "org_a", name: "Acme", personal: 0, role: "admin" }, { id: "org_b", name: "Beta", personal: 0, role: "member" }];
    state.ownerless = { ok: true, data: { rooms: [{ workspace_id: "ws_1", workspace_name: "Room", owner: "per_gone", left_at: 0 }], truncated: false } };
    await show();
    expect(screen.getByLabelText("New owner")).toBeInTheDocument();
    expect(state.asked).toContain("/api/orgs/org_a/members");
    expect(state.asked).not.toContain("/api/orgs/org_b/members");
    expect(screen.getAllByRole("option", { hidden: true }).map((option) => option.textContent)).toEqual(["Choose someone", "per_me · You", "per_a · In Acme"]);
  });
});

describe("the organization's own sections", () => {
  const acme = { id: "org_a", name: "Acme\u202E", personal: 0, role: "admin" };
  const card = (external: boolean) => ({ goal: null, goal_cut: false, external, roles: { count: 0, with_openings: 0, listed: [] } });
  beforeEach(() => {
    setUrl("/organization");
    state.asked.length = 0;
    state.working = "org_personal";
    state.orgs = [personal, acme];
    state.ownerless = { ok: true, data: { rooms: [], truncated: false } };
    state.agents = [{ id: "agt_menu", name: "Menu Agent", org_id: "org_a", revoked_at: null }, { id: "agt_elsewhere", name: "Elsewhere", org_id: "org_personal", revoked_at: null }];
    state.cards = [
      { workspace_id: "ws_1", workspace_name: "Order tracker", role: "owner", org_id: "org_a", card: card(false) },
      { workspace_id: "ws_2", workspace_name: "Partner room", role: "guest", org_id: "org_a", card: card(true) },
      { workspace_id: "ws_3", workspace_name: "Notes", role: "owner", org_id: "org_personal", card: card(false) },
    ];
    state.audit = { ok: true, data: { entries: [{ id: "oau_1", actor_id: "per_me", action: "member.role_changed", target_id: "per_a", role: "admin", created_at: Date.UTC(2026, 10, 28, 9, 12) }, { id: "oau_2", actor_id: "per_a", action: "member.removed", target_id: "per_a", role: "member", created_at: 0 }, { id: "oau_3", actor_id: "per_me", action: "workroom_invitation.declined", target_id: "inv_declined", role: null, created_at: 0 }] } };
  });

  it("shows the name as its whole profile: no web address, website or logo (decision 260)", async () => {
    await showWorkingIn("org_a");
    expect(screen.getByRole("heading", { level: 1, name: "Acme" })).toBeInTheDocument();
    const profile = screen.getByRole("region", { name: "Profile" });
    expect(profile).toHaveTextContent("NameAcme");
    expect(screen.queryByText(/web address|website|logo/i)).toBeNull();
  });

  it("lists the workrooms it owns that the viewer is in, leaving out another organization's", async () => {
    await showWorkingIn("org_a");
    const rooms = screen.getByRole("region", { name: /^Workrooms.*the ones you're in$/ });
    expect(rooms).toHaveTextContent("Order tracker");
    expect(rooms).not.toHaveTextContent("Partner room");
    expect(rooms).not.toHaveTextContent("Notes");
  });

  it("lets an admin open each of its agents' inboxes, and only its own agents", async () => {
    await showWorkingIn("org_a");
    const agents = screen.getByRole("region", { name: "Agents it runs" });
    expect(screen.getByRole("link", { name: "Menu Agent" })).toHaveAttribute("href", "/organizations/org_a/agents/agt_menu");
    expect(agents).not.toHaveTextContent("Elsewhere");
  });

  it("wires What happened to the audit log, in Podster's words, naming only its own people", async () => {
    await showWorkingIn("org_a");
    expect(state.asked).toContain("/api/orgs/org_a/audit");
    const history = screen.getByRole("list", { name: "What happened, newest first" });
    expect(history).toHaveTextContent("Made an admin by Pat");
    expect(history).toHaveTextContent("per_a");
    expect(history).toHaveTextContent("Left the organization by In Acme");
    expect(history).toHaveTextContent("Declined a workroom's invitation by Pat");
  });

  it("asks a member for neither the audit log nor the agents, and shows neither", async () => {
    state.orgs = [personal, { ...acme, role: "member" }];
    await showWorkingIn("org_a");
    expect(state.asked).not.toContain("/api/orgs/org_a/audit");
    expect(state.asked).not.toContain("/api/agents");
    expect(screen.queryByRole("region", { name: "Agents it runs" })).toBeNull();
    expect(screen.queryByRole("region", { name: "What happened" })).toBeNull();
  });

  it("shows a failed audit read as a failure, not as nothing happened", async () => {
    state.audit = { ok: false, status: 503, code: "unavailable" };
    await showWorkingIn("org_a");
    expect(screen.queryByText(/Nothing yet/)).toBeNull();
    expect(screen.getByRole("region", { name: "What happened" })).toHaveTextContent("Couldn't refresh.");
  });

  it("shows only the organization the person is working in, with no tabs between organizations, and links to Create an organization", async () => {
    await showWorkingIn("org_a");
    expect(screen.getByRole("heading", { level: 1, name: "Acme" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Your organizations" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Personal" })).toBeNull();
    expect(screen.getByText("Switch the organization you're working in from your account menu.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an organization" })).toHaveAttribute("href", "/organizations/new");
  });

  it("follows Working in: the same address shows Personal while working there, reading only Personal's people", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Personal" })).toBeInTheDocument();
    expect(state.asked).toContain("/api/orgs/org_personal/members");
    expect(state.asked).not.toContain("/api/orgs/org_a/members");
  });

  it("offers to switch when a link names another of the person's organizations, and shows only the current one", async () => {
    await show({ org: "org_a" });
    expect(screen.getByRole("heading", { level: 1, name: "Personal" })).toBeInTheDocument();
    expect(screen.getByText("You're working in Personal. Switch to Acme to see its people and settings.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch to Acme" })).toBeInTheDocument();
    expect(state.asked).not.toContain("/api/orgs/org_a/members");
    expect(state.asked).not.toContain("/api/orgs/org_a/audit");
  });

  it("switching from that offer only sets a selector, then drops the organization from the address", async () => {
    await show({ org: "org_a" });
    await userEvent.click(screen.getByRole("button", { name: "Switch to Acme" }));
    expect(document.cookie).toContain("podster-org=org_a");
    expect(currentUrl()).toBe("/organization");
    // A refresh, not only a navigation, so the shell's account menu renders again and names the organization switched to.
    expect(routerCalls.refresh).toBe(1);
    document.cookie = "podster-org=; max-age=0; path=/";
  });

  it("offers nothing for an organization the person isn't in, or the one they're already in", async () => {
    await show({ org: "org_nope" });
    expect(screen.queryByRole("button", { name: /^Switch to/ })).toBeNull();
    await showWorkingIn("org_a", { org: "org_a" });
    expect(screen.queryByRole("button", { name: /^Switch to/ })).toBeNull();
  });
});

describe("deleting the organization, on its page (decision 278)", () => {
  const SECTION = "Delete organization";
  beforeEach(() => {
    setUrl("/organization");
    state.asked.length = 0;
    state.working = "org_personal";
    state.ownerless = { ok: true, data: { rooms: [], truncated: false } };
    state.agents = [];
    state.cards = [];
    state.audit = { ok: true, data: { entries: [] } };
  });

  it("is offered to the person the gateway says the rule allows", async () => {
    state.orgs = [personal, { id: "org_a", name: "Acme", personal: 0, role: "admin", can_delete: 1 }];
    await showWorkingIn("org_a");
    expect(screen.getByRole("heading", { name: SECTION })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete organization…" })).toBeInTheDocument();
  });

  it("isn't offered to another admin, a member, or anyone in their personal organization", async () => {
    for (const org of [
      { id: "org_a", name: "Acme", personal: 0, role: "admin", can_delete: 0 },
      { id: "org_a", name: "Acme", personal: 0, role: "member", can_delete: 0 },
    ]) {
      state.orgs = [personal, org];
      const { unmount } = await showWorkingIn("org_a");
      expect(screen.queryByRole("heading", { name: SECTION })).toBeNull();
      unmount();
    }
    state.orgs = [{ ...personal, can_delete: 1 }];
    await show();
    expect(screen.queryByRole("heading", { name: SECTION })).toBeNull();
  });

  it("says the owner's words once it's deleted", async () => {
    state.orgs = [personal];
    await show({ deleted: "1" });
    expect(screen.getAllByRole("status").some((node) => node.textContent?.startsWith("Your organization is deleted now, and nothing can act for it."))).toBe(true);
  });
});
