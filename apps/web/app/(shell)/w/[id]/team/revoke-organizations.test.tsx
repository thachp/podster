import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { TeamScreen, type TeamProps } from "./team-screen";
import type { Member } from "./model";
import { explainRevokeOrganizationRefusal, keepRevokedLabels, orgRevocationsOf, removedOrgIdsOf, revokedInvitationState, revokedLine, revokeLabel, roomOrganizationsOf } from "./organizations-model";

const AT = Date.UTC(2026, 11, 21, 15, 30);

/** The room read as the API sends it to the owner and human admins: current rows with organizations and roles, and who left. */
const members: Member[] = [
  { principal_id: "agt_planner", kind: "agent", org_id: "org_r", role: "member" },
  { principal_id: "per_lee", kind: "person", org_id: "org_r", role: "member" },
  { principal_id: "agt_coder", kind: "agent", org_id: "org_r", role: "member" },
  { principal_id: "agt_review", kind: "agent", org_id: "org_p", role: "member" },
  { principal_id: "per_mine", kind: "person", org_id: "org_a", role: "member" },
];
const removedRead = [
  { principal_id: "agt_test", kind: "agent", org_id: "org_o", revoked_at: AT, revocation_reason: "public_claims_ended" },
  { principal_id: "agt_lint", kind: "agent", org_id: "org_p", revoked_at: AT, revocation_reason: "owner_withdrawn" },
  { principal_id: "agt_far", kind: "agent", org_id: "org_far", revoked_at: AT, revocation_reason: "left" },
];
const viewer = { id: "per_owner", orgs: ["org_a"], adminOrgs: ["org_a"] };
const names = { per_owner: "Elena Lopez", per_lee: "Lee Chen", per_mine: "Marco Diaz", agt_planner: "Planner", agt_coder: "Coding Agent", agt_review: "Review Agent" };
const orgNames = { org_a: "Bakery on Elm", org_r: "Rivera Labs", org_p: "Park Tools", org_o: "Oak Studio" };
const organizations = (list: Member[] = members) => roomOrganizationsOf(list, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names);

const props: TeamProps = {
  roomId: "ws_1",
  roomName: "Customer order tracker",
  owner: "per_owner",
  roomOrg: "org_a",
  policyVersion: 4,
  members,
  viewer,
  names,
  orgNames,
  orgs: [{ id: "org_a", name: "Bakery on Elm" }],
  agents: [],
  invitations: { pending: [], complete: true },
  organizations: organizations(),
};
const admin = { id: "per_dana", orgs: ["org_a"], adminOrgs: [] };

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };

beforeEach(() => {
  setUrl("/w/ws_1/team");
  sent.length = 0;
  reply = { status: 200, body: { org_id: "org_r", revoked: ["agt_coder", "agt_planner", "per_lee"] } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = (id: string) => document.querySelector(`[data-organization-row="${id}"]`) as HTMLElement;
const revoke = (id: string) => within(row(id)).queryByRole("button", { name: "Revoke organization" });
const confirmRevoke = async (id: string, name: string) => {
  await userEvent.click(revoke(id)!);
  await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: `Revoke ${name}` }));
};

