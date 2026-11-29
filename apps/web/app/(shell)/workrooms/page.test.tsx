import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";
import type { WorkroomCard } from "./cards";
import { groupRooms, type ListedRoom } from "./groups";

/** A server component, called and its result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const queries = vi.hoisted(() => [] as string[]);
let identity: GatewayResult<unknown>;
let organizations: GatewayResult<unknown>;

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    queries.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => identity,
  getOrganizations: async () => organizations,
}));

const { default: YourWorkrooms } = await import("./page");

const failed = (status: number, code = "error") => ({ ok: false as const, status, code });
const roles = { count: 0, with_openings: 0, filled: 0, capacity: 0, listed: [] };
const PERSONAL = { id: "org_p", name: "Mine", personal: 1, role: "admin" };
const TEAM = { id: "org_a", name: "Org A", personal: 0, role: "member" };
const OTHER_TEAM = { id: "org_b", name: "Bakery‮", personal: 0, role: "admin" };
const row = (workspace_id: string, org_id: string | undefined, extra: Partial<ListedRoom> = {}): ListedRoom => ({ workspace_id, workspace_name: workspace_id, role: "member", org_id, card: { goal: null, goal_cut: false, external: false, roles }, ...extra });
const cards = (workspaces: ListedRoom[], next_offset?: number) => replies.set("/api/v1/workspaces/cards", { ok: true, data: { workspaces, ...(next_offset ? { next_offset } : {}) } });
const group = (name: string) => screen.getByRole("region", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  setUrl("/workrooms");
  replies.clear();
  queries.length = 0;
  identity = { ok: true, data: { id: "per_me", org_id: "org_a", orgs: ["org_a", "org_p", "org_b"], admin_orgs: ["org_p", "org_b"] } };
  organizations = { ok: true, data: { organizations: [TEAM, PERSONAL, OTHER_TEAM] } };
});

describe("grouping rooms", () => {
  it("puts Personal first, then teams in the gateway's order, then other organizations' rooms, then any it can't sort", () => {
    const rows = [row("a", "org_a"), row("p", "org_p"), row("x", "org_a", { card: { goal: null, goal_cut: false, external: true, roles } }), row("u", undefined), row("z", "org_gone")];
    const groups = groupRooms(rows, [TEAM, PERSONAL, OTHER_TEAM]);
    expect(groups.map((g) => (g.kind === "org" ? g.org.id : g.kind))).toEqual(["org_p", "org_a", "org_b", "external", "unsorted"]);
    expect(groups.map((g) => g.rooms.map((r) => r.workspace_id))).toEqual([["p"], ["a"], [], ["x"], ["u", "z"]]);
    expect(groupRooms(rows, [TEAM, PERSONAL, OTHER_TEAM], true).map((g) => g.kind === "org" ? g.org.id : g.kind)).toEqual(["org_p", "org_a", "external", "unsorted"]);
  });

  it("keeps a room whose card didn't load under the organization it counts under", () => {
    expect(groupRooms([row("a", "org_a", { card: null })], [TEAM])[0].rooms.map((r) => r.workspace_id)).toEqual(["a"]);
  });
});

describe("Your workrooms", () => {
  it("shows a failed read as a failure, not as empty groups", async () => {
    replies.set("/api/v1/workspaces/cards", failed(503));
    render(await YourWorkrooms());
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByText(/No workrooms here yet/)).toBeNull();
  });

  it("shows a failed organizations read as a failure, even with no rooms", async () => {
    organizations = failed(503);
    cards([]);
    render(await YourWorkrooms());
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByText(/No workrooms here yet/)).toBeNull();
  });

  it("groups by organization, with the viewer's role in each room and a Settings link only for admins", async () => {
    cards([row("Launch", "org_a", { role: "owner" }), row("Notes", "org_p", { role: "owner" })]);
    render(await YourWorkrooms());
    expect(screen.getByRole("heading", { level: 1, name: "Your workrooms" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Personal · Just you", "Org A · Team · you're a member", "Bakery · Team · you're an admin"]);
    expect(within(group("Org A")).getByRole("link", { name: "Launch" })).toHaveAttribute("href", "/w/Launch/overview");
    expect(within(group("Org A")).getByText("Owner")).toBeInTheDocument();
    expect(within(group("Org A")).queryByRole("link", { name: /Settings/ })).toBeNull();
    expect(within(group("Personal")).getByRole("link", { name: "Settings for Personal" })).toHaveAttribute("href", "/settings/organization?org=org_p");
    expect(within(group("Bakery")).getByRole("link", { name: "Settings for Bakery" })).toHaveAttribute("href", "/settings/organization?org=org_b");
  });

  it("says what goes in an empty group, and offers Start one only where a new room would go", async () => {
    identity = { ok: true, data: { id: "per_me", org_id: "org_b", orgs: ["org_a", "org_p", "org_b"], admin_orgs: ["org_p", "org_b"] } };
    cards([]);
    render(await YourWorkrooms());
    expect(within(group("Bakery")).getByText(/Workrooms this organization owns live here/)).toBeInTheDocument();
    expect(within(group("Bakery")).getByRole("link", { name: "Start one" })).toHaveAttribute("href", "/workrooms/new");
    expect(within(group("Personal")).getByText(/Workrooms you start for yourself live here/)).toBeInTheDocument();
    expect(within(group("Personal")).queryByRole("link", { name: "Start one" })).toBeNull();
    expect(within(group("Personal")).getByText(/Switch to it from your account menu/)).toBeInTheDocument();
    expect(within(group("Org A")).getByText(/Its admins can start one/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Start one" })).toHaveLength(1);
  });

  it("puts rooms other organizations own apart, without naming their owners", async () => {
    cards([row("Partner room", "org_a", { card: { goal: null, goal_cut: false, external: true, roles } })]);
    render(await YourWorkrooms());
    expect(within(group("Other organizations")).getByRole("link", { name: "Partner room" })).toBeInTheDocument();
    expect(within(group("Org A")).queryByRole("link", { name: "Partner room" })).toBeNull();
  });

  it("lists names, goals and roles as plain text", async () => {
    const card = { goal: "<b>Ship</b> **it**‮", goal_cut: true, external: false, roles: { count: 1, with_openings: 1, filled: 1, capacity: 3, listed: [{ title: "Writers", filled: 1, capacity: 3 }] } };
    cards([{ workspace_id: "ws_1", workspace_name: "<b>Launch</b>‮", role: "owner", org_id: "org_a", status: "archived", card }]);
    render(await YourWorkrooms());
    expect(screen.getByRole("link", { name: "<b>Launch</b>" })).toHaveAttribute("href", "/w/ws_1/overview");
    expect(screen.getByText(/<b>Ship<\/b> \*\*it\*\*…$/)).toBeInTheDocument();
    expect(screen.getByText("1 of 3 roles filled")).toBeInTheDocument();
    expect(screen.getByText("Writers 1 of 3").textContent).toBe("Roles: Writers 1 of 3");
    expect(screen.getByText("Archived")).toBeInTheDocument();
    expect(document.querySelector('[data-meaning="needs-you"]')).toBeNull();
  });

  it("shows no expected outputs, even when the card carries a count (owner, 2026-11-29)", async () => {
    cards([row("a", "org_a", { card: { goal: null, goal_cut: false, external: false, roles, outputs: { ready: 1, total: 3 } } as WorkroomCard }), row("c", "org_a", { card: { goal: null, goal_cut: false, external: false, roles, outputs: { ready: 0, total: 0 } } as WorkroomCard })]);
    render(await YourWorkrooms());
    expect(screen.queryByText(/outputs? ready/)).toBeNull();
  });

  it("says so when a room can't answer, and keeps the rest of the row", async () => {
    cards([row("L", "org_a", { card: null })]);
    render(await YourWorkrooms());
    expect(within(group("Org A")).getByRole("link", { name: "L" })).toBeInTheDocument();
    expect(screen.getByText(/Couldn't load this workroom's goal and roles/)).toBeInTheDocument();
  });

  it("shows only filled groups on a page that isn't the whole list, and links to the next", async () => {
    cards([row("a", "org_a")], 40);
    render(await YourWorkrooms({ searchParams: Promise.resolve({ offset: "20" }) }));
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Org A · Team · you're a member"]);
    expect(screen.queryByText(/No workrooms here yet/)).toBeNull();
    expect(screen.getByRole("link", { name: "More workrooms" })).toHaveAttribute("href", "/workrooms?offset=40");
    expect(queries).toContain("/api/v1/workspaces/cards?offset=20");
  });

  it("doesn't call a stale or past-the-end page empty groups", async () => {
    cards([], 20);
    const view = render(await YourWorkrooms());
    expect(screen.getByText("No workrooms to show on this page.")).toBeInTheDocument();
    expect(screen.queryByText(/No workrooms here yet/)).toBeNull();
    view.unmount();
    cards([]);
    render(await YourWorkrooms({ searchParams: Promise.resolve({ offset: "500" }) }));
    expect(screen.getByText("No workrooms to show on this page.")).toBeInTheDocument();
  });

  it("links to Create an organization", async () => {
    cards([]);
    render(await YourWorkrooms());
    expect(screen.getByRole("link", { name: "Create an organization" })).toHaveAttribute("href", "/organizations/new");
  });
});
