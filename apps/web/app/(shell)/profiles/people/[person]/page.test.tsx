import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";

const EMAIL = "mia@example.test";
const state = vi.hoisted(() => ({ list: null as unknown, identity: null as unknown, replies: new Map<string, unknown>(), asked: [] as string[] }));
vi.mock("react", async (original) => ({ ...(await original<object>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    return state.replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "workspace_not_found" };
  },
  getRoomList: async () => state.list,
  getIdentity: async () => state.identity,
  getOrganizations: async () => ({ ok: true, data: { organizations: [{ id: "org_a", name: "Acme" }] } }),
  // The session holds the viewer's email, which this page must never show.
  getSession: async () => ({ user: { id: "per_Viewer", name: "Vic Viewer", email: "vic@example.test" } }),
}));

const { default: PersonProfile } = await import("./page");
const { MAX_PROFILE_ROOMS, partsOf } = await import("./people-model");
const show = async (person: string, room?: string) => render((await PersonProfile({ params: Promise.resolve({ person }), searchParams: Promise.resolve({ room }) })) as ReactElement);

const ok = <T,>(data: T): GatewayResult<T> => ({ ok: true, data });
const task = (id: string, title: string, who: { requester?: string; assignee?: string | null; reviewer?: string }, status = "accepted") => ({ id, title, status, requester: "per_Owner", reviewer: "per_Owner", assignee: null, version: 1, submission_no: 0, ...who });
const room = (id: string, name: string, members: unknown[], extra: object = {}) => ok({ id, name, owner: "per_Owner", owner_name: "Olga Owner", status: "active", policy_version: null, members, ...extra });
// Person IDs are mixed case (Better Auth), so the page compares them exactly.
const mia = { principal_id: "per_MiaX", kind: "person", org_id: "org_a", role: "member", name: "Mia Member" };
const viewerRow = { principal_id: "per_Viewer", kind: "person", org_id: "org_a", role: "member" };

