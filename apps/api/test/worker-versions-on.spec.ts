import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

// Ruling 121: the switch as a deployment would set it. This file's project binds `CONTENT_VERSION_CHECK` to exactly
// "true" as a Worker variable, with the owner's record, and nothing else turns the check on here: no D1 test table.
// `worker-versions.spec.ts` covers everything else with the test table, in a partition of its own.
//
// This project shares the stand-in's default partition, so it never resets it: it seeds only the two Workers'
// deployments, which no other file reads, and counts only deployments reads.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { control: string; partition: string; workerVersions: string };
const [CONTENT, OUTBOUND] = FAKE.workerVersions.split(" ");
const OTHER = "00000000-0000-4000-8000-0000000000c3";
const fake = (path: string, body?: unknown) => fetch(`https://${FAKE.control}${path}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const at = (id: string) => [{ id: "deployment-1", versions: [{ version_id: id, percentage: 100 }] }];
const seed = (content: string, outbound: string) => fake("/seed", { deployments: { "podster-content": at(content), "podster-outbound": at(outbound) } });
const reads = async () => ((await (await fake("/state")).json()) as { calls: { op: string }[] }).calls.filter((call) => call.op === "worker.deployments").length;
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const pass = async () => (await (await moderation().fetch("https://do/reconcile/versions", { method: "POST" })).json()) as any;
const found = async () => (((await (await moderation().fetch("https://do/takedown-findings")).json()) as { findings: { code: string; subject: string; detail: string | null }[] }).findings)
  .filter((finding) => finding.code.startsWith("worker_version_")).map((finding) => `${finding.code} ${finding.subject} ${finding.detail}`);

afterEach(async () => {
  await runInDurableObject(moderation(), (_: any, state: any) => void state.storage.sql.exec("DELETE FROM takedown_finding WHERE code LIKE 'worker_version_%'"));
});

describe("the version check, switched on by its variable", () => {
  it("runs when CONTENT_VERSION_CHECK is exactly \"true\", with no test table", async () => {
    expect([BINDINGS.CONTENT_VERSION_CHECK, FAKE.partition]).toEqual(["true", "default"]);
    const tables = await BINDINGS.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'test_version_%'").all();
    expect(tables.results).toEqual([]);
    await seed(CONTENT, OUTBOUND);
    const before = await reads();
    expect(await pass()).toEqual({ code: "ran", workers: { "podster-content": "match", "podster-outbound": "match" } });
    expect(await reads()).toBe(before + 2);
    await seed(OTHER, OUTBOUND);
    await pass();
    expect(await found()).toEqual([`worker_version_differs podster-content ${OTHER}`]);
  });
});
