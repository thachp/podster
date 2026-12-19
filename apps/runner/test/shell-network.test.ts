// F-5 of the M7 security review (the architect's decision of 2026-12-18): an unattended room with `shell`, a listed host
// and a repository Runner hasn't read as public needs the owner's shell-and-network acknowledgement for its exact hosts.
// It's accepted only by the typed word at a terminal through `podster trust <ws_…> --network`, stored in Runner's own
// `shell-network.json` bound to the room, the trust statement's version and hash and the hosts, and lapses when the
// hosts change. Without it, unattended runs ask (`shell_network_not_acknowledged`); attended runs are unchanged.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluate, networkConditions, NETWORK_CONDITIONS } from "../src/core/policy.js";
import { autoFacts, specialistFacts } from "../src/core/specialists.js";
import { planSetup, previewScreen } from "../src/core/setup.js";
import {
  acknowledgedNetwork,
  NETWORK_FILE,
  NETWORK_WORD,
  networkPointer,
  networkScreen,
  parseNetworkRecord,
  prunedNetworkRecord,
  TRUST_STATEMENT,
  TRUST_STATEMENT_SHA256,
  TRUST_STATEMENT_VERSION,
  withNetworkAcknowledgement,
} from "../src/core/trust.js";
import { askScreen, type Terminal } from "../src/node/prompter.js";
import { runTrust } from "../src/node/trust-command.js";
import { trustFile } from "../src/node/trust-file.js";

const OWNER = "org_owner";
const ROOM = "ws_room_one";
const NOW = 1_800_000_000_000;
const REPO = { full_name: "podsterdev/todo-app", provider_repo_id: 9001 };
const HOSTS = ["registry.npmjs.org", "pypi.org"];
const CAPS = { spend_micro_usd: 2_000_000, run_time_ms: 30 * 60_000, turns: 40, output_tokens: 50_000, max_tokens: 4_096 };

const room = (extra: Record<string, unknown> = {}) => ({
  room_id: ROOM,
  mode: "unattended",
  allowed_orgs: [],
  acknowledged: { public_room_warning: false },
  tools: ["read", "search", "write", "edit", "shell"],
  network: [...HOSTS],
  repository: { ...REPO },
  ...extra,
});
const config = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  revision: 1,
  owner_org: OWNER,
  adapter: "claude_agent_sdk",
  workspace_root: "/Users/owner/podster-work",
  caps: { ...CAPS },
  day_caps: { spend_micro_usd: 10_000_000 },
  rooms: [room(extra)],
});
const author = { id: "per_Person1", org: OWNER, external: false, active: true, written_at: 1_700_000_000_000 };
const requester = { id: "per_Person1", org: OWNER, external: false, active: true };
const input = (extra: Record<string, unknown> = {}) => ({
  config: config(),
  provenance: {
    room_visibility: "private",
    requester,
    inputs: [
      { input: "title", external: false, authors: [author] },
      { input: "instructions", external: false, authors: [author] },
    ],
  },
  prompt: { inputs: ["title", "instructions"], change_request_event_id: null },
  task: { id: "tsk_one", workspace_id: ROOM },
  authority_fresh: true,
  budget: { spent_today_micro_usd: 0, reserved_micro_usd: 0 },
  trusted_rooms: [ROOM],
  now: NOW,
  ...extra,
});
/** A public room (its warning accepted), so only the other two conditions can apply. */
const publicConfig = (extra: Record<string, unknown> = {}) => config({ acknowledged: { public_room_warning: true }, ...extra });
const publicInput = (extra: Record<string, unknown> = {}) => {
  const base = input({ config: publicConfig() });
  return { ...base, provenance: { ...base.provenance, room_visibility: "public" }, ...extra };
};
const acked = (hosts: string[] = HOSTS) => [{ room_id: ROOM, hosts: [...hosts].sort(), shell: true }];
const stored = (extra: Record<string, unknown> = {}) => ({ room_id: ROOM, statement_version: TRUST_STATEMENT_VERSION, statement_sha256: TRUST_STATEMENT_SHA256, hosts: [...HOSTS].sort(), shell: true, accepted_at: NOW - 1, ...extra });

