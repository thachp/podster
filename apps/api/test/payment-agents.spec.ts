import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Funding and paying a task offered to an agent (issue 846, slice P5b; PAID-TASKS.md section 1 and the owner's ruling of
// 2026-12-04, decision 282: "only people are paid, people are owner of agents"). This file's pool switches `PAID_TASKS` on
// (vitest.config.ts). Stripe's stand-in (test/fake-stripe.ts) records every call, so "nothing was sent" is seen.
//
// - The payee is the person who controls the agent: whoever linked the credential the agent's latest command in the room
//   came with, from the gateway's assertion. An agent the room never saw act has no payee (`payee_not_ready`).
// - The agent and that person are locked together at Checkout. Only the agent accepts; the agent or the person may give it
//   back once funded (P7's way out).
// - Independence at release: neither the person, nor the agent, nor another agent the person controls approved the work.
// - Checked again at release and at confirm: an agent that changed hands or left the room sends the record to review, and
//   the new controller is never paid.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; linker?: string | null; departure?: object };
const OP: Who = { id: "per_operator_one", org: "org_pa_ops" };
const AGENT_ORG = "org_pa_agents";
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1, ...(who.linker ? { linker: { person: who.linker, since: 1 } } : {}) }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.departure ? { departure: who.departure } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `pa-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "session" | "intent" | "account", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const form = (call: { body: string }) => Object.fromEntries(new URLSearchParams(call.body));

async function nudge(object: string, type: string) {
  const event = { event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: null };
  const text = JSON.stringify(event);
  const now = Math.floor(Date.now() / 1000);
  const signed = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: event.event_id, body_sha256: await sha256(text) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": signed, "content-type": "application/json" }, body: text });
  expect(res.status).toBe(202);
}

const madeRooms: string[] = [];
const touched: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
  vi.restoreAllMocks();
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

/** A person in the agents' organization an operator approved for payouts, whose account Podster read as ready. */
async function readyPerson(): Promise<{ who: Who; account: string }> {
  const who: Who = { id: `per_PaSam${unique()}`, org: AGENT_ORG };
  touched.push(who.id);
  expect((await flag(who.id, "payouts")).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await runInDurableObject(principal(who.id), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  await script("account", { id: account, ...READY });
  expect((await api(who, "GET", "/v1/me/payouts")).body.readiness).toBe("ready");
  return { who, account };
}

/** A new agent in the agents' organization, registered, whose credential `linker` linked (none when null). */
async function newAgent(linker: string | null): Promise<Who> {
  const agent: Who = { id: `agt_pa_${unique()}`, org: AGENT_ORG, kind: "agent", linker };
  const registrar: Who = { id: "per_pa_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
  expect(res.status).toBe(200);
  return agent;
}

type Room = { id: string; owner: Who; admin: Who; sam: Who; account: string; agent: Who; ledger: string };
/** A private room whose owner pays, with a human admin, Sam (ready for payouts, a member) and Sam's agent, a member. */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_pa_${n}`;
  const owner: Who = { id: `per_PaOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid agent work" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_PaAdmin${n}`, org };
  const { who: sam, account } = await readyPerson();
  const agent = await newAgent(sam.id);
  const ledger = `pa_ledger_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string, tasks: string) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    };
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'admin', ?, 1)", admin.id, admin.org, owner.id);
    add(sam, "person", "member", "all_create");
    add(agent, "agent", "member", "all_create");
    sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
    sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
  });
  touched.push(ledger);
  return { id, owner, admin, sam, account, agent, ledger };
}

/** Another agent in the room, a member, whose credential `linker` linked. */
async function addAgent(r: Room, linker: string | null): Promise<Who> {
  const agent = await newAgent(linker);
  await inRoom(r.id, (sql) => {
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", agent.id, agent.org, r.owner.id);
    sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", agent.id, r.owner.id);
  });
  return agent;
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE task_id = ?", task).toArray()[0] }) as any);
const lockRow = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("SELECT agent_id FROM task_payment_agent WHERE payment_id = ?", pay).toArray().map((x: any) => ({ ...x })));
const sessions = async (pay: string) => (await stripeCalls("path=/v1/checkout/sessions")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const transfers = async (pay: string) => (await stripeCalls("path=/v1/transfers")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const task = async (r: Room, id: string) => (await api(r.owner, "GET", at(r, `/tasks/${id}`))).body.task;
const release = (r: Room, id: string, version: number, who: Who = r.owner) => api(who, "POST", at(r, `/tasks/${id}/payment/release`), { version });
const confirm = (pay: string, version: number) => api(OP, "POST", `/v1/operator/payments/${pay}/confirm`, { version });

/** Any command by `agent` in the room, which records who controls it: here, a task it creates. */
async function acts(r: Room, agent: Who) {
  const made = await api(agent, "POST", at(r, "/tasks"), { title: "Note to self", instructions: "Nothing to do." });
  expect(made.status, made.text).toBe(200);
}

/** A no-code task the owner offers to `assignee` and budgets. Answers the task, its version and the record. */
async function budgeted(r: Room, assignee: Who = r.agent, reviewer: Who = r.admin, amount = 2500) {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: assignee.id, reviewer: reviewer.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  const set = await api(r.owner, "PUT", at(r, `/tasks/${made.body.id}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  return { task: made.body.id as string, taskVersion: made.body.version as number, pay: set.body.id as string, version: set.body.version as number };
}

