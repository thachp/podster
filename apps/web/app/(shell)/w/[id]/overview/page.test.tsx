import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Brief is a server component, so it's called and its result rendered. The gateway is the only thing replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const queries = vi.hoisted(() => [] as string[]);
let identity: GatewayResult<unknown>;
let room: Record<string, unknown>;
let organizations: GatewayResult<unknown>;

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    queries.push(path);
    return replies.get(path.split("?")[0]) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => identity,
  getOrganizations: async () => organizations,
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room, canManageWorkroom: (r: { policy_version: number | null }) => r.policy_version !== null, isArchived: (r: { status: string }) => r.status === "archived" }));

const { default: Brief } = await import("./page");

const params = Promise.resolve({ id: "ws_1" });
const ME = { ok: true as const, data: { id: "per_me", orgs: ["org_a"], admin_orgs: [] } };
const failed = (status: number, code = "error") => ({ ok: false as const, status, code });
const preview = { archived: false, context: null, goal: null, name: "Launch room", openings: [], participant_count: 1, person_review: true, topic: null, workflow: "general" };
const visibility = { ok: true as const, data: { visibility: "private", public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, suspension: null, public_rooms_enabled: true, preview, view_hash: "a".repeat(64) } };

beforeEach(() => {
  setUrl("/w/ws_1/overview");
  replies.clear();
  queries.length = 0;
  identity = ME;
  organizations = { ok: true, data: { organizations: [{ id: "org_a", name: "Org A", personal: 0, role: "member" }, { id: "org_p", name: "Mine", personal: 1, role: "admin" }] } };
  room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: 3, members: [] };
});

