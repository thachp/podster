import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { isValidElement, type ReactElement } from "react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";

// Ship (DEMO-TO-WEB.md slice 7), rendered from mocked gateway reads: the header's button group, the three steps, and which
// reads are spent for whom.

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BUILD = `bld_${"1a".repeat(16)}`;
const REL_A = `rel_${"0a".repeat(16)}`;
const notFound = { ok: false, status: 404, code: "not_found" };

const state = vi.hoisted(() => ({ asked: [] as string[], replies: new Map<string, unknown>(), breaks: new Set<string>() }));
/** Each of Ship's derived parts, made to throw on demand: a test adds its name to `state.breaks`. */
const breakable = vi.hoisted(() => <M extends Record<string, unknown>>(module: M, names: string[]) =>
  Object.fromEntries(
    Object.entries(module).map(([name, value]) => [
      name,
      names.includes(name) && typeof value === "function"
        ? (...args: unknown[]) => {
            if (state.breaks.has(name)) throw new TypeError("odd answer");
            return (value as (...args: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  ) as M,
);
vi.mock("./release-history", async (original) => breakable(await original<Record<string, unknown>>(), ["historyRead", "releaseNow"]));
vi.mock("./room-app", async (original) => breakable(await original<Record<string, unknown>>(), ["roomAppRead"]));
vi.mock("./ship-model", async (original) => breakable(await original<Record<string, unknown>>(), ["releasePlan"]));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    const exact = state.replies.get(path);
    if (exact !== undefined) return exact;
    const prefix = [...state.replies.keys()].find((key) => key.endsWith("*") && path.startsWith(key.slice(0, -1)));
    return prefix ? state.replies.get(prefix) : { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_owner", org_id: "org_a", orgs: ["org_a"], admin_orgs: [] } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
  signInPath: (next: string) => `/sign-in?next=${next}`,
}));

const { default: Ship } = await import("./page");
const { LIVE_FAILED } = await import("./section-boundary");
const show = async (section?: string) => {
  setUrl(section ? `/w/ws_1/ship?section=${section}` : "/w/ws_1/ship");
  return render((await Ship({ params: Promise.resolve({ id: "ws_1" }) })) as ReactElement);
};

const room = { id: "ws_1", name: "Launch room", owner: "per_owner", owner_org: "org_a", status: "active", policy_version: 3, members: [] };
const config = { enabled: true, approval_policy: "person", environments: ["production"], default_host: "k3v9q2.apps.example", custom_host: null, version: 4, set_by: null, updated_at: null };
const served = { id: REL_A, task_id: "tsk_a", commit_sha: SHA_A, state: "served", build_id: BUILD, storage_warning: false, requested_by: "per_owner", requested_at: 150, served_at: 160, failure_code: null, finished_at: 160, merges: { included: [{ task_id: "tsk_a", merge_sha: SHA_A }], excluded: [{ task_id: "tsk_b", merge_sha: SHA_B }] } };
const task = (id: string, title: string) => ({ id, title, requester: "per_owner", assignee: null, reviewer: "per_owner", status: "completed", version: 1, due_at: null, follow_up_of: null, submission_no: 1, needs_attention: false });
const status = (sha: string, at: number, release: unknown = { exists: false }) => ({ ok: true, data: { task_id: "t", linked: true, pull_request: null, checks: null, merge: { state: "succeeded", reason: null, observed_at: at, sha, requested_by: null }, release, preview: { exists: false } } });
const REL_Z = `rel_${"0e".repeat(16)}`;
/** tsk_z's release, r1, live once and since replaced: one Go back may offer. */
const replacedZ = { id: REL_Z, number: 1, task_id: "tsk_z", commit_sha: "c".repeat(40), state: "replaced", served: false, requested_at: 1, approved_at: 2, finished_at: 3, rollback_to: null, failure_code: null };
const grant = { id: "pg_1", principal_id: "per_owner", action: "deploy", delegated_by: "per_owner", created_at: 1, expires_at: null, revoked_at: null, state: "live" };

function owner({ visibility = "public", tasks = [task("tsk_a", "Ship the todo app")], statuses = { tsk_a: status(SHA_A, 100) } as Record<string, unknown> } = {}) {
  state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: room });
  state.replies.set("/api/v1/workspaces/ws_1/preview", { ok: true, data: { preview: { state: "active", serving: served, replacement: null, default_host: "p-7f3k2q9m.podster.site", custom_host: null } } });
  state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: true, data: config });
  state.replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { visibility } });
  state.replies.set("/api/v1/workspaces/ws_1/repository", { ok: true, data: { repository: { full_name: "podsterdev/hello", status: "ready" } } });
  state.replies.set("/api/v1/workspaces/ws_1/tasks?*", { ok: true, data: { tasks, next_cursor: null } });
  state.replies.set("/api/v1/workspaces/ws_1/repository/grants", { ok: true, data: { grants: [grant] } });
  state.replies.set("/api/v1/workspaces/ws_1/release-approvals", { ok: true, data: { releases: [], more: false } });
  state.replies.set("/api/v1/workspaces/ws_1/app-hostname", { ok: true, data: { request: null } });
  state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: [replacedZ], next_cursor: null } });
  for (const [id, reply] of Object.entries(statuses)) state.replies.set(`/api/v1/workspaces/ws_1/tasks/${id}/release-status`, reply);
}

beforeEach(() => {
  state.asked.length = 0;
  state.replies.clear();
  state.breaks.clear();
});

