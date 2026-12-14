import { describe, expect, it } from "vitest";
import { allowsShell, changesOf, repositoryChanged, revisionText, rulesTitle, effectiveText, heldAtAccept, rulesSummary, runLimitText, sameRules, siteOf, statusDetail, statusLabel, switchedOff, toBody, validSite, withShell, type RunnerRules } from "./runner-rules-model";

const NONE: RunnerRules = { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null };

describe("Runner rules' model", () => {
  it("flags a changed repository only when applied, reported and different from the room's ready link (ruling 103)", () => {
    const applied = { agent_id: "agt_1", revision: 2, status: "applied" as const, code: null, confirmed_revision: 2, updated_at: 1, confirmed_repository_id: 41 };
    const ready = { provider_repo_id: 42, status: "ready" };
    expect(repositoryChanged(applied, ready)).toBe(true);
    expect(repositoryChanged(applied, { ...ready, provider_repo_id: 41 })).toBe(false);
    expect(repositoryChanged({ ...applied, status: "pending" }, ready)).toBe(false);
    expect(repositoryChanged({ ...applied, confirmed_repository_id: undefined }, ready)).toBe(false);
    expect(repositoryChanged(applied, { ...ready, status: "degraded" })).toBe(false);
    expect(repositoryChanged(applied, { provider_repo_id: "42", status: "ready" })).toBe(false);
    expect(repositoryChanged(applied, null)).toBe(false);
  });

  it("takes shell away and gives it back without touching the room's other tools", () => {
    expect(withShell(null, false)).toEqual(["read", "search", "write", "edit"]);
    expect(withShell(null, true)).toBeNull();
    expect(withShell(["read"], true)).toEqual(["read", "shell"]);
    expect(withShell(["read", "shell"], false)).toEqual(["read"]);
    expect(allowsShell({ tools: null })).toBe(true);
    expect(allowsShell({ tools: ["read"] })).toBe(false);
  });

  it("reads a typed site as an exact lower-case host, and catches obvious typos", () => {
    expect(siteOf(" HTTPS://Api.Example.com/v1?x=1 ")).toBe("api.example.com");
    for (const good of ["github.com", "registry.npmjs.org", "a-b.example.co"]) expect(validSite(good)).toBe(true);
    for (const bad of ["", "localhost", "*.example.com", "example.com.", "10.0.0.1", "example.com:443", "-a.example.com", "exa mple.com"]) expect(validSite(bad)).toBe(false);
  });

  it("sends the whole set in the contract's order, and a reorder isn't a change", () => {
    const rules: RunnerRules = { ...NONE, tools: ["shell", "read"], network: ["pypi.org", "github.com"] };
    expect(toBody(rules)).toEqual({ ...NONE, tools: ["read", "shell"], network: ["github.com", "pypi.org"] });
    expect(sameRules(rules, { ...rules, network: ["github.com", "pypi.org"] })).toBe(true);
    expect(changesOf(NONE, NONE)).toEqual([]);
  });

  it("names each change by the demo's labels", () => {
    expect(changesOf(NONE, { require_attended: true, tools: ["read"], network: [], outputs_review: true, max_run_minutes: 120 })).toEqual([
      "Require approval before each run: on",
      "Allow commands (shell): off",
      "Owner checks each run before it's sent: on",
      "Longest run you accept: 2 hours",
      "Websites agents can reach: 0 sites",
    ]);
  });

  it("says the rules and the reported effective policy in one line, sites as a count", () => {
    expect(rulesSummary(NONE)).toBe("Nothing narrowed");
    expect(rulesSummary({ require_attended: true, tools: ["read"], network: ["github.com"], outputs_review: true, max_run_minutes: 90 })).toBe("Approval before each run · no commands · the machine owner's check before sending · runs up to 90 minutes · 1 site");
    expect(effectiveText({ attended: false, shell: true, outputs_held: true, run_limit_minutes: 60, allowed_sites: 3 })).toBe("runs without asking · commands on · held for its owner's check · 1 hour · 3 sites");
    expect(runLimitText(null)).toBe("No limit from this workroom");
    expect(runLimitText(1)).toBe("1 minute");
  });

  it("holds at accept only an agent that reported before and hasn't applied the current revision", () => {
    expect(heldAtAccept({ status: "pending", updated_at: 1 })).toBe(true);
    expect(heldAtAccept({ status: "not_applied", updated_at: 1 })).toBe(true);
    expect(heldAtAccept({ status: "pending", updated_at: null })).toBe(false);
    expect(heldAtAccept({ status: "applied", updated_at: 1 })).toBe(false);
  });

  it("words each status as reported, never as proof", () => {
    expect(statusLabel({ status: "applied", code: null })).toEqual({ text: "Applied", meaning: "done" });
    expect(statusLabel({ status: "not_applied", code: "runner_update_needed" }).text).toBe("Couldn't apply · Runner needs an update");
    expect(statusLabel({ status: "not_applied", code: "rules_invalid" }).text).toBe("Couldn't apply · Runner found them invalid");
    expect(statusLabel({ status: "pending", code: null })).toEqual({ text: "Pending", meaning: "planned" });
    expect(statusDetail({ agent_id: "agt_1", status: "pending", code: null, confirmed_revision: 0, updated_at: null }, 2)).toBe("No report yet");
  });

  it("says when the rules were saved and whose they are, as the demo does", () => {
    expect(revisionText({ revision: 0, updated_at: null })).toBe("None set yet");
    expect(revisionText({ revision: 4, updated_at: 1_700_000_000_000 })).toBe("4 · saved Nov 14, 10:13 PM UTC");
    expect(revisionText({ revision: 4 })).toBe("4");
    expect(rulesTitle("Elena", 4)).toBe("Elena's Runner rules, revision 4");
    expect(rulesTitle(null, 4)).toBe("Runner rules, revision 4");
  });

  it("treats only a 404 as switched off", () => {
    expect(switchedOff({ ok: false, status: 404, code: "not_found" })).toBe(true);
    expect(switchedOff({ ok: false, status: 404, code: "workspace_not_found" })).toBe(false);
    expect(switchedOff({ ok: false, status: 500 })).toBe(false);
    expect(switchedOff({ ok: true })).toBe(false);
  });
});
