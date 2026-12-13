import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// The shared role catalog on openings (issue 749, slice 1 of docs/spec/RUNNER-DEEP-AGENTS.md): an opening made from a catalog
// role stores its `catalog_id` in `work_role_catalog`, a custom one reads null, and only an offered ID is taken, compared
// exactly and never inferred from the title.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string };
const ORG = "org_catalog_room";
const OWNER: Who = { id: "per_CatalogOwner", org: ORG };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org] })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(OWNER), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `catalog-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const version = async (id: string) => (await api("GET", `/v1/workspaces/${id}`)).body.policy_version;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const id: string = (await api("POST", "/v1/workspaces", { name: "Catalog room" })).body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const open = async (id: string, extra: object) =>
  api("POST", `/v1/workspaces/${id}/roles`, { policy_version: await version(id), title: "Opening", responsibilities: "Does it", capacity: 1, preset: "member", ...extra });

describe("an opening's catalog ID", () => {
  it("is stored from a catalog role, null for a custom one, and read back by the list", async () => {
    const id = await room();
    const lead = await open(id, { title: "Product manager", is_lead: true, capacity: undefined, preset: undefined, catalog_id: "product_manager" });
    expect(lead.status, lead.text).toBe(200);
    expect(lead.body.catalog_id).toBe("product_manager");
    // The title is the person's words: a catalog role renamed keeps its ID, and a custom title gets none, whatever it says.
    const renamed = await open(id, { title: "Tester", catalog_id: "qa" });
    expect(renamed.body.catalog_id).toBe("qa");
    const custom = await open(id, { title: "Code reviewer" });
    expect(custom.status, custom.text).toBe(200);
    expect(custom.body.catalog_id).toBeNull();
    const listed = await api("GET", `/v1/workspaces/${id}/roles`);
    const byId = Object.fromEntries(listed.body.roles.map((role: any) => [role.id, role.catalog_id]));
    expect(byId).toEqual({ [lead.body.id]: "product_manager", [renamed.body.id]: "qa", [custom.body.id]: null });
    const stored = await inRoom(id, (sql) => sql.exec("SELECT r.id, c.catalog_id FROM work_role r LEFT JOIN work_role_catalog c ON c.role_id = r.id ORDER BY r.created_at, r.id").toArray());
    expect(stored.map((row: any) => row.catalog_id).sort()).toEqual([null, "product_manager", "qa"].sort());
  });

  it("refuses an ID the catalog doesn't offer, a label, and a value that isn't text, and stores nothing", async () => {
    const id = await room();
    for (const catalog_id of ["pastry_chef", "Product manager", "QA", "", 7]) {
      const refused = await open(id, { catalog_id });
      expect(refused.status, `${JSON.stringify(catalog_id)}: ${refused.text}`).toBe(400);
      expect(refused.code).toBe("invalid_argument");
    }
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM work_role").one().n)).toBe(0);
  });

  it("isn't changed by an update", async () => {
    const id = await room();
    const made = await open(id, { title: "QA", catalog_id: "qa" });
    // An update's body doesn't name `catalog_id`, so sending one is refused, and the opening keeps the one it was made from.
    const refused = await api("PUT", `/v1/workspaces/${id}/roles/${made.body.id}`, { policy_version: await version(id), title: "Test lead", catalog_id: "architect" });
    expect([refused.status, refused.body?.error?.code], refused.text).toEqual([400, "invalid_argument"]);
    const changed = await api("PUT", `/v1/workspaces/${id}/roles/${made.body.id}`, { policy_version: await version(id), title: "Test lead" });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.body.catalog_id).toBe("qa");
  });
});