/** Checkout opened and the card payment read as succeeded: funded. */
async function fund(r: Room, b: { task: string; pay: string; version: number }, amount = 2500) {
  const open = await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version });
  expect(open.status, open.text).toBe(200);
  const session = (await row(r, b.task)).checkout_session_id as string;
  const intent = `pi_pa${unique()}`;
  const charge = `ch_pa${unique()}`;
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount, currency: "usd" });
  await nudge(session, "checkout.session.completed");
  await alarmPass(stub(r.id));
  expect((await row(r, b.task)).status).toBe("funded");
  return { intent, charge };
}

/** A funded task the agent accepted, submitted and `reviewer` approved. */
async function completed(r: Room, reviewer: Who = r.admin) {
  await acts(r, r.agent);
  const b = await budgeted(r, r.agent, reviewer);
  const paid = await fund(r, b);
  const accepted = await api(r.agent, "POST", at(r, `/tasks/${b.task}/accept`), { version: b.taskVersion });
  expect(accepted.status, accepted.text).toBe(200);
  const submitted = await api(r.agent, "POST", at(r, `/tasks/${b.task}/submit`), { version: accepted.body.version, note: "Done." });
  expect(submitted.status, submitted.text).toBe(200);
  const verified = await api(reviewer, "POST", at(r, `/tasks/${b.task}/verify`), { submission_no: 1 });
  expect([verified.status, verified.body?.status], verified.text).toEqual([200, "completed"]);
  return { ...b, ...paid };
}

