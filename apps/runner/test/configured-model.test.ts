// Configured model (CONFIGURED-MODEL.md slice C5; the architect's ruling 118): what Runner reports, only the profile's
// provider and model and never a version, only through a pairing that holds `set_configured_model`, once per adapter,
// quietly, and never in a run's way. The lifecycle's part is in lifecycle.test.ts.
import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { CLAUDE_MODEL, CLAUDE_PROFILE } from "../src/core/claude-profile.js";
import { CONFIGURED_MODEL_CAPABILITY, ConfiguredModelReporter, configuredModelOf, REPORT_FIRST_WAIT_MS, REPORT_LONGEST_WAIT_MS, reportConfiguredModel, type ReportPoller } from "../src/core/configured-model.js";
import { RUNNER_CAPABILITIES, STORED_CAPABILITY_BITS } from "../src/core/capabilities.js";
import { GatewayError } from "../src/core/errors.js";
import { OPENAI_MODEL, OPENAI_PROFILE } from "../src/core/openai-profile.js";
import { ADAPTERS } from "../src/core/policy.js";
import { AuthorityEnded } from "../src/core/poller.js";
import { logLine } from "../src/core/runtime.js";
import { TestClock } from "./fake-gateway.js";

const AGENT = "agt_configured";

/** A poller that holds the capability unless told not to, and answers each report with `answer`. */
function fakePoller(opts: { held?: boolean; answer?: (args: Record<string, unknown>) => unknown } = {}) {
  const calls: Record<string, unknown>[] = [];
  const poller: ReportPoller = {
    agentId: AGENT,
    granted: async () => new Set(opts.held === false ? ["get_identity"] : ["get_identity", CONFIGURED_MODEL_CAPABILITY]),
    request: async (capability, args) => {
      expect(capability).toBe(CONFIGURED_MODEL_CAPABILITY);
      calls.push(structuredClone(args));
      return opts.answer ? opts.answer(args) : { configured_model: { ...args, version: null, source: "runner", reported_at: 1, changed_at: 1 } };
    },
  };
  return { poller, calls };
}

function reporter(poller: ReportPoller) {
  const clock = new TestClock();
  const lines: string[] = [];
  const r = new ConfiguredModelReporter({ poller, clock, log: (at, outcome, fields) => void lines.push(logLine(at, outcome, fields)) });
  return { r, clock, lines };
}