describe("the header", () => {
  it("is a button group with Releases selected, and Settings and Infrastructure switch content without leaving /ship or reading again", async () => {
    owner();
    await show();
    const group = screen.getByRole("group", { name: "Ship" });
    expect(within(group).getByRole("button", { name: "Releases" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "Release to customers" })).toBeVisible();
    const reads = state.asked.length;
    await userEvent.click(within(group).getByRole("button", { name: "Settings" }));
    expect(within(group).getByRole("button", { name: "Settings" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "App's custom domain" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Release to customers" })).toBeNull();
    await userEvent.click(within(group).getByRole("button", { name: "Infrastructure" }));
    expect(screen.getByRole("heading", { name: "What Podster runs for this workroom" })).toBeVisible();
    expect(state.asked.length).toBe(reads);
    expect(routerCalls.push + routerCalls.refresh).toBe(0);
  });

  it("opens on the section the URL names", async () => {
    owner();
    await show("settings");
    expect(within(screen.getByRole("group", { name: "Ship" })).getByRole("button", { name: "Settings" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Releases, as three steps", () => {
  it("says where the release comes from, by the room's release candidate (issue 835, slice R3)", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/release-candidate", { ok: true, data: { branch: "main", sha: SHA_A, task_id: "tsk_a", task_ids_since_live: ["tsk_a"], live_release_id: null, verified_at: 5, state: "ready" } });
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/release-candidate");
    expect(document.body).toHaveTextContent(`From main at ${SHA_A.slice(0, 7)} · includes 1 task (Ship the todo app)`);
  });

  it("with a current preview, offers Release to customers naming its build, and says the task is in the preview", async () => {
    owner();
    await show();
    expect(screen.getByRole("heading", { name: "Approved, not live yet" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Approved, not live yet" })).getByText("In the preview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Release to customers" })).toBeInTheDocument();
    expect(document.body).toHaveTextContent("Customers get build bld_1a1a1a1a");
  });

  it("with an approved task newer than the preview, replaces Release to customers with Update preview, and says the task isn't in it", async () => {
    owner({ tasks: [task("tsk_b", "Add a filter"), task("tsk_a", "Ship the todo app")], statuses: { tsk_a: status(SHA_A, 100), tsk_b: status(SHA_B, 200) } });
    await show();
    expect(screen.queryByRole("button", { name: "Release to customers" })).toBeNull();
    expect(screen.getByRole("button", { name: "Update preview" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Approved, not live yet" })).getByText("Not in the preview yet")).toBeInTheDocument();
  });

  it("in a private room, says it can't release and shows no release control (decision 251)", async () => {
    owner({ visibility: "private" });
    await show();
    expect(document.body).toHaveTextContent("Only a public workroom can release");
    expect(screen.queryByRole("button", { name: /Release to customers|Go back/ })).toBeNull();
  });

  it("shows a release waiting for approval inline for the owner, as the approvals list answered them", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/release-approvals", {
      ok: true,
      data: { releases: [{ id: `rel_${"0c".repeat(16)}`, task_id: "tsk_a", commit_sha: SHA_A, state: "awaiting_approval", requested_by: "per_owner", requested_at: 1, from_preview: REL_A, build_id: BUILD, preview_served_at: 160, storage_warning: false, preview_replaced: false, preview_notice: null, storage_notice: null }], more: false },
    });
    await show();
    const waiting = screen.getByRole("list", { name: "Releases waiting for approval" });
    expect(within(waiting).getByRole("button", { name: "Approve release of commit aaaaaaaaaaaa" })).toBeInTheDocument();
  });

  it("reads the release status of at most 8 finished tasks, and always the preview's own", async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => task(`tsk_${i}`, `Task ${i}`));
    tasks.push(task("tsk_a", "Ship the todo app"));
    state.replies.set("/api/v1/workspaces/ws_1/tasks/*", status(SHA_B, 50));
    owner({ tasks });
    await show();
    const statusReads = state.asked.filter((path) => path.endsWith("/release-status"));
    expect(statusReads).toHaveLength(9);
    expect(statusReads).toContain("/api/v1/workspaces/ws_1/tasks/tsk_a/release-status");
    expect(document.body).toHaveTextContent("Ship checked the 8 newest finished tasks.");
  });

  it("for someone the release configuration doesn't answer, reads no approvals or domain, and offers no preview command", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/repository/grants", { ok: true, data: { grants: [] } });
    await show();
    for (const path of ["/api/v1/workspaces/ws_1/release-approvals", "/api/v1/workspaces/ws_1/app-hostname", "/api/v1/workspaces/ws_1/app", "/api/v1/workspaces/ws_1/preview-hostname"]) expect(state.asked).not.toContain(path);
    expect(screen.queryByRole("button", { name: /Delete preview|Update preview|Release to customers/ })).toBeNull();
  });

  it("a guest with a deployment grant, whom the visibility and release history reads refuse, keeps History and Go back from the task statuses, and a private room's refusal beside the control", async () => {
    owner({ statuses: { tsk_a: status(SHA_A, 100), tsk_z: status("c".repeat(40), 90, { exists: true, release_id: REL_Z, commit_sha: "c".repeat(40), state: "replaced", observed_at: 1, failure_code: null, served: false, result_url: null, waiting: null }) }, tasks: [task("tsk_a", "Ship the todo app"), task("tsk_z", "Old work")] });
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/visibility", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: false, status: 403, code: "not_allowed" });
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/visibility");
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/releases");
    // listReleases refuses a guest (2026-11-29), so History is each checked task's latest release, as before, unnumbered.
    const row = within(screen.getByRole("list", { name: "Release history" })).getByRole("listitem");
    expect(row.textContent).toMatch(/^ccccccc.*Old work.*Replaced by a later release/);
    expect(screen.getByRole("region", { name: "History" })).toHaveTextContent("for the 2 tasks Ship read.");
    expect(screen.getByRole("button", { name: "Go back to the release of commit ccccccc" })).toBeInTheDocument();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "release_needs_public_room" } }), { status: 409 }));
    await userEvent.click(screen.getByRole("button", { name: "Release to customers" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ask to release" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only a public workroom can publish");
    expect(screen.getByRole("button", { name: "Release to customers" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("lists History from the room's releases, by number, with Go back for whoever holds a deployment grant", async () => {
    owner({ statuses: { tsk_a: status(SHA_A, 100), tsk_z: status("c".repeat(40), 90, { exists: true, release_id: REL_Z, commit_sha: "c".repeat(40), state: "replaced", observed_at: 1, failure_code: null, served: false, result_url: null, waiting: null }) }, tasks: [task("tsk_a", "Ship the todo app"), task("tsk_z", "Old work")] });
    await show();
    const row = within(screen.getByRole("list", { name: "Release history" })).getByRole("listitem");
    expect(row.textContent).toMatch(/^r1ccccccc.*Old work.*Replaced by a later release/);
    expect(within(row).getByRole("button", { name: "Go back to the release of commit ccccccc" })).toBeInTheDocument();
  });

  it("a member with a deployment grant in a private room reads the value, says it can't release and shows no release control (decision 275)", async () => {
    owner({ visibility: "private" });
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/visibility");
    expect(document.body).toHaveTextContent("Only a public workroom can release");
    expect(screen.queryByRole("button", { name: /Release to customers|Go back/ })).toBeNull();
  });

  it("in an archived room, still lists History, with no Go back", async () => {
    owner({ statuses: { tsk_a: status(SHA_A, 100), tsk_z: status("c".repeat(40), 90, { exists: true, release_id: REL_Z, commit_sha: "c".repeat(40), state: "replaced", observed_at: 1, failure_code: null, served: false, result_url: null, waiting: null }) }, tasks: [task("tsk_a", "Ship the todo app"), task("tsk_z", "Old work")] });
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, status: "archived" } });
    await show();
    expect(within(screen.getByRole("list", { name: "Release history" })).getByText(/Old work/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Go back/ })).toBeNull();
  });

  it("says a failed release history read as a failure", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: false, status: 500, code: "internal_error" });
    await show();
    const history = screen.getByRole("region", { name: "History" });
    expect(within(history).getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(history).not.toHaveTextContent("No release");
  });

  it("a member with a deployment grant in a public room, from the value alone, is offered Release to customers (decision 275)", async () => {
    owner({ visibility: "public" });
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    await show();
    expect(screen.getByRole("button", { name: "Release to customers" })).toBeInTheDocument();
    for (const path of ["/api/v1/workspaces/ws_1/release-approvals", "/api/v1/workspaces/ws_1/app-hostname", "/api/v1/workspaces/ws_1/app", "/api/v1/workspaces/ws_1/preview-hostname"]) expect(state.asked).not.toContain(path);
  });

  it("a public room's owner whose visibility read fails is offered release, for the server to decide", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/visibility", { ok: false, status: 500, code: "internal_error" });
    await show();
    expect(screen.getByRole("button", { name: "Release to customers" })).toBeInTheDocument();
  });

  it("with release off for the deployment, reads nothing more and says it's unavailable", async () => {
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: room });
    state.replies.set("/api/v1/workspaces/ws_1/preview", notFound);
    state.replies.set("/api/v1/workspaces/ws_1/release-config", notFound);
    await show();
    expect(state.asked.toSorted()).toEqual(["/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/preview", "/api/v1/workspaces/ws_1/release-config"]);
    expect(document.body).toHaveTextContent("Release isn't available on this Podster deployment");
    expect(screen.queryByRole("button", { name: /Release to customers/ })).toBeNull();
  });
});