describe("the trust statement states it (point 3)", () => {
  it("names the acknowledgement, the command and all three conditions, at version 3", () => {
    expect(TRUST_STATEMENT_VERSION).toBe(3);
    expect(TRUST_STATEMENT).toContain("version 3");
    expect(TRUST_STATEMENT).toContain("podster trust <room> --network");
    const flat = TRUST_STATEMENT.replace(/\s+/g, " ");
    expect(flat).toContain("counts a repository as private until it has read it as public");
    expect(flat).toContain("where the repository isn't read as public, the room is private, or the run reads references");
    expect(flat).toContain("room items it reads as references");
  });
});

describe("unattended runs with shell, a host and a private repository need it", () => {
  it("asks without it, and runs with it", () => {
    for (const given of [undefined, [], null, "x", [{ room_id: "ws_other", hosts: HOSTS, shell: true }], [{ room_id: ROOM }], [{ room_id: ROOM, hosts: ["Not A Host"], shell: true }], [{ room_id: ROOM, hosts: [...HOSTS].sort() }], [{ room_id: ROOM, hosts: [...HOSTS].sort(), shell: false }]])
      expect(evaluate(input(given === undefined ? {} : { network_acknowledged: given }))).toMatchObject({ outcome: "ask", reason: "shell_network_not_acknowledged" });
    expect(evaluate(input({ network_acknowledged: acked() }))).toMatchObject({ outcome: "run", reason: "unattended_eligible" });
  });

  it("comes after the trust statement: an untrusted room still asks for that first", () => {
    expect(evaluate(input({ trusted_rooms: [] }))).toMatchObject({ outcome: "ask", reason: "trust_statement_not_accepted" });
  });

  it("lapses when the room's listed hosts change, added or removed", () => {
    expect(evaluate(input({ network_acknowledged: acked([HOSTS[0]]) }))).toMatchObject({ outcome: "ask", reason: "shell_network_not_acknowledged" });
    expect(evaluate(input({ network_acknowledged: acked([...HOSTS, "crates.io"]) }))).toMatchObject({ outcome: "ask", reason: "shell_network_not_acknowledged" });
  });

  it("asks for a run that would reach a host allowed for one task only", () => {
    expect(evaluate(input({ network_acknowledged: acked(), task_hosts: ["crates.io"] }))).toMatchObject({ outcome: "ask", reason: "shell_network_not_acknowledged" });
  });

  it("isn't needed without shell or a host, nor in a public room with references off whose repository is absent or read public", () => {
    const run = { outcome: "run", reason: "unattended_eligible" };
    expect(evaluate(input({ config: config({ tools: ["read", "write"] }) }))).toMatchObject(run);
    expect(evaluate(input({ config: config({ network: [] }) }))).toMatchObject(run);
    expect(evaluate(publicInput({ config: publicConfig({ repository: null }) }))).toMatchObject(run);
    expect(evaluate(publicInput({ public_repositories: [REPO.provider_repo_id] }))).toMatchObject(run);
    // Another repository read public, or a malformed list, isn't this one.
    for (const given of [[9002], "9001", [String(REPO.provider_repo_id)], null]) expect(evaluate(publicInput({ public_repositories: given }))).toMatchObject({ reason: "shell_network_not_acknowledged" });
  });

  it("leaves attended rooms as they were", () => {
    expect(evaluate(input({ config: config({ mode: "ask" }) }))).toMatchObject({ outcome: "ask", reason: "room_ask_first" });
  });

  it("tells the owner on the ask screen how to acknowledge it, and only there", () => {
    const view = { workspace_id: ROOM, task_id: "tsk_one", room_visibility: "private" as const, reason: "shell_network_not_acknowledged" as const, shell_network: { listed: true, listed_covered: false, task_hosts: false, because: ["repository_not_public" as const] }, requester: "per_Person1@org_owner", authors: [], inputs: [], tools: [], network: [], repository: null, caps: CAPS };
    const screen = askScreen(view as never).screen;
    for (const line of networkPointer(ROOM, view.shell_network)) expect(screen).toContain(line);
    expect(screen).toContain(`podster trust ${ROOM} --network`);
    expect(screen).not.toContain("allowed for this task only");
    expect(askScreen({ ...view, reason: "room_ask_first" } as never).screen).not.toContain("--network");
  });

  it("says a host allowed for one task always asks, and prints the command only where it would help", () => {
    const screen = (net: { listed: boolean; listed_covered: boolean; task_hosts: boolean }) =>
      askScreen({ workspace_id: ROOM, task_id: "tsk_one", room_visibility: "private", reason: "shell_network_not_acknowledged", shell_network: { ...net, because: ["room_private"] }, requester: "per_Person1@org_owner", authors: [], inputs: [], tools: [], network: [], repository: null, caps: CAPS } as never).screen;
    // Listed hosts already covered: only the task's own host asks, so no command.
    const covered = screen({ listed: true, listed_covered: true, task_hosts: true });
    expect(covered).toContain("A host allowed for one task always makes an unattended run");
    expect(covered).toContain("covers only the hosts the room's policy lists");
    expect(covered).not.toContain("--network");
    // A room with no listed hosts: the command could never help.
    const none = screen({ listed: false, listed_covered: false, task_hosts: true });
    expect(none).toContain("A host allowed for one task always makes an unattended run");
    expect(none).not.toContain("--network");
    // Listed hosts not covered, plus a task-only host: both said, and the command, which covers the listed ones.
    const both = screen({ listed: true, listed_covered: false, task_hosts: true });
    expect(both).toContain("A host allowed for one task always makes an unattended run");
    expect(both).toContain(`podster trust ${ROOM} --network`);
  });

  it("is named in setup's preview with the exact command", () => {
    const plan = planSetup({ existing: null, owner_org: OWNER, facts: { room_id: ROOM, org_id: OWNER }, workspace_root: "/Users/owner/podster-work", allow_room_org: false, runner_home: "/Users/owner/.podster-runner" });
    const screen = previewScreen(plan as never, { room_id: ROOM, org_id: OWNER }, OWNER, "/Users/owner/.podster-runner/policy.json");
    expect(screen).toContain(`podster trust ${ROOM} --network`);
  });
});

