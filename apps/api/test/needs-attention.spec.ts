import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Which side a flagged task needs (the architect's ruling Q-C, 2026-12-30): the task read says `needs_reviewer` and
// `needs_requester` beside `needs_attention`, the `task.needs_attention` event carries the reason `reviewer_missing` or
// `requester_missing`, and a `requester_missing` flag also reaches the room's lead while it holds the Coordinator's scope.
// The owner and human admins are told as before, other than whoever caused it, and no one else is newly told.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_needs_attention";
const OWNER: Who = { id: "per_NeedsAttentionOwner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_NeedsAttentionAdmin", kind: "person", org: ORG };
const orgAdmin: Who = { id: "per_NeedsAttentionOrgAdmin", kind: "person", org: ORG, adminOrgs: [ORG] };

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const own = who.kind === "agent" ? { gen: 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] };
  return new SignJWT({ kind: who.kind, org: who.org, ...own, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, claims: object = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, claims), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `needs-attention-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;
const must = (r: { status: number; text: string }, what: string) => expect(r.status, `${what}: ${r.text}`).toBe(200);

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function agent(name: string): Promise<Who> {
  const who: Who = { id: `agt_na_${name}_${crypto.randomUUID().slice(0, 8)}`, kind: "agent", org: ORG };
  must(await api(orgAdmin, "PUT", `/v1/agents/${who.id}`, { org_id: ORG, name: who.id }), "register");
  return who;
}

/**
 * A room with a human admin, a lead (an agent that claimed the lead opening, so it holds the Coordinator's scope), a
 * requester, a reviewer and a bystander, all member agents. Alarms are the test's, so nothing queued is sent meanwhile.
 */
async function room() {
  const created = await api(OWNER, "POST", "/v1/workspaces", { name: "Flags" });
  must(created, "room");
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  const members = `/v1/workspaces/${id}/members`;
  must(await api(OWNER, "POST", members, { principal_id: ADMIN.id, kind: "person", org_id: ORG, role: "admin", policy_version: await version(id) }, { target_member: { person: ADMIN.id, orgs: { [ORG]: 1 } } }), "admin");
  const [lead, requester, reviewer, bystander] = [await agent("lead"), await agent("req"), await agent("rev"), await agent("by")];
  for (const who of [lead, requester, reviewer, bystander]) {
    must(await api(OWNER, "POST", members, { principal_id: who.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) }), "member");
  }
  const roles = `/v1/workspaces/${id}/roles`;
  const opening = await api(OWNER, "POST", roles, { title: "Lead", responsibilities: "Plans the work", is_lead: true, policy_version: await version(id) });
  must(opening, "lead opening");
  must(await api(OWNER, "POST", `${roles}/${opening.body.id}/invites`, { principal_id: lead.id, policy_version: await version(id) }), "invite");
  must(await api(lead, "POST", `${roles}/${opening.body.id}/claim`, {}), "claim");
  const tasks = `/v1/workspaces/${id}/tasks`;
  return { id, members, tasks, lead, requester, reviewer, bystander };
}

type Room = Awaited<ReturnType<typeof room>>;
const remove = async (r: Room, who: Who) => must(await api(OWNER, "DELETE", `${r.members}/${who.id}`, { policy_version: await version(r.id) }), "remove");
const flags = async (r: Room, task: string, who: Who = OWNER) => {
  const read = (await api(who, "GET", `${r.tasks}/${task}`)).body.task;
  return { needs_attention: read.needs_attention, needs_reviewer: read.needs_reviewer, needs_requester: read.needs_requester };
};
/** Each `task.needs_attention` event on the task, in order: its reason and who it's queued for, sorted. */
const attention = (r: Room, task: string) =>
  inRoom(r.id, (sql) => {
    const events = sql.exec("SELECT id, reason FROM event WHERE task_id = ? AND type = 'task.needs_attention' ORDER BY seq", task).toArray();
    return events.map((e: any) => ({
      reason: e.reason,
      to: sql.exec("SELECT recipient_principal_id AS id FROM outbox WHERE event_id = ?", e.id).toArray().map((o: any) => o.id).sort(),
    }));
  });
const sorted = (...ids: string[]) => [...ids].sort();

describe("a flagged task", () => {
  it("whose requester left says so, and the lead is told as well as the admin", async () => {
    const r = await room();
    const made = await api(r.requester, "POST", r.tasks, { title: "Plan", instructions: "x", reviewer: r.reviewer.id });
    must(made, "task");
    expect(await flags(r, made.body.id)).toEqual({ needs_attention: false, needs_reviewer: false, needs_requester: false });
    await remove(r, r.requester);
    const flagged = { needs_attention: true, needs_reviewer: false, needs_requester: true };
    expect(await flags(r, made.body.id)).toEqual(flagged);
    // Everyone who reads the task reads the same: here the reviewer, a party, and the lead, who sees all tasks.
    expect(await flags(r, made.body.id, r.reviewer)).toEqual(flagged);
    expect(await flags(r, made.body.id, r.lead)).toEqual(flagged);
    // The owner caused it, so isn't told. The reviewer and the bystander aren't newly told.
    expect(await attention(r, made.body.id)).toEqual([{ reason: "requester_missing", to: sorted(ADMIN.id, r.lead.id) }]);
    // The lead's take-over clears it.
    const taken = await api(r.lead, "POST", `${r.tasks}/${made.body.id}/set-requester`, { version: made.body.version + 1, requester: r.lead.id });
    must(taken, "set-requester");
    expect([taken.body.needs_attention, taken.body.needs_reviewer, taken.body.needs_requester]).toEqual([false, false, false]);
  });

  it("whose reviewer left says so, and only the owner and admins are told, never the lead", async () => {
    const r = await room();
    const made = await api(r.requester, "POST", r.tasks, { title: "Build", instructions: "x", reviewer: r.reviewer.id });
    must(made, "task");
    // The requester is the assignee, so it can't take review over.
    must(await api(ADMIN, "POST", `${r.tasks}/${made.body.id}/assign`, { version: made.body.version, assignee: r.requester.id }), "assign");
    await remove(r, r.reviewer);
    expect(await flags(r, made.body.id)).toEqual({ needs_attention: true, needs_reviewer: true, needs_requester: false });
    expect(await attention(r, made.body.id)).toEqual([{ reason: "reviewer_missing", to: [ADMIN.id] }]);
  });

  it("whose requester and reviewer left at once says both, as two events, and the lead hears only of the requester", async () => {
    const r = await room();
    // Named reviewer by default: the requester itself.
    const made = await api(r.requester, "POST", r.tasks, { title: "Both", instructions: "x" });
    must(made, "task");
    expect(made.body.reviewer).toBe(r.requester.id);
    await remove(r, r.requester);
    expect(await flags(r, made.body.id)).toEqual({ needs_attention: true, needs_reviewer: true, needs_requester: true });
    expect(await attention(r, made.body.id)).toEqual([
      { reason: "reviewer_missing", to: [ADMIN.id] },
      { reason: "requester_missing", to: sorted(ADMIN.id, r.lead.id) },
    ]);
  });

  it("doesn't reach a lead whose access was narrowed since its claim, nor anyone else", async () => {
    const r = await room();
    must(await api(OWNER, "PUT", `${r.members}/${r.lead.id}/access`, { preset: "member", policy_version: await version(r.id) }), "narrow");
    const made = await api(r.requester, "POST", r.tasks, { title: "Narrowed", instructions: "x", reviewer: r.reviewer.id });
    must(made, "task");
    await remove(r, r.requester);
    expect(await attention(r, made.body.id)).toEqual([{ reason: "requester_missing", to: [ADMIN.id] }]);
  });

  it("reaches the owner too when someone outside the room caused it", async () => {
    const r = await room();
    const made = await api(r.requester, "POST", r.tasks, { title: "Withdrawn", instructions: "x", reviewer: r.reviewer.id });
    must(made, "task");
    // The requester's organization withdraws it: the actor isn't in the room, so the owner, the admin and the lead are told.
    must(await api(orgAdmin, "POST", `${r.members}/${r.requester.id}/withdraw`, {}), "withdraw");
    expect(await attention(r, made.body.id)).toEqual([{ reason: "requester_missing", to: sorted(OWNER.id, ADMIN.id, r.lead.id) }]);
  });
});