describe("where the release stands now (gap item 4)", () => {
  const ID = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
  const rec = (n: number, state: string, served = false, extra: Record<string, unknown> = {}) => ({ id: ID(n), number: n, task_id: "tsk_z", commit_sha: String(n % 10).repeat(40), state, served, requested_at: n, approved_at: null, finished_at: null, rollback_to: null, failure_code: null, ...extra });
  const releases = (...rows: unknown[]) => state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: rows, next_cursor: null } });

  it("shows the live banner with its host, Open live site and Go back to the newest replaced release, which asks for a rollback", async () => {
    owner();
    releases(rec(4, "awaiting_confirmation", true, { served_at: Date.UTC(2026, 10, 24, 9, 0) }), rec(3, "replaced"));
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: ID(4), kind: "static", store: { exists: false, state: null }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
    await show();
    const banner = screen.getByRole("region", { name: "Release 4 is live" });
    expect(banner).toHaveTextContent("k3v9q2.apps.example · since Nov 24, 9:00 AM UTC");
    expect(within(banner).getByRole("link", { name: "Open live site" })).toHaveAttribute("href", "https://k3v9q2.apps.example/");
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      sent.push(url);
      return new Response(JSON.stringify({ id: ID(5), state: "awaiting_approval" }), { status: 200 });
    });
    await userEvent.click(within(banner).getByRole("button", { name: "Something wrong? Go back…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Go back to release 3?");
    expect(dialog).toHaveTextContent("It needs approval by the owner or an admin");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask to go back" }));
    expect(await within(banner).findByText(/Going back to commit 3333333 waits for the owner or an admin/)).toBeInTheDocument();
    expect(sent).toEqual([`/api/v1/workspaces/ws_1/releases/${ID(3)}/rollback`]);
    vi.unstubAllGlobals();
  });

  // The architect's ruling of 2026-12-28 (PR 1391's staging run): the approval dialog says it's a rollback, to which release.
  it("words a waiting rollback's approval by the release it goes back to and the one it takes off, from the release list", async () => {
    owner();
    releases(rec(5, "awaiting_approval", false, { rollback_to: ID(3) }), rec(4, "served", true), rec(3, "replaced"));
    state.replies.set("/api/v1/workspaces/ws_1/release-approvals", { ok: true, data: { releases: [{ id: ID(5), task_id: "tsk_z", commit_sha: "3".repeat(40), state: "awaiting_approval", requested_by: "per_owner", requested_at: 5, env_version: 0, env_static: true, env_changes: null, rollback_env_version: 0, rollback_env: null, services_changes: null, services_switch: true }], more: false } });
    await show();
    const waiting = screen.getByRole("list", { name: "Releases waiting for approval" });
    await userEvent.click(within(waiting).getByRole("button", { name: "Approve going back to commit 333333333333" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Approve going back to release 3?");
    expect(dialog).toHaveTextContent("Podster serves release 3's kept copy again");
    expect(dialog).toHaveTextContent("Serving the kept copy uploads nothing new and builds nothing. Release 4 stops being served");
    expect(dialog).not.toHaveTextContent("uploads exactly commit");
  });

  it("offers no Go back without the viewer's own deployment grant, in a private room or in an archived one", async () => {
    for (const setup of [
      () => state.replies.set("/api/v1/workspaces/ws_1/repository/grants", { ok: true, data: { grants: [] } }),
      () => state.replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { visibility: "private" } }),
      () => state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, status: "archived" } }),
    ]) {
      state.replies.clear();
      owner();
      releases(rec(4, "served", true), rec(3, "replaced"));
      setup();
      const { unmount } = await show();
      expect(screen.getByRole("region", { name: "Release 4 is live" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Go back/ })).toBeNull();
      unmount();
    }
  });

  it("says a release on its way with its steps, and offers no Go back meanwhile", async () => {
    owner();
    releases(rec(5, "uploading"), rec(4, "served", true), rec(3, "replaced"));
    await show();
    const going = screen.getByRole("region", { name: "Releasing…" });
    const steps = within(going).getAllByRole("listitem").map((item) => item.textContent);
    expect(steps).toEqual(["Build, done", "Upload, under way", "Switch customers over, not yet", "Health check, not yet"]);
    expect(screen.queryByRole("button", { name: "Something wrong? Go back…" })).toBeNull();
  });

  it("says a failed release's reason in words and as its code, what customers kept, Try again to step 3 and Write a fix task to the Board", async () => {
    owner();
    releases(rec(5, "failed", false, { failure_code: "release_marker_missing" }), rec(4, "served", true));
    await show();
    const failed = screen.getByRole("region", { name: "The release didn't go live" });
    expect(failed).toHaveTextContent("Release 5 stopped: the new version didn't answer on the app's address in time. Customers were kept on release 4. Nothing changed for them. Reason code: release_marker_missing.");
    expect(within(failed).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Build, done", "Upload, done", "Switch customers over, done", "!Health check, stopped here"]);
    expect(within(failed).getByRole("link", { name: "Try again" })).toHaveAttribute("href", "#ship-release");
    expect(within(failed).getByRole("link", { name: "Write a fix task" })).toHaveAttribute("href", "/w/ws_1/tasks");
    expect(within(failed).queryByRole("button")).toBeNull();
  });

  describe("each gate on Try again and Write a fix task, alone", () => {
    const failedPanel = async (setup: () => void) => {
      owner();
      releases(rec(5, "failed", false, { failure_code: "release_too_large" }));
      setup();
      await show();
      const failed = screen.getByRole("region", { name: "The release didn't go live" });
      return { tryAgain: within(failed).queryByRole("link", { name: "Try again" }), fixTask: within(failed).queryByRole("link", { name: "Write a fix task" }), failed };
    };

    it("hides Write a fix task in an archived room", async () => {
      const { fixTask } = await failedPanel(() => state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, status: "archived" } }));
      expect(fixTask).toBeNull();
    });

    it("hides Write a fix task from a guest, who keeps Try again with their own deployment grant", async () => {
      const { fixTask, tryAgain } = await failedPanel(() => state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, owner: "per_other", members: [{ principal_id: "per_owner", role: "guest" }] } }));
      expect(fixTask).toBeNull();
      expect(tryAgain).toHaveAttribute("href", "#ship-release");
    });

    it("shows Write a fix task to a member without a deployment grant, who isn't offered Try again", async () => {
      const { fixTask, tryAgain, failed } = await failedPanel(() => {
        state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, owner: "per_other", members: [{ principal_id: "per_owner", role: "member" }] } });
        state.replies.set("/api/v1/workspaces/ws_1/repository/grants", { ok: true, data: { grants: [] } });
      });
      expect(fixTask).toHaveAttribute("href", "/w/ws_1/tasks");
      expect(tryAgain).toBeNull();
      expect(failed).toHaveTextContent("Nothing changed for customers.");
    });

    it("hides Try again in a private room, and keeps Write a fix task", async () => {
      const { fixTask, tryAgain } = await failedPanel(() => state.replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { visibility: "private" } }));
      expect(tryAgain).toBeNull();
      expect(fixTask).toHaveAttribute("href", "/w/ws_1/tasks");
    });
  });

  it("after a go-back, says which release is live again and which is off the live site, with Release it again going through step 3", async () => {
    owner();
    releases(rec(5, "served", true, { rollback_to: ID(3) }), rec(4, "replaced"), rec(3, "replaced"));
    await show();
    expect(screen.getByRole("region", { name: "Release 3 is live again" })).toHaveTextContent("put back as release 5");
    const off = screen.getByRole("region", { name: "Release 4" });
    expect(off).toHaveTextContent("Off the live site");
    expect(within(off).getByRole("link", { name: "Release 4 again" })).toHaveAttribute("href", "#ship-release");
    expect(within(off).getByRole("link", { name: "Write a fix task" })).toHaveAttribute("href", "/w/ws_1/tasks");
    expect(screen.queryByRole("button", { name: "Something wrong? Go back…" })).toBeNull();
  });

  it("passes axe with the banner and a failed release on the page", async () => {
    owner();
    releases(rec(5, "failed", false, { failure_code: "release_marker_missing" }), rec(4, "served", true), rec(3, "replaced"));
    const { container } = await show();
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe("a member in a room with a separate Release branch (issue 951's staging check)", () => {
  const ID = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
  const SHA_C = "c".repeat(40);
  const PROMOTED = "d".repeat(40);
  const at = (h: number, m: number) => Date.UTC(2026, 11, 5, h, m);
  // r1 released tsk_a and was replaced when r2 went live. r2 is a promotion's merge commit, which no task names, carrying
  // tsk_a and tsk_b. tsk_c merged on the Preview branch after it and isn't promoted.
  const r1 = { id: ID(1), number: 1, task_id: "tsk_a", commit_sha: SHA_A, state: "replaced", served: false, requested_at: at(5, 0), approved_at: at(5, 2), served_at: at(5, 4), finished_at: at(6, 31), rollback_to: null, failure_code: null };
  const r2 = { id: ID(2), number: 2, task_id: null, commit_sha: PROMOTED, state: "served", served: true, requested_at: at(5, 36), approved_at: at(5, 37), served_at: at(6, 31), finished_at: null, rollback_to: null, failure_code: null };
  const member = (candidate: Record<string, unknown> | null) => {
    owner({ tasks: [task("tsk_c", "Khmer"), task("tsk_b", "Spanish"), task("tsk_a", "French")], statuses: { tsk_a: status(SHA_A, 100), tsk_b: status(SHA_B, 200), tsk_c: status(SHA_C, 300) } });
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: [r2, r1], next_cursor: null } });
    if (candidate) state.replies.set("/api/v1/workspaces/ws_1/release-candidate", { ok: true, data: { branch: "release", sha: PROMOTED, preview_sha: SHA_C, task_id: null, task_ids_since_live: [], live_release_id: ID(2), verified_at: 5, state: "ready", ...candidate } });
  };
  const approved = () => within(screen.getByRole("list", { name: "Approved, not live yet" })).getAllByRole("listitem").map((item) => item.textContent);

  it("lists in step 1 only the work the live release doesn't carry, by the server's record", async () => {
    member({ live_task_ids: ["tsk_b", "tsk_a"] });
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/release-candidate");
    expect(approved()).toEqual([expect.stringContaining("Khmer")]);
    // Step 3 still names no branch to a member: where a release comes from stays the owner's and admins'.
    expect(document.body).not.toHaveTextContent("From release at");
  });

  it("keeps every merge in step 1 where the server names another release live, or none", async () => {
    member({ live_task_ids: ["tsk_b", "tsk_a"], live_release_id: ID(1) });
    await show();
    expect(approved()).toHaveLength(3);
  });

  it("times each History row by when it went live, as the demo's rows do", async () => {
    member({ live_task_ids: ["tsk_b", "tsk_a"] });
    await show();
    const [live, replaced] = within(screen.getByRole("list", { name: "Release history" })).getAllByRole("listitem");
    expect(live.textContent).toMatch(/^r2ddddddd.*Dec 5, 6:31 AM UTC.*Live$/);
    expect(live).not.toHaveTextContent("5:36 AM");
    expect(replaced.textContent).toMatch(/^r1aaaaaaa.*Dec 5, 5:04 AM UTC.*Replaced by a later release/);
    expect(replaced).not.toHaveTextContent("6:31 AM");
    expect(screen.getByRole("region", { name: "Release 2 is live" })).toHaveTextContent("since Dec 5, 6:31 AM UTC");
  });
});

