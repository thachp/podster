import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { boundaryProblems, clientComponents } from "@/test/client-boundary";

const state = vi.hoisted(() => ({ room: null as unknown, me: "per_owner", asked: [] as string[], repository: { ok: false, status: 404, code: "not_found" } as unknown, release: { ok: false, status: 404, code: "not_found" } as unknown, visibility: { ok: false, status: 404, code: "not_found" } as unknown, adminOrgs: [] as string[], claims: { ok: false, status: 404, code: "not_found" } as unknown, applications: { ok: false, status: 404, code: "not_found" } as unknown, runnerRules: { ok: false, status: 404, code: "not_found" } as unknown, runnerStatus: { ok: false, status: 404, code: "not_found" } as unknown, agents: { ok: true, data: { agents: [] } } as unknown }));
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
    if (path === "/api/v1/workspaces/ws_1/public-applications") return state.applications;
    if (path === "/api/v1/workspaces/ws_1/runner-rules") return state.runnerRules;
    if (path === "/api/v1/workspaces/ws_1/runner-rules/status") return state.runnerStatus;
    if (path === "/api/agents") return state.agents;
    if (path === "/api/v1/workspaces/ws_1/roles") return { ok: true, data: { roles: [{ id: "rol_qa", title: "QA" }], external: false } };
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

  /** Transferring is behind the Ownership row's one button since issue 739. */
  const openTransfer = async () => (await import("@testing-library/user-event")).default.click(screen.getByRole("button", { name: "Transfer" }));

  it("offers only human admins in the workroom's organization, by name and ID", async () => {
    await show();
    await openTransfer();
    const offered = screen.getAllByRole("option").map((option) => option.textContent);
    expect(offered).toEqual(["Choose an admin", "per_heir · Heir"]);
  });

  it("shows IDs if the names can't be read", async () => {
    (state.room as { members: unknown[] }).members = [member("per_unnamed", "person", "admin")];
    await show();
    await openTransfer();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose an admin", "per_unnamed"]);
  });

  it("doesn't spend a read on names for someone who can't transfer", async () => {
    state.me = "per_heir";
    await show();
    expect(screen.queryByLabelText("New owner")).toBeNull();
    expect(screen.getByRole("region", { name: "Ownership" })).toHaveTextContent("Only this workroom's owner can transfer it.");
    expect(screen.queryByRole("button", { name: "Transfer" })).toBeNull();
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
    state.applications = { ok: false, status: 404, code: "not_found" };
  });

  it("shows a member the same rows read-only, from the room read and the visibility value, and says who can change them", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    state.visibility = { ok: true, data: { visibility: "private" } };
    await show();
    // The room, and its Runner rules (issue 1046), which anyone taking part reads: nothing else.
    expect(state.asked).toEqual(["/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/runner-rules"]);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Rules" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Only its owner and admins can change them.");
    for (const row of ["Who can join", "Access presets", "Who reviews"]) expect(screen.getByRole("region", { name: row })).toBeInTheDocument();
    // Who can see it is General's alone since issue 739.
    expect(screen.queryByRole("region", { name: "Who can see it" })).toBeNull();
    expect(screen.getByRole("region", { name: "Who reviews" })).toHaveTextContent(/^Who reviewsPeople only/);
    expect(within(screen.getByRole("region", { name: "Rules" })).queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("region", { name: "Ownership" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Blocked organizations" })).toBeNull();
  });

  it("keeps who can join for managers, and spends no visibility read on a member (issue 739)", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    await show();
    expect(screen.getByRole("region", { name: "Who can join" })).toHaveTextContent("Only the workroom's owner and admins can see this.");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/visibility");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/public-claims");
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

  it("offers no choice in a private room, and points at General, where who can see it is changed", async () => {
    state.visibility = visibilityRead("private");
    await show();
    expect(screen.queryByRole("group", { name: "Who can join" })).toBeNull();
    const join = screen.getByRole("region", { name: "Who can join" });
    expect(join).toHaveTextContent("Invite only");
    expect(within(join).getByRole("link", { name: "who can see it is in General" })).toHaveAttribute("href", "/w/ws_1/settings#general-visibility");
    expect(screen.queryByRole("region", { name: "Who can see it" })).toBeNull();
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

  it("shows a member that only managers see Accept claims automatically (issue 894), reading nothing for it", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    await show();
    expect(screen.getByRole("region", { name: "Accept claims automatically" })).toHaveTextContent("Only the workroom's owner and admins can see this.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/public-applications");
  });

  it("offers the owner Accept claims automatically as the server's value, and reads applications only when some wait", async () => {
    state.claims = claimsRead({ auto_accept: false, pending_applications: 0 });
    await show();
    expect(screen.getByRole("switch", { name: "Accept claims automatically" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("region", { name: "Applications" })).toHaveTextContent("No applications are waiting.");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/public-applications");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/roles");
  });

  it("lists pending applications by agent, organization and role, never the person who applied", async () => {
    state.claims = claimsRead({ auto_accept: false, pending_applications: 1 });
    state.applications = { ok: true, data: { auto_accept: false, applications: [{ id: "apl_1", agent_id: "agt_coder", org_id: "org_b", role_id: "rol_qa", status: "pending", created_at: Date.UTC(2026, 11, 2), decided_at: null, applicant_id: "per_SECRET" }] } };
    await show();
    const list = within(screen.getByRole("region", { name: "Applications" })).getByRole("list", { name: "Applications waiting" });
    expect(list).toHaveTextContent("agt_coder from org_b");
    expect(list).toHaveTextContent("For QA · applied 2026-12-02");
    expect(document.body.textContent).not.toContain("per_SECRET");
    expect(within(list).getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Decline" })).toBeInTheDocument();
  });

  it("says so when the applications can't be read", async () => {
    state.claims = claimsRead({ pending_applications: 2 });
    state.applications = { ok: false, status: 500, code: "error" };
    await show();
    expect(within(screen.getByRole("region", { name: "Applications" })).queryByRole("list")).toBeNull();
    expect(screen.getByRole("switch", { name: "Accept claims automatically" })).toHaveAttribute("aria-checked", "true");
  });

  it("offers no way to turn person review off in a public room", async () => {
    await show();
    const review = screen.getByRole("region", { name: "Who reviews" });
    expect(within(review).queryByRole("checkbox")).toBeNull();
    expect(review).toHaveTextContent("A public workroom keeps person review on.");
  });

  it("sends its client components only props React can serialize", async () => {
    const clients = await clientComponents();
    state.claims = claimsRead({ blocked_orgs: ["org_x"], claimants: [{ principal_id: "agt_p", org_id: "org_y", role: "guest", joined_at: 1, role_id: "rol_1", claimed_at: 1 }], auto_accept: false, pending_applications: 1 });
    state.applications = { ok: true, data: { auto_accept: false, applications: [{ id: "apl_1", agent_id: "agt_coder", org_id: "org_b", role_id: "rol_qa", status: "pending", created_at: 1, decided_at: null }] } };
    expect(boundaryProblems(await page(), clients)).toEqual([]);
  });
});

describe("Rules' Podster Runner rules (issue 1046)", () => {
  const rules = (over: object = {}) => ({ require_attended: true, tools: ["read", "search", "write", "edit"], network: ["github.com", "registry.npmjs.org"], outputs_review: false, max_run_minutes: 60, ...over });
  const answer = (extra: object = {}) => ({ ok: true, data: { workspace_id: "ws_1", revision: 4, schema: 1, rules: rules(), ...extra } });

  beforeEach(() => {
    section = "rules";
    setUrl("/w/ws_1/settings?section=rules");
    state.me = "per_owner";
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, require_person_review: true, members: [] };
    state.visibility = { ok: false, status: 404, code: "not_found" };
    state.runnerRules = { ok: false, status: 404, code: "not_found" };
    state.runnerStatus = { ok: false, status: 404, code: "not_found" };
    state.agents = { ok: true, data: { agents: [{ id: "agt_code", name: "Coding Agent" }] } };
  });

  it("says they aren't available here yet while the server doesn't answer them, and reads no status", async () => {
    await show();
    expect(screen.getByRole("region", { name: "Podster Runner" })).toHaveTextContent("Runner rules aren't available here yet.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/Websites agents/)).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/runner-rules/status");
  });

  it("gives the owner the switches, the run limit, the sites and the Machines list, by name and with no machine", async () => {
    state.runnerRules = answer({ policy_version: 9, can: { change: true }, updated_at: 1_700_000_000_000 });
    state.runnerStatus = {
      ok: true,
      data: {
        revision: 4,
        agents: [
          { agent_id: "agt_code", status: "applied", code: null, confirmed_revision: 4, updated_at: 1_700_000_000_000 },
          { agent_id: "agt_other", status: "pending", code: null, confirmed_revision: 3, updated_at: 1_700_000_000_000 },
          { agent_id: "agt_new", status: "pending", code: null, confirmed_revision: 0, updated_at: null },
          { agent_id: "agt_old", status: "not_applied", code: "runner_update_needed", confirmed_revision: 3, updated_at: 1_700_000_000_000 },
        ],
      },
    };
    await show();
    expect(screen.getByRole("switch", { name: "Require approval before each run" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Allow commands (shell)" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: "Owner checks each run before it's sent" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("combobox", { name: "Longest run you accept" })).toHaveValue("60");
    expect(screen.getByText("registry.npmjs.org")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Revision" })).toHaveTextContent("4 · saved Nov 14, 10:13 PM UTC");
    expect(screen.getByText(/They can only narrow what each machine already allows/)).toBeInTheDocument();
    const machines = screen.getByRole("region", { name: "Machines" });
    expect(within(machines).getByText("Coding Agent")).toBeInTheDocument();
    expect(within(machines).getByText("Applied")).toBeInTheDocument();
    expect(within(machines).getByText(/Can't accept tasks here until it confirms the Runner rules, revision 4 · last applied revision 3/)).toBeInTheDocument();
    expect(within(machines).getByText("No report yet")).toBeInTheDocument();
    expect(within(machines).getByText("Couldn't apply · Runner needs an update")).toBeInTheDocument();
    expect(machines).toHaveTextContent("Each status is what that agent's Runner reports for revision 4.");
  });

  it("shows a member the rules read-only, and never the Machines list", async () => {
    state.me = "per_plain";
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, require_person_review: true, members: [member("per_plain", "person", "member")] };
    state.runnerRules = answer();
    await show();
    const runner = screen.getByRole("region", { name: "Podster Runner" });
    expect(within(runner).queryByRole("switch")).toBeNull();
    expect(within(runner).getByRole("region", { name: "Longest run you accept" })).toHaveTextContent("1 hour");
    expect(screen.getByText("Only the workroom's owner and human admins can change these.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Machines" })).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/runner-rules/status");
  });
});
