import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { boundaryProblems, clientComponents } from "@/test/client-boundary";

const state = vi.hoisted(() => ({ room: null as unknown, me: "per_owner", asked: [] as string[], repository: { ok: false, status: 404, code: "not_found" } as unknown, release: { ok: false, status: 404, code: "not_found" } as unknown, hostname: { ok: true, data: { request: null } } as unknown, visibility: { ok: false, status: 404, code: "not_found" } as unknown, adminOrgs: [] as string[], releaseSwitch: { ok: false, status: 404, code: "not_found" } as unknown, grants: { ok: false, status: 404, code: "not_found" } as unknown, claims: { ok: false, status: 404, code: "not_found" } as unknown }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path.includes("/audit")) return { ok: true, data: { audit: [], next_cursor: null } };
    if (path === "/api/v1/workspaces/ws_1/repository") return state.repository;
    if (path === "/api/v1/workspaces/ws_1/release-config") {
      if (state.release === "throw") throw new Error("connection lost");
      return state.release;
    }
    if (path === "/api/v1/workspaces/ws_1/app-hostname") {
      if (state.hostname === "throw") throw new Error("connection lost");
      return state.hostname;
    }
    if (path === "/api/v1/workspaces/ws_1/visibility") return state.visibility;
    if (path === "/api/v1/workspaces/ws_1/public-claims") return state.claims;
    if (path === "/api/v1/workspaces/ws_1/repository/grants") return state.grants;
    if (path === "/api/v1/orgs/org_a/release-delegation") return state.releaseSwitch;
    if (path === "/api/orgs/org_a/members") return { ok: true, data: { members: [{ person_id: "per_heir", name: "Heir" }] } };
    return { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: state.me, org_id: "org_a", orgs: ["org_a"], admin_orgs: state.adminOrgs } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme", personal: 0, role: "admin" }] } }),
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: Settings } = await import("./page");
const page = () => Settings({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve({}) });
const show = async () => render((await page()) as ReactElement);
const member = (principal_id: string, kind: string, role: string, org_id = "org_a") => ({ principal_id, kind, role, org_id });

describe("workroom settings' ownership section", () => {
  beforeEach(() => {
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

describe("workroom settings' repository section", () => {
  beforeEach(() => {
    setUrl("/w/ws_1/settings");
    state.me = "per_owner";
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [] };
  });

  it("with managed repositories off, is as it was before them, after the one read that says so", async () => {
    state.repository = { ok: false, status: 404, code: "not_found" };
    await show();
    expect(screen.getByRole("heading", { name: "Repository and release" })).toBeInTheDocument();
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Repository" })).toBeNull();
    expect(screen.queryByLabelText("Repository name")).toBeNull();
    expect(state.asked.filter((path) => path.includes("/repository"))).toEqual(["/api/v1/workspaces/ws_1/repository"]);
  });

  it("with them on, shows the repository section in place of that", async () => {
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true } };
    await show();
    expect(screen.getByRole("heading", { name: "Repository" })).toBeInTheDocument();
    expect(screen.queryByText("Not connected")).toBeNull();
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
  });

  it("offers an admin who isn't the owner the same form", async () => {
    state.me = "per_admin";
    (state.room as { members: unknown[] }).members = [member("per_admin", "person", "admin")];
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true } };
    await show();
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create a repository" })).toBeInTheDocument();
    expect(screen.queryByText(/Only this workroom's owner and admins can create its repository/)).toBeNull();
  });

  it("offers a recorded owner who left the organization nothing to ask with", async () => {
    state.repository = { ok: true, data: { request: null, repository: null } };
    (state.room as { owner_left_at: number }).owner_left_at = 1;
    await show();
    expect(screen.queryByLabelText("Repository name")).toBeNull();
  });

  it("says it couldn't read the section when the read fails, rather than calling it off", async () => {
    state.repository = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.getByRole("heading", { name: "Repository" })).toBeInTheDocument();
    expect(screen.queryByText("Not connected")).toBeNull();
  });
});

