import { describe, expect, it } from "vitest";
import { addableAgents, explainRefusal, isExternal, memberNamesOf, orgNameOf, relationship, roomPeopleNamesOf, toPending } from "./model";

describe("agents that can be added directly", () => {
  const agent = (id: string, org_id: string, revoked_at: number | null = null) => ({ id, name: id, org_id, revoked_at });

  it("lists only the room's own organization, and nothing disconnected", () => {
    expect(addableAgents([agent("agt_1", "org_a"), agent("agt_2", "org_b"), agent("agt_3", "org_a", 5)], "org_a")).toEqual([{ id: "agt_1", name: "agt_1", org_id: "org_a" }]);
  });
});

describe("toPending", () => {
  it("maps a row of the invitation list", () => {
    expect(toPending({ id: "ivt_1", invited_org_id: "org_b", role: "member", created_by: "per_a", created_at: 1, expires_at: 2 })).toEqual({ id: "ivt_1", role: "member", invitedOrg: "org_b", createdBy: "per_a", createdAt: 1, expiresAt: 2, workRole: null, email: null });
    // A person invitation carries its address, for those who manage access (decision 239).
    expect(toPending({ id: "ivt_2", invited_org_id: null, role: "guest", created_by: "per_a", created_at: 1, expires_at: 2, invitee_kind: "person", invitee_email: "a@example.com" }).email).toBe("a@example.com");
  });
});

describe("relationship", () => {
  const viewer = { id: "per_me", orgs: ["org_a"], adminOrgs: [] };

  it("names the owner, who has no member row", () => expect(relationship({ owner: "per_me", members: [] }, viewer)).toBe("Owner"));
  it("uses the viewer's own row", () => expect(relationship({ owner: "per_x", members: [{ principal_id: "per_me", kind: "person", org_id: "org_a", role: "admin" }] }, viewer)).toBe("Admin"));
});

describe("isExternal", () => {
  it("is relative to the viewer's organizations", () => {
    expect(isExternal("org_a", { orgs: ["org_a"] })).toBe(false);
    expect(isExternal("org_b", { orgs: ["org_a"] })).toBe(true);
  });
});

describe("orgNameOf", () => {
  it("names only an organization the viewer's read names, and never shows another's ID", () => {
    expect(orgNameOf("org_a", { org_a: "Acme" })).toBe("Acme");
    expect(orgNameOf("org_e08c7ba0", { org_a: "Acme" })).toBe("Another organization");
  });
});

describe("explainRefusal", () => {
  it("sends cross-organization additions to an invitation", () => expect(explainRefusal("invitation_required")).toMatch(/invitation/));
  it("says a person must join the organization first", () => expect(explainRefusal("not_in_organization")).toMatch(/organization/));
  // A person from elsewhere is invited by email, and an organization's invitation brings in its agents (decision 239).
  it("names both kinds of invitation", () => expect(explainRefusal("invitation_required")).toMatch(/Invite a person from another organization by email, or send an invitation for another organization's agents/));
  it("says an archived room can't change", () => expect(explainRefusal("workspace_archived")).toMatch(/archived/));
  it("never admits more than a refusal for anything it doesn't know", () => expect(explainRefusal("workspace_not_found")).toBe(explainRefusal("something_else")));
});

describe("memberNamesOf", () => {
  it("names only person rows that carry a name, and never from an agent's row", () => {
    expect(
      memberNamesOf([
        { principal_id: "per_a", kind: "person", name: "Ada" },
        { principal_id: "per_b", kind: "person" },
        { principal_id: "per_c", kind: "person", name: "  " },
        { principal_id: "agt_1", kind: "agent", name: "Spoofed" },
      ]),
    ).toEqual({ per_a: "Ada" });
  });
});

describe("roomPeopleNamesOf", () => {
  it("names the owner from owner_name and the person rows, and nothing else", () => {
    expect(roomPeopleNamesOf({ owner: "per_o", owner_name: "Owner Ada", members: [{ principal_id: "per_a", kind: "person", org_id: "org_a", role: "guest", name: "Long" }] })).toEqual({ per_o: "Owner Ada", per_a: "Long" });
    expect(roomPeopleNamesOf({ owner: "per_o", owner_name: " ", members: [] })).toEqual({});
    expect(roomPeopleNamesOf({ owner: "per_o", members: [] })).toEqual({});
  });
});
