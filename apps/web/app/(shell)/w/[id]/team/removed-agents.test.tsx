import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";
import { removedAgentsOf, removedStateOf } from "./removed-model";

const AT = Date.UTC(2026, 11, 21, 15, 30);

/** The room read's `removed`, as the API sends it to the owner and human admins: IDs, times and the reason, no actor. */
const removedRead = [
  { principal_id: "agt_coder", kind: "agent", org_id: "org_r", revoked_at: AT, revocation_reason: "room_removed" },
  { principal_id: "per_gone", kind: "person", org_id: "org_a", revoked_at: AT, revocation_reason: "room_removed" },
  { principal_id: "agt_docs", kind: "agent", org_id: "org_r", revoked_at: AT, revocation_reason: "removal_cleared" },
  { principal_id: "agt_lint", kind: "agent", org_id: "org_p", revoked_at: AT, revocation_reason: "owner_withdrawn" },
];

const props: TeamProps = {
  roomId: "ws_1",
  roomName: "Customer order tracker",
  owner: "per_owner",
  policyVersion: 4,
  members: [],
  viewer: { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] },
  names: { agt_coder: "Coding Agent", agt_docs: "Docs Agent", agt_lint: "Lint Agent" },
  orgNames: { org_a: "Org A", org_r: "Rivera Labs", org_p: "Park Tools" },
  orgs: [{ id: "org_a", name: "Org A" }],
  agents: [],
  invitations: { pending: [], complete: true },
  removed: removedAgentsOf({ removed: removedRead }),
};

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  reply = { status: 200, body: { principal_id: "agt_coder", status: "removal_cleared" } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => vi.unstubAllGlobals());

const row = (id: string) => document.querySelector(`[data-removed-row="${id}"]`) as HTMLElement;
const letBack = async () => {
  await userEvent.click(within(row("agt_coder")).getByRole("button", { name: "Let it back" }));
  await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Let it back" }));
};