describe("the record", () => {
  it("counts only an acknowledgement of this trust statement's version and text, made no later than now", () => {
    expect(acknowledgedNetwork({ version: 1, rooms: [stored()] }, NOW)).toEqual(acked());
    expect(acknowledgedNetwork({ version: 1, rooms: [stored({ accepted_at: NOW + 1 })] }, NOW)).toEqual([]);
    expect(acknowledgedNetwork({ version: 1, rooms: [stored({ statement_version: 1 })] }, NOW)).toEqual([]);
    expect(acknowledgedNetwork({ version: 1, rooms: [stored({ statement_sha256: "a".repeat(64) })] }, NOW)).toEqual([]);
  });

  it("reads anything but Runner's own record as none", () => {
    for (const raw of [null, undefined, [], { version: 2, rooms: [stored()] }, { version: 1, rooms: [stored(), stored()] }, { version: 1, rooms: [stored({ extra: 1 })] }, { version: 1, rooms: [stored({ hosts: [] })] }, { version: 1, rooms: [stored({ hosts: ["pypi.org", "pypi.org"] })] }, { version: 1, rooms: [stored({ hosts: ["registry.npmjs.org", "pypi.org"] })] }, { version: 1, rooms: [stored({ hosts: ["localhost.localhost"] })] }, { version: 1, rooms: [stored({ shell: false })] }, { version: 1, rooms: [{ ...stored(), shell: undefined }] }])
      expect(acknowledgedNetwork(raw, NOW)).toEqual([]);
  });

  it("replaces a room's earlier acknowledgement, sorts the hosts, keeps other rooms, and refuses nothing to acknowledge", () => {
    const other = stored({ room_id: "ws_room_two", accepted_at: 7 });
    const next = withNetworkAcknowledgement(parseNetworkRecord({ version: 1, rooms: [stored({ hosts: ["pypi.org"], accepted_at: 5 }), other] }), ROOM, HOSTS, NOW);
    expect(next?.rooms).toEqual([other, stored({ accepted_at: NOW })]);
    expect(withNetworkAcknowledgement(null, ROOM, [], NOW)).toBeNull();
  });

  it("leaves out an acknowledgement the policy no longer matches: shell removed, other hosts, or the room gone", () => {
    const raw = { version: 1, rooms: [stored()] };
    const room = (extra: Record<string, unknown> = {}) => ({ room_id: ROOM, tools: ["read", "shell"], network: [...HOSTS], ...extra });
    expect(prunedNetworkRecord(raw, [room()])).toEqual({ record: raw, changed: false });
    // The listed order doesn't matter, only the set.
    expect(prunedNetworkRecord(raw, [room({ network: [...HOSTS].reverse() })])?.changed).toBe(false);
    for (const rooms of [[room({ tools: ["read"] })], [room({ network: [HOSTS[0]] })], [room({ network: [...HOSTS, "crates.io"] })], [room({ room_id: "ws_other" })], []])
      expect(prunedNetworkRecord(raw, rooms)).toEqual({ record: { version: 1, rooms: [] }, changed: true });
    // A record that isn't Runner's is left alone, and counts as none.
    expect(prunedNetworkRecord({ nonsense: true }, [room()])).toBeNull();
  });

  it("shows the room, every host, the version, the hash and the word", () => {
    const screen = networkScreen(ROOM, HOSTS);
    for (const want of [ROOM, ...HOSTS, `version ${TRUST_STATEMENT_VERSION}`, TRUST_STATEMENT_SHA256, NETWORK_WORD, NETWORK_FILE, "Nothing is sent to Podster"]) expect(screen).toContain(want);
  });
});

