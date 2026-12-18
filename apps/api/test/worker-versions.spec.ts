import { createExecutionContext, createScheduledController, env, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
// The Worker's own entry, as it is built: the scheduled handler is called on it directly, since no schedule calls it.
import ApiWorker from "../build/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIds } from "./fake-ids";

// Ruling 121 (docs/spec/WORKER-VERSION-RECONCILE.md; the M6 security review's F-3, threat T22): every 5 minutes, while
// `CONTENT_VERSION_CHECK` is exactly `true`, the Moderation object reads `podster-content`'s and `podster-outbound`'s
// latest deployments with the check's own read token and compares them with the owner's record,
// `CONTENT_WORKER_VERSIONS`. A difference or a failed read is a finding, and nothing else.
//
// No environment sets the switch, so each test here switches it on through D1 (test builds only), and gives the record
// and any other setting it needs as written, through `test_version_settings`. The provider is the stand-in in
// `fake-content.ts`, in a partition of this file's own: it counts every deployments read and is reset before each test.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { account: string; scriptsToken: string; routingToken: string; versionsToken: string; control: string; partition: string };
const IDS = fakeIds("worker-versions");
/** A Worker version ID, a UUID, from this file's block. */
const version = (n: number) => `00000000-0000-4000-8000-${String(IDS.id(n)).padStart(12, "0")}`;
const [CONTENT, OUTBOUND, OTHER] = [version(1), version(2), version(3)];
const RECORD = `${CONTENT} ${OUTBOUND}`;
const ENTRIES_CRON = "*/5 * * * *";
const SCRIPTS_CRON = "0 * * * *";

const fake = (path: string, body?: unknown) => fetch(`https://${FAKE.control}${path}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
type Call = { op: string; name: string; status: number };
const reads = async () => ((await (await fake("/state")).json()) as { calls: Call[] }).calls.filter((call) => call.op === "worker.deployments");
const entryLists = async () => ((await (await fake("/state")).json()) as { calls: Call[] }).calls.filter((call) => call.op === "entry.list").length;
const fault = (body: object) => fake("/fault", { op: "worker.deployments", ...body });
/** One deployment holding one version at 100 %. */
const at = (id: string) => [{ id: "deployment-1", versions: [{ version_id: id, percentage: 100 }] }];
const seed = (content: unknown, outbound: unknown) => fake("/seed", { deployments: { "podster-content": content, "podster-outbound": outbound } });

const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
/** One pass, as the scheduled handler calls it: its summary. */
const pass = async () => (await (await moderation().fetch("https://do/reconcile/versions", { method: "POST" })).json()) as any;
type Finding = { code: string; subject: string; detail: string | null; seen: number };
/** The check's findings, as operators read them, one line each: code, subject and detail. */
const findings = async () => {
  const all = ((await (await moderation().fetch("https://do/takedown-findings")).json()) as { findings: Finding[] }).findings;
  return all.filter((finding) => finding.code.startsWith("worker_version_"));
};
const found = async () => (await findings()).map((finding) => `${finding.code} ${finding.subject} ${finding.detail}`).sort();
async function scheduled(cron: string, bindings: object = env) {
  const ctx = createExecutionContext();
  await new (ApiWorker as any)(ctx, bindings).scheduled(createScheduledController({ cron, scheduledTime: new Date() }));
  await waitOnExecutionContext(ctx);
}

const db = (query: string, ...values: unknown[]) => BINDINGS.DB.prepare(query).bind(...values).run();
const switchOn = () => db("CREATE TABLE IF NOT EXISTS test_version_check_on (x INTEGER)");
/** The check's settings as written, for test builds: `null` is unset. Names not given are as bound. */
async function settings(values: Record<string, string | null>) {
  await db("DELETE FROM test_version_settings");
  for (const [name, value] of Object.entries(values)) await db("INSERT INTO test_version_settings (name, value) VALUES (?, ?)", name, value);
}

beforeEach(async () => {
  await fake("/reset");
  await db("DROP TABLE IF EXISTS test_version_check_on");
  await db("CREATE TABLE IF NOT EXISTS test_version_settings (name TEXT, value TEXT)");
  await settings({ CONTENT_WORKER_VERSIONS: RECORD });
  await seed(at(CONTENT), at(OUTBOUND));
  // The object makes its tables on its first call; then this test starts from no finding of the check's.
  await moderation().fetch("https://do/takedown-findings");
  await inModeration((sql) => void sql.exec("DELETE FROM takedown_finding WHERE code LIKE 'worker_version_%'"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db("DROP TABLE IF EXISTS test_version_check_on");
  await db("DROP TABLE IF EXISTS test_version_settings");
});

describe("the content and outbound Workers' version check", () => {
  it("is off by default: no deployments read, no finding, and no environment sets it or binds its settings", async () => {
    expect(FAKE.partition).toBe("worker-versions");
    await scheduled(ENTRIES_CRON);
    // An environment's switch is exactly `true` or off: the handler's own read of these calls nothing.
    for (const written of ["false", "True", "TRUE", "1", " true", ""]) await scheduled(ENTRIES_CRON, { ...env, CONTENT_VERSION_CHECK: written });
    expect(await pass()).toEqual({ code: "off" });
    expect(await reads()).toEqual([]);
    expect(await findings()).toEqual([]);
    // Not as a variable, not in a comment: the file doesn't hold any of the three names.
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    for (const name of ["CONTENT_VERSION_CHECK", "CONTENT_VERSIONS_TOKEN", "CONTENT_WORKER_VERSIONS"]) expect(wrangler).not.toContain(name);
  });

  it("reads both Workers with its own token every 5 minutes, whatever the content provider, and finds nothing when both match", async () => {
    await switchOn();
    await scheduled(ENTRIES_CRON);
    // The stand-in answers only the versions token, so a 200 is that token's.
    expect((await reads()).map((call) => `${call.name} ${call.status}`)).toEqual(["podster-content 200", "podster-outbound 200"]);
    // With no content provider configured, it still runs: a swapped content Worker serves the domain anyway.
    await scheduled(ENTRIES_CRON, { ...env, CONTENT_DOMAIN: undefined });
    expect((await reads()).length).toBe(4);
    // Not on the hourly schedule.
    await scheduled(SCRIPTS_CRON);
    expect((await reads()).length).toBe(4);
    expect(await pass()).toEqual({ code: "ran", workers: { "podster-content": "match", "podster-outbound": "match" } });
    expect(await findings()).toEqual([]);
  });

  it("tells a differing version on every pass that reads it, by the Worker and the live version", async () => {
    await switchOn();
    await seed(at(OTHER), at(OUTBOUND));
    expect((await pass()).workers).toEqual({ "podster-content": "differs", "podster-outbound": "match" });
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`]);
    await pass();
    expect((await findings()).map((finding) => finding.seen)).toEqual([2]);
    // Only the latest deployment counts: an older one at the recorded version is history.
    await seed([...at(OTHER), ...at(CONTENT)], [...at(OUTBOUND), ...at(OTHER)]);
    await pass();
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`]);
  });

  it("tells a deployment split between versions as `split`, and none at all as `none`", async () => {
    await switchOn();
    await seed([{ id: "deployment-2", versions: [{ version_id: CONTENT, percentage: 50 }, { version_id: OTHER, percentage: 50 }] }], []);
    await pass();
    expect(await found()).toEqual(["worker_version_differs podster-content split", "worker_version_differs podster-outbound none"]);
  });

  it("tells a failed read as unread, decides nothing by it, and keeps a difference already told", async () => {
    await switchOn();
    await seed(at(OTHER), at(OUTBOUND));
    await pass();
    // 401 and 403 are refusals.
    for (const status of [401, 403]) {
      await fault({ times: 2, status });
      expect((await pass()).workers).toEqual({ "podster-content": "unread", "podster-outbound": "unread" });
      expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`, "worker_version_unread podster-content refused", "worker_version_unread podster-outbound refused"]);
    }
    // A body not of the shape expected, and a Worker the account doesn't have (404).
    await fake("/reset");
    await fake("/seed", { deployments: { "podster-content": at(OTHER) } });
    await fault({ times: 1, body: JSON.stringify({ success: true, errors: [], messages: [], result: { deployments: "x" } }) });
    await pass();
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`, "worker_version_unread podster-content unshaped", "worker_version_unread podster-outbound unshaped"]);
    // A 500 and no answer at all are unavailable.
    await seed(at(OTHER), at(OUTBOUND));
    await fault({ times: 1, status: 500 });
    await fault({ times: 1, throws: true });
    await pass();
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`, "worker_version_unread podster-content unavailable", "worker_version_unread podster-outbound unavailable"]);
  });

  it("takes both kinds away on the first good read that matches", async () => {
    await switchOn();
    await seed(at(OTHER), at(OUTBOUND));
    await pass();
    await fault({ times: 2, status: 503 });
    await pass();
    expect((await found()).length).toBe(3);
    await seed(at(CONTENT), at(OUTBOUND));
    await pass();
    expect(await found()).toEqual([]);
    // A good read that differs takes the unread row away and keeps the difference.
    await fault({ times: 1, status: 503 });
    await pass();
    await seed(at(OTHER), at(OUTBOUND));
    await pass();
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`]);
  });

  it("reads nothing and tells `missing` when the account, the token or the record is missing, malformed or a token is reused", async () => {
    await switchOn();
    const cases: Record<string, string | null>[] = [
      { CONTENT_WORKER_VERSIONS: null },
      { CONTENT_WORKER_VERSIONS: "" },
      { CONTENT_WORKER_VERSIONS: CONTENT },
      { CONTENT_WORKER_VERSIONS: `${CONTENT} ${OUTBOUND} ${OTHER}` },
      { CONTENT_WORKER_VERSIONS: `${CONTENT.replace("0", "A")} ${OUTBOUND}` },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_VERSIONS_TOKEN: null },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_VERSIONS_TOKEN: "short" },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_VERSIONS_TOKEN: FAKE.scriptsToken },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_VERSIONS_TOKEN: FAKE.routingToken },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_STORE_TOKEN: FAKE.versionsToken },
      { CONTENT_WORKER_VERSIONS: RECORD, CUSTOM_HOSTNAME_TOKEN: FAKE.versionsToken },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_ACCOUNT_ID: null },
      { CONTENT_WORKER_VERSIONS: RECORD, CONTENT_ACCOUNT_ID: "not-an-account" },
    ];
    for (const values of cases) {
      await settings(values);
      expect(await pass(), JSON.stringify(values)).toEqual({ code: "missing" });
      expect(await found(), JSON.stringify(values)).toEqual(["worker_version_unread CONTENT_VERSION_CHECK missing"]);
    }
    expect(await reads()).toEqual([]);
    expect((await findings())[0].seen).toBe(cases.length);
    // Set right again, the next pass takes the finding away and reads.
    await settings({ CONTENT_WORKER_VERSIONS: `  ${CONTENT}\t${OUTBOUND}\n` });
    expect((await pass()).code).toBe("ran");
    expect(await found()).toEqual([]);
    expect((await reads()).length).toBe(2);
  });

  it("leaves the entries pass as it is when its reads fail", async () => {
    await switchOn();
    const entriesPass = () => inModeration((sql) => sql.exec("SELECT last_code FROM reconcile_pass WHERE pass = 'entries'").toArray()[0]?.last_code ?? null);
    await scheduled(ENTRIES_CRON);
    const clean = await entriesPass();
    expect(clean).not.toBeNull();
    expect(await entryLists()).toBe(1);
    await inModeration((sql) => void sql.exec("DELETE FROM reconcile_pass WHERE pass = 'entries'"));
    await fault({ times: 1, status: 500 });
    await fault({ times: 1, throws: true });
    await scheduled(ENTRIES_CRON);
    expect(await entriesPass()).toBe(clean);
    expect(await entryLists()).toBe(2);
    expect(await found()).toEqual(["worker_version_unread podster-content unavailable", "worker_version_unread podster-outbound unavailable"]);
  });

  it("logs codes and the Workers' fixed names, never a version ID, the account or a token", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    await switchOn();
    await seed(at(OTHER), [{ id: "deployment-3", versions: [{ version_id: OUTBOUND, percentage: 50 }, { version_id: OTHER, percentage: 50 }] }]);
    await scheduled(ENTRIES_CRON);
    await fault({ times: 2, status: 403 });
    await pass();
    await seed(at(CONTENT), at(OUTBOUND));
    await pass();
    await settings({ CONTENT_WORKER_VERSIONS: RECORD, CONTENT_VERSIONS_TOKEN: FAKE.scriptsToken });
    await pass();
    const said = lines.join("\n");
    for (const code of ["code=worker_version_differs", "code=worker_version_unread", "code=match", "code=missing"]) expect(said).toContain(code);
    for (const secret of [CONTENT, OUTBOUND, OTHER, FAKE.account, FAKE.versionsToken, FAKE.scriptsToken]) expect(said).not.toContain(secret);
  });
});
