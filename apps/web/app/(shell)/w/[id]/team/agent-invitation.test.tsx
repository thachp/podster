import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";
import { menuEntries, type TeamAction } from "./team-actions";

// Invite agent → From another organization (issue 887, phase 1): the existing organization invitation, bound to an
// organization here through an external member, to one by ID, or to none. Its admins accept and choose the agents.

const props: TeamProps = {
  roomId: "ws_1",
  roomName: "Launch room",
  owner: "per_owner",
  roomOrg: "org_a",
  policyVersion: 4,
  members: [
    { principal_id: "agt_1", kind: "agent", org_id: "org_a", role: "member" },
    { principal_id: "per_sam", kind: "person", org_id: "org_sam", role: "guest", name: "Sam Rivera" },
    { principal_id: "agt_x", kind: "agent", org_id: "org_x", role: "guest" },
  ],
  viewer: { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] },
  names: { agt_1: "Code Agent", per_sam: "Sam Rivera" },
  orgNames: { org_a: "Org A" },
  orgs: [{ id: "org_a", name: "Org A" }],
  agents: [{ id: "agt_1", name: "Code Agent", org_id: "org_a" }],
  invitations: { pending: [{ id: "ivt_1", role: "guest", invitedOrg: "org_sam", createdBy: "per_owner", createdAt: 0, expiresAt: 1, workRole: null }], complete: true },
};

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  reply = { status: 200, body: { id: "ivt_2", token: "inv_ws_1.ivt_2.secret", role: "guest", expires_at: 1 } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => vi.unstubAllGlobals());

const openInviteAgent = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Invite agent" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "From another organization" }));
  return within(await screen.findByRole("dialog", { name: "Invite an agent from another organization" }));
};

