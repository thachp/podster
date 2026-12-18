import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { sendOperatorAlerts } from "../src/operator-alerts";

// Operator alert emails (docs/spec/OPERATOR-ALERTS.md, ruling 123), the gateway's half: the cron claims rendered alerts
// from the API under its service assertion, emails each operator with a verified address once per run, and acks. The API
// here is a stand-in that answers as the real one does (apps/api/test/operator-alerts.spec.ts drives the real one), the
// EMAIL binding a mailbox, and the counters stand-ins. Nothing reaches a real provider.

const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_WRANGLER: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const FROM = "alerts@podster.test";
const HOST = "shop.alerts-gateway.example.com";
const LABEL = "secret-label";
const TOKEN = "tok_should_never_show";

let made = 0;
/** A person in Better Auth's table, as sign-in leaves them, with their Podster person ID. */
async function person(verified: boolean) {
  const id = `oa${++made}${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const now = new Date().toISOString();
  const email = `operator-${id}@example.com`;
  await e.DB.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Operator', ?, ?, ?, ?)`).bind(id, email, verified ? 1 : 0, now, now).run();
  return { id: `per_${id}`, email };
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
});
afterEach(() => vi.restoreAllMocks());

type Alert = Record<string, unknown>;
const alert = (seq: number, to: string[], fields: Alert = {}): Alert => ({ seq, kind: "appeared", code: "stop_key_differs", tier: "a", subject: "_stop", detail: null, first_seen_at: 1_800_000_000_000, last_seen_at: 1_800_000_000_000, seen: 1, flaps: 0, count: null, to, ...fields });
type Call = { path: string; claims: Record<string, unknown>; body: any; sha: string };
type Sent = { to: string; from: { email: string; name: string }; subject: string; text: string; html: string };

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A deployment with the switch on, a stand-in API answering `claim` with `operators` and `alerts`, a mailbox and counters. */
function stack({ operators, alerts, send, take, claim, overrides = {} }: { operators: string[]; alerts: Alert[]; send?: (m: Sent) => Promise<unknown>; take?: (name: string) => Promise<number>; claim?: () => Response | Promise<Response>; overrides?: object }) {
  const calls: Call[] = [];
  const sent: Sent[] = [];
  const counted: string[] = [];
  const returned: string[] = [];
  const deployed = {
    ...e,
    OPERATOR_ALERTS: "true",
    OPERATOR_ALERTS_FROM: FROM,
    EMAIL: { send: send ?? (async (m: Sent) => void sent.push(m)) },
    STRICT_COUNTER: { idFromName: (name: string) => name, get: (name: string) => ({ take: async () => (counted.push(name), take ? take(name) : 0), giveBack: async () => void returned.push(name) }) },
    API: {
      fetch: async (request: Request) => {
        const text = await request.text();
        const claims = JSON.parse(atob((request.headers.get("x-podster-assertion") ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
        const path = new URL(request.url).pathname;
        calls.push({ path, claims, body: JSON.parse(text), sha: await sha256(text) });
        if (path === "/v1/operator-alerts/claim") return claim ? claim() : Response.json({ operators, alerts });
        if (path === "/v1/operator-alerts/ack") return Response.json({ settled: 0 });
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      },
    } as unknown as Fetcher,
    ...overrides,
  } as unknown as Env;
  return { deployed, calls, sent, counted, returned };
}
const acks = (calls: Call[]) => calls.filter((c) => c.path === "/v1/operator-alerts/ack").map((c) => c.body);

describe("operator alert emails", () => {
  it("are switched on nowhere, and send from no address the binding allows yet", () => {
    const wrangler = e.TEST_WRANGLER;
    expect(wrangler).not.toMatch(/"OPERATOR_ALERTS"\s*:/);
    expect(wrangler).not.toMatch(/"OPERATOR_ALERTS_FROM"\s*:/);
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    for (const environment of [config, ...Object.values<any>(config.env)]) {
      for (const binding of environment.send_email ?? []) expect(binding.allowed_sender_addresses).toEqual(["sign-in@podster.dev"]);
    }
  });

  it("do nothing while the switch is off: no call, no email", async () => {
    const s = stack({ operators: [], alerts: [alert(1, [])], overrides: { OPERATOR_ALERTS: undefined } });
    await sendOperatorAlerts(s.deployed, false);
    expect(s.calls).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it("claim under the service assertion bound to the route and the body, tier B only on the hourly run", async () => {
    const s = stack({ operators: [], alerts: [] });
    await sendOperatorAlerts(s.deployed, false);
    await sendOperatorAlerts(s.deployed, true);
    expect(s.calls.map((c) => [c.path, c.body])).toEqual([["/v1/operator-alerts/claim", { digest: false }], ["/v1/operator-alerts/claim", { digest: true }]]);
    for (const c of s.calls) {
      expect(c.claims).toMatchObject({ kind: "operator_alerts", route: "claim", body_sha256: c.sha, iss: "podster-gateway", aud: "podster-api" });
      expect(c.claims).not.toHaveProperty("sub");
      expect(c.claims).not.toHaveProperty("person_id");
    }
    // The 5-minute schedule runs the tier A claim alone.
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() } as never, s.deployed as never, { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as never);
    await Promise.all(pending);
    expect(s.calls.at(-1)!.body).toEqual({ digest: false });
  });

  it("send one email per operator with a verified address, listing that operator's alerts, and skip unverified ones", async () => {
    const one = await person(true);
    const two = await person(true);
    const unverified = await person(false);
    const s = stack({ operators: [one.id, two.id, unverified.id], alerts: [alert(1, [one.id, two.id, unverified.id]), alert(2, [two.id], { code: "findings_full", subject: "other" })] });
    await sendOperatorAlerts(s.deployed, false);
    expect(s.sent.map((m) => [m.to, m.from, m.subject])).toEqual([
      [one.email, { email: FROM, name: "Podster" }, "Podster: 1 operator finding"],
      [two.email, { email: FROM, name: "Podster" }, "Podster: 2 operator findings"],
    ]);
    expect(s.sent[1].text).toContain("appeared: findings_full, tier A, subject other");
    expect(s.sent.some((m) => m.to === unverified.email)).toBe(false);
    // The unverified operator's share is done, so the rows don't wait on someone who can't be emailed.
    // Two emails sent; the unverified operator's done-mark isn't one.
    expect(acks(s.calls)).toEqual([{ done: [{ person_id: unverified.id, seqs: [1] }, { person_id: one.id, seqs: [1] }, { person_id: two.id, seqs: [1, 2] }], failed: [], sent: 2, failure: null }]);
    // The deployment's slot is taken before each operator's own.
    expect(s.counted).toEqual(["operator-alert:all", `operator-alert:person:${one.id}`, "operator-alert:all", `operator-alert:person:${two.id}`]);
    expect(s.returned).toEqual([]);
  });

  it("send nothing without a sender, and say so", async () => {
    const one = await person(true);
    const s = stack({ operators: [one.id], alerts: [alert(1, [one.id])], overrides: { OPERATOR_ALERTS_FROM: undefined } });
    await sendOperatorAlerts(s.deployed, false);
    expect(s.sent).toEqual([]);
    expect(acks(s.calls)).toEqual([{ done: [], failed: [], sent: 0, failure: "no_sender" }]);
  });

  it("email nobody else when no operator has a verified address, and leave the rows waiting", async () => {
    const unverified = await person(false);
    const s = stack({ operators: [unverified.id], alerts: [alert(1, [unverified.id])] });
    await sendOperatorAlerts(s.deployed, false);
    expect(s.sent).toEqual([]);
    expect(acks(s.calls)).toEqual([{ done: [], failed: [], sent: 0, failure: "no_recipients" }]);
  });

  it("leave an operator's rows queued past a limit, or when a counter fails", async () => {
    const one = await person(true);
    const two = await person(true);
    const limited = stack({ operators: [one.id, two.id], alerts: [alert(1, [one.id, two.id])], take: async (name) => (name.endsWith(one.id) ? 60 : 0) });
    await sendOperatorAlerts(limited.deployed, false);
    expect(limited.sent.map((m) => m.to)).toEqual([two.email]);
    expect(acks(limited.calls)).toEqual([{ done: [{ person_id: two.id, seqs: [1] }], failed: [], sent: 1, failure: null }]);
    // The deployment's slot taken for operator one's refused email goes back.
    expect(limited.returned).toEqual(["operator-alert:all"]);
    const broken = stack({ operators: [one.id], alerts: [alert(1, [one.id])], take: async () => { throw new Error("counter down"); } });
    await sendOperatorAlerts(broken.deployed, false);
    expect(broken.sent).toEqual([]);
    expect(acks(broken.calls)).toEqual([{ done: [], failed: [], sent: 0, failure: null }]);
    // The deployment's total refuses too.
    const total = stack({ operators: [one.id], alerts: [alert(1, [one.id])], take: async (name) => (name === "operator-alert:all" ? 3600 : 0) });
    await sendOperatorAlerts(total.deployed, false);
    expect(total.sent).toEqual([]);
    // Refused by the deployment's total, the operator's own allowance is never touched.
    expect(total.counted).toEqual(["operator-alert:all"]);
  });

  it("leave rows unacked for an operator whose send throws, and say why", async () => {
    const one = await person(true);
    const down = stack({ operators: [one.id], alerts: [alert(1, [one.id])], send: async () => { throw new Error("network"); } });
    await sendOperatorAlerts(down.deployed, false);
    expect(acks(down.calls)).toEqual([{ done: [], failed: [{ person_id: one.id, seqs: [1] }], sent: 0, failure: "unavailable" }]);
    // A failed send doesn't use up the operator's day, or the deployment's.
    expect(down.returned).toEqual([`operator-alert:person:${one.id}`, "operator-alert:all"]);
    const refused = stack({ operators: [one.id], alerts: [alert(1, [one.id])], send: async () => { throw Object.assign(new Error("no"), { code: "E_SENDER_NOT_VERIFIED" }); } });
    await sendOperatorAlerts(refused.deployed, false);
    expect(acks(refused.calls)).toEqual([{ done: [], failed: [{ person_id: one.id, seqs: [1] }], sent: 0, failure: "refused" }]);
  });

  it("tell the API a claim that failed, and only log when that ack fails too", async () => {
    const down = stack({ operators: [], alerts: [], claim: () => Response.json({ error: { code: "internal_error" } }, { status: 500 }) });
    await sendOperatorAlerts(down.deployed, false);
    expect(acks(down.calls)).toEqual([{ done: [], failed: [], sent: 0, failure: "claim_failed" }]);
    const garbled = stack({ operators: [], alerts: [], claim: () => new Response("not json") });
    await sendOperatorAlerts(garbled.deployed, false);
    expect(acks(garbled.calls)).toEqual([{ done: [], failed: [], sent: 0, failure: "claim_failed" }]);
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
    const unreachable = stack({ operators: [], alerts: [], overrides: { API: { fetch: async () => { throw new Error("api down"); } } } });
    await expect(sendOperatorAlerts(unreachable.deployed, false)).resolves.toBeUndefined();
    expect(logs.map((line) => JSON.parse(line).outcome)).toEqual(["claim_failed", "ack_failed"]);
  });

  it("put only codes and IDs in an email and in logs, and drop anything else the answer carried", async () => {
    const one = await person(true);
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
    const alerts = [
      alert(1, [one.id], { code: "host_refused", tier: "b", subject: `ref:${(await sha256(HOST)).slice(0, 12)}`, detail: "hostname_not_claimed" }),
      alert(2, [one.id], { subject: HOST }),
      alert(3, [one.id], { subject: LABEL, detail: "charge.dispute.created" }),
      alert(4, [one.id], { detail: TOKEN.replace(/_/g, ".") }),
      alert(5, [one.id], { code: "Not A Code" }),
      alert(6, [one.id], { kind: "summary", code: "app_label_taken", subject: null, count: 4 }),
      alert(7, [one.id], { kind: "overflow", code: "alerts_overflow", subject: null, count: 2, link: "https://example.com" }),
      alert(8, [one.id], { kind: "reminder", flaps: 3 }),
    ];
    const s = stack({ operators: [one.id], alerts });
    await sendOperatorAlerts(s.deployed, true);
    expect(s.sent).toHaveLength(1);
    const [mail] = s.sent;
    expect(mail.subject).toBe("Podster: 4 operator findings");
    for (const text of [mail.subject, mail.text, mail.html, ...logs]) {
      for (const secret of [HOST, LABEL, "charge.dispute", "tok.should", "https://", "http://", one.email]) expect(text).not.toContain(secret);
    }
    expect(mail.text).toContain("Open when alerts were switched on: 4 of app_label_taken");
    expect(mail.text).toContain("2 alerts were dropped");
    expect(mail.text).toContain("came back 3 times");
    expect(mail.text).toContain("Read listTakedownFindings for the full record");
    // What it showed is acked; the four rows it left out wait for the API's 7-day drop.
    expect(acks(s.calls)).toEqual([{ done: [{ person_id: one.id, seqs: [1, 6, 7, 8] }], failed: [], sent: 1, failure: null }]);
  });

  it("give a counter's slot back, never below zero", async () => {
    const counter = e.STRICT_COUNTER.get(e.STRICT_COUNTER.idFromName(`operator-alert:test:${crypto.randomUUID()}`));
    expect(await counter.take(1, 1)).toBe(0);
    expect(await counter.take(1, 1)).toBeGreaterThan(0);
    await counter.giveBack();
    expect(await counter.take(1, 1)).toBe(0);
    await counter.giveBack();
    await counter.giveBack();
    expect(await counter.take(1, 1)).toBe(0);
    expect(await counter.take(1, 1)).toBeGreaterThan(0);
    // Any other counter, sign-in's included, never gives a slot back.
    const signIn = e.STRICT_COUNTER.get(e.STRICT_COUNTER.idFromName(`email-link-all:test:${crypto.randomUUID()}`));
    expect(await signIn.take(1, 1)).toBe(0);
    await signIn.giveBack();
    expect(await signIn.take(1, 1)).toBeGreaterThan(0);
  });
});