describe("funding a task offered to an agent", () => {
  it("pays the person who controls the agent, as the room recorded them from the agent's own command", async () => {
    const r = await room();
    const b = await budgeted(r);
    // The agent never acted here, so nobody can be named: not funded, and nothing sent to Stripe.
    expect((await api(r.owner, "GET", at(r, `/tasks/${b.task}/payment`))).body).toMatchObject({ payee_id: null, payee_agent_id: null, prospective_payee_id: null });
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version }))).toEqual([409, "payee_not_ready"]);
    expect(await sessions(b.pay)).toEqual([]);
    // Once it acts under Sam's credential, Sam is who would be paid.
    await acts(r, r.agent);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT person_id FROM agent_controller WHERE agent_id = ?", r.agent.id).one().person_id)).toBe(r.sam.id);
    expect((await api(r.owner, "GET", at(r, `/tasks/${b.task}/payment`))).body).toMatchObject({ payee_id: null, prospective_payee_id: r.sam.id });
    await fund(r, b);
    const held = await row(r, b.task);
    expect(held).toMatchObject({ payee_person_id: r.sam.id, payee_account_id: r.account });
    expect(await lockRow(r, b.pay)).toEqual([{ agent_id: r.agent.id }]);
    // The pilot's ledger counts the person, never the agent.
    const reserved = await runInDurableObject(principal(r.ledger), (_: any, state: any) => state.storage.sql.exec("SELECT payee_person_id FROM payment_ledger WHERE payment_id = ?", b.pay).one().payee_person_id);
    expect(reserved).toBe(r.sam.id);
    const read = (await api(r.owner, "GET", at(r, `/tasks/${b.task}/payment`))).body;
    expect(read).toMatchObject({ status: "funded", payee_id: r.sam.id, payee_agent_id: r.agent.id, prospective_payee_id: null });
    // Sam reads the record as its payee; the agent learns only that it's paid and funded.
    expect((await api(r.sam, "GET", at(r, `/tasks/${b.task}/payment`))).body.payee_id).toBe(r.sam.id);
    expect(refused(await api(r.agent, "GET", at(r, `/tasks/${b.task}/payment`)))).toEqual([403, "person_only"]);
    expect((await api(r.agent, "GET", at(r, `/tasks/${b.task}`))).body.payment).toEqual({ paid: true, funded: true });
    // The task is the agent's: Sam doesn't accept for it, nobody else is offered it, and the agent accepts.
    expect(refused(await api(r.sam, "POST", at(r, `/tasks/${b.task}/accept`), { version: b.taskVersion }))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${b.task}/assign`), { version: b.taskVersion, assignee: r.sam.id }))).toEqual([409, "payment_locked"]);
    expect((await api(r.agent, "POST", at(r, `/tasks/${b.task}/accept`), { version: b.taskVersion })).status).toBe(200);
  });

  it("refuses when nobody linked the agent's credential, the payer controls it, or its person isn't ready or has left its organization", async () => {
    const r = await room();
    // A credential that names nobody takes the record away.
    const unlinked = await addAgent(r, null);
    await acts(r, unlinked);
    const a = await budgeted(r, unlinked);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${a.task}/payment/checkout`), { version: a.version }))).toEqual([409, "payee_not_ready"]);
    await acts(r, r.agent);
    await acts(r, { ...r.agent, linker: null });
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM agent_controller WHERE agent_id = ?", r.agent.id).one().n)).toBe(0);
    // The payer's own agent: no self-payment.
    const owners = await addAgent(r, r.owner.id);
    await acts(r, owners);
    const b = await budgeted(r, owners);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version }))).toEqual([403, "self_payment"]);
    // A person no operator approved for payouts.
    const nobody: Who = { id: `per_PaNobody${unique()}`, org: AGENT_ORG };
    const theirs = await addAgent(r, nobody.id);
    await acts(r, theirs);
    const c = await budgeted(r, theirs);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${c.task}/payment/checkout`), { version: c.version }))).toEqual([409, "payee_not_ready"]);
    // Sam left the agents' organization since linking the agent: nobody is paid for its work.
    const { who: leaver } = await readyPerson();
    const left = await addAgent(r, leaver.id);
    await acts(r, left);
    const d = await budgeted(r, left);
    const gone = await api({ ...leaver, departure: { person: leaver.id, org: AGENT_ORG, left_at: Date.now() } }, "POST", "/v1/org-departures", {});
    expect(gone.status, gone.text).toBe(200);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${d.task}/payment/checkout`), { version: d.version }))).toEqual([409, "payee_not_ready"]);
    for (const x of [a, b, c, d]) expect(await sessions(x.pay)).toEqual([]);
  });
});

describe("what changes while the checks run", () => {
  /** A change the room applies at the start of the checkout's transaction, as if it landed while the checks awaited. */
  const meanwhile = (r: Room, statement: string) => inRoom(r.id, (sql) => {
    sql.exec("CREATE TABLE test_checkout_between (statement TEXT)");
    sql.exec("INSERT INTO test_checkout_between (statement) VALUES (?)", statement);
  });

  it("refuses version_conflict, locking nothing, when the task goes to someone else during the checks", async () => {
    const r = await room();
    const { who: other } = await readyPerson();
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", other.id, other.org, r.owner.id));
    const b = await budgeted(r, r.sam);
    await meanwhile(r, `UPDATE task SET assignee_id = '${other.id}' WHERE id = '${b.task}'`);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version }))).toEqual([409, "version_conflict"]);
    expect(await row(r, b.task)).toMatchObject({ status: "budgeted", payee_person_id: null });
    expect(await sessions(b.pay)).toEqual([]);
  });

  it("refuses version_conflict, locking nothing, when the agent's controller changes during the checks", async () => {
    const r = await room();
    await acts(r, r.agent);
    const b = await budgeted(r);
    const { who: alex } = await readyPerson();
    await meanwhile(r, `UPDATE agent_controller SET person_id = '${alex.id}' WHERE agent_id = '${r.agent.id}'`);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version }))).toEqual([409, "version_conflict"]);
    expect(await row(r, b.task)).toMatchObject({ status: "budgeted", payee_person_id: null });
    expect(await lockRow(r, b.pay)).toEqual([]);
    expect(await sessions(b.pay)).toEqual([]);
  });
});