describe("Invite agent → From another organization", () => {
  it("offers the organizations here through external members, named without listing anyone's agents", async () => {
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    const options = within(dialog.getByLabelText("Organization")).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Organization of Sam Rivera", "Another organization 1", "Another organization, by its ID", "Any organization whose admin holds the link"]);
    // An organization with members here is never shown by its raw ID (issue 784).
    expect(options.join(" ")).not.toMatch(/org_/);
    expect(dialog.queryByText(/Code Agent/)).toBeNull();
    expect(dialog.getByText(/Only one of its admins can accept it, and they choose which of its agents join/)).toBeInTheDocument();
    expect(dialog.getByText(/An agent's owner who isn't an admin can't/)).toBeInTheDocument();
  });

  it("binds the invitation to an external member's organization and an opening, and shows the link once", async () => {
    render(<TeamScreen {...props} roles={{ roles: [{ id: "rol_qa", title: "QA", responsibilities: "Tests", capacity: 1, preset: "guest", is_lead: false, version: 1, created_by: "per_owner", mine: null }], external: false }} />);
    const dialog = await openInviteAgent();
    await userEvent.selectOptions(dialog.getByLabelText("Role for agents who join"), "member");
    await userEvent.selectOptions(dialog.getByLabelText(/Role opening/), "rol_qa");
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/invitations", body: { policy_version: 4, role: "member", invited_org_id: "org_sam", work_role_id: "rol_qa" } });
    expect(await screen.findByText(/send it to an admin of that organization/)).toBeInTheDocument();
    expect(await screen.findByLabelText(/shown only once/)).toHaveValue(`${window.location.origin}/invitations/inv_ws_1.ivt_2.secret`);
  });

  it("takes an organization by its ID, and waits for one before sending", async () => {
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    await userEvent.selectOptions(dialog.getByLabelText("Organization"), "Another organization, by its ID");
    const create = dialog.getByRole("button", { name: "Create invitation" });
    expect(create).toBeDisabled();
    await userEvent.type(dialog.getByLabelText("Organization ID"), " org_new ");
    await userEvent.click(create);
    expect(sent[0]?.body).toEqual({ policy_version: 4, role: "guest", invited_org_id: "org_new", guest_can_create: false });
  });

  it("names no organization when asked, and says any admin holding it can accept", async () => {
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    await userEvent.selectOptions(dialog.getByLabelText("Organization"), "Any organization whose admin holds the link");
    expect(dialog.getByText(/an admin of any organization holding the link can accept it/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    expect(sent[0]?.body).toEqual({ policy_version: 4, role: "guest", guest_can_create: false });
  });

  // Phase 2 (issue 887): one agent, named by an ID the inviter already knows.
  it("binds the link to one agent by its ID, listing nobody's agents, and clears the ID for the next link", async () => {
    reply = { status: 200, body: { id: "ivt_2", token: "inv_ws_1.ivt_2.secret", role: "guest", expires_at: 1, invitee_kind: "agent", agent_id: "agt_ext" } };
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    const field = dialog.getByLabelText("A specific agent (optional)");
    expect(field).toHaveValue("");
    expect(dialog.getByText(/Podster doesn't list other organizations' agents/)).toBeInTheDocument();
    await userEvent.type(field, " agt_ext ");
    expect(dialog.getByText(/Only an admin of this agent's organization can accept, and only for this agent/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    expect(sent[0]?.body).toEqual({ policy_version: 4, role: "guest", invited_org_id: "org_sam", invitee: { kind: "agent", agent_id: "agt_ext" }, guest_can_create: false });
    expect(await screen.findByText(/Invitation created for that agent/)).toBeInTheDocument();
    expect(dialog.getByLabelText("A specific agent (optional)")).toHaveValue("");
  });

  it("with an agent and no organization, says the agent's own organization's admin accepts", async () => {
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    await userEvent.selectOptions(dialog.getByLabelText("Organization"), "Any organization whose admin holds the link");
    await userEvent.type(dialog.getByLabelText("A specific agent (optional)"), "agt_ext");
    expect(dialog.getByText(/an admin of that agent's own organization can accept it/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    expect(sent[0]?.body).toEqual({ policy_version: 4, role: "guest", invitee: { kind: "agent", agent_id: "agt_ext" }, guest_can_create: false });
  });

  it("shows a pending invitation bound to an agent by that agent, to those who manage access", () => {
    render(<TeamScreen {...props} invitations={{ pending: [{ id: "ivt_9", role: "guest", invitedOrg: null, createdBy: "per_owner", createdAt: 0, expiresAt: 1, workRole: null, agent: "agt_ext" }], complete: true }} />);
    expect(screen.getByText(/Only the agent agt_ext ·/)).toBeInTheDocument();
  });

  it("with nobody here from another organization, starts at by ID", async () => {
    render(<TeamScreen {...props} members={[props.members[0]!]} />);
    const dialog = await openInviteAgent();
    expect(dialog.getByLabelText("Organization")).toHaveValue("by-id");
    expect(dialog.getByLabelText("Organization ID")).toBeInTheDocument();
  });

  it("leaves pending invitations as they were: an invited organization by its name or the ID its manager chose", () => {
    render(<TeamScreen {...props} />);
    expect(screen.getByText(/Only org_sam/)).toBeInTheDocument();
  });

  it("when the answer is lost, retries under the same key and says the link can't be shown, focusing that", async () => {
    const keys: (string | null)[] = [];
    let failing = true;
    reply = { status: 200, body: { id: "ivt_2", role: "guest", expires_at: 1 } };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      keys.push(new Headers(init.headers).get("idempotency-key"));
      sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
      if (failing) {
        failing = false;
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    });
    render(<TeamScreen {...props} />);
    const dialog = await openInviteAgent();
    await userEvent.click(dialog.getByRole("button", { name: "Create invitation" }));
    await userEvent.click(await dialog.findByRole("button", { name: "Try again" }));
    const lost = await dialog.findByText(/Withdraw ivt_2 under Pending invitations on Team and create another/);
    expect(lost).toHaveFocus();
    expect(dialog.queryByLabelText(/shown only once/)).toBeNull();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("isn't offered to someone who can't manage access", () => {
    render(<TeamScreen {...props} policyVersion={null} invitations={null} viewer={{ id: "per_sam", orgs: ["org_sam"], adminOrgs: ["org_sam"] }} />);
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
  });
});

describe("Team's menu entries", () => {
  const action = (id: string, group?: string) => ({ id, label: id, group, title: id }) as unknown as TeamAction;

  it("keeps the callers' order, gathering each group where its first item is", () => {
    const entries = menuEntries([action("a", "Invite agent"), action("b", "Invite person"), action("c", "Invite agent"), action("d")]);
    expect(entries.map((entry) => ("items" in entry ? `${entry.group}: ${entry.items.map((item) => item.id).join(",")}` : entry.id))).toEqual(["Invite agent: a,c", "Invite person: b", "d"]);
  });
});