describe("`podster trust --network`: recorded only by the owner's typed word, for the policy's exact hosts", () => {
  const homes: string[] = [];
  afterEach(async () => {
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
  });
  const home = async (policy: unknown = config()) => {
    const h = await mkdtemp(join(tmpdir(), "runner-network-"));
    homes.push(h);
    if (policy !== null) await writeFile(join(h, "policy.json"), JSON.stringify(policy));
    return h;
  };
  const terminal = (answers: string[], tty = true): Terminal & { written: string[] } => {
    const written: string[] = [];
    return { inputIsTTY: tty, outputIsTTY: tty, written, write: (text) => void written.push(text), question: async () => answers.shift() ?? "" };
  };
  const said = () => {
    const lines: string[] = [];
    return { lines, say: (line: string) => void lines.push(line) };
  };
  const trust = (h: string, t: Terminal, s = said(), extra: Record<string, unknown> = {}) => runTrust({ home: h, room: ROOM, network: true, terminal: t, now: () => NOW, say: s.say, ...extra });

  it("records the room, the statement's version and hash, the policy's hosts sorted, and when, on the typed word", async () => {
    const h = await home();
    const t = terminal([NETWORK_WORD]);
    expect(await trust(h, t)).toBe(0);
    for (const want of [ROOM, ...HOSTS]) expect(t.written.join("")).toContain(want);
    expect(JSON.parse(await readFile(join(h, NETWORK_FILE), "utf8"))).toEqual({ version: 1, rooms: [stored({ accepted_at: NOW })] });
    expect(((await stat(join(h, NETWORK_FILE))).mode & 0o777).toString(8)).toBe("600");
    expect(acknowledgedNetwork(await trustFile(h, NETWORK_FILE)(), NOW)).toEqual(acked());
  });

  it("records nothing for any other answer, without a terminal, or with both flags", async () => {
    const h = await home();
    for (const answer of ["", "accept", "share", "yes", " Acknowledge"]) expect(await trust(h, terminal([answer]))).toBe(1);
    expect(await trust(h, terminal([NETWORK_WORD], false))).toBe(2);
    expect(await trust(h, terminal([NETWORK_WORD]), said(), { share: true })).toBe(2);
    await expect(stat(join(h, NETWORK_FILE))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a room without shell or hosts, one not in the policy, or a policy it can't read", async () => {
    for (const policy of [config({ tools: ["read", "write"] }), config({ network: [] }), { ...config(), rooms: [room({ room_id: "ws_other" })] }, { nonsense: true }, null]) {
      const h = await home(policy);
      const s = said();
      expect(await trust(h, terminal([NETWORK_WORD]), s)).toBe(1);
      expect(s.lines.join("\n")).toContain("Nothing was recorded");
      await expect(stat(join(h, NETWORK_FILE))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("won't write over a record it can't read as its own", async () => {
    const h = await home();
    await writeFile(join(h, NETWORK_FILE), "not json");
    expect(await trust(h, terminal([NETWORK_WORD]))).toBe(1);
    expect(await readFile(join(h, NETWORK_FILE), "utf8")).toBe("not json");
  });
});

describe("F-18 (ruling 131): a private room or references need it too, whatever the repository", () => {
  const ask = { outcome: "ask", reason: "shell_network_not_acknowledged" };
  const run = { outcome: "run", reason: "unattended_eligible" };
  const refs = { references_held: true };

  it("asks for each condition alone, and runs once the room is acknowledged", () => {
    // Repository not read as public, in a public room with references off.
    expect(evaluate(publicInput())).toMatchObject(ask);
    // A private room with no repository.
    expect(evaluate(input({ config: config({ repository: null }) }))).toMatchObject(ask);
    // A private room whose repository Runner read public.
    expect(evaluate(input({ public_repositories: [REPO.provider_repo_id] }))).toMatchObject(ask);
    // A public room with no repository whose run reads references.
    const withRefs = publicInput({ config: publicConfig({ repository: null, references: true }), ...refs });
    expect(evaluate(withRefs)).toMatchObject({ ...ask, facts: { references: true } });
    // References switched on without a pairing that holds them aren't on for the run, so nothing asks.
    expect(evaluate(publicInput({ config: publicConfig({ repository: null, references: true }) }))).toMatchObject(run);
    for (const x of [publicInput(), input({ config: config({ repository: null }) }), input({ public_repositories: [REPO.provider_repo_id] }), withRefs])
      expect(evaluate({ ...x, network_acknowledged: acked() })).toMatchObject(run);
  });

  it("names which conditions applied, in a fixed order, and none without shell or a host", () => {
    const facts = (over: Record<string, unknown> = {}) => ({ shell: true, network: [...HOSTS], repository: { ...REPO, branch: "podster/tsk_one" }, room_visibility: "private" as const, ...over });
    expect(NETWORK_CONDITIONS).toEqual(["repository_not_public", "room_private", "references"]);
    expect(networkConditions(facts({ references: true }), [])).toEqual(["repository_not_public", "room_private", "references"]);
    expect(networkConditions(facts(), [REPO.provider_repo_id])).toEqual(["room_private"]);
    expect(networkConditions(facts({ repository: null, room_visibility: "public" }), null)).toEqual([]);
    expect(networkConditions(facts({ repository: null, room_visibility: "public", references: true }), null)).toEqual(["references"]);
    expect(networkConditions(facts({ shell: false, references: true }), [])).toEqual([]);
    expect(networkConditions(facts({ network: [], references: true }), [])).toEqual([]);
  });

  it("refuses provenance that doesn't say exactly private or public, so nothing runs on a visibility it can't read", () => {
    for (const room_visibility of [undefined, "", "Private", "internal", null, 1]) {
      const base = input({ network_acknowledged: acked() });
      expect(evaluate({ ...base, provenance: { ...base.provenance, room_visibility } })).toMatchObject({ outcome: "refuse", reason: "provenance_invalid" });
    }
  });

  it("asks in a private room for a run that would reach a host allowed for one task only, even with the room acknowledged", () => {
    expect(evaluate(input({ config: config({ repository: null }), network_acknowledged: acked(), task_hosts: ["crates.io"] }))).toMatchObject(ask);
    expect(evaluate(input({ config: config({ repository: null }), network_acknowledged: acked() }))).toMatchObject(run);
  });

  it("is decided for the room before a specialist narrows the run; Auto keeps the facts its specialists read references under", () => {
    const decided = evaluate(publicInput({ config: publicConfig({ repository: null, references: true }), ...refs }));
    expect(decided).toMatchObject(ask);
    const facts = (decided as { facts: Parameters<typeof autoFacts>[0] }).facts;
    // An Auto lead has no reference tools, but its specialists do: the facts that decide it stay on the Auto run.
    expect(networkConditions(autoFacts(facts, ["full_stack_engineer"]), null)).toEqual(["references"]);
    // A specialist without shell can't send anything out; the room-level check still asked before it was chosen.
    expect(specialistFacts(facts, "product_manager")).toMatchObject({ shell: false, references: true });
  });

  it("tells the owner which condition applied, in Runner's fixed words, and the command", () => {
    const pointer = (because: ("repository_not_public" | "room_private" | "references")[]) => networkPointer(ROOM, { listed: true, listed_covered: false, task_hosts: false, because }).join("\n");
    expect(pointer(["room_private"])).toContain("the room is private");
    expect(pointer(["room_private"])).not.toContain("repository");
    expect(pointer(["references"])).toContain("this run would read the room's references");
    expect(pointer(["repository_not_public", "room_private", "references"])).toContain("Runner hasn't read its repository as public; the room is private; this run would read the room's references");
    expect(pointer(["room_private"])).toContain(`podster trust ${ROOM} --network`);
    expect(networkScreen(ROOM, HOSTS).replace(/\s+/g, " ")).toContain("Where the repository isn't read as public, the room is private, or the run reads references");
  });

  it("counts an acknowledgement made under version 2 as none", () => {
    expect(acknowledgedNetwork({ version: 1, rooms: [stored({ statement_version: 2, statement_sha256: "ed3008875c50e8c724c8ceed1cbd54e9f3715f6ed822d0184b5a72fad7b981e6" })] }, NOW)).toEqual([]);
  });
});

describe("`podster trust --network` for a room with no repository", () => {
  const homes: string[] = [];
  afterEach(async () => {
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
  });
  const terminal = (answers: string[]): Terminal => ({ inputIsTTY: true, outputIsTTY: true, write: () => undefined, question: async () => answers.shift() ?? "" });

  it("records it, and it lapses when the room's hosts change", async () => {
    const h = await mkdtemp(join(tmpdir(), "runner-network-"));
    homes.push(h);
    await writeFile(join(h, "policy.json"), JSON.stringify(config({ repository: null })));
    expect(await runTrust({ home: h, room: ROOM, network: true, terminal: terminal([NETWORK_WORD]), now: () => NOW, say: () => undefined })).toBe(0);
    const record = await trustFile(h, NETWORK_FILE)();
    const given = acknowledgedNetwork(record, NOW);
    expect(given).toEqual(acked());
    expect(evaluate(input({ config: config({ repository: null }), network_acknowledged: given }))).toMatchObject({ outcome: "run" });
    expect(evaluate(input({ config: config({ repository: null, network: [...HOSTS, "crates.io"] }), network_acknowledged: given }))).toMatchObject({ reason: "shell_network_not_acknowledged" });
    expect(prunedNetworkRecord(record, [{ room_id: ROOM, tools: ["shell"], network: [HOSTS[0]] }])?.changed).toBe(true);
  });
});

describe("the docs and help say the widened rule (F-18)", () => {
  const text = async (rel: string) => (await readFile(new URL(rel, import.meta.url), "utf8")).replace(/\s+/g, " ");

  it("in the README, RUNNER.md and the trust command's help line", async () => {
    const readme = await text("../README.md");
    expect(readme).toContain("its repository isn't read as public, the room is private, or the run reads references");
    expect(readme).toContain("Trust statement version 3");
    const spec = await text("../../../docs/spec/RUNNER.md");
    expect(spec).toContain("the run's provenance says the room is private; or the run's facts carry `references`");
    expect(spec).not.toContain("isn't covered yet (F-18)");
    // The help is a fixed block in the CLI's source; read as words, so column wrapping doesn't matter.
    const help = await text("../src/node/cli.ts");
    expect(help).toContain("needed where the repository isn't read as public, the room is private, or runs read references");
  });
});