describe("a person's profile (issue 842, ruling 15)", () => {
  beforeEach(() => {
    setUrl("/profiles/people/per_MiaX");
    state.asked.length = 0;
    state.replies.clear();
    state.list = ok({ workspaces: [] });
    state.identity = ok({ id: "per_Viewer", org_id: "org_a", orgs: ["org_a"], admin_orgs: [] });
  });

  it("shows someone who shares a workroom with them their name and the work that room shows them, and no email or ID", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow, { ...mia, email: EMAIL }]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [task("tsk_1", "Fix the invoice total", { requester: "per_MiaX" }), task("tsk_2", "Review the totals", { reviewer: "per_MiaX", assignee: "agt_1" }), task("tsk_3", "Someone else's", {})], next_cursor: null }));
    await show("per_MiaX");
    expect(screen.getByRole("heading", { level: 1, name: "Mia Member" })).toBeInTheDocument();
    const billing = screen.getByRole("region", { name: "Billing" });
    expect(within(billing).getByRole("link", { name: "Fix the invoice total" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_1");
    expect(within(billing).getByText("Requested")).toBeInTheDocument();
    expect(within(billing).getByRole("link", { name: "Review the totals" })).toBeInTheDocument();
    expect(within(billing).getByText("Reviewer")).toBeInTheDocument();
    expect(screen.queryByText("Someone else's")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    const html = document.body.innerHTML;
    for (const hidden of [EMAIL, "vic@example.test", "@example", "per_MiaX", "org_a"]) expect(html).not.toContain(hidden);
    expect(screen.queryByRole("link", { name: "Account settings" })).toBeNull();
  });

  it("shows that an idea was accepted in each shared room that answers, never what it said (issue 919, ruling 35)", async () => {
    state.list = ok({
      workspaces: [
        { workspace_id: "ws_1", workspace_name: "Billing" },
        { workspace_id: "ws_2", workspace_name: "Ops" },
      ],
    });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow, mia]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [], next_cursor: null }));
    state.replies.set("/api/v1/workspaces/ws_1/ideas/recognition", ok({ person_id: "per_MiaX", accepted: 2, accepted_at: [Date.UTC(2026, 10, 18), Date.UTC(2026, 10, 2)] }));
    // A room that refuses the read shows nothing about ideas.
    state.replies.set("/api/v1/workspaces/ws_2", room("ws_2", "Ops", [viewerRow, mia]));
    state.replies.set("/api/v1/workspaces/ws_2/tasks", ok({ tasks: [], next_cursor: null }));
    state.replies.set("/api/v1/workspaces/ws_2/ideas/recognition", { ok: false, status: 403, code: "not_allowed" });
    await show("per_MiaX");
    const lines = within(screen.getByRole("list", { name: "Ideas accepted in Billing" })).getAllByRole("listitem");
    expect(lines.map((line) => line.textContent)).toEqual(["Idea accepted in Billing2026-11-18", "Idea accepted in Billing2026-11-02"]);
    expect(screen.queryByRole("list", { name: "Ideas accepted in Ops" })).toBeNull();
    expect(state.asked).toContain("/api/v1/workspaces/ws_1/ideas/recognition?person=per_MiaX");
    expect(screen.queryByText("No task you can see names them yet.")).toBeNull();
  });

  it("names the room's owner from the room's own read", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [task("tsk_1", "Ship it", {})], next_cursor: null }));
    await show("per_Owner");
    expect(screen.getByRole("heading", { level: 1, name: "Olga Owner" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Billing" })).getByText("Requested · Reviewer")).toBeInTheDocument();
  });

  it("ruling 15: lists only rooms the viewer shares with them, and only the tasks each room shows this viewer", async () => {
    state.list = ok({
      workspaces: [
        { workspace_id: "ws_1", workspace_name: "Billing" },
        { workspace_id: "ws_2", workspace_name: "Guest room" },
        { workspace_id: "ws_3", workspace_name: "Elsewhere" },
      ],
    });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow, mia]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [task("tsk_1", "Visible work", { assignee: "per_MiaX" })], next_cursor: "tsk_1" }));
    // A guest's read lists only their own row, so Mia isn't there for this viewer, and that room's tasks aren't read.
    state.replies.set("/api/v1/workspaces/ws_2", room("ws_2", "Guest room", [{ ...viewerRow, role: "guest" }], { owner: "per_Someone", owner_name: "Sam" }));
    state.replies.set("/api/v1/workspaces/ws_3", room("ws_3", "Elsewhere", [viewerRow], { owner: "per_Someone" }));
    await show("per_MiaX");
    expect(within(screen.getByRole("region", { name: "Billing" })).getByRole("link", { name: "Visible work" })).toBeInTheDocument();
    expect(screen.getByText(/newest tasks only/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Guest room" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Elsewhere" })).toBeNull();
    expect(state.asked.filter((path) => path.includes("/tasks"))).toEqual(["/api/v1/workspaces/ws_1/tasks?cursor=&order=newest"]);
  });

  it("says clearly when nothing visible names them, without counting anything", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow, { ...mia, name: undefined }]));
    state.replies.set("/api/v1/workspaces/ws_1/tasks", ok({ tasks: [task("tsk_1", "Not theirs", {})], next_cursor: null }));
    await show("per_MiaX");
    // No name they chose: a neutral word, never their ID.
    expect(screen.getByRole("heading", { level: 1, name: "Unnamed person" })).toBeInTheDocument();
    expect(screen.getByText("No task you can see names them yet.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+ tasks?/);
  });

  it("is open to the person themselves, shared room or not, with their own name and a way to Account settings, but never their email", async () => {
    setUrl("/profiles/people/per_Viewer");
    await show("per_Viewer");
    expect(screen.getByRole("heading", { level: 1, name: "Vic Viewer" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Account settings" })).toHaveAttribute("href", "/account");
    expect(screen.getByText("No task you can see names you yet.")).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("vic@example.test");
  });

  it.each([
    ["someone who shares no workroom with the viewer", "per_Stranger", ["ws_1"]],
    ["a person who doesn't exist", "per_Nobody", []],
    ["an ID that can't be a person's", "agt_1", []],
    ["a path that can't be one", "../x", []],
  ])("%s gets the one not-found page, the same as anyone missing", async (_what, person, rooms) => {
    state.list = ok({ workspaces: rooms.map((id) => ({ workspace_id: id, workspace_name: "Billing" })) });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow, mia]));
    await expect(show(person)).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("an owner who has left the room no longer shares it", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", room("ws_1", "Billing", [viewerRow], { owner_left_at: 5 }));
    await expect(show("per_Owner")).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("never takes the room it was opened from as a grant: a room outside the viewer's listing isn't read", async () => {
    state.replies.set("/api/v1/workspaces/ws_elsewhere", room("ws_elsewhere", "Elsewhere", [mia]));
    await expect(show("per_MiaX", "ws_elsewhere")).rejects.toBeInstanceOf(NotFoundSignal);
    expect(state.asked).not.toContain("/api/v1/workspaces/ws_elsewhere");
  });

  it("reads the room it was opened from first, within its cap of the viewer's rooms", async () => {
    const rooms = Array.from({ length: MAX_PROFILE_ROOMS + 2 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}` }));
    state.list = ok({ workspaces: rooms });
    const last = `ws_${MAX_PROFILE_ROOMS + 1}`;
    state.replies.set(`/api/v1/workspaces/${last}`, room(last, "Late room", [viewerRow, mia]));
    state.replies.set(`/api/v1/workspaces/${last}/tasks`, ok({ tasks: [task("tsk_9", "Late work", { requester: "per_MiaX" })], next_cursor: null }));
    await show("per_MiaX", last);
    expect(screen.getByRole("link", { name: "Late work" })).toBeInTheDocument();
    expect(state.asked[0]).toBe(`/api/v1/workspaces/${last}`);
    expect(state.asked.filter((path) => /^\/api\/v1\/workspaces\/[^/]+$/.test(path))).toHaveLength(MAX_PROFILE_ROOMS);
  });

  it("a failed read isn't not-found, and shows nothing about them", async () => {
    state.list = ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing" }] });
    state.replies.set("/api/v1/workspaces/ws_1", { ok: false, status: 503, code: "unavailable" });
    await show("per_MiaX");
    expect(screen.getByRole("heading", { level: 1, name: "Profile" })).toBeInTheDocument();
    expect(screen.queryByText("Mia Member")).toBeNull();
  });

  it("names each part a person has on a task, comparing IDs exactly", () => {
    expect(partsOf({ requester: "per_A", assignee: "per_A", reviewer: "per_A" }, "per_A")).toEqual(["requested", "assigned", "reviewer"]);
    expect(partsOf({ requester: "per_a", assignee: null, reviewer: "per_b" }, "per_A")).toEqual([]);
  });
});
