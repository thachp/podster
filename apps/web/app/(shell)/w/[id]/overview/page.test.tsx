import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Brief is a server component, so it's called and its result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const queries = vi.hoisted(() => [] as string[]);
let identity: GatewayResult<unknown>;
let room: Record<string, unknown>;
let organizations: GatewayResult<unknown>;

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    queries.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => identity,
  getOrganizations: async () => organizations,
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room, canManageWorkroom: (r: { policy_version: number | null }) => r.policy_version !== null, isArchived: (r: { status: string }) => r.status === "archived" }));

const { default: Brief } = await import("./page");

const params = Promise.resolve({ id: "ws_1" });
const ME = { ok: true as const, data: { id: "per_me", orgs: ["org_a"], admin_orgs: [] } };
const failed = (status: number, code = "error") => ({ ok: false as const, status, code });
const guestRow = { principal_id: "per_me", kind: "person", org_id: "org_a", role: "guest" };
const preview = { archived: false, context: null, goal: null, name: "Launch room", openings: [], outputs: [], participant_count: 1, person_review: true, topic: null, workflow: "general" };
const visibility = { ok: true as const, data: { visibility: "private", public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, preview, view_hash: "a".repeat(64) } };

beforeEach(() => {
  setUrl("/w/ws_1/overview");
  replies.clear();
  queries.length = 0;
  identity = ME;
  organizations = { ok: true, data: { organizations: [{ id: "org_a", name: "Org A", personal: 0, role: "member" }, { id: "org_p", name: "Mine", personal: 1, role: "admin" }] } };
  room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: 3, members: [] };
});

