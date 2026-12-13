import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { type Env, type RateLimit } from "../src/index";

// The organization routes the gateway answers itself refuse a body field they don't name with `invalid_argument`
// (architect 2026-12-13), but only after their own checks: whoever may not act, or holds a wrong or used invitation link,
// gets the same answer with or without one, so the extra field tells them nothing new.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: Person | { cookie: string }, method: string, path: string, body?: unknown) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = await res.json<any>();
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}
async function signUp(name = "Test person"): Promise<Person> {
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id };
}
const newOrg = async (who: Person, name = "Acme") => (await dash(who, "POST", "/orgs", { name })).body.id as string;
const invite = async (who: Person, org: string, role = "member") => {
  const res = await dash(who, "POST", `/orgs/${org}/invitations`, { role });
  expect(res.status).toBe(200);
  return res.body as { id: string; token: string };
};
async function joined(admin: Person, org: string) {
  const person = await signUp();
  expect((await dash(person, "POST", "/org-invitations/accept", { token: (await invite(admin, org)).token })).status).toBe(200);
  return person;
}
const roleIn = async (who: Person, org: string) => (await dash(who, "GET", "/orgs")).body.organizations.find((o: any) => o.id === org)?.role;
const pendingInvitations = async (admin: Person, org: string) => (await dash(admin, "GET", `/orgs/${org}/invitations`)).body.invitations.length as number;

