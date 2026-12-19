// Issue 1046 (RUNNER-POLICY.md section 12; the architect's ruling 101): site requests on the owner's machine. The pure
// parts (which refused hosts become requests, `room_lists`, the limits, an allow for one task, the one-host edit of
// policy.json), the lifecycle against the stand-in gateway (filing after the stop, before the submission; nothing without
// the capability; a decline remembered; an allow for a task from its next run only), and `podster config network`.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunAdapter, RunHandle, RunReport, RunStart } from "../src/core/adapter.js";
import { explain } from "../src/core/explain.js";
import { CHECK_IN_MS, Lifecycle } from "../src/core/lifecycle.js";
import { pair } from "../src/core/pairing.js";
import { evaluate, parsePolicyConfig, type RoomRules } from "../src/core/policy.js";
import { Poller, type PollerDeps } from "../src/core/poller.js";
import { checkRuns, emptyRuns, MemoryRunStore, type RunsState } from "../src/core/runs.js";
import {
  addAnswer,
  applyNetworkAllow,
  checkSiteRequests,
  grantedHosts,
  openRequests,
  parseSiteAnswers,
  planSiteRequests,
  pruneSiteRequests,
  readCloseAnswer,
  roomListsOf,
  SITE_LIMITS,
  type SiteAnswer,
  type SiteAnswers,
  type SiteRequest,
} from "../src/core/site-requests.js";
import { MemoryStateStore } from "../src/core/state.js";
import { MemorySecretStore } from "../src/core/storage.js";
import { TRUST_STATEMENT_SHA256, TRUST_STATEMENT_VERSION } from "../src/core/trust.js";
import { notListedHosts } from "../src/node/egress-network.js";
import { runConfigNetwork, type ConfigNetworkDeps, type SiteCloser } from "../src/node/config-network-command.js";
import { GatewayError, meaningOf, roomAccessEnded } from "../src/core/errors.js";
import { AuthorityEnded } from "../src/core/poller.js";
import { logLine } from "../src/core/runtime.js";
import { policyText } from "../src/node/policy-file.js";
import { trustFile } from "../src/node/trust-file.js";
import type { Terminal } from "../src/node/prompter.js";
import { AGENT, CODE, FakeGateway, ORIGIN, TestClock, type Detail } from "./fake-gateway.js";

const ROOM = "ws_room_one";
const OTHER = "ws_room_two";
const ORG = "org_one";
const NOW = 1_800_000_000_000;
const RUN = "00000000-0000-4000-8000-000000000001";
const NONE: RoomRules = { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null };
const CAPS = { spend_micro_usd: 2_000_000, run_time_ms: 30 * 60_000, turns: 40, output_tokens: 50_000, max_tokens: 4_096 };
const RESULT = { status: "completed" as const, summary: "Fixed the build.", files: [] };
/** Hosts the logs must never carry (12.8). */
const MARKER = "marker-site.example.org";

const room = (id: string, over: Record<string, unknown> = {}) => ({ room_id: id, mode: "unattended", allowed_orgs: [], acknowledged: { public_room_warning: false }, tools: ["read", "search", "write", "edit", "shell"], network: ["github.com", "registry.npmjs.org"], outputs: "share", ...over });
const policyConfig = (over: Record<string, unknown> = {}, caps = CAPS) => ({ version: 1, revision: 1, owner_org: ORG, adapter: "claude_agent_sdk", workspace_root: "/work/podster", caps: { ...caps }, day_caps: { spend_micro_usd: 10_000_000 }, rooms: [room(ROOM, over), room(OTHER)] });

const author = { id: "per_Person1", org: ORG, external: false, active: true, written_at: 1_700_000_000_001 };
const request = (over: Partial<SiteRequest> = {}): SiteRequest => ({ key: "key_1", workspace_id: ROOM, task_id: "tsk_one", run_id: RUN, host: "pypi.org", room_lists: "no_limit", state: "open", request_id: `srq_${"0".repeat(32)}`, filed_at: NOW, expires_at: NOW + SITE_LIMITS.expiry_ms, ...over });
const answer = (over: Partial<SiteAnswer> = {}): SiteAnswer => ({ key: "key_1", workspace_id: ROOM, task_id: "tsk_one", host: "pypi.org", outcome: "added_once", at: NOW, ...over });
const plan = (over: Partial<Parameters<typeof planSiteRequests>[0]> = {}) => planSiteRequests({ hosts: [], workspace_id: ROOM, task_id: "tsk_one", run_id: RUN, local: ["github.com"], granted: [], rules: null, requests: [], answers: [], now: NOW, ...over });

