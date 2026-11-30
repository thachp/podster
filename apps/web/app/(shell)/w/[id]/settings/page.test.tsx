import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { boundaryProblems, clientComponents } from "@/test/client-boundary";

const state = vi.hoisted(() => ({ room: null as unknown, me: "per_owner", asked: [] as string[], repository: { ok: false, status: 404, code: "not_found" } as unknown, release: { ok: false, status: 404, code: "not_found" } as unknown, visibility: { ok: false, status: 404, code: "not_found" } as unknown, adminOrgs: [] as string[], claims: { ok: false, status: 404, code: "not_found" } as unknown }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path.includes("/audit")) return { ok: true, data: { audit: [], next_cursor: null } };
    if (path === "/api/v1/workspaces/ws_1/repository") return state.repository;
    if (path === "/api/v1/workspaces/ws_1/release-config") return state.release;
    if (path === "/api/v1/workspaces/ws_1/visibility") return state.visibility;
    if (path === "/api/v1/workspaces/ws_1/public-claims") return state.claims;
    if (path === "/api/v1/workspaces/ws_1/repository/grants") return { ok: true, data: { grants: [] } };
    if (path === "/api/v1/orgs/org_a/release-delegation") return { ok: true, data: { granted: true, generation: 1, last_take: null, set_by: null, set_at: null } };
    if (path === "/api/orgs/org_a/members") return { ok: true, data: { members: [{ person_id: "per_heir", name: "Heir" }] } };
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: state.me, org_id: "org_a", orgs: ["org_a"], admin_orgs: state.adminOrgs } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme", personal: 0, role: "admin" }] } }),
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: Settings } = await import("./page");
let section: string | undefined;
const page = () => Settings({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve({ section }) });
const show = async () => render((await page()) as ReactElement);
const member = (principal_id: string, kind: string, role: string, org_id = "org_a") => ({ principal_id, kind, role, org_id });

describe("General's ownership row, moved from Rules on 2026-11-29", () => {
  beforeEach(() => {
    section = undefined;
    setUrl("/w/ws_1/settings");
    state.me = "per_owner";
    state.asked.length = 0;
    state.repository = { ok: false, status: 404, code: "not_found" };
    state.room = {
      id: "ws_1",
      name: "Launch room",
      owner: "per_owner",
      owner_org: "org_a",
      status: "active",
      policy_version: 3,
      members: [member("per_heir", "person", "admin"), member("per_plain", "person", "member"), member("agt_admin", "agent", "admin"), member("per_outside", "person", "admin", "org_b")],
    };
  });

  it("offers only human admins in the workroom's organization, by name and ID", async () => {
    await show();
    const offered = screen.getAllByRole("option").map((option) => option.textContent);
    expect(offered).toEqual(["Choose an admin", "per_heir · Heir"]);
  });

  it("shows IDs if the names can't be read", async () => {
    (state.room as { members: unknown[] }).members = [member("per_unnamed", "person", "admin")];
    await show();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose an admin", "per_unnamed"]);
  });

  it("doesn't spend a read on names for someone who can't transfer", async () => {
    state.me = "per_heir";
    await show();
    expect(screen.queryByLabelText("New owner")).toBeNull();
    expect(screen.getByText("Only this workroom's owner can transfer it.")).toBeInTheDocument();
    expect(state.asked).not.toContain("/api/orgs/org_a/members");
  });

  it("says when the owner has left", async () => {
    state.me = "per_heir";
    (state.room as { owner_left_at: number }).owner_left_at = Date.UTC(2026, 10, 3);
    await show();
    expect(screen.getByText(/The owner left this workroom's organization on 2026-11-03/)).toBeInTheDocument();
  });
});

describe("what Rules no longer holds (2026-11-29)", () => {
  beforeEach(() => {
    section = "rules";
    setUrl("/w/ws_1/settings?section=rules");
    state.me = "per_owner";
    state.asked.length = 0;
    state.adminOrgs = ["org_a"];
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [] };
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true } };
    state.release = { ok: true, data: { enabled: true, approval_policy: "person", environments: ["production"], default_host: null, custom_host: null, version: 2, set_by: null, updated_at: null } };
  });

  it("shows no repository, release or access history, and spends none of their reads: they're in Code and releases", async () => {
    await show();
    for (const gone of ["Repository", "Release", "Repository and release", "Access history", "Administrators"]) expect(screen.queryByRole("region", { name: gone })).toBeNull();
    expect(screen.queryByText("Access history")).toBeNull();
    for (const path of ["/repository", "/release-config", "/release-delegation", "/audit", "/grants"]) expect(state.asked.some((asked) => asked.includes(path))).toBe(false);
    expect(screen.getByRole("link", { name: "Code and releases" })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
  });

  it("links a member to Code and releases too", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [member("per_plain", "person", "member")] };
    await show();
    expect(screen.getByRole("link", { name: "Code and releases" })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
  });

  it("holds no name, ownership or archive controls: those are in General", async () => {
    await show();
    expect(screen.queryByRole("region", { name: "Ownership" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "When it's done" })).toBeNull();
  });
});

