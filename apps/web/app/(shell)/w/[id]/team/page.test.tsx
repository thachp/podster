import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({ room: null as unknown, asked: [] as string[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path === "/api/agents") return { ok: true, data: { agents: [{ id: "agt_1", name: "Code Agent", org_id: "org_a", revoked_at: null }] } };
    if (path.endsWith("/invitations")) return { ok: true, data: { invitations: [], truncated: false } };
    if (path.endsWith("/roles")) return { ok: true, data: { roles: [], external: false } };
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_owner", org_id: "org_a", orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
  rateLimited: async () => {
    throw new Error("rate limited");
  },
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: Team } = await import("./page");
const show = async () => render((await Team({ params: Promise.resolve({ id: "ws_1" }) })) as ReactElement);

describe("Team's page", () => {
  beforeEach(() => {
    setUrl("/w/ws_1/team");
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [{ principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" }] };
  });

  it("reads no repository, and holds neither Code and releases nor When it's done: both are in Settings since 2026-11-29", async () => {
    await show();
    expect(state.asked.filter((path) => path.includes("/repository"))).toEqual([]);
    expect(screen.queryByText("Repository access")).toBeNull();
    expect(screen.queryByRole("link", { name: "Code and releases" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "When it's done" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete workroom…" })).toBeNull();
  });

  it("opens the agent's one profile from its row (issue 784)", async () => {
    await show();
    expect(screen.getByRole("link", { name: "Code Agent" })).toHaveAttribute("href", "/profiles/agents/agt_1?room=ws_1");
  });

  it("names an external member from the room's own read, with no other read", async () => {
    (state.room as { members: unknown[] }).members.push({ principal_id: "per_long", kind: "person", org_id: "org_other", role: "guest", name: "Long External" });
    await show();
    expect(screen.getByText("Long External")).toBeInTheDocument();
    expect(screen.queryByText("per_long")).toBeNull();
    expect(state.asked.filter((path) => path.startsWith("/api/orgs/"))).toEqual([]);
  });

  it("names an owner who shares no organization with the viewer from the room's own read", async () => {
    state.room = { ...(state.room as object), owner: "per_far", owner_name: "Far Owner" };
    await show();
    expect(screen.getAllByText("Far Owner").length).toBeGreaterThan(0);
    expect(screen.queryByText("per_far")).toBeNull();
  });

  it("lists removed agents from the room read for someone who manages access", async () => {
    state.room = { ...(state.room as object), removed: [{ principal_id: "agt_gone", kind: "agent", org_id: "org_a", revoked_at: 0, revocation_reason: "room_removed" }] };
    await show();
    expect(screen.getByRole("heading", { name: "Removed · only you and human admins see this" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Let it back" })).toBeInTheDocument();
  });

  it("shows no Removed section to a viewer the read doesn't say manages the room, whatever else it carries", async () => {
    // A member, lead or agent gets no policy_version. A stray `removed` list still isn't passed on.
    state.room = { ...(state.room as object), owner: "per_far", policy_version: null, removed: [{ principal_id: "agt_gone", kind: "agent", org_id: "org_a", revoked_at: 0, revocation_reason: "room_removed" }] };
    await show();
    expect(screen.queryByRole("heading", { name: /^Removed/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Let it back" })).toBeNull();
  });

  it("spends the room, agents, invitations and roles for someone who manages access", async () => {
    await show();
    expect(state.asked.toSorted()).toEqual(["/api/agents", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/invitations", "/api/v1/workspaces/ws_1/roles"]);
  });
});