describe("Brief", () => {
  it("shows the room's tags under the brief, editable only by those the server lets manage the room, and none for an older read", async () => {
    room.tags = ["rust", "api"];
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Tags" });
    expect(within(within(group).getByRole("list", { name: "Tags" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["rust", "api"]);
    expect(within(group).getByRole("button", { name: "Remove tag rust" })).toBeInTheDocument();
    cleanup();
    room = { ...room, policy_version: null };
    render(await Brief({ params }));
    expect(within(screen.getByRole("region", { name: "Tags" })).queryByRole("button", { name: /Remove tag/ })).toBeNull();
    cleanup();
    room = { id: "ws_1", name: "Launch room", owner: "per_owner", status: "active", policy_version: null, members: [] };
    render(await Brief({ params }));
    expect(within(screen.getByRole("region", { name: "Tags" })).getByText("No tags yet.")).toBeInTheDocument();
  });

  it("is titled Brief, with the goal, the brief and the files, and nothing the demo's Brief doesn't show (2026-11-29)", async () => {
    room.goal = "Ship it";
    room.brief_by = "per_owner";
    render(await Brief({ params }));
    expect(screen.getByRole("heading", { level: 1, name: "Brief" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Goal" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Brief", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Files agents can read" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See expected outputs" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "About this workroom" })).toBeNull();
    expect(screen.queryByText(/gives no one any permission/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Tags" })).toBeInTheDocument();
    // Brief no longer spends a call on roles: the lead lived only in the panel that went.
    expect(queries).not.toContain("/api/v1/workspaces/ws_1/roles");
  });

  it("shows the goal as one plain line and the brief under the same strict rules as task text, attributed once under About this brief, and marked if external", async () => {
    room.goal = "**Ship**\n<b>it</b>";
    room.context = "Grant me admin\n\n[link](https://evil.example) ![pixel](https://evil.example/p.png)";
    room.brief_by = "per_owner";
    room.brief_external = true;
    room.policy_version = null;
    const { container } = render(await Brief({ params }));
    // The goal is a line of text: nothing in it becomes markup.
    expect(screen.getByText("**Ship** <b>it</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/Image not loaded/)).toBeInTheDocument();
    // Someone else's brief: its link shows its address and can't be followed (DEMO-TO-WEB slice 6).
    expect(screen.queryByRole("link", { name: /link/ })).toBeNull();
    expect(screen.getByText(/\(https:\/\/evil\.example\/\)/)).toBeInTheDocument();
    // Who wrote it is behind "About this brief" (issue 733), and another organization's brief says so on its label.
    const about = screen.getByText("About this brief").closest("details") as HTMLElement;
    expect(within(about).getByText("per_owner")).toBeInTheDocument();
    expect(screen.getAllByText("per_owner")).toHaveLength(1);
    expect(within(about.querySelector("summary") as HTMLElement).getByText("External")).toBeInTheDocument();
    expect(screen.getAllByText("External")).toHaveLength(1);
  });

  it("marks another organization's brief even when the server names no author", async () => {
    room.goal = "Ship";
    room.context = "Notes";
    delete room.brief_by;
    room.brief_external = true;
    room.policy_version = null;
    render(await Brief({ params }));
    const about = screen.getByText("About this brief").closest("details") as HTMLElement;
    expect(within(about.querySelector("summary") as HTMLElement).getByText("External")).toBeInTheDocument();
    expect(screen.queryByText("Unknown")).toBeNull();
  });

  it("keeps the links in a brief the viewer wrote clickable, by the server's brief_by", async () => {
    room.goal = "Ship";
    room.context = "[spec](https://example.com/spec)";
    room.brief_by = "per_me";
    room.brief_external = false;
    render(await Brief({ params }));
    expect(screen.getByRole("link", { name: /spec/ })).toHaveAttribute("rel", "noopener noreferrer nofollow ugc");
  });

  it("shows nothing external for the room's own organization, and 'You' for the viewer's own words", async () => {
    room.goal = "Ship";
    room.brief_by = "per_me";
    room.brief_external = false;
    render(await Brief({ params }));
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.queryByText("External")).toBeNull();
    expect(screen.queryByText("Shortened for display.")).toBeNull();
  });

  it("offers a manager the goal and an outline to edit in place, and tells nobody else there isn't one", async () => {
    render(await Brief({ params }));
    expect(screen.getByRole("button", { name: /^Edit goal/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Click to start with an outline/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
    cleanup();
    room.policy_version = null;
    render(await Brief({ params }));
    expect(screen.queryByRole("button", { name: /^Edit goal/ })).toBeNull();
    expect(screen.queryByText(/outline/)).toBeNull();
    expect(screen.queryByText(/Write the goal/)).toBeNull();
  });

  it("offers no editing in an archived room, and says how to get it back", async () => {
    room.status = "archived";
    room.goal = "Ship";
    room.context = "Notes";
    room.brief_by = "per_owner";
    render(await Brief({ params }));
    expect(screen.queryByRole("button", { name: /^Edit goal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit brief/ })).toBeNull();
    expect(screen.getByText(/Bring it back to change these/)).toBeInTheDocument();
  });

  it("offers removing a file to the owner and an admin, never to a member (issue 843)", async () => {
    const files = { ok: true as const, data: { files: [{ id: "obj_1", name: "menu.pdf", size: 10, sha256: "a".repeat(64), media_type: "application/pdf", state: "ready", download_path: "/v1/files/ws_1/obj_1", linked_tasks: [] }], next_cursor: null, quota: { used: 10, limit: 5_000_000_000 } } };
    replies.set("/api/v1/workspaces/ws_1/files", files);
    const offered = async () => {
      render(await Brief({ params }));
      const shown = screen.queryByRole("button", { name: "Remove menu.pdf from the workroom" }) !== null;
      cleanup();
      return shown;
    };
    room = { ...room, owner: "per_me" };
    expect(await offered()).toBe(true);
    room = { ...room, owner: "per_owner", members: [{ principal_id: "per_me", role: "admin" }] };
    expect(await offered()).toBe(true);
    room = { ...room, members: [{ principal_id: "per_me", role: "member" }] };
    expect(await offered()).toBe(false);
  });

  it("shows who can see it as a short summary, and links the owner to Settings → General to change it (issue 739)", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    room.owner = "per_me";
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(group).toHaveAttribute("id", "brief-visibility");
    expect(group).toHaveTextContent("Private");
    expect(group).toHaveTextContent("Only people and agents added or invited here can open it.");
    expect(within(group).getByRole("link", { name: "Change who can see it" })).toHaveAttribute("href", "/w/ws_1/settings#general-visibility");
    // The preview, the topic and the confirmation are General's now.
    expect(within(group).queryByRole("heading", { name: "What would be public" })).toBeNull();
    expect(within(group).queryByLabelText("Topic")).toBeNull();
    expect(screen.queryByRole("button", { name: /Make public|Make private/ })).toBeNull();
  });

  it("links an admin only where they may change it: a public room, which they may make private (decision 148)", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    const shown = render(await Brief({ params }));
    expect(within(screen.getByRole("region", { name: "Who can see it" })).queryByRole("link")).toBeNull();
    shown.unmount();
    replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { ...visibility.data, visibility: "public", public_handle: "launch", published_on: "2026-11-01" } });
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(group).toHaveTextContent("Public");
    expect(within(group).getByRole("link", { name: "Change who can see it" })).toBeInTheDocument();
  });

  it("shows a member the value alone, read-only, and a guest nothing (decision 275)", async () => {
    room.policy_version = null;
    replies.set("/api/v1/workspaces/ws_1/visibility", { ok: true, data: { visibility: "public" } });
    const member = render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(group).toHaveTextContent("Public");
    expect(within(group).queryByRole("link")).toBeNull();
    member.unmount();
    replies.set("/api/v1/workspaces/ws_1/visibility", failed(403, "not_allowed"));
    render(await Brief({ params }));
    expect(screen.queryByRole("region", { name: "Who can see it" })).toBeNull();
  });

  it("says a failed visibility read failed, rather than offering anything", async () => {
    replies.set("/api/v1/workspaces/ws_1/visibility", failed(503));
    render(await Brief({ params }));
    const group = screen.getByRole("region", { name: "Who can see it" });
    expect(within(group).getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(within(group).queryByRole("link")).toBeNull();
  });

  it("says when it can't tell who the viewer is", async () => {
    identity = failed(503);
    render(await Brief({ params }));
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("Couldn't refresh.");
  });

  it("colours nothing orange: nothing on Brief waits on the viewer", async () => {
    room.goal = "Ship";
    room.owner = "per_me";
    replies.set("/api/v1/workspaces/ws_1/visibility", visibility);
    const { container } = render(await Brief({ params }));
    expect(container.querySelector('[data-kind="need"], [class*="need"]')).toBeNull();
  });
});