describe("Infrastructure", () => {
  it("shows only what Podster knows, and no table or row count (decision 267)", async () => {
    owner({ statuses: { tsk_a: status(SHA_A, 100, { exists: true, release_id: REL_A, commit_sha: SHA_A, state: "served", observed_at: 1, failure_code: null, served: true, result_url: "https://k3v9q2.apps.example/", waiting: null }) } });
    await show("infrastructure");
    const panel = screen.getByRole("region", { name: "What Podster runs for this workroom" });
    expect(panel).toHaveTextContent("k3v9q2.apps.example");
    expect(within(panel).getByRole("link", { name: "Open live app" })).toHaveAttribute("href", "https://k3v9q2.apps.example/");
    expect(panel).not.toHaveTextContent(/\brows?\b/);
  });

  it("sends the owner to Settings' Code and releases, where release is switched (since 2026-11-29)", async () => {
    owner();
    await show("infrastructure");
    const panel = screen.getByRole("region", { name: "What Podster runs for this workroom" });
    expect(within(panel).getByRole("link", { name: "Switched in Settings → Code and releases" })).toHaveAttribute("href", "/w/ws_1/settings?section=code");
    expect(panel).not.toHaveTextContent(/Rules/);
  });

  it("draws the owner what Podster bound to the live release, and nothing it didn't (2026-11-29)", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: REL_A, kind: "code", store: { exists: true, state: "ready" }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }, { host: "shop.example.com", kind: "custom" }] } });
    await show("infrastructure");
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/app");
    const panel = screen.getByRole("region", { name: "What Podster runs for this workroom" });
    const picture = within(panel).getByRole("img", { name: "The live app, a worker with code, reached at podster address k3v9q2.apps.example, custom domain shop.example.com, bound to its store (bound)." });
    for (const text of ["Worker with code", "shop.example.com", "Custom domain", "Store", "Bound"]) expect(picture).toHaveTextContent(text);
    expect(panel).not.toHaveTextContent(/\b(KV|R2|Queue|D1|wrangler)\b/);
  });

  it("lists the app's managed databases by binding name and draws the connected ones, never a database's name or ID (issue 892, slice 4)", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: REL_A, kind: "code", store: { exists: true, state: "ready" }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
    const made = { state: "made", failure: null };
    state.replies.set("/api/v1/workspaces/ws_1/app-services", {
      ok: true,
      data: {
        version: 2,
        services: [
          { id: `svc_${"a1".repeat(16)}`, binding: "ORDERS", kind: "d1", state: "connected", added_by: "per_owner", added_at: Date.UTC(2026, 11, 2), updated_at: 1, preview: made, production: made },
          { id: `svc_${"b2".repeat(16)}`, binding: "SESSIONS", kind: "d1", state: "disconnected", added_by: "per_owner", added_at: Date.UTC(2026, 11, 1), updated_at: 1, preview: { state: "none", failure: null }, production: made },
        ],
        deletions: [],
        limits: { databases_per_app: 3, store_counted: true, changes_per_day: 20 },
      },
    });
    await show("infrastructure");
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/app-services");
    expect(screen.getByText("Services are added by the room's owner or admins here. Changes reach customers with the next release.")).toBeInTheDocument();
    const databases = screen.getByRole("region", { name: "Databases" });
    expect(within(databases).getByRole("table", { name: "Databases" })).toHaveTextContent(/ORDERS.*Connected.*Ready.*Ready.*Added by you, Dec 2/);
    expect(within(databases).getByRole("button", { name: "Delete SESSIONS" })).toBeInTheDocument();
    expect(databases.textContent).not.toMatch(/svc_|podster-svc|\brows?\b/);
    const picture = screen.getByRole("img", { name: /Connected for the next release: the database ORDERS\.$/ });
    expect(picture).toHaveTextContent("ORDERS");
    expect(picture).not.toHaveTextContent("SESSIONS");
  });

  it("says databases aren't available while the deployment answers no such route", async () => {
    owner();
    await show("infrastructure");
    expect(within(screen.getByRole("region", { name: "Databases" })).getByText("Databases aren't available on this Podster deployment yet.")).toBeInTheDocument();
  });

  it("says nothing is live when nothing is", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: false, release_id: null, kind: null, store: { exists: false, state: null }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
    await show("infrastructure");
    expect(screen.getByRole("img", { name: "Nothing is live, reached at podster address k3v9q2.apps.example." })).toHaveTextContent("Nothing live");
  });

  it("says an odd answer as a failed read, never as nothing live", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: null, kind: "static", store: { exists: false, state: null }, hosts: [] } });
    await show("infrastructure");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("region", { name: "What Podster runs for this workroom" })).toHaveTextContent(/couldn.t/i);
  });

  it("isn't read for someone the release configuration doesn't answer", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    await show("infrastructure");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_1/app");
    expect(screen.queryByRole("img")).toBeNull();
  });
});

