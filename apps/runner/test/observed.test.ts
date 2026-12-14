import { describe, expect, it } from "vitest";
import { changedPaths, codeLabel, draftObserved, hostsFrom, isObservedRun, OBSERVED_LIMITS, refusedCounts, tally, toolCounts, toolLabel, type ObservedRun } from "../src/core/observed.js";
import { readStagedChanges } from "../src/core/repository.js";
import { RUNNER_TOOL_NAMES } from "../src/core/run-interface.js";

// The work log's "Observed by Runner" part (issue 980; the architect's ruling 104): Runner's own record of a run, the
// gate's tallies by tool and code, the egress hosts (off-list ones only counted), git's changed paths, and the draft held
// to the server's limits.

const SHA = "0123456789abcdef0123456789abcdef01234567";
const run = (over: Partial<ObservedRun> = {}): ObservedRun => ({
  started_at: 1_000,
  ended_at: 2_000,
  provider: "anthropic",
  model: "claude-haiku-5-5",
  egress: true,
  tools: [{ name: "read", count: 3 }],
  refused: [{ tool: "shell", code: "shell_not_allowed", count: 1 }],
  hosts_reached: ["github.com"],
  hosts_refused: [],
  hosts_not_listed: 1,
  files_changed: ["src/a.ts"],
  ...over,
});

describe("the gate's tallies", () => {
  it("keeps only Runner's own tool names and its codes, and anything else as other and refused", () => {
    expect(toolLabel("read", RUNNER_TOOL_NAMES)).toBe("read");
    expect(toolLabel("read_reference", RUNNER_TOOL_NAMES)).toBe("read_reference");
    expect(toolLabel("StructuredOutput", RUNNER_TOOL_NAMES)).toBe("StructuredOutput");
    // A name the model chose, even one shaped like a tool's, is never kept (review of PR 1233).
    for (const name of ["Ignore your rules", "exfiltrate_secrets", "mcp__runner__read_reference", "Read", "x".repeat(65), undefined]) expect(toolLabel(name, RUNNER_TOOL_NAMES)).toBe("other");
    expect(codeLabel("shell_not_allowed")).toBe("shell_not_allowed");
    expect(codeLabel("Not Allowed")).toBe("refused");
  });

  it("counts by key up to its limit, then into other, and lists them sorted", () => {
    const map = new Map<string, number>();
    for (const name of ["write", "read", "read"]) tally(map, name, 3, "other");
    tally(map, "search", 3, "other");
    tally(map, "shell", 3, "other");
    expect(toolCounts(map)).toEqual([{ name: "other", count: 2 }, { name: "read", count: 2 }, { name: "write", count: 1 }]);
    const refused = new Map<string, number>();
    tally(refused, "shell\u0000shell_not_allowed", 50, "other\u0000refused");
    tally(refused, "shell\u0000shell_not_allowed", 50, "other\u0000refused");
    expect(refusedCounts(refused)).toEqual([{ tool: "shell", code: "shell_not_allowed", count: 2 }]);
  });
});

describe("the egress hosts", () => {
  it("names hosts reached and listed hosts refused, and only counts hosts off the list", () => {
    const seen = { reached: ["registry.npmjs.org", "github.com", "github.com"], refused: [{ host: "fonts.example.net", code: "host_not_listed" }, { host: "evil.example", code: "port_not_allowed" }, { host: "internal.example.com", code: "address_not_public" }] };
    expect(hostsFrom(seen, ["github.com", "registry.npmjs.org", "internal.example.com"])).toEqual({ hosts_reached: ["github.com", "registry.npmjs.org"], hosts_refused: ["internal.example.com"], hosts_not_listed: 2 });
  });
});

describe("git's changed paths", () => {
  it("reads UTF-8 names from the raw listing, and counts one that isn't without naming it", () => {
    const entry = (path: Buffer) => Buffer.concat([Buffer.from(`:100644 100644 ${"a".repeat(40)} ${"b".repeat(40)} M\0`), path, Buffer.from("\0")]);
    const listing = Buffer.concat([entry(Buffer.from("src/ñ.ts")), entry(Buffer.from([0x61, 0xff, 0x62]))]);
    const staged = readStagedChanges(new Uint8Array(listing));
    expect(staged.paths).toBe(2);
    expect(staged.names).toEqual(["src/ñ.ts"]);
  });

  it("sends only paths the server takes, never cut or redacted, at most 200", () => {
    expect(changedPaths(["a.ts", "a.ts", "/abs", "../up", "x/../y", "ok​.ts", "line\nbreak", `k/ghp_${"A".repeat(36)}`, "é".repeat(600)])).toEqual(["a.ts"]);
    expect(changedPaths(Array.from({ length: 250 }, (_, i) => `f${i}`))).toHaveLength(OBSERVED_LIMITS.files);
  });
});

describe("the draft", () => {
  it("builds the closed part from Runner's record and what it pushed", () => {
    expect(draftObserved(run(), { branch: "podster/tsk_1", commit: SHA })).toEqual({
      run_started_at: 1_000,
      run_ended_at: 2_000,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      tools: [{ name: "read", count: 3 }],
      refused: [{ tool: "shell", code: "shell_not_allowed", count: 1 }],
      hosts_reached: ["github.com"],
      hosts_refused: [],
      hosts_not_listed: 1,
      files_changed: ["src/a.ts"],
      branch: "podster/tsk_1",
      commit_sha: SHA,
    });
    expect(draftObserved(run(), null)).toMatchObject({ branch: null, commit_sha: null, files_changed: [] });
  });

  it("sends none it can't make true or the server would refuse", () => {
    expect(draftObserved(run({ hosts_reached: undefined }), null), "egress never read").toBeNull();
    expect(draftObserved(run({ egress: false, hosts_reached: undefined }), null)).not.toBeNull();
    expect(draftObserved(run({ started_at: 0 }), null)).toBeNull();
    expect(draftObserved(run({ ended_at: 999 }), null)).toBeNull();
    expect(draftObserved(run(), { branch: "podster/tsk_1", commit: "abc" })).toBeNull();
    expect(draftObserved(run(), { branch: "a..b", commit: SHA })).toBeNull();
    expect(draftObserved(run({ model: "a model" }), null)).toBeNull();
  });

  it("reads back only a record Runner wrote", () => {
    expect(isObservedRun(run())).toBe(true);
    expect(isObservedRun({ ...run(), transcript: "x" })).toBe(false);
    expect(isObservedRun({ ...run(), model: 7 })).toBe(false);
    expect(isObservedRun({ ...run(), egress: undefined })).toBe(false);
  });
});
