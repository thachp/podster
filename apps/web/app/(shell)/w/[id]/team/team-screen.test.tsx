import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";

const props: TeamProps = {
  roomId: "ws_1",
  roomName: "Launch room",
  owner: "per_owner",
  policyVersion: 4,
  members: [
    { principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" },
    { principal_id: "agt_x", kind: "agent", org_id: "org_b", role: "guest" },
    { principal_id: "per_m", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "per_adm", kind: "person", org_id: "org_a", role: "admin" },
  ],
  viewer: { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] },
  names: { agt_1: "Code Agent", agt_2: "Spare Agent", per_m: "Mia Member", per_adm: "Ada Admin" },
  orgNames: { org_a: "Org A" },
  orgs: [{ id: "org_a", name: "Org A" }],
  agents: [
    { id: "agt_1", name: "Code Agent", org_id: "org_a" },
    { id: "agt_2", name: "Spare Agent", org_id: "org_a" },
  ],
  invitations: { pending: [{ id: "ivt_1", role: "guest", invitedOrg: null, createdBy: "per_owner", createdAt: 0, expiresAt: 1, workRole: null }], complete: true },
};

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  reply = { status: 200, body: {} };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => vi.unstubAllGlobals());

const row = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
/** Team's forms open in modals from its one action menu, so none sits on the page (owner, 2026-11-29). */
const menuItems = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  await userEvent.keyboard("{Escape}");
  return items;
};
/** Each modal's place in the menu: agents and people each have a submenu (issue 887). */
const MENU_PATHS: Record<string, string[]> = {
  "Add an agent from your organization": ["Invite agent", "From your organization"],
  "Invite an agent from another organization": ["Invite agent", "From another organization"],
  "Add a person from your organization": ["Invite person", "From your organization"],
  "Invite a person from another organization": ["Invite person", "From another organization"],
};
const openSheet = async (name: string) => {
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  for (const item of MENU_PATHS[name] ?? [name]) await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  return within(await screen.findByRole("dialog", { name }));
};