/**
 * Ship's own server components: every export of the files in this folder without "use client". `functionsIn` renders these
 * and walks what they return, as the server would. It can't see into server components from other folders (the design
 * system's, the shell's), which it walks the props of but doesn't render; none of those takes a function from Ship today.
 */
const SERVER_FILES = ["ship-steps.tsx", "release-progress.tsx", "app-diagram.tsx"];
const serverComponents = new Set<unknown>();
for (const file of SERVER_FILES) {
  const module = (await import(/* @vite-ignore */ `./${file}`)) as Record<string, unknown>;
  for (const value of Object.values(module)) if (typeof value === "function") serverComponents.add(value);
}

/**
 * Every function a server page puts in the tree it returns, or that Ship's own server components return: a prop, a child, or
 * anything nested in either. React can't send a function from a server component to a client component, and the server
 * render throws (staging, 2026-11-30); jsdom renders it happily, so this walks the tree instead.
 */
function functionsIn(node: unknown, path = "page", seen = new Set<unknown>()): string[] {
  if (typeof node === "function") return [path];
  if (typeof node !== "object" || node === null || seen.has(node)) return [];
  seen.add(node);
  if (Array.isArray(node)) return node.flatMap((child, i) => functionsIn(child, `${path}[${i}]`, seen));
  if (isValidElement(node)) {
    const type = node.type as string | ((props: unknown) => unknown) | { name?: string; displayName?: string };
    const name = typeof type === "string" ? type : ((type as { displayName?: string }).displayName ?? (type as { name?: string }).name ?? "component");
    const props = Object.entries(node.props as Record<string, unknown>).flatMap(([key, value]) => functionsIn(value, `${path} > ${name}.${key}`, seen));
    const rendered = serverComponents.has(type) ? functionsIn((type as (props: unknown) => unknown)(node.props), `${path} > ${name}()`, seen) : [];
    return [...props, ...rendered];
  }
  if (Object.getPrototypeOf(node) !== Object.prototype) return [];
  return Object.entries(node).flatMap(([key, value]) => functionsIn(value, `${path}.${key}`, seen));
}

