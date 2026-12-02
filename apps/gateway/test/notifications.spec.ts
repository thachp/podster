import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/index";

// Issue 790: a signed-in person's own notifications pass through the dashboard to the API, which decides everything:
// whose items they are, from the session alone, and whether each item's room still lets them see it.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string; email: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k"), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}
async function signUp(name: string): Promise<Person> {
  const email = `${unique("p")}@example.test`;
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id, email };
}
const verify = (who: Person) => e.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(who.id.slice("per_".length)).run();

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("a person's notifications through the dashboard (issue 790)", () => {
  it("lists the person's own review request, marks it done from our origin only, and shows nobody else anything", async () => {
    const [owner, doer, outsider] = [await signUp("Ada Owner"), await signUp("Long Doer"), await signUp("Nobody Outside")];
    const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Order tracker" })).body.id as string;
    const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const invited = await dash(owner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: version, invitee: { kind: "person", email: doer.email } });
    expect(invited.status, invited.text).toBe(200);
    await verify(doer);
    expect((await dash(doer, "POST", "/v1/invitations/accept", { token: invited.body.token, org_id: doer.personal })).status).toBe(200);

    const tasks = `/v1/workspaces/${room}/tasks`;
    const created = await dash(owner, "POST", tasks, { title: "Bigger buttons", instructions: "On the order form", assignee: doer.id });
    expect(created.status, created.text).toBe(200);
    const accepted = await dash(doer, "POST", `${tasks}/${created.body.id}/accept`, { version: created.body.version });
    expect(accepted.status, accepted.text).toBe(200);
    expect((await dash(doer, "POST", `${tasks}/${created.body.id}/submit`, { version: accepted.body.version, note: "Ready" })).status).toBe(200);

    // The room delivers on its own alarm; the owner reviews, so the owner gets the request.
    const item = await vi.waitFor(async () => {
      const page = await dash(owner, "GET", "/v1/notifications");
      expect(page.status, page.text).toBe(200);
      const found = (page.body.items as any[]).find((i) => i.workspace_id === room);
      expect(found).toBeDefined();
      return found;
    }, { timeout: 10_000, interval: 50 });
    expect(item).toMatchObject({ kind: "review_request", task_id: created.body.id, actor_id: doer.id, read: false, done: false });
    // IDs only: no title from the task.
    expect(JSON.stringify(item)).not.toContain("Bigger buttons");

    for (const who of [doer, outsider]) expect(((await dash(who, "GET", "/v1/notifications")).body.items as any[]).map((i) => i.id)).not.toContain(item.id);

    // A change needs our own origin, as every dashboard change does.
    const elsewhere = await dash(owner, "POST", "/v1/notifications/mark", { ids: [item.id], done: true }, { origin: "https://evil.test" });
    expect(elsewhere.status).toBe(403);
    // Someone else's mark finds nothing.
    expect((await dash(outsider, "POST", "/v1/notifications/mark", { ids: [item.id], done: true })).body).toEqual({ items: [] });
    const done = await dash(owner, "POST", "/v1/notifications/mark", { ids: [item.id], done: true });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ items: [{ id: item.id, read: true, done: true }] });
    // The task still waits for review.
    expect((await dash(owner, "GET", `${tasks}/${created.body.id}`)).body.task.status).toBe("submitted");
  });
});