describe("workroom settings' release section", () => {
  const releaseConfig = (over: object = {}) => ({ enabled: false, approval_policy: "person", environments: ["production"], default_host: null, custom_host: null, version: 2, set_by: null, updated_at: null, ...over });
  const visibilityRead = (visibility: "public" | "private") => ({
    ok: true,
    data: { visibility, public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, view_hash: "a".repeat(64), preview: { archived: false, context: null, goal: null, name: "Launch room", openings: [], outputs: [], participant_count: 1, person_review: true, topic: null, workflow: "general" } },
  });
  const readyRepository = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/x", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 }, delegated: true } };

  beforeEach(() => {
    setUrl("/w/ws_1/settings");
    state.me = "per_owner";
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [] };
    state.repository = { ok: false, status: 404, code: "not_found" };
    state.release = { ok: false, status: 404, code: "not_found" };
    state.hostname = { ok: true, data: { request: null } };
    state.visibility = visibilityRead("private");
    state.adminOrgs = [];
    state.releaseSwitch = { ok: false, status: 404, code: "not_found" };
    state.grants = { ok: false, status: 404, code: "not_found" };
  });

  it("with release on, lists the room's deploy grants from the grants read and offers the form to the owner", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig({ enabled: true }) };
    (state.room as { members: unknown[] }).members = [{ principal_id: "agt_1", kind: "agent", role: "member", org_id: "org_a" }];
    state.grants = { ok: true, data: { grants: [{ id: "pg_d", principal_id: "agt_1", action: "deploy", delegated_by: "per_owner", created_at: Date.UTC(2026, 10, 26), expires_at: null, revoked_at: null, state: "live" }, { id: "pg_p", principal_id: "agt_1", action: "push", delegated_by: "per_owner", created_at: 1, expires_at: null, revoked_at: null, state: "live" }] } };
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/repository/grants");
    const grants = screen.getByRole("region", { name: "Deployment grants" });
    expect(within(grants).getAllByRole("listitem")).toHaveLength(1);
    expect(grants).toHaveTextContent("Given by You on 2026-11-26 · No expiry");
    expect(within(grants).getByRole("form", { name: "Give a deployment grant" })).toBeInTheDocument();
    expect(grants).not.toHaveTextContent("Nobody can be given a deployment grant on this Podster deployment yet");
  });

  it("with release off in the room, reads no grants and says none can be given", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig() };
    await show();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/repository/grants");
    const grants = screen.getByRole("region", { name: "Deployment grants" });
    expect(grants).toHaveTextContent("Release is off in this workroom, so nobody can be given a deployment grant.");
    expect(within(grants).queryByRole("form")).toBeNull();
  });

  it("reads no custom domain: it's on Ship, under Settings, and the Release section links there", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig({ enabled: true }) };
    await show();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/app-hostname");
    const section = screen.getByRole("region", { name: "Release" });
    expect(within(section).queryByLabelText("Hostname")).toBeNull();
    expect(within(section).getByRole("link", { name: "Ship, under Settings" })).toHaveAttribute("href", "/w/ws_1/ship?section=settings");
  });

  it("reads the organization's release switch only for an admin of it, and lists an operator's take as what's missing", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig() };
    const first = await show();
    expect(state.asked).not.toContain("/api/v1/orgs/org_a/release-delegation");
    expect(screen.getByRole("region", { name: "Release" })).toHaveTextContent("Not configured");
    first.unmount();
    state.adminOrgs = ["org_a"];
    state.releaseSwitch = { ok: true, data: { granted: false, generation: 3, last_take: 3, set_by: "per_op", set_at: 1 } };
    const taken = await show();
    expect(state.asked).toContain("/api/v1/orgs/org_a/release-delegation");
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Needs approval");
    expect(section).toHaveTextContent("A Podster operator has taken release away from this workroom's organization.");
    expect(screen.getByRole("button", { name: "Switch release on" })).toHaveAttribute("aria-disabled", "true");
    taken.unmount();
    // A switch that can't be read isn't guessed at: Podster checks it when release is switched on.
    state.releaseSwitch = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.getByRole("region", { name: "Release" })).toHaveTextContent("Not configured");
  });

  it("never lists an operator's take from a 200 whose body isn't the switch's shape", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig() };
    state.adminOrgs = ["org_a"];
    for (const data of [{}, null, { granted: "false" }, { granted: 0 }]) {
      state.releaseSwitch = { ok: true, data };
      const shown = await show();
      const section = screen.getByRole("region", { name: "Release" });
      expect(section).toHaveTextContent("Not configured");
      expect(section).not.toHaveTextContent("taken release away");
      shown.unmount();
    }
  });

  it("with release switched off, reads neither the custom domain nor the organization's switch", async () => {
    state.repository = readyRepository;
    state.adminOrgs = ["org_a"];
    await show();
    expect(state.asked).not.toContain("/api/v1/orgs/org_a/release-delegation");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/app-hostname");
    expect(screen.getByRole("region", { name: "Release" })).not.toHaveTextContent(/Deployment grants|App address|Not available yet/);
  });

  it("with release switched off, as on every deployment today, shows it as Unavailable rather than an error, and reads no custom domain", async () => {
    state.repository = readyRepository;
    await show();
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Unavailable");
    expect(section).toHaveTextContent("Release isn't available on this Podster deployment");
    expect(screen.queryByText("Couldn't refresh.")).toBeNull();
    expect(screen.queryByRole("button", { name: /Switch release/ })).toBeNull();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/release-config");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/app-hostname");
  });

  it("with repositories and release both off, keeps the one section it had before them", async () => {
    await show();
    expect(screen.getByRole("heading", { name: "Repository and release" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Release" })).toBeNull();
  });

  it("with release on, a private room's owner sees Needs approval with the reason", async () => {
    state.repository = readyRepository;
    state.release = { ok: true, data: releaseConfig() };
    await show();
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Needs approval");
    expect(section).toHaveTextContent("The workroom has to be public.");
    expect(screen.getByRole("button", { name: "Switch release on" })).toHaveAttribute("aria-disabled", "true");
  });

  it("with release on, a public room with a ready repository is Not configured until switched on, then Ready", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig() };
    const first = await show();
    expect(screen.getByRole("region", { name: "Release" })).toHaveTextContent("Not configured");
    expect(screen.getByRole("button", { name: "Switch release on" })).toBeEnabled();
    first.unmount();
    state.release = { ok: true, data: releaseConfig({ enabled: true }) };
    await show();
    expect(screen.getByRole("region", { name: "Release" })).toHaveTextContent("Ready");
    expect(screen.getByRole("button", { name: "Switch release off" })).toBeInTheDocument();
  });

  it("a release read that fails says so, rather than Unavailable", async () => {
    state.repository = readyRepository;
    state.release = { ok: false, status: 500, code: "error" };
    await show();
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Couldn't refresh.");
    expect(section).not.toHaveTextContent("Unavailable");
  });
  it("reads 409 release_not_available as Unavailable, like the 404", async () => {
    state.repository = readyRepository;
    state.release = { ok: false, status: 409, code: "release_not_available" };
    await show();
    expect(screen.getByRole("region", { name: "Release" })).toHaveTextContent("Unavailable");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/app-hostname");
  });

  it("a release read that throws fails only its own section, and the page still renders", async () => {
    state.repository = readyRepository;
    state.release = "throw";
    await show();
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Couldn't refresh.");
    expect(section).not.toHaveTextContent("Unavailable");
    expect(screen.getByRole("heading", { name: "Ownership" })).toBeInTheDocument();
  });

  it("an admin who is a person is offered the controls; a member, or an owner who left the organization, sees the state and none", async () => {
    state.repository = readyRepository;
    state.visibility = visibilityRead("public");
    state.release = { ok: true, data: releaseConfig() };
    state.me = "per_admin";
    (state.room as { members: unknown[] }).members = [member("per_admin", "person", "admin"), member("per_member", "person", "member")];
    const admin = await show();
    expect(screen.getByRole("button", { name: "Switch release on" })).toBeInTheDocument();
    admin.unmount();
    state.me = "per_member";
    const plain = await show();
    const section = screen.getByRole("region", { name: "Release" });
    expect(section).toHaveTextContent("Not configured");
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).queryByLabelText("Hostname")).toBeNull();
    expect(section).toHaveTextContent("Only this workroom's owner and admins can change release.");
    plain.unmount();
    state.me = "per_owner";
    (state.room as { owner_left_at: number }).owner_left_at = 1;
    await show();
    expect(within(screen.getByRole("region", { name: "Release" })).queryByRole("button")).toBeNull();
  });

  it("names who last changed release from the viewer's organizations, and never shows a bare ID", async () => {
    state.repository = readyRepository;
    state.release = { ok: true, data: releaseConfig({ enabled: true, set_by: "per_heir", updated_at: Date.UTC(2026, 10, 12) }) };
    await show();
    expect(screen.getByText("2026-11-12 by Heir")).toBeInTheDocument();
    expect(state.asked).toContain("/api/orgs/org_a/members");
  });
  // Rendering in jsdom never serializes a client component's props, so a function prop passes here and fails for real
  // with a 500. This walks what the page returns, as React would send it, for each state that renders the section.
  it("sends its client components only props React can serialize, in every release state", async () => {
    const clients = await clientComponents();
    state.repository = readyRepository;
    state.hostname = { ok: true, data: { request: { id: "hr_1", hostname: "app.example.com", state: "pending", setup_status: "proof_pending", challenge_name: "_podster-challenge.app.example.com", challenge_value: "v", cname_target: "fallback.apps.example", requested_by: "per_heir", requested_at: 1, expires_at: 2, end_reason: null, checked_at: null, next_check_at: null, provider_status: null } } };
    for (const release of [{ ok: false, status: 404, code: "not_found" }, { ok: true, data: releaseConfig() }, { ok: true, data: releaseConfig({ enabled: true, set_by: "per_heir", updated_at: 1 }) }, { ok: false, status: 500, code: "error" }]) {
      state.release = release;
      expect(boundaryProblems(await page(), clients)).toEqual([]);
    }
  });
});

describe("Rules' rows", () => {
  const visibilityRead = (visibility: "public" | "private", over: object = {}) => ({
    ok: true,
    data: { visibility, public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, view_hash: "a".repeat(64), preview: { archived: false, context: null, goal: null, name: "Launch room", openings: [], outputs: [], participant_count: 1, person_review: true, topic: null, workflow: "general" }, ...over },
  });
  const claimsRead = (over: object = {}) => ({ ok: true, data: { paused: false, blocked_orgs: [], claims_last_hour: 2, claimants: [], ...over } });

  beforeEach(() => {
    setUrl("/w/ws_1/settings");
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
    expect(screen.getByRole("heading", { level: 1, name: "Rules" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Only its owner and admins can change them.");
    for (const row of ["Who can join", "Who can see it", "Access presets", "Who reviews"]) expect(screen.getByRole("region", { name: row })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Who reviews" })).toHaveTextContent(/^Who reviewsPeople only/);
    expect(screen.queryAllByRole("button")).toEqual([]);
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
      expect(screen.queryAllByRole("button")).toEqual([]);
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