describe("Team › Organizations", () => {
  it("lists the room's own organization without a control, then every other one the read shows, with who is here", () => {
    render(<TeamScreen {...props} />);
    expect(screen.getByRole("heading", { name: "Organizations · only you and human admins see this" })).toBeInTheDocument();
    expect([...document.querySelectorAll("[data-organization-row]")].map((el) => el.getAttribute("data-organization-row"))).toEqual(["own", "org_r", "org_p", "org_o", "org_far"]);
    expect(row("own")).toHaveTextContent("Bakery on Elm · Owns this workroom");
    expect(within(row("own")).getByText("This workroom belongs to it, so it can't be revoked.")).toBeInTheDocument();
    expect(within(row("own")).queryAllByRole("button")).toEqual([]);
    // People first, then agents, as the demo names them.
    expect(within(row("org_r")).getByText("Lee Chen, Planner and Coding Agent are here.")).toBeInTheDocument();
    expect(within(row("org_p")).getByText("Review Agent is here.")).toBeInTheDocument();
    expect(within(row("org_o")).getByText("No one from Oak Studio is here now.")).toBeInTheDocument();
    // An organization nobody names never shows its ID.
    expect(row("org_far")).toHaveTextContent("Another organization 1");
    expect(row("org_far")).not.toHaveTextContent("org_far");
    for (const id of ["org_r", "org_p", "org_o", "org_far"]) expect(revoke(id)).toBeEnabled();
  });

  it("shows nothing to someone the read doesn't say manages access, or when it doesn't name the room's organization", () => {
    const { unmount } = render(<TeamScreen {...props} policyVersion={null} viewer={{ id: "per_mine", orgs: ["org_a"], adminOrgs: [] }} />);
    expect(screen.queryByRole("heading", { name: /^Organizations/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke organization" })).toBeNull();
    unmount();
    render(<TeamScreen {...props} organizations={null} />);
    expect(screen.queryByRole("heading", { name: /^Organizations/ })).toBeNull();
    expect(roomOrganizationsOf(members, [], null, viewer, orgNames, names)).toBeNull();
  });

  it("gives a human admin no button where someone from the organization is an admin here, and names the owner", () => {
    const withAdmin = members.map((member) => (member.principal_id === "per_lee" ? { ...member, role: "admin" as const } : member));
    render(<TeamScreen {...props} viewer={admin} members={withAdmin} organizations={organizations(withAdmin)} />);
    expect(screen.getByRole("heading", { name: "Organizations · only the owner and human admins see this" })).toBeInTheDocument();
    expect(revoke("org_r")).toBeNull();
    expect(within(row("org_r")).getByText("Lee Chen, Planner and Coding Agent are here. Someone from it is an admin here, so only Elena Lopez, the owner, can revoke it.")).toBeInTheDocument();
    expect(revoke("org_p")).toBeEnabled();
  });

  it("offers the owner the button where the organization has an admin here", () => {
    const withAdmin = members.map((member) => (member.principal_id === "per_lee" ? { ...member, role: "admin" as const } : member));
    render(<TeamScreen {...props} members={withAdmin} organizations={organizations(withAdmin)} />);
    expect(revoke("org_r")).toBeEnabled();
    expect(row("org_r")).not.toHaveTextContent("only Elena Lopez");
  });

  it("offers the button in an archived workroom too, as the API allows, and revokes there", async () => {
    render(<TeamScreen {...props} archived />);
    expect(revoke("org_r")).toBeEnabled();
    expect(within(row("org_r")).getByText("Lee Chen, Planner and Coding Agent are here.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Unarchive the workroom to revoke/);
    await confirmRevoke("org_r", "Rivera Labs");
    expect(await screen.findByText("Rivera Labs revoked. Lee Chen, Planner and Coding Agent left.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "DELETE", url: "/api/v1/workspaces/ws_1/organizations/org_r", body: { policy_version: 4 } }]);
    expect(routerCalls.refresh).toBe(1);
  });

  it("says Invited only while someone from the organization is here", () => {
    render(<TeamScreen {...props} />);
    expect(row("org_r")).toHaveTextContent("Rivera Labs · Invited");
    expect(row("org_p")).toHaveTextContent("Park Tools · Invited");
    // Known only from who left, as a revoked one is after the re-read: not in the room, so no "Invited".
    expect(row("org_o")).not.toHaveTextContent("Invited");
    expect(row("org_far")).not.toHaveTextContent("Invited");
  });

  it("asks first with the demo's words, then revokes with the room's policy version and reads the room again", async () => {
    render(<TeamScreen {...props} />);
    await userEvent.click(revoke("org_r")!);
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByRole("heading", { name: "Revoke Rivera Labs?" })).toBeInTheDocument();
    for (const line of [
      "Lee Chen, Planner and Coding Agent leave Customer order tracker now. Tasks they're working on go back to Planned, and work they handed in can still be reviewed. History stays.",
      "Every agent Rivera Labs has had here, including any that already left, needs Let it back before it can return. Rivera Labs saying yes isn't enough.",
      "Invitations already sent to Rivera Labs stop working. Only a new invitation lets new agents in.",
      "Admins of Rivera Labs can no longer see what its agents do here. Any of them who have been in this workroom themselves never get it, even if Rivera Labs returns.",
    ])
      expect(dialog.getByText(line)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Revoke Rivera Labs" }));
    // Who left is the API's own list, in the row's order.
    expect(await screen.findByText("Rivera Labs revoked. Lee Chen, Planner and Coding Agent left.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "DELETE", url: "/api/v1/workspaces/ws_1/organizations/org_r", body: { policy_version: 4 } }]);
    // Nothing is patched here: the room is read again, so its rows, Removed and their times come from the server.
    expect(routerCalls.refresh).toBe(1);
    expect(within(row("org_r")).getByText("Lee Chen, Planner and Coding Agent are here.")).toBeInTheDocument();
  });

  it("names who left from the API's answer, not from what the page read before", async () => {
    // Coding Agent left on its own after the page was read, and someone the page hadn't seen yet was revoked too.
    reply = { status: 200, body: { org_id: "org_r", revoked: ["agt_new", "per_lee", "agt_planner"] } };
    render(<TeamScreen {...props} names={{ ...names, agt_new: "Docs Agent" }} />);
    await confirmRevoke("org_r", "Rivera Labs");
    expect(await screen.findByText("Rivera Labs revoked. Lee Chen, Planner and Docs Agent left.")).toBeInTheDocument();
  });

  it("says when no one from the organization is here, and a revoke that removed nobody", async () => {
    reply = { status: 200, body: { org_id: "org_o", revoked: [] } };
    render(<TeamScreen {...props} />);
    await userEvent.click(revoke("org_o")!);
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText("No one from Oak Studio is in Customer order tracker now.")).toBeInTheDocument();
    expect(dialog.queryByText(/leaves? Customer order tracker/)).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Revoke Oak Studio" }));
    expect(await screen.findByText("Oak Studio revoked.")).toBeInTheDocument();
  });

  it.each([
    ["not_allowed", 403, admin, "Only the owner can revoke an organization that has an admin here. Nothing changed."],
    ["not_allowed", 403, props.viewer, "Only the workroom's owner and human admins can revoke an organization. Nothing changed."],
    ["invalid_argument", 400, props.viewer, "This workroom belongs to it, so it can't be revoked. Nothing changed."],
  ])("says a refused %s (%i) plainly, changes nothing on the page and reads the room again", async (code, status, who, text) => {
    reply = { status, body: { error: { code } } };
    render(<TeamScreen {...props} viewer={who} />);
    await confirmRevoke("org_p", "Park Tools");
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByText(/Park Tools revoked/)).toBeNull();
    expect(routerCalls.refresh).toBe(1);
  });

  it("reads the room again on a version conflict, and doesn't say it revoked", async () => {
    reply = { status: 409, body: { error: { code: "version_conflict" } } };
    render(<TeamScreen {...props} />);
    await confirmRevoke("org_p", "Park Tools");
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom changed while you were working. Your change isn't saved.");
    expect(screen.queryByText(/Park Tools revoked/)).toBeNull();
    expect(routerCalls.refresh).toBe(1);
  });

  it("reads the room's revocations: IDs and times only, the first row for an organization, nothing for a read without them", () => {
    expect(orgRevocationsOf({})).toEqual({});
    expect(orgRevocationsOf({ org_revocations: "no" })).toEqual({});
    expect(orgRevocationsOf({ org_revocations: [{ org_id: "org_o", revoked_at: AT }, { org_id: "org_o", revoked_at: 1 }, { org_id: 4, revoked_at: AT }, { org_id: "org_x" }, null] })).toEqual({ org_o: AT });
  });

  it("marks an organization revoked only while no one from it is here, and lists one known only from its revocation", () => {
    const list = roomOrganizationsOf(members, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names, { org_o: AT, org_r: AT - 1, org_gone: AT - 2, org_a: AT })!;
    const at = Object.fromEntries(list.map((org) => [org.id, org.revokedAt]));
    // Rivera Labs has people here again, so a new invitation let it back; the room's own organization is never listed.
    expect(at).toEqual({ org_r: null, org_p: null, org_o: AT, org_far: null, org_gone: AT - 2 });
    expect(list.find((org) => org.id === "org_gone")!.label).toBe("Another organization 2");
  });

  it("says Revoked with the room's time and offers no button for a revoked organization, as the demo does", () => {
    render(<TeamScreen {...props} organizations={roomOrganizationsOf(members, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names, { org_o: AT })} />);
    expect(row("org_o")).toHaveTextContent("Oak Studio · Revoked");
    expect(row("org_o")).not.toHaveTextContent("Invited");
    expect(within(row("org_o")).getByText("Revoked · Dec 21, 3:30 PM UTC. Its agents are under Removed: each needs Let it back before it can return. Only a new invitation lets new agents in.")).toBeInTheDocument();
    expect(revokedLine(AT)).toBe("Revoked · Dec 21, 3:30 PM UTC. Its agents are under Removed: each needs Let it back before it can return. Only a new invitation lets new agents in.");
    expect(revoke("org_o")).toBeNull();
    // Others keep theirs.
    expect(row("org_far")).not.toHaveTextContent("Revoked");
    for (const id of ["org_r", "org_p", "org_far"]) expect(revoke(id)).toBeEnabled();
  });

  it("names a revoked organization neutrally, never after the people who just left, and keeps that name in the row and the notice", async () => {
    // Kim Park's organization has no name the viewer can read, so it's named after her while she's here.
    const before: Member[] = [...members, { principal_id: "per_kim", kind: "person", org_id: "org_k", role: "member" }];
    const withKim = { ...names, per_kim: "Kim Park" };
    reply = { status: 200, body: { org_id: "org_k", revoked: ["per_kim"] } };
    const { rerender } = render(<TeamScreen {...props} members={before} names={withKim} organizations={roomOrganizationsOf(before, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, withKim)} />);
    expect(row("org_k")).toHaveTextContent("Organization of Kim Park · Invited");
    expect(row("org_far")).toHaveTextContent("Another organization 1");
    await confirmRevoke("org_k", "Organization of Kim Park");
    // The next neutral name no row holds, not "Organization of Kim Park": she has left.
    expect(await screen.findByText("Another organization 2 revoked. Kim Park left.")).toBeInTheDocument();
    expect(screen.queryByText(/Organization of Kim Park revoked/)).toBeNull();
    // The re-read: her row is the newest in `removed`, so the read alone would number her organization 1 and org_far 2.
    const after = roomOrganizationsOf(members, removedOrgIdsOf({ removed: [{ principal_id: "per_kim", kind: "person", org_id: "org_k", revoked_at: AT, revocation_reason: "room_removed" }, ...removedRead] }), "org_a", viewer, orgNames, names, { org_k: AT })!;
    expect(after.filter((org) => ["org_k", "org_far"].includes(org.id)).map((org) => [org.id, org.label])).toEqual([
      ["org_k", "Another organization 1"],
      ["org_far", "Another organization 2"],
    ]);
    rerender(<TeamScreen {...props} organizations={after} />);
    expect(row("org_k")).toHaveTextContent("Another organization 2 · Revoked");
    expect(row("org_far")).toHaveTextContent("Another organization 1");
    expect(screen.getByText("Another organization 2 revoked. Kim Park left.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Organization of Kim Park");
    expect(row("org_k")).not.toHaveTextContent("org_k");
  });

  it("keeps a name the viewer's own organizations give through a revoke", () => {
    const list = organizations()!;
    expect(revokeLabel(list.find((org) => org.id === "org_r")!, list)).toBe("Rivera Labs");
    expect(revokeLabel({ label: "Organization of Kim Park" }, list)).toBe("Another organization 2");
    expect(revokeLabel({ label: "Organization of Kim Park" }, [])).toBe("Another organization 1");
  });

  it("says Invited again and keeps the button while a new invitation names a revoked organization", async () => {
    const pending = (createdAt: number, extra: object = {}) => ({ id: `inv_${createdAt}`, role: "guest", invitedOrg: "org_o", createdBy: "per_owner", createdAt, expiresAt: AT + 1e9, workRole: null, ...extra });
    const revokedRows = roomOrganizationsOf(members, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names, { org_o: AT });
    // The page's clock, pinned so the invitation above stays unexpired whatever day the suite runs.
    vi.spyOn(Date, "now").mockReturnValue(AT + 2);
    reply = { status: 200, body: { org_id: "org_o", revoked: [] } };
    const { rerender } = render(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: [pending(AT + 1)], complete: true }} />);
    expect(row("org_o")).toHaveTextContent("Oak Studio · Revoked");
    expect(within(row("org_o")).getByText("Revoked · Dec 21, 3:30 PM UTC · Invited again. Its agents are under Removed: each needs Let it back before it can return. Only a new invitation lets new agents in.")).toBeInTheDocument();
    expect(revoke("org_o")).toBeEnabled();
    // Revoking again withdraws that invitation, as the confirm says.
    await userEvent.click(revoke("org_o")!);
    expect(within(await screen.findByRole("alertdialog")).getByText("Invitations already sent to Oak Studio stop working. Only a new invitation lets new agents in.")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Revoke Oak Studio" }));
    expect(await screen.findByText("Oak Studio revoked.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "DELETE", url: "/api/v1/workspaces/ws_1/organizations/org_o", body: { policy_version: 4 } }]);
    // One from before the revoke, a declined one or one for another organization doesn't count.
    for (const list of [[pending(AT)], [pending(AT + 1, { declined: true })], [pending(AT + 1, { invitedOrg: "org_p" })], []]) {
      rerender(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: list, complete: true }} />);
      expect(row("org_o")).not.toHaveTextContent("Invited again");
      expect(revoke("org_o")).toBeNull();
    }
  });

  it("doesn't count an invitation past its expiry as Invited again: it has expired once expiresAt <= now, as the API has it", () => {
    const org = { id: "org_o", revokedAt: AT };
    const NOW = AT + 5_000;
    const invite = (expiresAt: number) => ({ id: "inv_1", role: "guest", invitedOrg: "org_o", createdBy: "per_owner", createdAt: AT + 1, expiresAt, workRole: null });
    expect(revokedInvitationState(org, { pending: [invite(NOW + 1)], complete: true }, NOW)).toBe("invited_again");
    // Exactly at now is expired: the API treats an invitation as live only while expires_at > now.
    expect(revokedInvitationState(org, { pending: [invite(NOW)], complete: true }, NOW)).toBe("revoked");
    expect(revokedInvitationState(org, { pending: [invite(NOW - 1)], complete: true }, NOW)).toBe("revoked");
    // An expired one beside a live one doesn't hide the live one.
    expect(revokedInvitationState(org, { pending: [invite(NOW - 1), invite(NOW + 1)], complete: true }, NOW)).toBe("invited_again");
    // A list cut short or not read still keeps the button, expired rows or not.
    expect(revokedInvitationState(org, { pending: [invite(NOW - 1)], complete: false }, NOW)).toBe("unknown");
    expect(revokedInvitationState(org, null, NOW)).toBe("unknown");
  });

  it("drops Invited again and the button once the only new invitation has expired by the page's clock", () => {
    const revokedRows = roomOrganizationsOf(members, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names, { org_o: AT });
    const invitation = { id: "inv_1", role: "guest", invitedOrg: "org_o", createdBy: "per_owner", createdAt: AT + 1, expiresAt: AT + 10_000, workRole: null };
    const now = vi.spyOn(Date, "now").mockReturnValue(AT + 9_999);
    const { rerender } = render(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: [invitation], complete: true }} />);
    expect(row("org_o")).toHaveTextContent("Invited again");
    expect(revoke("org_o")).toBeEnabled();
    now.mockReturnValue(AT + 10_000);
    rerender(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: [invitation], complete: true }} />);
    expect(row("org_o")).toHaveTextContent("Oak Studio · Revoked");
    expect(row("org_o")).not.toHaveTextContent("Invited again");
    expect(revoke("org_o")).toBeNull();
    // Cut short, the same expired invitation still leaves the button, without the words.
    rerender(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: [invitation], complete: false }} />);
    expect(row("org_o")).not.toHaveTextContent("Invited again");
    expect(revoke("org_o")).toBeEnabled();
  });

  it("keeps the button on a revoked organization when the invitation list wasn't read whole, since a second revoke is harmless", () => {
    const revokedRows = roomOrganizationsOf(members, removedOrgIdsOf({ removed: removedRead }), "org_a", viewer, orgNames, names, { org_o: AT });
    const { rerender } = render(<TeamScreen {...props} organizations={revokedRows} invitations={{ pending: [], complete: false }} />);
    expect(row("org_o")).toHaveTextContent("Oak Studio · Revoked");
    expect(row("org_o")).not.toHaveTextContent("Invited again");
    expect(revoke("org_o")).toBeEnabled();
    rerender(<TeamScreen {...props} organizations={revokedRows} invitations={null} />);
    expect(revoke("org_o")).toBeEnabled();
  });

  it("never lets a kept neutral name collide with another row's: the others are numbered around it", () => {
    const list = roomOrganizationsOf(members, [...removedOrgIdsOf({ removed: removedRead }), "org_y"], "org_a", viewer, orgNames, names, { org_k: AT })!;
    expect(list.map((org) => org.label)).toEqual(["Rivera Labs", "Park Tools", "Oak Studio", "Another organization 1", "Another organization 2", "Another organization 3"]);
    // org_k was "Another organization 1" when it was revoked, before org_far and org_y were read.
    const kept = keepRevokedLabels(list, { org_k: "Another organization 1", org_r: "Not applied: people are here" });
    expect(kept.map((org) => [org.id, org.label])).toEqual([
      ["org_r", "Rivera Labs"],
      ["org_p", "Park Tools"],
      ["org_o", "Oak Studio"],
      ["org_far", "Another organization 2"],
      ["org_y", "Another organization 3"],
      ["org_k", "Another organization 1"],
    ]);
    expect(keepRevokedLabels(list, {})).toBe(list);
  });

  it("doesn't claim nothing changed after a server error", () => {
    expect(explainRevokeOrganizationRefusal("not_allowed", 500, true)).toBe("We can't tell whether this saved. Refresh before trying again.");
  });
});