describe("Rules' rows", () => {
  const visibilityRead = (visibility: "public" | "private", over: object = {}) => ({
    ok: true,
    data: { visibility, public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, view_hash: "a".repeat(64), preview: { archived: false, context: null, goal: null, name: "Launch room", openings: [], participant_count: 1, person_review: true, topic: null, workflow: "general" }, ...over },
  });
  const claimsRead = (over: object = {}) => ({ ok: true, data: { paused: false, blocked_orgs: [], claims_last_hour: 2, claimants: [], ...over } });

  beforeEach(() => {
    section = "rules";
    setUrl("/w/ws_1/settings?section=rules");
    state.me = "per_owner";
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, require_person_review: true, members: [] };
    state.repository = { ok: false, status: 404, code: "not_found" };
    state.release = { ok: false, status: 404, code: "not_found" };
    state.visibility = visibilityRead("public");
    state.claims = claimsRead();
  });

  it("shows a member the same rows read-only, from the room read and the visibility value, and says who can change them", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    state.visibility = { ok: true, data: { visibility: "private" } };
    await show();
    expect(state.asked).toEqual(["/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/visibility"]);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Rules" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Only its owner and admins can change them.");
    for (const row of ["Who can join", "Who can see it", "Access presets", "Who reviews"]) expect(screen.getByRole("region", { name: row })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Who reviews" })).toHaveTextContent(/^Who reviewsPeople only/);
    expect(within(screen.getByRole("region", { name: "Rules" })).queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("region", { name: "Ownership" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Blocked organizations" })).toBeNull();
  });

  it("shows a member whether the room is public or private, read-only, and keeps who can join for managers (decision 275)", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    for (const [value, label] of [["public", "Public"], ["private", "Private"]] as const) {
      state.asked.length = 0;
      state.visibility = { ok: true, data: { visibility: value } };
      const { unmount } = await show();
      const seen = screen.getByRole("region", { name: "Who can see it" });
      expect(within(seen).getByText(label, { exact: true })).toBeInTheDocument();
      expect(within(seen).queryByRole("link")).toBeNull();
      expect(screen.getByRole("region", { name: "Who can join" })).toHaveTextContent("Only the workroom's owner and admins can see this.");
      expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/public-claims");
      expect(within(screen.getByRole("region", { name: "Rules" })).queryAllByRole("button")).toEqual([]);
      unmount();
    }
  });

  it("tells a guest the visibility read refused that only the owner, admins and people who are members see it, and a failed read that it failed", async () => {
    state.me = "per_guest";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_guest", "person", "guest")] };
    state.visibility = { ok: false, status: 403, code: "not_allowed" };
    const { unmount } = await show();
    expect(screen.getByRole("region", { name: "Who can see it" })).toHaveTextContent("Only the workroom's owner, admins and people who are members can see this.");
    unmount();
    state.visibility = { ok: false, status: 500, code: "internal_error" };
    await show();
    const failed = screen.getByRole("region", { name: "Who can see it" });
    expect(within(failed).getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(failed).not.toHaveTextContent(/Public|Private|can see this/);
  });

  it("shows none of the demo's deferred rules (decision 267)", async () => {
    await show();
    for (const deferred of [/Take tasks/, /Push to their own/, /Post in discussions/, /Suggest new tasks/, /Websites agents/, /Longest run/, /Offer a task back/, /worth-fixing/, /proven agents/i, /environment variable/i]) expect(screen.queryByText(deferred)).toBeNull();
  });

  it("offers an owner who can join of a public room as the server's value, from the claims read", async () => {
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/public-claims");
    const join = screen.getByRole("group", { name: "Who can join" });
    expect(within(join).getByRole("button", { name: "Public claims" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Who can join" })).toHaveTextContent("2 of 20 claims in the last hour");
    expect(screen.getByRole("region", { name: "Blocked organizations" })).toHaveTextContent("No organization is blocked.");
  });

  it("follows the claims read's pause, not the visibility read's copy of it", async () => {
    state.visibility = visibilityRead("public", { public_claims_paused: false });
    state.claims = claimsRead({ paused: true });
    await show();
    expect(screen.getByRole("button", { name: "Invite only" })).toHaveAttribute("aria-pressed", "true");
  });

  it("offers no choice in a private room, and points at Brief", async () => {
    state.visibility = visibilityRead("private");
    await show();
    expect(screen.queryByRole("group", { name: "Who can join" })).toBeNull();
    const join = screen.getByRole("region", { name: "Who can join" });
    expect(join).toHaveTextContent("Invite only");
    expect(within(join).getByRole("link", { name: "who can see it is on Brief" })).toHaveAttribute("href", "/w/ws_1/overview#brief-visibility");
    expect(screen.getByRole("region", { name: "Who can see it" })).toHaveTextContent("Private");
  });

  it("spends no claims read where public rooms are off and the room is private", async () => {
    state.visibility = visibilityRead("private", { public_rooms_enabled: false });
    await show();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/public-claims");
    expect(screen.queryByRole("region", { name: "Blocked organizations" })).toBeNull();
  });

  it("offers no choice while Podster has suspended the room", async () => {
    state.visibility = visibilityRead("public", { suspension: { reason: "abuse", at: 1 } });
    await show();
    expect(screen.queryByRole("group", { name: "Who can join" })).toBeNull();
    expect(screen.getByRole("region", { name: "Who can join" })).toHaveTextContent("Podster suspended this workroom's public page");
    expect(screen.getByRole("region", { name: "Who can see it" })).toHaveTextContent("Public, suspended by Podster");
  });

  it("says a failed claims read failed, and offers nothing", async () => {
    state.claims = { ok: false, status: 500, code: "error" };
    await show();
    const join = screen.getByRole("region", { name: "Who can join" });
    expect(join).toHaveTextContent("Couldn't refresh.");
    expect(within(join).queryByRole("group")).toBeNull();
  });

  it("offers no choice in an archived room", async () => {
    (state.room as { status: string }).status = "archived";
    await show();
    expect(screen.queryByRole("group", { name: "Who can join" })).toBeNull();
    expect(screen.getByRole("region", { name: "Who can join" })).toHaveTextContent("Bring this workroom back to change this.");
  });

  it("offers no way to turn person review off in a public room", async () => {
    await show();
    const review = screen.getByRole("region", { name: "Who reviews" });
    expect(within(review).queryByRole("checkbox")).toBeNull();
    expect(review).toHaveTextContent("A public workroom keeps person review on.");
  });

  it("sends its client components only props React can serialize", async () => {
    const clients = await clientComponents();
    state.claims = claimsRead({ blocked_orgs: ["org_x"], claimants: [{ principal_id: "agt_p", org_id: "org_y", role: "guest", joined_at: 1, role_id: "rol_1", claimed_at: 1 }] });
    expect(boundaryProblems(await page(), clients)).toEqual([]);
  });
});
