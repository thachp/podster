import { describe, expect, it } from "vitest";
import { CAPABILITIES, capabilitiesFor, toApiCall } from "../src/capabilities";
import { RUNNER_RULES_CAPABILITIES } from "../src/capabilities/runner-rules";
import { RUNNER_CAPABILITIES } from "../src/pairing";
import { A2A_CAPABILITIES } from "../src/a2a/lifecycle";

// Runner rules (issue 1046, RUNNER-POLICY.md; ruling 89), slice 1: the contract names the two tools, so CAPABILITIES carries
// them, but the API's routes come with the server slice. Until then no agent is offered them by capabilitiesFor, which MCP,
// Agent Auth and A2A read, and Runner's pairing list doesn't hold them.

const NAMES = ["confirm_runner_rules", "get_runner_rules"];
const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;

describe("Runner rules tools before the server slice", () => {
  it("are in CAPABILITIES, on the room's own routes", () => {
    expect([...RUNNER_RULES_CAPABILITIES].sort()).toEqual(NAMES);
    expect(tool("get_runner_rules")).toMatchObject({ kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/runner-rules" });
    expect(tool("confirm_runner_rules")).toMatchObject({ kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-rules/confirmations" });
    for (const name of NAMES) expect(tool(name).description, name).toMatch(/only ever narrow/);
  });

  it("are listed to no agent, whatever the switches", () => {
    for (const env of [{}, { MANAGED_REPOSITORIES: "true" }]) {
      for (const options of [{}, { releases: true, appEnv: true, appServices: true, design: true }]) {
        const listed = capabilitiesFor(env, options).map((c) => c.name);
        for (const name of NAMES) expect(listed, `${name} ${JSON.stringify([env, options])}`).not.toContain(name);
      }
    }
  });

  it("aren't in Runner's pairing list yet, nor reachable over A2A", () => {
    for (const name of NAMES) {
      expect(RUNNER_CAPABILITIES as readonly string[], name).not.toContain(name);
      expect(A2A_CAPABILITIES as readonly string[], name).not.toContain(name);
    }
  });

  it("send a confirmation's summary flat in the body, never a site's name", () => {
    const call = toApiCall(tool("confirm_runner_rules"), { workspace_id: "ws_1", idempotency_key: "k1", revision: 3, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 2, sites: ["github.com"] });
    expect(call).toMatchObject({ method: "POST", path: "/v1/workspaces/ws_1/runner-rules/confirmations", idempotencyKey: "k1" });
    // Only the tool's own fields reach the body: an extra argument naming sites is dropped.
    expect(JSON.parse(call.body ?? "{}")).toEqual({ revision: 3, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 2 });
    expect(Object.keys(tool("confirm_runner_rules").fields ?? {}).sort()).toEqual(["allowed_sites", "attended", "code", "outcome", "outputs_held", "revision", "run_limit_minutes", "shell", "workspace_id"]);
  });
});