describe("what Runner reports", () => {
  it("is each adapter's profile provider and model, never a version, and fits the contract's closed set and pattern", async () => {
    expect(configuredModelOf("claude_agent_sdk")).toEqual({ provider: CLAUDE_PROFILE.provider, model: CLAUDE_MODEL });
    expect(configuredModelOf("openai_agents")).toEqual({ provider: OPENAI_PROFILE.provider, model: OPENAI_MODEL });
    const contract = await readFile(new URL("../../../packages/contracts/openapi.yaml", import.meta.url), "utf8");
    const schema = contract.slice(contract.indexOf("    SetConfiguredModel:"), contract.indexOf("    ConfiguredModel:"));
    const providers = /provider: \{ type: string, enum: \[([^\]]*)\]/.exec(schema)?.[1].split(",").map((p) => p.trim());
    const pattern = /model: \{[^}]*pattern: "([^"]+)"/.exec(schema)?.[1];
    expect(providers).toEqual(["anthropic", "openai"]);
    expect(pattern).toBeDefined();
    for (const adapter of ADAPTERS) {
      const model = configuredModelOf(adapter);
      expect(Object.keys(model).sort()).toEqual(["model", "provider"]);
      expect(providers).toContain(model.provider);
      expect(new RegExp(pattern as string).test(model.model)).toBe(true);
    }
  });

  it("is named in Runner's capability list and appended to the stored bit table", () => {
    expect(RUNNER_CAPABILITIES).toContain(CONFIGURED_MODEL_CAPABILITY);
    expect(STORED_CAPABILITY_BITS.at(-1)).toBe(CONFIGURED_MODEL_CAPABILITY);
  });

  it("only the configured-model module and the capability list name set_configured_model", async () => {
    const src = new URL("../src/", import.meta.url);
    for (const file of (await readdir(src, { recursive: true })).filter((f) => f.endsWith(".ts"))) {
      const text = await readFile(new URL(file, src), "utf8");
      const allowed = ["core/configured-model.ts", "core/capabilities.ts"].includes(file);
      expect([file, /["']set_configured_model["']/.test(text) && !allowed]).toEqual([file, false]);
    }
  });
});

describe("one report", () => {
  it("sends exactly the two fields and reads back what Podster stored", async () => {
    const { poller, calls } = fakePoller();
    expect(await reportConfiguredModel(poller, configuredModelOf("claude_agent_sdk"))).toEqual({ outcome: "reported" });
    expect(calls).toEqual([{ provider: "anthropic", model: "claude-haiku-5-5" }]);
  });

  it("sends nothing from a pairing that doesn't hold the capability", async () => {
    const { poller, calls } = fakePoller({ held: false });
    expect(await reportConfiguredModel(poller, configuredModelOf("claude_agent_sdk"))).toEqual({ outcome: "pair_again" });
    expect(calls).toEqual([]);
  });

  it("reads a 4xx as a refusal with its code, and anything else as unreachable, never throwing", async () => {
    const answers: [() => unknown, unknown][] = [
      [() => { throw new GatewayError(404, "not_found"); }, { outcome: "refused", code: "not_found", status: 404 }],
      [() => { throw new GatewayError(422, "configured_model_secret"); }, { outcome: "refused", code: "configured_model_secret", status: 422 }],
      [() => { throw new GatewayError(429, "rate_limited"); }, { outcome: "unreachable" }],
      [() => { throw new GatewayError(503, "upstream_unavailable"); }, { outcome: "unreachable" }],
      [() => { throw new AuthorityEnded(); }, { outcome: "unreachable" }],
      [() => { throw new TypeError("fetch failed"); }, { outcome: "unreachable" }],
      // An answer that isn't what was sent isn't taken as stored.
      [() => ({ configured_model: null }), { outcome: "unreachable" }],
      [() => ({ configured_model: { provider: "openai", model: "gpt-6-luna" } }), { outcome: "unreachable" }],
    ];
    for (const [answer, outcome] of answers) {
      const { poller } = fakePoller({ answer });
      expect(await reportConfiguredModel(poller, configuredModelOf("claude_agent_sdk"))).toEqual(outcome);
    }
    const throwing: ReportPoller = { agentId: AGENT, granted: async () => { throw new Error("keychain"); }, request: async () => ({}) };
    expect(await reportConfiguredModel(throwing, configuredModelOf("claude_agent_sdk"))).toEqual({ outcome: "unreachable" });
  });
});

describe("the reporter", () => {
  it("reports once per adapter, again on a change, and nothing without a policy", async () => {
    const { poller, calls } = fakePoller();
    const { r } = reporter(poller);
    expect(await r.pass(null)).toBe("no_policy");
    expect(await r.pass("claude_agent_sdk")).toBe("reported");
    expect(await r.pass("claude_agent_sdk")).toBe("unchanged");
    expect(await r.pass("openai_agents")).toBe("reported");
    expect(await r.pass(null)).toBe("no_policy");
    expect(await r.pass("openai_agents")).toBe("unchanged");
    expect(calls.map((c) => c.provider)).toEqual(["anthropic", "openai"]);
  });

  it("settles a refusal or a missing capability for that adapter, logging IDs and a code only", async () => {
    const refused = fakePoller({ answer: () => { throw new GatewayError(403, "not_allowed"); } });
    const a = reporter(refused.poller);
    expect(await a.r.pass("claude_agent_sdk")).toBe("refused");
    expect(await a.r.pass("claude_agent_sdk")).toBe("unchanged");
    expect(refused.calls).toHaveLength(1);
    expect(a.lines.map((l) => JSON.parse(l))).toEqual([{ at: "runner.configured_model", outcome: "refused", agent: AGENT, code: "not_allowed", status: 403 }]);

    const old = fakePoller({ held: false });
    const b = reporter(old.poller);
    expect(await b.r.pass("claude_agent_sdk")).toBe("pair_again");
    expect(await b.r.pass("claude_agent_sdk")).toBe("unchanged");
    expect(b.lines.map((l) => JSON.parse(l))).toEqual([{ at: "runner.configured_model", outcome: "skipped", agent: AGENT, code: "pair_again_for_configured_model" }]);
    for (const line of [...a.lines, ...b.lines]) expect(line).not.toMatch(/claude|anthropic|haiku/);
  });

  it("tries an unreachable Podster again after a doubling wait, up to the longest, and a new adapter at once", async () => {
    let up = false;
    const { poller, calls } = fakePoller({ answer: (args) => { if (!up) throw new GatewayError(503, "upstream_unavailable"); return { configured_model: args }; } });
    const { r, clock } = reporter(poller);
    expect(await r.pass("claude_agent_sdk")).toBe("unreachable");
    expect(await r.pass("claude_agent_sdk")).toBe("waiting");
    let wait = REPORT_FIRST_WAIT_MS;
    for (let i = 0; i < 6; i++) {
      clock.at += wait - 1;
      expect(await r.pass("claude_agent_sdk")).toBe("waiting");
      clock.at += 1;
      expect(await r.pass("claude_agent_sdk")).toBe("unreachable");
      wait = Math.min(wait * 2, REPORT_LONGEST_WAIT_MS);
    }
    expect(wait).toBe(REPORT_LONGEST_WAIT_MS);
    // A changed adapter isn't held by the earlier one's wait.
    up = true;
    expect(await r.pass("openai_agents")).toBe("reported");
    expect(calls.at(-1)).toEqual({ provider: "openai", model: "gpt-6-luna" });
  });
});
