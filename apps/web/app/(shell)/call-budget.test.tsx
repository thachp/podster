import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/**
 * The gateway allows a person 600 calls a minute (`RL_PERSON`, 120 under `RL_ACCOUNT` until 2026-11-29), and every server
 * render of a page spends some. These pin
 * how many one render of the busiest pages costs, so a new read, or a read repeated per row, fails here first. The shell's
 * `/api/v1/me` and `/api/orgs`, its room list outside a room (`/api/v1/workspaces`, since 2026-11-29, which Today shares) and
 * the room's own read are cached for the render, so each counts once however many layouts
 * and pages ask. The session read isn't counted by the gateway's person limit.
 *
 * The viewer here is in one shared organization besides their personal one, in a room with one page of tasks. Each shared
 * organization named adds one read, up to `MAX_NAMED_ORGS`.
 */
const calls = vi.hoisted(() => [] as string[]);
/** The organization the person is working in, which Organization shows (issue 740). */
const working = vi.hoisted(() => ({ org: "org_p" }));
const cached = vi.hoisted(() => new Set<string>());
const replies = new Map<string, GatewayResult<unknown>>();
let room: Record<string, unknown>;

const once = (path: string) => {
  if (!cached.has(path)) calls.push(path);
  cached.add(path);
};

vi.mock("@/lib/gateway/server", () => ({
  // The gateway doesn't count the session read against the person, so it isn't counted here.
  requireSession: async () => ({ user: { id: "per_me", name: "Me", email: "me@example.test" } }),
  currentOrgCookie: async () => null,
  gatewayQuery: async (path: string) => {
    calls.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  // The room listing, which the shell reads outside a room and Today shares, is cached for the render the same way.
  getRoomList: async () => (once("/api/v1/workspaces"), replies.get("/api/v1/workspaces") ?? { ok: true, data: { workspaces: [] } }),
  getIdentity: async () => (once("/api/v1/me"), { ok: true, data: { id: "per_me", org_id: working.org, orgs: ["org_a", "org_p"], admin_orgs: [], inbox_unread: 1 } }),
  getOrganizations: async () => (
    once("/api/orgs"),
    {
      ok: true,
      data: {
        organizations: [
          { id: "org_a", name: "Org A", personal: 0, role: "member" },
          { id: "org_p", name: "Mine", personal: 1, role: "admin" },
        ],
      },
    }
  ),
}));
vi.mock("@/lib/workroom", () => ({
  loadWorkroom: async (id: string) => (once(`/api/v1/workspaces/${id}`), room),
  // The Sidebar's room name comes from the same cached read as the room's layout, so it counts once with it.
  peekWorkroom: async (id: string) => (once(`/api/v1/workspaces/${id}`), room),
  canManageWorkroom: (r: { policy_version: number | null }) => r.policy_version !== null,
  isArchived: (r: { status: string }) => r.status === "archived",
}));

// The path middleware sets, which the shell reads to know which room it's in.
const path = vi.hoisted(() => ({ current: "/w/ws_1/tasks" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-podster-path": path.current }), cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));

const { default: ShellLayout } = await import("./layout");
const { default: WorkroomLayout } = await import("./w/[id]/layout");
const { TasksRead } = await import("./w/[id]/tasks/tasks-read");
const { default: Overview } = await import("./w/[id]/overview/page");
const { default: Activity } = await import("./w/[id]/activity/page");
const { default: Attention } = await import("./attention/page");
const { default: Team } = await import("./w/[id]/team/page");
const { default: AgentProfile } = await import("./profiles/agents/[agent]/page");
const { default: Settings } = await import("./w/[id]/settings/page");
const settingsAt = (section?: string) => Settings({ params, searchParams: Promise.resolve({ section }) });
const { default: Ideas } = await import("./w/[id]/ideas/page");
const { default: Testing } = await import("./w/[id]/testing/page");
const { default: Design } = await import("./w/[id]/design/page");
const { default: YourWorkrooms } = await import("./workrooms/page");
const { default: OrganizationSettings } = await import("./organization/page");
const { default: NewOrganization } = await import("./organizations/new/page");
const { default: OrganizationAgent } = await import("./organizations/[org]/agents/[agent]/page");
const { AgentSheet } = await import("./agents/agent-details-sheet");
const { forgetRoomRepositories } = await import("./w/[id]/settings/repository-read");

const params = Promise.resolve({ id: "ws_1" });

const task = { id: "tsk_1", title: "Say hello", status: "submitted", requester: "per_me", reviewer: "per_me", assignee: "agt_1", version: 2, submission_no: 1 };

beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  path.current = "/w/ws_1/tasks";
  calls.length = 0;
  working.org = "org_p";
  cached.clear();
  replies.clear();
  room = { id: "ws_1", name: "Hello World", owner: "per_me", status: "active", policy_version: 3, goal: "Say hello", brief_by: "per_me", members: [{ principal_id: "agt_1", kind: "agent", org_id: "org_p", role: "member" }] };
  replies.set("/api/v1/workspaces/ws_1/tasks", { ok: true, data: { tasks: [task], next_cursor: null } });
  replies.set("/api/agents", { ok: true, data: { agents: [{ id: "agt_1", name: "Runner" }] } });
  replies.set("/api/orgs/org_a/members", { ok: true, data: { members: [{ person_id: "per_long", name: "Long" }] } });
});

/** Every read a render made, the ones it shares counted once. */
const spent = () => calls.length;

/** The layouts above a page render with it, so a read added to either counts against every page below. */
const withShell = async (page: () => Promise<unknown>) => {
  await ShellLayout({ children: null });
  await page();
};
const inRoom = (page: () => Promise<unknown>) =>
  withShell(async () => {
    await WorkroomLayout({ params, children: null });
    await page();
  });

describe("gateway calls per page render", () => {
  it("the layouts alone: the shell's identity and organizations, and the room", async () => {
    await inRoom(async () => undefined);
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1"]);
  });

  it("a page outside a room: the shell's identity and organizations, and the room list for the Sidebar's Personal card (2026-11-29), and no room read", async () => {
    path.current = "/agents";
    await ShellLayout({ children: null });
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces"]);
  });

  it("Today, the landing page, shares the Sidebar's room list, so its own listing read costs nothing more", async () => {
    replies.set("/api/v1/inbox", { ok: true, data: { events: [], acked_seq: 0, unread: 0, dropped: 0 } });
    path.current = "/attention";
    await withShell(() => Attention());
    expect(calls.filter((call) => call === "/api/v1/workspaces")).toHaveLength(1);
  });

  it("inside a room the Sidebar reads no room list: its card is the room, and the switcher reads only when it opens", async () => {
    await inRoom(async () => undefined);
    expect(calls).not.toContain("/api/v1/workspaces");
  });

  it("the Sidebar's room card, room pages and breadcrumb, and ⌘K, add nothing: moving through three room pages costs the shell 3 each", async () => {
    for (const page of ["/w/ws_1/tasks", "/w/ws_1/ship", "/w/ws_1/team"]) {
      path.current = page;
      setUrl(page);
      calls.length = 0;
      cached.clear();
      await inRoom(async () => undefined);
      expect(calls.toSorted(), page).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1"]);
    }
  });

  it("an odd room ID in the path asks the gateway for no room, only the room list any page outside a room reads", async () => {
    path.current = "/w/../../v1/me/tasks";
    await ShellLayout({ children: null });
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces"]);
  });

  it("Tasks: shell 2, room 1, one page of tasks, the plan, agent names and one organization's people", async () => {
    await inRoom(() => TasksRead({ id: "ws_1" }));
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/orgs/org_a/members", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/plan", "/api/v1/workspaces/ws_1/tasks?cursor=&order=newest&archived=exclude"].toSorted());
    expect(spent()).toBe(7);
  });

  it("Brief, for an owner who can attach files: brief names, files, one page of tasks and who can see it, and no roles read since 2026-11-29", async () => {
    await inRoom(() => Overview({ params }));
    expect(calls).toContain("/api/v1/workspaces/ws_1/visibility");
    expect(calls).not.toContain("/api/v1/workspaces/ws_1/roles");
    expect(spent()).toBe(8);
  });

  it("Brief, for someone who can't manage the room: the visibility value it shows as a summary (issue 739, decision 275)", async () => {
    room = { ...room, owner: "per_other", policy_version: null, members: [{ principal_id: "per_me", kind: "person", org_id: "org_p", role: "member" }, ...(room.members as unknown[])] };
    await inRoom(() => Overview({ params }));
    expect(calls.filter((call) => call === "/api/v1/workspaces/ws_1/visibility")).toHaveLength(1);
    expect(spent()).toBe(8);
  });

  it("History: the events and names, and no tasks, since it has no Task filter (2026-11-29)", async () => {
    await inRoom(() => Activity({ params, searchParams: Promise.resolve({}) }));
    expect(spent()).toBe(6);
    expect(calls.some((call) => call.includes("/tasks"))).toBe(false);
  });

  it("History with Show: the same reads, since Show narrows the loaded pages and the server has no such filter", async () => {
    await inRoom(() => Activity({ params, searchParams: Promise.resolve({ show: "releases" }) }));
    expect(spent()).toBe(6);
    expect(calls.filter((call) => call.includes("/activity"))).toEqual(["/api/v1/workspaces/ws_1/activity?order=newest"]);
  });

  it("History, who works with whom: the lines, the openings a manager plans with, and names, and no events or tasks", async () => {
    replies.set("/api/v1/workspaces/ws_1/collaboration", { ok: true, data: { edges: [], nodes: [{ id: "agt_1" }] } });
    replies.set("/api/v1/workspaces/ws_1/roles", { ok: true, data: { roles: [] } });
    await inRoom(() => Activity({ params, searchParams: Promise.resolve({ view: "map" }) }));
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/orgs/org_a/members", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/collaboration", "/api/v1/workspaces/ws_1/roles"].toSorted());
    expect(spent()).toBe(7);
  });

  it("Attention, with three rooms and one unread: inbox, unread notifications, listing, Runner rules, a review read per room, one title read, release and names", async () => {
    replies.set("/api/v1/inbox", { ok: true, data: { events: [{ seq: 1, event_id: "evt_1", workspace_id: "ws_1", type: "task.submitted", task_id: "tsk_1", actor_id: "agt_1", created_at: 1 }], acked_seq: 0, unread: 1, dropped: 0 } });
    replies.set("/api/v1/workspaces", {
      ok: true,
      data: {
        workspaces: ["ws_1", "ws_2", "ws_3"].map((id) => ({ workspace_id: id, workspace_name: id, role: "owner", status: "active" })),
      },
    });
    path.current = "/attention";
    await withShell(() => Attention());
    expect(calls).toContain("/api/v1/notifications?limit=6&view=unread&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed%2Ctest_report");
    // Runner rules (issue 1046): one read across rooms, never one per room.
    expect(calls.filter((call) => call.includes("runner-rules"))).toEqual(["/api/v1/me/runner-rules/attention"]);
    // The undone idea_submitted notices (ruling 112): one read; none here, so no room's ideas are read.
    expect(calls).toContain("/api/v1/notifications?limit=50&kinds=idea_submitted");
    expect(calls.some((call) => call.includes("/ideas"))).toBe(false);
    expect(spent()).toBe(14);
  });

  const threeRooms = () => {
    replies.set("/api/v1/workspaces", { ok: true, data: { workspaces: ["ws_1", "ws_2", "ws_3"].map((id) => ({ workspace_id: id, workspace_name: id, role: "owner", status: "active" })) } });
  };

  it("Today in a room: the same, plus the room's read, which the Sidebar shares, and one page of its newest tasks", async () => {
    replies.set("/api/v1/inbox", { ok: true, data: { events: [{ seq: 1, event_id: "evt_1", workspace_id: "ws_1", type: "task.submitted", task_id: "tsk_1", actor_id: "agt_1", created_at: 1 }], acked_seq: 0, unread: 1, dropped: 0 } });
    threeRooms();
    path.current = "/attention?room=ws_1";
    setUrl("/attention?room=ws_1");
    await withShell(() => Attention({ searchParams: Promise.resolve({ room: "ws_1" }) }));
    expect(calls.filter((call) => call === "/api/v1/workspaces/ws_1")).toHaveLength(1);
    expect(calls).toContain("/api/v1/workspaces/ws_1/tasks?cursor=&order=newest");
    expect(spent()).toBe(16);
  });

  it("Today with release on: every room's approvals and release configuration, one page of completed tasks where it's on, and one release status", async () => {
    replies.set("/api/v1/inbox", { ok: true, data: { events: [{ seq: 1, event_id: "evt_1", workspace_id: "ws_1", type: "task.completed", task_id: "tsk_1", actor_id: "per_me", created_at: 1 }], acked_seq: 0, unread: 1, dropped: 0 } });
    threeRooms();
    for (const id of ["ws_1", "ws_2", "ws_3"]) replies.set(`/api/v1/workspaces/${id}/release-approvals`, { ok: true, data: { releases: [], more: false } });
    for (const id of ["ws_1", "ws_2", "ws_3"]) replies.set(`/api/v1/workspaces/${id}/release-config`, { ok: true, data: { enabled: id === "ws_1" } });
    replies.set("/api/v1/workspaces/ws_1/tasks", { ok: true, data: { tasks: [{ id: "tsk_1", title: "Done", status: "completed", reviewer: "per_x", submission_no: 1, version: 3, needs_attention: false }], next_cursor: null } });
    replies.set("/api/v1/workspaces/ws_1/tasks/tsk_1/release-status", { ok: true, data: { merge: { state: "succeeded" }, release: { exists: false } } });
    path.current = "/attention";
    await withShell(() => Attention());
    expect(calls.filter((call) => call.includes("release-"))).toHaveLength(7);
    expect(calls.filter((call) => call.includes("status=completed"))).toEqual(["/api/v1/workspaces/ws_1/tasks?cursor=&status=completed&order=newest"]);
    expect(spent()).toBe(21);
  });

  it("Team, for someone who manages access: agents, invitations, roles and one organization's people, and no repository", async () => {
    replies.set("/api/v1/workspaces/ws_1/invitations", { ok: true, data: { invitations: [], truncated: false } });
    replies.set("/api/v1/workspaces/ws_1/roles", { ok: true, data: { roles: [], external: false } });
    await inRoom(() => Team({ params }));
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/orgs/org_a/members", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/invitations", "/api/v1/workspaces/ws_1/roles"].toSorted());
    expect(spent()).toBe(7);
  });

  it("An agent's profile (issue 784): the directory, then each of the viewer's rooms and, where it's there, one page of tasks", async () => {
    path.current = "/profiles/agents/agt_1";
    replies.set("/api/v1/workspaces", { ok: true, data: { workspaces: [{ workspace_id: "ws_1", workspace_name: "Hello World", role: "owner" }, { workspace_id: "ws_2", workspace_name: "Other", role: "member" }] } });
    replies.set("/api/v1/workspaces/ws_1", { ok: true, data: room });
    await withShell(() => AgentProfile({ params: Promise.resolve({ agent: "agt_1" }) }));
    // ws_2 isn't readable here, so its tasks aren't read: each room the agent isn't in costs its one room read.
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/v1/me", "/api/v1/workspaces", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_2", "/api/v1/workspaces/ws_1/tasks?cursor=&order=newest"].toSorted());
    expect(spent()).toBe(7);
  });

  it("Code and releases, for the owner with repositories and release off: the repository, release and visibility, and no grants or names", async () => {
    await inRoom(() => settingsAt("code"));
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/release-config", "/api/v1/workspaces/ws_1/repository", "/api/v1/workspaces/ws_1/visibility"].toSorted());
    expect(spent()).toBe(6);
  });

  it("Code and releases, for the owner with a repository and a grant: the grants and names too", async () => {
    replies.set("/api/v1/workspaces/ws_1/repository", { ok: true, data: { request: null, repository: null } });
    replies.set("/api/v1/workspaces/ws_1/repository/grants", { ok: true, data: { grants: [{ id: "pg_1", principal_id: "agt_1", action: "push", delegated_by: "per_me", created_at: 1, expires_at: null, revoked_at: null, state: "live" }] } });
    await inRoom(() => settingsAt("code"));
    expect(calls).toContain("/api/v1/workspaces/ws_1/repository/grants");
    expect(spent()).toBe(9);
  });

  it("Code and releases, for a member: no release configuration or visibility, which answer only the owner and admins", async () => {
    room = { ...room, policy_version: null };
    await inRoom(() => settingsAt("code"));
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/repository"].toSorted());
  });

  it("Settings' General, for the owner: the visibility, repository, release, Ideas (issue 919) Testing (issue 976), Deliverables (issue 977) and Design (issue 979) reads it shows, and nothing else", async () => {
    await inRoom(() => settingsAt());
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/deliverables/settings", "/api/v1/workspaces/ws_1/design/settings", "/api/v1/workspaces/ws_1/ideas/settings", "/api/v1/workspaces/ws_1/release-config", "/api/v1/workspaces/ws_1/repository", "/api/v1/workspaces/ws_1/testing/settings", "/api/v1/workspaces/ws_1/visibility"].toSorted());
  });

  it("Settings' General, for a member: no release configuration, which answers only the owner and admins", async () => {
    room = { ...room, policy_version: null };
    await inRoom(() => settingsAt());
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/design/settings", "/api/v1/workspaces/ws_1/ideas/settings", "/api/v1/workspaces/ws_1/repository", "/api/v1/workspaces/ws_1/testing/settings", "/api/v1/workspaces/ws_1/visibility"].toSorted());
  });

  it("Ideas, for a triager: the switch and limit, one page of the inbox, agent names and one organization's people (issue 919), and the owner's idea rewards read (slice R8)", async () => {
    replies.set("/api/v1/workspaces/ws_1/ideas/settings", { ok: true, data: { enabled: true, monthly_limit: 3, sent_this_month: 0, remaining: 3, resets_at: 0, blocked: false, blocks: [], can: { submit: true, triage: true, switch: true, block: true } } });
    replies.set("/api/v1/workspaces/ws_1/ideas", { ok: true, data: { ideas: [], next_before: null, enabled: true, can: { submit: true, triage: true } } });
    await inRoom(() => Ideas({ params, searchParams: Promise.resolve({}) }));
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/orgs/org_a/members", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/ideas/rewards", "/api/v1/workspaces/ws_1/ideas/settings", "/api/v1/workspaces/ws_1/ideas?view=inbox&limit=100"].toSorted());
  });

  it("Testing: the switch, one page of tested tasks, filtered by the server, and the viewer's own named-tester tasks (issue 976)", async () => {
    replies.set("/api/v1/workspaces/ws_1/testing/settings", { ok: true, data: { enabled: true, can: { change: true }, policy_version: 1 } });
    replies.set("/api/v1/workspaces/ws_1/test-reports?limit=50", { ok: true, data: { enabled: true, tasks: [] } });
    await inRoom(() => Testing({ params, searchParams: Promise.resolve({}) }));
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/test-reports?limit=50", "/api/v1/workspaces/ws_1/testing/named-tasks", "/api/v1/workspaces/ws_1/testing/settings"].toSorted());
  });

  it("Design: the switch, one page of the Demo, the grant holders, for who may change its access the room's visibility and main's head, and for the owner the custom Demo hostname (issue 979)", async () => {
    replies.set("/api/v1/workspaces/ws_1/design/settings", { ok: true, data: { enabled: true, locked: false, changed_by: "per_owner", changed_at: 1, can: { switch: true } } });
    replies.set("/api/v1/workspaces/ws_1/demo", { ok: true, data: { enabled: true, locked: false, access: "room", version: 1, current_revision_id: null, host: null, revisions: [], next_before: null } });
    await inRoom(() => Design({ params, searchParams: Promise.resolve({}) }));
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/demo", "/api/v1/workspaces/ws_1/demo-hostname", "/api/v1/workspaces/ws_1/demo/grants", "/api/v1/workspaces/ws_1/demo/main-head", "/api/v1/workspaces/ws_1/design/settings", "/api/v1/workspaces/ws_1/visibility"].toSorted());
  });

  it("Settings' Rules, for a member: only the shell's and the room's reads and its Runner rules, now that who can see it is General's (issue 739)", async () => {
    room = { ...room, policy_version: null };
    await inRoom(() => settingsAt("rules"));
    // Runner rules (issue 1046) are for anyone taking part; a member never reads their status list.
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces/ws_1", "/api/v1/workspaces/ws_1/runner-rules"].toSorted());
  });

  it("Your workrooms: one page of cards, grouped by the shell's own organizations read, and nothing per group", async () => {
    replies.set("/api/v1/workspaces/cards", { ok: true, data: { workspaces: [{ workspace_id: "ws_1", workspace_name: "Hello World", role: "owner", org_id: "org_p", card: null }] } });
    path.current = "/workrooms";
    await withShell(() => YourWorkrooms());
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces", "/api/v1/workspaces/cards"]);
  });

  it("Create an organization: only the shell's reads", async () => {
    path.current = "/organizations/new";
    await withShell(async () => NewOrganization());
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/v1/me", "/api/v1/workspaces"]);
  });

  it("Organization settings, for an admin: members, agents, one page of cards and the audit log", async () => {
    path.current = "/organization";
    await withShell(() => OrganizationSettings({ searchParams: Promise.resolve({}) }));
    expect(calls.toSorted()).toEqual(["/api/agents", "/api/orgs", "/api/orgs/org_p/audit", "/api/orgs/org_p/members", "/api/v1/me", "/api/v1/workspaces", "/api/v1/workspaces/cards"]);
  });

  it("Organization settings, for a member: members and cards, and no agents or audit log, which answer only admins", async () => {
    path.current = "/organization";
    working.org = "org_a";
    await withShell(() => OrganizationSettings({ searchParams: Promise.resolve({}) }));
    expect(calls.toSorted()).toEqual(["/api/orgs", "/api/orgs/org_a/members", "/api/v1/me", "/api/v1/workspaces", "/api/v1/workspaces/cards"]);
  });

  it("An organization's agent: the agent, one page of its inbox and its workrooms", async () => {
    replies.set("/api/agents/agt_1", { ok: true, data: { id: "agt_1", org_id: "org_p", name: "Runner", generation: 1, status: "active", inbox_unread: 0, wake: null } });
    replies.set("/api/v1/agents/agt_1/inbox", { ok: true, data: { events: [], acked_seq: 0, unread: 0, dropped: 0, next_before: null } });
    replies.set("/api/v1/agents/agt_1/rooms", { ok: true, data: { rooms: [], truncated: false } });
    path.current = "/organizations/org_p/agents/agt_1";
    await withShell(() => OrganizationAgent({ params: Promise.resolve({ org: "org_p", agent: "agt_1" }) }));
    expect(calls.toSorted()).toEqual(["/api/agents/agt_1", "/api/orgs", "/api/v1/agents/agt_1/inbox?order=newest&limit=20", "/api/v1/agents/agt_1/rooms", "/api/v1/me", "/api/v1/workspaces"]);
  });

  it("names ask one read per shared organization, never one per row", async () => {
    replies.set("/api/v1/workspaces/ws_1/tasks", { ok: true, data: { tasks: Array.from({ length: 50 }, (_, index) => ({ ...task, id: `tsk_${index}`, requester: `per_${index}`, assignee: `agt_${index}` })), next_cursor: null } });
    await inRoom(() => TasksRead({ id: "ws_1" }));
    expect(spent()).toBe(7);
  });
});

