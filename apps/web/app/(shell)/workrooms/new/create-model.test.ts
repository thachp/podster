import { describe, expect, it } from "vitest";
import { accessChoices, repoOffer, suggestedRepoName, suggestions, TEAMS } from "./create-model";

describe("the create form's model", () => {
  it("suggests a repository name in the API's character set, or none", () => {
    expect(suggestedRepoName("Bakery Preorders!")).toBe("bakery-preorders");
    expect(suggestedRepoName("  --Ünïcode--  ")).toBe("n-code");
    expect(suggestedRepoName("日本")).toBe("");
    expect(suggestedRepoName("a".repeat(80))).toHaveLength(40);
  });

  it("reads the provisioning delegation as off, taken back, available or unknown", () => {
    expect(repoOffer({ ok: false, status: 404, code: "not_found" })).toBe("off");
    expect(repoOffer({ ok: true, data: { granted: true } })).toBe("available");
    expect(repoOffer({ ok: true, data: { granted: false } })).toBe("taken-back");
    expect(repoOffer({ ok: true, data: { granted: "yes" } })).toBe("unknown");
    expect(repoOffer({ ok: false, status: 500, code: "internal_error" })).toBe("unknown");
    expect(repoOffer(null)).toBe("unknown");
  });

  it("offers the lead only while there's none, and no suggestion already a row", () => {
    const small = TEAMS.small.map((seed) => ({ title: seed.title, isLead: seed.isLead }));
    expect(suggestions(small).map((s) => s.title)).not.toContain("Product manager");
    expect(suggestions(small).map((s) => s.title)).not.toContain("Code reviewer");
    expect(suggestions([])[0]).toMatchObject({ title: "Product manager", isLead: true, preset: "coordinator" });
  });

  it("offers Public participant only for a public room, or a row that has it", () => {
    expect(accessChoices("private", "member")).toEqual(["member", "guest"]);
    expect(accessChoices("public", "member")).toEqual(["member", "guest", "public_participant"]);
    expect(accessChoices("private", "public_participant")).toContain("public_participant");
  });
});
