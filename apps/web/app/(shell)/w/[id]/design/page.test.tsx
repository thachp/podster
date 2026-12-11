import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** Server components, called and their result rendered. The gateway is the only thing replaced; commands go through `fetch`. */
const replies = new Map<string, GatewayResult<unknown>>();
const asked: string[] = [];
let room: Record<string, unknown>;
let me = "per_Owner";

vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    asked.push(path);
    return replies.get(path) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: me, orgs: ["org_a"], admin_orgs: [] } }),
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room, isArchived: (r: { status: string }) => r.status === "archived" }));

type Sent = { method: string; url: string; body: unknown };
const sent: Sent[] = [];
let reply: () => Response;

const { default: Design } = await import("./page");
const BASE = "/api/v1/workspaces/ws_1";
const show = async (query: Record<string, string> = {}) => render(await Design({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve(query) }));

const settings = (over: Record<string, unknown> = {}) => ({ ok: true as const, data: { enabled: true, locked: false, changed_by: "per_Owner", changed_at: 1, can: { switch: true }, ...over } });
const hex = (c: string, n: number) => c.repeat(n);
const rev = (id: string, over: Record<string, unknown> = {}) => ({ id: `drv_${hex(id, 32)}`, commit_sha: hex(id, 40), mockup_tree_sha: null, build_id: `bld_${hex(id, 32)}`, source: "draft", state: "served", task_id: "tsk_25", submission_no: 2, failure_code: null, requested_at: Date.UTC(2026, 11, 1), served_at: Date.UTC(2026, 11, 1), approved_at: null, expires_at: Date.UTC(2026, 11, 31), retired_at: null, host: null, ...over });
const demo = (over: Record<string, unknown> = {}) => ({ ok: true as const, data: { enabled: true, locked: false, access: "room", version: 4, current_revision_id: null, host: null, revisions: [], next_before: null, ...over } });

