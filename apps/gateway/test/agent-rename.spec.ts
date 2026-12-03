// Renaming an agent (issue 847, the architect's ruling 11 of 2026-12-02), through the gateway's route against the real API
// build. The agent's Principal decides who may and what name; the directory copies the answer for display only. A rename
// keeps the agent's ID, pairing, credentials, rooms, tasks and history, and names needn't be unique.
import { AgentAuthClient, generateKeypair, MemoryStorage, signHostJWT, type Keypair } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { handleRename, type Env } from "../src/index";

const BASE = "https://gateway.test";
const e = env as unknown as Env & { API_DB: D1Database; TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; TEST_GATEWAY_SOURCES: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;
const network = () => `10.${(counter >> 8) & 255}.${counter++ & 255}.${Math.floor(Math.random() * 250) + 1}`;

type Person = { cookie: string; id: string; personal: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k"), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}
async function signUp(name = "Rename person"): Promise<Person> {
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id };
}

/** Runner, holding only its key, registers its one agent on the session's host with the pinned client. */
async function runnerAgent(key: Keypair, name: string, capabilities = ["get_identity", "list_workspaces"]) {
  const storage = new MemoryStorage();
  await storage.setHostIdentity({ keypair: key, createdAt: Date.now() });
  const client = new AgentAuthClient({ storage, urls: [BASE], fetch: (input, init) => SELF.fetch(new Request(input as RequestInfo, init)), hostName: "runner" });
  await client.init();
  const connected = await client.connectAgent({ provider: BASE, capabilities, mode: "delegated", preferredMethod: "device_authorization", name });
  return { client, connected };
}

/** An agent paired end to end through Runner pairing, named `name`, in `org` or else `who`'s personal organization. */
async function pairedAgent(who: Person, name: string, org?: string, capabilities?: string[]) {
  const as: Record<string, string> = org ? { "x-podster-org": org } : {};
  const started = await dash(who, "POST", "/pairing", { name }, as);
  expect(started.status, started.text).toBe(200);
  const agent = started.body.agent_id as string;
  const key = await generateKeypair();
  const jwt = await signHostJWT({ hostKeypair: key, audience: BASE, issuer: agent } as never);
  const redeemed = await call(`/pairing/${agent}/redeem`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": network(), authorization: `Bearer ${jwt}` }, body: JSON.stringify({ code: started.body.code }) });
  expect(redeemed.status).toBe(200);
  const runner = await runnerAgent(key, name, capabilities);
  const activated = await dash(who, "POST", `/pairing/${agent}/activate`, { key_thumbprint: key.publicKey.kid }, as);
  expect(activated.status, activated.text).toBe(200);
  const identity = async () => {
    const answer = await runner.client.executeCapability({ agentId: runner.connected.agentId, capability: "get_identity", arguments: {} });
    return ((answer as any).data ?? answer) as { id: string; name: string };
  };
  const tool = async (capability: string, args: Record<string, unknown>) => {
    const answer = await runner.client.executeCapability({ agentId: runner.connected.agentId, capability, arguments: args });
    return ((answer as any).data ?? answer) as any;
  };
  return { id: agent, pluginId: runner.connected.agentId, identity, tool, destroy: () => runner.client.destroy() };
}

const rename = (who: Person, agent: string, name: unknown, headers: Record<string, string> = {}) => dash(who, "POST", `/agents/${agent}/rename`, { name }, headers);
const listed = async (who: Person, agent: string) => (await dash(who, "GET", "/agents")).body.agents.find((row: any) => row.id === agent);
const directory = (agent: string) => e.DB.prepare(`SELECT name, name_seq FROM podster_agent WHERE id = ?`).bind(agent).first<{ name: string; name_seq: number }>();

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("renaming a registered agent", () => {
  it("renames a paired agent and keeps its ID, pairing, credential, room and task", async () => {
    const owner = await signUp();
    const agent = await pairedAgent(owner, "Hari");
    const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Rename room" })).body.id as string;
    const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.personal, role: "member", policy_version: version });
    expect(added.status, added.text).toBe(200);
    const task = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Keep me", instructions: "x", assignee: agent.id });
    expect(task.status, task.text).toBe(200);
    const before = (await dash(owner, "GET", `/agents/${agent.id}`)).body;
    const roomBefore = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body;
    const taskBefore = (await dash(owner, "GET", `/v1/workspaces/${room}/tasks/${task.body.id}`)).body;

    const done = await rename(owner, agent.id, "  Gigi  ");
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ id: agent.id, name: "Gigi", status: "active", generation: before.generation, name_seq: 1 });

    // The Principal, the directory every member's list reads, and the agent's own identity all say the new name.
    expect((await dash(owner, "GET", `/agents/${agent.id}`)).body).toMatchObject({ id: agent.id, name: "Gigi", paired: true, generation: before.generation, status: "active" });
    expect(await listed(owner, agent.id)).toMatchObject({ name: "Gigi", revoked_at: null });
    expect(await directory(agent.id)).toEqual({ name: "Gigi", name_seq: 1 });
    expect(await agent.identity()).toMatchObject({ id: agent.id, name: "Gigi" });
    // Its credential still links to the same agent, its room and task are as they were.
    expect(await e.DB.prepare(`SELECT agent_id, person_id FROM identity_link WHERE external_id = ?`).bind(agent.pluginId).first()).toEqual({ agent_id: agent.id, person_id: owner.id });
    // The room's rows are as they were, but for the name the roster reads from the agent's Principal (issue 867).
    const renamedRow = (row: any) => (row.principal_id === agent.id ? { ...row, display_name: "Gigi" } : row);
    expect(roomBefore.members.find((row: any) => row.principal_id === agent.id).display_name).toBe("Hari");
    expect((await dash(owner, "GET", `/v1/workspaces/${room}`)).body.members).toEqual(roomBefore.members.map(renamedRow));
    expect((await dash(owner, "GET", `/v1/workspaces/${room}/tasks/${task.body.id}`)).body).toEqual(taskBefore);
    agent.destroy();
  });

  it("shows a rename on the agents' own roster read, under the same ID (issue 867)", async () => {
    const owner = await signUp();
    const reader = await pairedAgent(owner, "Builder", undefined, ["get_identity", "list_workspaces", "get_workspace"]);
    const renamed = await pairedAgent(owner, "Reviewer");
    const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Roster room" })).body.id as string;
    for (const agent of [reader, renamed]) {
      const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
      const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.personal, role: "member", policy_version: version });
      expect(added.status, added.text).toBe(200);
    }
    const roster = async () => Object.fromEntries(((await reader.tool("get_workspace", { workspace_id: room })).members as any[]).map((row) => [row.principal_id, row.display_name]));
    expect(await roster()).toEqual({ [reader.id]: "Builder", [renamed.id]: "Reviewer" });
    expect((await rename(owner, renamed.id, "Security reviewer")).status).toBe(200);
    expect(await roster()).toEqual({ [reader.id]: "Builder", [renamed.id]: "Security reviewer" });
    reader.destroy();
    renamed.destroy();
  });

  it("puts a swapped pair right: names needn't be unique, so straight across or through a temporary name", async () => {
    const owner = await signUp();
    const hari = await pairedAgent(owner, "Gigi");
    const gigi = await pairedAgent(owner, "Hari");
    // Straight across: for a moment both are "Hari".
    expect((await rename(owner, hari.id, "Hari")).status).toBe(200);
    expect((await listed(owner, hari.id)).name).toBe("Hari");
    expect((await listed(owner, gigi.id)).name).toBe("Hari");
    expect((await rename(owner, gigi.id, "Gigi")).status).toBe(200);
    expect([(await listed(owner, hari.id)).name, (await listed(owner, gigi.id)).name]).toEqual(["Hari", "Gigi"]);
    // And back again through a temporary name.
    for (const [agent, name] of [[hari, "temp"], [gigi, "Hari"], [hari, "Gigi"]] as const) expect((await rename(owner, agent.id, name)).status).toBe(200);
    expect([(await listed(owner, hari.id)).name, (await listed(owner, gigi.id)).name]).toEqual(["Gigi", "Hari"]);
    hari.destroy();
    gigi.destroy();
  });

  it("is refused to a member who isn't an admin, and to anyone outside, and writes nothing", async () => {
    const admin = await signUp();
    const org = (await dash(admin, "POST", "/orgs", { name: "Renames" })).body.id as string;
    const member = await signUp();
    const invitation = (await dash(admin, "POST", `/orgs/${org}/invitations`, { role: "member" })).body.token;
    expect((await dash(member, "POST", "/org-invitations/accept", { token: invitation })).status).toBe(200);
    const paired = await pairedAgent(admin, "Team runner", org);
    const agent = paired.id;
    // Every member sees it in the organization's list, but only an admin may rename it.
    expect((await dash(member, "GET", "/agents", undefined, { "x-podster-org": org })).body.agents.map((a: any) => a.id)).toContain(agent);
    const outsider = await signUp();
    for (const who of [member, outsider]) {
      const refused = await rename(who, agent, "Mine now", { "x-podster-org": who === member ? org : who.personal });
      expect(refused.status).toBe(404);
      expect(refused.text).not.toContain("Team runner");
    }
    expect((await dash(admin, "GET", `/agents/${agent}`, undefined, { "x-podster-org": org })).body.name).toBe("Team runner");
    expect(await directory(agent)).toEqual({ name: "Team runner", name_seq: 0 });
    // The agent itself has no route to rename itself: its credential isn't a session.
    expect((await call(`/api/agents/${agent}/rename`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ name: "Self" }) })).status).toBe(401);
    // The admin may.
    expect((await rename(admin, agent, "Renamed", { "x-podster-org": org })).status).toBe(200);
    expect((await listed(member, agent)).name).toBe("Renamed");
    paired.destroy();
  });

  it("refuses a name that's empty, too long or holds a line break or control, and writes nothing", async () => {
    const owner = await signUp();
    const agent = await pairedAgent(owner, "Hari");
    for (const name of ["", "   ", "a".repeat(201), "Ha\nri", "Hari‮igi", 7, null]) {
      const refused = await rename(owner, agent.id, name);
      expect([refused.status, refused.code], JSON.stringify(name)).toEqual([400, "invalid_argument"]);
    }
    expect((await dash(owner, "POST", `/agents/${agent.id}/rename`, "not json")).code).toBe("invalid_argument");
    expect((await dash(owner, "POST", `/agents/${agent.id}/rename`, JSON.stringify({ name: "x".repeat(4096) }))).code).toBe("invalid_argument");
    expect(await directory(agent.id)).toEqual({ name: "Hari", name_seq: 0 });
    expect((await dash(owner, "GET", `/agents/${agent.id}`)).body.name).toBe("Hari");
    agent.destroy();
  });

  it("answers a retry with the same key the same, and never lets a late answer put back an older name", async () => {
    const owner = await signUp();
    const agent = await pairedAgent(owner, "Hari");
    const first = await rename(owner, agent.id, "Gigi", { "idempotency-key": "k-rename" });
    const retry = await rename(owner, agent.id, "Gigi", { "idempotency-key": "k-rename" });
    expect(retry.body).toEqual(first.body);
    expect((await rename(owner, agent.id, "Other", { "idempotency-key": "k-rename" })).code).toBe("idempotency_mismatch");
    // The same name again writes nothing.
    expect((await rename(owner, agent.id, "Gigi")).body.name_seq).toBe(1);
    expect((await rename(owner, agent.id, "Third")).body.name_seq).toBe(2);
    // An older answer arriving now changes nothing in the directory.
    await e.DB.prepare(`UPDATE podster_agent SET name = ?, name_seq = ? WHERE id = ? AND name_seq < ?`).bind("Gigi", 1, agent.id, 1).run();
    expect(await directory(agent.id)).toEqual({ name: "Third", name_seq: 2 });
    agent.destroy();
  });

  it("copies nothing and keeps the API's status when its answer isn't JSON", async () => {
    const owner = await signUp();
    const agent = await pairedAgent(owner, "Hari");
    const identity = { kind: "person" as const, id: owner.id, org: owner.personal, orgs: [owner.personal], adminOrgs: [owner.personal], orgSince: {} };
    for (const [status, text] of [[200, "not json"], [502, "<html>bad gateway</html>"], [200, ""]] as const) {
      const api = { fetch: async () => new Response(text, { status }) } as unknown as Fetcher;
      const request = new Request(`${BASE}/api/agents/${agent.id}/rename`, { method: "POST", body: JSON.stringify({ name: "Gigi" }) });
      const res = await handleRename({ ...e, API: api } as Env, identity, agent.id, request);
      expect(res.status).toBe(status);
      expect(((await res.json()) as any).error.code).toBe("upstream_unavailable");
    }
    expect(await directory(agent.id)).toEqual({ name: "Hari", name_seq: 0 });
    agent.destroy();
  });

  it("never authorizes from the directory's name: a display-only copy", async () => {
    // In the gateway's source, only the rename's answer writes `name_seq`.
    const sites = e.TEST_GATEWAY_SOURCES.split("\n").filter((line) => /name_seq/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.trim());
    expect(sites).toHaveLength(2);
    expect(sites[0]).toBe("if (response.status === 200 && typeof body?.name === \"string\" && Number.isSafeInteger(body?.name_seq)) {");
    expect(sites[1]).toMatch(/^await env\.DB\.prepare\(`UPDATE podster_agent SET name = \?, name_seq = \? WHERE id = \? AND name_seq < \?/);
  });
});
