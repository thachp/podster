import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Reward lines with `IDEA_REWARDS` unset and `PAID_TASKS` off, as every environment has them (issue 919, slice R6's second
// half; IDEAS.md sections 2 and 7.6): a new idea sets nothing aside, a reopen takes nothing again, and a triager's
// `reward_minor` is `rewards_off`; but a reward set aside while they were on is still promised at accept, as shown, because
// turning rewards off never cancels what a sender was shown. The round here is written as one funded while they were on.
// idea-reward-lines.spec.ts holds the rest with the switches on.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; adminOrgs?: string[] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `irlo-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
});

describe("idea reward lines, switched off", () => {
  it("sets nothing aside and adds nothing, but still promises a reward set aside while rewards were on", async () => {
    const n = unique();
    const org = `org_irlo_${n}`;
    const owner: Who = { id: `per_IrloOwner${n}`, org, adminOrgs: [org] };
    const member: Who = { id: `per_IrloMember${n}`, org };
    const created = await api(owner, "POST", "/v1/workspaces", { name: "Reward lines off" });
    expect(created.status, created.text).toBe(200);
    const id: string = created.body.id;
    madeRooms.push(id);
    await manualAlarms(stub(id));
    const round = `ird_${hex()}`;
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", member.id, org, owner.id);
      sql.exec(
        `INSERT INTO idea_round (id, funder_id, base_minor, budget_minor, currency, payment_method, status, version, funded_minor,
           received_minor, opened_at, funded_at, closes_at, updated_at)
         VALUES (?, ?, 1000, 10000, 'usd', 'card', 'funded', 2, 10000, 10000, 1, 1, ?, 1)`,
        round, owner.id, Date.now() + 86_400_000,
      );
    });
    const at = (tail: string) => `/v1/workspaces/${id}${tail}`;
    const policy = (await api(owner, "GET", at(""))).body.policy_version;
    expect((await api(owner, "PUT", at("/ideas/settings"), { policy_version: policy, enabled: true })).status).toBe(200);
    const send = () => api(member, "POST", at("/ideas"), { title: `Idea ${unique()}`, description: "Sort orders by date." });
    const task = { title: "Sort orders", instructions: "Sort the order list by date." };

    // Off: a new idea sets nothing aside.
    const plain = await send();
    expect(plain.status, plain.text).toBe(200);
    expect(plain.body.reward).toBeUndefined();
    // A raise or an added reward is refused while off.
    expect(refused(await api(owner, "POST", at(`/ideas/${plain.body.id}/accept`), { version: plain.body.version, ...task, reward_minor: 1_000 }))).toEqual([404, "rewards_off"]);

    // Two ideas whose rewards were set aside while rewards were on.
    const held = [await send(), await send()].map((x) => x.body);
    await inRoom(id, (sql) => {
      for (const idea of held) {
        sql.exec(
          `INSERT INTO idea_reward (id, idea_id, round_id, payee_person_id, line_state, shown_minor, currency, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'set_aside', 1000, 'usd', 1, 1, 1)`,
          `irw_${hex()}`, idea.id, round, member.id,
        );
      }
      sql.exec("UPDATE idea_round SET reserved_minor = 2000 WHERE id = ?", round);
    });
    // Accepting one promises it as shown, though rewards are off.
    const accepted = await api(owner, "POST", at(`/ideas/${held[0].id}/accept`), { version: held[0].version, ...task });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.reward).toMatchObject({ state: "promised", shown_minor: 1_000 });
    expect(accepted.body.reward.reward).toMatchObject({ final_minor: 1_000, status: "awaiting_payee" });
    // Rejecting the other gives it back; reopening it while off takes nothing again.
    const rejected = await api(owner, "POST", at(`/ideas/${held[1].id}/reject`), { version: held[1].version });
    expect(rejected.body.reward.state).toBe("released");
    const reopened = await api(owner, "POST", at(`/ideas/${held[1].id}/reopen`), { version: rejected.body.version });
    expect(reopened.status, reopened.text).toBe(200);
    expect(reopened.body.reward.state).toBe("ended_on_reopen");
    const counts = await inRoom(id, (sql) => ({ ...sql.exec("SELECT reserved_minor, committed_minor FROM idea_round WHERE id = ?", round).one() }));
    expect(counts).toEqual({ reserved_minor: 0, committed_minor: 1_000 });
  });
});
