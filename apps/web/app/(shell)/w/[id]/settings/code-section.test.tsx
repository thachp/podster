import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";

const OFF = { ok: false, status: 404, code: "not_found" };
const state = vi.hoisted(() => ({ room: null as unknown, asked: [] as string[], grants: null as unknown, repository: null as unknown, release: null as unknown, visibility: null as unknown, installations: { ok: false, status: 404, code: "not_found" } as unknown }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/v1/workspaces/ws_1") return { ok: true, data: state.room };
    if (path === "/api/v1/workspaces/ws_1/repository/grants") return state.grants;
    if (path === "/api/v1/workspaces/ws_1/repository") return state.repository;
    if (path === "/api/v1/workspaces/ws_1/release-config") return state.release;
    if (path === "/api/v1/workspaces/ws_1/visibility") return state.visibility;
    if (path === "/api/github/upstream/installations") return state.installations;
    if (path === "/api/agents") return { ok: true, data: { agents: [] } };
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

// Code and releases is a section of Settings since 2026-11-29; `/team/code` redirects to it.
const { default: Settings } = await import("./page");
const show = async (query: Record<string, string> = {}) => render((await Settings({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve({ section: "code", ...query }) })) as ReactElement);
/** Opens Settings' Actions menu (issue 789) and the item's dialog, and gives back the dialog. */
const openAction = async (item: string) => {
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  return screen.findByRole("dialog");
};
const grant = { id: "pg_1", principal_id: "agt_1", action: "push", delegated_by: "per_owner", created_at: 1, expires_at: null, revoked_at: null, state: "live" };

describe("repository access on Code and releases", () => {
  beforeEach(() => {
    setUrl("/w/ws_1/settings?section=code");
    state.asked.length = 0;
    state.release = { ok: false, status: 409, code: "release_not_available" };
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [{ principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" }] };
    state.grants = OFF;
    state.repository = OFF;
    state.visibility = { ok: true, data: { visibility: "private" } };
  });

  it("says nothing is connected while repositories are off, and spends one read learning that", async () => {
    await show();
    expect(screen.queryByText("Repository access")).toBeNull();
    expect(screen.getAllByText(/^Not connected\./)).toHaveLength(2);
    expect(state.asked.filter((path) => path.includes("/repository"))).toEqual(["/api/v1/workspaces/ws_1/repository"]);
  });

  it("never reads the grants while off, so a failing grants read can't add a heading", async () => {
    state.grants = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.queryByText("Repository access")).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/repository/grants");
  });

  it("shows nothing when neither read can say whether the feature is on", async () => {
    state.repository = { ok: false, status: 429, code: "rate_limited" };
    state.grants = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.queryByText("Repository access")).toBeNull();
  });

  it("says it couldn't refresh the grants once the feature is known to be on", async () => {
    state.repository = { ok: true, data: { request: null, repository: null } };
    state.grants = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.getByRole("heading", { name: "Repository access" })).toBeInTheDocument();
    expect(screen.getByText(/Couldn't refresh/)).toBeInTheDocument();
  });

  it("takes a refused repository read as on, for someone who doesn't see the whole room, and shows their own grant", async () => {
    state.repository = { ok: false, status: 403, code: "not_allowed" };
    state.grants = { ok: true, data: { grants: [grant] } };
    await show();
    expect(screen.getByRole("heading", { name: "Repository access" })).toBeInTheDocument();
  });

  it("shows nothing while on with no repository and no grants", async () => {
    state.grants = { ok: true, data: { grants: [] } };
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true } };
    await show();
    expect(screen.queryByText("Repository access")).toBeNull();
  });

  it("shows the grants, and offers the owner's grant from Settings' Actions menu, once the room has a repository", async () => {
    state.grants = { ok: true, data: { grants: [grant] } };
    state.repository = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/x", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } } };
    await show();
    expect(screen.getByRole("heading", { name: "Repository access" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Grant" })).toBeNull();
    expect(screen.getByRole("button", { name: "Take back" })).toBeInTheDocument();
    // Release isn't available here, so the menu holds only the repository grant.
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Grant repository access"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Grant repository access" }));
    expect(within(await screen.findByRole("dialog")).getByRole("button", { name: "Grant" })).toBeInTheDocument();
  });

  it("offers the owner themselves in the grant form, and no owner the room records as having left", async () => {
    state.grants = { ok: true, data: { grants: [] } };
    state.repository = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/x", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } } };
    const room = state.room as { owner: string; owner_left_at?: number; members: unknown[] };
    room.owner = "per_else";
    room.members = [...room.members, { principal_id: "per_owner", kind: "person", org_id: "org_a", role: "admin" }];
    const first = await show();
    await openAction("Grant repository access");
    expect(within(screen.getByLabelText("Participant")).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual(["", "per_else", "agt_1", "per_owner"]);
    first.unmount();
    room.owner_left_at = 1;
    await show();
    await openAction("Grant repository access");
    expect(within(screen.getByLabelText("Participant")).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual(["", "agt_1", "per_owner"]);
  });

  it("offers an admin who isn't the owner the same form and take-back, and someone who manages nothing neither", async () => {
    const linked = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/x", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } } };
    // The viewer isn't the owner. The room shows them its policy version, as it does only to those who manage it.
    const room = state.room as { owner: string; policy_version: number | null; members: unknown[] };
    room.owner = "per_else";
    room.members = [...room.members, { principal_id: "per_owner", kind: "person", org_id: "org_a", role: "admin" }];
    state.grants = { ok: true, data: { grants: [{ ...grant, delegated_by: "per_else" }] } };
    state.repository = linked;
    const first = await show();
    expect(screen.getByRole("button", { name: "Take back" })).toBeInTheDocument();
    expect(within(await openAction("Grant repository access")).getByRole("button", { name: "Grant" })).toBeInTheDocument();
    first.unmount();
    // A plain member: no policy version, and nothing to grant or take back with, so no Actions menu at all.
    room.policy_version = null;
    await show();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Grant" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Take back" })).toBeNull();
  });
});

