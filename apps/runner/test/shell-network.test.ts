// F-5 of the M7 security review (the architect's decision of 2026-12-18): an unattended room with `shell`, a listed host
// and a repository Runner hasn't read as public needs the owner's shell-and-network acknowledgement for its exact hosts.
// It's accepted only by the typed word at a terminal through `podster trust <ws_…> --network`, stored in Runner's own
// `shell-network.json` bound to the room, the trust statement's version and hash and the hosts, and lapses when the
// hosts change. Without it, unattended runs ask (`shell_network_not_acknowledged`); attended runs are unchanged.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluate } from "../src/core/policy.js";
import { planSetup, previewScreen } from "../src/core/setup.js";
import {
  acknowledgedNetwork,
  NETWORK_FILE,
  NETWORK_WORD,
  networkPointer,
  networkScreen,
  parseNetworkRecord,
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
const acked = (hosts: string[] = HOSTS) => [{ room_id: ROOM, hosts: [...hosts].sort() }];
const stored = (extra: Record<string, unknown> = {}) => ({ room_id: ROOM, statement_version: TRUST_STATEMENT_VERSION, statement_sha256: TRUST_STATEMENT_SHA256, hosts: [...HOSTS].sort(), accepted_at: NOW - 1, ...extra });

describe("the trust statement states it (point 3)", () => {
  it("names the acknowledgement and the command, at version 2", () => {
    expect(TRUST_STATEMENT_VERSION).toBe(2);
    expect(TRUST_STATEMENT).toContain("version 2");
    expect(TRUST_STATEMENT).toContain("podster trust <room> --network");
    expect(TRUST_STATEMENT).toContain("counts a repository as private until it has read it as public");
  });
});

describe("unattended runs with shell, a host and a private repository need it", () => {
  it("asks without it, and runs with it", () => {
    for (const given of [undefined, [], null, "x", [{ room_id: "ws_other", hosts: HOSTS }], [{ room_id: ROOM }], [{ room_id: ROOM, hosts: ["Not A Host"] }]])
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

  it("isn't needed without shell, without a host, without a repository, or once Runner read the repository public", () => {
    const run = { outcome: "run", reason: "unattended_eligible" };
    expect(evaluate(input({ config: config({ tools: ["read", "write"] }) }))).toMatchObject(run);
    expect(evaluate(input({ config: config({ network: [] }) }))).toMatchObject(run);
    expect(evaluate(input({ config: config({ repository: null }) }))).toMatchObject(run);
    expect(evaluate(input({ public_repositories: [REPO.provider_repo_id] }))).toMatchObject(run);
    // Another repository read public, or a malformed list, isn't this one.
    for (const given of [[9002], "9001", [String(REPO.provider_repo_id)], null]) expect(evaluate(input({ public_repositories: given }))).toMatchObject({ reason: "shell_network_not_acknowledged" });
  });

  it("leaves attended rooms as they were", () => {
    expect(evaluate(input({ config: config({ mode: "ask" }) }))).toMatchObject({ outcome: "ask", reason: "room_ask_first" });
  });

  it("tells the owner on the ask screen how to acknowledge it, and only there", () => {
    const view = { workspace_id: ROOM, task_id: "tsk_one", room_visibility: "private" as const, reason: "shell_network_not_acknowledged" as const, requester: "per_Person1@org_owner", authors: [], inputs: [], tools: [], network: [], repository: null, caps: CAPS };
    const screen = askScreen(view as never).screen;
    for (const line of networkPointer(ROOM)) expect(screen).toContain(line);
    expect(screen).toContain(`podster trust ${ROOM} --network`);
    expect(askScreen({ ...view, reason: "room_ask_first" } as never).screen).not.toContain("--network");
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
    for (const raw of [null, undefined, [], { version: 2, rooms: [stored()] }, { version: 1, rooms: [stored(), stored()] }, { version: 1, rooms: [stored({ extra: 1 })] }, { version: 1, rooms: [stored({ hosts: [] })] }, { version: 1, rooms: [stored({ hosts: ["pypi.org", "pypi.org"] })] }, { version: 1, rooms: [stored({ hosts: ["registry.npmjs.org", "pypi.org"] })] }, { version: 1, rooms: [stored({ hosts: ["localhost.localhost"] })] }])
      expect(acknowledgedNetwork(raw, NOW)).toEqual([]);
  });

  it("replaces a room's earlier acknowledgement, sorts the hosts, keeps other rooms, and refuses nothing to acknowledge", () => {
    const other = stored({ room_id: "ws_room_two", accepted_at: 7 });
    const next = withNetworkAcknowledgement(parseNetworkRecord({ version: 1, rooms: [stored({ hosts: ["pypi.org"], accepted_at: 5 }), other] }), ROOM, HOSTS, NOW);
    expect(next?.rooms).toEqual([other, stored({ accepted_at: NOW })]);
    expect(withNetworkAcknowledgement(null, ROOM, [], NOW)).toBeNull();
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
