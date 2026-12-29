import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// An agent's wake set or cleared for it (the architect's ruling of 2026-12-29): `PUT` and `DELETE /v1/agents/{agent}/wake`.
// Only its controller (the person whose credential link the gateway states, still in its organization from before it) or a
// person who administers its organization, the same people as its work-log settings, never the agent itself through this
// route, never another organization's admins, a room owner from another organization or other members. The URL goes through
// wake's own egress policy, a disconnected agent is refused, and who set it is kept on the agent's own events, IDs only.
// PR 1434 checked these routes on staging through the gateway.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; gen?: number; adminOrgs?: string[]; link?: { agent: string; since: number } };
const AGENT_ORG = "org_awk_agents";
const CONTROLLER_ID = "per_awk_Controller";
const ADMIN: Who = { id: "per_awk_admin", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: who.gen ?? 1, linker: { person: CONTROLLER_ID, since: 10 } }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.link ? { agent_link: who.link } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  // Wake's routes are safe to retry without a key; everything else here sends one.
  if (method !== "GET" && !path.endsWith("/wake")) headers["idempotency-key"] = `awk-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const workspace = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
/** Every table on the agent's Principal, as one string: what a stored URL or secret would show up in. */
const principalDump = (agent: string) =>
  runInDurableObject(principal(agent), (_: any, state: any) => {
    const sql = state.storage.sql;
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray().map((t: any) => t.name as string);
    return Object.fromEntries(tables.map((table: string) => [table, sql.exec(`SELECT * FROM ${table}`).toArray()]));
  }) as Promise<Record<string, any[]>>;
const wakeEvents = async (agent: string) =>
  ((await principalDump(agent)).agent_event ?? []).filter((e) => String(e.type).startsWith("agent.wake_")).map((e) => [e.type, e.actor_id, e.reason]);

/** A newly registered agent of AGENT_ORG and its controller (a member of the organization, not an admin, holding the link). */
async function newAgent() {
  const id = `agt_awk_${++counter}_${crypto.randomUUID().slice(0, 8)}`;
  const made = await api(ADMIN, "PUT", `/v1/agents/${id}`, { org_id: AGENT_ORG, name: id });
  expect(made.status, made.text).toBe(200);
  const agent: Who = { id, org: AGENT_ORG, kind: "agent" };
  const controller: Who = { id: CONTROLLER_ID, org: AGENT_ORG, link: { agent: id, since: 10 } };
  return { agent, controller };
}
const wakePath = (agent: Who) => `/v1/agents/${agent.id}/wake`;
const setFor = (who: Who, agent: Who, body: object) => api(who, "PUT", wakePath(agent), body);
const clearFor = (who: Who, agent: Who) => api(who, "DELETE", wakePath(agent));
const identity = async (agent: Who) => (await api(ADMIN, "GET", `/v1/agents/${agent.id}`)).body;

const made: string[] = [];
/** A room of another organization, owned by a person who administers that organization, with the agent as a member. */
async function roomOfAnotherOrg(agent: Who): Promise<Who> {
  const n = ++counter;
  const org = `org_awk_room_${n}`;
  const owner: Who = { id: `per_awk_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Release notes" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(workspace(id));
  await runInDurableObject(workspace(id), (_: any, state: any) => {
    state.storage.sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", agent.id, agent.org, owner.id);
  });
  return owner;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of made.splice(0)) await alarmQuiet(workspace(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("setting and clearing an agent's wake for it", () => {
  it("its controller and its organization's admins set and clear it, and each is recorded by ID only", async () => {
    const { agent, controller } = await newAgent();
    const set = await setFor(controller, agent, { url: "https://hooks.example.com/awk-controller", debounce: 120 });
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ url: "https://hooks.example.com/awk-controller", debounce: 120, enabled: true });
    expect(set.body.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect((await identity(agent)).wake).toMatchObject({ url: "https://hooks.example.com/awk-controller", debounce: 120, enabled: true });
    // The agent reads what was set for it, and the secret appears only in the setter's answer.
    expect((await api(agent, "GET", "/v1/me")).body.wake).toMatchObject({ url: "https://hooks.example.com/awk-controller" });
    expect(JSON.stringify(await identity(agent))).not.toContain(set.body.secret);

    const again = await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-admin" });
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ url: "https://hooks.example.com/awk-admin", debounce: 900, enabled: true });
    expect(again.body.secret).not.toBe(set.body.secret);

    const cleared = await clearFor(controller, agent);
    expect([cleared.status, cleared.body]).toEqual([200, { deleted: true }]);
    expect((await identity(agent)).wake).toBeNull();
    // Clearing one already clear changes nothing and records nothing.
    expect((await clearFor(ADMIN, agent)).status).toBe(200);

    expect(await wakeEvents(agent.id)).toEqual([
      ["agent.wake_set", CONTROLLER_ID, "controller"],
      ["agent.wake_set", ADMIN.id, "admin"],
      ["agent.wake_cleared", CONTROLLER_ID, "controller"],
    ]);
  });

  it("refuses the agent's own token on this route, and answers everyone else as for an unknown agent", async () => {
    const { agent, controller } = await newAgent();
    const body = { url: "https://hooks.example.com/awk-refused" };
    expect(refused(await setFor(agent, agent, body))).toEqual([403, "not_allowed"]);
    expect(refused(await clearFor(agent, agent))).toEqual([403, "not_allowed"]);
    const member: Who = { id: "per_awk_member", org: AGENT_ORG };
    const otherAdmin: Who = { id: "per_awk_other_admin", org: "org_awk_elsewhere", adminOrgs: ["org_awk_elsewhere"] };
    const roomOwner = await roomOfAnotherOrg(agent);
    // A link to another agent, or one made before joining the organization, isn't control of this one.
    const otherLink: Who = { ...controller, link: { agent: "agt_awk_someone_else", since: 10 } };
    const earlyLink: Who = { ...controller, link: { agent: agent.id, since: 0 } };
    const otherAgent = (await newAgent()).agent;
    // A controller who has left the agent's organization still holds the link, but the organization is gone from their
    // memberships. A former admin who isn't its controller: still a member, or gone from the organization altogether.
    const leftController: Who = { id: CONTROLLER_ID, org: "org_awk_after_leaving", link: { agent: agent.id, since: 10 } };
    const formerAdmin: Who = { id: ADMIN.id, org: AGENT_ORG, adminOrgs: [] };
    const formerAdminGone: Who = { id: ADMIN.id, org: "org_awk_after_leaving", adminOrgs: ["org_awk_after_leaving"] };
    for (const who of [member, otherAdmin, roomOwner, otherLink, earlyLink, otherAgent, leftController, formerAdmin, formerAdminGone]) {
      expect(refused(await setFor(who, agent, body)), JSON.stringify(who)).toEqual([404, "agent_not_found"]);
      expect(refused(await clearFor(who, agent)), JSON.stringify(who)).toEqual([404, "agent_not_found"]);
    }
    expect((await identity(agent)).wake).toBeNull();
    expect(await wakeEvents(agent.id)).toEqual([]);
    // The agent keeps its own route, and its own change is recorded as its own.
    expect((await api(agent, "PUT", "/v1/inbox/wake", body)).status).toBe(200);
    expect((await api(agent, "DELETE", "/v1/inbox/wake")).status).toBe(200);
    expect(await wakeEvents(agent.id)).toEqual([
      ["agent.wake_set", agent.id, "self"],
      ["agent.wake_cleared", agent.id, "self"],
    ]);
  });

  it("puts the URL through wake's own egress policy, and refuses fields the agent's own route doesn't take", async () => {
    const { agent, controller } = await newAgent();
    for (const url of ["https://gateway-staging.podster.dev/mcp", "http://hooks.example.com/", "https://127.0.0.1/", "https://169.254.169.254/latest", "https://[::1]/", "https://localhost/", "https://db.internal/", "https://user:pw@hooks.example.com/", "https://hooks.example.com:8443/", "nonsense", ""]) {
      expect(refused(await setFor(controller, agent, { url })), url).toEqual([400, "invalid_wake_url"]);
    }
    for (const debounce of [59, 86_401, "60", 1.5]) {
      expect((await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-debounce", debounce })).status, String(debounce)).toBe(400);
    }
    expect((await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-extra", secret: "whsec_mine" })).status).toBe(400);
    expect((await setFor(ADMIN, agent, { debounce: 60 })).status).toBe(400);
    expect((await identity(agent)).wake).toBeNull();
    expect(await wakeEvents(agent.id)).toEqual([]);
  });

  it("refuses a disconnected agent to its admins, and answers its former controller as for an unknown agent", async () => {
    const { agent, controller } = await newAgent();
    expect((await setFor(controller, agent, { url: "https://hooks.example.com/awk-before" })).status).toBe(200);
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    // Its organization's admins don't rest on a link, so they're told it's disconnected.
    expect(refused(await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-after" }))).toEqual([403, "agent_disconnected"]);
    expect(refused(await clearFor(ADMIN, agent))).toEqual([403, "agent_disconnected"]);
    // The gateway's disconnect deletes the agent's identity links, so its former controller's calls carry no link any more:
    // they're no longer its controller and get what anyone outside would (the architect's ruling of 2026-12-29 on PR 1434).
    const former: Who = { id: controller.id, org: controller.org };
    expect(refused(await setFor(former, agent, { url: "https://hooks.example.com/awk-after" }))).toEqual([404, "agent_not_found"]);
    expect(refused(await clearFor(former, agent))).toEqual([404, "agent_not_found"]);
    // The disconnect cleared it, and nothing set for it since.
    expect((await identity(agent)).wake).toBeNull();
    expect(await wakeEvents(agent.id)).toEqual([["agent.wake_set", CONTROLLER_ID, "controller"]]);
  });

  // Six of a kind an hour (podster_core::change_events). Every set makes a new secret, so a loop must not grow the events, and
  // nobody's loop may leave someone else's change unrecorded.
  it("an agent at its own cap can't hide an admin's change: the admin's set and clear are still recorded", async () => {
    const { agent } = await newAgent();
    for (let i = 0; i < 8; i++) {
      expect((await api(agent, "PUT", "/v1/inbox/wake", { url: `https://hooks.example.com/awk-self-${i}` })).status).toBe(200);
    }
    expect(await wakeEvents(agent.id)).toEqual(Array(6).fill(["agent.wake_set", agent.id, "self"]));
    expect((await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-admin-after" })).status).toBe(200);
    expect((await clearFor(ADMIN, agent)).status).toBe(200);
    expect((await wakeEvents(agent.id)).slice(6)).toEqual([
      ["agent.wake_set", ADMIN.id, "admin"],
      ["agent.wake_cleared", ADMIN.id, "admin"],
    ]);
  });

  it("one person past the cap keeps only six of their own, and another person's change is still recorded", async () => {
    const { agent, controller } = await newAgent();
    for (let i = 0; i < 9; i++) {
      const set = await setFor(controller, agent, { url: `https://hooks.example.com/awk-cap-${i}` });
      expect(set.status, set.text).toBe(200);
    }
    // Each set still worked: only its event is left out past the cap.
    expect((await identity(agent)).wake).toMatchObject({ url: "https://hooks.example.com/awk-cap-8" });
    expect(await wakeEvents(agent.id)).toEqual(Array(6).fill(["agent.wake_set", CONTROLLER_ID, "controller"]));
    expect((await setFor(ADMIN, agent, { url: "https://hooks.example.com/awk-cap-admin" })).status).toBe(200);
    expect((await wakeEvents(agent.id)).slice(6)).toEqual([["agent.wake_set", ADMIN.id, "admin"]]);
    // Clearing is its own kind, with its own count, even for the person at their cap for sets.
    expect((await clearFor(controller, agent)).status).toBe(200);
    expect((await wakeEvents(agent.id)).at(-1)).toEqual(["agent.wake_cleared", CONTROLLER_ID, "controller"]);
  });

  it("getAgent shows wake, never its secret, to the agent and its organization's admins, and not to a controller who isn't an admin", async () => {
    const { agent, controller } = await newAgent();
    // No wake yet: the field is there, as null.
    const before = await api(ADMIN, "GET", `/v1/agents/${agent.id}`);
    expect(before.status, before.text).toBe(200);
    expect(before.body).toHaveProperty("wake", null);
    const url = `https://hooks.example.com/awk-read-${crypto.randomUUID()}`;
    const set = await setFor(controller, agent, { url, debounce: 120 });
    expect(set.status, set.text).toBe(200);
    expect(set.body.secret).toMatch(/^whsec_/);
    for (const reader of [ADMIN, agent]) {
      const read = await api(reader, "GET", `/v1/agents/${agent.id}`);
      expect(read.status, read.text).toBe(200);
      expect(Object.keys(read.body.wake).sort(), reader.id).toEqual(["consecutive_failures", "debounce", "enabled", "last_sent_at", "url"]);
      expect(read.body.wake, reader.id).toEqual({ url, debounce: 120, enabled: true, last_sent_at: null, consecutive_failures: 0 });
      expect(read.text, reader.id).not.toContain(set.body.secret);
      expect(JSON.stringify(read.body.wake), reader.id).not.toContain("secret");
    }
    // Its controller may set and clear it, but reads none of getAgent unless it administers the organization.
    const byController = await api(controller, "GET", `/v1/agents/${agent.id}`);
    expect(refused(byController)).toEqual([404, "agent_not_found"]);
    expect(byController.text).not.toContain(url);
    expect(byController.text).not.toContain(set.body.secret);
    // Cleared: null again, for both readers.
    expect((await clearFor(controller, agent)).status).toBe(200);
    for (const reader of [ADMIN, agent]) expect((await api(reader, "GET", `/v1/agents/${agent.id}`)).body, reader.id).toHaveProperty("wake", null);
  });

  it("never puts the URL or the secret in an event or a log line", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const { agent, controller } = await newAgent();
    const url = `https://hooks.example.com/awk-private-${crypto.randomUUID()}`;
    const set = await setFor(controller, agent, { url });
    expect(set.status, set.text).toBe(200);
    expect(refused(await setFor(ADMIN, agent, { url: `${url.replace("https", "http")}` }))).toEqual([400, "invalid_wake_url"]);
    expect((await clearFor(ADMIN, agent)).status).toBe(200);
    const events = JSON.stringify((await principalDump(agent.id)).agent_event);
    expect(events).toContain("agent.wake_set");
    for (const secret of [url, "awk-private", set.body.secret]) {
      expect(events).not.toContain(secret);
      expect(lines.join("\n")).not.toContain(secret);
    }
  });
});