describe("Code and releases, by who's looking", () => {
  const linked = { ok: true, data: { request: null, repository: { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/x", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } } };

  beforeEach(() => {
    setUrl("/w/ws_1/settings?section=code");
    state.asked.length = 0;
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, require_person_review: true, members: [{ principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" }] };
    state.repository = linked;
    state.grants = { ok: true, data: { grants: [grant] } };
    state.release = { ok: true, data: { enabled: false, approval_policy: "person", environments: ["production"], default_host: null, version: 1, updated_at: null, set_by: null } };
  });

  it("gives the owner the review setting and release, as Settings' Code and releases section", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Settings section" }).querySelector('[aria-pressed="true"]')).toHaveTextContent("Code and releases");
    expect(screen.getByRole("region", { name: "Code and releases" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Require a person to review/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save review setting" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Required checks" })).toBeInTheDocument();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/release-config");
  });

  // The owner's decision of 2026-12-03: "Merge when approved", a toggle like the demo's on this page, the owner's alone.
  it("gives the owner the Merge when approved switch, and sends its own field with the room's policy version", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? "null")) });
      return new Response(JSON.stringify({ merge_when_approved: true, policy_version: 4 }), { status: 200 });
    });
    await show();
    const toggle = screen.getByRole("switch", { name: "Merge when approved" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Approving a task merges nothing. Someone who may merge it does that as a separate step.")).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(sent).toEqual([{ url: "/api/v1/workspaces/ws_1/merge-when-approved", method: "PUT", body: { policy_version: 3, merge_when_approved: true } }]);
    vi.unstubAllGlobals();
  });

  it("shows anyone but the owner whether Merge when approved is on, read-only, and says so on Approve", async () => {
    state.room = { ...(state.room as object), owner: "per_other", merge_when_approved: true, members: [{ principal_id: "per_owner", kind: "person", org_id: "org_a", role: "admin" }] };
    await show();
    expect(screen.queryByRole("switch", { name: "Merge when approved" })).toBeNull();
    expect(screen.getByText("Only the workroom's owner can change this.")).toBeInTheDocument();
    expect(screen.getByText("Approving a task also asks Podster to merge it, when whoever approves may merge it themselves. Otherwise merging stays a separate step.")).toBeInTheDocument();
    expect(screen.getByText(/Approving never releases it, and merges it only as Merge when approved says\./)).toBeInTheDocument();
  });

  it("offers both grants from one Actions menu in the header, where release takes deployment grants, and nobody who manages nothing any", async () => {
    state.release = { ok: true, data: { enabled: true, approval_policy: "person", environments: ["production"], default_host: null, custom_host: null, version: 1, updated_at: null, set_by: null } };
    state.visibility = { ok: true, data: { visibility: "public" } };
    const first = await show();
    const header = screen.getByRole("banner", { hidden: true });
    await userEvent.click(within(header).getByRole("button", { name: "Actions" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Grant repository access", "Grant deployment"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Grant deployment" }));
    const dialog = await screen.findByRole("dialog", { name: "Give a deployment grant" });
    expect(within(dialog).getByRole("form", { name: "Give a deployment grant" })).toBeInTheDocument();
    first.unmount();
    (state.room as { status: string }).status = "archived";
    await show();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
  });

  it("passes the room's visibility to the review setting: no way to turn it off once known public, and the control while unknown", async () => {
    (state.room as { require_person_review: boolean }).require_person_review = true;
    state.visibility = { ok: true, data: { visibility: "public" } };
    const known = await show();
    expect(screen.queryByRole("checkbox", { name: /Require a person to review/ })).toBeNull();
    expect(screen.getByText(/A public workroom keeps person review on/)).toBeInTheDocument();
    known.unmount();
    state.visibility = { ok: false, status: 500, code: "error" };
    await show();
    expect(screen.getByRole("checkbox", { name: /Require a person to review/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save review setting" })).toBeInTheDocument();
  });

  it("shows a member the same rows read-only, and never spends the owner's reads on them", async () => {
    (state.room as { policy_version: number | null }).policy_version = null;
    await show();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save review setting" })).toBeNull();
    expect(screen.getByText("A person must review here. Agents can't be named reviewer.")).toBeInTheDocument();
    expect(screen.getByText(/Only this workroom's owner and admins can see and change release/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Take back" })).toBeNull();
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/release-config");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/visibility");
  });

  it("lists repository access under its row's own heading, once", async () => {
    await show();
    expect(screen.getAllByRole("heading", { name: "Repository access" })).toHaveLength(1);
  });
});

describe("linking the person's own repository again, after a refused link", () => {
  const INSTALLATIONS = "/api/github/upstream/installations";
  beforeEach(() => {
    setUrl("/w/ws_1/settings?section=code&repository=link-refused");
    state.asked.length = 0;
    state.release = { ok: false, status: 409, code: "release_not_available" };
    state.room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [] };
    state.grants = { ok: true, data: { grants: [] } };
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true, may_request: true } };
    state.visibility = { ok: true, data: { visibility: "private" } };
    state.installations = { ok: true, data: { installations: [{ id: 7, account_name: "bakery-on-elm" }], truncated: false } };
  });

  it("offers Try again and Use a new repository instead where the address asks and the installations read answers", async () => {
    await show({ repository: "link-refused" });
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use a new repository instead" })).toBeInTheDocument();
    expect(state.asked).toContain(INSTALLATIONS);
  });

  it("opens the picker with GitHub's word when the person comes back from GitHub", async () => {
    await show({ github: "connected" });
    expect(screen.getByText("Podster can read your repositories now. Pick one.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("is hidden, as at Start a workroom, while the installations read answers as a missing route", async () => {
    state.installations = OFF;
    await show({ repository: "link-refused" });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByLabelText("Repository name")).toBeInTheDocument();
  });

  it("offers both after a failed link without the address asking, beside Retry setup", async () => {
    setUrl("/w/ws_1/settings?section=code");
    state.repository = { ok: true, data: { request: { id: "rr_1", state: "failed", name: "x", visibility: "public", reason: "upstream_empty", requested_by: "per_owner", requested_at: 1, updated_at: 1, attempts_left: 4, source: "upstream" }, repository: null, delegated: true, may_request: true } };
    await show();
    expect(state.asked).toContain(INSTALLATIONS);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use a new repository instead" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeInTheDocument();
  });

  it("spends no installations read unless the address asks, the room has nothing yet and the viewer runs its repository", async () => {
    await show();
    expect(state.asked).not.toContain(INSTALLATIONS);
    for (const request of [
      { id: "rr_1", state: "pending", name: "x", visibility: "public", reason: null, requested_by: "per_owner", requested_at: 1, updated_at: 1, attempts_left: 5, source: "upstream" },
      { id: "rr_1", state: "failed", name: "x", visibility: "public", reason: "name_taken", requested_by: "per_owner", requested_at: 1, updated_at: 1, attempts_left: 4, source: "managed" },
    ]) {
      state.repository = { ok: true, data: { request, repository: null, delegated: true, may_request: true } };
      await show({ repository: "link-refused" });
      expect(state.asked, request.state).not.toContain(INSTALLATIONS);
    }
    state.repository = { ok: true, data: { request: null, repository: null, delegated: true, may_request: true } };
    state.room = { ...(state.room as object), policy_version: null };
    await show({ repository: "link-refused" });
    expect(state.asked).not.toContain(INSTALLATIONS);
  });
});
