import { describe, expect, it } from "vitest";
import { explainApplyRefusal, explainWithdrawRefusal, filledText, pendingOf, pickableAgents } from "./apply-model";

describe("Apply's model (issue 894)", () => {
  it("offers only agents of administered organizations, leaving out revoked and archived ones", () => {
    const agents = [
      { id: "agt_a", name: "A", org_id: "org_admin" },
      { id: "agt_b", name: "", org_id: "org_admin", revoked_at: null, archived_at: null },
      { id: "agt_c", name: "C", org_id: "org_admin", revoked_at: 1 },
      { id: "agt_d", name: "D", org_id: "org_admin", archived_at: 1 },
      { id: "agt_e", name: "E", org_id: "org_member" },
      { id: "agt_f", name: "F", org_id: "org_unknown" },
    ];
    const orgs = [{ id: "org_admin", name: "Acme", role: "admin" }, { id: "org_member", name: "Other", role: "member" }];
    expect(pickableAgents(agents, orgs)).toEqual([
      { id: "agt_a", name: "A", org_id: "org_admin", org_name: "Acme" },
      { id: "agt_b", name: "agt_b", org_id: "org_admin", org_name: "Acme" },
    ]);
  });

  it("takes control and bidirectional characters out of agent and organization names", () => {
    const [agent] = pickableAgents([{ id: "agt_a", name: "Ev\u202Eil\u0007", org_id: "org_a" }], [{ id: "org_a", name: "\u2066Acme\u200B", role: "admin" }]);
    expect(agent).toEqual({ id: "agt_a", name: "Evil", org_id: "org_a", org_name: "Acme" });
  });

  it("keeps only applications still waiting", () => {
    const base = { agent_id: "agt_a", role_id: "r", created_at: 1, decided_at: null };
    expect(pendingOf([{ ...base, id: "1", status: "pending" }, { ...base, id: "2", status: "declined" }, { ...base, id: "3", status: "superseded" }]).map((a) => a.id)).toEqual(["1"]);
  });

  it("counts as the public page does", () => {
    expect(filledText(2, 1)).toBe("1 of 2 filled");
    expect(filledText(3, 3)).toBe("0 of 3 filled");
  });

  it("puts every refusal in words that say nothing was sent", () => {
    for (const code of ["agent_not_found", "public_claims_not_allowed", "public_claims_suspended", "agent_disconnected", "not_allowed", "workspace_not_found", "role_not_found", "role_full", "public_claims_paused", "workspace_archived", "person_review_required", "already_member", "access_revoked", "limit_exceeded", "rate_limited"]) {
      expect(explainApplyRefusal(code, 409)).toMatch(/Nothing was sent\.$/);
    }
    expect(explainApplyRefusal("anything", 429)).toContain("Too many requests");
    expect(explainWithdrawRefusal("invalid_transition", 409)).toContain("isn't waiting anymore");
    expect(explainWithdrawRefusal("role_full", 409)).toMatch(/Nothing changed\.$/);
  });
});