describe("the way out for an agent's paid task", () => {
  it("lets the agent, or the person paid for its work, give it back once funded, never while Checkout is open", async () => {
    const r = await room();
    await acts(r, r.agent);
    const b = await budgeted(r);
    const open = await api(r.owner, "POST", at(r, `/tasks/${b.task}/payment/checkout`), { version: b.version });
    expect(open.status, open.text).toBe(200);
    expect(refused(await api(r.sam, "POST", at(r, `/tasks/${b.task}/decline`), { version: b.taskVersion, reason: "Too busy" }))).toEqual([409, "payment_locked"]);
    // Funded: Sam declines for the agent, and the record is held for review.
    const session = (await row(r, b.task)).checkout_session_id as string;
    const intent = `pi_pa${unique()}`;
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await script("intent", { id: intent, status: "succeeded", latest_charge: `ch_pa${unique()}`, amount: 2500, currency: "usd" });
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    expect(refused(await api(r.admin, "POST", at(r, `/tasks/${b.task}/decline`), { version: b.taskVersion, reason: "No" }))).toEqual([403, "not_allowed"]);
    const declined = await api(r.sam, "POST", at(r, `/tasks/${b.task}/decline`), { version: b.taskVersion, reason: "Too busy" });
    expect(declined.status, declined.text).toBe(200);
    expect(await row(r, b.task)).toMatchObject({ status: "needs_review", review_reason: "payee_declined", payee_person_id: r.sam.id });

    // The agent itself gives back what it accepted.
    const c = await budgeted(r);
    await fund(r, c);
    const accepted = await api(r.agent, "POST", at(r, `/tasks/${c.task}/accept`), { version: c.taskVersion });
    expect(accepted.status, accepted.text).toBe(200);
    const given = await api(r.agent, "POST", at(r, `/tasks/${c.task}/release`), { version: accepted.body.version, reason: "Can't finish" });
    expect(given.status, given.text).toBe(200);
    expect(await row(r, c.task)).toMatchObject({ status: "needs_review", review_reason: "payee_released" });

    // The agent removed from the room is the payee leaving.
    const d = await budgeted(r);
    await fund(r, d);
    const policy = (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version;
    const left = await api(r.owner, "DELETE", `/v1/workspaces/${r.id}/members/${r.agent.id}`, { policy_version: policy });
    expect(left.status, left.text).toBe(200);
    expect(await row(r, d.task)).toMatchObject({ status: "needs_review", review_reason: "payee_left", payee_person_id: r.sam.id });
  });
  it("forgets who controlled an agent once it leaves, and the person can't give back an agent that changed hands", async () => {
    const r = await room();
    await acts(r, r.agent);
    const b = await budgeted(r);
    await fund(r, b);
    const { who: alex } = await readyPerson();
    await acts(r, { ...r.agent, linker: alex.id });
    expect(refused(await api(r.sam, "POST", at(r, `/tasks/${b.task}/decline`), { version: b.taskVersion, reason: "Too busy" }))).toEqual([403, "not_allowed"]);
    const policy = (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version;
    expect((await api(r.owner, "DELETE", `/v1/workspaces/${r.id}/members/${r.agent.id}`, { policy_version: policy })).status).toBe(200);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM agent_controller WHERE agent_id = ?", r.agent.id).one().n)).toBe(0);
  });
});

describe("releasing an agent's paid task", () => {
  it("is refused when Sam, or another agent Sam controls, approved the work", async () => {
    const r = await room();
    const bySam = await completed(r, r.sam);
    expect(refused(await release(r, bySam.task, (await row(r, bySam.task)).version))).toEqual([403, "self_review"]);
    const samsOther = await addAgent(r, r.sam.id);
    const byOther = await completed(r, samsOther);
    expect(refused(await release(r, byOther.task, (await row(r, byOther.task)).version))).toEqual([403, "self_review"]);
    for (const x of [bySam, byOther]) expect((await row(r, x.task)).status).toBe("funded");
  });

  it("sends the record to review, nothing released, when the agent changed hands before the release", async () => {
    const r = await room();
    const f = await completed(r);
    const { who: other } = await readyPerson();
    await acts(r, { ...r.agent, linker: other.id });
    const asked = await release(r, f.task, (await row(r, f.task)).version);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ status: "needs_review", review_reason: "payee_control_changed", payee_id: r.sam.id, release_approved_at: null });
    // It's never taken back to funded: an operator refunds it.
    const resumed = await api(OP, "POST", `/v1/operator/payments/${f.pay}/resume`, { version: asked.body.version, reason: "reviewed" });
    expect(resumed.status).not.toBe(200);
    expect(await transfers(f.pay)).toEqual([]);
  });

  it("sends the record to review when control went to someone else and back again after funding", async () => {
    const r = await room();
    const f = await completed(r);
    const { who: alex } = await readyPerson();
    await acts(r, { ...r.agent, linker: alex.id });
    await acts(r, r.agent);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT person_id FROM agent_controller WHERE agent_id = ?", r.agent.id).one().person_id)).toBe(r.sam.id);
    const asked = await release(r, f.task, (await row(r, f.task)).version);
    expect(asked.body).toMatchObject({ status: "needs_review", review_reason: "payee_control_changed", payee_id: r.sam.id });
    expect(await transfers(f.pay)).toEqual([]);
  });

  it("still pays Sam when Sam links a second credential to the agent after funding and it acts under that", async () => {
    const r = await room();
    const f = await completed(r);
    // The same person, a newer link: `since` changes, the controller doesn't.
    const second = async () => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ kind: "agent", org: r.agent.org, gen: 1, linker: { person: r.sam.id, since: 2 } })
        .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(r.agent.id).setAudience("podster-api")
        .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
    };
    const made = await SELF.fetch(`https://api.internal${at(r, "/tasks")}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": `pa-key-${unique()}`, "x-podster-assertion": await second() }, body: JSON.stringify({ title: "Note", instructions: "Nothing." }) });
    expect(made.status).toBe(200);
    expect(await inRoom(r.id, (sql) => ({ ...sql.exec("SELECT person_id, since FROM agent_controller WHERE agent_id = ?", r.agent.id).one() }))).toEqual({ person_id: r.sam.id, since: 2 });
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT control_changed_at FROM task_payment_agent WHERE payment_id = ?", f.pay).one().control_changed_at)).toBeNull();
    const asked = await release(r, f.task, (await row(r, f.task)).version);
    expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);
    const done = await confirm(f.pay, asked.body.version);
    expect([done.status, done.body?.status], done.text).toEqual([200, "transferred"]);
    expect(form((await transfers(f.pay))[0])).toMatchObject({ destination: r.account });
  });

  it("pays Sam's account on confirm, and holds it for review when the agent changed hands after the release", async () => {
    const r = await room();
    const f = await completed(r);
    const asked = await release(r, f.task, (await row(r, f.task)).version);
    expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);
    const done = await confirm(f.pay, asked.body.version);
    expect([done.status, done.body?.status], done.text).toEqual([200, "transferred"]);
    const [made] = await transfers(f.pay);
    expect(form(made)).toMatchObject({ destination: r.account, source_transaction: f.charge, transfer_group: f.pay });

    const g = await completed(r);
    const approved = await release(r, g.task, (await row(r, g.task)).version);
    expect(approved.body?.status, approved.text).toBe("release_approved");
    const { who: other } = await readyPerson();
    await acts(r, { ...r.agent, linker: other.id });
    const held = await confirm(g.pay, approved.body.version);
    expect(held.status, held.text).toBe(200);
    expect(held.body).toMatchObject({ status: "needs_review", review_reason: "payee_control_changed", payee_id: r.sam.id });
    expect(await transfers(g.pay)).toEqual([]);
  });
});