/** The same refusal, status, code and whole answer, for a body as it should be and the same body with a field it doesn't name. */
async function sameRefusal(send: (body: Record<string, unknown>) => Promise<{ status: number; body: unknown; code?: string }>, body: Record<string, unknown>, expected: [number, string]) {
  const plain = await send(body);
  const extra = await send({ ...body, invited_org_id: "org_other" });
  expect([plain.status, plain.code]).toEqual(expected);
  expect([extra.status, extra.code, extra.body]).toEqual([plain.status, plain.code, plain.body]);
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("an organization's closed bodies", () => {
  const ownOrgs = async (who: Person) => (await dash(who, "GET", "/orgs")).body.organizations.map((o: any) => o.id).sort() as string[];

  it("refuses an unnamed field, or a body that isn't an object, when creating an organization, and creates nothing", async () => {
    const person = await signUp();
    const before = await ownOrgs(person);
    for (const body of [{ name: "Acme", slug: "acme" }, { name: "Acme", invited_org_id: "org_other" }, ["Acme"], "Acme"]) {
      const refused = await dash(person, "POST", "/orgs", body);
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    }
    expect(await ownOrgs(person)).toEqual(before);
    const made = await dash(person, "POST", "/orgs", { name: "  Acme  " });
    expect([made.status, made.body]).toEqual([200, { id: expect.stringMatching(/^org_/), name: "Acme", role: "admin" }]);
  });

  it("writes no missing Personal organization for a refused create, and writes it first for one that passes", async () => {
    const person = await signUp();
    // As a sign-up that failed partway leaves someone: no Personal organization of their own.
    await e.DB.batch([
      e.DB.prepare("DELETE FROM org_member WHERE person_id = ?").bind(person.id),
      e.DB.prepare("DELETE FROM organization WHERE created_by = ? AND personal = 1").bind(person.id),
    ]);
    const owned = async () => (await e.DB.prepare("SELECT personal FROM organization WHERE created_by = ? ORDER BY created_at, personal DESC").bind(person.id).all<{ personal: number }>()).results.map((o) => o.personal);
    for (const body of [{ name: "Acme", slug: "acme" }, ["Acme"], { name: "   " }]) {
      const refused = await dash(person, "POST", "/orgs", body);
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    }
    expect(await owned()).toEqual([]);
    expect((await dash(person, "POST", "/orgs", { name: "Acme" })).status).toBe(200);
    expect(await owned()).toEqual([1, 0]);
  });

  it("answers whoever creating an organization refuses the same with or without an unnamed field", async () => {
    const person = await signUp();
    const before = await ownOrgs(person);
    const post = (headers: Record<string, string>) => async (body: Record<string, unknown>) => {
      const res = await call("/api/orgs", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      const parsed = await res.json<any>();
      return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
    };
    // Signed out, from another site, or with a name that's no name at all: the same answer either way.
    await sameRefusal(post({ origin: BASE }), { name: "Acme" }, [401, "sign_in_required"]);
    await sameRefusal(post({ cookie: person.cookie, origin: "https://elsewhere.test" }), { name: "Acme" }, [403, "not_allowed"]);
    await sameRefusal(post({ cookie: person.cookie }), { name: "Acme" }, [403, "not_allowed"]);
    await sameRefusal(post({ cookie: person.cookie, origin: BASE }), { name: "   " }, [400, "invalid_argument"]);
    await sameRefusal(post({ cookie: person.cookie, origin: BASE }), { name: "x".repeat(201) }, [400, "invalid_argument"]);
    // Over either limit: the 429 comes first, with or without the field.
    const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
    for (const limited of [["RL_SENSITIVE", "create-org:"], ["RL_PERSON", "person:"]] as const) {
      const keys: string[] = [];
      const fake: RateLimit = { limit: async ({ key }) => (keys.push(key), { success: !key.startsWith(limited[1]) }) };
      const send = async (body: Record<string, unknown>) => {
        const request = new Request(`${BASE}/api/orgs`, { method: "POST", headers: { cookie: person.cookie, origin: BASE, "content-type": "application/json" }, body: JSON.stringify(body) });
        const res = await worker.fetch(request, { ...e, [limited[0]]: fake } as never, ctx);
        expect(res.headers.get("retry-after")).toBe("60");
        const parsed = await res.json<any>();
        return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
      };
      await sameRefusal(send, { name: "Acme" }, [429, "rate_limited"]);
      expect(keys.filter((key) => key.startsWith(limited[1]))).toHaveLength(2);
    }
    expect(await ownOrgs(person)).toEqual(before);
  });

  it("refuses an unnamed field when an admin changes a role, and leaves the role as it was", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const member = await joined(admin, org);
    const refused = await dash(admin, "PUT", `/orgs/${org}/members/${member.id}`, { role: "admin", note: "x" });
    expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    expect(await roleIn(member, org)).toBe("member");
    expect((await dash(admin, "PUT", `/orgs/${org}/members/${member.id}`, { role: "admin" })).status).toBe(200);
  });

  it("answers whoever may not change a role the same with or without an unnamed field", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const member = await joined(admin, org);
    const outsider = await signUp();
    const put = (who: Person, path: string) => (body: Record<string, unknown>) => dash(who, "PUT", path, body);
    await sameRefusal(put(outsider, `/orgs/${org}/members/${member.id}`), { role: "admin" }, [404, "not_found"]);
    await sameRefusal(put(outsider, `/orgs/org_${crypto.randomUUID().replaceAll("-", "")}/members/${member.id}`), { role: "admin" }, [404, "not_found"]);
    await sameRefusal(put(member, `/orgs/${org}/members/${member.id}`), { role: "admin" }, [403, "not_allowed"]);
    await sameRefusal(put(admin, `/orgs/${admin.personal}/members/${admin.id}`), { role: "member" }, [403, "personal_organization"]);
  });

  it("refuses an unnamed field, or a body that isn't an object, when an admin invites, and creates nothing", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    for (const body of [{ role: "member", invited_org_id: "org_other" }, { work_role_id: "role_x" }, ["member"]]) {
      const refused = await dash(admin, "POST", `/orgs/${org}/invitations`, body);
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    }
    expect(await pendingInvitations(admin, org)).toBe(0);
    // No body still means a member's invitation.
    expect((await dash(admin, "POST", `/orgs/${org}/invitations`)).body.role).toBe("member");
    expect((await dash(admin, "POST", `/orgs/${org}/invitations`, {})).body.role).toBe("member");
  });

  it("answers whoever may not invite the same with or without an unnamed field", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const member = await joined(admin, org);
    const outsider = await signUp();
    const post = (who: Person, path: string) => (body: Record<string, unknown>) => dash(who, "POST", path, body);
    await sameRefusal(post(outsider, `/orgs/${org}/invitations`), { role: "member" }, [404, "not_found"]);
    await sameRefusal(post(member, `/orgs/${org}/invitations`), { role: "member" }, [403, "not_allowed"]);
    await sameRefusal(post(admin, `/orgs/${admin.personal}/invitations`), { role: "member" }, [403, "personal_organization"]);
    expect(await pendingInvitations(admin, org)).toBe(0);
  });

  it("refuses an unnamed field to a link's holder when previewing or accepting, and the link stays usable", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const { token } = await invite(admin, org);
    const person = await signUp();
    for (const step of ["preview", "accept"]) {
      const refused = await dash(person, "POST", `/org-invitations/${step}`, { token, org_id: org });
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    }
    expect(await roleIn(person, org)).toBeUndefined();
    expect((await dash(person, "POST", "/org-invitations/preview", { token })).body.org_id).toBe(org);
    expect((await dash(person, "POST", "/org-invitations/accept", { token })).body).toEqual({ org_id: org, role: "member" });
  });

  it("answers a wrong, unknown or used link the same with or without an unnamed field", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const { token, id } = await invite(admin, org);
    const person = await signUp();
    const post = (step: string) => (body: Record<string, unknown>) => dash(person, "POST", `/org-invitations/${step}`, body);
    for (const step of ["preview", "accept"]) {
      for (const wrong of [`${token}x`, `${id}.${"0".repeat(64)}`, `oin_${crypto.randomUUID().replaceAll("-", "")}.secret`, "not-a-token", 5]) {
        await sameRefusal(post(step), { token: wrong }, [404, "invitation_not_found"]);
      }
    }
    expect((await post("accept")({ token })).status).toBe(200);
    for (const step of ["preview", "accept"]) await sameRefusal(post(step), { token }, [404, "invitation_not_found"]);
  });

  it("refuses an unnamed field when deleting only to someone who may delete, and deletes nothing", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const refused = await dash(admin, "POST", `/orgs/${org}/delete`, { confirm_name: "Acme", keep_rooms: true });
    expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    expect(await e.DB.prepare(`SELECT 1 AS n FROM org_deletion WHERE org_id = ?`).bind(org).first()).toBeNull();
    expect(await roleIn(admin, org)).toBe("admin");
  });

  it("answers whoever may not delete the same with or without an unnamed field", async () => {
    const admin = await signUp();
    const org = await newOrg(admin);
    const member = await joined(admin, org);
    const second = await signUp();
    expect((await dash(second, "POST", "/org-invitations/accept", { token: (await invite(admin, org, "admin")).token })).status).toBe(200);
    const outsider = await signUp();
    const del = (who: Person, path: string) => (body: Record<string, unknown>) => dash(who, "POST", path, body);
    await sameRefusal(del(outsider, `/orgs/${org}/delete`), { confirm_name: "Acme" }, [404, "not_found"]);
    await sameRefusal(del(outsider, `/orgs/org_${crypto.randomUUID().replaceAll("-", "")}/delete`), { confirm_name: "Acme" }, [404, "not_found"]);
    await sameRefusal(del(member, `/orgs/${org}/delete`), { confirm_name: "Acme" }, [403, "not_allowed"]);
    // An admin who isn't its creator, while another admin remains, may not delete it either.
    await sameRefusal(del(second, `/orgs/${org}/delete`), { confirm_name: "Acme" }, [403, "not_allowed"]);
    await sameRefusal(del(admin, `/orgs/${admin.personal}/delete`), { confirm_name: "Personal" }, [403, "personal_organization"]);
    expect(await e.DB.prepare(`SELECT 1 AS n FROM org_deletion WHERE org_id = ?`).bind(org).first()).toBeNull();
    // A delete someone else started is under way: its creator, and anyone else in it, gets the same 409 either way.
    await e.DB.prepare(`INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) VALUES (?, ?, ?, 'pending', 1, 1)`).bind(org, second.id, unique("k")).run();
    for (const who of [admin, member]) await sameRefusal(del(who, `/orgs/${org}/delete`), { confirm_name: "Acme" }, [409, "organization_deleting"]);
    await sameRefusal(del(outsider, `/orgs/${org}/delete`), { confirm_name: "Acme" }, [404, "not_found"]);
    // The one whose delete it is gets the field refused, and the lock is left as it was.
    const own = await dash(second, "POST", `/orgs/${org}/delete`, { confirm_name: "Acme", keep_rooms: true });
    expect([own.status, own.code]).toEqual([400, "invalid_argument"]);
    expect(await e.DB.prepare(`SELECT actor_id, state FROM org_deletion WHERE org_id = ?`).bind(org).first()).toEqual({ actor_id: second.id, state: "pending" });
  });
});