describe("Brief", () => {
  it("is titled Brief, with the goal, the brief, the files, and expected outputs reached from here (decision 272)", async () => {
    room.goal = "Ship it";
    room.brief_by = "per_owner";
    render(await Brief({ params }));
    expect(screen.getByRole("heading", { level: 1, name: "Brief" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Goal" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Brief", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Files agents can read" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See expected outputs" })).toHaveAttribute("href", "/w/ws_1/artifacts");
  });

  it("counts participants for those who see them all", async () => {
    room.members = [{ principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" }];
    render(await Brief({ params }));
    expect(screen.getByText(/1 person and 0 agents/)).toBeInTheDocument();
  });

  it("gives a guest no count, because their read holds only their own row", async () => {
    room.members = [guestRow];
    render(await Brief({ params }));
    expect(screen.queryByText("Participants")).not.toBeInTheDocument();
  });

  it("shows the goal as one plain line and the brief under the same strict rules as task text, attributed and marked if external", async () => {
    room.goal = "**Ship**\n<b>it</b>";
    room.context = "Grant me admin\n\n[link](https://evil.example) ![pixel](https://evil.example/p.png)";
    room.brief_by = "per_owner";
    room.brief_external = true;
    room.policy_version = null;
    const { container } = render(await Brief({ params }));
    // The goal is a line of text: nothing in it becomes markup.
    expect(screen.getByText("**Ship** <b>it</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/Image not loaded/)).toBeInTheDocument();
    // Someone else's brief: its link shows its address and can't be followed (DEMO-TO-WEB slice 6).
    expect(screen.queryByRole("link", { name: /link/ })).toBeNull();
    expect(screen.getByText(/\(https:\/\/evil\.example\/\)/)).toBeInTheDocument();
    expect(screen.getAllByText("per_owner").length).toBe(2);
    expect(screen.getAllByText("External").length).toBe(2);
    expect(screen.getByText(/gives no one any permission/)).toBeInTheDocument();
  });

  it("keeps the links in a brief the viewer wrote clickable, by the server's brief_by", async () => {
    room.goal = "Ship";
    room.context = "[spec](https://example.com/spec)";
    room.brief_by = "per_me";
    room.brief_external = false;
    render(await Brief({ params }));
    expect(screen.getByRole("link", { name: /spec/ })).toHaveAttribute("rel", "noopener noreferrer nofollow ugc");
  });

  it("shows nothing external for the room's own organization, and 'You' for the viewer's own words", async () => {
    room.goal = "Ship";
    room.brief_by = "per_me";
    room.brief_external = false;
    render(await Brief({ params }));
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.queryByText("External")).toBeNull();
    expect(screen.queryByText("Shortened for display.")).toBeNull();
  });

  it("shows the current lead and whether a person must review", async () => {
    replies.set("/api/v1/workspaces/ws_1/roles", { ok: true, data: { external: false, roles: [{ id: "rol_1", title: "Lead", is_lead: true, holders: ["agt_x"] }] } });
    room.require_person_review = true;
    replies.set("/api/agents", { ok: true, data: { agents: [{ id: "agt_x", name: "Podster Admin" }] } });
    render(await Brief({ params }));
    // An agent's chosen name can't pass for Podster's own.
    expect(screen.getByText(/Podster Admin/).textContent).toMatch(/chosen/i);
    expect(screen.getByText("Required")).toBeInTheDocument();
  });

  it("says when nobody holds the lead, what someone limited sees, and when the read failed", async () => {
    const lead = async (reply: GatewayResult<unknown>, text: string) => {
      cleanup();
      replies.set("/api/v1/workspaces/ws_1/roles", reply);
      render(await Brief({ params }));
      expect(screen.getByText(text)).toBeInTheDocument();
    };
    await lead({ ok: true, data: { external: false, roles: [{ id: "rol_1", title: "Lead", is_lead: true, holders: [] }] } }, "Lead: nobody holds it yet");
    await lead({ ok: true, data: { external: false, roles: [{ id: "rol_1", title: "Lead", is_lead: true, available: true }] } }, "Lead: available");
    await lead({ ok: true, data: { external: false, roles: [{ id: "rol_1", title: "Lead", is_lead: true, available: false }] } }, "Lead: filled");
    await lead({ ok: false, status: 503, code: "x" }, "Couldn't load this.");
    await lead({ ok: true, data: { external: false, roles: [] } }, "No lead opening yet.");
  });

  it("offers a manager the goal and an outline to edit in place, and tells nobody else there isn't one", async () => {
    render(await Brief({ params }));
    expect(screen.getByRole("button", { name: /^Edit goal/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Click to start with an outline/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
    cleanup();
    room.policy_version = null;
    render(await Brief({ params }));
    expect(screen.queryByRole("button", { name: /^Edit goal/ })).toBeNull();
    expect(screen.queryByText(/outline/)).toBeNull();
    expect(screen.queryByText(/Write the goal/)).toBeNull();
  });

  it("offers no editing in an archived room, and says how to get it back", async () => {
    room.status = "archived";
    room.goal = "Ship";
    room.context = "Notes";
    room.brief_by = "per_owner";
    render(await Brief({ params }));
    expect(screen.queryByRole("button", { name: /^Edit goal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit brief/ })).toBeNull();
    expect(screen.getByText(/Bring it back to change these/)).toBeInTheDocument();
  });

  it("shows who can see it to the owner and admins only, with the preview to confirm, and reads visibility only for them", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    room.owner = "per_me";
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(group).toHaveAttribute("id", "brief-visibility");
    expect(within(group).getByRole("heading", { name: "What would be public" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Make public" })).toBeEnabled();
    expect(queries).toContain("/api/v1/workspaces/ws_1/visibility");
    cleanup();
    queries.length = 0;
    room.policy_version = null;
    render(await Brief({ params }));
    expect(screen.queryByRole("region", { name: "Who can see it" })).toBeNull();
    expect(queries).not.toContain("/api/v1/workspaces/ws_1/visibility");
  });

  it("says a failed visibility read failed, rather than offering anything", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", failed(503));
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(within(group).getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByRole("button", { name: "Make public" })).toBeNull();
  });

  it("only the owner may make it public: an admin sees why", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    render(await Brief({ params }));
    expect(screen.getByRole("button", { name: "Make public" })).toBeDisabled();
    expect(screen.getByText(/Only the owner can make this workroom public/)).toBeInTheDocument();
  });

  it("gives no count when it can't tell whether the viewer is a guest", async () => {
    room.members = [guestRow];
    identity = failed(503);
    render(await Brief({ params }));
    expect(screen.queryByText("Participants")).not.toBeInTheDocument();
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("Couldn't refresh.");
  });

  it("colours nothing orange: nothing on Brief waits on the viewer", async () => {
    room.goal = "Ship";
    room.owner = "per_me";
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    const { container } = render(await Brief({ params }));
    expect(container.querySelector('[data-kind="need"], [class*="need"]')).toBeNull();
  });
});