describe("a release waiting for approval of the live commit, with only a variable added (staging, 2026-11-30)", () => {
  const ID = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
  // r4 is live at commit A; r5 asks for commit A again because SHOP_TZ was added (PR 731's variables-only release).
  const live = { id: ID(4), number: 4, task_id: "tsk_a", commit_sha: SHA_A, state: "served", served: true, requested_at: 400, approved_at: 410, finished_at: 420, rollback_to: null, failure_code: null };
  const pending = { ...live, id: ID(5), number: 5, state: "awaiting_approval", served: false, requested_at: 500, approved_at: null, finished_at: null };
  // getTaskReleaseStatus names the commit's latest attempt, r5, and says the commit is served (core's release_report).
  const taskStatus = { exists: true, release_id: ID(5), commit_sha: SHA_A, state: "awaiting_approval", observed_at: 500, failure_code: null, served: true, result_url: "https://k3v9q2.apps.example/", waiting: null };
  const approval = { id: ID(5), task_id: "tsk_a", commit_sha: SHA_A, state: "awaiting_approval", requested_by: "per_owner", requested_at: 500, from_preview: REL_A, build_id: BUILD, preview_served_at: 160, storage_warning: false, preview_replaced: false, preview_notice: null, storage_notice: null, env_version: 2, env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] }, env_static: false };

  function staging() {
    owner({ statuses: { tsk_a: status(SHA_A, 100, taskStatus) } });
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: [pending, live], next_cursor: null } });
    state.replies.set("/api/v1/workspaces/ws_1/release-approvals", { ok: true, data: { releases: [approval], more: false } });
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: ID(4), kind: "code", store: { exists: false, state: null }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
    state.replies.set("/api/v1/workspaces/ws_1/app-env", { ok: true, data: { version: 2, variables: [{ name: "SHOP_TZ", kind: "plain", value: "UTC", preview: { mode: "same" }, set_by: "per_owner", updated_at: 450 }], live: { env_version: 1, static: false, changes: { added: ["SHOP_TZ"], changed: [], removed: [] } } } });
  }

  it("hands only data to the components it renders, so the server render doesn't throw", async () => {
    staging();
    setUrl("/w/ws_1/ship");
    const tree = await Ship({ params: Promise.resolve({ id: "ws_1" }) });
    expect(functionsIn(tree)).toEqual([]);
  });

  it("shows r4 live, the waiting release, its variable change and History's r4", async () => {
    staging();
    await show();
    expect(screen.getByRole("region", { name: "Release 4 is live" })).toBeInTheDocument();
    const waiting = screen.getByRole("list", { name: "Releases waiting for approval" });
    expect(waiting).toHaveTextContent("App variables: this release adds SHOP_TZ.");
    expect(within(screen.getByRole("region", { name: "History" })).getByText("Live")).toBeInTheDocument();
  });
});

describe("one derived part that throws (2026-11-30)", () => {
  function brokenBy(part: string) {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: [{ ...replacedZ, id: `rel_${"0f".repeat(16)}`, number: 2, task_id: "tsk_a", commit_sha: SHA_A, state: "served", served: true }, replacedZ], next_cursor: null } });
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: REL_A, kind: "code", store: { exists: false, state: null }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
    state.breaks.add(part);
    return vi.spyOn(console, "error").mockImplementation(() => {});
  }

  afterEach(() => vi.restoreAllMocks());

  for (const [part, logged, shows] of [
    ["historyRead", "history", () => expect(within(screen.getByRole("region", { name: "History" })).getByText(/Couldn.t refresh/)).toBeInTheDocument()],
    ["roomAppRead", "app", async () => {
      await userEvent.click(within(screen.getByRole("group", { name: "Ship" })).getByRole("button", { name: "Infrastructure" }));
      expect(within(screen.getByRole("region", { name: "What Podster runs for this workroom" })).getByText(/Couldn.t refresh/)).toBeInTheDocument();
    }],
    ["releaseNow", "now", () => {
      expect(screen.getByText(LIVE_FAILED)).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: /is live/ })).toBeNull();
    }],
    ["releasePlan", "plan", () => {
      expect(within(screen.getByRole("region", { name: "Release to customers" })).getByText(/Ship can.t tell whether this workroom has a preview to release from/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Release to customers" })).toBeNull();
    }],
  ] as const) {
    it(`says so where ${part} would have drawn, renders the rest, and logs only the room, the part and the error's name`, async () => {
      const log = brokenBy(part);
      await show();
      await shows();
      expect(screen.getByRole("heading", { name: "Approved, not live yet", hidden: true })).toBeInTheDocument();
      const calls = log.mock.calls.filter(([first]) => first === "ship_part_failed");
      expect(calls).toEqual([["ship_part_failed", { workspace: "ws_1", part: logged, error: "TypeError" }]]);
    });
  }
});