describe("which refused hosts become requests (SR-01, SR-05)", () => {
  it("files each refused host the machine doesn't list, with room_lists from the room's stored rules", () => {
    expect(roomListsOf("pypi.org", null)).toBe("no_limit");
    expect(roomListsOf("pypi.org", NONE)).toBe("no_limit");
    expect(roomListsOf("pypi.org", { ...NONE, network: ["pypi.org"] })).toBe("listed");
    expect(roomListsOf("pypi.org", { ...NONE, network: ["github.com"] })).toBe("not_listed");
    const rules = { ...NONE, network: ["github.com", "pypi.org"] };
    // Sorted, each once; a host the local list names but the room's list leaves out is the room's to change, never a request.
    expect(plan({ hosts: ["zz.example.com", "pypi.org", "pypi.org", "registry.npmjs.org"], local: ["github.com", "registry.npmjs.org"], rules })).toEqual({
      file: [
        { host: "pypi.org", room_lists: "listed" },
        { host: "zz.example.com", room_lists: "not_listed" },
      ],
      skipped: ["room_forbids"],
    });
    // A host allowed since the run started (locally or for the task), and a name Runner doesn't take, file nothing.
    expect(plan({ hosts: ["github.com", "pypi.org", "10.0.0.1", "Upper.example.com", "x.localhost"], granted: ["pypi.org"] })).toEqual({ file: [], skipped: ["host_invalid", "host_invalid", "allowed_since", "allowed_since", "host_invalid"] });
  });

  it("asks once per host per task, never about a host left out in the room for 30 days, and at most 3 a run and 10 a room a day", () => {
    expect(plan({ hosts: ["pypi.org"], requests: [request({ run_id: "00000000-0000-4000-8000-000000000009" })] }).skipped).toEqual(["already_asked"]);
    // Another task in the same room may ask about it.
    expect(plan({ hosts: ["pypi.org"], task_id: "tsk_two", requests: [request()] }).file).toHaveLength(1);
    // Left out here, or declined on the web (Podster's `site_request_declined`), within 30 days; not after.
    expect(plan({ hosts: ["pypi.org"], task_id: "tsk_two", answers: [answer({ outcome: "left_out" })] }).skipped).toEqual(["left_out"]);
    expect(plan({ hosts: ["pypi.org"], task_id: "tsk_two", requests: [request({ state: "declined" })] }).skipped).toEqual(["left_out"]);
    expect(plan({ hosts: ["pypi.org"], task_id: "tsk_two", answers: [answer({ outcome: "left_out" })], now: NOW + SITE_LIMITS.left_out_ms + 1 }).file).toHaveLength(1);
    // Left out in another room counts for nothing here.
    expect(plan({ hosts: ["pypi.org"], task_id: "tsk_two", answers: [answer({ outcome: "left_out", workspace_id: OTHER })] }).file).toHaveLength(1);
    const five = ["a.example.com", "b.example.com", "c.example.com", "d.example.com", "e.example.com"];
    expect(plan({ hosts: five })).toMatchObject({ file: five.slice(0, 3).map((host) => ({ host })), skipped: ["run_limit", "run_limit"] });
    const today = Array.from({ length: 9 }, (_, i) => request({ key: `k${i}`, task_id: `tsk_${i}`, host: `h${i}.example.com`, run_id: `00000000-0000-4000-8000-00000000010${i}`, filed_at: NOW - 1_000 }));
    expect(plan({ hosts: five.slice(0, 2), requests: today })).toMatchObject({ file: [{ host: "a.example.com" }], skipped: ["room_day_limit"] });
    // A day later the room's count starts again.
    expect(plan({ hosts: five.slice(0, 2), requests: today, now: NOW + 24 * 60 * 60 * 1000 }).file).toHaveLength(2);
  });

  it("takes only the proxy's host_not_listed refusals, never another code or an address", () => {
    expect(
      notListedHosts([
        { outcome: "host_refused", host: "pypi.org", code: "host_not_listed", count: 3 },
        { outcome: "host_refused", host: "pypi.org", code: "host_not_listed", count: 1 },
        { outcome: "host_refused", host: "lan.example.com", code: "address_not_public", count: 1 },
        { outcome: "host_refused", host: null, code: "ip_literal", count: 1 },
        { outcome: "host_refused", host: "a.example.com", code: "port_not_allowed", count: 1 },
        { outcome: "host_allowed", host: "github.com", code: null, count: 4 },
        { outcome: "host_refused", host: "b.example.com", code: "host_not_listed", count: 1 },
      ]),
    ).toEqual(["b.example.com", "pypi.org"]);
  });
});

describe("an allow for one task (SR-02)", () => {
  it("counts only an added_once answer naming a request Runner still holds for that task, and at a check-in only one given before", () => {
    const requests = [request(), request({ key: "key_2", host: "files.example.com" }), request({ key: "key_3", task_id: "tsk_two", host: "other.example.com" })];
    const answers = [answer(), answer({ key: "key_2", host: "files.example.com", at: NOW + 10 }), answer({ key: "key_3", task_id: "tsk_two", host: "other.example.com" }), answer({ key: "key_9", host: "unheld.example.com" }), answer({ key: "key_1", host: "swapped.example.com" })];
    expect(grantedHosts(requests, answers, ROOM, "tsk_one")).toEqual(["files.example.com", "pypi.org"]);
    expect(grantedHosts(requests, answers, ROOM, "tsk_one", NOW)).toEqual(["pypi.org"]);
    expect(grantedHosts(requests, [answer({ outcome: "added" }), answer({ outcome: "left_out" })], ROOM, "tsk_one")).toEqual([]);
    // Only an open request (or one Podster may have) can carry an allow.
    expect(grantedHosts([request({ state: "declined" }), request({ key: "key_2", state: "refused", host: "files.example.com" })], answers, ROOM, "tsk_one")).toEqual([]);
    // Once the task's requests are dropped, its allows go with them.
    const kept = pruneSiteRequests(requests, (_ws, task) => task !== "tsk_one", NOW);
    expect(grantedHosts(kept, answers, ROOM, "tsk_one")).toEqual([]);
    expect(pruneSiteRequests(requests, () => true, NOW + SITE_LIMITS.kept_ms)).toEqual([]);
    // A declined request stays its 30 days whatever its task does, to keep the host from being asked about again.
    expect(pruneSiteRequests([request({ state: "declined" })], () => false, NOW).map((r) => r.state)).toEqual(["declined"]);
  });

  it("joins the room's local hosts in the policy, and the room's rules still filter it", () => {
    const config = policyConfig();
    const base = { config, provenance: { room_visibility: "private", requester: { id: "per_Person1", org: ORG, external: false, active: true }, inputs: [{ input: "title", external: false, authors: [author] }, { input: "instructions", external: false, authors: [author] }] }, prompt: { inputs: ["title", "instructions"], change_request_event_id: null }, task: { id: "tsk_one", workspace_id: ROOM }, authority_fresh: true, budget: { spent_today_micro_usd: 0, reserved_micro_usd: 0 }, trusted_rooms: [ROOM], now: NOW };
    const network = (extra: Record<string, unknown>) => evaluate({ ...base, ...extra }).facts?.network;
    expect(network({})).toEqual(["github.com", "registry.npmjs.org"]);
    expect(network({ task_hosts: ["pypi.org", "github.com"] })).toEqual(["github.com", "registry.npmjs.org", "pypi.org"]);
    // The room's list narrows a task's allow like any local host.
    expect(network({ task_hosts: ["pypi.org", "evil.example.net"], room_rules: { revision: 1, rules: { ...NONE, network: ["github.com", "pypi.org"] } } })).toEqual(["github.com", "pypi.org"]);
    // Anything but a list of hosts is none, never wider.
    for (const bad of [["Evil.com"], "pypi.org", [1], { 0: "pypi.org" }]) expect(network({ task_hosts: bad })).toEqual(["github.com", "registry.npmjs.org"]);
  });
});