beforeEach(() => {
  setUrl("/w/ws_1/design");
  replies.clear();
  asked.length = 0;
  sent.length = 0;
  me = "per_Owner";
  room = { id: "ws_1", name: "Order tracker", owner: "per_Owner", owner_name: "Elena Lopez", status: "active", policy_version: 3, members: [{ principal_id: "per_Rosa", kind: "person", org_id: "org_b", role: "guest", name: "Rosa Kim" }, { principal_id: "agt_ux", kind: "agent", org_id: "org_a", role: "member", name: "Design Agent" }] };
  reply = () => new Response(JSON.stringify({ revision_id: "x", state: "requested" }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("Design (issue 979)", () => {
  it("says so plainly, with no failure, where the deployment has no Design", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1, name: "Design" })).toBeInTheDocument();
    expect(screen.getByText("Design isn't available here yet.")).toBeInTheDocument();
  });

  it("is off and locked in a room on an existing repository, with no controls", async () => {
    replies.set(`${BASE}/design/settings`, settings({ enabled: false, locked: true, can: { switch: false } }));
    replies.set(`${BASE}/demo`, demo({ enabled: false, locked: true }));
    await show();
    expect(screen.getByText("Design is off in workrooms on your own repository")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("before it was ever on, points the owner to Settings and says a Demo isn't the app", async () => {
    replies.set(`${BASE}/design/settings`, settings({ enabled: false, changed_by: null }));
    replies.set(`${BASE}/demo`, demo({ enabled: false }));
    await show();
    expect(screen.getByText(/Design is off in Order tracker/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/w/ws_1/settings");
    expect(screen.getByRole("note")).toHaveTextContent("A Demo is a design, not the app.");
  });

  it("shows the owner the current Demo on its own host, opened in a new tab and never inline", async () => {
    const current = rev("c", { source: "default_branch", task_id: null, submission_no: null, expires_at: null, host: "d-5h7c1v9x.podster.site" });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ current_revision_id: current.id, host: "d-2m8x4kq7.podster.site", revisions: [current] }));
    const { container } = await show();
    const section = screen.getByRole("region", { name: "Current Demo" });
    const open = within(section).getByRole("link", { name: "Open demo" });
    expect(open).toHaveAttribute("href", "https://d-2m8x4kq7.podster.site/");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", "noopener noreferrer");
    expect(section).toHaveTextContent("Room only");
    expect(section).not.toHaveTextContent("demo.example.com");
    expect(container.querySelector("iframe, object, embed")).toBeNull();
  });

  it("names the custom Demo hostname beside the main address once it's active, and not before", async () => {
    const current = rev("c", { source: "default_branch", task_id: null, submission_no: null, expires_at: null, host: "d-5h7c1v9x.podster.site" });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ current_revision_id: current.id, host: "d-2m8x4kq7.podster.site", custom_hostname: { hostname: "demo.example.com", setup_status: "active" }, revisions: [current] }));
    const first = await show();
    expect(screen.getByRole("region", { name: "Current Demo" })).toHaveTextContent("demo.example.com");
    first.unmount();
    replies.set(`${BASE}/demo`, demo({ current_revision_id: current.id, host: "d-2m8x4kq7.podster.site", custom_hostname: { hostname: "demo.example.com", setup_status: "provider_pending" }, revisions: [current] }));
    await show();
    expect(screen.getByRole("region", { name: "Current Demo" })).not.toHaveTextContent("demo.example.com");
  });

  it("lists revisions with their states, offers Make current only where it's allowed, and hides retired and failed ones until Everything", async () => {
    const draft = rev("a", { host: "d-7q2n5w8c.podster.site", task_title: "Mock up the checkout screen", task_key: "POD-25" });
    const approved = rev("b", { state: "approved", approved_at: Date.UTC(2026, 11, 2), expires_at: null, host: "d-9w3m6t2r.podster.site" });
    const failed = rev("d", { state: "failed", build_id: null, failure_code: "demo_path_outside", served_at: null, expires_at: null });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ revisions: [draft, approved, failed] }));
    await show();
    const rows = within(screen.getByRole("list", { name: "Revisions" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Draft · expires 2026-12-31");
    expect(rows[0]).toHaveTextContent("A draft is always Room only");
    expect(within(rows[0]).queryByRole("button", { name: "Make current" })).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: "Make current" })).toBeInTheDocument();
    expect(within(rows[0]).getByRole("link", { name: "POD-25 Mock up the checkout screen · version 2" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_25");
    // A draft whose task the read didn't name says only where it came from.
    expect(rows[1]).toHaveTextContent("From a design task");
  });

  it("shows failed revisions with their reason under Everything", async () => {
    const failed = rev("d", { state: "failed", build_id: null, failure_code: "demo_path_outside", served_at: null, expires_at: null });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ revisions: [failed] }));
    await show({ show: "all" });
    const row = within(screen.getByRole("list", { name: "Revisions" })).getByRole("listitem");
    expect(row).toHaveTextContent("Failed");
    expect(row).toHaveTextContent("outside mockup/");
    expect(row).toHaveTextContent("demo_path_outside");
  });

  it("makes a revision current only after a confirmation that names its build, and sends no version", async () => {
    const approved = rev("b", { state: "approved", expires_at: null, host: "d-9w3m6t2r.podster.site" });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ revisions: [approved] }));
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Make current" }));
    const confirm = screen.getByRole("group", { name: /Make drv_bbbbbbbb… current\?/ });
    expect(confirm).toHaveTextContent("switches only if the build ID matches bld_bbbbbbbb…");
    expect(sent).toEqual([]);
    await userEvent.click(within(confirm).getByRole("button", { name: "Make current" }));
    expect(sent).toEqual([{ method: "POST", url: `${BASE}/demo/revisions/${approved.id}/current`, body: {} }]);
  });

  it("asks before making the Demo public in a private room, then sends the Demo's version", async () => {
    replies.set(`${BASE}/visibility`, { ok: true, data: { visibility: "private" } });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Anyone with the link" }));
    const confirm = screen.getByRole("group", { name: "Make the Demo public?" });
    expect(confirm).toHaveTextContent("This workroom is private.");
    expect(confirm).toHaveTextContent("Drafts stay Room only.");
    await userEvent.click(within(confirm).getByRole("button", { name: "Make it public" }));
    expect(sent).toEqual([{ method: "PUT", url: `${BASE}/demo/access`, body: { version: 4, access: "public" } }]);
  });

  it("in a public room, the owner's confirmation says only that anyone with the link can open it", async () => {
    replies.set(`${BASE}/visibility`, { ok: true, data: { visibility: "public" } });
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Anyone with the link" }));
    const confirm = screen.getByRole("group", { name: "Make the Demo public?" });
    expect(confirm).not.toHaveTextContent("This workroom is private.");
    expect(confirm).toHaveTextContent("Anyone with the link can open the current Demo without signing in.");
  });

  it("lets a human admin make it public only in a public room, from the room's visibility", async () => {
    me = "per_Dana";
    room = { ...room, members: [{ principal_id: "per_Dana", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/visibility`, { ok: true, data: { visibility: "private" } });
    await show();
    expect(screen.getByRole("button", { name: "Anyone with the link" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("title", "In a private workroom only the owner can make the Demo public");
    expect(asked).toContain(`${BASE}/visibility`);
  });

  it("publishes from main only with a whole commit", async () => {
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Publish from main" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Publish mockup/ from main" }), "abc1234");
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(screen.getByText(/Paste the whole commit/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await userEvent.clear(screen.getByRole("textbox", { name: "Publish mockup/ from main" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Publish mockup/ from main" }), hex("e", 40));
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(sent).toEqual([{ method: "POST", url: `${BASE}/demo/revisions`, body: { default_branch_commit: hex("e", 40) } }]);
  });

  it("while it's off: names who turned it off, says nothing is taken down, greys publishing, and still lets a grant be taken back (ruling 95)", async () => {
    replies.set(`${BASE}/design/settings`, settings({ enabled: false, changed_by: "per_Dana" }));
    replies.set(`${BASE}/demo`, demo({ enabled: false }));
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Dana", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
    await show();
    expect(screen.getByText("Design is off in this workroom")).toBeInTheDocument();
    expect(screen.getByText(/Dana Kim turned it off\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish from main" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Publish from main" })).toHaveAttribute("title", "Design is off. Turn it on in Settings to change this.");
    expect(screen.getByRole("button", { name: "Give a Demo grant" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Take back" }));
    expect(sent).toEqual([{ method: "DELETE", url: `${BASE}/demo/grants/per_Rosa`, body: {} }]);
  });

  it("shows the current Demo's From, who made it public and when, and the limits as they stand", async () => {
    const current = rev("b", { state: "approved", expires_at: null, task_title: "Mock up the checkout screen", task_key: "POD-25", host: "d-9w3m6t2r.podster.site" });
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Dana", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ access: "public", access_set_by: "per_Dana", access_set_at: Date.UTC(2026, 11, 3), published_today: 3, kept: 7, current_revision_id: current.id, host: "d-2m8x4kq7.podster.site", revisions: [current] }));
    await show();
    const section = screen.getByRole("region", { name: "Current Demo" });
    expect(within(section).getByRole("link", { name: "POD-25 Mock up the checkout screen · version 2" })).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_25");
    expect(screen.getByRole("region", { name: "Who can open it" })).toHaveTextContent("Public since 2026-12-03, set by Dana Kim.");
    expect(screen.getByRole("region", { name: "Revisions" })).toHaveTextContent("3 of 20 publishes today · 7 of 100 revisions kept.");
  });

  it("shows a member the owner's controls greyed, each saying who can, and sends nothing", async () => {
    me = "per_Marco";
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Marco", kind: "person", org_id: "org_a", role: "member", name: "Marco Diaz" }] };
    const approved = rev("b", { state: "approved", expires_at: null, host: "d-9w3m6t2r.podster.site" });
    replies.set(`${BASE}/design/settings`, settings({ can: { switch: false } }));
    replies.set(`${BASE}/demo`, demo({ revisions: [approved] }));
    await show();
    for (const name of ["Publish from main", "Make current", "Retire…", "Give a Demo grant", "Take back", "Room only"]) {
      const button = screen.getByRole("button", { name });
      expect(button, name).toBeDisabled();
      expect(button, name).toHaveAttribute("title", "Only the owner or a human admin can do this");
    }
    expect(sent).toEqual([]);
  });

  it("shows a guest the current Demo and who can open it, but no revisions, grants or controls", async () => {
    me = "per_Rosa";
    replies.set(`${BASE}/design/settings`, settings({ can: { switch: false } }));
    replies.set(`${BASE}/demo`, demo({ revisions: [rev("a")] }));
    await show();
    expect(screen.getByRole("region", { name: "Current Demo" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Revisions" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Demo grants" })).toBeNull();
    expect(screen.getByRole("button", { name: "Anyone with the link" })).toBeDisabled();
    expect(asked).not.toContain(`${BASE}/visibility`);
  });

  it("lists who holds a Demo grant, who gave it and when, with Take back on each row, and offers the rest", async () => {
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Dana", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/demo/grants`, { ok: true, data: { grants: [{ principal_id: "agt_ux", granted_by: "per_Dana", granted_at: Date.UTC(2026, 10, 20) }] } });
    await show();
    const list = screen.getByRole("list", { name: "Demo grant holders" });
    expect(list).toHaveTextContent("agt_ux · agent · given by Dana Kim, 2026-11-20");
    const picker = screen.getByRole("combobox", { name: "Give a Demo grant to" });
    expect(within(picker).queryByRole("option", { name: /agt_ux/ })).toBeNull();
    expect(within(picker).getByRole("option", { name: "Rosa Kim · guest" })).toBeInTheDocument();
    await userEvent.click(within(list).getByRole("button", { name: "Take back agt_ux · agent's Demo grant" }));
    expect(sent).toEqual([{ method: "DELETE", url: `${BASE}/demo/grants/agt_ux`, body: {} }]);
  });

  it("asks a member for the grant holders but never for main's head, and keeps Take back greyed", async () => {
    me = "per_Marco";
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Marco", kind: "person", org_id: "org_a", role: "member", name: "Marco Diaz" }] };
    replies.set(`${BASE}/design/settings`, settings({ can: { switch: false } }));
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/demo/grants`, { ok: true, data: { grants: [{ principal_id: "agt_ux", granted_by: "per_Owner", granted_at: Date.UTC(2026, 10, 20) }] } });
    await show();
    expect(asked).toContain(`${BASE}/demo/grants`);
    expect(asked).not.toContain(`${BASE}/demo/main-head`);
    const take = within(screen.getByRole("list", { name: "Demo grant holders" })).getByRole("button", { name: /Take back/ });
    expect(take).toBeDisabled();
    expect(take).toHaveAttribute("title", "Only the owner or a human admin can do this");
  });

  it("publishes main's head after the demo's confirmation, and can still take another commit", async () => {
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/demo/main-head`, { ok: true, data: { commit_sha: hex("f", 40), read_at: 1 } });
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Publish from main" }));
    const confirm = screen.getByRole("group", { name: "Publish mockup/ from main at fffffff?" });
    expect(confirm).toHaveTextContent("Podster reads only the mockup/ folder at this commit");
    await userEvent.click(within(confirm).getByRole("button", { name: "Publish" }));
    expect(sent).toEqual([{ method: "POST", url: `${BASE}/demo/revisions`, body: { default_branch_commit: hex("f", 40) } }]);
  });

  it("never asks for main's head while Design is off, and a head that isn't a commit is never sent", async () => {
    replies.set(`${BASE}/design/settings`, settings({ enabled: false }));
    replies.set(`${BASE}/demo`, demo({ enabled: false }));
    const first = await show();
    expect(asked).not.toContain(`${BASE}/demo/main-head`);
    first.unmount();
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/demo/main-head`, { ok: true, data: { commit_sha: "javascript:alert(1)", read_at: 1 } });
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Publish from main" }));
    expect(screen.getByRole("textbox", { name: "Publish mockup/ from main" })).toBeInTheDocument();
  });

  it("after publishing a pasted commit, the next Publish from main offers main's head again", async () => {
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    replies.set(`${BASE}/demo/main-head`, { ok: true, data: { commit_sha: hex("f", 40), read_at: 1 } });
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Publish from main" }));
    await userEvent.click(screen.getByRole("button", { name: "Another commit…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Publish mockup/ from main" }), hex("e", 40));
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(sent).toEqual([{ method: "POST", url: `${BASE}/demo/revisions`, body: { default_branch_commit: hex("e", 40) } }]);
    await userEvent.click(await screen.findByRole("button", { name: "Publish from main" }));
    expect(screen.getByRole("group", { name: "Publish mockup/ from main at fffffff?" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Publish mockup/ from main" })).toBeNull();
  });

  it("asks for the custom Demo hostname's whole request for the owner alone, and shows a member only a name that serves, greyed", async () => {
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo({ custom_hostname: { hostname: "demo.example.com", setup_status: "active" } }));
    replies.set(`${BASE}/demo-hostname`, { ok: true, data: { request: null } });
    const first = await show();
    expect(asked).toContain(`${BASE}/demo-hostname`);
    expect(within(screen.getByRole("region", { name: "Custom hostname" })).getByRole("textbox", { name: "Custom Demo hostname" })).toBeEnabled();
    first.unmount();
    asked.length = 0;
    me = "per_Marco";
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Marco", kind: "person", org_id: "org_a", role: "member", name: "Marco Diaz" }] };
    replies.set(`${BASE}/design/settings`, settings({ can: { switch: false } }));
    await show();
    expect(asked).not.toContain(`${BASE}/demo-hostname`);
    const section = screen.getByRole("region", { name: "Custom hostname" });
    expect(section).toHaveTextContent("demo.example.com");
    expect(section).toHaveTextContent("Serves the current Demo · HTTPS on");
    expect(within(section).getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(within(section).getByRole("button", { name: "Remove" })).toHaveAttribute("title", "Only the owner can remove the Demo's hostname");
  });

  it("shows an admin, who may make the Demo Room only, the hostname field greyed: it's the owner's alone (G6 decision 1)", async () => {
    me = "per_Dana";
    room = { ...room, members: [...(room.members as unknown[]), { principal_id: "per_Dana", kind: "person", org_id: "org_a", role: "admin", name: "Dana Kim" }] };
    replies.set(`${BASE}/design/settings`, settings());
    replies.set(`${BASE}/demo`, demo());
    await show();
    expect(asked).not.toContain(`${BASE}/demo-hostname`);
    const section = screen.getByRole("region", { name: "Custom hostname" });
    expect(within(section).getByRole("textbox", { name: "Custom Demo hostname" })).toBeDisabled();
    expect(within(section).getByRole("button", { name: "Connect" })).toHaveAttribute("title", "Only the owner can set the Demo's hostname");
  });

  it("hides the custom hostname from a guest", async () => {
    me = "per_Rosa";
    replies.set(`${BASE}/design/settings`, settings({ can: { switch: false } }));
    replies.set(`${BASE}/demo`, demo({ custom_hostname: { hostname: "demo.example.com", setup_status: "active" } }));
    await show();
    expect(screen.queryByRole("region", { name: "Custom hostname" })).toBeNull();
    expect(asked).not.toContain(`${BASE}/demo-hostname`);
  });
});
