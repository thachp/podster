// An agent creates a workroom over MCP (issue 972), through the real gateway and API build: the tool is listed, the API
// decides from the agent's grant and its linker, the gateway adds the room's address in the app and nothing else, and the
// grant is given and taken back only through an admin's dashboard route.
import { beforeAll, describe, expect, it } from "vitest";
import { capabilitiesFor } from "../src/capabilities";
import { workroomLink } from "../src/index";
import { MCP, connect, dash, mcpIdentity, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

beforeAll(async () => {
  await setUpSchemas();
});

/** A person and an MCP agent they connected in their personal organization, which they administer. */
async function personWithAgent() {
  const who = await signUp();
  const token = (await connect(who, MCP, "mcp")).access;
  const agent = (await mcpIdentity(token)).id!;
  const me = (await dash(who, "GET", "/v1/me")).body.id as string;
  return { who, token, agent, me };
}
const grant = (who: Person, agent: string, allowed: boolean) => dash(who, "PUT", `/agents/${agent}/workroom-creation`, { allowed });

describe("create_workroom over MCP", () => {
  it("is listed as a command that takes an idempotency key, and builds the app's link from configuration", () => {
    const listed = capabilitiesFor({}).find((c) => c.name === "create_workroom");
    expect(listed).toMatchObject({ kind: "command", method: "POST", path: "/v1/agent-workrooms" });
    expect(Object.keys(listed!.fields ?? {}).sort()).toEqual(["description", "name", "org_id"]);
    expect(workroomLink({ BASE_URL: "https://gateway.example", APP_URL: "https://app.example" }, "ws_abc")).toBe("https://app.example/w/ws_abc");
    expect(workroomLink({ BASE_URL: "https://gateway.example" }, "ws_abc")).toBe("https://gateway.example/w/ws_abc");
  });

  it("is refused without the grant, then makes one private room owned by the linker, and a retry gets the same room", async () => {
    const { who, token, agent, me } = await personWithAgent();
    const body = { org_id: who.org, name: "Bakery preorders", description: "Take preorders online." };
    const refused = await mcpTool(token, "create_workroom", { ...body, idempotency_key: "cw-1" });
    expect(refused.code).toBe("not_allowed");

    // The agent can't give itself the grant; its organization's admin can, on the dashboard.
    expect((await grant(who, agent, true)).status).toBe(200);
    expect((await dash(who, "GET", `/agents/${agent}/workroom-creation`)).body).toMatchObject({ allowed: true });

    // An owner or visibility it sends is refused by name before anything is made, never dropped.
    const smuggled = await mcpTool(token, "create_workroom", { ...body, owner: "per_someone_else", visibility: "public", idempotency_key: "cw-2" });
    expect(smuggled.code).toMatch(/Input validation error/);
    expect(smuggled.code).toContain("owner");
    expect(smuggled.code).toContain("visibility");
    const made = await mcpTool(token, "create_workroom", { ...body, idempotency_key: "cw-2" });
    expect(made.code).toBeUndefined();
    expect(Object.keys(made.data).sort()).toEqual(["link", "owner", "visibility", "workspace_id"]);
    expect(made.data).toMatchObject({ visibility: "private", owner: me });
    expect(made.data.link.endsWith(`/w/${made.data.workspace_id}`)).toBe(true);

    const again = await mcpTool(token, "create_workroom", { ...body, idempotency_key: "cw-2" });
    expect(again.data).toEqual(made.data);
    expect((await mcpTool(token, "create_workroom", { ...body, name: "Other", idempotency_key: "cw-2" })).code).toBe("idempotency_mismatch");

    // The person owns it and reads it; the agent is in it as a member and uses the workroom tools.
    const read = await dash(who, "GET", `/v1/workspaces/${made.data.workspace_id}`);
    expect(read.status).toBe(200);
    expect(read.body.owner).toBe(me);
    expect((await mcpTool(token, "get_workroom_brief", { workspace_id: made.data.workspace_id })).data).toMatchObject({ name: "Bakery preorders" });

    // Taken back, the next one is refused.
    expect((await grant(who, agent, false)).status).toBe(200);
    expect((await mcpTool(token, "create_workroom", { ...body, idempotency_key: "cw-3" })).code).toBe("not_allowed");
  });

  it("is only for the agent's own organization, and never for a person's session", async () => {
    const { who, token, agent } = await personWithAgent();
    const other = await signUp();
    expect((await grant(who, agent, true)).status).toBe(200);
    expect((await mcpTool(token, "create_workroom", { org_id: other.org, name: "Elsewhere", idempotency_key: "cw-other" })).code).toBe("not_allowed");
    // Another person can't give or read this agent's grant.
    expect((await grant(other, agent, true)).code).toBe("agent_not_found");
    expect((await dash(who, "POST", "/v1/agent-workrooms", { org_id: who.org, name: "By hand" })).code).toBe("not_allowed");
  });
});