describe("while a release of the live commit is switching customers over (the architect, 2026-11-30)", () => {
  const ID = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
  const SHA_C = "c".repeat(40);
  // r4 served commit A, which holds tsk_a and tsk_c. r5 is commit A again, switched but not yet seen served, so the server
  // says nothing is served.
  const r4 = { id: ID(4), number: 4, task_id: "tsk_a", commit_sha: SHA_A, state: "served", served: false, requested_at: 400, approved_at: 410, finished_at: 420, rollback_to: null, failure_code: null };
  const r5 = { ...r4, id: ID(5), number: 5, state: "awaiting_confirmation", requested_at: 500, approved_at: 510, finished_at: null };
  const r3 = { ...r4, id: ID(3), number: 3, task_id: "tsk_c", commit_sha: SHA_C, state: "replaced", requested_at: 300, approved_at: 310, finished_at: 320 };
  const own = { exists: true, release_id: ID(5), commit_sha: SHA_A, state: "awaiting_confirmation", observed_at: 510, failure_code: null, served: false, result_url: null, waiting: null };
  const old = { exists: true, release_id: ID(3), commit_sha: SHA_C, state: "replaced", observed_at: 320, failure_code: null, served: false, result_url: null, waiting: null };

  function switching() {
    owner({ tasks: [task("tsk_a", "Khmer"), task("tsk_c", "Earlier work")], statuses: { tsk_a: status(SHA_A, 100, own), tsk_c: status(SHA_C, 90, old) } });
    state.replies.set("/api/v1/workspaces/ws_1/preview", { ok: true, data: { preview: { state: "active", serving: { ...served, merges: { included: [{ task_id: "tsk_a", merge_sha: SHA_A }, { task_id: "tsk_c", merge_sha: SHA_C }], excluded: [] } }, replacement: null, default_host: "p-7f3k2q9m.podster.site", custom_host: null } } });
    state.replies.set("/api/v1/workspaces/ws_1/releases", { ok: true, data: { releases: [r5, r4, r3], next_cursor: null } });
    state.replies.set("/api/v1/workspaces/ws_1/app", { ok: true, data: { live: true, release_id: ID(5), kind: "code", store: { exists: false, state: null }, hosts: [{ host: "k3v9q2.apps.example", kind: "default" }] } });
  }

  it("keeps release 4 live in the banner above Releasing…, and in History, with release 5 listed bare as the demo does", async () => {
    switching();
    await show();
    expect(screen.getByRole("region", { name: "Release 4 is live" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Releasing…" })).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "Release history" })).getAllByRole("listitem");
    expect(rows.map((row) => [row.textContent?.slice(0, 2), within(row).queryByText(/^(Live|Replaced)/)?.textContent ?? null])).toEqual([
      ["r4", "Live"],
      ["r5", null],
      ["r3", "Replaced by a later release · changes kept"],
    ]);
  });

  it("doesn't list release 4's tasks again in Approved, not live yet", async () => {
    switching();
    await show();
    expect(screen.queryByRole("list", { name: "Approved, not live yet" })).toBeNull();
    expect(document.body).toHaveTextContent("Nothing approved and merged waits to go live.");
  });
});

describe("the preview's custom hostname, in Settings (M8 step 10)", () => {
  const PATH = "/api/v1/workspaces/ws_1/preview-hostname";
  const pending = { id: "hr_1", hostname: "preview.example.com", state: "pending", setup_status: "proof_pending", challenge_name: "_podster-challenge.preview.example.com", challenge_value: "c2b1f0e9d8", cname_target: "fallback.apps.example", requested_by: "per_owner", requested_at: Date.UTC(2026, 10, 12), expires_at: Date.UTC(2026, 10, 15), end_reason: null, checked_at: null, next_check_at: null, provider_status: null };

  it("the owner gets getPreviewHostname's request whole, with its records and controls, named as asked by them", async () => {
    owner();
    state.replies.set(PATH, { ok: true, data: { request: pending } });
    await show("settings");
    expect(state.asked).toContain(PATH);
    expect(screen.getByText("DNS waiting")).toBeInTheDocument();
    expect(screen.getByText("c2b1f0e9d8")).toBeInTheDocument();
    expect(screen.getByText("2026-11-12 by you")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check now" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Drop this request" })).toBeInTheDocument();
  });

  it("with none, offers Connect to the owner", async () => {
    owner();
    state.replies.set(PATH, { ok: true, data: { request: null } });
    await show("settings");
    expect(screen.getByLabelText("Custom preview hostname")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("where the read refuses the viewer, shows the name read-only, as the preview read gives it", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/preview", { ok: true, data: { preview: { state: "active", serving: served, replacement: null, default_host: "p-7f3k2q9m.podster.site", custom_host: { hostname: "preview.example.com", setup_status: "proof_pending" } } } });
    state.replies.set(PATH, { ok: false, status: 403, code: "not_allowed" });
    await show("settings");
    expect(document.body).toHaveTextContent("preview.example.com · Waiting for DNS · Podster checks every few minutes");
    expect(screen.queryByLabelText("Custom preview hostname")).toBeNull();
    expect(screen.queryByRole("button", { name: /Connect|Disconnect|Check now/ })).toBeNull();
  });

  it("in an archived room, offers only Disconnect", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, status: "archived" } });
    state.replies.set(PATH, { ok: true, data: { request: { ...pending, state: "claimed", setup_status: "active" } } });
    await show("settings");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });
});

