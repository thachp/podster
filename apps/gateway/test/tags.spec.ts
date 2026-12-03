import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/index";
import { allowedPassthrough } from "../src/index";
import { contractPage, contractPreview, contractView } from "../src/public/reads";

// A room's tags (issue 782, ruling 3 of 2026-12-01) through the gateway: a person's passthrough carries the change and the
// reads to the API, which alone decides who may change them. The public room page's field filter has no place for them;
// Explore's entries and suggestions carry them beside the view (issue 838, ruling 10 of 2026-12-02), as strings only.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string; email: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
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

describe("a room's tags through the gateway", () => {
  it("are changed by the room's owner through the passthrough and read back with the brief, and a guest is refused", async () => {
    expect(allowedPassthrough("/v1/workspaces/ws_1/tags")).toBe(true);
    const [owner, guest] = [await signUp("Ada Owner"), await signUp("Long Guest")];
    const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Tagged" })).body.id as string;
    const version = async () => (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const invited = await dash(owner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: await version(), invitee: { kind: "person", email: guest.email } });
    expect(invited.status, invited.text).toBe(200);
    await verify(guest);
    expect((await dash(guest, "POST", "/v1/invitations/accept", { token: invited.body.token, org_id: guest.personal })).status).toBe(200);

    const set = await dash(owner, "PUT", `/v1/workspaces/${room}/tags`, { policy_version: await version(), tags: [" Rust ", "API", "rust"] });
    expect(set.status, set.text).toBe(200);
    expect(set.body).toEqual({ tags: ["rust", "api"] });
    for (const who of [owner, guest]) {
      expect((await dash(who, "GET", `/v1/workspaces/${room}`)).body.tags).toEqual(["rust", "api"]);
      expect((await dash(who, "GET", `/v1/workspaces/${room}/brief`)).body.tags).toEqual(["rust", "api"]);
    }
    // The guest reads them, but only those who may change the brief may change them: Rust decides, not the gateway.
    const refused = await dash(guest, "PUT", `/v1/workspaces/${room}/tags`, { policy_version: await version(), tags: ["mine"] });
    expect([refused.status, refused.body.error?.code]).toEqual([403, "not_allowed"]);
    expect((await dash(owner, "GET", `/v1/workspaces/${room}`)).body.tags).toEqual(["rust", "api"]);
  });

  it("never pass the room page's field filter, even if the API sent them", () => {
    const view = { handle: "pub_0", published_on: "2026-12-01", tags: ["top"], content: { name: "Room", goal: "g", tags: ["leak"], openings: [{ id: "r", tags: ["x"] }] } };
    const filtered = contractView(view);
    expect(JSON.stringify(filtered)).not.toContain("tags");
  });

  it("reach Explore's entries, suggestions and preview beside the view, as strings only", () => {
    const view = { handle: "pub_0", published_on: "2026-12-01", tags: ["rust", 7, { x: 1 }, null, "api"], content: { name: "Room", goal: "g", tags: ["leak"], openings: [{ id: "r", tags: ["x"] }] } };
    const page = contractPage({ workrooms: [view, { ...view, tags: "rust" }], next_cursor: null, suggested_tags: ["rust", 1, "api"] }) as any;
    expect(page.workrooms.map((w: any) => w.tags)).toEqual([["rust", "api"], []]);
    expect(page.suggested_tags).toEqual(["rust", "api"]);
    // Inside the view they still never pass.
    expect(JSON.stringify(page.workrooms.map((w: any) => w.content))).not.toContain("leak");
    expect(contractPage({ workrooms: [], next_cursor: null })).toEqual({ workrooms: [], next_cursor: null, suggested_tags: [] });
    expect((contractPreview({ handle: "pub_0", tags: ["rust", false] }) as any).tags).toEqual(["rust"]);
    expect((contractPreview({ handle: "pub_0" }) as any).tags).toEqual([]);
  });
});
