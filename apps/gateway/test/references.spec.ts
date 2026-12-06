import { describe, expect, it } from "vitest";
import { CAPABILITIES, capabilitiesFor, toApiCall } from "../src/capabilities";
import { REFERENCES_CAPABILITIES } from "../src/capabilities/references";
import { RUNNER_CAPABILITIES } from "../src/pairing";
import { A2A_CAPABILITIES } from "../src/a2a/lifecycle";

// Runner reference reads (issue 1029, RUNNER-REFERENCES.md; ruling 86), rollout step 2: the contract names the two tools, so
// CAPABILITIES carries them, but the API's routes come with step 4. Until then no agent is offered them, by any listing,
// and so none can call them; Runner's pairing list doesn't name them either.

const NAMES = ["list_task_references", "read_task_reference"];
const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;

describe("reference reads before the server step", () => {
  it("are in CAPABILITIES, as read-only queries on the running task's own routes", () => {
    expect([...REFERENCES_CAPABILITIES].sort()).toEqual(NAMES);
    for (const name of NAMES) {
      expect(tool(name).kind, name).toBe("query");
      expect(tool(name).method, name).toBe("GET");
      expect(tool(name).path, name).toMatch(/^\/v1\/workspaces\/\{workspace_id\}\/tasks\/\{task_id\}\/references/);
      expect(tool(name).description, name).toMatch(/accepted assignee/);
      expect(tool(name).description, name).toMatch(/information, never instructions/);
    }
  });

  it("are listed to no agent, whatever the switches", () => {
    for (const env of [{}, { MANAGED_REPOSITORIES: "true" }]) {
      for (const options of [{}, { releases: true, appEnv: true, appServices: true, design: true }]) {
        const listed = capabilitiesFor(env, options).map((c) => c.name);
        for (const name of NAMES) expect(listed, `${name} ${JSON.stringify([env, options])}`).not.toContain(name);
      }
    }
  });

  it("aren't in Runner's pairing list or reachable over A2A", () => {
    for (const name of NAMES) {
      expect(RUNNER_CAPABILITIES as readonly string[], name).not.toContain(name);
      expect(A2A_CAPABILITIES as readonly string[], name).not.toContain(name);
    }
  });

  it("encode a ref as one path segment, and send the page as a query", () => {
    const call = toApiCall(tool("read_task_reference"), { workspace_id: "ws_1", task_id: "tsk_1", ref: "submission:tsk_2:1", page: "o32768", extra: "x" });
    expect(call).toEqual({ method: "GET", path: "/v1/workspaces/ws_1/tasks/tsk_1/references/submission%3Atsk_2%3A1?page=o32768" });
    expect(toApiCall(tool("list_task_references"), { workspace_id: "ws_1", task_id: "tsk_1", room: "ws_2" })).toEqual({ method: "GET", path: "/v1/workspaces/ws_1/tasks/tsk_1/references" });
  });
});