describe("the records", () => {
  it("checks the run record's requests and the answers file strictly, and lists only open, unexpired, unanswered requests", () => {
    expect(checkSiteRequests([request()])).toBeNull();
    for (const bad of [request({ host: "Evil.com" }), request({ host: "a.com\nb" }), request({ run_id: "id_1" }), request({ workspace_id: "../x" }), request({ request_id: "srq_x" }), { ...request(), reason: "it wants the time zone list" }]) expect(checkSiteRequests([bad])).toBe("site_requests[0]");
    expect(checkRuns({ ...emptyRuns(), site_requests: [request({ state: "open" as never, room_lists: "maybe" as never })] })).toBe("site_requests[0]");
    expect(checkRuns({ ...emptyRuns(), site_requests: [request()] })).toBeNull();
    expect(parseSiteAnswers(null)).toEqual({ version: 1, answers: [] });
    expect(parseSiteAnswers({ version: 1, answers: [answer()] })).toEqual({ version: 1, answers: [answer()] });
    for (const bad of [{ version: 2, answers: [] }, { version: 1, answers: [{ ...answer(), host: "x" }] }, { version: 1, answers: [{ ...answer(), outcome: "allow_all" }] }, { version: 1, answers: [], extra: 1 }, [], "{}"]) expect(parseSiteAnswers(bad)).toBeNull();
    const requests = [request(), request({ key: "key_2", state: "unknown" }), request({ key: "key_3", state: "declined" }), request({ key: "key_4", state: "filing" }), request({ key: "key_5", expires_at: NOW })];
    expect(openRequests(requests, [], NOW).map((r) => r.key)).toEqual(["key_1", "key_2"]);
    expect(openRequests(requests, [answer({ outcome: "left_out" })], NOW).map((r) => r.key)).toEqual(["key_2"]);
    // Answers older than 30 days go at the next write.
    const record: SiteAnswers = { version: 1, answers: [answer({ key: "old", at: NOW - SITE_LIMITS.kept_ms })] };
    expect(addAnswer(record, answer(), NOW).answers.map((a) => a.key)).toEqual(["key_1"]);
  });
});

describe("Allow in this room: one host into one room's rooms[].network (security review)", () => {
  const HOME = "/home/owner/.podster-runner";
  const text = `${JSON.stringify({ ...policyConfig(), max_active_tasks: 2 }, null, 2)}\n`;

  it("adds exactly that host to exactly that room and raises the revision, changing nothing else", () => {
    const done = applyNetworkAllow(text, ROOM, "pypi.org", HOME);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    const before = JSON.parse(text);
    const after = JSON.parse(done.text);
    expect(after.rooms[0].network).toEqual(["github.com", "registry.npmjs.org", "pypi.org"]);
    expect(after.revision).toBe(before.revision + 1);
    expect({ ...after, revision: 0, rooms: [] }).toEqual({ ...before, revision: 0, rooms: [] });
    expect({ ...after.rooms[0], network: [] }).toEqual({ ...before.rooms[0], network: [] });
    expect(after.rooms[1]).toEqual(before.rooms[1]);
    expect(parsePolicyConfig(after, { runner_home: HOME }).ok).toBe(true);
  });

  it("refuses a host that isn't one, so nothing can be injected into policy.json, and never touches another room or field", () => {
    for (const host of ['pypi.org", "evil.com', "pypi.org,evil.com", "*.example.com", "Pypi.org", "pypi.org.", "pypi.org:443", "https://pypi.org", "../policy.json", "10.0.0.1", "pypi.org evil.com", "x.localhost", "a​.example.com", ""]) {
      expect([host, applyNetworkAllow(text, ROOM, host, HOME)]).toEqual([host, { ok: false, problem: "host_invalid" }]);
    }
    expect(applyNetworkAllow(text, "ws_room_nine", "pypi.org", HOME)).toEqual({ ok: false, problem: "room_missing" });
    expect(applyNetworkAllow(text, "../ws_room_one", "pypi.org", HOME)).toEqual({ ok: false, problem: "room_missing" });
    expect(applyNetworkAllow(text, ROOM, "github.com", HOME)).toEqual({ ok: false, problem: "already_listed" });
    expect(applyNetworkAllow("{ not json", ROOM, "pypi.org", HOME)).toEqual({ ok: false, problem: "policy_invalid" });
    expect(applyNetworkAllow(JSON.stringify({ ...policyConfig(), surprise: true }), ROOM, "pypi.org", HOME)).toEqual({ ok: false, problem: "policy_invalid" });
    const full = JSON.stringify(policyConfig({ network: Array.from({ length: 50 }, (_, i) => `h${i}.example.com`) }));
    expect(applyNetworkAllow(full, ROOM, "pypi.org", HOME)).toEqual({ ok: false, problem: "too_many_hosts" });
    // A workspace root inside Runner's home is refused by the policy itself, before and after.
    expect(applyNetworkAllow(JSON.stringify({ ...policyConfig(), workspace_root: `${HOME}/work` }), ROOM, "pypi.org", HOME)).toEqual({ ok: false, problem: "policy_invalid" });
  });
});

// ---- The lifecycle ----

class Adapter implements RunAdapter {
  starts: RunStart[] = [];
  stops = 0;
  finishWith: RunReport | null = { status: "succeeded", spent_micro_usd: 1_000, result: RESULT };
  async start(run: RunStart): Promise<RunHandle> {
    this.starts.push(run);
    const report = this.finishWith;
    return { done: report ? Promise.resolve(report) : new Promise<RunReport>(() => undefined), stop: async () => (this.stops++, "stopped" as const) };
  }
  async confirmStopped() {
    return true;
  }
}

const NONE_LISTED = (c: string) => c !== "request_runner_site";

