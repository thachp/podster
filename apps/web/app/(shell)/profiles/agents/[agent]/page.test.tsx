import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";

const state = vi.hoisted(() => ({ directory: null as unknown, list: null as unknown, admin: [] as string[], replies: new Map<string, unknown>(), asked: [] as string[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path === "/api/agents") return state.directory;
    return state.replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "workspace_not_found" };
  },
  getRoomList: async () => state.list,
  getIdentity: async () => ({ ok: true, data: { id: "per_m", org_id: "org_a", orgs: ["org_a"], admin_orgs: state.admin } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme" }] } }),
}));

const { default: AgentProfile } = await import("./page");
const { MAX_PROFILE_ROOMS } = await import("./work-model");
const show = async (agent: string, room?: string) => render((await AgentProfile({ params: Promise.resolve({ agent }), searchParams: Promise.resolve({ room }) })) as ReactElement);

const AGENT = { id: "agt_1", org_id: "org_a", name: "Code Agent", description: "Reviews *Rust*. ![x](https://evil.test/x)", created_at: 1, revoked_at: null };
const ok = <T,>(data: T): GatewayResult<T> => ({ ok: true, data });
const task = (id: string, title: string, assignee: string, status = "accepted") => ({ id, title, status, requester: "per_o", reviewer: "per_o", assignee, version: 1, submission_no: 0 });
const room = (id: string, name: string, members: unknown[]) => ok({ id, name, owner: "per_o", status: "active", policy_version: null, members });
const agentIn = (org = "org_a") => ({ principal_id: "agt_1", kind: "agent", org_id: org, role: "member" });

