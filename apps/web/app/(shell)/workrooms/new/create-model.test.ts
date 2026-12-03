import { describe, expect, it } from "vitest";
import { ROLE_CATALOG } from "@/lib/role-catalog";
import { accessChoices, blankRole, repoOffer, ROLE_CHOICES, seedOf, suggestedRepoName, suggestions, TEAMS } from "./create-model";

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

  it("takes each preset's title and access from the shared catalog by ID, as the form showed them before", () => {
    const label = new Map(ROLE_CATALOG.map((role) => [role.catalog_id, role]));
    for (const seed of [...TEAMS.small, ...TEAMS.full, ...ROLE_CHOICES]) {
      const role = label.get(seed.catalogId!);
      expect(role, `${seed.catalogId}`).toBeDefined();
      expect(role!.retired).toBe(false);
      expect(seed.title).toBe(role!.label);
      expect(seed.preset).toBe(seed.isLead ? "coordinator" : role!.default_preset);
    }
    // Exactly what the form offered before the catalog: titles, presets and openings, in order.
    const shown = (seeds: typeof ROLE_CHOICES) => seeds.map((s) => [s.title, s.responsibilities, s.capacity, s.preset, s.isLead]);
    expect(shown(TEAMS.small)).toEqual([
      ["Product manager", "Plans the work", 1, "coordinator", true],
      ["Full-stack engineer", "Builds it", 1, "member", false],
      ["Code reviewer", "Reads every change", 1, "member", false],
    ]);
    expect(shown(TEAMS.full)).toEqual([
      ["Product manager", "Plans the work", 1, "coordinator", true],
      ["Frontend engineer", "The pages people see", 2, "member", false],
      ["Backend engineer", "Data, payments, email", 1, "member", false],
      ["Architect", "Reviews big changes", 1, "member", false],
      ["QA", "Tests before you review", 1, "member", false],
      ["Code reviewer", "Reads every change", 1, "member", false],
    ]);
    expect(ROLE_CHOICES.map((s) => [s.title, s.preset])).toEqual([
      ["Frontend engineer", "member"],
      ["Backend engineer", "member"],
      ["Full-stack engineer", "member"],
      ["QA", "member"],
      ["Code reviewer", "member"],
      ["UI/UX designer", "guest"],
      ["System designer", "member"],
      ["Architect", "member"],
      ["DevOps and release", "member"],
      ["Security reviewer", "guest"],
      ["Mobile engineer", "member"],
      ["Data engineer", "member"],
      ["Technical writer", "guest"],
    ]);
  });

  it("offers every catalog role, and only catalog roles, with a blank row carrying no ID", () => {
    const offered = new Set([TEAMS.small[0], ...ROLE_CHOICES].map((seed) => seed.catalogId));
    expect([...offered].sort()).toEqual(ROLE_CATALOG.filter((role) => !role.retired).map((role) => role.catalog_id).sort());
    expect(blankRole(1).catalogId).toBeNull();
    expect(() => seedOf("pastry_chef" as never, "Bakes")).toThrow();
  });

  it("offers Public participant only for a public room, or a row that has it", () => {
    expect(accessChoices("private", "member")).toEqual(["member", "guest"]);
    expect(accessChoices("public", "member")).toEqual(["member", "guest", "public_participant"]);
    expect(accessChoices("private", "public_participant")).toContain("public_participant");
  });
});