/**
 * Your agents' agent Sheet reads in the browser, after the page's render, so these count the browser's calls. Issue 1046: for
 * each workroom the viewer is in whose Runner rules are on, at most its status, its rules, the room and its repository, and
 * the repository read is shared with the room's other screens for a minute. A room the viewer isn't in, or one with no
 * rules, costs its status alone.
 */
describe("browser calls on Your agents' agent Sheet (issue 1046)", () => {
  const ROOMS = [
    { workspace_id: "ws_a", workspace_name: "A", role: "member", status: "active", left: false },
    { workspace_id: "ws_b", workspace_name: "B", role: "member", status: "active", left: false },
    { workspace_id: "ws_none", workspace_name: "No rules", role: "member", status: "active", left: false },
    { workspace_id: "ws_theirs", workspace_name: "Theirs", role: "guest", status: "active", left: false },
  ];
  const status = (revision: number) => ({ agent_id: "agt_1", revision, status: revision ? "applied" : "no_rules", code: null, confirmed_revision: revision, updated_at: revision ? 1 : null });
  const rules = (room: string) => ({ workspace_id: room, revision: 2, schema: 1, rules: { require_attended: true, tools: ["read"], network: [], outputs_review: false, max_run_minutes: 60 } });
  const browser: string[] = [];
  let now = 1_000_000;

  beforeEach(() => {
    browser.length = 0;
    now = 1_000_000;
    forgetRoomRepositories();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    setUrl("/agents?agent=agt_1");
    vi.stubGlobal("fetch", async (url: string) => {
      browser.push(url);
      const room = /^\/api\/v1\/workspaces\/([^/]+)(\/.*)?$/.exec(url);
      let body: unknown = { error: { code: "not_found" } };
      if (url === "/api/agents/agt_1") body = { id: "agt_1", org_id: "org_p", name: "Runner", generation: 1, status: "active", inbox_unread: 0, wake: null };
      else if (url === "/api/v1/agents/agt_1/rooms") body = { rooms: ROOMS, truncated: false };
      else if (url === "/api/v1/workspaces") body = { workspaces: [{ workspace_id: "ws_a" }, { workspace_id: "ws_b" }, { workspace_id: "ws_none" }] };
      else if (room && room[2] === "/runner-rules/status/agt_1") body = status(room[1] === "ws_none" ? 0 : 2);
      else if (room && room[2] === "/runner-rules") body = rules(room[1]);
      else if (room && room[2] === undefined) body = { id: room[1], owner_name: "Elena" };
      else if (room && room[2] === "/repository") body = { request: null, repository: null };
      const ok = !(typeof body === "object" && body !== null && "error" in body);
      return new Response(JSON.stringify(body), { status: ok ? 200 : 404 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const roomReads = (room: string) => [`/api/v1/workspaces/${room}`, `/api/v1/workspaces/${room}/repository`, `/api/v1/workspaces/${room}/runner-rules`, `/api/v1/workspaces/${room}/runner-rules/status/agt_1`];
  const open = async () => {
    const view = render(<AgentSheet organizations={[{ id: "org_p", name: "Mine" }]} descriptions={null} />);
    await screen.findByRole("heading", { name: "Runner" });
    // Each room it shows once all its reads have answered: the two the viewer is in with the owner's name and rules line.
    await waitFor(() => expect(screen.getAllByText(/Runner rules, revision 2/)).toHaveLength(3));
    await waitFor(() => expect(screen.getAllByText("Elena's Runner rules, revision 2")).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByText(/^Approval before each run/)).toHaveLength(2));
    return view;
  };

  it("per room the viewer is in with rules: its status, rules, room and repository, and nothing more", async () => {
    await open();
    expect(browser.toSorted()).toEqual(
      [
        "/api/agents/agt_1",
        // Its work-log settings (issue 980): one read for the agent, never per room.
        "/api/agents/agt_1/work-log-settings",
        "/api/v1/agents/agt_1/rooms",
        "/api/v1/workspaces",
        ...roomReads("ws_a"),
        ...roomReads("ws_b"),
        "/api/v1/workspaces/ws_none/runner-rules/status/agt_1",
        "/api/v1/workspaces/ws_theirs/runner-rules/status/agt_1",
      ].toSorted(),
    );
  });

  it("opening it again within the minute reads each repository no more, and after the minute once more", async () => {
    (await open()).unmount();
    browser.length = 0;
    now += 59_000;
    (await open()).unmount();
    expect(browser.filter((url) => url.endsWith("/repository"))).toEqual([]);
    expect(browser.filter((url) => url.endsWith("/runner-rules"))).toHaveLength(2);
    browser.length = 0;
    now += 2_000;
    await open();
    expect(browser.filter((url) => url.endsWith("/repository")).toSorted()).toEqual(["/api/v1/workspaces/ws_a/repository", "/api/v1/workspaces/ws_b/repository"]);
  });
});
