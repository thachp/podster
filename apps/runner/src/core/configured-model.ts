/**
 * Configured model (docs/spec/CONFIGURED-MODEL.md, slice C5; the architect's ruling 118). Runner tells Podster, for the
 * agent's own record, which provider and model its owner's machine is set up to use: the adapter `policy.json` names, and
 * that adapter's profile's model name. Nothing else.
 *
 * - **What is sent** is fixed in code (`configuredModelOf`): the profile's `provider` and its one model, never a version
 *   (ruling 118 (3)), never anything the owner typed, a key, an endpoint or a price. The two values are constants.
 * - **When:** at `run`'s first pass, and again whenever the adapter `policy.json` names differs from the one last settled
 *   (ruling 118 (1)). A policy that can't be read sends nothing.
 * - **Only through the pairing that holds `set_configured_model`.** A pairing made before Runner named it, or on a Podster
 *   with RUNNER_CONFIGURED_MODEL off, doesn't hold it: Runner logs `pair_again_for_configured_model` once, sends nothing,
 *   and the Sheet shows Not reported.
 * - **Quiet, and never in a run's way.** Any refusal (a 404 while the switch is off, a 403, a 4xx code) is logged by
 *   code and settled for that adapter; an unreachable Podster is tried again after a backoff. Nothing here throws, holds a
 *   task or ends `run`: an authority error is left to the poll loop, which meets it on its own.
 * - **It grants nothing.** Podster reads it for nobody's decisions; it's shown as self-reported to the agent's
 *   organization's admins only.
 *
 * Logs carry the agent's ID and a code, never the provider or the model. Only this file and the capability list name
 * `set_configured_model`; a test holds that.
 */
import { CLAUDE_MODEL, CLAUDE_PROFILE } from "./claude-profile.js";
import { GatewayError } from "./errors.js";
import { OPENAI_MODEL, OPENAI_PROFILE } from "./openai-profile.js";
import type { Adapter } from "./policy.js";
import type { Clock, Logger } from "./runtime.js";

export const CONFIGURED_MODEL_CAPABILITY = "set_configured_model";
/** For pairing's fallback: what a deployment with RUNNER_CONFIGURED_MODEL off doesn't list. */
export const CONFIGURED_MODEL_CAPABILITIES = [CONFIGURED_MODEL_CAPABILITY] as const;

export type ConfiguredModel = { provider: "anthropic" | "openai"; model: string };

/** The report for an adapter: its profile's provider and model, as the profile names them. Never a version. */
export function configuredModelOf(adapter: Adapter): ConfiguredModel {
  if (adapter === "openai_agents") return { provider: OPENAI_PROFILE.provider as "openai", model: OPENAI_MODEL };
  return { provider: CLAUDE_PROFILE.provider as "anthropic", model: CLAUDE_MODEL };
}

/** The first wait after Podster couldn't be reached, doubling to the longest. */
export const REPORT_FIRST_WAIT_MS = 5 * 60 * 1000;
export const REPORT_LONGEST_WAIT_MS = 60 * 60 * 1000;

export type ReportPoller = {
  readonly agentId: string;
  granted(): Promise<ReadonlySet<string>>;
  request(capability: typeof CONFIGURED_MODEL_CAPABILITY, args: Record<string, unknown>): Promise<unknown>;
};

/**
 * `reported`: Podster stored exactly what was sent. `pair_again`: this pairing doesn't hold the capability. `refused`:
 * Podster refused it, with its code. `unreachable`: no answer Runner could read; tried again later.
 */
export type ReportOutcome = { outcome: "reported" | "pair_again" | "unreachable" } | { outcome: "refused"; code: string; status: number };

/** One report with the agent's own `set_configured_model`. Never throws. */
export async function reportConfiguredModel(poller: ReportPoller, model: ConfiguredModel): Promise<ReportOutcome> {
  let held: ReadonlySet<string>;
  try {
    held = await poller.granted();
  } catch {
    return { outcome: "unreachable" };
  }
  if (!held.has(CONFIGURED_MODEL_CAPABILITY)) return { outcome: "pair_again" };
  let answer: unknown;
  try {
    answer = await poller.request(CONFIGURED_MODEL_CAPABILITY, { provider: model.provider, model: model.model });
  } catch (error) {
    if (error instanceof GatewayError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return { outcome: "refused", code: error.code, status: error.status };
    // A network failure, a server failure, a rate limit, or an authority error (left to the poll loop).
    return { outcome: "unreachable" };
  }
  const stored = answer && typeof answer === "object" ? (answer as Record<string, unknown>).configured_model : undefined;
  const same = !!stored && typeof stored === "object" && (stored as Record<string, unknown>).provider === model.provider && (stored as Record<string, unknown>).model === model.model;
  return same ? { outcome: "reported" } : { outcome: "unreachable" };
}

/**
 * Reports at the first pass and whenever the adapter changes, once per adapter, in this process's memory. A refusal or a
 * missing capability settles that adapter until it changes; an unreachable Podster is tried again after a doubling wait.
 */
export class ConfiguredModelReporter {
  private settled: Adapter | null = null;
  private retryAt = 0;
  private wait = REPORT_FIRST_WAIT_MS;
  private pending: Adapter | null = null;

  private readonly deps: { poller: ReportPoller; clock: Clock; log: Logger };

  constructor(deps: { poller: ReportPoller; clock: Clock; log: Logger }) {
    this.deps = deps;
  }

  /** `adapter`: what `policy.json` names now, or null when it can't be read (then nothing is sent). Never throws. */
  async pass(adapter: Adapter | null): Promise<ReportOutcome["outcome"] | "unchanged" | "waiting" | "no_policy"> {
    if (adapter === null) return "no_policy";
    if (adapter === this.settled) return "unchanged";
    if (adapter !== this.pending) {
      // A new adapter is tried at once, whatever wait the earlier one had.
      this.pending = adapter;
      this.retryAt = 0;
      this.wait = REPORT_FIRST_WAIT_MS;
    }
    const now = this.deps.clock.now();
    if (now < this.retryAt) return "waiting";
    const result = await reportConfiguredModel(this.deps.poller, configuredModelOf(adapter));
    const agent = this.deps.poller.agentId;
    if (result.outcome === "unreachable") {
      this.retryAt = now + this.wait;
      this.wait = Math.min(this.wait * 2, REPORT_LONGEST_WAIT_MS);
      this.deps.log("runner.configured_model", "unreachable", { agent });
      return "unreachable";
    }
    this.settled = adapter;
    this.pending = null;
    if (result.outcome === "pair_again") this.deps.log("runner.configured_model", "skipped", { agent, code: "pair_again_for_configured_model" });
    else if (result.outcome === "refused") this.deps.log("runner.configured_model", "refused", { agent, code: result.code, status: result.status });
    else this.deps.log("runner.configured_model", "reported", { agent });
    return result.outcome;
  }
}