async function setup(opts: { listed?: (c: string) => boolean; config?: () => unknown } = {}) {
  const clock = new TestClock();
  const gateway = new FakeGateway(clock);
  if (opts.listed) gateway.listed = opts.listed;
  const secrets = new MemorySecretStore();
  const state = new MemoryStateStore();
  const logged: string[] = [];
  const log: PollerDeps["log"] = (at, outcome, fields) => void logged.push(JSON.stringify({ at, outcome, ...fields }));
  clock.onIdle = () => {
    if (gateway.session === "redeemed") gateway.session = "confirmed";
  };
  expect((await pair({ origin: ORIGIN, fetch: gateway.fetch, secrets, state, clock, log, consent: async () => true, notify: () => undefined }, { agentId: AGENT, code: CODE })).outcome).toBe("connected");
  clock.onIdle = null;
  gateway.workspaces = [ROOM, OTHER];
  const poller = await Poller.open({ origin: ORIGIN, fetch: gateway.fetch, secrets, state, clock, log, intervalMs: 10_000, graceMs: 300_000 });
  const adapter = new Adapter();
  const trust = { version: 1, rooms: [ROOM, OTHER].map((room_id) => ({ room_id, statement_version: TRUST_STATEMENT_VERSION, statement_sha256: TRUST_STATEMENT_SHA256, accepted_at: 0 })) };
  // F-18 (ruling 131): these private rooms list shell and hosts, so their unattended runs need the network acknowledgement.
  const networkAck = { version: 1, rooms: [ROOM, OTHER].map((room_id) => ({ room_id, statement_version: TRUST_STATEMENT_VERSION, statement_sha256: TRUST_STATEMENT_SHA256, hosts: ["github.com", "registry.npmjs.org"], shell: true, accepted_at: 0 })) };
  let ids = 0;
  /** What the next stopped run's proxy refused, by run ID. */
  const refused = new Map<string, string[]>();
  let nextRefused: string[] = [];
  let answers: SiteAnswers = { version: 1, answers: [] };
  const runs = new MemoryRunStore();
  const lifecycle = await Lifecycle.open({
    poller,
    runs,
    config: opts.config ?? policyConfig(),
    adapter,
    prompter: { ask: async () => "later" as const, review: async () => "later" as const },
    clock,
    log,
    trust,
    networkAck,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    checkInMs: CHECK_IN_MS,
    refusedHosts: (run_ref) => {
      const hosts = refused.get(run_ref) ?? nextRefused;
      nextRefused = [];
      return hosts;
    },
    siteAnswers: () => answers,
  });
  const stop = new AbortController();
  const offer = (d: Detail) => {
    gateway.details[d.task.id] = d;
    gateway.offer(d.workspace_id, d.task.id);
  };
  const pass = async () => {
    expect(await poller.pollOnce()).toBe("ok");
    return lifecycle.tick(stop.signal);
  };
  return {
    clock,
    gateway,
    adapter,
    lifecycle,
    offer,
    pass,
    logged,
    sites: () => lifecycle.record.site_requests ?? [],
    refuseNext: (hosts: string[]) => void (nextRefused = hosts),
    answer: (a: SiteAnswer) => void (answers = addAnswer(answers, a, clock.now())),
    lines: () => logged.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

function detail(id: string, ws = ROOM): Detail {
  return {
    workspace_id: ws,
    task: { id, title: "Fix the build", instructions: "Fix the build", acceptance_criteria: null, requester: "per_Person1", reviewer: "per_Person9", assignee: AGENT, status: "offered", version: 1 },
    provenance: { room_visibility: "private", requester: { id: "per_Person1", org: ORG, external: false, active: true }, inputs: [{ input: "title", external: false, authors: [author] }, { input: "instructions", external: false, authors: [author] }] },
    history: [{ id: "evt_created", type: "task.offered", reason: null }],
  };
}

describe("the lifecycle files site requests", () => {
  it("SR-01: after the stop and before the submission, with the run's ID, the host and room_lists only, and no host in any log line", async () => {
    const t = await setup();
    t.offer(detail("tsk_one"));
    t.refuseNext([MARKER, "registry.npmjs.org", "pypi.org"]);
    await t.pass();
    const run = t.adapter.starts[0].run_ref;
    // registry.npmjs.org is listed here already: it was refused for another reason, and is never asked about.
    expect(t.gateway.siteRequests).toEqual([
      { workspace_id: ROOM, task_id: "tsk_one", run_id: run, host: MARKER, room_lists: "no_limit", idempotency_key: expect.any(String) },
      { workspace_id: ROOM, task_id: "tsk_one", run_id: run, host: "pypi.org", room_lists: "no_limit", idempotency_key: expect.any(String) },
    ]);
    expect(t.sites().map((r) => [r.host, r.state, r.request_id?.startsWith("srq_")])).toEqual([[MARKER, "open", true], ["pypi.org", "open", true]]);
    // Filed before the submission: the task was still the agent's.
    const order = t.gateway.calls.map((c) => c.capability).filter((c) => c === "request_runner_site" || c === "submit_task");
    expect(order.slice(0, 2)).toEqual(["request_runner_site", "request_runner_site"]);
    const text = t.logged.join("\n");
    for (const host of [MARKER, "pypi.org"]) expect([host, text.includes(host)]).toEqual([host, false]);
    expect(t.lines().filter((l) => l.at === "lifecycle.site_request").map((l) => [l.outcome, l.code])).toEqual([["not_asked", "allowed_since"], ["filed", undefined], ["filed", undefined]]);
    // Submitted: the task left the machine, and its requests go.
    await t.pass();
    expect(t.gateway.submissions.map((s) => s.task_id)).toEqual(["tsk_one"]);
    expect(t.sites()).toEqual([]);
  });

  it("files nothing for a pairing without request_runner_site (the switch off), and says so by code", async () => {
    const t = await setup({ listed: NONE_LISTED });
    t.offer(detail("tsk_one"));
    t.refuseNext(["pypi.org"]);
    await t.pass();
    expect(t.gateway.calls.filter((c) => c.capability === "request_runner_site")).toEqual([]);
    expect(t.sites()).toEqual([]);
    expect(t.lines().filter((l) => l.at === "lifecycle.site_request")).toMatchObject([{ outcome: "not_asked", code: "pair_again_for_site_requests", count: 1 }]);
    expect(explain("pair_again_for_site_requests").known).toBe(true);
    expect(explain("site_requests_not_offered").known).toBe(true);
  });

  it("remembers Podster's site_request_declined, asks nothing more about that host in the room, and never fails the run", async () => {
    const t = await setup();
    t.gateway.siteRefusal = { status: 409, code: "site_request_declined" };
    t.offer(detail("tsk_one"));
    t.refuseNext(["pypi.org"]);
    await t.pass();
    expect(t.sites().map((r) => r.state)).toEqual(["declined"]);
    t.gateway.siteRefusal = null;
    await t.pass();
    expect(t.gateway.submissions).toHaveLength(1);
    t.offer(detail("tsk_two"));
    t.refuseNext(["pypi.org"]);
    await t.pass();
    expect(t.gateway.siteRequests).toEqual([]);
    expect(t.lines().filter((l) => l.outcome === "not_asked").map((l) => l.code)).toEqual(["left_out"]);
    // Any other refusal is final for that request, and the run's submission goes on.
    t.gateway.siteRefusal = { status: 429, code: "rate_limited" };
    t.offer(detail("tsk_three"));
    t.refuseNext(["files.example.com"]);
    await t.pass();
    await t.pass();
    expect(t.sites().filter((r) => r.task_id === "tsk_three").map((r) => r.state)).toEqual([]);
    expect(t.gateway.submissions.map((s) => s.task_id)).toEqual(["tsk_one", "tsk_two", "tsk_three"]);
    expect(t.lines().filter((l) => l.at === "lifecycle.site_request" && l.outcome === "refused").map((l) => l.code)).toEqual(["site_request_refused"]);
  });

  it("a room that removed or disconnected the agent refuses its request as that room's, never as an ended pairing", async () => {
    const t = await setup();
    t.gateway.siteRefusal = { status: 403, code: "access_revoked" };
    t.offer(detail("tsk_one"));
    t.refuseNext(["pypi.org"]);
    await t.pass();
    await t.pass();
    // The refusal is final for that request, and the run's submission goes on.
    expect(t.gateway.submissions.map((s) => s.task_id)).toEqual(["tsk_one"]);
    expect(t.lines().filter((l) => l.at === "lifecycle.site_request" && l.outcome === "refused")).toMatchObject([{ code: "room_access_ended", workspace: ROOM }]);
    expect(t.lines().some((l) => l.at === "runner.authority")).toBe(false);
    // Here the pairing still acts: the next poll is "ok" (pass checks it), and the next offer runs.
    t.gateway.siteRefusal = null;
    t.offer(detail("tsk_two"));
    await t.pass();
    await t.pass();
    expect(t.gateway.submissions.map((s) => s.task_id)).toEqual(["tsk_one", "tsk_two"]);
    const told = explain("room_access_ended");
    expect(told.known).toBe(true);
    expect(told.todo).toBe("A room owner can re-add or reconnect it there. Pairing again won't help.");
    // Never a claim about the agent's other rooms: a disconnect everywhere then a reconnect leaves every old room refusing.
    expect(`${told.what} ${told.todo}`).not.toMatch(/other rooms|only that room/i);
    expect(`${told.what} ${told.todo}`).not.toMatch(/pair again from/i);
  });

  it("SR-02: an allow for this task reaches the host from the task's next run only, never widens a run going, and ends with the task", async () => {
    let caps = CAPS;
    // A public room with references off and no repository: a host allowed for one task only would make a private room ask
    // (F-5, F-18), so this one shows the allow reaching a run that's otherwise unattended.
    const t = await setup({ config: () => policyConfig({ acknowledged: { public_room_warning: true } }, caps) });
    t.adapter.finishWith = null;
    const d = detail("tsk_one");
    (d.provenance as { room_visibility: string }).room_visibility = "public";
    t.offer(d);
    let checkIns = 0;
    t.clock.onIdle = (ms) => {
      if (ms !== CHECK_IN_MS) return;
      checkIns++;
      // The first run: the owner changes the policy, so the run stops at this check-in and the task is evaluated afresh.
      if (checkIns === 1) {
        t.refuseNext(["pypi.org", "files.example.com"]);
        caps = { ...CAPS, turns: 41 };
      }
    };
    await t.pass();
    expect(t.adapter.stops).toBe(1);
    expect(t.gateway.siteRequests.map((r) => r.host)).toEqual(["files.example.com", "pypi.org"]);
    const [files, pypi] = t.sites();
    // The owner allows pypi.org for this task at the terminal; the next run reaches it.
    t.answer({ key: pypi.key, workspace_id: ROOM, task_id: "tsk_one", host: "pypi.org", outcome: "added_once", at: t.clock.now() });
    t.clock.onIdle = (ms) => {
      if (ms !== CHECK_IN_MS) return;
      checkIns++;
      // During the second run, files.example.com is allowed too: the run goes on as decided, without it.
      if (checkIns === 2) t.answer({ key: files.key, workspace_id: ROOM, task_id: "tsk_one", host: "files.example.com", outcome: "added_once", at: t.clock.now() });
      // Then the task is canceled, which ends the run and the task's allows.
      if (checkIns === 3) t.gateway.details.tsk_one.task.status = "canceled";
    };
    await t.pass();
    expect(t.adapter.starts.map((s) => s.facts.network)).toEqual([
      ["github.com", "registry.npmjs.org"],
      ["github.com", "registry.npmjs.org", "pypi.org"],
    ]);
    expect(t.lines().filter((l) => l.at === "lifecycle.check_in" && l.outcome === "ok")).toHaveLength(1);
    expect(t.sites()).toEqual([]);
  });

  it("SR-02: the room's rules still filter an allow for this task", async () => {
    const t = await setup();
    t.gateway.runnerRules[ROOM] = { workspace_id: ROOM, revision: 1, schema: 1, rules: { ...NONE, network: ["github.com", "pypi.org"] } };
    const d = detail("tsk_one");
    (d.task as Record<string, unknown>).runner_rules_revision = 1;
    t.offer(d);
    t.refuseNext(["pypi.org", "evil.example.net", "registry.npmjs.org"]);
    await t.pass();
    expect(t.gateway.siteRequests.map((r) => [r.host, r.room_lists])).toEqual([["evil.example.net", "not_listed"], ["pypi.org", "listed"]]);
    expect(t.lines().filter((l) => l.outcome === "not_asked").map((l) => l.code)).toEqual(["room_forbids"]);
  });
});

// ---- podster config network ----

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

function terminal(replies: string[], tty = true): Terminal & { shown: string[]; asked: string[] } {
  const shown: string[] = [];
  const asked: string[] = [];
  return { inputIsTTY: tty, outputIsTTY: tty, shown, asked, write: (text) => void shown.push(text), question: async (prompt) => (asked.push(prompt), replies.shift() ?? "") };
}

type CloseCall = { capability: string; args: Record<string, unknown> };
/** A stand-in for the agent's connection: answers each close as the server would for an open request, unless told otherwise. */
function fakeCloser(opts: { answer?: (args: Record<string, unknown>) => unknown; granted?: string[]; open?: () => never } = {}) {
  const calls: CloseCall[] = [];
  const events: string[] = [];
  let opened = 0;
  const closer = async (): Promise<SiteCloser> => {
    opened += 1;
    if (opts.open) opts.open();
    return {
      granted: async () => new Set(opts.granted ?? ["close_runner_site_request"]),
      request: async (capability, args) => {
        calls.push({ capability, args: structuredClone(args) });
        events.push(`close:${String(args.outcome)}`);
        return opts.answer ? opts.answer(args) : { request_id: args.request_id, state: args.outcome };
      },
    };
  };
  return { closer, calls, events, opened: () => opened };
}

async function command(replies: string[], requests: SiteRequest[], opts: { tty?: boolean; answers?: unknown; policy?: string; readAnswers?: () => Promise<unknown>; close?: ReturnType<typeof fakeCloser> } = {}) {
  // Under this worktree, never the owner's real Runner home.
  const home = await mkdtemp(join(new URL(".", import.meta.url).pathname, ".tmp-config-network-"));
  made.push(home);
  const text = opts.policy ?? `${JSON.stringify(policyConfig(), null, 2)}\n`;
  await writeFile(join(home, "policy.json"), text, { mode: 0o600 });
  let stored: unknown = opts.answers ?? null;
  const written: SiteAnswers[] = [];
  const said: string[] = [];
  const term = terminal(replies, opts.tty);
  const runs: RunsState = { ...emptyRuns(), site_requests: requests };
  const close = opts.close ?? fakeCloser();
  const logged: string[] = [];
  const files = policyText(home);
  const deps: ConfigNetworkDeps = {
    home,
    terminal: term,
    now: () => NOW + 1_000,
    say: (line) => void said.push(line),
    runs: async () => runs,
    policy: { read: files.read, write: async (next, previous) => (close.events.push("policy"), files.write(next, previous)) },
    answers: { read: opts.readAnswers ?? (async () => stored), write: async (record) => void (close.events.push("answers"), written.push(record), (stored = record)) },
    closer: close.closer,
    newKey: () => "close_key_1",
    log: (at, outcome, fields) => void logged.push(logLine(at, outcome, fields)),
  };
  return { home, term, said, written, text, close, logged, code: await runConfigNetwork(deps), policy: async () => readFile(join(home, "policy.json"), "utf8") };
}

describe("podster config network", () => {
  it("answers only at a terminal, and won't write over an answers file it can't read", async () => {
    expect((await command([], [request()], { tty: false })).code).toBe(2);
    const bad = await command([], [request()], { answers: { version: 1, answers: [{ key: "x" }] } });
    expect(bad.code).toBe(1);
    expect(bad.written).toEqual([]);
    // A corrupt file, or a read that fails, is never taken as empty: nothing is asked or written, so no answer is lost.
    const home = await mkdtemp(join(new URL(".", import.meta.url).pathname, ".tmp-config-network-"));
    made.push(home);
    await writeFile(join(home, "site-answers.json"), '{"version": 1, "answers": [');
    for (const readAnswers of [trustFile(home, "site-answers.json"), async () => Promise.reject(new Error("EACCES"))]) {
      const failed = await command(["l"], [request()], { readAnswers });
      expect([failed.code, failed.written, failed.term.asked]).toEqual([1, [], []]);
      expect(failed.said.join("\n")).toContain("won't write over it");
    }
    expect(await readFile(join(home, "site-answers.json"), "utf8")).toBe('{"version": 1, "answers": [');
    const none = await command([], []);
    expect([none.code, none.said]).toEqual([0, ["No site requests are waiting on this machine."]]);
  });

  it("shows the host whole with the room's wording, punycode raw with its note, and asks again with the warning before an allow", async () => {
    const r = await command(["t", "y"], [request({ host: "xn--pypi-7ta.org", room_lists: "not_listed" })]);
    const screen = r.term.shown.join("");
    expect(screen).toContain("site: xn--pypi-7ta.org");
    expect(screen).toContain("punycode");
    expect(screen).toContain("runs here can't reach it unless the room's owner lists it too");
    expect(screen).toContain("domain fronting");
    expect(r.term.asked.at(-1)).toBe("Allow xn--pypi-7ta.org? [y/N] ");
    expect(r.written.at(-1)?.answers).toEqual([{ key: "key_1", workspace_id: ROOM, task_id: "tsk_one", host: "xn--pypi-7ta.org", outcome: "added_once", at: NOW + 1_000 }]);
    // Allow for this task never touches policy.json.
    expect(await r.policy()).toBe(r.text);
  });

  it("F-5, F-18: in a room with shell, with or without a repository, says adding a host lapses the acknowledgement until `trust --network` runs again", async () => {
    const f5 = await command(["r", "y"], [request()], { policy: `${JSON.stringify(policyConfig({ tools: ["read", "shell"], network: ["github.com"], repository: { full_name: "podsterdev/todo-app", provider_repo_id: 9001 } }), null, 2)}\n` });
    expect(f5.code).toBe(0);
    expect(f5.said.join("\n")).toContain(`unattended runs there ask you first until you run \`podster trust ${ROOM} --network\` again`);
    // F-18: a room with shell and no repository may be private or read references, so it says so too.
    const noRepo = await command(["r", "y"], [request()], { policy: `${JSON.stringify(policyConfig({ tools: ["read", "shell"], network: ["github.com"] }), null, 2)}\n` });
    expect(noRepo.said.join("\n")).toContain("the room is private, or runs read references");
    const plain = await command(["r", "y"], [request()], { policy: `${JSON.stringify(policyConfig({ tools: ["read"], network: ["github.com"] }), null, 2)}\n` });
    expect(plain.said.join("\n")).not.toContain("--network");
  });

  it("Allow in this room adds that one host to that room in policy.json, on a typed y only", async () => {
    const no = await command(["r", "n"], [request()]);
    expect([no.written, await no.policy()]).toEqual([[], no.text]);
    const yes = await command(["r", "y"], [request()]);
    expect(yes.code).toBe(0);
    const after = JSON.parse(await yes.policy());
    const before = JSON.parse(yes.text);
    expect(after.rooms[0].network).toEqual([...before.rooms[0].network, "pypi.org"]);
    expect(after.rooms[1]).toEqual(before.rooms[1]);
    expect(after.revision).toBe(before.revision + 1);
    expect(yes.written.at(-1)?.answers.map((a) => a.outcome)).toEqual(["added"]);
    // The file stays the owner's alone to read.
    expect(await readdir(yes.home)).toEqual(["policy.json"]);
  });

  it("never lets a host with an escape or other control character reach the prompt or a file", async () => {
    for (const host of ["\x1b[31mpypi.org", "pypi.org\x1b]0;x\x07", "py\rpi.org", "pypi\u0000.org", "pypi.org\n", "\u009bpypi.org"]) {
      // Runner never stores it, never files it, and never writes it into policy.json.
      expect(checkSiteRequests([request({ host })])).toBe("site_requests[0]");
      expect(plan({ hosts: [host] })).toEqual({ file: [], skipped: ["host_invalid"] });
      expect(applyNetworkAllow(`${JSON.stringify(policyConfig())}\n`, ROOM, host, "/home/owner/.podster-runner")).toEqual({ ok: false, problem: "host_invalid" });
      expect(parseSiteAnswers({ version: 1, answers: [answer({ host })] })).toBeNull();
      // And a record that somehow holds one is never shown or answered.
      const r = await command(["r", "y"], [request({ host })]);
      expect([r.code, r.written, r.term.asked]).toEqual([0, [], []]);
      expect([...r.term.shown, ...r.said].join("")).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
      expect(await r.policy()).toBe(r.text);
    }
  });

  it("Leave it out is recorded; skip records nothing; a room the policy doesn't hold adds nothing", async () => {
    const r = await command(["l", "", "r", "y"], [request(), request({ key: "key_2", host: "files.example.com", filed_at: NOW + 1 }), request({ key: "key_3", workspace_id: "ws_room_nine", host: "x.example.com", filed_at: NOW + 2 })]);
    expect(r.written.at(-1)?.answers.map((a) => [a.key, a.outcome])).toEqual([["key_1", "left_out"]]);
    expect(r.said.some((l) => l.includes("no entry for room ws_room_nine"))).toBe(true);
    expect(await r.policy()).toBe(r.text);
  });

  it("writes nothing over a policy.json that changed while the owner answered", async () => {
    const home = await mkdtemp(join(new URL(".", import.meta.url).pathname, ".tmp-config-network-"));
    made.push(home);
    const text = `${JSON.stringify(policyConfig(), null, 2)}\n`;
    await writeFile(join(home, "policy.json"), text, { mode: 0o600 });
    const policy = policyText(home);
    const written: SiteAnswers[] = [];
    const said: string[] = [];
    const replies = ["r"];
    const term: Terminal = {
      inputIsTTY: true,
      outputIsTTY: true,
      write: () => undefined,
      question: async () => {
        // The owner edits policy.json in another window before typing y.
        if (replies.length === 0) {
          await writeFile(join(home, "policy.json"), text.replace('"revision": 1', '"revision": 2'));
          return "y";
        }
        return replies.shift() as string;
      },
    };
    // The command read the policy before the owner's edit: the guarded write must keep the edit.
    const guarded = { ...policy, read: async () => text };
    const code = await runConfigNetwork({ home, terminal: term, now: () => NOW, say: (l) => void said.push(l), runs: async () => ({ ...emptyRuns(), site_requests: [request()] }), policy: guarded, answers: { read: async () => null, write: async (r) => void written.push(r) }, closer: fakeCloser().closer });
    expect(code).toBe(0);
    expect(written).toEqual([]);
    expect(said.some((l) => l.includes("changed while you answered"))).toBe(true);
    expect(JSON.parse(await readFile(join(home, "policy.json"), "utf8")).revision).toBe(2);
  });
});

describe("podster config network closes Podster's request before it applies any answer (the architect's ruling 2026-12-13)", () => {
  const SRQ = `srq_${"0".repeat(32)}`;
  const answersText = JSON.stringify({ version: 1, answers: [answer({ key: "key_old", host: "old.example.com", outcome: "left_out" })] });

  it("reads Podster's answer strictly: only this request closed with this answer lets anything apply", () => {
    const r = request();
    expect(readCloseAnswer(r, "added_once", { request_id: SRQ, state: "added_once" })).toEqual({ kind: "closed" });
    expect(readCloseAnswer(r, "added", { request_id: SRQ, state: "declined" })).toEqual({ kind: "declined" });
    expect(readCloseAnswer(r, "added", { request_id: SRQ, state: "expired" })).toEqual({ kind: "ended", state: "expired" });
    expect(readCloseAnswer(r, "added", { request_id: SRQ, state: "added_once" })).toEqual({ kind: "ended", state: "added_once" });
    for (const bad of [null, "added", {}, { request_id: SRQ }, { request_id: SRQ, state: "open" }, { request_id: SRQ, state: "Added" }, { request_id: `srq_${"1".repeat(32)}`, state: "added" }]) {
      expect(readCloseAnswer(r, "added", bad)).toEqual({ kind: "unclear" });
    }
    expect(readCloseAnswer(request({ request_id: null }), "added", { request_id: null, state: "added" })).toEqual({ kind: "unclear" });
  });

  it("closes with the owner's answer first, then writes: Allow for this task, Allow in this room and Leave it out", async () => {
    const once = await command(["t", "y"], [request()]);
    expect(once.close.events).toEqual(["close:added_once", "answers"]);
    expect(once.close.calls).toEqual([{ capability: "close_runner_site_request", args: { workspace_id: ROOM, request_id: SRQ, outcome: "added_once", idempotency_key: "close_key_1" } }]);
    const room = await command(["r", "y"], [request()]);
    expect(room.close.events).toEqual(["close:added", "policy", "answers"]);
    expect(JSON.parse(await room.policy()).rooms[0].network).toContain("pypi.org");
    const left = await command(["l"], [request()]);
    expect(left.close.events).toEqual(["close:left_out", "answers"]);
    expect(left.written.at(-1)?.answers.map((a) => a.outcome)).toEqual(["left_out"]);
    // IDs and codes only in the log: never the host.
    expect([...once.logged, ...room.logged, ...left.logged].every((l) => !/pypi\.org/.test(l) && l.includes(SRQ))).toBe(true);
    expect(once.logged).toEqual([logLine("site_request.closed", "closed", { workspace: ROOM, task: "tsk_one", target: SRQ, code: "added_once" })]);
    // A refused y, or a skip, closes nothing.
    const no = await command(["t", "n", ""], [request(), request({ key: "key_2", host: "files.example.com", filed_at: NOW + 1 })]);
    expect(no.close.calls).toEqual([]);
  });

  const failures: [string, () => ReturnType<typeof fakeCloser>, string][] = [
    ["a network error", () => fakeCloser({ answer: () => { throw new GatewayError(0, "network"); } }), "couldn't be reached"],
    ["a server error", () => fakeCloser({ answer: () => { throw new GatewayError(503, "unavailable"); } }), "couldn't be reached"],
    ["a refusal", () => fakeCloser({ answer: () => { throw new GatewayError(403, "not_allowed"); } }), "refused to close this request (not_allowed)"],
    ["an unknown request", () => fakeCloser({ answer: () => { throw new GatewayError(403, "not_allowed"); } }), "not_allowed"],
    ["an ended connection", () => fakeCloser({ answer: () => { throw new AuthorityEnded(); } }), "connection has ended"],
    ["a room that disconnected the agent", () => fakeCloser({ answer: () => { throw new GatewayError(403, "access_revoked"); } }), `isn't connected to room ${ROOM} any more`],
    ["a pairing without the close", () => fakeCloser({ granted: ["request_runner_site"] }), "before Runner could close"],
    ["no pairing here", () => fakeCloser({ open: () => { throw new Error("not paired"); } }), "is it paired?"],
    ["an answer for another request", () => fakeCloser({ answer: (a) => ({ request_id: `srq_${"1".repeat(32)}`, state: a.outcome }) }), "didn't say this request closed"],
    ["an unreadable answer", () => fakeCloser({ answer: () => "closed" }), "didn't say this request closed"],
    ["a request still open", () => fakeCloser({ answer: (a) => ({ request_id: a.request_id, state: "open" }) }), "didn't say this request closed"],
    ["a request that expired", () => fakeCloser({ answer: (a) => ({ request_id: a.request_id, state: "expired" }) }), "closed already (expired)"],
    ["a request the controller declined on the web", () => fakeCloser({ answer: (a) => ({ request_id: a.request_id, state: "declined" }) }), "already left pypi.org out on Podster"],
  ];
  for (const [name, make, says] of failures) {
    it(`applies and records nothing after ${name}, leaving policy.json and site-answers.json byte for byte`, async () => {
      for (const replies of [["t", "y"], ["r", "y"], ["l"]]) {
        const home = await mkdtemp(join(new URL(".", import.meta.url).pathname, ".tmp-config-network-"));
        made.push(home);
        await writeFile(join(home, "site-answers.json"), answersText, { mode: 0o600 });
        const close = make();
        const r = await command(replies, [request()], { close, readAnswers: trustFile(home, "site-answers.json") });
        expect(r.code).toBe(0);
        expect(r.written).toEqual([]);
        expect(close.events.filter((e) => !e.startsWith("close:"))).toEqual([]);
        expect(await r.policy()).toBe(r.text);
        expect(await readFile(join(home, "site-answers.json"), "utf8")).toBe(answersText);
        expect(r.said.join("\n")).toContain(says);
        expect(r.said.join("\n")).toContain("nothing was changed or recorded for this one");
        expect(r.said.at(-1)).toBe("0 of 1 answered.");
        expect(r.logged.every((l) => !/pypi\.org/.test(l) && l.includes('"outcome":"not_closed"'))).toBe(true);
      }
    });
  }

  it("tells a room that disconnected the agent apart from an ended or outdated pairing, by the API's code alone", async () => {
    const room = await command(["l"], [request()], { close: fakeCloser({ answer: () => { throw new GatewayError(403, "access_revoked"); } }) });
    expect(room.said[0]).toBe(`Podster says this agent isn't connected to room ${ROOM} any more. A room owner can reconnect it there; pairing again won't help. Runner applies an answer only once Podster has closed its request, so nothing was changed or recorded for this one.`);
    expect(room.logged).toEqual([logLine("site_request.closed", "not_closed", { workspace: ROOM, task: "tsk_one", target: SRQ, code: "room_access_ended", status: 403 })]);
    // The agent's own connection ending (agent_disconnected, which the poller reads as AuthorityEnded) keeps its words.
    const ended = await command(["l"], [request()], { close: fakeCloser({ answer: () => { throw new AuthorityEnded(); } }) });
    expect(ended.said[0]).toContain("Podster says this agent's connection has ended. Pair again from Podster to go on.");
    expect(meaningOf(new GatewayError(403, "agent_disconnected"))).toBe("authority");
    expect(roomAccessEnded(new GatewayError(403, "agent_disconnected"))).toBe(false);
    expect(roomAccessEnded(new GatewayError(404, "access_revoked"))).toBe(false);
    // So does a pairing made before Runner could close (no bit 31), whatever the room says.
    const old = await command(["l"], [request()], { close: fakeCloser({ granted: ["request_runner_site"], answer: () => { throw new GatewayError(403, "access_revoked"); } }) });
    expect(old.said[0]).toContain("This agent's pairing was made before Runner could close a site request. Only a new pairing, which makes a new agent, can.");
    expect(old.close.calls).toEqual([]);
  });

  it("takes a request already closed with the same answer as closed, so an answer whose write failed applies on the next try", async () => {
    // The first try closed it as added, then policy.json changed before the write: nothing was added or recorded.
    const home = await mkdtemp(join(new URL(".", import.meta.url).pathname, ".tmp-config-network-"));
    made.push(home);
    const text = `${JSON.stringify(policyConfig(), null, 2)}\n`;
    await writeFile(join(home, "policy.json"), text, { mode: 0o600 });
    const server = new Map<string, string>();
    const closer = fakeCloser({ answer: (a) => (server.has(String(a.request_id)) || server.set(String(a.request_id), String(a.outcome)), { request_id: a.request_id, state: server.get(String(a.request_id)) }) });
    const written: SiteAnswers[] = [];
    const said: string[] = [];
    const files = policyText(home);
    const first = await runConfigNetwork({ home, terminal: terminal(["r", "y"]), now: () => NOW, say: (l) => void said.push(l), runs: async () => ({ ...emptyRuns(), site_requests: [request()] }), policy: { read: files.read, write: async (next) => files.write(next, "not the text read") }, answers: { read: async () => null, write: async (r) => void written.push(r) }, closer: closer.closer });
    expect([first, written, await readFile(join(home, "policy.json"), "utf8")]).toEqual([0, [], text]);
    expect(said.join("\n")).toContain("Podster's request is closed; run `podster config network` again");
    // The second try closes again: the server answers added, unchanged, and the host is added.
    const second = await runConfigNetwork({ home, terminal: terminal(["r", "y"]), now: () => NOW, say: (l) => void said.push(l), runs: async () => ({ ...emptyRuns(), site_requests: [request()] }), policy: files, answers: { read: async () => null, write: async (r) => void written.push(r) }, closer: closer.closer });
    expect(second).toBe(0);
    expect(JSON.parse(await readFile(join(home, "policy.json"), "utf8")).rooms[0].network).toContain("pypi.org");
    expect(written.at(-1)?.answers.map((a) => a.outcome)).toEqual(["added"]);
    expect(closer.calls.map((c) => c.args.outcome)).toEqual(["added", "added"]);
    // A host policy.json already lists is still closed first, then recorded.
    const listed = await command(["r", "y"], [request({ host: "github.com" })]);
    expect(listed.close.events).toEqual(["close:added", "answers"]);
  });

  it("a request Podster never confirmed: Leave it out is recorded here only, an Allow is refused, and nothing is sent", async () => {
    const left = await command(["l"], [request({ state: "unknown", request_id: null })]);
    expect([left.close.calls, left.close.opened()]).toEqual([[], 0]);
    expect(left.written.at(-1)?.answers.map((a) => a.outcome)).toEqual(["left_out"]);
    for (const replies of [["t", "y"], ["r", "y"]]) {
      const r = await command(replies, [request({ state: "unknown", request_id: null })]);
      expect([r.close.calls, r.close.opened(), r.written, await r.policy()]).toEqual([[], 0, [], r.text]);
      expect(r.said.join("\n")).toContain("never confirmed this request");
    }
  });

  it("opens the agent's connection once for many answers, and not at all for skips", async () => {
    const r = await command(["t", "y", "l"], [request(), request({ key: "key_2", host: "files.example.com", filed_at: NOW + 1, request_id: `srq_${"2".repeat(32)}` })]);
    expect(r.close.opened()).toBe(1);
    expect(r.close.calls.map((c) => [c.args.request_id, c.args.outcome])).toEqual([[SRQ, "added_once"], [`srq_${"2".repeat(32)}`, "left_out"]]);
    const skipped = await command([""], [request()]);
    expect(skipped.close.opened()).toBe(0);
  });
});

describe("who names the site request tool", () => {
  it("only the site requests module, the lifecycle's import of it and the capability list name request_runner_site or close_runner_site_request", async () => {
    const src = new URL("../src/", import.meta.url);
    for (const file of (await readdir(src, { recursive: true })).filter((f) => f.endsWith(".ts"))) {
      const text = await readFile(new URL(file, src), "utf8");
      const allowed = ["core/site-requests.ts", "core/capabilities.ts"].includes(file);
      expect([file, /["'](request_runner_site|close_runner_site_request)["']/.test(text) && !allowed]).toEqual([file, false]);
    }
  });
});