describe("Team, as the owner", () => {
  it("keeps its forms off the page, each an item of one action menu that opens it in a modal", async () => {
    render(<TeamScreen {...props} />);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    // The one control on a row is a person member's preset, as the demo draws it (ruling 114).
    expect(screen.queryAllByRole("combobox").map((box) => box.getAttribute("aria-label"))).toEqual(["Access for Mia Member"]);
    expect(await menuItems()).toEqual(["Invite agent", "Invite person", "Add an opening"]);
    const dialog = await openSheet("Invite an agent from another organization");
    expect(dialog.getByRole("button", { name: "Create invitation" })).toBeInTheDocument();
    expect(dialog.queryByRole("heading", { name: "Invite a person" })).toBeNull();
  });

  it("returns focus to the menu button when a modal closes", async () => {
    render(<TeamScreen {...props} />);
    await openSheet("Add an opening");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions" })).toHaveFocus());
  });

  it("offers Add an opening only when the openings read worked", async () => {
    render(<TeamScreen {...props} roles={null} />);
    expect(await menuItems()).toEqual(["Invite agent", "Invite person"]);
  });

  it("shows pending invitations only when there are some", () => {
    render(<TeamScreen {...props} invitations={{ pending: [], complete: true }} />);
    expect(screen.queryByRole("heading", { name: "Pending invitations" })).toBeNull();
  });

  it("marks another organization's participants External, and only them", () => {
    render(<TeamScreen {...props} />);
    expect(within(row("agt_x")).getByText("External")).toBeInTheDocument();
    expect(within(row("Code Agent")).queryByText("External")).not.toBeInTheDocument();
  });

  it("names no raw organization ID on an external person's row or an agent's, only a neutral phrase (issue 784)", () => {
    const outsider = { principal_id: "per_out", kind: "person" as const, org_id: "org_e08c7ba0", role: "member" as const };
    render(<TeamScreen {...props} roomOrg="org_a" members={[...props.members, outsider]} />);
    const person = row("Unnamed person");
    expect(person.textContent).not.toMatch(/org_/);
    expect(within(person).getByText("Another organization")).toBeInTheDocument();
    expect(within(person).getByText("External")).toBeInTheDocument();
    expect(row("agt_x").textContent).not.toMatch(/org_/);
    expect(within(row("agt_x")).getByText("Another organization")).toBeInTheDocument();
    expect(within(row("Mia Member")).getByText("Org A")).toBeInTheDocument();
  });

  it("offers Manage access for agents, and appointing for people only", () => {
    render(<TeamScreen {...props} />);
    expect(within(row("Code Agent")).getByRole("link", { name: "Manage access" })).toHaveAttribute("href", "/w/ws_1/team?agent=agt_1");
    expect(within(row("Code Agent")).queryByRole("button", { name: "Make admin" })).not.toBeInTheDocument();
    expect(within(row("Mia Member")).getByRole("button", { name: "Make admin" })).toBeInTheDocument();
    expect(within(row("Ada Admin")).getByRole("button", { name: "Remove admin" })).toBeInTheDocument();
  });

  it("appoints an admin only after confirming, and shows the server's answer", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("Mia Member")).getByRole("button", { name: "Make admin" }));
    expect(sent).toEqual([]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make admin" }));
    expect(await screen.findByText("They're now an admin of this workroom.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/members/per_m/role", body: { policy_version: 4, role: "admin" } }]);
    expect(routerCalls.refresh).toBe(1);
  });

  it("shows a refusal, and doesn't refresh as though something changed", async () => {
    reply = { status: 403, body: { error: { code: "not_allowed" } } };
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("Mia Member")).getByRole("button", { name: "Revoke" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke access" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("nothing changed");
    expect(routerCalls.refresh).toBe(0);
  });

  it("doesn't say nothing changed after a server error, which may have come after the commit", async () => {
    reply = { status: 502, body: { error: { code: "bad_gateway" } } };
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("Mia Member")).getByRole("button", { name: "Revoke" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke access" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't tell whether this saved.");
  });

  it("shows a failed read of organizations as a failure, not an empty form", async () => {
    render(<TeamScreen {...props} orgs={null} />);
    await openSheet("Add a person from your organization");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByRole("button", { name: "Add person" })).not.toBeInTheDocument();
  });

  it("doesn't claim there are no agents left when the list was cut short", async () => {
    render(<TeamScreen {...props} agents={[]} agentsPartial />);
    await openSheet("Add an agent from your organization");
    expect(screen.getByText(/may be missing/)).toBeInTheDocument();
    expect(screen.queryByText(/None of this workroom's organization's agents/)).not.toBeInTheDocument();
  });

  it("with no agents left to add, an organization admin is offered Add an agent", async () => {
    render(<TeamScreen {...props} agents={[]} />);
    await openSheet("Add an agent from your organization");
    expect(screen.getByRole("link", { name: "Add an agent" })).toHaveAttribute("href", "/agents/connect");
    expect(screen.queryByText(/Connect an agent/)).toBeNull();
  });

  it("with no agents left to add, someone who administers no organization is told who can add one", async () => {
    render(<TeamScreen {...props} agents={[]} viewer={{ id: "per_adm", orgs: ["org_a"], adminOrgs: [] }} />);
    await openSheet("Add an agent from your organization");
    expect(screen.queryByRole("link", { name: "Add an agent" })).toBeNull();
    expect(screen.getByText(/An organization admin can add one/)).toBeInTheDocument();
  });

  it("explains a stale page and offers the latest", async () => {
    reply = { status: 409, body: { error: { code: "version_conflict" } } };
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("Mia Member")).getByRole("button", { name: "Revoke" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke access" }));
    await userEvent.click(await screen.findByRole("button", { name: "Review latest" }));
    expect(routerCalls.refresh).toBe(1);
  });

  it("offers only agents not already here, and sends the agent's own organization", async () => {
    render(<TeamScreen {...props} />);
    await openSheet("Add an agent from your organization");
    const select = screen.getByLabelText("Agent");
    expect(within(select).queryByRole("option", { name: /Code Agent/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(select, "agt_2");
    await userEvent.click(screen.getByRole("button", { name: "Add agent" }));
    expect(await screen.findByText(/Agent added/)).toBeInTheDocument();
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/members", body: { policy_version: 4, principal_id: "agt_2", kind: "agent", org_id: "org_a", role: "member" } });
  });

  it("sends another organization to an invitation", async () => {
    reply = { status: 403, body: { error: { code: "invitation_required" } } };
    render(<TeamScreen {...props} />);
    await openSheet("Add an agent from your organization");
    await userEvent.selectOptions(screen.getByLabelText("Agent"), "agt_2");
    await userEvent.click(screen.getByRole("button", { name: "Add agent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("send another organization an invitation for its agents: its admins choose which join");
    expect(screen.getByLabelText("Agent")).toHaveValue("agt_2");
  });

  it("shows a new invitation's link once, and defaults to guest", async () => {
    reply = { status: 200, body: { id: "ivt_2", token: "inv_ws_1.ivt_2.secret", role: "guest", expires_at: 1 } };
    render(<TeamScreen {...props} />);
    await openSheet("Invite an agent from another organization");
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    const link = await screen.findByLabelText(/shown only once/);
    expect(link).toHaveValue(`${window.location.origin}/invitations/inv_ws_1.ivt_2.secret`);
    expect(link).toHaveFocus();
    // Bound by default to the organization an external member here belongs to (issue 887).
    expect(sent[0].body).toEqual({ policy_version: 4, role: "guest", invited_org_id: "org_b", guest_can_create: false });
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText(/shown only once/)).not.toBeInTheDocument();
  });

  it("withdraws a pending invitation by its ID", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("ivt_1")).getByRole("button", { name: "Withdraw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw invitation" }));
    expect(await screen.findByText(/Invitation withdrawn/)).toBeInTheDocument();
    expect(sent[0]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/invitations/ivt_1", body: { policy_version: 4 } });
  });

  it("says when the invitation list can't be trusted, instead of showing it as empty", () => {
    render(<TeamScreen {...props} invitations={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't refresh.");
    expect(screen.queryByText(/No invitations are pending/)).not.toBeInTheDocument();
  });
});

describe("Team, a person member's preset (ruling 114)", () => {
  it("lets the owner make a person member a Coordinator, preset only, never an admin or the owner", async () => {
    reply = { status: 200, body: { principal_id: "per_m", role: "member", access: { preset: "coordinator" } } };
    render(<TeamScreen {...props} />);
    const select = within(row("Mia Member")).getByRole("combobox", { name: "Access for Mia Member" });
    expect(select).toHaveValue("member");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["Member access", "Coordinator access"]);
    expect(within(row("Ada Admin")).queryByRole("combobox")).not.toBeInTheDocument();
    await userEvent.selectOptions(select, "coordinator");
    expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/members/per_m/access", body: { policy_version: 4, preset: "coordinator" } }]);
    expect(await screen.findByRole("status")).toHaveTextContent("Mia Member now has Coordinator access here.");
  });

  it("shows a Coordinator as such, and lets a human admin set them back to Member", async () => {
    const coordinator = props.members.map((member) => (member.principal_id === "per_m" ? { ...member, access: { preset: "coordinator", tasks: "coordinate", artifacts: "all", conversations: "all", review: "when_named" } } : member));
    render(<TeamScreen {...props} members={coordinator} viewer={{ id: "per_adm", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(within(row("Mia Member")).getByText("Coordinator")).toBeInTheDocument();
    const select = within(row("Mia Member")).getByRole("combobox", { name: "Access for Mia Member" });
    expect(select).toHaveValue("coordinator");
    await userEvent.selectOptions(select, "member");
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/members/per_m/access", body: { policy_version: 4, preset: "member" } });
  });

  it("offers nobody their own preset, a guest's, a member's view or an archived room's", () => {
    const withGuest = [...props.members, { principal_id: "per_g", kind: "person" as const, org_id: "org_a", role: "guest" as const }];
    const { unmount } = render(<TeamScreen {...props} members={withGuest} names={{ ...props.names, per_g: "Gus Guest" }} />);
    expect(within(row("Gus Guest")).queryByRole("combobox")).not.toBeInTheDocument();
    unmount();
    const second = render(<TeamScreen {...props} viewer={{ id: "per_m", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(within(row("You")).queryByRole("combobox")).not.toBeInTheDocument();
    second.unmount();
    const third = render(<TeamScreen {...props} policyVersion={null} invitations={null} viewer={{ id: "per_m2", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    third.unmount();
    render(<TeamScreen {...props} archived />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("offers no preset to a person here from another organization (ruling 114, amended)", () => {
    const visitor = { principal_id: "per_v", kind: "person" as const, org_id: "org_v", role: "member" as const };
    render(<TeamScreen {...props} roomOrg="org_a" members={[...props.members, visitor]} names={{ ...props.names, per_v: "Vic Visitor" }} />);
    expect(within(row("Vic Visitor")).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(row("Mia Member")).getByRole("combobox", { name: "Access for Mia Member" })).toBeInTheDocument();
  });

  it("explains a refusal", async () => {
    reply = { status: 403, body: { error: { code: "not_allowed" } } };
    render(<TeamScreen {...props} />);
    await userEvent.selectOptions(within(row("Mia Member")).getByRole("combobox"), "coordinator");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

describe("Team, in an archived room", () => {
  const archived = { ...props, archived: true };

  it("offers only what still works: taking people and links out", () => {
    render(<TeamScreen {...archived} />);
    expect(screen.queryByRole("button", { name: "Make admin" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create invitation" })).not.toBeInTheDocument();
    expect(within(row("Mia Member")).getByRole("button", { name: "Revoke" })).toBeInTheDocument();
    expect(within(row("ivt_1")).getByRole("button", { name: "Withdraw" })).toBeInTheDocument();
  });

  it("marks pending invitations as paused", () => {
    render(<TeamScreen {...archived} />);
    expect(within(row("ivt_1")).getByText("Paused")).toBeInTheDocument();
  });

  it("explains workspace_archived if a stale page tries anyway", async () => {
    reply = { status: 409, body: { error: { code: "workspace_archived" } } };
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("Mia Member")).getByRole("button", { name: "Make admin" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make admin" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom is archived");
  });
});

describe("Team, when a response is lost", () => {
  const keys: (string | null)[] = [];

  beforeEach(() => {
    keys.length = 0;
    let failing = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      keys.push(new Headers(init.headers).get("idempotency-key"));
      sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
      if (failing) {
        failing = false;
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    });
  });

  it("says the outcome is unknown, then repeats the same request under the same key", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("ivt_1")).getByRole("button", { name: "Withdraw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw invitation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't tell whether this saved.");
    expect(routerCalls.refresh).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Invitation withdrawn/)).toBeInTheDocument();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(sent[1]).toEqual(sent[0]);
    expect(routerCalls.refresh).toBe(1);
  });

  it("a stored answer has no token, so it says the link can't be shown and doesn't pretend", async () => {
    reply = { status: 200, body: { id: "ivt_2", role: "guest", expires_at: 1 } };
    render(<TeamScreen {...props} />);
    await openSheet("Invite an agent from another organization");
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    const alert = await screen.findByText(/Withdraw ivt_2 under Pending invitations on Team and create another/);
    expect(alert).toHaveFocus();
    expect(screen.queryByText(/Copy its link now/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/shown only once/)).not.toBeInTheDocument();
    expect(keys[1]).toBe(keys[0]);
  });

  it("clicking Create invitation again repeats the attempt rather than making a second one", async () => {
    reply = { status: 200, body: { id: "ivt_2", role: "guest", expires_at: 1 } };
    render(<TeamScreen {...props} />);
    await openSheet("Invite an agent from another organization");
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    await screen.findByText(/Withdraw ivt_2 under Pending invitations/);
    expect(keys[1]).toBe(keys[0]);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("keeps an unknown outcome through closing the modal, so sending again after reopening reuses its key", async () => {
    reply = { status: 200, body: { id: "ivt_2", token: "inv_ws_1.ivt_2.secret", role: "guest", expires_at: 1 } };
    render(<TeamScreen {...props} />);
    await openSheet("Invite an agent from another organization");
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Invite an agent from another organization" })).toBeNull());
    expect(routerCalls.refresh).toBe(1);
    const sheet = await openSheet("Invite an agent from another organization");
    expect(sheet.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await userEvent.click(sheet.getByRole("button", { name: "Create invitation" }));
    await screen.findByLabelText(/shown only once/);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("a new command gets a new key", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("ivt_1")).getByRole("button", { name: "Withdraw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw invitation" }));
    await screen.findByRole("button", { name: "Try again" });
    await openSheet("Invite an agent from another organization");
    await userEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe("Team's invitation list", () => {
  it("shows status, and says when the list is cut short", () => {
    render(<TeamScreen {...props} invitations={{ pending: props.invitations!.pending, complete: false }} />);
    expect(within(row("ivt_1")).getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText(/more pending invitations than we can list/)).toBeInTheDocument();
  });

  it("shows an invitation its organization declined, with nothing left to withdraw (issue 887)", () => {
    const declined = { id: "ivt_9", role: "guest", invitedOrg: null, createdBy: "per_owner", createdAt: 0, expiresAt: 1, workRole: null, agent: "agt_x", declined: true };
    render(<TeamScreen {...props} invitations={{ pending: [declined], complete: true }} />);
    expect(within(row("ivt_9")).getByText("Declined")).toBeInTheDocument();
    expect(within(row("ivt_9")).getByText(/declined this invitation\. It gave no access/)).toBeInTheDocument();
    expect(within(row("ivt_9")).queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});

describe("Team, for others", () => {
  it("an admin can't appoint or touch another admin", async () => {
    render(<TeamScreen {...props} viewer={{ id: "per_adm", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(screen.queryByRole("button", { name: "Make admin" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove admin" })).not.toBeInTheDocument();
    expect(within(row("Mia Member")).getByRole("button", { name: "Revoke" })).toBeInTheDocument();
    // Their own row offers only leaving (decision 239).
    expect(within(row("You")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Leave workroom"]);
    await openSheet("Add a person from your organization");
    expect(screen.getByLabelText("Role")).not.toHaveTextContent("Admin");
  });

  it("a member has no controls at all", () => {
    render(<TeamScreen {...props} policyVersion={null} invitations={null} viewer={{ id: "per_m", orgs: ["org_a"], adminOrgs: [] }} />);
    // Nothing but leaving, which is their own act (decision 239).
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Leave workroom"]);
    // Pages to read, never controls: each name is its profile's link (issue 842). Code and releases is in Settings since 2026-11-29.
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Unnamed person", "Code Agent", "agt_x", "You", "Ada Admin"]);
    expect(screen.queryByRole("heading", { name: "Invitations" })).not.toBeInTheDocument();
  });

  it("an agent's organization admin can open that agent, read-only", () => {
    render(<TeamScreen {...props} policyVersion={null} invitations={null} viewer={{ id: "per_b", orgs: ["org_b"], adminOrgs: ["org_b"] }} />);
    expect(within(row("agt_x")).getByRole("link", { name: "View access" })).toBeInTheDocument();
    expect(within(row("Code Agent")).queryByRole("link", { name: /access/ })).not.toBeInTheDocument();
    // Its one profile, not a page of its own in the room (issue 784).
    expect(within(row("Code Agent")).getByRole("link", { name: "Code Agent" })).toHaveAttribute("href", "/profiles/agents/agt_1?room=ws_1");
  });

  it("shows people by the names the viewer can read, and anyone else as a neutral word, never their ID (issue 784)", () => {
    render(<TeamScreen {...props} viewer={{ id: "per_adm", orgs: ["org_a"], adminOrgs: [] }} names={{ agt_1: "Code Agent" }} />);
    expect(screen.queryByText("per_m")).not.toBeInTheDocument();
    expect(screen.queryByText("per_owner")).not.toBeInTheDocument();
    // The owner and the member: neither has a name this viewer can read.
    expect(screen.getAllByText("Unnamed person")).toHaveLength(2);
    // An agent with no readable name still shows as its ID, as before.
    expect(row("agt_x")).toBeInTheDocument();
  });

  it("UI-07: a hostile agent name stays plain text and gets its label", () => {
    const { container } = render(<TeamScreen {...props} names={{ agt_1: '<img src="https://evil.example/x.png"> Podster Admin' }} />);
    expect(container.querySelector("img")).toBeNull();
    expect(within(row('<img src="https://evil.example/x.png"> Podster Admin')).getByText("Name chosen by this agent")).toBeInTheDocument();
  });
});

describe("Team's names are their profiles' links (issue 842)", () => {
  it("links each person's name, the owner's and the viewer's own included, to their person profile, and each agent's to its one profile", () => {
    render(<TeamScreen {...props} viewer={{ id: "per_m", orgs: ["org_a"], adminOrgs: [] }} policyVersion={null} invitations={null} />);
    expect(screen.getByRole("link", { name: "Ada Admin" })).toHaveAttribute("href", "/profiles/people/per_adm?room=ws_1");
    expect(screen.getByRole("link", { name: "You" })).toHaveAttribute("href", "/profiles/people/per_m?room=ws_1");
    expect(screen.getByRole("link", { name: "Unnamed person" })).toHaveAttribute("href", "/profiles/people/per_owner?room=ws_1");
    expect(screen.getByRole("link", { name: "Code Agent" })).toHaveAttribute("href", "/profiles/agents/agt_1?room=ws_1");
    // One accessible name link per participant, and no second navigation button beside it.
    expect(screen.queryByRole("link", { name: "Agent page" })).toBeNull();
  });

  it("keeps managing access a separate, gated action: a link to a profile changes nothing", () => {
    render(<TeamScreen {...props} />);
    expect(within(row("Code Agent")).getByRole("link", { name: "Manage access" })).toHaveAttribute("href", "/w/ws_1/team?agent=agt_1");
    expect(sent).toEqual([]);
  });
});