describe("an agent's one profile (issues 737 and 784)", () => {
  beforeEach(() => {
    setUrl("/profiles/agents/agt_1");
    state.asked.length = 0;
    state.admin = [];
    state.replies.clear();
    state.directory = ok({ agents: [AGENT], truncated: false });
    state.list = ok({ workspaces: [] });
    // The page's activity reads from the browser; nothing here answers it unless a test says so.
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "not_found" } }, { status: 404 })));
  });

  it("shows a member of its organization who it is, what it says it does, inertly, and its ID among its details", async () => {
    await show("agt_1");
    expect(screen.getByRole("heading", { level: 1, name: "Code Agent" })).toBeInTheDocument();
    expect(screen.getByText("An agent of Acme")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Skills (self-described)" })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Details" })).getByText("agt_1")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage in Your agents" })).toBeNull();
  });

  it("ruling 5: shows its work room by room, only as each room's own reads give it to this viewer", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }, { workspace_id: "ws_2", workspace_name: "Guest room" }, { workspace_id: "ws_3", workspace_name: "Elsewhere" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [agentIn()]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [task("tsk_1", "Fix the invoice total", "agt_1"), task("tsk_2", "Someone else's", "agt_2")], next_cursor: "tsk_2" }));
    // A guest's read of a room lists only their own row, so the agent isn't there for them, and its tasks aren't read.
    state.replies.set("/api/v1/workspaces/ws_2", room("ws_2", "Guest room", [{ principal_id: "per_m", kind: "person", org_id: "org_a", role: "guest" }]));
    state.replies.set("/api/v1/workspaces/ws_3", room("ws_3", "Elsewhere", []));
    await show("agt_1");
    const billing = screen.getByRole("region", { name: "Billing" });
    expect(within(billing).getByRole("link", { name: "Fix the invoice total" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_1");
    expect(within(billing).getByText(/newest tasks only/)).toBeInTheDocument();
    expect(screen.queryByText("Someone else's")).toBeNull();
    expect(screen.queryByRole("region", { name: "Guest room" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Elsewhere" })).toBeNull();
    expect(state.asked.filter((path) => path.includes("/tasks"))).toEqual(["/api/v1/workspaces/ws_1/tasks?cursor=&order=newest"]);
  });

  it("is open to someone in a room with another organization's agent, by what that room shows them, with no way back to Your agents", async () => {
    state.directory = ok({ agents: [], truncated: false });
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [{ ...agentIn("org_b"), principal_id: "agt_x" }]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [], next_cursor: null }));
    await show("agt_x");
    expect(screen.getByRole("heading", { level: 1, name: "agt_x" })).toBeInTheDocument();
    expect(screen.getByText("An agent of Another organization")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("org_b");
    expect(screen.getByText("External")).toBeInTheDocument();
    expect(screen.getByText("Only its organization's members see what it says about its skills.")).toBeInTheDocument();
    expect(screen.getByText("No task you can see here is assigned to it.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Your agents" })).toBeNull();
  });

  it("reads at most its cap of the viewer's rooms, and says so", async () => {
    state.list = ok({ workspaces: Array.from({ length: MAX_PROFILE_ROOMS + 2 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}` })) });
    await show("agt_1");
    expect(state.asked.filter((path) => path.startsWith("/api/v1/workspaces/"))).toHaveLength(MAX_PROFILE_ROOMS);
    expect(screen.getByText(`Only ${MAX_PROFILE_ROOMS} of your workrooms are read here. Its work in the others is on their Boards.`)).toBeInTheDocument();
  });

  it("reads the room it was opened from first, only if the viewer's own listing has it", async () => {
    const rooms = Array.from({ length: MAX_PROFILE_ROOMS + 2 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}` }));
    state.list = ok({ workspaces: rooms });
    const last = `ws_${MAX_PROFILE_ROOMS + 1}`;
    state.replies.set(`/api/v1/workspaces/${last}`, room(last, "Late room", [agentIn()]));
    state.replies.set(`/api/v1/workspaces/${last}/tasks`, ok({ tasks: [task("tsk_9", "Late work", "agt_1")], next_cursor: null }));
    await show("agt_1", last);
    expect(screen.getByRole("link", { name: "Late work" })).toBeInTheDocument();
    expect(state.asked[1]).toBe(`/api/v1/workspaces/${last}`);
    // A room outside the viewer's listing is never read for being named.
    state.asked.length = 0;
    await show("agt_1", "ws_elsewhere");
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_elsewhere");
  });

  it("offers its organization's admins the way to manage it", async () => {
    state.admin = ["org_a"];
    await show("agt_1");
    expect(screen.getByRole("link", { name: "Manage in Your agents" })).toHaveAttribute("href", "/agents?agent=agt_1");
  });

  it("issue 840: shows its organization's admins its recent activity and technical details, read from the browser", async () => {
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Response.json({ events: [], acked_seq: 4, unread: 0, dropped: 0, next_before: null });
        return Response.json({ rooms: [], truncated: false });
      }),
    );
    state.admin = ["org_a"];
    await show("agt_1");
    expect(await screen.findByRole("heading", { level: 2, name: "Recent activity" })).toBeInTheDocument();
    expect(screen.getByText("Technical details")).toBeInTheDocument();
    expect(fetched).toContain("/api/v1/agents/agt_1/inbox?order=newest&limit=10");
  });

  it("issue 840: a member who doesn't administer its organization gets no activity, and nothing reads its inbox", async () => {
    const fetched = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetched);
    await show("agt_1");
    expect(screen.queryByRole("heading", { name: "Recent activity" })).toBeNull();
    expect(screen.queryByText("Technical details")).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    ["an agent in neither the viewer's organizations nor any room of theirs", "agt_other"],
    ["an ID that can't be one", "../x"],
  ])("%s is the one not-found page", async (_what, id) => {
    await expect(show(id)).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("a failed read isn't not-found", async () => {
    state.directory = { ok: false, status: 503, code: "unavailable" };
    await show("agt_1");
    expect(screen.queryByText("Code Agent")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Agent" })).toBeInTheDocument();
    state.directory = ok({ agents: [], truncated: false });
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", { ok: false, status: 503, code: "unavailable" });
    await show("agt_x");
    expect(screen.getAllByRole("heading", { level: 1, name: "Agent" })).toHaveLength(2);
  });
});