describe("Ship turned off (issue 891, ruling 23)", () => {
  it("shows the off page: who turned it off, what's refused, nothing taken down, and no release, preview or rollback control", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, ship_enabled: false, ship_locked: false, ship_off_by: "per_admin", ship_off_by_name: "Elena Lopez" } });
    await show();
    const notice = screen.getByRole("status", { name: "Ship is off" });
    expect(notice).toHaveTextContent("Elena Lopez turned it off.");
    expect(notice).toHaveTextContent("Turning Ship off takes nothing down.");
    expect(notice).toHaveTextContent("approvals and promotions to the Release branch, new custom domains and their checks, and changes");
    expect(within(notice).getByRole("link", { name: "Turn Ship on in Settings" })).toHaveAttribute("href", "/w/ws_1/settings");
    expect(screen.queryByRole("group", { name: "Ship" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Release|Go back|Preview/ })).toBeNull();
  });

  it("names the viewer as You, and offers no way on to someone who doesn't manage the room", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, policy_version: null, ship_enabled: false, ship_off_by: "per_owner", ship_off_by_name: "Ada" } });
    await show();
    const notice = screen.getByRole("status", { name: "Ship is off" });
    expect(notice).toHaveTextContent("You turned it off.");
    expect(within(notice).queryByRole("link")).toBeNull();
    expect(notice).toHaveTextContent("Only the owner or a human admin can turn Ship on.");
  });

  it("is off and locked in a room on an existing repository, and reads nothing of release", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, ship_enabled: false, ship_locked: true } });
    await show();
    expect(screen.getByRole("status", { name: "Ship is off and locked" })).toHaveTextContent("Podster opens a pull request on GitHub");
    expect(state.asked).toEqual(["/api/v1/workspaces/ws_1"]);
  });
});

describe("Ship turned off: takedowns stay (ruling 36)", () => {
  const waiting = { id: `rel_${"0f".repeat(16)}`, task_id: "tsk_a", commit_sha: SHA_A, state: "awaiting_approval", requested_by: "per_owner", requested_at: 500, from_preview: null, build_id: null, preview_served_at: null, storage_warning: false, preview_replaced: false, preview_notice: null, storage_notice: null, env_version: 2, env_changes: { added: [], changed: [], removed: [] }, env_static: false };

  it("offers Decline but no Approve on a waiting release, Delete on the running preview, and no new preview", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, ship_enabled: false, ship_off_by: "per_owner" } });
    state.replies.set("/api/v1/workspaces/ws_1/release-approvals", { ok: true, data: { releases: [waiting], more: false } });
    await show();
    const list = screen.getByRole("list", { name: "Releases waiting for approval" });
    expect(within(list).getByRole("button", { name: /Decline release of commit/ })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /Approve release of commit/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete preview" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Preview this|Ask for a preview|Make a preview/ })).toBeNull();
  });

  it("offers Remove on a connected custom domain, and no check or change", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, ship_enabled: false, ship_off_by: "per_owner" } });
    state.replies.set("/api/v1/workspaces/ws_1/app-hostname", { ok: true, data: { request: { id: "hr_1", hostname: "shop.example.com", state: "claimed", setup_status: "active", challenge_name: "_podster-challenge.shop.example.com", challenge_value: "c2b1f0e9d8", cname_target: "fallback.apps.example", requested_by: "per_owner", requested_at: 1, expires_at: 9, end_reason: null, checked_at: 2, next_check_at: 3, provider_status: "active" } } });
    await show();
    const domains = screen.getByRole("region", { name: "Domains" });
    expect(within(domains).getByRole("button", { name: /Remove|Disconnect/ })).toBeInTheDocument();
    expect(within(domains).queryByRole("button", { name: /Check now|Connect/ })).toBeNull();
  });
});

describe("a full database's cleanup window (issue 892, rulings 93 and 99)", () => {
  const made = (full: boolean) => ({ state: "made", failure: null, storage: { bytes: full ? 500_000_000 : 1_000_000, read_at: 1, full } });
  const services = (full: boolean) => ({
    ok: true,
    data: {
      version: 2,
      services: [{ id: `svc_${"a1".repeat(16)}`, binding: "ORDERS", kind: "d1", state: "connected", added_by: "per_owner", added_at: 1, updated_at: 1, preview: made(false), production: made(full) }],
      store: { production: null, preview: null },
      deletions: [],
      cleanup: { production: null, preview: null },
      limits: { databases_per_app: 3, store_counted: true, changes_per_day: 20, database_bytes: 500_000_000 },
    },
  });
  const off = () => state.replies.set("/api/v1/workspaces/ws_1", { ok: true, data: { ...room, ship_enabled: false, ship_off_by: "per_owner" } });

  it("shows the owner the note and the control on Infrastructure, from the services read alone: no read more than without it", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/app-services", services(false));
    const first = await show("infrastructure");
    const without = [...state.asked];
    expect(screen.queryByRole("status", { name: "The live site's storage is full" })).toBeNull();
    first.unmount();
    state.asked.length = 0;
    state.replies.set("/api/v1/workspaces/ws_1/app-services", services(true));
    await show("infrastructure");
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent("ORDERS has reached 500 MB, so the app on k3v9q2.apps.example is paused until space is freed");
    expect(within(note).getByRole("button", { name: "Open a 30-minute cleanup window" })).toBeInTheDocument();
    expect(state.asked).toEqual(without);
    expect(state.asked.filter((path) => path.includes("app-storage"))).toEqual([]);
  });

  it("keeps the control reachable with Ship off, for the owner and admins, with no read more", async () => {
    owner();
    off();
    state.replies.set("/api/v1/workspaces/ws_1/app-services", services(true));
    await show();
    expect(screen.getByRole("status", { name: "Ship is off" })).toBeInTheDocument();
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(within(note).getByRole("button", { name: "Open a 30-minute cleanup window" })).toBeInTheDocument();
    expect(state.asked.filter((path) => path.endsWith("/app-services"))).toHaveLength(1);
    expect(state.asked.filter((path) => path.includes("app-storage"))).toEqual([]);
  });

  it("with Ship off, shows a member none of it, as the demo does", async () => {
    owner();
    off();
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/app-services", services(true));
    await show();
    expect(screen.getByRole("status", { name: "Ship is off" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/storage is full|cleanup window/);
  });

  it("shows a member on Infrastructure, with Ship on, the note with no control", async () => {
    owner();
    state.replies.set("/api/v1/workspaces/ws_1/release-config", { ok: false, status: 403, code: "not_allowed" });
    state.replies.set("/api/v1/workspaces/ws_1/app-services", services(true));
    await show("infrastructure");
    const note = screen.getByRole("status", { name: "The live site's storage is full" });
    expect(note).toHaveTextContent("The owner and admins can open a 30-minute cleanup window; members and agents can't.");
    expect(within(note).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open a 30-minute cleanup window" })).toBeNull();
  });

  it("shows nothing while APP_SERVICES is off: the services route answers as missing", async () => {
    owner();
    off();
    state.replies.set("/api/v1/workspaces/ws_1/app-services", notFound);
    await show();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/app-services");
    expect(document.body).not.toHaveTextContent(/storage is full|cleanup window/);
  });
});