describe("Team › Removed", () => {
  it("lists agents only, under the demo's heading, newest first as the read sends them", () => {
    render(<TeamScreen {...props} />);
    expect(screen.getByRole("heading", { name: "Removed · only you and human admins see this" })).toBeInTheDocument();
    expect([...document.querySelectorAll("[data-removed-row]")].map((el) => el.getAttribute("data-removed-row"))).toEqual(["agt_coder", "agt_docs", "agt_lint"]);
    expect(within(row("agt_coder")).getByText("An agent from Rivera Labs. Removed · Dec 21, 3:30 PM UTC. No invitation can bring it back until you let it back.")).toBeInTheDocument();
  });

  it("gives the control to room removals only, and none to a withdrawal by the agent's own organization", () => {
    render(<TeamScreen {...props} />);
    expect(within(row("agt_coder")).getByRole("button", { name: "Let it back" })).toBeInTheDocument();
    expect(within(row("agt_docs")).queryByRole("button", { name: "Let it back" })).toBeNull();
    expect(within(row("agt_lint")).queryAllByRole("button")).toEqual([]);
    expect(within(row("agt_lint")).getByText(/There's nothing here for you to clear\.$/)).toHaveTextContent("Its organization, Park Tools, took it out");
  });

  it("shows nothing when the read has no `removed`, as it hasn't for anyone who doesn't manage access", () => {
    render(<TeamScreen {...props} removed={null} />);
    expect(screen.queryByRole("heading", { name: /^Removed/ })).toBeNull();
  });

  it("shows nothing without the read's word that the viewer manages the room, even given a list", () => {
    render(<TeamScreen {...props} policyVersion={null} viewer={{ id: "per_m", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(screen.queryByRole("heading", { name: /^Removed/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Let it back" })).toBeNull();
  });

  it("says an ended public claim and an unknown reason neutrally, with no control", () => {
    const removed = removedAgentsOf({ removed: [
      { principal_id: "agt_pub", kind: "agent", org_id: "org_r", revoked_at: AT, revocation_reason: "public_claims_ended" },
      { principal_id: "agt_new", kind: "agent", org_id: "org_r", revoked_at: AT, revocation_reason: "something_new" },
    ] });
    render(<TeamScreen {...props} removed={removed} />);
    expect(within(row("agt_pub")).getByText("This workroom ended its public claim · Dec 21, 3:30 PM UTC. It wasn't removed, so there's nothing here for you to clear.")).toBeInTheDocument();
    expect(within(row("agt_new")).getByText("It's no longer in this workroom · Dec 21, 3:30 PM UTC. There's nothing here for you to clear.")).toBeInTheDocument();
    expect(within(row("agt_pub")).queryAllByRole("button")).toEqual([]);
    expect(within(row("agt_new")).queryAllByRole("button")).toEqual([]);
  });

  it("says 'its organization' on the button when no read names the organization", () => {
    const removed = removedAgentsOf({ removed: [{ principal_id: "agt_far", kind: "agent", org_id: "org_far", revoked_at: AT, revocation_reason: "removal_cleared" }] });
    render(<TeamScreen {...props} removed={removed} />);
    expect(within(row("agt_far")).getByRole("button", { name: "Invite its organization" })).toBeInTheDocument();
  });

  it("names the owner, not 'you', in a human admin's heading", () => {
    render(<TeamScreen {...props} viewer={{ id: "per_adm", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(screen.getByRole("heading", { name: "Removed · only the owner and human admins see this" })).toBeInTheDocument();
  });

  it("asks first, saying the agent doesn't rejoin by itself, then clears the removal with the room's policy version", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(within(row("agt_coder")).getByRole("button", { name: "Let it back" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByRole("heading", { name: "Let Coding Agent back?" })).toBeInTheDocument();
    expect(dialog.getByText("This clears your removal. It doesn't rejoin by itself: Rivera Labs needs an invitation, and an admin there accepts it with Coding Agent.")).toBeInTheDocument();
    expect(sent).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Let it back" }));
    expect(await screen.findByText("Removal cleared. Invite Rivera Labs to bring Coding Agent back.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/members/agt_coder/clear-removal", body: { policy_version: 4 } }]);
    expect(routerCalls.refresh).toBe(1);
  });

  it("shows a cleared row as the read says, and invites only the agent's own organization, with no other choice", async () => {
    const openings = { roles: [{ id: "rol_qa", title: "QA", responsibilities: "Tests", capacity: 1, preset: "guest", is_lead: false, version: 1, created_by: "per_owner", mine: null }], external: false };
    render(<TeamScreen {...props} roles={openings} />);
    expect(within(row("agt_docs")).getByText("Let back. Rivera Labs can bring it back by accepting an invitation and choosing it.")).toBeInTheDocument();
    await userEvent.click(within(row("agt_docs")).getByRole("button", { name: "Invite Rivera Labs" }));
    const panel = within(row("agt_docs"));
    // The demo offers only that organization here: no organization choice, no any-organization link, no agent ID, no opening.
    expect(panel.queryByRole("combobox", { name: "Organization" })).toBeNull();
    expect(panel.queryByText(/Any organization whose admin holds the link/)).toBeNull();
    expect(panel.queryByText(/by its ID/)).toBeNull();
    expect(panel.queryByLabelText(/A specific agent/)).toBeNull();
    expect(panel.queryByLabelText(/Role opening/)).toBeNull();
    expect(panel.getByText("Rivera Labs", { selector: "span" })).toBeInTheDocument();
    // What stays: the role, the guests' create switch and the expiry note.
    expect(panel.getByLabelText("Role for agents who join")).toBeInTheDocument();
    expect(panel.getByLabelText("Let these guests create tasks")).toBeInTheDocument();
    expect(panel.getByText(/It expires after 7 days/)).toBeInTheDocument();
    await userEvent.selectOptions(panel.getByLabelText("Role for agents who join"), "member");
    reply = { status: 200, body: { id: "ivt_9", token: "tok_9", role: "member", expires_at: AT } };
    await userEvent.click(panel.getByRole("button", { name: "Create invitation" }));
    expect(await panel.findByLabelText(/Invitation link/)).toHaveValue(`${window.location.origin}/invitations/tok_9`);
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/invitations", body: { policy_version: 4, role: "member", invited_org_id: "org_r" } }]);
    // Done goes back to the "Let back" line.
    await userEvent.click(panel.getByRole("button", { name: "Done" }));
    expect(panel.queryByRole("button", { name: "Create invitation" })).toBeNull();
    expect(panel.getByText(/^Let back\. Rivera Labs can bring it back/).closest("[tabindex]")).toHaveFocus();
    expect(panel.getByRole("button", { name: "Invite Rivera Labs" })).toBeInTheDocument();
  });

  it("leaves the ordinary Invite agent form as it was, with every organization choice, the agent ID and openings", async () => {
    const openings = { roles: [{ id: "rol_qa", title: "QA", responsibilities: "Tests", capacity: 1, preset: "guest", is_lead: false, version: 1, created_by: "per_owner", mine: null }], external: false };
    render(<TeamScreen {...props} roles={openings} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Invite agent" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "From another organization" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Invite an agent from another organization" }));
    expect(within(dialog.getByLabelText("Organization")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Another organization, by its ID", "Any organization whose admin holds the link"]);
    expect(dialog.getByLabelText(/A specific agent/)).toBeInTheDocument();
    expect(dialog.getByLabelText(/Role opening/)).toBeInTheDocument();
  });

  it.each([
    ["invalid_argument", 400, "There's no removal to clear for this agent now. Someone may have let it back already, or it may have left another way. Refresh to see where it stands. Nothing changed."],
    ["not_allowed", 403, "Only the workroom's owner and human admins can let a removed agent back. Nothing changed."],
  ])("says a %s refusal plainly, and doesn't refresh as though something changed", async (code, status, text) => {
    reply = { status, body: { error: { code } } };
    render(<TeamScreen {...props} />);
    await letBack();
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(routerCalls.refresh).toBe(0);
  });

  it("doesn't offer clearing in an archived room", () => {
    render(<TeamScreen {...props} archived />);
    expect(screen.queryByRole("button", { name: "Let it back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite Rivera Labs" })).toBeNull();
  });

  it("closes an open invite panel when the room is archived", async () => {
    const { rerender } = render(<TeamScreen {...props} />);
    await userEvent.click(within(row("agt_docs")).getByRole("button", { name: "Invite Rivera Labs" }));
    expect(within(row("agt_docs")).getByRole("button", { name: "Create invitation" })).toBeInTheDocument();
    rerender(<TeamScreen {...props} archived />);
    expect(within(row("agt_docs")).queryByRole("button", { name: "Create invitation" })).toBeNull();
  });
});

describe("the removed read", () => {
  it("is null without a `removed` list, drops people and malformed rows, and keeps the API's order", () => {
    expect(removedAgentsOf({})).toBeNull();
    expect(removedAgentsOf({ removed: [{ principal_id: 1 }, ...removedRead] })?.map((agent) => [agent.id, agent.state])).toEqual([
      ["agt_coder", "removed"],
      ["agt_docs", "cleared"],
      ["agt_lint", "withdrawn"],
    ]);
  });

  it("gives the control's state only to a room removal", () => {
    expect(removedStateOf("room_removed")).toBe("removed");
    expect(removedStateOf("removal_cleared")).toBe("cleared");
    expect(removedStateOf("global_disconnect")).toBe("disconnected");
    expect(removedStateOf("left")).toBe("left");
    expect(removedStateOf("public_claims_ended")).toBe("claim_ended");
    expect(removedStateOf(null)).toBe("other");
    expect(removedStateOf("something_new")).toBe("other");
  });
});
